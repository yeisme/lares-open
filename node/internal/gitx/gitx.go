// Package gitx implements git.status / git.bundle / git.apply via the git binary.
package gitx

import (
	"bytes"
	"context"
	"encoding/base64"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"lares/node/internal/proto"
)

// MaxPayload bounds bundle+patch so the result frame stays below proto.MaxFrame.
const MaxPayload = proto.MaxFrame - 256<<10

// EnabledFromEnv preserves the original opt-in when the primary flag is unset.
func EnabledFromEnv() bool {
	value, ok := os.LookupEnv("LARES_NODE_ENABLE_DEV_HOST_GIT")
	if !ok {
		value = os.Getenv("LARES_NODE_DEV_HOST_GIT")
	}
	return value == "1"
}

type Status struct {
	Branch string `json:"branch"`
	Dirty  int    `json:"dirty"`
	Ahead  int    `json:"ahead"`
	Behind int    `json:"behind"`
	Head   string `json:"head"`
}

type Bundle struct {
	BundleB64 string `json:"bundle_b64"`
	Patch     string `json:"patch"`
	Base      string `json:"base"`
	Branch    string `json:"branch"`
}

func run(ctx context.Context, dir string, env []string, stdin []byte, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", args...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "LC_ALL=C")
	cmd.Env = append(cmd.Env, env...)
	if stdin != nil {
		cmd.Stdin = bytes.NewReader(stdin)
	}
	var out, errb bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &errb
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(errb.String())
		if msg == "" {
			msg = err.Error()
		}
		return out.Bytes(), fmt.Errorf("git %s: %s", args[0], msg)
	}
	return out.Bytes(), nil
}

func checkDir(cwd string) error {
	if cwd == "" || !filepath.IsAbs(cwd) {
		return proto.Errf(proto.CodeInvalidArgument, "cwd must be an absolute path")
	}
	st, err := os.Stat(cwd)
	if err != nil || !st.IsDir() {
		return proto.Errf(proto.CodeNotFound, "cwd not found: "+cwd)
	}
	return nil
}

func gitErr(err error) error {
	return proto.Errf(proto.CodeInternal, err.Error())
}

func branchOf(ctx context.Context, cwd string) string {
	b, err := run(ctx, cwd, nil, nil, "symbolic-ref", "--short", "-q", "HEAD")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

func headOf(ctx context.Context, cwd string) string {
	b, err := run(ctx, cwd, nil, nil, "rev-parse", "--verify", "-q", "HEAD")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

func GetStatus(ctx context.Context, cwd string) (*Status, error) {
	if err := checkDir(cwd); err != nil {
		return nil, err
	}
	if _, err := run(ctx, cwd, nil, nil, "rev-parse", "--git-dir"); err != nil {
		return nil, proto.Errf(proto.CodeInvalidArgument, "not a git repository: "+cwd)
	}
	s := &Status{Branch: branchOf(ctx, cwd), Head: headOf(ctx, cwd)}
	if s.Branch == "" && s.Head != "" {
		s.Branch = "HEAD"
	}
	porc, err := run(ctx, cwd, nil, nil, "status", "--porcelain")
	if err != nil {
		return nil, gitErr(err)
	}
	for _, l := range strings.Split(string(porc), "\n") {
		if strings.TrimSpace(l) != "" {
			s.Dirty++
		}
	}
	if b, err := run(ctx, cwd, nil, nil, "rev-list", "--left-right", "--count", "HEAD...@{u}"); err == nil {
		if f := strings.Fields(string(b)); len(f) == 2 {
			s.Ahead, _ = strconv.Atoi(f[0])
			s.Behind, _ = strconv.Atoi(f[1])
		}
	}
	return s, nil
}

// MakeBundle packs HEAD as a git bundle plus uncommitted changes (tracked and
// untracked, via intent-to-add on a throwaway index so the user's index is untouched).
func MakeBundle(ctx context.Context, cwd string) (*Bundle, error) {
	if _, err := GetStatus(ctx, cwd); err != nil {
		return nil, err
	}
	head := headOf(ctx, cwd)
	if head == "" {
		return nil, proto.Errf(proto.CodeInvalidArgument, "repository has no commits")
	}
	bundle, err := run(ctx, cwd, nil, nil, "bundle", "create", "-", "HEAD")
	if err != nil {
		return nil, gitErr(err)
	}
	tmp, err := os.MkdirTemp("", "lares-node-idx-")
	if err != nil {
		return nil, gitErr(err)
	}
	defer os.RemoveAll(tmp)
	env := []string{"GIT_INDEX_FILE=" + filepath.Join(tmp, "index")}
	if _, err := run(ctx, cwd, env, nil, "read-tree", "HEAD"); err != nil {
		return nil, gitErr(err)
	}
	if _, err := run(ctx, cwd, env, nil, "add", "-A", "-N", "."); err != nil {
		return nil, gitErr(err)
	}
	patch, err := run(ctx, cwd, env, nil, "diff", "HEAD", "--binary", "--no-color", "--no-ext-diff")
	if err != nil {
		return nil, gitErr(err)
	}
	b64 := base64.StdEncoding.EncodeToString(bundle)
	if len(b64)+len(patch) > MaxPayload {
		return nil, proto.Errf(proto.CodeInvalidArgument, fmt.Sprintf("bundle+patch too large for one frame (%d bytes)", len(b64)+len(patch)))
	}
	return &Bundle{BundleB64: b64, Patch: string(patch), Base: head, Branch: branchOf(ctx, cwd)}, nil
}

// Apply fetches the bundle into cwd, checks out branch at the bundled HEAD and applies the patch.
func isRepoRoot(ctx context.Context, cwd string) bool {
	out, err := run(ctx, cwd, nil, nil, "rev-parse", "--show-toplevel")
	if err != nil {
		return false
	}
	top, err1 := filepath.EvalSymlinks(strings.TrimSpace(string(out)))
	dir, err2 := filepath.EvalSymlinks(cwd)
	return err1 == nil && err2 == nil && top == dir
}

func Apply(ctx context.Context, cwd, bundleB64, patch, branch string) error {
	if cwd == "" || !filepath.IsAbs(cwd) {
		return proto.Errf(proto.CodeInvalidArgument, "cwd must be an absolute path")
	}
	raw, err := base64.StdEncoding.DecodeString(bundleB64)
	if err != nil || len(raw) == 0 {
		return proto.Errf(proto.CodeInvalidArgument, "bundle_b64 invalid")
	}
	if branch != "" {
		if strings.HasPrefix(branch, "-") {
			return proto.Errf(proto.CodeInvalidArgument, "invalid branch")
		}
		if _, err := run(ctx, os.TempDir(), nil, nil, "check-ref-format", "--branch", branch); err != nil {
			return proto.Errf(proto.CodeInvalidArgument, "invalid branch: "+branch)
		}
	}
	if st, err := os.Stat(cwd); err != nil {
		if err := os.MkdirAll(cwd, 0o755); err != nil {
			return gitErr(err)
		}
	} else if !st.IsDir() {
		return proto.Errf(proto.CodeInvalidArgument, "cwd is not a directory")
	}
	// Only treat cwd as an existing repo when it is that repo's top level; a
	// parent repository (e.g. a dotfiles repo in $HOME) must never be checked
	// out over.
	if !isRepoRoot(ctx, cwd) {
		ents, _ := os.ReadDir(cwd)
		if len(ents) > 0 {
			return proto.Errf(proto.CodeInvalidArgument, "cwd is not a git repository and not empty")
		}
		if _, err := run(ctx, cwd, nil, nil, "init", "-q"); err != nil {
			return gitErr(err)
		}
	} else if porc, _ := run(ctx, cwd, nil, nil, "status", "--porcelain"); strings.TrimSpace(string(porc)) != "" {
		return proto.Errf(proto.CodeBusy, "target worktree has uncommitted changes")
	}
	tmp, err := os.MkdirTemp("", "lares-node-bundle-")
	if err != nil {
		return gitErr(err)
	}
	defer os.RemoveAll(tmp)
	bf := filepath.Join(tmp, "in.bundle")
	if err := os.WriteFile(bf, raw, 0o600); err != nil {
		return gitErr(err)
	}
	if _, err := run(ctx, cwd, nil, nil, "fetch", "-q", bf, "HEAD"); err != nil {
		return gitErr(err)
	}
	sha, err := run(ctx, cwd, nil, nil, "rev-parse", "FETCH_HEAD^{commit}")
	if err != nil {
		return gitErr(err)
	}
	s := strings.TrimSpace(string(sha))
	if branch != "" && branch != "HEAD" {
		_, err = run(ctx, cwd, nil, nil, "checkout", "-q", "-f", "-B", branch, s)
	} else {
		_, err = run(ctx, cwd, nil, nil, "checkout", "-q", "-f", "--detach", s)
	}
	if err != nil {
		return gitErr(err)
	}
	if strings.TrimSpace(patch) != "" {
		if _, err := run(ctx, cwd, nil, []byte(patch), "apply", "--index", "--binary", "-"); err != nil {
			return gitErr(err)
		}
	}
	return nil
}

const MaxDiffBytes = 1 << 20

// Diff returns changed files and a bounded unified diff for cwd.
func Diff(ctx context.Context, cwd, relPath string, staged bool) (*proto.GitDiffResult, error) {
	if _, err := GetStatus(ctx, cwd); err != nil {
		return nil, err
	}
	if relPath != "" && (strings.HasPrefix(relPath, "-") || filepath.IsAbs(relPath) || strings.Contains(relPath, "..")) {
		return nil, proto.Errf(proto.CodeInvalidArgument, "invalid diff path")
	}
	porc, err := run(ctx, cwd, nil, nil, "status", "--porcelain=v1", "-uall")
	if err != nil {
		return nil, gitErr(err)
	}
	statusMap := map[string]string{}
	for _, line := range strings.Split(string(porc), "\n") {
		if len(line) < 4 {
			continue
		}
		code := strings.TrimSpace(line[:2])
		p := strings.TrimSpace(line[3:])
		if idx := strings.Index(p, " -> "); idx >= 0 {
			p = p[idx+4:]
		}
		p = strings.Trim(p, "\"")
		if p != "" {
			statusMap[filepath.ToSlash(p)] = code
		}
	}

	numArgs := []string{"diff", "--numstat"}
	diffArgs := []string{"diff", "--no-color", "--no-ext-diff"}
	if staged {
		numArgs = append(numArgs, "--cached")
		diffArgs = append(diffArgs, "--cached")
	}
	if relPath != "" {
		numArgs = append(numArgs, "--", relPath)
		diffArgs = append(diffArgs, "--", relPath)
	}
	numOut, _ := run(ctx, cwd, nil, nil, numArgs...)
	numMap := map[string]proto.GitDiffFile{}
	for _, line := range strings.Split(string(numOut), "\n") {
		fields := strings.Split(line, "\t")
		if len(fields) < 3 {
			continue
		}
		p := filepath.ToSlash(fields[2])
		bin := fields[0] == "-" || fields[1] == "-"
		add, _ := strconv.Atoi(fields[0])
		del, _ := strconv.Atoi(fields[1])
		numMap[p] = proto.GitDiffFile{Path: p, Additions: add, Deletions: del, Binary: bin}
	}

	var files []proto.GitDiffFile
	for p, code := range statusMap {
		if relPath != "" && p != filepath.ToSlash(relPath) {
			continue
		}
		f := numMap[p]
		f.Path = p
		switch {
		case code == "??":
			f.Status = "?"
		case strings.Contains(code, "A"):
			f.Status = "A"
		case strings.Contains(code, "D"):
			f.Status = "D"
		case strings.Contains(code, "R"):
			f.Status = "R"
		default:
			f.Status = "M"
		}
		files = append(files, f)
	}

	patchOut, _ := run(ctx, cwd, nil, nil, diffArgs...)
	patchStr := string(patchOut)
	if !staged && relPath != "" && statusMap[filepath.ToSlash(relPath)] == "??" {
		// git diff --no-index exits 1 when differences exist, so ignore exit error when stdout is present.
		unOut, _ := run(ctx, cwd, nil, nil, "diff", "--no-color", "--no-index", "--", "/dev/null", relPath)
		if len(unOut) > 0 {
			patchStr = string(unOut)
		}
	}
	truncated := false
	if len(patchStr) > MaxDiffBytes {
		patchStr = patchStr[:MaxDiffBytes]
		truncated = true
	}
	return &proto.GitDiffResult{
		Cwd:       cwd,
		Branch:    branchOf(ctx, cwd),
		Staged:    staged,
		Files:     files,
		Patch:     patchStr,
		Truncated: truncated,
	}, nil
}
