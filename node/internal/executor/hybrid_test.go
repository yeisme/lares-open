package executor

import (
	"context"
	"strings"
	"testing"
	"time"

	"lares/node/internal/proto"
)

type stubPrimary struct {
	available bool
	agents    map[string]proto.NodeAgent
	prompts   []string
	stopped   []string
}

func (s *stubPrimary) Name() string { return "herdr" }
func (s *stubPrimary) Info(context.Context) proto.HerdrInfo {
	return proto.HerdrInfo{Available: s.available, Version: "0.9.5"}
}
func (s *stubPrimary) List(context.Context) ([]proto.NodeAgent, error) {
	if !s.available {
		return nil, proto.Errf(proto.CodeHerdrUnavailable, "down")
	}
	out := make([]proto.NodeAgent, 0, len(s.agents))
	for _, a := range s.agents {
		out = append(out, a)
	}
	sortAgents(out)
	return out, nil
}
func (s *stubPrimary) Start(_ context.Context, p StartParams) (proto.NodeAgent, error) {
	if !s.available {
		return proto.NodeAgent{}, proto.Errf(proto.CodeHerdrUnavailable, "down")
	}
	a := proto.NodeAgent{
		TerminalID: "herdr_" + p.Name,
		Name:       p.Name,
		Agent:      p.Runtime,
		Status:     "working",
		Cwd:        p.Cwd,
		UpdatedAt:  time.Now().UTC().Format(time.RFC3339),
	}
	if s.agents == nil {
		s.agents = map[string]proto.NodeAgent{}
	}
	s.agents[a.TerminalID] = a
	return a, nil
}
func (s *stubPrimary) Prompt(_ context.Context, id, text string) error {
	s.prompts = append(s.prompts, id+":"+text)
	return nil
}
func (s *stubPrimary) Stop(_ context.Context, id string) error {
	s.stopped = append(s.stopped, id)
	delete(s.agents, id)
	return nil
}
func (s *stubPrimary) Read(context.Context, ReadParams) (string, error) { return "primary-screen", nil }
func (s *stubPrimary) Input(context.Context, string, string, []string) error {
	return nil
}
func (s *stubPrimary) Watch(ctx context.Context, _ Watcher) { <-ctx.Done() }

func TestHybridRoutesUnsupportedRuntimeToNative(t *testing.T) {
	oldIdle, oldGrace, oldKill, oldReady := NativeIdleAfter, NativeExitGrace, NativeKillAfter, NativePromptReady
	NativeIdleAfter = 80 * time.Millisecond
	NativeExitGrace = 50 * time.Millisecond
	NativeKillAfter = 50 * time.Millisecond
	NativePromptReady = 500 * time.Millisecond
	t.Cleanup(func() {
		NativeIdleAfter, NativeExitGrace, NativeKillAfter, NativePromptReady = oldIdle, oldGrace, oldKill, oldReady
	})

	primary := &stubPrimary{available: true}
	native := NewNative()
	native.Override = map[string][]string{
		"dsh": {"/bin/sh", "-c", "printf 'dsh-ready\\n'; read line; printf 'got:%s\\n' \"$line\"; sleep 0.3"},
	}
	h := NewHybrid(primary, native)

	ctx := context.Background()
	cwd := t.TempDir()

	// 1. codex goes to Primary (herdr)
	cAgent, err := h.Start(ctx, StartParams{Cwd: cwd, Runtime: "codex", Name: "c1"})
	if err != nil {
		t.Fatalf("start codex: %v", err)
	}
	if !strings.HasPrefix(cAgent.TerminalID, "herdr_") {
		t.Fatalf("expected codex on herdr, got %q", cAgent.TerminalID)
	}

	// 2. dsh is not supported by herdr -> routed to Native PTY
	dAgent, err := h.Start(ctx, StartParams{Cwd: cwd, Runtime: "dsh", Name: "d1"})
	if err != nil {
		t.Fatalf("start dsh: %v", err)
	}
	if !strings.HasPrefix(dAgent.TerminalID, "nat_") {
		t.Fatalf("expected dsh on native (nat_*), got %q", dAgent.TerminalID)
	}

	// 3. List merges both Primary and Fallback
	list, err := h.List(ctx)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(list) != 2 {
		t.Fatalf("expected 2 merged agents, got %d (%v)", len(list), list)
	}

	// 4. Prompt routes by ID prefix without cross-talk
	if err := h.Prompt(ctx, dAgent.TerminalID, "hello-dsh"); err != nil {
		t.Fatalf("prompt dsh: %v", err)
	}
	if len(primary.prompts) != 0 {
		t.Fatalf("dsh prompt leaked to primary: %v", primary.prompts)
	}
	if err := h.Prompt(ctx, cAgent.TerminalID, "hello-codex"); err != nil {
		t.Fatalf("prompt codex: %v", err)
	}
	if len(primary.prompts) != 1 {
		t.Fatalf("expected codex prompt on primary, got %v", primary.prompts)
	}

	// 5. Even when primary goes down, List & Stop for dsh still succeed
	primary.available = false
	list2, err := h.List(ctx)
	if err != nil || len(list2) != 1 || list2[0].TerminalID != dAgent.TerminalID {
		t.Fatalf("expected dsh to remain listable when herdr unavailable: list=%v err=%v", list2, err)
	}
	if err := h.Stop(ctx, dAgent.TerminalID); err != nil {
		t.Fatalf("stop dsh: %v", err)
	}
}

func TestHybridFallbacksToNativeWhenPrimaryUnavailable(t *testing.T) {
	primary := &stubPrimary{available: false}
	native := NewNative()
	native.Override = map[string][]string{
		"codex": {"/bin/sh", "-c", "printf 'native-codex\\n'; sleep 0.2"},
	}
	h := NewHybrid(primary, native)

	a, err := h.Start(context.Background(), StartParams{Cwd: t.TempDir(), Runtime: "codex", Name: "c-fallback"})
	if err != nil {
		t.Fatalf("fallback start: %v", err)
	}
	if !strings.HasPrefix(a.TerminalID, "nat_") {
		t.Fatalf("expected nat_ fallback when herdr unavailable, got %q", a.TerminalID)
	}
	_ = h.Stop(context.Background(), a.TerminalID)
}

func TestNativeArgvEnvOverride(t *testing.T) {
	t.Setenv("LARES_RUNTIME_CMD_DSH", "/bin/sh -c echo")
	n := NewNative()
	av, err := n.argv("dsh")
	if err != nil {
		t.Fatalf("argv: %v", err)
	}
	if len(av) != 3 || av[0] != "/bin/sh" || av[1] != "-c" || av[2] != "echo" {
		t.Fatalf("unexpected argv: %v", av)
	}
}
