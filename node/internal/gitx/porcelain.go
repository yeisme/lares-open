package gitx

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	"lares/node/internal/proto"
)

// Porcelain implements the full source-control surface used by the Mira workbench.
// Wire shapes intentionally mirror packages/contracts/src/git-management.ts so the
// Hub can project node results without reshaping:
//
//	GitChangesSnapshot / GitFileChange / GitHunkPatch / GitCommitGraphNode
//	GitBranchItem / GitStashEntry / GitMergeTreePreview
//
// The original Status / Bundle / Apply surface in gitx.go is left untouched.

// Change is one file in a changes snapshot (contract: GitFileChange).
type Change struct {
	Path       string `json:"path"`
	OldPath    string `json:"old_path,omitempty"`
	Status     string `json:"status"` // M | A | D | R | C | U | ?
	Staged     bool   `json:"staged"`
	Conflicted bool   `json:"conflicted"`
	Insertions int    `json:"insertions"`
	Deletions  int    `json:"deletions"`
	Hunks      []Hunk `json:"hunks"`
}

// HunkLine is one line of a hunk patch (contract: GitHunkLine).
type HunkLine struct {
	Kind    string `json:"kind"` // context | add | del
	OldLine int    `json:"old_line,omitempty"`
	NewLine int    `json:"new_line,omitempty"`
	Text    string `json:"text"`
}

// Hunk is a unified-diff hunk with a parsed line list (contract: GitHunkPatch).
type Hunk struct {
	HunkID    string     `json:"hunk_id"`
	Header    string     `json:"header"`
	OldStart  int        `json:"old_start"`
	OldCount  int        `json:"old_count"`
	NewStart  int        `json:"new_start"`
	NewCount  int        `json:"new_count"`
	PatchText string     `json:"patch_text"`
	Lines     []HunkLine `json:"lines"`
}

// ChangesSnapshot is the full working-tree + index snapshot (contract: GitChangesSnapshot).
type ChangesSnapshot struct {
	Schema     string   `json:"schema"`
	RepoRoot   string   `json:"repo_root_label"`
	Branch     string   `json:"branch"`
	HeadSHA    string   `json:"head_sha"`
	Ahead      int      `json:"ahead"`
	Behind     int      `json:"behind"`
	Staged     []Change `json:"staged"`
	Unstaged   []Change `json:"unstaged"`
	Conflicted []Change `json:"conflicted"`
}

// CommitNode is one node of the commit graph (contract: GitCommitGraphNode).
type CommitNode struct {
	SHA        string   `json:"sha"`
	ShortSHA   string   `json:"short_sha"`
	Parents    []string `json:"parents"`
	Lane       int      `json:"lane"`
	Refs       []string `json:"refs"`
	Subject    string   `json:"subject"`
	Author     string   `json:"author"`
	AuthoredAt string   `json:"authored_at"`
}

// Branch is one local or remote branch (contract: GitBranchItem).
type Branch struct {
	Name         string `json:"name"`
	IsCurrent    bool   `json:"is_current"`
	IsRemote     bool   `json:"is_remote"`
	Upstream     string `json:"upstream,omitempty"`
	Ahead        int    `json:"ahead"`
	Behind       int    `json:"behind"`
	WorktreePath string `json:"worktree_path,omitempty"`
}

// Stash is one stash-list entry (contract: GitStashEntry).
type Stash struct {
	Ref       string `json:"ref"`
	Branch    string `json:"branch"`
	Message   string `json:"message"`
	CreatedAt string `json:"created_at,omitempty"`
}

// MergeTree is the result of a no-touch merge preview (contract: GitMergeTreePreview).
type MergeTree struct {
	BaseBranch    string   `json:"base_branch"`
	SourceBranch  string   `json:"source_branch"`
	Clean         bool     `json:"clean"`
	TreeSHA       string   `json:"tree_sha,omitempty"`
	ConflictFiles []string `json:"conflict_files"`
}

// Worktree is one entry of `git worktree list --porcelain`.
type Worktree struct {
	Path      string `json:"path"`
	Branch    string `json:"branch,omitempty"`
	Head      string `json:"head,omitempty"`
	Detached  bool   `json:"detached"`
	Locked    bool   `json:"locked"`
	Prunable  bool   `json:"prunable"`
	Bare      bool   `json:"bare"`
	IsPrimary bool   `json:"is_primary"`
}

// Sync actions.
const (
	SyncFetch  = "fetch"
	SyncPull   = "pull"
	SyncPush   = "push"
	SyncForce  = "force"
	SyncRebase = "rebase"
)

// checkRepo validates that cwd is an absolute path to a git repository.
func checkRepo(cwd string) error {
	if err := checkDir(cwd); err != nil {
		return err
	}
	if _, err := run(context.Background(), cwd, nil, nil, "rev-parse", "--git-dir"); err != nil {
		return proto.Errf(proto.CodeInvalidArgument, "not a git repository: "+cwd)
	}
	return nil
}

// safeRef rejects option injection and malformed refs.
func safeRef(ref string) error {
	if ref == "" {
		return proto.Errf(proto.CodeInvalidArgument, "ref is required")
	}
	if strings.HasPrefix(ref, "-") || strings.ContainsAny(ref, "\x00\n\r") || strings.Contains(ref, "..") || strings.HasSuffix(ref, ".lock") {
		return proto.Errf(proto.CodeInvalidArgument, "invalid ref")
	}
	return nil
}

// safeRelPath rejects option injection, absolute paths and traversal for file paths.
func safeRelPath(p string) error {
	if p == "" {
		return proto.Errf(proto.CodeInvalidArgument, "path is required")
	}
	if strings.HasPrefix(p, "-") || filepath.IsAbs(p) || strings.ContainsRune(p, 0) || strings.HasPrefix(p, "~/") || p == "~" {
		return proto.Errf(proto.CodeInvalidArgument, "invalid path")
	}
	clean := filepath.ToSlash(filepath.Clean(p))
	if clean == ".." || strings.HasPrefix(clean, "../") {
		return proto.Errf(proto.CodeInvalidArgument, "path escapes repository")
	}
	return nil
}

// runCode is run() that also reports the process exit code, for commands whose
// non-zero status is meaningful (git merge-tree exits 1 on conflicts).
func runCode(ctx context.Context, dir string, args ...string) ([]byte, int, error) {
	cmd := exec.CommandContext(ctx, "git", args...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "LC_ALL=C")
	var out, errb bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &errb
	if err := cmd.Run(); err != nil {
		code := -1
		var ee *exec.ExitError
		if errors.As(err, &ee) {
			code = ee.ExitCode()
		}
		return out.Bytes(), code, fmt.Errorf("git %s: %s", args[0], strings.TrimSpace(errb.String()))
	}
	return out.Bytes(), 0, nil
}

func repoRoot(ctx context.Context, cwd string) string {
	out, err := run(ctx, cwd, nil, nil, "rev-parse", "--show-toplevel")
	if err != nil {
		return cwd
	}
	return strings.TrimSpace(string(out))
}

type num struct{ ins, del int }

// numstat parses `git diff --numstat -z`. With -z the record terminator is NUL but
// the counts are still TAB separated: "ins\tdel\tpath" (binary files report "-", kept as 0).
// Rename/copy entries are followed by a NUL-terminated original-path token, which
// has no numeric leading field and is therefore skipped naturally.
func numstat(ctx context.Context, cwd string, staged bool) map[string]num {
	args := []string{"diff", "--numstat", "-z", "-M"}
	if staged {
		args = append(args, "--cached")
	}
	out, _ := run(ctx, cwd, nil, nil, args...)
	res := map[string]num{}
	for _, rec := range strings.Split(strings.TrimRight(string(out), "\x00"), "\x00") {
		f := strings.SplitN(rec, "\t", 3)
		if len(f) < 3 || !isNumOrDash(f[0]) || !isNumOrDash(f[1]) {
			continue
		}
		res[f[2]] = num{parseCount(f[0]), parseCount(f[1])}
	}
	return res
}

func isNumOrDash(s string) bool {
	if s == "-" {
		return true
	}
	_, err := strconv.Atoi(s)
	return err == nil
}

func parseCount(s string) int {
	n, err := strconv.Atoi(s)
	if err != nil {
		return 0
	}
	if n < 0 {
		return 0
	}
	return n
}

type porcelainRec struct {
	path, origPath        string
	indexStatus, wtStatus byte
	untracked, conflict   bool
}

// parsePorcelainV2 parses `git status --porcelain=v2 -z --branch`.
// In -z mode every record is NUL-terminated and rename/copy records carry
// "path\0origPath" (the separator is NUL, not a space), so records are
// tokenised by NUL and reassembled in order.
func parsePorcelainV2(out []byte) []porcelainRec {
	toks := strings.Split(string(out), "\x00")
	var recs []porcelainRec
	for i := 0; i < len(toks); i++ {
		t := toks[i]
		if t == "" {
			continue
		}
		switch t[0] {
		case '#':
			continue
		case '?':
			if len(t) > 2 {
				recs = append(recs, porcelainRec{path: t[2:], untracked: true})
			}
		case 'u':
			// u <xy> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
			f := strings.SplitN(t, " ", 11)
			r := porcelainRec{conflict: true, indexStatus: 'U', wtStatus: 'U'}
			if len(f) == 11 {
				r.path = f[10]
			}
			recs = append(recs, r)
		case '1':
			// 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
			f := strings.SplitN(t, " ", 9)
			if len(f) < 9 || len(f[1]) != 2 {
				continue
			}
			recs = append(recs, porcelainRec{path: f[8], indexStatus: f[1][0], wtStatus: f[1][1]})
		case '2':
			// 2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path>\0<origPath>
			f := strings.SplitN(t, " ", 10)
			if len(f) < 10 || len(f[1]) != 2 {
				continue
			}
			r := porcelainRec{path: f[9], indexStatus: f[1][0], wtStatus: f[1][1]}
			if i+1 < len(toks) {
				i++
				r.origPath = toks[i]
			}
			recs = append(recs, r)
		}
	}
	return recs
}

func statusOf(r porcelainRec) string {
	switch {
	case r.indexStatus == 'A' || r.wtStatus == 'A':
		return "A"
	case r.indexStatus == 'D' || r.wtStatus == 'D':
		return "D"
	case r.indexStatus == 'R' || r.wtStatus == 'R' || r.origPath != "":
		return "R"
	case r.indexStatus == 'C' || r.wtStatus == 'C':
		return "C"
	default:
		return "M"
	}
}

// Changes parses `git status --porcelain=v2 -z --branch` into staged / unstaged /
// untracked / conflicted groups with per-file numstat, plus branch and ahead/behind.
func Changes(ctx context.Context, cwd string) (*ChangesSnapshot, error) {
	if err := checkRepo(cwd); err != nil {
		return nil, err
	}
	out, err := run(ctx, cwd, nil, nil, "status", "--porcelain=v2", "-z", "--branch", "--untracked-files=all")
	if err != nil {
		return nil, gitErr(err)
	}
	c := &ChangesSnapshot{Schema: "lares.git_changes.v1", RepoRoot: repoRoot(ctx, cwd), HeadSHA: headOf(ctx, cwd),
		Staged: []Change{}, Unstaged: []Change{}, Conflicted: []Change{}}
	c.Branch = branchOf(ctx, cwd)
	if c.Branch == "" && c.HeadSHA != "" {
		c.Branch = "HEAD"
	}
	// Header lines are "# branch.oid <sha>", "# branch.head <name>", "# branch.upstream <up>", "# branch.ab +A -B".
	for _, tok := range strings.Split(string(out), "\x00") {
		if strings.HasPrefix(tok, "# branch.ab ") {
			f := strings.Fields(strings.TrimPrefix(tok, "# branch.ab "))
			if len(f) == 2 {
				c.Ahead, _ = strconv.Atoi(strings.TrimPrefix(f[0], "+"))
				c.Behind, _ = strconv.Atoi(strings.TrimPrefix(f[1], "-"))
			}
		}
	}
	numIdx := numstat(ctx, cwd, true)
	numWt := numstat(ctx, cwd, false)
	for _, r := range parsePorcelainV2(out) {
		if r.conflict {
			c.Conflicted = append(c.Conflicted, Change{Path: r.path, Status: "U", Staged: true, Conflicted: true, Hunks: []Hunk{}})
			continue
		}
		if r.untracked {
			c.Unstaged = append(c.Unstaged, Change{Path: r.path, Status: "?", Hunks: []Hunk{}})
			continue
		}
		staged := r.indexStatus != '.'
		unstaged := r.wtStatus != '.'
		mk := func(isStaged bool) Change {
			n := numWt[r.path]
			if isStaged {
				n = numIdx[r.path]
				if _, ok := numIdx[r.path]; !ok && r.origPath != "" {
					n = numIdx[r.origPath]
				}
			}
			return Change{Path: r.path, OldPath: r.origPath, Status: statusOf(r), Staged: isStaged, Insertions: n.ins, Deletions: n.del, Hunks: []Hunk{}}
		}
		if staged {
			c.Staged = append(c.Staged, mk(true))
		}
		if unstaged {
			c.Unstaged = append(c.Unstaged, mk(false))
		}
	}
	sortChanges(c.Staged)
	sortChanges(c.Unstaged)
	sortChanges(c.Conflicted)
	return c, nil
}

func sortChanges(list []Change) {
	sort.SliceStable(list, func(i, j int) bool { return list[i].Path < list[j].Path })
}

// FileHunks returns the parsed hunks of one file's unified diff (staged or worktree).
func FileHunks(ctx context.Context, cwd, relPath string, staged bool) ([]Hunk, error) {
	if err := checkRepo(cwd); err != nil {
		return nil, err
	}
	if err := safeRelPath(relPath); err != nil {
		return nil, err
	}
	args := []string{"diff", "--no-color", "--no-ext-diff", "--unified=3"}
	if staged {
		args = append(args, "--cached")
	} else if isUntracked(ctx, cwd, relPath) {
		args = []string{"diff", "--no-color", "--no-index", "--", os.DevNull, relPath}
	}
	args = append(args, "--", relPath)
	patch, err := run(ctx, cwd, nil, nil, args...)
	if err != nil && len(patch) == 0 {
		return nil, gitErr(err)
	}
	return parseHunks(relPath, string(patch)), nil
}

func isUntracked(ctx context.Context, cwd, relPath string) bool {
	out, err := run(ctx, cwd, nil, nil, "ls-files", "--others", "--exclude-standard", "--", relPath)
	return err == nil && strings.TrimSpace(string(out)) != ""
}

// hunkID derives a stable, path-qualified id from the hunk header so the Hub can
// address hunks across refreshes ("<path>@<hash>").
func hunkID(path, header string) string {
	sum := 0
	for _, b := range []byte(path + "|" + header) {
		sum = sum*31 + int(b)
	}
	return fmt.Sprintf("%s@%08x", path, uint32(sum))
}

// parseHunks splits a unified diff into hunks with per-line metadata.
func parseHunks(path, patch string) []Hunk {
	var hunks []Hunk
	var cur *Hunk
	flush := func() {
		if cur != nil {
			hunks = append(hunks, *cur)
			cur = nil
		}
	}
	lines := strings.Split(patch, "\n")
	for i := 0; i < len(lines); i++ {
		l := lines[i]
		if strings.HasPrefix(l, "@@ ") {
			flush()
			h := Hunk{Lines: []HunkLine{}}
			rest := strings.TrimPrefix(l, "@@ ")
			end := strings.Index(rest, " @@")
			if end < 0 {
				continue
			}
			h.Header = "@@ " + rest[:end] + " @@"
			h.HunkID = hunkID(path, h.Header)
			fmt.Sscanf(rest, "-%d,%d +%d,%d", &h.OldStart, &h.OldCount, &h.NewStart, &h.NewCount)
			cur = &h
			continue
		}
		if cur == nil {
			continue
		}
		if i == len(lines)-1 && l == "" {
			break
		}
		if strings.HasPrefix(l, "\\ No newline at end of file") {
			cur.PatchText += l + "\n"
			continue
		}
		if len(l) == 0 {
			l = " "
		}
		switch l[0] {
		case ' ', '+', '-':
		default:
			continue
		}
		hl := HunkLine{Text: l[1:]}
		switch l[0] {
		case ' ':
			hl.Kind = "context"
		case '+':
			hl.Kind = "add"
		case '-':
			hl.Kind = "del"
		}
		cur.Lines = append(cur.Lines, hl)
		cur.PatchText += l + "\n"
	}
	flush()
	// Second pass: assign line numbers now that counts are known.
	for hi := range hunks {
		h := &hunks[hi]
		old, nw := h.OldStart, h.NewStart
		if h.OldCount == 0 {
			old--
		}
		if h.NewCount == 0 {
			nw--
		}
		for li := range h.Lines {
			switch h.Lines[li].Kind {
			case "context":
				h.Lines[li].OldLine, h.Lines[li].NewLine = old, nw
				old++
				nw++
			case "add":
				h.Lines[li].NewLine = nw
				nw++
			case "del":
				h.Lines[li].OldLine = old
				old++
			}
		}
	}
	return hunks
}

// buildPatch reconstructs an applyable unified diff from a file header plus selected hunks.
func buildPatch(diffHeader string, hunks []Hunk) string {
	var b strings.Builder
	b.WriteString(diffHeader)
	for _, h := range hunks {
		b.WriteString(h.Header + "\n")
		b.WriteString(h.PatchText)
	}
	return b.String()
}

// diffHeader returns the "diff --git a/x b/x" + "--- a/x" + "+++ b/x" preamble of a file's diff.
func diffHeader(ctx context.Context, cwd, relPath string, staged bool) (string, error) {
	args := []string{"diff", "--no-color", "--no-ext-diff", "--unified=0"}
	if staged {
		args = append(args, "--cached")
	} else if isUntracked(ctx, cwd, relPath) {
		args = []string{"diff", "--no-color", "--no-index", "--", os.DevNull, relPath}
	}
	args = append(args, "--", relPath)
	out, err := run(ctx, cwd, nil, nil, args...)
	if err != nil && len(out) == 0 {
		return "", gitErr(err)
	}
	var b strings.Builder
	for _, l := range strings.Split(string(out), "\n") {
		if strings.HasPrefix(l, "@@") {
			break
		}
		b.WriteString(l + "\n")
	}
	return b.String(), nil
}

// StageFile stages one file (adds untracked content too).
func StageFile(ctx context.Context, cwd, relPath string) error {
	if err := checkRepo(cwd); err != nil {
		return err
	}
	if err := safeRelPath(relPath); err != nil {
		return err
	}
	_, err := run(ctx, cwd, nil, nil, "add", "--", relPath)
	if err != nil {
		return gitErr(err)
	}
	return nil
}

// UnstageFile removes one file from the index (keeps worktree content).
func UnstageFile(ctx context.Context, cwd, relPath string) error {
	if err := checkRepo(cwd); err != nil {
		return err
	}
	if err := safeRelPath(relPath); err != nil {
		return err
	}
	if _, err := run(ctx, cwd, nil, nil, "rev-parse", "--verify", "-q", "HEAD"); err != nil {
		// No commits yet: the index can only be emptied with rm --cached.
		if _, err := run(ctx, cwd, nil, nil, "rm", "--cached", "-q", "--", relPath); err != nil {
			return gitErr(err)
		}
		return nil
	}
	if _, err := run(ctx, cwd, nil, nil, "restore", "--staged", "--", relPath); err != nil {
		return gitErr(err)
	}
	return nil
}

// StageHunk stages selected hunks of a worktree diff via `git apply --cached`.
func StageHunk(ctx context.Context, cwd, relPath, hunkIDSel string) error {
	return applyHunks(ctx, cwd, relPath, hunkIDSel, false, false)
}

// UnstageHunk removes selected hunks from the index via `git apply --cached --reverse`.
func UnstageHunk(ctx context.Context, cwd, relPath, hunkIDSel string) error {
	return applyHunks(ctx, cwd, relPath, hunkIDSel, true, true)
}

func applyHunks(ctx context.Context, cwd, relPath, hunkIDSel string, staged, reverse bool) error {
	if err := checkRepo(cwd); err != nil {
		return err
	}
	if err := safeRelPath(relPath); err != nil {
		return err
	}
	if hunkIDSel == "" {
		return proto.Errf(proto.CodeInvalidArgument, "hunk_id is required")
	}
	hunks, err := FileHunks(ctx, cwd, relPath, staged)
	if err != nil {
		return err
	}
	var chosen []Hunk
	for _, h := range hunks {
		if id := hunkID(relPath, h.Header); id == hunkIDSel || h.Header == hunkIDSel {
			chosen = append(chosen, h)
		}
	}
	// An unstage id may have been issued against the worktree diff (before staging).
	// The same content is what the index holds, so a reverse apply of that hunk is valid.
	if len(chosen) == 0 && reverse && staged {
		if wt, werr := FileHunks(ctx, cwd, relPath, false); werr == nil {
			for _, h := range wt {
				if id := hunkID(relPath, h.Header); id == hunkIDSel || h.Header == hunkIDSel {
					chosen = append(chosen, h)
				}
			}
		}
	}
	if len(chosen) == 0 {
		return proto.Errf(proto.CodeNotFound, "hunk not found: "+hunkIDSel)
	}
	header, err := diffHeader(ctx, cwd, relPath, staged)
	if err != nil {
		return err
	}
	patch := buildPatch(header, chosen)
	args := []string{"apply", "--cached", "--recount", "--whitespace=nowarn"}
	if reverse {
		args = append(args, "--reverse")
	}
	if _, err := run(ctx, cwd, nil, []byte(patch), args...); err != nil {
		return gitErr(err)
	}
	return nil
}

// Commit creates (or amends) a commit from the current index.
func Commit(ctx context.Context, cwd, message string, amend bool) (string, error) {
	if err := checkRepo(cwd); err != nil {
		return "", err
	}
	message = strings.TrimSpace(message)
	if message == "" {
		return "", proto.Errf(proto.CodeInvalidArgument, "commit message is required")
	}
	args := []string{"commit", "-q", "--no-verify", "-m", message}
	if amend {
		if _, err := run(ctx, cwd, nil, nil, "rev-parse", "--verify", "-q", "HEAD"); err != nil {
			return "", proto.Errf(proto.CodeInvalidArgument, "cannot amend: repository has no commits")
		}
		args = append(args, "--amend")
	}
	if _, err := run(ctx, cwd, nil, nil, args...); err != nil {
		return "", gitErr(err)
	}
	sha, err := run(ctx, cwd, nil, nil, "rev-parse", "HEAD")
	if err != nil {
		return "", gitErr(err)
	}
	return strings.TrimSpace(string(sha)), nil
}

// Graph parses `git log --format=... --parents --decorate` into commit graph nodes
// with a lane assignment so the Hub can render rails without further parsing.
func Graph(ctx context.Context, cwd string, limit int) ([]CommitNode, error) {
	if err := checkRepo(cwd); err != nil {
		return nil, err
	}
	if limit <= 0 {
		limit = 200
	}
	if limit > 2000 {
		limit = 2000
	}
	// unit-separator delimited fields; refs are comma separated (a ref name cannot contain a comma).
	// An unborn HEAD has no log at all: that is an empty graph, not an error.
	if _, err := run(ctx, cwd, nil, nil, "rev-parse", "--verify", "-q", "HEAD^{commit}"); err != nil {
		return []CommitNode{}, nil
	}
	out, err := run(ctx, cwd, nil, nil, "log", "-n", strconv.Itoa(limit), "--date-order",
		"--format=%H%x1f%h%x1f%P%x1f%an%x1f%aI%x1f%D%x1f%s", "--")
	if err != nil {
		return nil, gitErr(err)
	}
	var nodes []CommitNode
	// Lane assignment for graph rails: a commit inherits the lane of its first
	// parent (a linear run stays on one rail); a merge's extra parents take the
	// next free lane; a root/branch start takes the next free lane.
	laneOf := map[string]int{}
	isFree := func(l int) bool {
		for _, v := range laneOf {
			if v == l {
				return false
			}
		}
		return true
	}
	nextFree := func() int {
		for l := 0; ; l++ {
			if isFree(l) {
				return l
			}
		}
	}
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		if line == "" {
			continue
		}
		f := strings.Split(line, "\x1f")
		if len(f) < 7 {
			continue
		}
		n := CommitNode{SHA: f[0], ShortSHA: f[1], Parents: []string{}, Refs: []string{}, Author: f[3], AuthoredAt: f[4], Subject: f[6]}
		if p := strings.TrimSpace(f[2]); p != "" {
			n.Parents = strings.Fields(p)
		}
		if d := strings.TrimSpace(f[5]); d != "" {
			n.Refs = decorateRefs(d)
		}
		lane, inherited := laneOf[n.SHA]
		if !inherited {
			lane = nextFree()
		}
		n.Lane = lane
		delete(laneOf, n.SHA)
		for pi, p := range n.Parents {
			if _, taken := laneOf[p]; taken {
				continue
			}
			if pi == 0 {
				laneOf[p] = lane
			} else {
				laneOf[p] = nextFree()
			}
		}
		nodes = append(nodes, n)
	}
	return nodes, nil
}

func decorateRefs(d string) []string {
	var refs []string
	for _, r := range strings.Split(d, ",") {
		r = strings.TrimSpace(r)
		if r == "" || r == "HEAD" {
			continue
		}
		refs = append(refs, r)
	}
	return refs
}

// ListBranches returns local and remote-tracking branches with ahead/behind against upstream.
func ListBranches(ctx context.Context, cwd string) ([]Branch, error) {
	if err := checkRepo(cwd); err != nil {
		return nil, err
	}
	out, err := run(ctx, cwd, nil, nil, "for-each-ref", "--format=%(refname:short)%1f%(refname)%1f%(HEAD)%1f%(upstream:short)%1f%(upstream:track)%1f%(worktreepath)%1f%(objectname)", "refs/heads", "refs/remotes")
	if err != nil {
		return nil, gitErr(err)
	}
	var list []Branch
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		if line == "" {
			continue
		}
		f := strings.Split(line, "\x1f")
		if len(f) < 7 {
			continue
		}
		b := Branch{Name: f[0], Upstream: f[3], WorktreePath: f[5], IsRemote: strings.HasPrefix(f[1], "refs/remotes/"), IsCurrent: f[2] == "*"}
		if f[4] != "" {
			parseTrack(f[4], &b)
		}
		list = append(list, b)
	}
	// An unborn branch has no ref yet; surface it so the UI can show its name.
	if cur := branchOf(ctx, cwd); cur != "" {
		found := false
		for _, b := range list {
			if b.IsCurrent {
				found = true
			}
		}
		if !found {
			list = append(list, Branch{Name: cur, IsCurrent: true})
		}
	}
	sort.SliceStable(list, func(i, j int) bool {
		if list[i].IsRemote != list[j].IsRemote {
			return !list[i].IsRemote
		}
		return list[i].Name < list[j].Name
	})
	return list, nil
}

func parseTrack(track string, b *Branch) {
	// e.g. "[ahead 2, behind 3]", "[ahead 1]", "[behind 4]", "[gone]"
	f := strings.Fields(strings.Trim(track, "[]"))
	for i := 0; i+1 < len(f); i += 2 {
		n, _ := strconv.Atoi(f[i+1])
		switch f[i] {
		case "ahead":
			b.Ahead = n
		case "behind":
			b.Behind = n
		}
	}
}

// CreateBranch creates and optionally checks out a new branch.
func CreateBranch(ctx context.Context, cwd, name, startPoint string, checkout bool) error {
	if err := checkRepo(cwd); err != nil {
		return err
	}
	if err := safeRef(name); err != nil {
		return err
	}
	if _, err := run(ctx, os.TempDir(), nil, nil, "check-ref-format", "--branch", name); err != nil {
		return proto.Errf(proto.CodeInvalidArgument, "invalid branch name: "+name)
	}
	args := []string{"branch", name}
	if startPoint != "" {
		if err := safeRef(startPoint); err != nil {
			return err
		}
		args = append(args, startPoint)
	}
	if _, err := run(ctx, cwd, nil, nil, args...); err != nil {
		return gitErr(err)
	}
	if checkout {
		return CheckoutBranch(ctx, cwd, name, false)
	}
	return nil
}

// CheckoutBranch switches branches; force discards local modifications (destructive, guarded by caller).
func CheckoutBranch(ctx context.Context, cwd, name string, force bool) error {
	if err := checkRepo(cwd); err != nil {
		return err
	}
	if err := safeRef(name); err != nil {
		return err
	}
	args := []string{"checkout", "-q"}
	if force {
		args = append(args, "--force")
	}
	// No "--" separator here: it would make git treat the branch as a pathspec.
	// The name is already validated by safeRef against option injection.
	if _, err := run(ctx, cwd, nil, nil, append(args, name)...); err != nil {
		return gitErr(err)
	}
	return nil
}

// DeleteBranch removes a branch; unmerged branches need force (guarded by caller).
func DeleteBranch(ctx context.Context, cwd, name string, force bool) error {
	if err := checkRepo(cwd); err != nil {
		return err
	}
	if err := safeRef(name); err != nil {
		return err
	}
	flag := "-d"
	if force {
		flag = "-D"
	}
	if _, err := run(ctx, cwd, nil, nil, "branch", flag, "--", name); err != nil {
		return gitErr(err)
	}
	return nil
}

// ListStashes parses the stash list.
func ListStashes(ctx context.Context, cwd string) ([]Stash, error) {
	if err := checkRepo(cwd); err != nil {
		return nil, err
	}
	out, err := run(ctx, cwd, nil, nil, "stash", "list", "--format=%gd%x1f%gs%x1f%ci")
	if err != nil {
		return []Stash{}, nil
	}
	var list []Stash
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		if line == "" {
			continue
		}
		f := strings.SplitN(line, "\x1f", 3)
		s := Stash{Ref: f[0]}
		if len(f) > 1 {
			s.Message = f[1]
			// "%gs" renders as "On <branch>: <message>" (or "WIP on <branch>: ...").
			if i := strings.Index(f[1], ": "); i >= 0 {
				s.Branch = strings.TrimPrefix(strings.TrimPrefix(f[1][:i], "On "), "WIP on ")
			}
		}
		if len(f) > 2 {
			s.CreatedAt = strings.TrimSpace(f[2])
		}
		list = append(list, s)
	}
	return list, nil
}

// PushStash stashes worktree + index changes (optionally untracked files).
func PushStash(ctx context.Context, cwd, message string, includeUntracked bool) (*Stash, error) {
	if err := checkRepo(cwd); err != nil {
		return nil, err
	}
	args := []string{"stash", "push", "-q"}
	if includeUntracked {
		args = append(args, "-u")
	}
	if message != "" {
		args = append(args, "-m", message)
	}
	if _, err := run(ctx, cwd, nil, nil, args...); err != nil {
		return nil, gitErr(err)
	}
	list, err := ListStashes(ctx, cwd)
	if err != nil || len(list) == 0 {
		return nil, proto.Errf(proto.CodeInternal, "stash was not recorded")
	}
	return &list[0], nil
}

// ApplyStash applies a stash without dropping it.
func ApplyStash(ctx context.Context, cwd, ref string) error { return stashOp(ctx, cwd, "apply", ref) }

// PopStash applies and drops the topmost (or named) stash.
func PopStash(ctx context.Context, cwd, ref string) error { return stashOp(ctx, cwd, "pop", ref) }

// DropStash discards a stash entry.
func DropStash(ctx context.Context, cwd, ref string) error { return stashOp(ctx, cwd, "drop", ref) }

func stashOp(ctx context.Context, cwd, op, ref string) error {
	if err := checkRepo(cwd); err != nil {
		return err
	}
	args := []string{"stash", op, "-q"}
	if ref != "" {
		if strings.ContainsAny(ref, "\x00\n\r") || strings.HasPrefix(ref, "-") {
			return proto.Errf(proto.CodeInvalidArgument, "invalid stash ref")
		}
		args = append(args, ref)
	}
	if _, err := run(ctx, cwd, nil, nil, args...); err != nil {
		return gitErr(err)
	}
	return nil
}

// Sync runs fetch / pull / push against the branch upstream. Force push requires
// confirmDestructive; a pull is never rebased implicitly (fast-forward only).
func Sync(ctx context.Context, cwd, action string, confirmDestructive bool) (string, error) {
	if err := checkRepo(cwd); err != nil {
		return "", err
	}
	switch action {
	case SyncFetch:
		if _, err := run(ctx, cwd, nil, nil, "fetch", "--prune", "--quiet"); err != nil {
			return "", gitErr(err)
		}
		return "fetched", nil
	case SyncPull:
		if _, err := run(ctx, cwd, nil, nil, "pull", "--ff-only", "--quiet"); err != nil {
			return "", gitErr(err)
		}
		return "pulled", nil
	case SyncPush:
		if _, err := run(ctx, cwd, nil, nil, "push", "--quiet"); err != nil {
			return "", gitErr(err)
		}
		return "pushed", nil
	case SyncForce, "force_push":
		if !confirmDestructive {
			return "", proto.Errf(proto.CodeInvalidArgument, "force push is destructive and requires confirm_destructive: true")
		}
		if _, err := run(ctx, cwd, nil, nil, "push", "--force-with-lease", "--quiet"); err != nil {
			return "", gitErr(err)
		}
		return "force_pushed", nil
	default:
		return "", proto.Errf(proto.CodeInvalidArgument, "unsupported sync action: "+action)
	}
}

// MergeTreeDryRun detects conflicts between baseRef and headRef without touching
// the working tree or index. Uses `git merge-tree --write-tree` (git >= 2.38) and
// falls back to the legacy three-way `merge-tree <base> <ours> <theirs>` form.
func MergeTreeDryRun(ctx context.Context, cwd, baseRef, headRef string) (*MergeTree, error) {
	if err := checkRepo(cwd); err != nil {
		return nil, err
	}
	for _, r := range []string{baseRef, headRef} {
		if err := safeRef(r); err != nil {
			return nil, err
		}
	}
	m := &MergeTree{BaseBranch: baseRef, SourceBranch: headRef, ConflictFiles: []string{}}
	resolve := func(ref string) (string, error) {
		out, err := run(ctx, cwd, nil, nil, "rev-parse", "--verify", "--quiet", ref+"^{commit}")
		if err != nil {
			return "", proto.Errf(proto.CodeNotFound, "ref not found: "+ref)
		}
		return strings.TrimSpace(string(out)), nil
	}
	base, err := resolve(baseRef)
	if err != nil {
		return nil, err
	}
	head, err := resolve(headRef)
	if err != nil {
		return nil, err
	}
	// New form: exit 0 = clean, 1 = conflicts (tree on line 1, then conflicted file info).
	out, code, runErr := runCode(ctx, cwd, "merge-tree", "--write-tree", "--name-only", base, head)
	if runErr == nil || (code == 1 && len(out) > 0) {
		lines := strings.Split(strings.TrimSpace(string(out)), "\n")
		if len(lines) > 0 {
			m.TreeSHA = strings.TrimSpace(lines[0])
		}
		// Conflict file names follow the tree line, one per line, up to the blank
		// separator; after it comes a human-readable informational message block.
		for _, l := range lines[1:] {
			l = strings.TrimSpace(l)
			if l == "" {
				break
			}
			m.ConflictFiles = append(m.ConflictFiles, l)
		}
		m.Clean = code == 0 && len(m.ConflictFiles) == 0
		return m, nil
	}
	// Legacy fallback: `merge-tree <base-tree> <branch1> <branch2>` prints conflict markers.
	mergeBase, mbErr := run(ctx, cwd, nil, nil, "merge-base", base, head)
	if mbErr != nil {
		return nil, gitErr(mbErr)
	}
	legacy, lErr := run(ctx, cwd, nil, nil, "merge-tree", strings.TrimSpace(string(mergeBase)), base, head)
	if lErr != nil {
		return nil, gitErr(lErr)
	}
	m.ConflictFiles = legacyConflictFiles(string(legacy))
	m.Clean = len(m.ConflictFiles) == 0
	return m, nil
}

// legacyConflictFiles extracts file paths from the legacy three-way merge-tree
// output, whose conflicted entries carry "  our " / "  their " / "  base " lines.
func legacyConflictFiles(out string) []string {
	seen := map[string]bool{}
	var files []string
	for _, l := range strings.Split(out, "\n") {
		f := strings.Fields(l)
		if len(f) >= 4 && (f[0] == "our" || f[0] == "their" || f[0] == "base") {
			p := f[len(f)-1]
			if !seen[p] {
				seen[p] = true
				files = append(files, p)
			}
		}
	}
	return files
}

// WorktreeList parses `git worktree list --porcelain`.
func WorktreeList(ctx context.Context, cwd string) ([]Worktree, error) {
	if err := checkRepo(cwd); err != nil {
		return nil, err
	}
	out, err := run(ctx, cwd, nil, nil, "worktree", "list", "--porcelain")
	if err != nil {
		return nil, gitErr(err)
	}
	var list []Worktree
	var cur *Worktree
	for _, l := range strings.Split(string(out), "\n") {
		switch {
		case strings.HasPrefix(l, "worktree "):
			if cur != nil {
				list = append(list, *cur)
			}
			cur = &Worktree{Path: strings.TrimPrefix(l, "worktree ")}
		case cur == nil:
			continue
		case l == "bare":
			cur.Bare = true
		case l == "detached":
			cur.Detached = true
		case l == "locked":
			cur.Locked = true
		case strings.HasPrefix(l, "locked "):
			cur.Locked = true
		case l == "prunable":
			cur.Prunable = true
		case strings.HasPrefix(l, "branch "):
			cur.Branch = strings.TrimPrefix(strings.TrimPrefix(l, "branch "), "refs/heads/")
		case strings.HasPrefix(l, "HEAD "):
			cur.Head = strings.TrimPrefix(l, "HEAD ")
		case l == "":
			if cur != nil {
				list = append(list, *cur)
				cur = nil
			}
		}
	}
	if cur != nil {
		list = append(list, *cur)
	}
	// The first entry is always the main worktree.
	for i := range list {
		list[i].IsPrimary = i == 0
	}
	return list, nil
}

// WorktreeAdd creates a new worktree for branch at path (creating the branch from startPoint when missing).
func WorktreeAdd(ctx context.Context, cwd, path, branch, startPoint string) (*Worktree, error) {
	if err := checkRepo(cwd); err != nil {
		return nil, err
	}
	if err := safeRef(branch); err != nil {
		return nil, err
	}
	if path == "" || !filepath.IsAbs(path) {
		return nil, proto.Errf(proto.CodeInvalidArgument, "worktree path must be absolute")
	}
	args := []string{"worktree", "add", "-q"}
	if _, err := run(ctx, cwd, nil, nil, "rev-parse", "--verify", "--quiet", "refs/heads/"+branch); err != nil {
		// git worktree add [-b <new-branch>] <path> [<commit-ish>]
		args = append(args, "-b", branch)
	}
	args = append(args, path)
	if startPoint != "" {
		if err := safeRef(startPoint); err != nil {
			return nil, err
		}
		args = append(args, startPoint)
	}
	if _, err := run(ctx, cwd, nil, nil, args...); err != nil {
		return nil, gitErr(err)
	}
	list, err := WorktreeList(ctx, cwd)
	if err != nil {
		return nil, err
	}
	want := samePath(path)
	for i := range list {
		if samePath(list[i].Path) == want {
			return &list[i], nil
		}
	}
	return nil, proto.Errf(proto.CodeInternal, "worktree was not listed after add")
}

// samePath compares two paths after symlink resolution (git reports real paths;
// macOS temp dirs are symlinked).
func samePath(p string) string {
	if r, err := filepath.EvalSymlinks(p); err == nil {
		return filepath.Clean(r)
	}
	return filepath.Clean(p)
}

// WorktreeRemove removes a worktree; force is required for dirty or locked worktrees (guarded by caller).
func WorktreeRemove(ctx context.Context, cwd, path string, force bool) error {
	if err := checkRepo(cwd); err != nil {
		return err
	}
	if path == "" || !filepath.IsAbs(path) {
		return proto.Errf(proto.CodeInvalidArgument, "worktree path must be absolute")
	}
	args := []string{"worktree", "remove"}
	if force {
		args = append(args, "--force")
	}
	if _, err := run(ctx, cwd, nil, nil, append(args, path)...); err != nil {
		return gitErr(err)
	}
	return nil
}
