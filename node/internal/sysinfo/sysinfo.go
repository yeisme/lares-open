// Package sysinfo gathers machine identity, runtimes and telemetry.
package sysinfo

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"lares/node/internal/proto"
)

// MachineID returns /etc/machine-id, else a generated id persisted at ~/.config/lares-node/id.
func MachineID() string {
	if b, err := os.ReadFile("/etc/machine-id"); err == nil {
		if s := strings.TrimSpace(string(b)); s != "" {
			return s
		}
	}
	h, err := os.UserHomeDir()
	if err != nil {
		return "unknown"
	}
	p := filepath.Join(h, ".config", "lares-node", "id")
	if b, err := os.ReadFile(p); err == nil {
		if s := strings.TrimSpace(string(b)); s != "" {
			return s
		}
	}
	raw := make([]byte, 16)
	_, _ = rand.Read(raw)
	id := hex.EncodeToString(raw)
	_ = os.MkdirAll(filepath.Dir(p), 0o700)
	_ = os.WriteFile(p, []byte(id+"\n"), 0o600)
	return id
}

func Hostname() string {
	h, err := os.Hostname()
	if err != nil || h == "" {
		return "unknown"
	}
	return h
}

// KindHint is a best-effort machine class guess.
func KindHint() string {
	if _, err := os.Stat("/.dockerenv"); err == nil {
		return "container"
	}
	if b, err := os.ReadFile("/proc/1/cgroup"); err == nil {
		s := string(b)
		if strings.Contains(s, "docker") || strings.Contains(s, "kubepods") || strings.Contains(s, "containerd") {
			return "container"
		}
	}
	if b, err := os.ReadFile("/sys/class/dmi/id/product_name"); err == nil {
		s := strings.ToLower(string(b))
		for _, v := range []string{"virtual", "kvm", "vmware", "qemu", "openstack", "droplet", "compute engine"} {
			if strings.Contains(s, v) {
				return "vm"
			}
		}
	}
	if runtime.GOOS == "darwin" {
		if _, err := os.Stat("/System/Library/CoreServices/powerd.bundle"); err == nil {
			return "laptop"
		}
		return "desktop"
	}
	if runtime.GOOS == "linux" {
		if _, err := os.Stat("/sys/class/power_supply/BAT0"); err == nil {
			return "laptop"
		}
		if os.Getenv("DISPLAY") != "" || os.Getenv("WAYLAND_DISPLAY") != "" {
			return "desktop"
		}
		return "server"
	}
	return "unknown"
}

var runtimeKinds = []string{"claude", "codex", "pi", "opencode", "gemini", "grok", "kimi", "hermes", "dsh", "cursor-agent", "droid", "amp", "copilot"}

// Runtimes looks up agent CLIs on PATH; versions are best effort (<=2s total).
func Runtimes(ctx context.Context, versions bool) []proto.Runtime {
	kinds := append([]string{}, runtimeKinds...)
	if extra := strings.TrimSpace(os.Getenv("LARES_EXTRA_RUNTIMES")); extra != "" {
		seen := map[string]bool{}
		for _, k := range kinds {
			seen[k] = true
		}
		for _, k := range strings.Split(extra, ",") {
			k = strings.TrimSpace(k)
			if k != "" && !seen[k] {
				seen[k] = true
				kinds = append(kinds, k)
			}
		}
	}
	out := []proto.Runtime{}
	var mu sync.Mutex
	var wg sync.WaitGroup
	vctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	for _, k := range kinds {
		p, err := exec.LookPath(k)
		if err != nil {
			continue
		}
		wg.Add(1)
		go func(kind, path string) {
			defer wg.Done()
			r := proto.Runtime{Kind: kind, Path: path}
			var b []byte
			var err error
			if versions {
				b, err = exec.CommandContext(vctx, path, "--version").Output()
			} else {
				err = context.Canceled
			}
			if err == nil {
				line := strings.TrimSpace(strings.SplitN(string(b), "\n", 2)[0])
				if len(line) > 80 {
					line = line[:80]
				}
				r.Version = line
			}
			mu.Lock()
			out = append(out, r)
			mu.Unlock()
		}(k, p)
	}
	wg.Wait()
	// stable order following runtimeKinds
	idx := map[string]int{}
	for i, k := range runtimeKinds {
		idx[k] = i
	}
	for i := 1; i < len(out); i++ {
		for j := i; j > 0 && idx[out[j].Kind] < idx[out[j-1].Kind]; j-- {
			out[j], out[j-1] = out[j-1], out[j]
		}
	}
	return out
}

// Collector produces telemetry samples (cpu is a delta between samples).
type Collector struct {
	prevTotal, prevIdle uint64
	havePrev            bool
}

func (c *Collector) Sample() proto.Sample {
	s := proto.Sample{At: time.Now().UTC().Format(time.RFC3339), NCPU: runtime.NumCPU()}
	c.fill(&s)
	return s
}
