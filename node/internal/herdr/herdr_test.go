package herdr

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"lares/node/internal/proto"
)

type fakeHerdrServer struct {
	sock       string
	ln         net.Listener
	mu         sync.Mutex
	revision   uint64
	sentTexts  []string
	sentKeys   [][]string
	subTypes   []string
	subHasPane bool
}

func startFakeHerdr(t *testing.T, initialRev uint64) *fakeHerdrServer {
	t.Helper()
	dir, err := os.MkdirTemp("/tmp", "hrd-")
	if err != nil {
		t.Fatalf("mkdirtemp: %v", err)
	}
	sock := filepath.Join(dir, "h.sock")
	ln, err := net.Listen("unix", sock)
	if err != nil {
		_ = os.RemoveAll(dir)
		t.Fatalf("listen unix: %v", err)
	}
	f := &fakeHerdrServer{sock: sock, ln: ln, revision: initialRev}
	go f.serve()
	t.Cleanup(func() {
		_ = ln.Close()
		_ = os.RemoveAll(dir)
	})
	return f
}

func (f *fakeHerdrServer) serve() {
	for {
		c, err := f.ln.Accept()
		if err != nil {
			return
		}
		go f.handleConn(c)
	}
}

func (f *fakeHerdrServer) handleConn(c net.Conn) {
	defer c.Close()
	rd := bufio.NewReader(c)
	line, err := rd.ReadBytes('\n')
	if err != nil {
		return
	}
	var req struct {
		ID     string          `json:"id"`
		Method string          `json:"method"`
		Params json.RawMessage `json:"params"`
	}
	if json.Unmarshal(line, &req) != nil {
		return
	}
	writeResp := func(res any) {
		b, _ := json.Marshal(map[string]any{"id": req.ID, "result": res})
		_, _ = c.Write(append(b, '\n'))
	}
	switch req.Method {
	case "pane.list":
		writeResp(map[string]any{
			"panes": []map[string]any{{"pane_id": "w1:p1", "terminal_id": "term-1"}},
		})
	case "pane.get":
		f.mu.Lock()
		rev := f.revision
		f.mu.Unlock()
		writeResp(map[string]any{
			"pane": map[string]any{"pane_id": "w1:p1", "revision": rev, "state_change_seq": rev},
		})
	case "pane.send_text":
		var p struct {
			Text string `json:"text"`
		}
		_ = json.Unmarshal(req.Params, &p)
		f.mu.Lock()
		f.sentTexts = append(f.sentTexts, p.Text)
		f.mu.Unlock()
		writeResp(map[string]any{"ok": true})
	case "pane.send_keys":
		var p struct {
			Keys []string `json:"keys"`
		}
		_ = json.Unmarshal(req.Params, &p)
		f.mu.Lock()
		f.sentKeys = append(f.sentKeys, p.Keys)
		f.mu.Unlock()
		writeResp(map[string]any{"ok": true})
	case "events.subscribe":
		var p struct {
			Subscriptions []struct {
				Type   string `json:"type"`
				PaneID string `json:"pane_id"`
			} `json:"subscriptions"`
		}
		_ = json.Unmarshal(req.Params, &p)
		f.mu.Lock()
		for _, s := range p.Subscriptions {
			f.subTypes = append(f.subTypes, s.Type)
			if s.PaneID != "" {
				f.subHasPane = true
			}
		}
		f.mu.Unlock()
		writeResp(map[string]any{"subscription_started": true})
		// Emit one broadcast event and keep open briefly until client closes.
		evt, _ := json.Marshal(map[string]any{"event": "pane.updated"})
		_, _ = c.Write(append(evt, '\n'))
		_, _ = rd.ReadBytes('\n')
	}
}

func TestInputSafe_RejectsUnsafeControlChars(t *testing.T) {
	e := New(filepath.Join(t.TempDir(), "unused.sock"))
	err := e.InputSafe(context.Background(), "term-1", "hello\x1b]0;pwn\x07", nil, 0)
	var pe *proto.Error
	if !errors.As(err, &pe) || pe.Code != proto.CodeUnsafeText {
		t.Fatalf("expected CodeUnsafeText, got %v", err)
	}
}

func TestInputSafe_ExpectRevisionConflictSendsZeroBytes(t *testing.T) {
	f := startFakeHerdr(t, 42)
	e := New(f.sock)

	// Mismatched revision must fail with CodeScreenChanged and send zero bytes.
	err := e.InputSafe(context.Background(), "term-1", "approve", []string{"enter"}, 41)
	var pe *proto.Error
	if !errors.As(err, &pe) || pe.Code != proto.CodeScreenChanged {
		t.Fatalf("expected CodeScreenChanged, got %v", err)
	}
	f.mu.Lock()
	if len(f.sentTexts) != 0 || len(f.sentKeys) != 0 {
		t.Fatalf("expected zero sent texts/keys on conflict, got texts=%v keys=%v", f.sentTexts, f.sentKeys)
	}
	f.mu.Unlock()

	// Matching revision succeeds and wraps multiline input in bracketed paste.
	if err := e.InputSafe(context.Background(), "term-1", "line1\nline2", []string{"enter"}, 42); err != nil {
		t.Fatalf("unexpected error on matching revision: %v", err)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.sentTexts) != 1 || f.sentTexts[0] != "\x1b[200~line1\nline2\x1b[201~" {
		t.Fatalf("expected bracketed paste text, got %q", f.sentTexts)
	}
	if len(f.sentKeys) != 1 || len(f.sentKeys[0]) != 1 || f.sentKeys[0][0] != "enter" {
		t.Fatalf("expected enter key, got %v", f.sentKeys)
	}
}

type testWatcher struct {
	mu        sync.Mutex
	connected []bool
	triggers  int
	done      chan struct{}
}

func (w *testWatcher) State(ok bool) {
	w.mu.Lock()
	w.connected = append(w.connected, ok)
	w.mu.Unlock()
}

func (w *testWatcher) Trigger() {
	w.mu.Lock()
	w.triggers++
	n := w.triggers
	w.mu.Unlock()
	if n >= 2 {
		select {
		case <-w.done:
		default:
			close(w.done)
		}
	}
}

func TestWatch_BroadcastOnlySubscriptions(t *testing.T) {
	f := startFakeHerdr(t, 1)
	e := New(f.sock)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	w := &testWatcher{done: make(chan struct{})}
	go e.Watch(ctx, w)

	select {
	case <-w.done:
		cancel()
	case <-ctx.Done():
		t.Fatalf("timed out waiting for broadcast trigger")
	}

	f.mu.Lock()
	defer f.mu.Unlock()
	if f.subHasPane {
		t.Fatalf("expected broadcast-only subscriptions without pane_id, got pane-scoped sub")
	}
	joined := strings.Join(f.subTypes, ",")
	if !strings.Contains(joined, "pane.updated") || !strings.Contains(joined, "layout.updated") {
		t.Fatalf("expected broadcast event types, got %v", f.subTypes)
	}
}

func TestResizeUnsupportedWithoutHerdrRPC(t *testing.T) {
	ex := New(filepath.Join(t.TempDir(), "unreachable.sock"))
	var pe *proto.Error
	if err := ex.Resize(t.Context(), "term", 120, 40); !errors.As(err, &pe) || pe.Code != proto.CodeUnsupported {
		t.Fatalf("resize should return unsupported without dialing Herdr: %v", err)
	}
}
