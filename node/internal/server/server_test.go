package server

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"lares/node/internal/executor"
	"lares/node/internal/herdr"
)

type harness struct {
	t     *testing.T
	in    io.WriteCloser
	lines chan map[string]any
	done  chan struct{}
	s     *Server
}

func start(t *testing.T, ex executor.Executor) *harness {
	t.Helper()
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	s := New("9.9.9", ex, log.New(io.Discard, "", 0))
	s.NoRuntimeVersions = true
	s.SampleEvery = 100 * time.Millisecond
	s.PollEvery = 200 * time.Millisecond
	s.ReconcileInt = time.Hour
	s.FrameEvery = 20 * time.Millisecond
	h := &harness{t: t, in: inW, lines: make(chan map[string]any, 1024), done: make(chan struct{}), s: s}
	go func() {
		sc := bufio.NewScanner(outR)
		sc.Buffer(make([]byte, 1<<20), 8<<20)
		for sc.Scan() {
			var m map[string]any
			if err := json.Unmarshal(sc.Bytes(), &m); err != nil {
				t.Errorf("non-JSON frame on stdout: %q", sc.Text())
				continue
			}
			h.lines <- m
		}
		close(h.lines)
	}()
	go func() { s.Serve(context.Background(), inR, outW); outW.Close(); close(h.done) }()
	t.Cleanup(func() { inW.Close(); <-h.done })
	return h
}

func (h *harness) send(id int, method, params string) {
	if params == "" {
		params = "{}"
	}
	_, _ = io.WriteString(h.in, `{"t":"req","id":`+itoa(id)+`,"method":"`+method+`","params":`+params+"}\n")
}

func itoa(i int) string { b, _ := json.Marshal(i); return string(b) }

// next returns the first frame matching pred within d; non-matching frames are kept in `seen`.
func (h *harness) wait(d time.Duration, pred func(map[string]any) bool) map[string]any {
	h.t.Helper()
	to := time.After(d)
	for {
		select {
		case m, ok := <-h.lines:
			if !ok {
				h.t.Fatal("stdout closed")
			}
			if pred(m) {
				return m
			}
		case <-to:
			h.t.Fatal("timeout waiting for frame")
		}
	}
}

func isEvt(name string) func(map[string]any) bool {
	return func(m map[string]any) bool { return m["t"] == "evt" && m["event"] == name }
}

func isRes(id int) func(map[string]any) bool {
	return func(m map[string]any) bool { return m["t"] == "res" && m["id"] == float64(id) }
}

func (h *harness) call(id int, method, params string) map[string]any {
	h.send(id, method, params)
	return h.wait(5*time.Second, isRes(id))
}

func TestHelloFirstAndFraming(t *testing.T) {
	f := newFakeHerdr(t)
	h := start(t, herdr.New(f.path))
	first := <-h.lines
	if first["t"] != "evt" || first["event"] != "hello" {
		t.Fatalf("first frame must be hello, got %v", first)
	}
	d := first["data"].(map[string]any)
	if d["protocol"] != "lares.node.v1" || d["node_version"] != "9.9.9" || d["executor"] != "herdr" {
		t.Fatalf("bad hello %v", d)
	}
	hd := d["herdr"].(map[string]any)
	if hd["available"] != true || hd["version"] != "0.9.5" {
		t.Fatalf("bad herdr info %v", hd)
	}
	for _, k := range []string{"machine_id", "hostname", "os", "arch", "kind_hint", "runtimes", "capabilities"} {
		if _, ok := d[k]; !ok {
			t.Errorf("hello missing %s", k)
		}
	}
	// id is echoed verbatim, string ids too
	_, _ = io.WriteString(h.in, `{"t":"req","id":"abc","method":"ping","params":{}}`+"\n")
	r := h.wait(3*time.Second, func(m map[string]any) bool { return m["t"] == "res" && m["id"] == "abc" })
	if _, ok := r["result"].(map[string]any)["now"]; !ok {
		t.Fatalf("ping result %v", r)
	}
	// bad json and unknown method produce errors, not crashes
	_, _ = io.WriteString(h.in, "not json\n")
	e := h.wait(3*time.Second, func(m map[string]any) bool { return m["t"] == "res" && m["id"] == nil })
	if e["error"].(map[string]any)["code"] != "invalid_argument" {
		t.Fatalf("bad json -> %v", e)
	}
	r = h.call(2, "nope.nope", "")
	if r["error"].(map[string]any)["code"] != "unsupported" {
		t.Fatalf("unknown -> %v", r)
	}
	// sample events flow
	h.wait(3*time.Second, isEvt("sample"))
	r = h.call(3, "telemetry.sample", "")
	if _, ok := r["result"].(map[string]any)["ncpu"]; !ok {
		t.Fatalf("telemetry %v", r)
	}
}

func TestAgentsListMapping(t *testing.T) {
	f := newFakeHerdr(t)
	noAgent := agent("term_shell", "w1:p9", "", "unknown")
	noAgent["agent"] = nil
	f.set(func() { f.agents = []map[string]any{agent("term_a", "w1:p1", "claude", "working"), noAgent} })
	h := start(t, herdr.New(f.path))
	r := h.call(1, "agents.list", "")
	res := r["result"].(map[string]any)
	ags := res["agents"].([]any)
	if len(ags) != 1 {
		t.Fatalf("want 1 agent (shell pane filtered), got %d", len(ags))
	}
	a := ags[0].(map[string]any)
	if a["terminal_id"] != "term_a" || a["pane_id"] != "w1:p1" || a["agent"] != "claude" || a["status"] != "working" ||
		a["cwd"] != "/work" || a["title"] != "title term_a" || a["session_path"] != "/s/term_a.jsonl" || a["state_change_seq"] != float64(7) || a["updated_at"] == "" {
		t.Fatalf("mapping: %v", a)
	}
	if res["observability"] != "connected" {
		t.Fatalf("observability %v", res["observability"])
	}
}

func TestStatusEventsAndRemoval(t *testing.T) {
	f := newFakeHerdr(t)
	f.set(func() { f.agents = []map[string]any{agent("term_a", "w1:p1", "pi", "idle")} })
	h := start(t, herdr.New(f.path))
	h.wait(5*time.Second, isEvt("observability")) // stream connected
	f.set(func() { f.agents[0]["agent_status"] = "blocked" })
	f.emit(`{"event":"pane.agent_status_changed","data":{"pane_id":"w1:p1","agent_status":"blocked"}}`)
	ev := h.wait(5*time.Second, isEvt("agent.status"))
	a := ev["data"].(map[string]any)["agent"].(map[string]any)
	if a["terminal_id"] != "term_a" || a["status"] != "blocked" {
		t.Fatalf("status evt %v", a)
	}
	f.set(func() { f.agents = nil })
	f.emit(`{"event":"pane.closed","data":{"pane_id":"w1:p1"}}`)
	ev = h.wait(5*time.Second, isEvt("agent.removed"))
	if ev["data"].(map[string]any)["terminal_id"] != "term_a" {
		t.Fatalf("removed evt %v", ev)
	}
}

func TestDisconnectObservabilityAndReconnect(t *testing.T) {
	f := newFakeHerdr(t)
	f.set(func() { f.agents = []map[string]any{agent("term_a", "w1:p1", "pi", "idle")} })
	h := start(t, herdr.New(f.path))
	h.wait(5*time.Second, func(m map[string]any) bool {
		return isEvt("observability")(m) && m["data"].(map[string]any)["state"] == "connected"
	})
	f.stop()
	h.wait(5*time.Second, func(m map[string]any) bool {
		return isEvt("observability")(m) && m["data"].(map[string]any)["state"] == "observability_disconnected"
	})
	// herdr unreachable: list is empty + disconnected, not an error
	r := h.call(1, "agents.list", "")
	res := r["result"].(map[string]any)
	if len(res["agents"].([]any)) != 0 || res["observability"] != "observability_disconnected" {
		t.Fatalf("down list: %v", r)
	}
	f.restart()
	h.wait(10*time.Second, func(m map[string]any) bool {
		return isEvt("observability")(m) && m["data"].(map[string]any)["state"] == "connected"
	})
}

func TestTerminalFrameDedupe(t *testing.T) {
	f := newFakeHerdr(t)
	f.set(func() { f.agents = []map[string]any{agent("term_a", "w1:p1", "pi", "idle")} })
	h := start(t, herdr.New(f.path))
	r := h.call(1, "terminal.attach", `{"terminal_id":"term_a","format":"ansi","history_lines":50}`)
	res := r["result"].(map[string]any)
	sid := res["stream_id"].(string)
	if res["history"] != "hello" {
		t.Fatalf("expected attach history, got %v", res["history"])
	}
	fr := h.wait(3*time.Second, isEvt("terminal.frame"))
	d := fr["data"].(map[string]any)
	if d["stream_id"] != sid || d["terminal_id"] != "term_a" || d["text"] != "hello" || d["seq"] != float64(1) {
		t.Fatalf("first frame %v", d)
	}
	// Unchanged screen for many poll intervals -> no more frames.
	count := func(d time.Duration) (n int, last map[string]any) {
		end := time.After(d)
		for {
			select {
			case m := <-h.lines:
				if isEvt("terminal.frame")(m) {
					n++
					last = m["data"].(map[string]any)
				}
			case <-end:
				return
			}
		}
	}
	if n, _ := count(300 * time.Millisecond); n != 0 {
		t.Fatalf("unchanged screen produced %d frames", n)
	}
	f.set(func() { f.screen = "\x1b[31mred\x1b[0m" })
	n, last := count(300 * time.Millisecond)
	if n != 1 || last["seq"] != float64(2) || !strings.Contains(last["text"].(string), "red") {
		t.Fatalf("changed screen n=%d last=%v", n, last)
	}
	h.call(2, "terminal.detach", `{"stream_id":"`+sid+`"}`)
	time.Sleep(60 * time.Millisecond)
	f.set(func() { f.screen = "after detach" })
	if n, _ := count(200 * time.Millisecond); n != 0 {
		t.Fatalf("frames after detach: %d", n)
	}
	// input maps to pane.send_text / pane.send_keys
	h.call(3, "terminal.input", `{"terminal_id":"term_a","text":"ls","keys":["Enter"]}`)
	calls := strings.Join(f.called(), ",")
	if !strings.Contains(calls, "pane.send_text,pane.send_keys") {
		t.Fatalf("calls %s", calls)
	}
	// Mirror resize validates bounds and never changes the Herdr pane layout.
	if bad := h.call(4, "terminal.resize", `{"terminal_id":"term_a","cols":5,"rows":20}`); bad["error"] == nil {
		t.Fatalf("expected invalid_argument for small cols: %v", bad)
	}
	resize := h.call(5, "terminal.resize", `{"terminal_id":"term_a","cols":120,"rows":36}`)
	if resize["error"].(map[string]any)["code"] != "unsupported" || slices.Contains(f.called(), "pane.resize") {
		t.Fatalf("unexpected resize response or RPC: %v, %v", resize, f.called())
	}
}

func TestStartPromptStop(t *testing.T) {
	f := newFakeHerdr(t)
	f.set(func() { f.agents = []map[string]any{agent("term_new", "w9:p1", "claude", "idle")} })
	h := start(t, herdr.New(f.path))
	r := h.call(1, "agents.start", `{"cwd":"/tmp","runtime":"claude","name":"bot1","prompt":"go"}`)
	if r["error"] != nil {
		t.Fatalf("start: %v", r)
	}
	a := r["result"].(map[string]any)["agent"].(map[string]any)
	if a["terminal_id"] != "term_new" || a["name"] != "bot1" {
		t.Fatalf("agent %v", a)
	}
	calls := strings.Join(f.called(), ",")
	i, j, k := strings.Index(calls, "workspace.create"), strings.Index(calls, "agent.start"), strings.Index(calls, "agent.prompt")
	if !(i >= 0 && i < j && j < k) {
		t.Fatalf("order: %s", calls)
	}
	if r = h.call(2, "agents.stop", `{"terminal_id":"term_new"}`); r["result"].(map[string]any)["stopped"] != true {
		t.Fatalf("stop %v", r)
	}
	if !strings.Contains(strings.Join(f.called(), ","), "pane.close") {
		t.Fatal("pane.close not called")
	}
	if r = h.call(3, "agents.read", `{"terminal_id":"term_new","source":"recent","lines":20}`); r["result"].(map[string]any)["text"] != "hello" {
		t.Fatalf("read %v", r)
	}
	if r = h.call(4, "agents.start", `{"cwd":"","runtime":"claude","name":"x"}`); r["error"].(map[string]any)["code"] != "invalid_argument" {
		t.Fatalf("invalid start %v", r)
	}
	if r = h.call(5, "agents.read", `{"terminal_id":"ghost"}`); r["error"].(map[string]any)["code"] != "not_found" {
		t.Fatalf("not found %v", r)
	}
}

func TestStartWaitsForPaneShell(t *testing.T) {
	f := newFakeHerdr(t)
	f.set(func() { f.agents = []map[string]any{agent("term_new", "w9:p1", "pi", "idle")}; f.busy = 2 })
	h := start(t, herdr.New(f.path))
	if r := h.call(1, "agents.start", `{"cwd":"/tmp","runtime":"pi","name":"b1"}`); r["error"] != nil {
		t.Fatalf("start after busy: %v", r)
	}
	old := herdr.StartReadyTimeout
	herdr.StartReadyTimeout = 200 * time.Millisecond
	defer func() { herdr.StartReadyTimeout = old }()
	f.set(func() { f.busy = 1000 })
	if r := h.call(2, "agents.start", `{"cwd":"/tmp","runtime":"pi","name":"b2"}`); r["error"] == nil {
		t.Fatalf("expected busy error: %v", r)
	}
	if !strings.Contains(strings.Join(f.called(), ","), "workspace.close") {
		t.Fatal("failed start must close the workspace it created")
	}
}

func TestDrainAndNativeUnsupported(t *testing.T) {
	f := newFakeHerdr(t)
	f.set(func() { f.agents = []map[string]any{agent("term_a", "w1:p1", "pi", "working")} })
	h := start(t, herdr.New(f.path))
	r := h.call(1, "node.drain", `{"timeout_ms":0}`)
	res := r["result"].(map[string]any)
	if res["drained"] != false || res["busy_agents"] != float64(1) {
		t.Fatalf("drain busy %v", res)
	}
	go func() { time.Sleep(300 * time.Millisecond); f.set(func() { f.agents[0]["agent_status"] = "idle" }) }()
	r = h.call(2, "node.drain", `{"timeout_ms":5000}`)
	if r["result"].(map[string]any)["drained"] != true {
		t.Fatalf("drain %v", r)
	}

	if r = h.call(9, "agents.start", `{"cwd":"/nonexistent-lares-test","runtime":"pi","name":"n"}`); r["error"].(map[string]any)["code"] != "not_found" {
		t.Fatalf("herdr missing cwd %v", r)
	}

	h2 := start(t, executor.NewNative())
	if r = h2.call(1, "agents.start", `{"cwd":"/nonexistent-lares-test","runtime":"pi","name":"n"}`); r["error"].(map[string]any)["code"] != "not_found" {
		t.Fatalf("native %v", r)
	}
}

func TestServeReturnsOnCancel(t *testing.T) {
	f := newFakeHerdr(t)
	s := New("test", herdr.New(f.path), log.New(io.Discard, "", 0))
	inR, _ := io.Pipe()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Serve(ctx, inR, io.Discard); close(done) }()
	time.Sleep(100 * time.Millisecond)
	cancel()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("Serve must return on SIGTERM even while stdin stays open")
	}
}

func TestExpandHome(t *testing.T) {
	home, _ := os.UserHomeDir()
	for in, want := range map[string]string{"~/lares-worktrees/r-1": filepath.Join(home, "lares-worktrees/r-1"), "/abs/x": "/abs/x", "~other/x": "~other/x", "rel": "rel"} {
		if got := expandHome(in); got != want {
			t.Fatalf("expandHome(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestWorkspaceFsPortsAndTunnel(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "hello.txt"), []byte("hi\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, ".env"), []byte("API_KEY=123\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func(conn net.Conn) {
				defer conn.Close()
				_, _ = io.Copy(conn, conn)
			}(c)
		}
	}()
	port := ln.Addr().(*net.TCPAddr).Port

	h := start(t, executor.NewNative())
	hello := h.wait(2*time.Second, isEvt("hello"))
	caps := hello["data"].(map[string]any)["capabilities"].([]any)
	hasCap := func(want string) bool {
		for _, c := range caps {
			if c == want {
				return true
			}
		}
		return false
	}
	for _, c := range []string{"fs.read", "ports.discover", "tunnel"} {
		if !hasCap(c) {
			t.Fatalf("missing capability %s in %v", c, caps)
		}
	}

	r := h.call(1, "fs.list", fmt.Sprintf(`{"root":%q,"show_hidden":true}`, dir))
	if r["error"] != nil {
		t.Fatalf("fs.list error: %v", r["error"])
	}
	r = h.call(2, "fs.read", fmt.Sprintf(`{"root":%q,"path":"hello.txt"}`, dir))
	if r["result"].(map[string]any)["content"] != "hi\n" {
		t.Fatalf("fs.read unexpected: %v", r)
	}
	r = h.call(3, "fs.read", fmt.Sprintf(`{"root":%q,"path":".env"}`, dir))
	if r["error"].(map[string]any)["code"] != "sensitive_blocked" {
		t.Fatalf("expected sensitive_blocked: %v", r)
	}

	r = h.call(4, "ports.list", `{"include_system":true}`)
	if r["error"] != nil {
		t.Fatalf("ports.list error: %v", r["error"])
	}

	r = h.call(5, "tunnel.open", fmt.Sprintf(`{"channel_id":"c1","target_host":"127.0.0.1","target_port":%d}`, port))
	if r["error"] != nil {
		t.Fatalf("tunnel.open error: %v", r["error"])
	}
	payload := base64.StdEncoding.EncodeToString([]byte("hello-tun"))
	r = h.call(6, "tunnel.data", fmt.Sprintf(`{"channel_id":"c1","data_b64":%q}`, payload))
	if r["error"] != nil {
		t.Fatalf("tunnel.data error: %v", r["error"])
	}
	ev := h.wait(2*time.Second, isEvt("tunnel.data"))
	gotRaw, _ := base64.StdEncoding.DecodeString(ev["data"].(map[string]any)["data_b64"].(string))
	if string(gotRaw) != "hello-tun" {
		t.Fatalf("unexpected tunnel echo: %q", string(gotRaw))
	}
	h.call(7, "tunnel.close", `{"channel_id":"c1"}`)
}

func TestDevHostGitCapabilities(t *testing.T) {
	t.Setenv("LARES_NODE_DEV_HOST_GIT", "")
	for _, flag := range []string{"", "1"} {
		t.Setenv("LARES_NODE_ENABLE_DEV_HOST_GIT", flag)
		h := start(t, executor.NewNative())
		caps := h.wait(2*time.Second, isEvt("hello"))["data"].(map[string]any)["capabilities"].([]any)
		for _, cap := range []string{"telemetry", "agents", "terminal.mirror", "terminal.raw"} {
			if !slices.Contains(caps, any(cap)) {
				t.Fatalf("missing %s in %v", cap, caps)
			}
		}
		for _, cap := range []string{"dev_host_git", "worktree", "git.bundle", "git.diff"} {
			if slices.Contains(caps, any(cap)) != (flag == "1") {
				t.Fatalf("flag=%q: %s in %v", flag, cap, caps)
			}
		}
		if flag == "" {
			for _, method := range []string{"git.status", "git.bundle", "git.diff", "git.apply", "agents.start"} {
				r := h.call(1, method, `{"worktree":{}}`)
				e, ok := r["error"].(map[string]any)
				if !ok || e["code"] != "unsupported" || e["message"] != "extension_disabled: dev_host_git is disabled" {
					t.Fatalf("%s: %v", method, r)
				}
			}
			continue
		}
		dir := t.TempDir()
		for _, args := range [][]string{{"init", "-q", "-b", "main"}, {"-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-qm", "initial"}} {
			cmd := exec.Command("git", args...)
			cmd.Dir = dir
			if out, err := cmd.CombinedOutput(); err != nil {
				t.Fatalf("git %v: %v %s", args, err, out)
			}
		}
		params := fmt.Sprintf(`{"cwd":%q}`, dir)
		for _, method := range []string{"git.status", "git.diff", "git.bundle"} {
			res := h.call(2, method, params)
			if res["error"] != nil || res["result"] == nil {
				t.Fatalf("%s: %v", method, res)
			}
			if method == "git.bundle" {
				bundle := res["result"].(map[string]any)
				bundle["cwd"] = t.TempDir()
				payload, err := json.Marshal(bundle)
				if err != nil {
					t.Fatal(err)
				}
				if applied := h.call(3, "git.apply", string(payload)); applied["error"] != nil {
					t.Fatalf("git.apply: %v", applied)
				}
			}
		}
	}
}
