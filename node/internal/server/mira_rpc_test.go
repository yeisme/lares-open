package server

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"lares/node/internal/executor"
)

// initRepo makes a real git repository with one commit on main.
func initRepo(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	for _, args := range [][]string{{"init", "-q", "-b", "main"}, {"config", "user.name", "test"}, {"config", "user.email", "test@example.com"}, {"config", "commit.gpgsign", "false"}} {
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
	}
	if err := os.WriteFile(filepath.Join(dir, "README.md"), []byte("readme\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{{"add", "."}, {"commit", "-qm", "init"}} {
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
	}
	return dir
}

// The Mira v7 RPC surface is gated on dev_host_git exactly like the legacy git.* methods.
func TestMiraGitRPCsGatedOnDevHostGit(t *testing.T) {
	t.Setenv("LARES_NODE_ENABLE_DEV_HOST_GIT", "")
	h := start(t, executor.NewNative())
	h.wait(2*time.Second, isEvt("hello"))
	for i, method := range []string{"git.changes", "git.graph", "git.branches", "git.stashes", "git.commit", "git.sync", "git.worktree_list", "git.stage_file"} {
		r := h.call(100+i, method, `{"cwd":"/tmp"}`)
		e, ok := r["error"].(map[string]any)
		if !ok || e["code"] != "unsupported" {
			t.Fatalf("%s should be gated: %v", method, r)
		}
	}
	// Read-only IDE search and the native quota are never gated.
	if r := h.call(2, "quota.agents", `{}`); r["error"] != nil {
		t.Fatalf("quota.agents: %v", r)
	}
	home := t.TempDir()
	os.WriteFile(filepath.Join(home, "a.txt"), []byte("needle here\n"), 0o644)
	if r := h.call(3, "fs.quick_open", fmt.Sprintf(`{"root":%q,"query":"needle"}`, home)); r["error"] != nil {
		t.Fatalf("fs.quick_open: %v", r)
	}
	// With the gate off every git.* method, known or not, is refused before dispatch.
	r := h.call(4, "git.nope", `{}`)
	if e, _ := r["error"].(map[string]any); e["code"] != "unsupported" || e["message"] != "extension_disabled: dev_host_git is disabled" {
		t.Fatalf("git.nope: %v", r)
	}
	// An unknown fs.* method falls through to the generic "unknown method" error.
	r = h.call(5, "fs.nope", `{}`)
	if e, _ := r["error"].(map[string]any); e["code"] != "unsupported" || e["message"] != `unknown method "fs.nope"` {
		t.Fatalf("fs.nope: %v", r)
	}
}

// Exercise the full git/fs/quota surface through the real stdio framing.
func TestMiraRPCRoundTrip(t *testing.T) {
	t.Setenv("LARES_NODE_ENABLE_DEV_HOST_GIT", "1")
	h := start(t, executor.NewNative())
	hello := h.wait(2*time.Second, isEvt("hello"))
	caps := hello["data"].(map[string]any)["capabilities"].([]any)
	for _, cap := range []string{"git.porcelain", "git.worktree", "fs.search", "quota.agents"} {
		found := false
		for _, c := range caps {
			if c == cap {
				found = true
			}
		}
		if !found {
			t.Fatalf("missing capability %s in %v", cap, caps)
		}
	}
	dir := initRepo(t)
	p := func(extra string) string { return fmt.Sprintf(`{"cwd":%q%s}`, dir, extra) }

	// changes + stage + commit
	os.WriteFile(filepath.Join(dir, "new.txt"), []byte("hello\n"), 0o644)
	r := h.call(1, "git.changes", p(""))
	if r["error"] != nil {
		t.Fatalf("git.changes: %v", r)
	}
	snap := r["result"].(map[string]any)
	if snap["schema"] != "lares.git_changes.v1" || snap["branch"] != "main" {
		t.Fatalf("changes = %v", snap)
	}
	if unstaged := snap["unstaged"].([]any); len(unstaged) != 1 {
		t.Fatalf("unstaged = %v", unstaged)
	}
	if r = h.call(2, "git.stage_file", p(`,"path":"new.txt"`)); r["error"] != nil {
		t.Fatalf("git.stage_file: %v", r)
	}
	if r = h.call(3, "git.commit", p(`,"message":"add new.txt"`)); r["error"] != nil {
		t.Fatalf("git.commit: %v", r)
	}
	if sha := r["result"].(map[string]any)["sha"].(string); len(sha) != 40 {
		t.Fatalf("sha = %q", sha)
	}

	// graph, branches, stashes, worktrees, merge-tree
	for _, method := range []string{"git.graph", "git.branches", "git.stashes", "git.worktree_list"} {
		if r = h.call(4, method, p("")); r["error"] != nil {
			t.Fatalf("%s: %v", method, r)
		}
	}
	nodes := h.call(5, "git.graph", p(`,"limit":10`))["result"].([]any)
	if len(nodes) != 2 {
		t.Fatalf("graph = %v", nodes)
	}
	if r = h.call(6, "git.create_branch", p(`,"name":"feature","start_point":"main"`)); r["error"] != nil {
		t.Fatalf("git.create_branch: %v", r)
	}
	if r = h.call(7, "git.merge_tree", p(`,"base_ref":"main","head_ref":"feature"`)); r["error"] != nil || r["result"].(map[string]any)["clean"] != true {
		t.Fatalf("git.merge_tree: %v", r)
	}
	// Destructive paths demand explicit confirmation at the protocol boundary.
	r = h.call(8, "git.delete_branch", p(`,"name":"feature","force":true`))
	if e, _ := r["error"].(map[string]any); e["code"] != "invalid_argument" {
		t.Fatalf("force delete without confirm: %v", r)
	}
	r = h.call(9, "git.sync", p(`,"action":"force"`))
	if e, _ := r["error"].(map[string]any); e["code"] != "invalid_argument" {
		t.Fatalf("force sync without confirm: %v", r)
	}
	// Invalid input is rejected as invalid_argument, not internal.
	r = h.call(10, "git.stage_file", p(`,"path":"../escape"`))
	if e, _ := r["error"].(map[string]any); e["code"] != "invalid_argument" {
		t.Fatalf("traversal: %v", r)
	}

	// fs.search / quick_open / outline
	os.MkdirAll(filepath.Join(dir, "src"), 0o755)
	os.WriteFile(filepath.Join(dir, "src", "app.ts"), []byte("export function needle() {}\n"), 0o644)
	if r = h.call(11, "fs.workspace_search", fmt.Sprintf(`{"root":%q,"query":"needle"}`, dir)); r["error"] != nil {
		t.Fatalf("fs.workspace_search: %v", r)
	} else if hits := r["result"].(map[string]any)["hits"].([]any); len(hits) != 1 {
		t.Fatalf("hits = %v", hits)
	}
	if r = h.call(12, "fs.outline", fmt.Sprintf(`{"root":%q,"path":"src/app.ts"}`, dir)); r["error"] != nil {
		t.Fatalf("fs.outline: %v", r)
	} else if nodes := r["result"].([]any); len(nodes) != 1 {
		t.Fatalf("outline = %v", nodes)
	}

	// quota.agents returns the 7 runtimes in order.
	r = h.call(13, "quota.agents", `{}`)
	if r["error"] != nil {
		t.Fatalf("quota.agents: %v", r)
	}
	q := r["result"].(map[string]any)
	if q["schema"] != "lares.agent_quota.v1" {
		t.Fatalf("quota schema = %v", q)
	}
	items := q["items"].([]any)
	if len(items) != 7 {
		t.Fatalf("items = %v", items)
	}
	want := []string{"agy", "kimi", "claude_code", "codex", "gemini", "pi", "ollama"}
	for i, it := range items {
		if it.(map[string]any)["runtime"] != want[i] {
			t.Fatalf("runtime[%d] = %v", i, it)
		}
	}
	b, _ := json.Marshal(q)
	if string(b) == "" {
		t.Fatal("empty")
	}
}
