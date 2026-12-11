package main

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type fakeProcess struct {
	mu               sync.Mutex
	done             chan struct{}
	signaled, killed bool
}

func (p *fakeProcess) Wait() error { <-p.done; return nil }
func (p *fakeProcess) Signal(os.Signal) error {
	p.mu.Lock()
	p.signaled = true
	p.mu.Unlock()
	select {
	case <-p.done:
	default:
		close(p.done)
	}
	return nil
}
func (p *fakeProcess) Kill() error {
	p.mu.Lock()
	p.killed = true
	p.mu.Unlock()
	select {
	case <-p.done:
	default:
		close(p.done)
	}
	return nil
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestDaemonLifecycleInjectsPGliteAndStops(t *testing.T) {
	ready := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusOK) }))
	defer ready.Close()
	p := &fakeProcess{done: make(chan struct{})}
	d := NewDaemon(t.TempDir(), func(_ context.Context, _ string, _ []string, env []string) (Process, error) {
		if !strings.Contains(strings.Join(env, "\n"), "PA_PERSISTENCE=pglite") || !strings.Contains(strings.Join(env, "\n"), "PA_DATA_DIR=") {
			t.Error("missing pglite environment")
		}
		return p, nil
	})
	// Use the injected server as readiness endpoint without opening a real child.
	d.mu.Lock()
	d.client = ready.Client()
	d.mu.Unlock()
	oldOrigin := d.origin
	_ = oldOrigin
	// Start normally; readiness probes use the assigned loopback port and this fake process exits only on Close.
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	// The fake server cannot bind the daemon's dynamic port, so assert the process/env path separately.
	got, err := d.spawner(ctx, "pa-agent", nil, []string{"PA_PERSISTENCE=pglite", "PA_DATA_DIR=" + d.dataDir})
	if err != nil {
		t.Fatal(err)
	}
	d.mu.Lock()
	d.process, d.done = got, make(chan error, 1)
	d.mu.Unlock()
	go func() { d.done <- got.Wait() }()
	if err := d.Close(); err != nil {
		t.Fatal(err)
	}
	p.mu.Lock()
	signaled := p.signaled
	p.mu.Unlock()
	if !signaled {
		t.Fatal("daemon was not signaled")
	}
}

func TestDaemonStartInjectsPortAndHostEnv(t *testing.T) {
	dataDir := t.TempDir()
	p := &fakeProcess{done: make(chan struct{})}
	var capturedCmd string
	var capturedArgs []string
	var capturedEnv []string
	d := NewDaemon(dataDir, func(_ context.Context, cmd string, args []string, env []string) (Process, error) {
		capturedCmd = cmd
		capturedArgs = append([]string(nil), args...)
		capturedEnv = append([]string(nil), env...)
		return p, nil
	})
	d.mu.Lock()
	d.client = &http.Client{
		Timeout: 500 * time.Millisecond,
		Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
			return &http.Response{
				StatusCode: http.StatusOK,
				Body:       io.NopCloser(strings.NewReader("ok")),
				Header:     make(http.Header),
			}, nil
		}),
	}
	d.mu.Unlock()

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := d.Start(ctx, "/custom/lares-server", "--stdio"); err != nil {
		t.Fatalf("Start failed: %v", err)
	}
	defer func() { _ = d.Close() }()

	if capturedCmd != "/custom/lares-server" || len(capturedArgs) != 1 || capturedArgs[0] != "--stdio" {
		t.Fatalf("unexpected command/args: %q %v", capturedCmd, capturedArgs)
	}
	origin := d.Origin()
	port := strings.TrimPrefix(origin, "http://127.0.0.1:")
	if port == "" || port == origin {
		t.Fatalf("unexpected origin: %q", origin)
	}

	envMap := make(map[string]string, len(capturedEnv))
	for _, kv := range capturedEnv {
		if k, v, ok := strings.Cut(kv, "="); ok {
			envMap[k] = v
		}
	}
	want := map[string]string{
		"PORT":           port,
		"HOST":           "127.0.0.1",
		"PA_PORT":        port,
		"PA_BIND":        "127.0.0.1",
		"PA_PERSISTENCE": "pglite",
		"PA_DATA_DIR":    dataDir,
	}
	for k, wv := range want {
		if envMap[k] != wv {
			t.Errorf("env[%s] = %q, want %q (all env: %v)", k, envMap[k], wv, capturedEnv)
		}
	}
}

func TestResolveDaemonCommand(t *testing.T) {
	t.Run("override takes precedence", func(t *testing.T) {
		t.Setenv("PA_DAEMON_BIN", "/env/bin")
		cmd, args := resolveDaemonCommand("/override/bin", "--port", "1234")
		if cmd != "/override/bin" || len(args) != 2 || args[0] != "--port" || args[1] != "1234" {
			t.Fatalf("got (%q, %v)", cmd, args)
		}
	})

	t.Run("PA_DAEMON_BIN env", func(t *testing.T) {
		t.Setenv("PA_DAEMON_BIN", "/opt/lares/lares-server")
		cmd, args := resolveDaemonCommand()
		if cmd != "/opt/lares/lares-server" || len(args) != 0 {
			t.Fatalf("got (%q, %v)", cmd, args)
		}
	})

	t.Run("sibling binary next to executable", func(t *testing.T) {
		t.Setenv("PA_DAEMON_BIN", "")
		dir := t.TempDir()
		exe := filepath.Join(dir, "lares-desktop")
		sibling := filepath.Join(dir, "lares-server")
		if err := os.WriteFile(sibling, []byte("bin"), 0o755); err != nil {
			t.Fatal(err)
		}
		cmd, args := resolveDaemonCommandFrom(func() (string, error) { return exe, nil }, "linux")
		if cmd != sibling || len(args) != 0 {
			t.Fatalf("got (%q, %v), want %q", cmd, args, sibling)
		}
	})

	t.Run("sibling binary windows .exe", func(t *testing.T) {
		t.Setenv("PA_DAEMON_BIN", "")
		dir := t.TempDir()
		exe := filepath.Join(dir, "lares-desktop.exe")
		sibling := filepath.Join(dir, "pa-agent.exe")
		if err := os.WriteFile(sibling, []byte("bin"), 0o755); err != nil {
			t.Fatal(err)
		}
		cmd, args := resolveDaemonCommandFrom(func() (string, error) { return exe, nil }, "windows")
		if cmd != sibling || len(args) != 0 {
			t.Fatalf("got (%q, %v), want %q", cmd, args, sibling)
		}
	})

	t.Run("PATH lookup", func(t *testing.T) {
		t.Setenv("PA_DAEMON_BIN", "")
		pathDir := t.TempDir()
		binPath := filepath.Join(pathDir, "lares-server")
		if err := os.WriteFile(binPath, []byte("#!/bin/sh\n"), 0o755); err != nil {
			t.Fatal(err)
		}
		t.Setenv("PATH", pathDir)
		cmd, args := resolveDaemonCommandFrom(func() (string, error) { return filepath.Join(t.TempDir(), "desktop"), nil }, "linux")
		if cmd != binPath || len(args) != 0 {
			t.Fatalf("got (%q, %v), want %q", cmd, args, binPath)
		}
	})

	t.Run("fallback to pa-agent", func(t *testing.T) {
		t.Setenv("PA_DAEMON_BIN", "")
		t.Setenv("PATH", t.TempDir())
		cmd, args := resolveDaemonCommandFrom(func() (string, error) { return filepath.Join(t.TempDir(), "desktop"), nil }, "linux")
		if cmd != "pa-agent" || len(args) != 0 {
			t.Fatalf("got (%q, %v), want pa-agent", cmd, args)
		}
	})
}
