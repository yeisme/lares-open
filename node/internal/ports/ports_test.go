package ports

import (
	"context"
	"net"
	"testing"
)

func TestListFindsLocalListener(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	wantPort := ln.Addr().(*net.TCPAddr).Port

	got, err := List(context.Background(), true)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	for _, p := range got {
		if p.Port == wantPort {
			return
		}
	}
	t.Fatalf("expected listening port %d in %+v", wantPort, got)
}
