//go:build linux || darwin

package executor

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

func newTestNative(t *testing.T, script string) *Native {
	t.Helper()
	NativeIdleAfter, NativePromptReady, NativeExitGrace, NativeKillAfter = 400*time.Millisecond, time.Second, 400*time.Millisecond, 2*time.Second
	n := NewNative()
	n.Override = map[string][]string{"sh": {"/bin/sh", "-c", script}}
	t.Cleanup(func() {
		l, _ := n.List(context.Background())
		for _, a := range l {
			_ = n.Stop(context.Background(), a.TerminalID)
		}
	})
	return n
}

func startSh(t *testing.T, n *Native, prompt string) string {
	t.Helper()
	a, err := n.Start(context.Background(), StartParams{Cwd: t.TempDir(), Runtime: "sh", Name: "t1", Prompt: prompt})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(a.TerminalID, "nat_") || a.Name != "t1" || a.Agent != "sh" {
		t.Fatalf("bad agent %+v", a)
	}
	return a.TerminalID
}

func waitFor(t *testing.T, what string, f func() bool) {
	t.Helper()
	for end := time.Now().Add(5 * time.Second); time.Now().Before(end); time.Sleep(50 * time.Millisecond) {
		if f() {
			return
		}
	}
	t.Fatalf("timeout waiting for %s", what)
}

func statusOf(n *Native, id string) string {
	l, _ := n.List(context.Background())
	for _, a := range l {
		if a.TerminalID == id {
			return a.Status
		}
	}
	return "<gone>"
}

func read(t *testing.T, n *Native, id, src, format string) string {
	t.Helper()
	s, err := n.Read(context.Background(), ReadParams{TerminalID: id, Source: src, Format: format})
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestNativeLifecycle(t *testing.T) {
	n := newTestNative(t, `printf 'ready\n'; read line; printf 'got:%s\n' "$line"; sleep 30`)
	id := startSh(t, n, "hello")
	waitFor(t, "echo of prompt", func() bool { return strings.Contains(read(t, n, id, "visible", "text"), "got:hello") })
	if st := statusOf(n, id); st != "working" {
		t.Fatalf("want working right after output, got %s", st)
	}
	waitFor(t, "idle", func() bool { return statusOf(n, id) == "idle" })
	if r := read(t, n, id, "recent", "text"); !strings.Contains(r, "ready") || strings.Contains(r, "\x1b") {
		t.Fatalf("recent: %q", r)
	}
	if err := n.Stop(context.Background(), id); err != nil {
		t.Fatal(err)
	}
	if st := statusOf(n, id); st != "<gone>" {
		t.Fatalf("after stop: %s", st)
	}
	if _, err := n.Read(context.Background(), ReadParams{TerminalID: id}); err == nil {
		t.Fatal("read after stop should fail")
	}
}

func TestNativeStopConvergesToGone(t *testing.T) {
	n := newTestNative(t, `sleep 30`)
	id := startSh(t, n, "")
	if err := n.Stop(context.Background(), id); err != nil {
		t.Fatal(err)
	}
	if st := statusOf(n, id); st != "<gone>" {
		t.Fatalf("after stop must converge to gone, got %s", st)
	}
}

func TestNativeInputKeysAndExitStatus(t *testing.T) {
	n := newTestNative(t, `printf 'go\n'; sleep 100`)
	id := startSh(t, n, "")
	waitFor(t, "output", func() bool { return strings.Contains(read(t, n, id, "visible", "text"), "go") })
	if err := n.Input(context.Background(), id, "", []string{"bogus"}); err == nil {
		t.Fatal("unknown key accepted")
	}
	if err := n.Input(context.Background(), id, "", []string{"ctrl-c"}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "unknown after ctrl-c", func() bool { return statusOf(n, id) == "unknown" })
	waitFor(t, "grace removal", func() bool { return statusOf(n, id) == "<gone>" })
}

func TestNativeDoneOnZeroExit(t *testing.T) {
	n := newTestNative(t, `echo bye`)
	id := startSh(t, n, "")
	waitFor(t, "done", func() bool { return statusOf(n, id) == "done" })
	if !strings.Contains(read(t, n, id, "visible", "text"), "bye") {
		t.Fatal("exited agent should stay readable during grace")
	}
	waitFor(t, "removed", func() bool { return statusOf(n, id) == "<gone>" })
}

func TestNativeBlockedPattern(t *testing.T) {
	n := newTestNative(t, `printf 'Apply the patch? (y/n) '; sleep 30`)
	id := startSh(t, n, "")
	waitFor(t, "blocked", func() bool { return statusOf(n, id) == "blocked" })
	for _, ok := range []string{"Do you want to proceed?\n ❯ 1. Yes", "Allow command?", "Would you like to run the following command?"} {
		if !looksBlocked(ok) {
			t.Errorf("should be blocked: %q", ok)
		}
	}
	for _, no := range []string{"I will allow the tests to run", "all done", ""} {
		if looksBlocked(no) {
			t.Errorf("should not be blocked: %q", no)
		}
	}
}

func TestNativeFramesDedupe(t *testing.T) {
	n := newTestNative(t, `printf '\033[31mred\033[0m line\n'; read x; printf 'x=%s\n' "$x"; sleep 30`)
	id := startSh(t, n, "")
	waitFor(t, "output", func() bool { return strings.Contains(read(t, n, id, "visible", "text"), "red line") })
	a1, a2 := read(t, n, id, "visible", "ansi"), read(t, n, id, "visible", "ansi")
	if a1 != a2 {
		t.Fatal("unchanged screen must render identically (frame dedupe)")
	}
	if !strings.Contains(a1, "\x1b[0;31mred") || !strings.HasPrefix(a1, "\x1b[H\x1b[2J") {
		t.Fatalf("ansi frame: %q", a1)
	}
	if err := n.Input(context.Background(), id, "42", []string{"enter"}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "frame change", func() bool { return read(t, n, id, "visible", "ansi") != a1 })
	if !strings.Contains(read(t, n, id, "visible", "text"), "x=42") {
		t.Fatal("input not delivered")
	}
}

func TestNativeStopKillsProcessGroup(t *testing.T) {
	pidFile := filepath.Join(t.TempDir(), "bg.pid")
	n := newTestNative(t, `sleep 300 & echo $! > `+pidFile+`; wait`)
	id := startSh(t, n, "")
	var pid int
	waitFor(t, "bg pid", func() bool {
		b, _ := os.ReadFile(pidFile)
		p, err := strconv.Atoi(strings.TrimSpace(string(b)))
		pid = p
		return err == nil
	})
	if err := n.Stop(context.Background(), id); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "background child dead", func() bool {
		if syscall.Kill(pid, 0) != nil {
			return true
		}
		b, _ := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat") // zombie awaiting reaping counts as dead
		return strings.Contains(string(b), ") Z")
	})
}

func TestNativeStopEscalatesToKill(t *testing.T) {
	n := newTestNative(t, `trap '' TERM; echo ready; while :; do sleep 1; done`)
	NativeKillAfter = 500 * time.Millisecond
	id := startSh(t, n, "")
	waitFor(t, "ready", func() bool { return strings.Contains(read(t, n, id, "visible", "text"), "ready") })
	start := time.Now()
	_ = n.Stop(context.Background(), id)
	waitFor(t, "gone", func() bool { return statusOf(n, id) == "<gone>" })
	if time.Since(start) < 400*time.Millisecond {
		t.Fatal("TERM-ignoring process died too early; escalation not exercised")
	}
}

type fakeW struct {
	trig  atomic.Int32
	state atomic.Int32
}

func (f *fakeW) Trigger() { f.trig.Add(1) }
func (f *fakeW) State(ok bool) {
	if ok {
		f.state.Add(1)
	}
}

func TestNativeWatchTriggersOnStatusChange(t *testing.T) {
	nativeWatchEvery = 50 * time.Millisecond
	n := newTestNative(t, `echo hi; sleep 30`)
	w := &fakeW{}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go n.Watch(ctx, w)
	waitFor(t, "connected", func() bool { return w.state.Load() == 1 })
	id := startSh(t, n, "")
	waitFor(t, "idle trigger", func() bool {
		before := w.trig.Load()
		return statusOf(n, id) == "idle" && func() bool { time.Sleep(150 * time.Millisecond); return w.trig.Load() > before-1 }()
	})
	if w.trig.Load() < 2 {
		t.Fatalf("expected triggers for start and working->idle, got %d", w.trig.Load())
	}
}

func TestNativeWorktreeAndErrors(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("no git")
	}
	repo := t.TempDir()
	for _, c := range [][]string{{"init", "-q", "-b", "main"}, {"-c", "user.email=a@b", "-c", "user.name=n", "commit", "-q", "--allow-empty", "-m", "i"}} {
		if out, err := exec.Command("git", append([]string{"-C", repo}, c...)...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %s", c, out)
		}
	}
	n := newTestNative(t, `pwd; sleep 30`)
	a, err := n.Start(context.Background(), StartParams{Cwd: repo, Runtime: "sh", Name: "wt", Worktree: &Worktree{Branch: "feat/x"}})
	if err != nil {
		t.Fatal(err)
	}
	want := filepath.Join(repo, ".lares-worktrees", "feat-x")
	gotEval, _ := filepath.EvalSymlinks(a.Cwd)
	wantEval, _ := filepath.EvalSymlinks(want)
	if gotEval == "" {
		gotEval = a.Cwd
	}
	if wantEval == "" {
		wantEval = want
	}
	if gotEval != wantEval {
		t.Fatalf("cwd %q want %q", a.Cwd, want)
	}
	waitFor(t, "pwd output", func() bool { return strings.Contains(read(t, n, a.TerminalID, "visible", "text"), "feat-x") })
	if out, _ := exec.Command("git", "-C", repo, "status", "--porcelain").Output(); len(out) != 0 {
		t.Fatalf("worktree dir should be git-excluded, status: %q", out)
	}
	if _, err := n.Start(context.Background(), StartParams{Cwd: t.TempDir(), Runtime: "sh", Name: "x", Worktree: &Worktree{}}); err == nil {
		t.Fatal("worktree outside a repo must fail")
	}
	if _, err := n.Start(context.Background(), StartParams{Cwd: repo, Runtime: "no-such-cli-xyz", Name: "x"}); err == nil {
		t.Fatal("missing runtime must fail")
	}
}

func TestVT(t *testing.T) {
	v := newVT(5, 20)
	v.Write([]byte("hello\r\nworld\x1b[1;1H\x1b[2K\x1b[31mX\x1b[0mY"))
	if got := v.Visible(false); got != "XY\nworld" {
		t.Fatalf("visible %q", got)
	}
	if !strings.Contains(v.Visible(true), "\x1b[0;31mX\x1b[0mY") {
		t.Fatalf("sgr lost: %q", v.Visible(true))
	}
	v.Write([]byte("\x1b[?1049h\x1b[2J\x1b[3;4Halt中"))
	if got := v.Visible(false); got != "\n\n   alt中" {
		t.Fatalf("alt %q", got)
	}
	v.Write([]byte("\x1b[?1049l"))
	if got := v.Visible(false); got != "XY\nworld" {
		t.Fatalf("restore %q", got)
	}
	for i := 0; i < 8; i++ {
		v.Write([]byte("\r\nline" + strconv.Itoa(i)))
	}
	r := v.Recent(100, false)
	if !strings.HasPrefix(r, "XY\nline0") || !strings.HasSuffix(r, "line7") {
		t.Fatalf("scrollback %q", r)
	}
	if lines := strings.Split(v.Recent(3, false), "\n"); len(lines) != 3 {
		t.Fatalf("recent(3) %q", lines)
	}
}
