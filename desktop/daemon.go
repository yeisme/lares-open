package main

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

type Process interface {
	Wait() error
	Kill() error
	Signal(os.Signal) error
}
type ProcessSpawner func(context.Context, string, []string, []string) (Process, error)
type osProcess struct{ p *os.Process }

func (p osProcess) Wait() error              { _, err := p.p.Wait(); return err }
func (p osProcess) Kill() error              { return p.p.Kill() }
func (p osProcess) Signal(s os.Signal) error { return p.p.Signal(s) }

type Daemon struct {
	mu                         sync.Mutex
	spawner                    ProcessSpawner
	process                    Process
	origin, dataDir, status    string
	done                       chan error
	client                     *http.Client
	pollInterval, shutdownWait time.Duration
}

func NewDaemon(dataDir string, spawner ProcessSpawner) *Daemon {
	if spawner == nil {
		spawner = defaultSpawner
	}
	return &Daemon{spawner: spawner, dataDir: dataDir, status: "stopped", client: &http.Client{Timeout: 500 * time.Millisecond}, pollInterval: 25 * time.Millisecond, shutdownWait: 2 * time.Second}
}
func defaultSpawner(ctx context.Context, name string, args []string, env []string) (Process, error) {
	c := exec.CommandContext(ctx, name, args...)
	c.Env = append(os.Environ(), env...)
	if err := c.Start(); err != nil {
		return nil, err
	}
	return osProcess{p: c.Process}, nil
}
func resolveDaemonCommand(override ...string) (string, []string) {
	return resolveDaemonCommandFrom(os.Executable, runtime.GOOS, override...)
}

func resolveDaemonCommandFrom(executable func() (string, error), goos string, override ...string) (string, []string) {
	if len(override) > 0 {
		return override[0], override[1:]
	}
	if bin := strings.TrimSpace(os.Getenv("PA_DAEMON_BIN")); bin != "" {
		return bin, nil
	}
	candidates := []string{"lares-server", "pa-agent"}
	if executable != nil {
		if exe, err := executable(); err == nil && exe != "" {
			dir := filepath.Dir(exe)
			for _, name := range candidates {
				if goos == "windows" {
					name += ".exe"
				}
				candidate := filepath.Join(dir, name)
				if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
					return candidate, nil
				}
			}
		}
	}
	for _, name := range candidates {
		if p, err := exec.LookPath(name); err == nil {
			return p, nil
		}
	}
	return "pa-agent", nil
}

func (d *Daemon) Origin() string { d.mu.Lock(); defer d.mu.Unlock(); return d.origin }
func (d *Daemon) Status() string { d.mu.Lock(); defer d.mu.Unlock(); return d.status }
func (d *Daemon) Start(ctx context.Context, commandAndArgs ...string) error {
	command, args := resolveDaemonCommand(commandAndArgs...)
	d.mu.Lock()
	if d.process != nil {
		d.mu.Unlock()
		return fmt.Errorf("daemon already running")
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		d.mu.Unlock()
		return err
	}
	port := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()
	d.origin = "http://127.0.0.1:" + strconv.Itoa(port)
	d.status, d.done = "starting", make(chan error, 1)
	d.mu.Unlock()
	portStr := strconv.Itoa(port)
	env := []string{
		"PA_PERSISTENCE=pglite",
		"PA_DATA_DIR=" + d.dataDir,
		"PORT=" + portStr,
		"HOST=127.0.0.1",
		"PA_PORT=" + portStr,
		"PA_BIND=127.0.0.1",
	}
	p, err := d.spawner(ctx, command, args, env)
	if err != nil {
		d.mu.Lock()
		d.status = "crashed"
		d.mu.Unlock()
		return err
	}
	d.mu.Lock()
	d.process = p
	done := d.done
	d.mu.Unlock()
	go func() {
		err := p.Wait()
		done <- err
		d.mu.Lock()
		if d.status != "stopped" {
			d.status = "crashed"
		}
		d.process = nil
		d.mu.Unlock()
	}()
	if err := d.waitReady(ctx); err != nil {
		_ = d.Close()
		return err
	}
	d.mu.Lock()
	d.status = "ready"
	d.mu.Unlock()
	return nil
}
func (d *Daemon) waitReady(ctx context.Context) error {
	deadline, hasDeadline := ctx.Deadline()
	for {
		if d.probe("/healthz") && d.probe("/readyz") {
			return nil
		}
		d.mu.Lock()
		done := d.done
		d.mu.Unlock()
		select {
		case <-done:
			return fmt.Errorf("daemon exited before readiness")
		default:
		}
		if hasDeadline && time.Now().After(deadline) {
			return fmt.Errorf("daemon readiness timeout")
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(d.pollInterval):
		}
	}
}
func (d *Daemon) probe(endpoint string) bool {
	d.mu.Lock()
	origin := d.origin
	d.mu.Unlock()
	if origin == "" {
		return false
	}
	r, err := d.client.Get(origin + endpoint)
	if err != nil {
		return false
	}
	defer r.Body.Close()
	return r.StatusCode >= 200 && r.StatusCode < 300
}
func (d *Daemon) Close() error {
	d.mu.Lock()
	p, done := d.process, d.done
	d.status = "stopping"
	d.mu.Unlock()
	if p == nil {
		d.mu.Lock()
		d.status = "stopped"
		d.mu.Unlock()
		return nil
	}
	_ = terminateProcess(p)
	timer := time.NewTimer(d.shutdownWait)
	defer timer.Stop()
	select {
	case <-done:
	case <-timer.C:
		_ = p.Kill()
		<-done
	}
	d.mu.Lock()
	d.status, d.process = "stopped", nil
	d.mu.Unlock()
	return nil
}
