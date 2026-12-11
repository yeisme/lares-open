package main

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"

	"golang.org/x/net/websocket"
)

func TestPortBridgeBindRelayAndLockTeardown(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/v1/fleet/forwards/fwd_1/ticket", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]string{
			"ticket":     "fftk_test",
			"tcp_ws_url": "ws://" + r.Host + "/v1/fleet/forwards/fwd_1/tcp?ticket=fftk_test",
		})
	})
	mux.Handle("/v1/fleet/forwards/fwd_1/tcp", websocket.Handler(func(ws *websocket.Conn) {
		ws.PayloadType = websocket.BinaryFrame
		buf := make([]byte, 64)
		for {
			n, err := ws.Read(buf)
			if n > 0 {
				_, _ = ws.Write(append([]byte("ECHO:"), buf[:n]...))
			}
			if err != nil {
				return
			}
		}
	}))
	srv := httptest.NewServer(mux)
	defer srv.Close()

	pb := newPortBridge(func() string { return srv.URL })
	na := &NativeAssistant{
		allowed:    func(context.Context) bool { return true },
		portBridge: pb,
		openURI:    func(string) error { return nil },
	}
	defer pb.UnbindAll()

	b, err := na.BindForwardPort(context.Background(), "fwd_1", 0)
	if err != nil || b.LocalPort <= 0 || !b.Active {
		t.Fatalf("BindForwardPort failed: %+v err=%v", b, err)
	}

	c, err := net.Dial("tcp", b.LocalAddr)
	if err != nil {
		t.Fatalf("dial local bound port: %v", err)
	}
	_, _ = io.WriteString(c, "ping")
	buf := make([]byte, 16)
	n, err := c.Read(buf)
	_ = c.Close()
	if err != nil || string(buf[:n]) != "ECHO:ping" {
		t.Fatalf("unexpected relay payload %q err=%v", string(buf[:n]), err)
	}

	// Lock tears down active local bindings and blocks new binds
	na.UpdateTraySummary(0, 0, true)
	if list, _ := na.ListLocalBindings(context.Background()); len(list) != 0 {
		t.Fatalf("expected bindings cleared on lock, got %+v", list)
	}
	if _, err := na.BindForwardPort(context.Background(), "fwd_1", 0); err == nil || err.Error() != errDesktopLock {
		t.Fatalf("expected device_locked error, got %v", err)
	}

	// External URI validation
	if err := na.OpenInLocalIde(context.Background(), "vscode://vscode-remote/ssh-remote+dev/work"); err != nil {
		t.Fatalf("expected vscode:// allowed, got %v", err)
	}
	if err := na.OpenInLocalIde(context.Background(), "javascript:alert(1)"); err == nil || err.Error() != errInvalidURI {
		t.Fatalf("expected invalid_uri, got %v", err)
	}
}
