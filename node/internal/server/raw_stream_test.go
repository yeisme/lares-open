//go:build linux || darwin

package server

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"lares/node/internal/executor"
	"lares/node/internal/herdr"
	"lares/node/internal/proto"
)

func TestRawPTYPassthroughAndRealSIGWINCH(t *testing.T) {
	nat := executor.NewNative()
	// Real POSIX shell script in an OS PTY:
	// - prints initial alt-screen + TrueColor + initial stty size
	// - traps SIGWINCH and prints "WINCH:<rows> <cols>" whenever kernel TIOCSWINSZ fires
	// - reads a line and echoes it back so we prove raw_input round-trip
	// A real OS PTY needs a child that keeps reading across the EINTR that
	// accompanies SIGWINCH: shell read loops (dash, and bash under a pty) exit on
	// that interrupted read, which made the agent disappear before raw input
	// could be replayed. Use a tiny Python probe instead so alt-screen/TrueColor,
	// real SIGWINCH and raw stdin round-trip are all deterministic.
	probeSrc := `import os, signal, sys

def winch(signum, frame):
    try:
        sz = os.get_terminal_size(sys.stdout.fileno())
        rows, cols = sz.lines, sz.columns
    except OSError:
        rows = cols = 0
    sys.stdout.write("\r\nWINCH:%d %d\r\n" % (rows, cols))
    sys.stdout.flush()

signal.signal(signal.SIGWINCH, winch)
try:
    sz = os.get_terminal_size(sys.stdout.fileno())
    rows, cols = sz.lines, sz.columns
except OSError:
    rows = cols = 0
sys.stdout.write("\x1b[?1049h\x1b[38;2;74;222;128mRAW_READY:%d %d\x1b[0m\r\n" % (rows, cols))
sys.stdout.flush()
while True:
    line = sys.stdin.readline()
    if not line:
        break
    sys.stdout.write("GOT_RAW:%s\r\n" % line.rstrip("\r\n"))
    sys.stdout.flush()
`
	probeDir := t.TempDir()
	probePath := filepath.Join(probeDir, "pty_probe.py")
	if err := os.WriteFile(probePath, []byte(probeSrc), 0o644); err != nil {
		t.Fatalf("write probe: %v", err)
	}
	pyBin, err := exec.LookPath("python3")
	if err != nil {
		t.Skip("python3 not available for the pty probe")
	}
	nat.Override = map[string][]string{"rawsh": {pyBin, probePath}}

	h := start(t, nat)
	t.Cleanup(func() {
		list, _ := nat.List(t.Context())
		for _, a := range list {
			_ = nat.Stop(t.Context(), a.TerminalID)
		}
	})

	started := h.call(1, "agents.start", `{"cwd":"`+t.TempDir()+`","runtime":"rawsh","name":"raw-test","pty_mode":"raw"}`)
	if started["error"] != nil {
		t.Fatalf("agents.start failed: %v", started)
	}
	agentObj := started["result"].(map[string]any)["agent"].(map[string]any)
	tid := agentObj["terminal_id"].(string)
	if agentObj["pty_passthrough"] != true {
		t.Fatalf("expected pty_passthrough=true for native PTY agent, got %v", agentObj)
	}

	att := h.call(2, "terminal.attach", `{"terminal_id":"`+tid+`","mode":"raw","cols":96,"rows":28}`)
	if att["error"] != nil {
		t.Fatalf("terminal.attach raw failed: %v", att)
	}
	attRes := att["result"].(map[string]any)
	if attRes["mode"] != "raw" || attRes["resize_supported"] != true {
		t.Fatalf("expected raw mode + resize_supported=true, got %v", attRes)
	}
	sid := attRes["stream_id"].(string)

	var collected strings.Builder
	if initB64, ok := attRes["initial_b64"].(string); ok && initB64 != "" {
		b, err := base64.StdEncoding.DecodeString(initB64)
		if err != nil {
			t.Fatalf("bad initial_b64: %v", err)
		}
		collected.Write(b)
	}

	callAndCollect := func(id int, method, params string) map[string]any {
		h.send(id, method, params)
		deadline := time.After(5 * time.Second)
		for {
			select {
			case m, ok := <-h.lines:
				if !ok {
					t.Fatal("stdout closed")
				}
				if m["t"] == "evt" && m["event"] == "terminal.data" {
					data := m["data"].(map[string]any)
					if data["stream_id"] == sid {
						if b64, ok := data["data_b64"].(string); ok {
							if raw, err := base64.StdEncoding.DecodeString(b64); err == nil {
								collected.Write(raw)
							}
						}
					}
					continue
				}
				if m["t"] == "res" && m["id"] == float64(id) {
					return m
				}
			case <-deadline:
				t.Fatalf("timeout waiting for response %d (%s)", id, method)
			}
		}
	}

	drainUntil := func(needle string, timeout time.Duration) bool {
		deadline := time.After(timeout)
		for {
			if strings.Contains(collected.String(), needle) {
				return true
			}
			select {
			case m, ok := <-h.lines:
				if !ok {
					return strings.Contains(collected.String(), needle)
				}
				if m["t"] == "evt" && m["event"] == "terminal.data" {
					data := m["data"].(map[string]any)
					if data["stream_id"] == sid {
						if b64, ok := data["data_b64"].(string); ok {
							if raw, err := base64.StdEncoding.DecodeString(b64); err == nil {
								collected.Write(raw)
							}
						}
					}
				}
			case <-deadline:
				return strings.Contains(collected.String(), needle)
			}
		}
	}

	// 1. Verify verbatim alt-screen + TrueColor escape bytes arrive over terminal.data
	if !drainUntil("\x1b[?1049h", 3*time.Second) {
		t.Fatalf("missing verbatim alt-screen sequence in raw stream: %q", collected.String())
	}
	if !drainUntil("RAW_READY:", 3*time.Second) {
		t.Fatalf("missing RAW_READY marker in raw stream: %q", collected.String())
	}

	// 2. Real SIGWINCH test: resize to 132x40 -> kernel TIOCSWINSZ -> child trap prints WINCH:40 132
	rsz := callAndCollect(3, "terminal.resize", `{"terminal_id":"`+tid+`","cols":132,"rows":40}`)
	if rsz["error"] != nil {
		t.Fatalf("terminal.resize failed: %v", rsz)
	}
	if !drainUntil("WINCH:40 132", 3*time.Second) {
		t.Fatalf("expected child process to receive real SIGWINCH and report 'WINCH:40 132', got: %q", collected.String())
	}

	// 3. Raw stdin bytes round-trip verbatim
	payload := base64.StdEncoding.EncodeToString([]byte("MOUSE_OK_12_5\n"))
	inp := callAndCollect(4, "terminal.input_raw", `{"terminal_id":"`+tid+`","data_b64":"`+payload+`"}`)
	if inp["error"] != nil {
		t.Fatalf("terminal.input_raw failed: %v", inp)
	}
	if !drainUntil("GOT_RAW:MOUSE_OK_12_5", 3*time.Second) {
		t.Fatalf("expected raw_input echo, got: %q", collected.String())
	}

	_ = callAndCollect(5, "terminal.detach", `{"stream_id":"`+sid+`"}`)
}

func TestHerdrRawAttachNegotiatesHonestRasterFallback(t *testing.T) {
	f := newFakeHerdr(t)
	f.set(func() {
		f.agents = []map[string]any{agent("term_h1", "w1:p1", "pi", "working")}
		f.screen = "\x1b[32mherdr screen\x1b[0m"
	})
	nat := executor.NewNative()
	hyb := executor.NewHybrid(herdr.New(f.path), nat)
	h := start(t, hyb)

	att := h.call(1, "terminal.attach", `{"terminal_id":"term_h1","mode":"raw","cols":100,"rows":30}`)
	if att["error"] != nil {
		t.Fatalf("attach should negotiate raster fallback, got error: %v", att)
	}
	b, _ := json.Marshal(att["result"])
	res := att["result"].(map[string]any)
	if res["mode"] != "raster" || res["resize_supported"] != false {
		t.Fatalf("expected honest raster fallback for herdr pane, got %s", string(b))
	}
}

func TestHerdrAttachFallbackWhenBinaryMissing(t *testing.T) {
	// Direct AttachHerdrPTY call with missing binary must return CodeUnsupported.
	if _, err := herdr.AttachHerdrPTY(t.Context(), "/nonexistent/herdr-missing-bin", "w1:p1", false); err == nil {
		t.Fatal("expected unsupported error for missing herdr binary")
	}

	f := newFakeHerdr(t)
	f.set(func() {
		f.agents = []map[string]any{agent("term_h2", "w1:p2", "pi", "working")}
		f.screen = "\x1b[32mherdr fallback screen\x1b[0m"
	})
	nat := executor.NewNative()
	hyb := executor.NewHybrid(herdr.New(f.path), nat)
	h := start(t, hyb)
	h.s.HerdrBin = "/nonexistent/herdr-missing-bin"

	att := h.call(1, "terminal.attach", `{"terminal_id":"term_h2","mode":"herdr_attach","cols":100,"rows":30}`)
	if att["error"] != nil {
		t.Fatalf("herdr_attach should fall back to raster when binary missing, got error: %v", att)
	}
	res := att["result"].(map[string]any)
	if res["mode"] != "raster" || res["resize_supported"] != false {
		t.Fatalf("expected raster fallback when herdr binary missing, got %v", res)
	}
}

// Project a real test PTY as a Herdr pane without requiring a Herdr daemon.
type projectedPTY struct {
	*executor.Native
	name string
}

func (p projectedPTY) List(ctx context.Context) ([]proto.NodeAgent, error) {
	agents, err := p.Native.List(ctx)
	for i := range agents {
		agents[i].PaneID = "w1:p3"
		agents[i].Name = p.name
	}
	return agents, err
}

func TestHerdrAttachArgvAndCleanup(t *testing.T) {
	for _, takeover := range []bool{false, true} {
		t.Run(fmt.Sprintf("takeover=%t", takeover), func(t *testing.T) {
			// The stand-in records the exact argv, then execs a long-lived process with the same PID.
			dir := t.TempDir()
			t.Setenv("ATTACH_RECORD", filepath.Join(dir, "attach"))
			bin := filepath.Join(dir, "herdr")
			script := `#!/bin/sh
printf '%s\n' "$$" "$@" > "$ATTACH_RECORD"
echo READY
exec sleep 60
`
			if err := os.WriteFile(bin, []byte(script), 0700); err != nil {
				t.Fatal(err)
			}
			native := executor.NewNative()
			native.Override = map[string][]string{"shell": {"/bin/sh", "-c", "echo pane-ready; while read -r line; do echo reply-$line; done"}}
			pane, err := native.Start(t.Context(), executor.StartParams{Cwd: dir, Runtime: "shell", Name: "underlying"})
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = native.Stop(context.Background(), pane.TerminalID) })
			projection := projectedPTY{Native: native}
			target := "w1:p3"
			if takeover {
				projection.name = "agent target 01"
				target = projection.name
			}
			h := start(t, projection)
			h.s.HerdrBin = bin
			att := h.call(1, "terminal.attach", fmt.Sprintf(`{"terminal_id":%q,"mode":"herdr_attach","takeover":%t}`, pane.TerminalID, takeover))
			res, ok := att["result"].(map[string]any)
			if !ok || res["mode"] != "herdr_attach" || res["resize_supported"] != true {
				t.Fatalf("attach: %v", att)
			}
			h.wait(3*time.Second, isEvt("terminal.data"))
			out, err := os.ReadFile(os.Getenv("ATTACH_RECORD"))
			if err != nil {
				t.Fatal(err)
			}
			lines := strings.Split(strings.TrimSuffix(string(out), "\n"), "\n")
			want := []string{"agent", "attach", target}
			if takeover {
				want = append(want, "--takeover")
			}
			if !slices.Equal(lines[1:], want) {
				t.Fatalf("got argv %q, want %q", lines[1:], want)
			}
			pid, err := strconv.Atoi(lines[0])
			if err != nil || pid <= 0 {
				t.Fatalf("bad child pid %q", lines[0])
			}
			if err := syscall.Kill(pid, 0); err != nil {
				t.Fatalf("attach child not running: %v", err)
			}
			det := h.call(2, "terminal.detach", fmt.Sprintf(`{"stream_id":%q}`, res["stream_id"]))
			if det["error"] != nil || syscall.Kill(pid, 0) != syscall.ESRCH {
				t.Fatalf("attach child %d not reaped: %v", pid, det)
			}
			// Ask the underlying PTY for a fresh reply after detach (a cached screen cannot satisfy this).
			if err := native.Input(t.Context(), pane.TerminalID, "alive", []string{"enter"}); err != nil {
				t.Fatal(err)
			}
			deadline := time.Now().Add(2 * time.Second)
			for {
				out, err := native.Read(t.Context(), executor.ReadParams{TerminalID: pane.TerminalID})
				if err == nil && strings.Contains(out, "reply-alive") {
					break
				}
				if time.Now().After(deadline) {
					t.Fatalf("underlying pane did not reply: %q %v", out, err)
				}
				time.Sleep(10 * time.Millisecond)
			}
		})
	}
}

func TestMetricsReadRPC(t *testing.T) {
	h := start(t, executor.NewNative())
	// Verify metrics.read RPC returns { brief, metrics }.
	home := t.TempDir()
	h.s.Home = home
	sessDir := filepath.Join(home, ".claude", "projects", "demo")
	if err := os.MkdirAll(sessDir, 0o755); err != nil {
		t.Fatal(err)
	}
	sessFile := filepath.Join(sessDir, "m1.jsonl")
	sessBody := `{"type":"user","message":{"role":"user","content":"Check metrics RPC"}}` + "\n" +
		`{"type":"assistant","message":{"usage":{"input_tokens":100,"output_tokens":20,"cache_read_input_tokens":400},"content":[{"type":"tool_use","name":"Read","input":{"file_path":"README.md"}}]}}` + "\n"
	if err := os.WriteFile(sessFile, []byte(sessBody), 0o644); err != nil {
		t.Fatal(err)
	}
	paramsJSON, _ := json.Marshal(map[string]string{"session_path": sessFile, "runtime": "claude"})
	mResp := h.call(4, "metrics.read", string(paramsJSON))
	if mResp["error"] != nil {
		t.Fatalf("metrics.read failed: %v", mResp)
	}
	mRes := mResp["result"].(map[string]any)
	brief := mRes["brief"].(map[string]any)
	metrics := mRes["metrics"].(map[string]any)
	if brief["task_brief"] != "Check metrics RPC" {
		t.Fatalf("unexpected task_brief: %v", brief)
	}
	if metrics["turns"] != float64(1) || metrics["cache_hit_pct"] != float64(80) {
		t.Fatalf("unexpected metrics: %v", metrics)
	}
}
