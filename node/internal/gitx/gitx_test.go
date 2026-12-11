package gitx

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestEnabledFromEnv(t *testing.T) {
	t.Setenv("LARES_NODE_DEV_HOST_GIT", "")
	t.Setenv("LARES_NODE_ENABLE_DEV_HOST_GIT", "")
	if err := os.Unsetenv("LARES_NODE_ENABLE_DEV_HOST_GIT"); err != nil {
		t.Fatal(err)
	}
	if EnabledFromEnv() {
		t.Fatal("git is enabled without an opt-in")
	}
	t.Setenv("LARES_NODE_DEV_HOST_GIT", "1")
	if !EnabledFromEnv() {
		t.Fatal("legacy opt-in was ignored")
	}
	for _, value := range []string{"", "0", "invalid", "1"} {
		t.Setenv("LARES_NODE_ENABLE_DEV_HOST_GIT", value)
		if EnabledFromEnv() != (value == "1") {
			t.Errorf("unexpected git setting for primary flag %q", value)
		}
	}
}

func git(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false"}, args...)...)
	cmd.Dir = dir
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return string(out)
}

func write(t *testing.T, p string, b []byte) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, b, 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestBundleApplyRoundTrip(t *testing.T) {
	ctx := context.Background()
	src := t.TempDir()
	git(t, src, "init", "-q", "-b", "main")
	write(t, filepath.Join(src, "a.txt"), []byte("one\n"))
	write(t, filepath.Join(src, "b.bin"), []byte{0, 1, 2, 3})
	git(t, src, "add", ".")
	git(t, src, "commit", "-q", "-m", "c1")
	git(t, src, "checkout", "-q", "-b", "feature/x")
	write(t, filepath.Join(src, "a.txt"), []byte("one\ntwo\n"))
	git(t, src, "commit", "-qam", "c2")
	// uncommitted: tracked edit, tracked binary edit, untracked text + binary, staged file
	write(t, filepath.Join(src, "a.txt"), []byte("one\ntwo\nthree\n"))
	write(t, filepath.Join(src, "b.bin"), []byte{0, 9, 9, 9, 0})
	write(t, filepath.Join(src, "new", "n.txt"), []byte("untracked\n"))
	write(t, filepath.Join(src, "new.bin"), []byte{0, 255, 254, 0})
	write(t, filepath.Join(src, "staged.txt"), []byte("staged\n"))
	git(t, src, "add", "staged.txt")
	write(t, filepath.Join(src, ".gitignore"), []byte("ignored.log\n"))
	write(t, filepath.Join(src, "ignored.log"), []byte("x"))

	st, err := GetStatus(ctx, src)
	if err != nil || st.Branch != "feature/x" || st.Dirty < 5 || st.Head == "" {
		t.Fatalf("status %+v %v", st, err)
	}
	indexBefore := git(t, src, "diff", "--cached", "--name-status")
	statusBefore := git(t, src, "status", "--porcelain")

	b, err := MakeBundle(ctx, src)
	if err != nil {
		t.Fatal(err)
	}
	if b.Branch != "feature/x" || b.Base != st.Head || b.BundleB64 == "" {
		t.Fatalf("bundle meta %+v", b)
	}
	for _, want := range []string{"a.txt", "new/n.txt", "new.bin", "staged.txt"} {
		if !strings.Contains(b.Patch, want) {
			t.Errorf("patch missing %s", want)
		}
	}
	if strings.Contains(b.Patch, "b/ignored.log") {
		t.Error("ignored file leaked into patch")
	}
	// user's index and worktree untouched
	if git(t, src, "diff", "--cached", "--name-status") != indexBefore || git(t, src, "status", "--porcelain") != statusBefore {
		t.Fatal("source index/status changed by bundle")
	}

	// apply into a fresh (non-existent) dir
	dst := filepath.Join(t.TempDir(), "clone")
	if err := Apply(ctx, dst, b.BundleB64, b.Patch, b.Branch); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{"a.txt", "b.bin", "new/n.txt", "new.bin", "staged.txt"} {
		x, _ := os.ReadFile(filepath.Join(src, f))
		y, err := os.ReadFile(filepath.Join(dst, f))
		if err != nil || string(x) != string(y) {
			t.Errorf("%s differs: %q vs %q (%v)", f, x, y, err)
		}
	}
	if git(t, dst, "rev-parse", "--abbrev-ref", "HEAD") != "feature/x\n" {
		t.Error("branch not checked out")
	}
	if git(t, dst, "rev-parse", "HEAD") != git(t, src, "rev-parse", "HEAD") {
		t.Error("HEAD differs")
	}
	// applying again onto the now-dirty target is refused
	if err := Apply(ctx, dst, b.BundleB64, b.Patch, b.Branch); err == nil || !strings.Contains(err.Error(), "busy") {
		t.Fatalf("expected busy, got %v", err)
	}
	// clean source (no uncommitted changes) -> empty patch, still applies
	clean := t.TempDir()
	git(t, clean, "init", "-q", "-b", "main")
	write(t, filepath.Join(clean, "x"), []byte("x"))
	git(t, clean, "add", ".")
	git(t, clean, "commit", "-qm", "x")
	b2, err := MakeBundle(ctx, clean)
	if err != nil || b2.Patch != "" {
		t.Fatalf("clean bundle %+v %v", b2, err)
	}
	if err := Apply(ctx, filepath.Join(t.TempDir(), "c2"), b2.BundleB64, "", "main"); err != nil {
		t.Fatal(err)
	}
}

func TestStatusErrors(t *testing.T) {
	if _, err := GetStatus(context.Background(), "relative"); err == nil {
		t.Error("relative cwd should fail")
	}
	if _, err := GetStatus(context.Background(), t.TempDir()); err == nil {
		t.Error("non-repo should fail")
	}
	if err := Apply(context.Background(), t.TempDir(), "!!!", "", "-bad"); err == nil {
		t.Error("bad input should fail")
	}
}

// A target dir nested inside some other repository (e.g. a dotfiles repo in
// $HOME) gets its own repo; the parent's branch and files are untouched.
func TestApplyNeverTouchesParentRepo(t *testing.T) {
	ctx := context.Background()
	src := t.TempDir()
	git(t, src, "init", "-q", "-b", "main")
	write(t, filepath.Join(src, "a.txt"), []byte("src\n"))
	git(t, src, "add", ".")
	git(t, src, "commit", "-qm", "s")
	b, err := MakeBundle(ctx, src)
	if err != nil {
		t.Fatal(err)
	}

	parent := t.TempDir()
	git(t, parent, "init", "-q", "-b", "dotfiles")
	write(t, filepath.Join(parent, ".bashrc"), []byte("mine\n"))
	git(t, parent, "add", ".")
	git(t, parent, "commit", "-qm", "p")
	headBefore := git(t, parent, "rev-parse", "HEAD")

	dst := filepath.Join(parent, "lares-worktrees", "repo-1")
	if err := Apply(ctx, dst, b.BundleB64, b.Patch, "main"); err != nil {
		t.Fatal(err)
	}
	if git(t, parent, "rev-parse", "--abbrev-ref", "HEAD") != "dotfiles\n" || git(t, parent, "rev-parse", "HEAD") != headBefore {
		t.Fatal("parent repo branch/HEAD changed")
	}
	if x, _ := os.ReadFile(filepath.Join(parent, ".bashrc")); string(x) != "mine\n" {
		t.Fatal("parent file changed")
	}
	if strings.TrimSpace(git(t, dst, "rev-parse", "--show-toplevel")) == strings.TrimSpace(git(t, parent, "rev-parse", "--show-toplevel")) {
		t.Fatal("target did not get its own repository")
	}
	// A non-empty subdir of the parent repo is refused rather than adopted.
	occupied := filepath.Join(parent, "occupied")
	write(t, filepath.Join(occupied, "keep.txt"), []byte("k"))
	if err := Apply(ctx, occupied, b.BundleB64, b.Patch, "main"); err == nil {
		t.Fatal("expected refusal for non-empty non-repo dir")
	}
}

func TestDiffFilesAndPatch(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	git(t, dir, "init", "-q", "-b", "main")
	write(t, filepath.Join(dir, "a.txt"), []byte("one\n"))
	git(t, dir, "add", ".")
	git(t, dir, "commit", "-qm", "init")
	write(t, filepath.Join(dir, "a.txt"), []byte("one\ntwo\n"))
	write(t, filepath.Join(dir, "u.txt"), []byte("hello\n"))

	res, err := Diff(ctx, dir, "", false)
	if err != nil {
		t.Fatalf("Diff: %v", err)
	}
	if len(res.Files) != 2 || !strings.Contains(res.Patch, "+two") {
		t.Fatalf("unexpected diff: %+v", res)
	}
	untracked, err := Diff(ctx, dir, "u.txt", false)
	if err != nil || !strings.Contains(untracked.Patch, "+hello") {
		t.Fatalf("untracked diff: %+v err=%v", untracked, err)
	}
}
