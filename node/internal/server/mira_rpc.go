package server

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"lares/node/internal/fsx"
	"lares/node/internal/gitx"
	"lares/node/internal/proto"
	"lares/node/internal/quota"
	"lares/node/internal/sysinfo"
)

// handleMiraRPC serves the Mira Studio v7 source-control and IDE surface over the
// same lares.node.v1 stdio protocol. It returns handled=false for methods it does
// not own so the legacy switch in server.go keeps serving them.
// All git.* methods are gated on dev_host_git by the caller; fs.* search/quick-open
// are read-only and always available.
func (s *Server) handleMiraRPC(ctx context.Context, method string, params json.RawMessage) (any, bool, error) {
	if !strings.HasPrefix(method, "git.") && !strings.HasPrefix(method, "fs.") && method != "quota.agents" {
		return nil, false, nil
	}
	var p struct {
		Cwd                string `json:"cwd"`
		Path               string `json:"path"`
		Staged             bool   `json:"staged"`
		HunkID             string `json:"hunk_id"`
		Message            string `json:"message"`
		Amend              bool   `json:"amend"`
		Limit              int    `json:"limit"`
		Name               string `json:"name"`
		Branch             string `json:"branch"`
		StartPoint         string `json:"start_point"`
		Checkout           bool   `json:"checkout"`
		Force              bool   `json:"force"`
		Ref                string `json:"ref"`
		IncludeUntracked   bool   `json:"include_untracked"`
		Action             string `json:"action"`
		ConfirmDestructive bool   `json:"confirm_destructive"`
		BaseRef            string `json:"base_ref"`
		HeadRef            string `json:"head_ref"`
		// fs.* params
		Root          string   `json:"root"`
		Query         string   `json:"query"`
		Regex         bool     `json:"regex"`
		IncludeGlobs  []string `json:"include_globs"`
		MaxResults    int      `json:"max_results"`
		Content       string   `json:"content"`
		ExpectedMtime int64    `json:"expected_mtime_ms"`
	}
	if err := decode(params, &p); err != nil {
		return nil, true, err
	}
	cwd := expandHome(p.Cwd)
	switch method {
	// ---- git: read ----
	case "git.changes":
		return must(gitx.Changes(ctx, cwd))
	case "git.file_hunks":
		return must(gitx.FileHunks(ctx, cwd, p.Path, p.Staged))
	case "git.graph":
		return must(gitx.Graph(ctx, cwd, p.Limit))
	case "git.branches":
		return must(gitx.ListBranches(ctx, cwd))
	case "git.stashes":
		return must(gitx.ListStashes(ctx, cwd))
	case "git.merge_tree":
		return must(gitx.MergeTreeDryRun(ctx, cwd, p.BaseRef, p.HeadRef))
	case "git.worktree_list":
		return must(gitx.WorktreeList(ctx, cwd))
	// ---- git: index ----
	case "git.stage_file":
		return ok(gitx.StageFile(ctx, cwd, p.Path))
	case "git.unstage_file":
		return ok(gitx.UnstageFile(ctx, cwd, p.Path))
	case "git.stage_hunk":
		return ok(gitx.StageHunk(ctx, cwd, p.Path, p.HunkID))
	case "git.unstage_hunk":
		return ok(gitx.UnstageHunk(ctx, cwd, p.Path, p.HunkID))
	case "git.commit":
		sha, err := gitx.Commit(ctx, cwd, p.Message, p.Amend)
		if err != nil {
			return nil, true, err
		}
		return map[string]any{"sha": sha}, true, nil
	// ---- git: branches / stashes / sync ----
	case "git.create_branch":
		return ok(gitx.CreateBranch(ctx, cwd, p.Name, p.StartPoint, p.Checkout))
	case "git.checkout_branch":
		if p.Force && !p.ConfirmDestructive {
			return nil, true, destructive("checkout --force discards local modifications")
		}
		return ok(gitx.CheckoutBranch(ctx, cwd, p.Name, p.Force))
	case "git.delete_branch":
		if p.Force && !p.ConfirmDestructive {
			return nil, true, destructive("deleting an unmerged branch loses commits")
		}
		return ok(gitx.DeleteBranch(ctx, cwd, p.Name, p.Force))
	case "git.push_stash":
		return must(gitx.PushStash(ctx, cwd, p.Message, p.IncludeUntracked))
	case "git.pop_stash":
		return ok(gitx.PopStash(ctx, cwd, p.Ref))
	case "git.apply_stash":
		return ok(gitx.ApplyStash(ctx, cwd, p.Ref))
	case "git.drop_stash":
		return ok(gitx.DropStash(ctx, cwd, p.Ref))
	case "git.sync":
		res, err := gitx.Sync(ctx, cwd, p.Action, p.ConfirmDestructive)
		if err != nil {
			return nil, true, err
		}
		return map[string]any{"result": res}, true, nil
	case "git.worktree_add":
		return must(gitx.WorktreeAdd(ctx, cwd, p.Path, p.Branch, p.StartPoint))
	case "git.worktree_remove":
		if p.Force && !p.ConfirmDestructive {
			return nil, true, destructive("force-removing a dirty worktree discards uncommitted work")
		}
		return ok(gitx.WorktreeRemove(ctx, cwd, p.Path, p.Force))
	// ---- fs: IDE search ----
	case "fs.workspace_search":
		return must(fsx.WorkspaceSearch(ctx, s.Home, p.Root, p.Query, p.Regex, p.IncludeGlobs, p.MaxResults))
	case "fs.quick_open":
		return must(fsx.QuickOpen(ctx, s.Home, p.Root, p.Query, p.Limit))
	case "fs.outline":
		return must(fsx.Outline(s.Home, p.Root, p.Path))
	case "fs.read_owner_config":
		// Authenticated Owner sessions may open project .env* and ~/.ssh/config;
		// hard-denied system paths stay blocked inside fsx.ReadOwnerConfig.
		content, err := fsx.ReadOwnerConfig(expandHome(p.Path))
		if err != nil {
			return nil, true, err
		}
		return map[string]any{"path": expandHome(p.Path), "content": content}, true, nil
	case "fs.write_file":
		if err := fsx.WriteOwnerConfig(expandHome(p.Path), p.Content, p.ExpectedMtime); err != nil {
			return nil, true, err
		}
		return map[string]bool{"ok": true}, true, nil
	case "quota.agents":
		// Pure 7-agent native quota (agy, kimi, claude_code, codex, gemini, pi, ollama).
		items := quota.Cached(s.Home, sysinfo.Hostname(), sysinfo.Hostname(), time.Now().UTC())
		return map[string]any{"schema": "lares.agent_quota.v1", "generated_at": time.Now().UTC().Format(time.RFC3339), "items": items}, true, nil
	}
	return nil, false, nil
}

func must[T any](v T, err error) (any, bool, error) {
	if err != nil {
		return nil, true, err
	}
	return v, true, nil
}

func ok(err error) (any, bool, error) {
	if err != nil {
		return nil, true, err
	}
	return map[string]bool{"ok": true}, true, nil
}

func destructive(what string) error {
	return proto.Errf(proto.CodeInvalidArgument, what+"; retry with confirm_destructive: true")
}
