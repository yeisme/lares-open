//go:build linux || darwin

package executor

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"lares/node/internal/proto"
)

// Tunables (vars so tests can shorten them).
var (
	NativeIdleAfter        = 3 * time.Second  // no output for this long => idle
	NativePromptReady      = 3 * time.Second  // max wait for first output before typing a prompt
	NativeExitGrace        = 30 * time.Second // exited (not stopped) agents stay listed as done/unknown this long
	NativeKillAfter        = 5 * time.Second  // SIGTERM -> SIGKILL
	nativeWatchEvery       = 500 * time.Millisecond
	nativeRows, nativeCols = 50, 200
	nativeRawRingCap       = 256 << 10 // 256 KiB bounded raw PTY backlog per terminal
)

// Native runs agent CLIs directly in ptys, with no multiplexer.
type Native struct {
	// Override maps runtime kind -> argv; a test/ops hook that bypasses PATH lookup.
	Override map[string][]string
	Logf     func(string, ...any)

	mu     sync.Mutex
	agents map[string]*nagent
	ws     map[int]Watcher
	wsN    int
}

func NewNative() *Native {
	return &Native{agents: map[string]*nagent{}, ws: map[int]Watcher{}}
}

type nagent struct {
	id, name, kind, cwd                      string
	started                                  time.Time
	idleAfter, grace, killAfter, promptReady time.Duration // tunables captured at Start
	ptmx                                     *os.File
	cmd                                      *exec.Cmd
	wmu                                      sync.Mutex // serialises writes to the pty

	mu        sync.Mutex
	vt        *vt
	rawBuf    []byte
	rawSubs   map[uint64]chan []byte
	rawSubSeq uint64
	lastOut   time.Time
	firstOut chan struct{}
	gotFirst bool
	exited   bool
	code     int
	stopping bool
	seq      uint64
	lastSt   string

	readerDone chan struct{}
	done       chan struct{} // closed once the process is reaped and state final
}

func (n *Native) Name() string { return "native" }
func (n *Native) Info(context.Context) proto.HerdrInfo {
	return proto.HerdrInfo{Available: true, Version: "native"}
}

func (n *Native) notify() {
	n.mu.Lock()
	ws := make([]Watcher, 0, len(n.ws))
	for _, w := range n.ws {
		ws = append(ws, w)
	}
	n.mu.Unlock()
	for _, w := range ws {
		w.Trigger()
	}
}

// status computes the honest status: exit code first, then an approval prompt
// on screen (blocked), then recent output (working), else idle.
func (a *nagent) status(now time.Time) string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.statusLocked(now)
}

func (a *nagent) statusLocked(now time.Time) string {
	var st string
	switch {
	case a.exited && a.code == 0:
		st = "done"
	case a.exited:
		st = "unknown"
	case looksBlocked(a.vt.Visible(false)):
		st = "blocked"
	case !a.lastOut.IsZero() && now.Sub(a.lastOut) < a.idleAfter:
		st = "working"
	default:
		st = "idle"
	}
	if st != a.lastSt {
		a.lastSt = st
		a.seq++
	}
	return st
}

func (a *nagent) node(now time.Time) proto.NodeAgent {
	st := a.status(now)
	a.mu.Lock()
	seq := a.seq
	a.mu.Unlock()
	return proto.NodeAgent{
		TerminalID: a.id, Name: a.name, Agent: a.kind, Status: st, Cwd: a.cwd,
		PtyPassthrough: true, StateChangeSeq: seq, UpdatedAt: now.UTC().Format(time.RFC3339),
	}
}

func (n *Native) List(context.Context) ([]proto.NodeAgent, error) {
	n.mu.Lock()
	as := make([]*nagent, 0, len(n.agents))
	for _, a := range n.agents {
		as = append(as, a)
	}
	n.mu.Unlock()
	now := time.Now()
	out := make([]proto.NodeAgent, 0, len(as))
	for _, a := range as {
		out = append(out, a.node(now))
	}
	sortAgents(out)
	return out, nil
}

func sortAgents(a []proto.NodeAgent) {
	for i := 1; i < len(a); i++ {
		for j := i; j > 0 && a[j].TerminalID < a[j-1].TerminalID; j-- {
			a[j], a[j-1] = a[j-1], a[j]
		}
	}
}

func (n *Native) find(id string) (*nagent, error) {
	if id == "" {
		return nil, proto.Errf(proto.CodeInvalidArgument, "terminal_id required")
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	if a, ok := n.agents[id]; ok {
		return a, nil
	}
	for _, a := range n.agents {
		if a.name == id {
			return a, nil
		}
	}
	return nil, proto.Errf(proto.CodeNotFound, "terminal "+id+" not found")
}

func (n *Native) argv(kind string) ([]string, error) {
	if av, ok := n.Override[kind]; ok && len(av) > 0 {
		return av, nil
	}
	envKey := "LARES_RUNTIME_CMD_" + strings.ToUpper(strings.ReplaceAll(kind, "-", "_"))
	if raw := strings.TrimSpace(os.Getenv(envKey)); raw != "" {
		fields := strings.Fields(raw)
		if len(fields) > 0 {
			bin, err := exec.LookPath(fields[0])
			if err != nil {
				return nil, proto.Errf(proto.CodeNotFound, "runtime "+kind+" cmd "+fields[0]+" not found")
			}
			return append([]string{bin}, fields[1:]...), nil
		}
	}
	bin, err := exec.LookPath(kind)
	if err != nil {
		return nil, proto.Errf(proto.CodeNotFound, "runtime "+kind+" not found on PATH")
	}
	return []string{bin}, nil
}

func newID() string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return "nat_" + hex.EncodeToString(b)
}

type winsize struct{ Row, Col, X, Y uint16 }

func setSize(f *os.File, rows, cols int) error {
	ws := winsize{Row: uint16(rows), Col: uint16(cols)}
	return ioctl(f.Fd(), uintptr(syscall.TIOCSWINSZ), unsafe.Pointer(&ws))
}

var slugRe = regexp.MustCompile(`[^A-Za-z0-9._-]+`)

func slug(s string) string {
	s = strings.Trim(slugRe.ReplaceAllString(s, "-"), "-.")
	if s == "" {
		s = "agent"
	}
	return s
}

func gitOut(ctx context.Context, dir string, args ...string) (string, error) {
	cctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	cmd := exec.CommandContext(cctx, "git", append([]string{"-C", dir}, args...)...)
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0")
	b, err := cmd.CombinedOutput()
	s := strings.TrimSpace(string(b))
	if err != nil {
		if s == "" {
			s = err.Error()
		}
		if strings.Contains(s, "not a git repository") {
			return "", proto.Errf(proto.CodeInvalidArgument, "not a git repository: "+dir)
		}
		return "", proto.Errf(proto.CodeInternal, "git "+args[0]+": "+s)
	}
	return s, nil
}

// addWorktree creates <repo>/.lares-worktrees/<branch> (excluded from git
// status via info/exclude) and returns its path.
func addWorktree(ctx context.Context, cwd, name string, wt *Worktree) (string, error) {
	top, err := gitOut(ctx, cwd, "rev-parse", "--show-toplevel")
	if err != nil {
		return "", err
	}
	common, err := gitOut(ctx, cwd, "rev-parse", "--git-common-dir")
	if err != nil {
		return "", err
	}
	if !filepath.IsAbs(common) {
		common = filepath.Join(cwd, common)
	}
	branch := wt.Branch
	if branch == "" {
		b := make([]byte, 2)
		_, _ = rand.Read(b)
		branch = "lares/" + slug(name) + "-" + hex.EncodeToString(b)
	}
	dir := filepath.Join(top, ".lares-worktrees", slug(branch))
	args := []string{"worktree", "add"}
	if _, verr := gitOut(ctx, cwd, "rev-parse", "--verify", "--quiet", "refs/heads/"+branch); verr == nil {
		args = append(args, dir, branch)
	} else {
		args = append(args, "-b", branch, dir)
		if wt.Base != "" {
			args = append(args, wt.Base)
		}
	}
	if _, err := gitOut(ctx, cwd, args...); err != nil {
		return "", err
	}
	ex := filepath.Join(common, "info", "exclude")
	if b, _ := os.ReadFile(ex); !strings.Contains(string(b), ".lares-worktrees/") {
		_ = os.MkdirAll(filepath.Dir(ex), 0o755)
		if f, err := os.OpenFile(ex, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644); err == nil {
			_, _ = f.WriteString("\n.lares-worktrees/\n")
			f.Close()
		}
	}
	return dir, nil
}

func (n *Native) Start(ctx context.Context, p StartParams) (proto.NodeAgent, error) {
	if p.Cwd == "" || p.Runtime == "" || p.Name == "" {
		return proto.NodeAgent{}, proto.Errf(proto.CodeInvalidArgument, "cwd, runtime and name are required")
	}
	if st, err := os.Stat(p.Cwd); err != nil || !st.IsDir() {
		return proto.NodeAgent{}, proto.Errf(proto.CodeNotFound, "cwd not found: "+p.Cwd)
	}
	argv, err := n.argv(p.Runtime)
	if err != nil {
		return proto.NodeAgent{}, err
	}
	cwd := p.Cwd
	if p.Worktree != nil {
		if cwd, err = addWorktree(ctx, p.Cwd, p.Name, p.Worktree); err != nil {
			return proto.NodeAgent{}, err
		}
	}
	master, slave, err := openPTY()
	if err != nil {
		return proto.NodeAgent{}, proto.Errf(proto.CodeInternal, "open pty: "+err.Error())
	}
	_ = setSize(master, nativeRows, nativeCols)
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Dir = cwd
	cmd.Env = os.Environ()
	if t := os.Getenv("TERM"); t == "" || t == "dumb" {
		cmd.Env = append(cmd.Env, "TERM=xterm-256color")
	}
	cmd.Env = append(cmd.Env, "COLORTERM=truecolor")
	cmd.Stdin, cmd.Stdout, cmd.Stderr = slave, slave, slave
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true, Setctty: true, Ctty: 0}
	if err := cmd.Start(); err != nil {
		master.Close()
		slave.Close()
		return proto.NodeAgent{}, proto.Errf(proto.CodeInternal, "start "+p.Runtime+": "+err.Error())
	}
	slave.Close()

	a := &nagent{
		id: newID(), name: p.Name, kind: p.Runtime, cwd: cwd, started: time.Now(),
		idleAfter: NativeIdleAfter, grace: NativeExitGrace, killAfter: NativeKillAfter, promptReady: NativePromptReady,
		ptmx: master, cmd: cmd, vt: newVT(nativeRows, nativeCols),
		rawSubs:  map[uint64]chan []byte{},
		firstOut: make(chan struct{}), readerDone: make(chan struct{}), done: make(chan struct{}),
	}
	n.mu.Lock()
	n.agents[a.id] = a
	n.mu.Unlock()
	go n.pump(a)
	go n.reap(a)
	n.notify()

	if p.Prompt != "" {
		if err := n.Prompt(ctx, a.id, p.Prompt); err != nil {
			_ = n.Stop(context.Background(), a.id)
			return proto.NodeAgent{}, err
		}
	}
	return a.node(time.Now()), nil
}

// pump copies raw pty output into both the screen model (for status detection
// and raster fallback) and the bounded raw ring buffer / live raw subscribers.
func (n *Native) pump(a *nagent) {
	defer func() {
		a.mu.Lock()
		for id, ch := range a.rawSubs {
			close(ch)
			delete(a.rawSubs, id)
		}
		a.mu.Unlock()
		close(a.readerDone)
	}()
	buf := make([]byte, 32<<10)
	for {
		k, err := a.ptmx.Read(buf)
		if k > 0 {
			chunk := make([]byte, k)
			copy(chunk, buf[:k])
			a.mu.Lock()
			a.vt.Write(chunk)
			a.rawBuf = append(a.rawBuf, chunk...)
			if len(a.rawBuf) > nativeRawRingCap {
				a.rawBuf = append([]byte(nil), a.rawBuf[len(a.rawBuf)-nativeRawRingCap:]...)
			}
			for _, ch := range a.rawSubs {
				select {
				case ch <- chunk:
				default:
					// Slow subscriber: drop oldest buffered chunk so ptmx.Read never blocks.
					select {
					case <-ch:
					default:
					}
					select {
					case ch <- chunk:
					default:
					}
				}
			}
			a.lastOut = time.Now()
			if !a.gotFirst {
				a.gotFirst = true
				close(a.firstOut)
			}
			a.mu.Unlock()
		}
		if err != nil {
			return
		}
	}
}

// reap waits for the process, finalises its state and schedules removal.
func (n *Native) reap(a *nagent) {
	_ = a.cmd.Wait()
	select { // let the reader drain what the child wrote before dying
	case <-a.readerDone:
	case <-time.After(time.Second):
	}
	a.mu.Lock()
	a.exited = true
	a.code = a.cmd.ProcessState.ExitCode() // -1 when killed by a signal
	stopping := a.stopping
	a.mu.Unlock()
	_ = a.ptmx.Close()
	remove := func() {
		n.mu.Lock()
		delete(n.agents, a.id)
		n.mu.Unlock()
		n.notify()
	}
	if stopping {
		// Stop waits for done and then may immediately List. Remove the agent
		// before closing done so a stopped process cannot leak an unknown state
		// through that observation window.
		remove()
	}
	close(a.done)
	n.notify()
	if !stopping {
		time.AfterFunc(a.grace, remove)
	}
}

func (n *Native) Prompt(ctx context.Context, terminalID, text string) error {
	if terminalID == "" || text == "" {
		return proto.Errf(proto.CodeInvalidArgument, "terminal_id and text required")
	}
	a, err := n.find(terminalID)
	if err != nil {
		return err
	}
	// Wait for the CLI's first output (it has drawn its UI) or the timeout.
	wait := time.NewTimer(time.Until(a.started.Add(a.promptReady)))
	defer wait.Stop()
	select {
	case <-a.firstOut:
	case <-wait.C:
	case <-a.done:
	case <-ctx.Done():
		return ctx.Err()
	}
	if err := a.write(text); err != nil {
		return err
	}
	select { // let a TUI consume the text before the submit key
	case <-time.After(150 * time.Millisecond):
	case <-ctx.Done():
		return ctx.Err()
	}
	return a.write("\r")
}

func (a *nagent) write(s string) error {
	return a.writeBytes([]byte(s))
}

func (a *nagent) writeBytes(b []byte) error {
	a.mu.Lock()
	gone := a.exited
	a.mu.Unlock()
	if gone {
		return proto.Errf(proto.CodeNotFound, "agent "+a.id+" has exited")
	}
	a.wmu.Lock()
	defer a.wmu.Unlock()
	_ = a.ptmx.SetWriteDeadline(time.Now().Add(5 * time.Second))
	if _, err := a.ptmx.Write(b); err != nil {
		return proto.Errf(proto.CodeInternal, "write: "+err.Error())
	}
	return nil
}

func (n *Native) SubscribeRaw(_ context.Context, terminalID string) (*RawSubscription, error) {
	a, err := n.find(terminalID)
	if err != nil {
		return nil, err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	initial := make([]byte, len(a.rawBuf))
	copy(initial, a.rawBuf)
	if a.exited {
		ch := make(chan []byte)
		close(ch)
		return &RawSubscription{Initial: initial, Ch: ch, Close: func() {}}, nil
	}
	a.rawSubSeq++
	id := a.rawSubSeq
	ch := make(chan []byte, 64)
	a.rawSubs[id] = ch
	var once sync.Once
	return &RawSubscription{
		Initial: initial,
		Ch:      ch,
		Close: func() {
			once.Do(func() {
				a.mu.Lock()
				if sub, ok := a.rawSubs[id]; ok {
					delete(a.rawSubs, id)
					close(sub)
				}
				a.mu.Unlock()
			})
		},
	}, nil
}

func (n *Native) WriteRaw(_ context.Context, terminalID string, data []byte) error {
	if len(data) == 0 {
		return proto.Errf(proto.CodeInvalidArgument, "data required")
	}
	a, err := n.find(terminalID)
	if err != nil {
		return err
	}
	return a.writeBytes(data)
}

func (n *Native) Stop(ctx context.Context, terminalID string) error {
	a, err := n.find(terminalID)
	if err != nil {
		return err
	}
	a.mu.Lock()
	a.stopping = true
	exited := a.exited
	a.mu.Unlock()
	if exited { // already gone, just clean up
		n.mu.Lock()
		delete(n.agents, a.id)
		n.mu.Unlock()
		n.notify()
		return nil
	}
	pid := a.cmd.Process.Pid
	_ = syscall.Kill(-pid, syscall.SIGTERM) // pid is a session/group leader (Setsid)
	go func() {
		select {
		case <-a.done:
		case <-time.After(a.killAfter):
			_ = syscall.Kill(-pid, syscall.SIGKILL)
		}
	}()
	select {
	case <-a.done:
	case <-time.After(time.Second):
	case <-ctx.Done():
	}
	return nil
}

func (n *Native) Read(_ context.Context, p ReadParams) (string, error) {
	a, err := n.find(p.TerminalID)
	if err != nil {
		return "", err
	}
	src, format := p.Source, p.Format
	if src == "" {
		src = "visible"
	}
	if src != "visible" && src != "recent" {
		return "", proto.Errf(proto.CodeInvalidArgument, "source must be visible|recent")
	}
	if format == "" {
		format = "text"
	}
	if format != "text" && format != "ansi" {
		return "", proto.Errf(proto.CodeInvalidArgument, "format must be text|ansi")
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if src == "visible" {
		return a.vt.Visible(format == "ansi"), nil
	}
	return a.vt.Recent(p.Lines, format == "ansi"), nil
}

func (n *Native) Input(_ context.Context, terminalID, text string, keys []string) error {
	if text == "" && len(keys) == 0 {
		return proto.Errf(proto.CodeInvalidArgument, "text or keys required")
	}
	a, err := n.find(terminalID)
	if err != nil {
		return err
	}
	var seq strings.Builder
	seq.WriteString(text)
	for _, k := range keys {
		b, err := keyBytes(k)
		if err != nil {
			return err
		}
		seq.WriteString(b)
	}
	return a.write(seq.String())
}

func (n *Native) Resize(_ context.Context, terminalID string, cols, rows int) error {
	if cols < 20 || cols > 300 || rows < 8 || rows > 120 {
		return proto.Errf(proto.CodeInvalidArgument, "cols must be 20..300 and rows 8..120")
	}
	a, err := n.find(terminalID)
	if err != nil {
		return err
	}
	a.mu.Lock()
	gone := a.exited
	if !gone {
		a.vt.Resize(rows, cols)
	}
	a.mu.Unlock()
	if gone {
		return proto.Errf(proto.CodeNotFound, "agent "+a.id+" has exited")
	}
	a.wmu.Lock()
	defer a.wmu.Unlock()
	if err := setPTYSize(a.ptmx.Fd(), cols, rows); err != nil {
		return proto.Errf(proto.CodeInternal, "resize: "+err.Error())
	}
	return nil
}

// Watch reports observability as connected and pokes the observer whenever an
// agent's status set changes (working<->idle is time-driven, so it is polled).
func (n *Native) Watch(ctx context.Context, w Watcher) {
	n.mu.Lock()
	n.wsN++
	key := n.wsN
	n.ws[key] = w
	n.mu.Unlock()
	defer func() { n.mu.Lock(); delete(n.ws, key); n.mu.Unlock() }()
	w.State(true)
	last := ""
	t := time.NewTicker(nativeWatchEvery)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		list, _ := n.List(ctx)
		var b strings.Builder
		for _, a := range list {
			fmt.Fprintf(&b, "%s=%s;", a.TerminalID, a.Status)
		}
		if s := b.String(); s != last {
			last = s
			w.Trigger()
		}
	}
}
