package tunnel

import (
	"context"
	"encoding/base64"
	"io"
	"net"
	"sync"
	"testing"
	"time"

	"lares/node/internal/proto"
)

type memEmit struct {
	mu     sync.Mutex
	chunks [][]byte
	closed chan string
}

func (e *memEmit) EmitTunnelData(_ string, b64 string) {
	b, _ := base64.StdEncoding.DecodeString(b64)
	e.mu.Lock()
	e.chunks = append(e.chunks, b)
	e.mu.Unlock()
}

func (e *memEmit) EmitTunnelClose(_ string, reason string) {
	select {
	case e.closed <- reason:
	default:
	}
}

func TestTunnelEchoAndTargetGuard(t *testing.T) {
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

	em := &memEmit{closed: make(chan string, 2)}
	mgr := NewManager(em)
	defer mgr.CloseAll()

	// Non-loopback denied by default
	if err := mgr.Open(context.Background(), "ch_bad", "192.168.1.10", 8080); err == nil || err.(*proto.Error).Code != proto.CodeForbidden {
		t.Fatalf("expected forbidden for non-loopback host, got %v", err)
	}

	port := ln.Addr().(*net.TCPAddr).Port
	if err := mgr.Open(context.Background(), "ch_1", "127.0.0.1", port); err != nil {
		t.Fatalf("Open: %v", err)
	}
	if err := mgr.Write("ch_1", base64.StdEncoding.EncodeToString([]byte("ping-pong"))); err != nil {
		t.Fatalf("Write: %v", err)
	}

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		em.mu.Lock()
		var got string
		for _, c := range em.chunks {
			got += string(c)
		}
		em.mu.Unlock()
		if got == "ping-pong" {
			mgr.Ack("ch_1", len(got))
			mgr.Close("ch_1", "done")
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("timed out waiting for tunnel echo")
}
