package gitx

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"lares/node/internal/proto"
)

// newRepo creates a real git repository with one commit on main.
func newRepo(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	git(t, dir, "init", "-q", "-b", "main")
	write(t, filepath.Join(dir, "README.md"), []byte("readme\n"))
	git(t, dir, "add", ".")
	git(t, dir, "commit", "-qm", "init")
	return dir
}

func commitAll(t *testing.T, dir, msg string) string {
	t.Helper()
	git(t, dir, "add", "-A")
	git(t, dir, "commit", "-qm", msg)
	return strings.TrimSpace(git(t, dir, "rev-parse", "HEAD"))
}

func find(t *testing.T, list []Change, path string) Change {
	t.Helper()
	for _, c := range list {
		if c.Path == path {
			return c
		}
	}
	t.Fatalf("%s not found in %+v", path, list)
	return Change{}
}

func findBranch(t *testing.T, list []Branch, name string) Branch {
	t.Helper()
	for _, b := range list {
		if b.Name == name {
			return b
		}
	}
	t.Fatalf("branch %s not found in %+v", name, list)
	return Branch{}
}

func TestChangesGroupsStagedUnstagedUntrackedAndConflicted(t *testing.T) {
	ctx := context.Background()
	dir := newRepo(t)
	// staged new file
	write(t, filepath.Join(dir, "staged.txt"), []byte("a\nb\n"))
	git(t, dir, "add", "staged.txt")
	// unstaged modification of a tracked file with two hunks
	write(t, filepath.Join(dir, "README.md"), []byte("readme\nmore\n"))
	// untracked file (ignored files must not appear)
	write(t, filepath.Join(dir, "untracked.txt"), []byte("u\n"))
	write(t, filepath.Join(dir, ".gitignore"), []byte("ignored.log\n"))
	git(t, dir, "add", ".gitignore")
	write(t, filepath.Join(dir, "ignored.log"), []byte("x"))

	c, err := Changes(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	if c.Schema != "lares.git_changes.v1" || c.Branch != "main" || c.HeadSHA == "" {
		t.Fatalf("snapshot meta %+v", c)
	}
	// macOS temp dirs are symlinked; the repo root must be git's real toplevel.
	wantRoot := strings.TrimSpace(git(t, dir, "rev-parse", "--show-toplevel"))
	if c.RepoRoot != wantRoot {
		t.Fatalf("repo root = %q, want %q", c.RepoRoot, wantRoot)
	}
	if len(c.Staged) != 2 { // staged.txt + .gitignore
		t.Fatalf("staged = %+v", c.Staged)
	}
	s := find(t, c.Staged, "staged.txt")
	if s.Status != "A" || !s.Staged || s.Insertions != 2 {
		t.Fatalf("staged.txt = %+v", s)
	}
	if len(c.Unstaged) != 2 {
		t.Fatalf("unstaged = %+v", c.Unstaged)
	}
	m := find(t, c.Unstaged, "README.md")
	if m.Status != "M" || m.Staged || m.Insertions != 1 || m.Deletions != 0 {
		t.Fatalf("README.md = %+v", m)
	}
	if u := find(t, c.Unstaged, "untracked.txt"); u.Status != "?" || u.Staged {
		t.Fatalf("untracked.txt = %+v", u)
	}
	for _, l := range [][]Change{c.Staged, c.Unstaged} {
		for _, ch := range l {
			if strings.Contains(ch.Path, "ignored.log") {
				t.Fatalf("ignored file leaked: %+v", ch)
			}
		}
	}
	if len(c.Conflicted) != 0 {
		t.Fatalf("conflicted = %+v", c.Conflicted)
	}
	// A file both staged and further edited appears in both groups.
	write(t, filepath.Join(dir, "staged.txt"), []byte("a\nb\nc\n"))
	c, _ = Changes(ctx, dir)
	if find(t, c.Staged, "staged.txt").Status != "A" || find(t, c.Unstaged, "staged.txt").Status != "A" {
		t.Fatalf("partially staged file should be in both groups: %+v / %+v", c.Staged, c.Unstaged)
	}
}

func TestChangesDetectsRenameAndConflict(t *testing.T) {
	ctx := context.Background()
	dir := newRepo(t)
	write(t, filepath.Join(dir, "a.txt"), []byte("one\ntwo\nthree\n"))
	commitAll(t, dir, "a")
	git(t, dir, "mv", "a.txt", "b.txt")
	c, err := Changes(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	r := find(t, c.Staged, "b.txt")
	if r.Status != "R" || r.OldPath != "a.txt" {
		t.Fatalf("rename = %+v", r)
	}

	// Conflict: both branches edit the same line.
	git(t, dir, "commit", "-qm", "rename")
	git(t, dir, "checkout", "-qb", "feature")
	write(t, filepath.Join(dir, "b.txt"), []byte("theirs\n"))
	git(t, dir, "commit", "-qam", "theirs")
	git(t, dir, "checkout", "-q", "main")
	write(t, filepath.Join(dir, "b.txt"), []byte("ours\n"))
	git(t, dir, "commit", "-qam", "ours")
	mergeOut := gitAllow(t, dir, "merge", "feature")
	if !strings.Contains(mergeOut, "CONFLICT") {
		t.Fatalf("expected a conflict, got %s", mergeOut)
	}
	c, err = Changes(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(c.Conflicted) != 1 || c.Conflicted[0].Path != "b.txt" || c.Conflicted[0].Status != "U" || !c.Conflicted[0].Conflicted {
		t.Fatalf("conflicted = %+v", c.Conflicted)
	}
}

// gitAllow runs git and returns combined output regardless of exit status.
func gitAllow(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false"}, args...)...)
	cmd.Dir = dir
	out, _ := cmd.CombinedOutput()
	return string(out)
}

func TestChangesRejectsNonRepoAndRelative(t *testing.T) {
	if _, err := Changes(context.Background(), "relative"); err == nil || err.(*proto.Error).Code != proto.CodeInvalidArgument {
		t.Fatalf("relative cwd: %v", err)
	}
	if _, err := Changes(context.Background(), t.TempDir()); err == nil || err.(*proto.Error).Code != proto.CodeInvalidArgument {
		t.Fatalf("non-repo: %v", err)
	}
}

func TestChangesAheadBehindWithUpstream(t *testing.T) {
	ctx := context.Background()
	dir := newRepo(t)
	remote := t.TempDir()
	git(t, remote, "init", "-q", "--bare", "-b", "main")
	git(t, dir, "remote", "add", "origin", remote)
	git(t, dir, "push", "-q", "-u", "origin", "main")
	write(t, filepath.Join(dir, "README.md"), []byte("readme\nlocal\n"))
	commitAll(t, dir, "local")
	c, err := Changes(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	if c.Ahead != 1 || c.Behind != 0 {
		t.Fatalf("ahead/behind = %d/%d", c.Ahead, c.Behind)
	}
	// Remote moves forward -> behind.
	other := t.TempDir()
	git(t, other, "clone", "-q", remote, other)
	write(t, filepath.Join(other, "README.md"), []byte("remote change\n"))
	git(t, other, "config", "user.email", "t@t")
	git(t, other, "config", "user.name", "t")
	commitAll(t, other, "remote")
	git(t, other, "push", "-q")
	if _, err := Sync(ctx, dir, SyncFetch, false); err != nil {
		t.Fatal(err)
	}
	c, _ = Changes(ctx, dir)
	if c.Ahead != 1 || c.Behind != 1 {
		t.Fatalf("ahead/behind after fetch = %d/%d", c.Ahead, c.Behind)
	}
	// Pull is fast-forward only; diverged branches are refused, not silently merged.
	if _, err := Sync(ctx, dir, SyncPull, false); err == nil {
		t.Fatal("expected diverged pull to fail")
	}
	if _, err := Sync(ctx, dir, "pull", false); err == nil {
		t.Fatal("expected diverged pull to fail (alias)")
	}
}

func TestSyncPushFetchPullAndForceGuard(t *testing.T) {
	ctx := context.Background()
	remote := t.TempDir()
	git(t, remote, "init", "-q", "--bare", "-b", "main")
	dir := t.TempDir()
	git(t, dir, "clone", "-q", remote, dir)
	git(t, dir, "config", "user.email", "t@t")
	git(t, dir, "config", "user.name", "t")
	write(t, filepath.Join(dir, "f.txt"), []byte("1\n"))
	commitAll(t, dir, "c1")
	if _, err := Sync(ctx, dir, "bogus", false); err == nil || err.(*proto.Error).Code != proto.CodeInvalidArgument {
		t.Fatalf("bogus action: %v", err)
	}
	if res, err := Sync(ctx, dir, SyncPush, false); err != nil || res != "pushed" {
		t.Fatalf("push: %v %q", err, res)
	}
	if res, err := Sync(ctx, dir, SyncFetch, false); err != nil || res != "fetched" {
		t.Fatalf("fetch: %v %q", err, res)
	}
	// Force requires explicit confirmation.
	for _, action := range []string{SyncForce, "force_push"} {
		if _, err := Sync(ctx, dir, action, false); err == nil || !strings.Contains(err.Error(), "confirm_destructive") {
			t.Fatalf("force without confirm (%s): %v", action, err)
		}
	}
	// Rewrite history; a plain push is rejected, force-with-lease with confirmation succeeds.
	git(t, dir, "commit", "-q", "--amend", "-m", "c1-rewritten")
	if _, err := Sync(ctx, dir, SyncPush, false); err == nil {
		t.Fatal("non-ff push should fail")
	}
	if res, err := Sync(ctx, dir, SyncForce, true); err != nil || res != "force_pushed" {
		t.Fatalf("force push: %v %q", err, res)
	}
	// Fast-forward pull works.
	write(t, filepath.Join(dir, "f.txt"), []byte("1\n2\n"))
	commitAll(t, dir, "c2")
	git(t, dir, "push", "-q")
	git(t, dir, "reset", "-q", "--hard", "HEAD~1")
	if res, err := Sync(ctx, dir, SyncPull, false); err != nil || res != "pulled" {
		t.Fatalf("ff pull: %v %q", err, res)
	}
}

func TestStageUnstageFileAndHunks(t *testing.T) {
	ctx := context.Background()
	dir := newRepo(t)
	// Two edits separated by 8 unchanged lines so git emits two distinct hunks
	// at the default 3-line context.
	write(t, filepath.Join(dir, "README.md"), []byte("l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\nl9\nl10\n"))
	git(t, dir, "add", "README.md")
	git(t, dir, "commit", "-qm", "10 lines")
	write(t, filepath.Join(dir, "README.md"), []byte("l1\nl2 changed\nl3\nl4\nl5\nl6\nl7\nl8\nl9\nl10\nl11\n"))
	write(t, filepath.Join(dir, "new.txt"), []byte("n\n"))

	if err := StageFile(ctx, dir, "new.txt"); err != nil {
		t.Fatal(err)
	}
	if err := StageFile(ctx, dir, "-x"); err == nil || err.(*proto.Error).Code != proto.CodeInvalidArgument {
		t.Fatalf("option injection: %v", err)
	}
	if err := StageFile(ctx, dir, "../escape"); err == nil {
		t.Fatal("traversal should fail")
	}
	c, _ := Changes(ctx, dir)
	if _, ok := findOpt(c.Staged, "new.txt"); !ok {
		t.Fatalf("new.txt not staged: %+v", c.Staged)
	}

	// Two hunks in README.md; stage only the first.
	hunks, err := FileHunks(ctx, dir, "README.md", false)
	if err != nil || len(hunks) != 2 {
		t.Fatalf("hunks = %+v err=%v", hunks, err)
	}
	if hunks[0].HunkID == "" || hunks[0].HunkID == hunks[1].HunkID || len(hunks[0].Lines) == 0 {
		t.Fatalf("hunk ids/lines: %+v", hunks)
	}
	if hunks[0].Lines[1].Kind != "del" || hunks[0].Lines[1].Text != "l2" || hunks[0].Lines[1].OldLine != 2 || hunks[0].Lines[2].Kind != "add" || hunks[0].Lines[2].Text != "l2 changed" || hunks[0].Lines[2].NewLine != 2 {
		t.Fatalf("hunk line metadata: %+v", hunks[0].Lines)
	}
	if err := StageHunk(ctx, dir, "README.md", hunks[0].HunkID); err != nil {
		t.Fatal(err)
	}
	stagedPatch := git(t, dir, "diff", "--cached", "--", "README.md")
	if !strings.Contains(stagedPatch, "+l2 changed") || strings.Contains(stagedPatch, "+l11") {
		t.Fatalf("partial stage patch:\n%s", stagedPatch)
	}
	// Unstaging: the staged panel addresses hunks by their id in the STAGED diff.
	stagedHunks, err := FileHunks(ctx, dir, "README.md", true)
	if err != nil || len(stagedHunks) != 1 {
		t.Fatalf("staged hunks = %+v err=%v", stagedHunks, err)
	}
	if err := UnstageHunk(ctx, dir, "README.md", stagedHunks[0].HunkID); err != nil {
		t.Fatal(err)
	}
	if stagedPatch = git(t, dir, "diff", "--cached", "--", "README.md"); strings.TrimSpace(stagedPatch) != "" {
		t.Fatalf("index should be clean for README.md:\n%s", stagedPatch)
	}
	// The worktree edits are untouched by the unstage.
	if wtPatch := git(t, dir, "diff", "--", "README.md"); !strings.Contains(wtPatch, "+l2 changed") || !strings.Contains(wtPatch, "+l11") {
		t.Fatalf("worktree diff after unstage:\n%s", wtPatch)
	}
	// Unknown hunk id -> not_found.
	if err := StageHunk(ctx, dir, "README.md", "README.md@deadbeef"); err == nil || err.(*proto.Error).Code != proto.CodeNotFound {
		t.Fatalf("unknown hunk: %v", err)
	}
	if err := StageHunk(ctx, dir, "README.md", ""); err == nil {
		t.Fatal("empty hunk id")
	}

	// Unstage the whole new file; worktree content is kept.
	if err := UnstageFile(ctx, dir, "new.txt"); err != nil {
		t.Fatal(err)
	}
	c, _ = Changes(ctx, dir)
	if _, ok := findOpt(c.Staged, "new.txt"); ok {
		t.Fatalf("new.txt still staged: %+v", c.Staged)
	}
	if u := find(t, c.Unstaged, "new.txt"); u.Status != "?" {
		t.Fatalf("new.txt should be untracked again: %+v", u)
	}
	if b, err := os.ReadFile(filepath.Join(dir, "new.txt")); err != nil || string(b) != "n\n" {
		t.Fatalf("worktree content lost: %q %v", b, err)
	}
}

func TestUnstageFileOnUnbornBranch(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	git(t, dir, "init", "-q", "-b", "main")
	write(t, filepath.Join(dir, "a.txt"), []byte("a\n"))
	git(t, dir, "add", "a.txt")
	if err := UnstageFile(ctx, dir, "a.txt"); err != nil {
		t.Fatalf("unstage on unborn branch: %v", err)
	}
	if out := git(t, dir, "ls-files"); strings.TrimSpace(out) != "" {
		t.Fatalf("index not emptied: %q", out)
	}
	if _, err := os.Stat(filepath.Join(dir, "a.txt")); err != nil {
		t.Fatal("file should remain in worktree")
	}
}

func TestCommitAndAmend(t *testing.T) {
	ctx := context.Background()
	dir := newRepo(t)
	first := strings.TrimSpace(git(t, dir, "rev-parse", "HEAD"))
	write(t, filepath.Join(dir, "README.md"), []byte("readme\nx\n"))
	git(t, dir, "add", "README.md")
	if _, err := Commit(ctx, dir, "  ", false); err == nil || err.(*proto.Error).Code != proto.CodeInvalidArgument {
		t.Fatalf("empty message: %v", err)
	}
	sha, err := Commit(ctx, dir, "second commit", false)
	if err != nil || sha == first {
		t.Fatalf("commit: %v %s", err, sha)
	}
	if subj := git(t, dir, "log", "-1", "--format=%s"); strings.TrimSpace(subj) != "second commit" {
		t.Fatalf("subject %q", subj)
	}
	amended, err := Commit(ctx, dir, "second commit (amended)", true)
	if err != nil || amended == sha {
		t.Fatalf("amend: %v %s", err, amended)
	}
	if n := strings.TrimSpace(git(t, dir, "rev-list", "--count", "HEAD")); n != "2" {
		t.Fatalf("amend must not add a commit, count=%s", n)
	}
	// Amend on a repo without commits is refused.
	empty := t.TempDir()
	git(t, empty, "init", "-q", "-b", "main")
	if _, err := Commit(ctx, empty, "x", true); err == nil || err.(*proto.Error).Code != proto.CodeInvalidArgument {
		t.Fatalf("amend without commits: %v", err)
	}
}

func TestGraphLanesParentsRefsAndLimit(t *testing.T) {
	ctx := context.Background()
	dir := newRepo(t)
	c1 := strings.TrimSpace(git(t, dir, "rev-parse", "HEAD"))
	write(t, filepath.Join(dir, "a.txt"), []byte("1\n"))
	c2 := commitAll(t, dir, "c2")
	git(t, dir, "checkout", "-qb", "feature")
	write(t, filepath.Join(dir, "b.txt"), []byte("f\n"))
	c3 := commitAll(t, dir, "c3 on feature")
	git(t, dir, "checkout", "-q", "main")
	write(t, filepath.Join(dir, "c.txt"), []byte("m\n"))
	c4 := commitAll(t, dir, "c4 on main")
	git(t, dir, "merge", "-q", "--no-ff", "-m", "merge feature", "feature")
	c5 := strings.TrimSpace(git(t, dir, "rev-parse", "HEAD"))

	nodes, err := Graph(ctx, dir, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(nodes) != 5 {
		t.Fatalf("nodes = %d: %+v", len(nodes), nodes)
	}
	head := nodes[0]
	if head.SHA != c5 || head.ShortSHA == "" || len(head.ShortSHA) >= len(head.SHA) || len(head.Parents) != 2 || head.Subject != "merge feature" {
		t.Fatalf("head = %+v", head)
	}
	if head.Parents[0] != c4 || head.Parents[1] != c3 {
		t.Fatalf("merge parents order = %+v", head.Parents)
	}
	// The merge commit carries main + HEAD refs.
	if !containsRef(head.Refs, "main") && !containsRef(head.Refs, "HEAD -> main") {
		t.Fatalf("head refs = %+v", head.Refs)
	}
	// c3 on the side branch takes a different lane than the main line; linear history stays on one lane.
	bySHA := map[string]CommitNode{}
	for _, n := range nodes {
		bySHA[n.SHA] = n
	}
	if bySHA[c1].Lane != bySHA[c2].Lane || bySHA[c2].Lane != bySHA[c4].Lane {
		t.Fatalf("main line should share a lane: %+v", bySHA)
	}
	if bySHA[c3].Lane == bySHA[c2].Lane {
		t.Fatalf("side branch must be on its own lane: %+v", bySHA)
	}
	if bySHA[c1].Parents == nil || len(bySHA[c1].Parents) != 0 || len(bySHA[c1].Refs) != 0 || bySHA[c1].Author == "" || bySHA[c1].AuthoredAt == "" {
		t.Fatalf("root node = %+v", bySHA[c1])
	}
	// Limit
	limited, _ := Graph(ctx, dir, 2)
	if len(limited) != 2 {
		t.Fatalf("limit ignored: %d", len(limited))
	}
	// Empty repo -> empty graph, not an error.
	empty := t.TempDir()
	git(t, empty, "init", "-q", "-b", "main")
	if n, err := Graph(ctx, empty, 10); err != nil || len(n) != 0 {
		t.Fatalf("empty graph = %+v %v", n, err)
	}
}

func containsRef(refs []string, want string) bool {
	for _, r := range refs {
		if r == want {
			return true
		}
	}
	return false
}

func TestBranchLifecycle(t *testing.T) {
	ctx := context.Background()
	dir := newRepo(t)
	if err := CreateBranch(ctx, dir, "-bad", "", false); err == nil || err.(*proto.Error).Code != proto.CodeInvalidArgument {
		t.Fatalf("bad name: %v", err)
	}
	if err := CreateBranch(ctx, dir, "feature/x", "", true); err != nil {
		t.Fatal(err)
	}
	if c, _ := Changes(ctx, dir); c.Branch != "feature/x" {
		t.Fatalf("checkout on create: %+v", c)
	}
	if err := CreateBranch(ctx, dir, "plain", "main", false); err != nil {
		t.Fatal(err)
	}
	list, err := ListBranches(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	cur := findBranch(t, list, "feature/x")
	if !cur.IsCurrent || cur.IsRemote || cur.Name != "feature/x" {
		t.Fatalf("current = %+v", cur)
	}
	if p := findBranch(t, list, "plain"); p.IsCurrent || p.IsRemote {
		t.Fatalf("plain = %+v", p)
	}
	if err := CheckoutBranch(ctx, dir, "plain", false); err != nil {
		t.Fatal(err)
	}
	// Unmerged branch deletion needs force.
	write(t, filepath.Join(dir, "p.txt"), []byte("p\n"))
	commitAll(t, dir, "p")
	if err := CheckoutBranch(ctx, dir, "main", false); err != nil {
		t.Fatal(err)
	}
	if err := DeleteBranch(ctx, dir, "plain", false); err == nil {
		t.Fatal("unmerged branch deleted without force")
	}
	if err := DeleteBranch(ctx, dir, "plain", true); err != nil {
		t.Fatalf("forced delete: %v", err)
	}
	if err := DeleteBranch(ctx, dir, "feature/x", false); err != nil {
		t.Fatalf("merged branch delete: %v", err)
	}
	list, _ = ListBranches(ctx, dir)
	for _, b := range list {
		if b.Name == "plain" || b.Name == "feature/x" {
			t.Fatalf("deleted branch still listed: %+v", list)
		}
	}
	// Remote-tracking branches are listed as remote with upstream tracking info.
	remote := t.TempDir()
	git(t, remote, "init", "-q", "--bare", "-b", "main")
	git(t, dir, "remote", "add", "origin", remote)
	git(t, dir, "push", "-q", "-u", "origin", "main")
	list, _ = ListBranches(ctx, dir)
	if rb := findBranch(t, list, "origin/main"); !rb.IsRemote {
		t.Fatalf("remote branch = %+v", rb)
	}
	if mb := findBranch(t, list, "main"); mb.Upstream != "origin/main" {
		t.Fatalf("upstream = %+v", mb)
	}
}

func TestStashLifecycle(t *testing.T) {
	ctx := context.Background()
	dir := newRepo(t)
	write(t, filepath.Join(dir, "README.md"), []byte("changed\n"))
	write(t, filepath.Join(dir, "untracked.txt"), []byte("u\n"))
	if list, err := ListStashes(ctx, dir); err != nil || len(list) != 0 {
		t.Fatalf("fresh stash list = %+v %v", list, err)
	}
	s, err := PushStash(ctx, dir, "wip: thing", true)
	if err != nil {
		t.Fatal(err)
	}
	if s.Ref != "stash@{0}" || s.Message == "" || !strings.HasPrefix(s.Branch, "main") || s.CreatedAt == "" {
		t.Fatalf("stash = %+v", s)
	}
	if !strings.Contains(s.Message, "wip: thing") {
		t.Fatalf("message = %q", s.Message)
	}
	if b, _ := os.ReadFile(filepath.Join(dir, "README.md")); string(b) != "readme\n" {
		t.Fatalf("worktree not restored: %q", b)
	}
	if c, _ := Changes(ctx, dir); len(c.Staged)+len(c.Unstaged) != 0 {
		t.Fatalf("worktree should be clean after stash: %+v", c)
	}
	list, _ := ListStashes(ctx, dir)
	if len(list) != 1 || list[0].Ref != "stash@{0}" {
		t.Fatalf("stash list = %+v", list)
	}
	if err := ApplyStash(ctx, dir, "stash@{0}"); err != nil {
		t.Fatal(err)
	}
	if list, _ = ListStashes(ctx, dir); len(list) != 1 {
		t.Fatal("apply must keep the stash")
	}
	// Reset then pop: applies and drops.
	git(t, dir, "checkout", "-q", "--", "README.md")
	git(t, dir, "clean", "-qfd")
	if err := PopStash(ctx, dir, ""); err != nil {
		t.Fatal(err)
	}
	if list, _ = ListStashes(ctx, dir); len(list) != 0 {
		t.Fatalf("pop must drop the stash: %+v", list)
	}
	if b, _ := os.ReadFile(filepath.Join(dir, "README.md")); string(b) != "changed\n" {
		t.Fatalf("pop did not restore: %q", b)
	}
	// Drop on an empty stash list is an error; a malformed ref is invalid_argument.
	if err := DropStash(ctx, dir, ""); err == nil {
		t.Fatal("drop on empty list should fail")
	}
	if err := DropStash(ctx, dir, "--force"); err == nil || err.(*proto.Error).Code != proto.CodeInvalidArgument {
		t.Fatalf("bad stash ref: %v", err)
	}
}

func TestMergeTreeDryRunCleanAndConflicting(t *testing.T) {
	ctx := context.Background()
	dir := newRepo(t)
	git(t, dir, "checkout", "-qb", "feature")
	write(t, filepath.Join(dir, "feature.txt"), []byte("f\n"))
	commitAll(t, dir, "feature work")
	git(t, dir, "checkout", "-q", "main")
	write(t, filepath.Join(dir, "main.txt"), []byte("m\n"))
	commitAll(t, dir, "main work")

	clean, err := MergeTreeDryRun(ctx, dir, "main", "feature")
	if err != nil {
		t.Fatal(err)
	}
	if !clean.Clean || clean.TreeSHA == "" || len(clean.ConflictFiles) != 0 || clean.BaseBranch != "main" || clean.SourceBranch != "feature" {
		t.Fatalf("clean = %+v", clean)
	}
	// Working tree and index are untouched by the dry run.
	if out := git(t, dir, "status", "--porcelain"); strings.TrimSpace(out) != "" {
		t.Fatalf("merge-tree touched the worktree: %q", out)
	}

	// Conflicting change on the same file.
	git(t, dir, "checkout", "-q", "feature")
	write(t, filepath.Join(dir, "README.md"), []byte("feature readme\n"))
	commitAll(t, dir, "feature readme")
	git(t, dir, "checkout", "-q", "main")
	write(t, filepath.Join(dir, "README.md"), []byte("main readme\n"))
	commitAll(t, dir, "main readme")
	conflict, err := MergeTreeDryRun(ctx, dir, "main", "feature")
	if err != nil {
		t.Fatal(err)
	}
	if conflict.Clean || len(conflict.ConflictFiles) != 1 || conflict.ConflictFiles[0] != "README.md" {
		t.Fatalf("conflict = %+v", conflict)
	}
	// Unknown refs and option injection are rejected.
	if _, err := MergeTreeDryRun(ctx, dir, "main", "nope"); err == nil || err.(*proto.Error).Code != proto.CodeNotFound {
		t.Fatalf("unknown ref: %v", err)
	}
	if _, err := MergeTreeDryRun(ctx, dir, "--upload-pack=x", "main"); err == nil || err.(*proto.Error).Code != proto.CodeInvalidArgument {
		t.Fatalf("injected ref: %v", err)
	}
	if out := git(t, dir, "status", "--porcelain"); strings.TrimSpace(out) != "" {
		t.Fatalf("worktree changed: %q", out)
	}
}

func TestWorktreeListAddRemove(t *testing.T) {
	ctx := context.Background()
	dir := newRepo(t)
	list, err := WorktreeList(ctx, dir)
	if err != nil || len(list) != 1 || !list[0].IsPrimary || list[0].Branch != "main" {
		t.Fatalf("initial worktrees = %+v %v", list, err)
	}
	wt := filepath.Join(t.TempDir(), "wt-feature")
	if _, err := WorktreeAdd(ctx, dir, "relative", "feature", ""); err == nil || err.(*proto.Error).Code != proto.CodeInvalidArgument {
		t.Fatalf("relative path: %v", err)
	}
	if _, err := WorktreeAdd(ctx, dir, wt, "-x", ""); err == nil || err.(*proto.Error).Code != proto.CodeInvalidArgument {
		t.Fatalf("bad branch: %v", err)
	}
	created, err := WorktreeAdd(ctx, dir, wt, "feature", "main")
	if err != nil {
		t.Fatal(err)
	}
	// git reports the symlink-resolved path (macOS temp dirs live under /private).
	wt = created.Path
	if created.Branch != "feature" || created.IsPrimary || created.Head == "" {
		t.Fatalf("created = %+v", created)
	}
	list, _ = WorktreeList(ctx, dir)
	if len(list) != 2 || list[0].Branch != "main" || list[1].Branch != "feature" {
		t.Fatalf("after add = %+v", list)
	}
	// The new worktree is a real checkout.
	if b, err := os.ReadFile(filepath.Join(wt, "README.md")); err != nil || string(b) != "readme\n" {
		t.Fatalf("worktree content: %q %v", b, err)
	}
	if c, err := Changes(ctx, wt); err != nil || c.Branch != "feature" || c.RepoRoot != created.Path {
		t.Fatalf("changes in worktree = %+v %v (want root %s)", c, err, created.Path)
	}
	// A dirty worktree needs force to remove.
	write(t, filepath.Join(wt, "README.md"), []byte("dirty\n"))
	if err := WorktreeRemove(ctx, dir, wt, false); err == nil {
		t.Fatal("dirty worktree removed without force")
	}
	if err := WorktreeRemove(ctx, dir, wt, true); err != nil {
		t.Fatal(err)
	}
	list, _ = WorktreeList(ctx, dir)
	if len(list) != 1 {
		t.Fatalf("after remove = %+v", list)
	}
	if _, err := os.Stat(wt); !os.IsNotExist(err) {
		t.Fatalf("worktree dir still exists: %v", err)
	}
}

func findOpt(list []Change, path string) (Change, bool) {
	for _, c := range list {
		if c.Path == path {
			return c, true
		}
	}
	return Change{}, false
}
