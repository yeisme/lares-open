package executor

import (
	"context"
	"errors"
	"os"
	"strings"
	"sync"

	"lares/node/internal/proto"
)

// DefaultPrimaryRuntimes lists the runtime kinds natively handled by herdr.
var DefaultPrimaryRuntimes = map[string]bool{
	"pi":       true,
	"claude":   true,
	"codex":    true,
	"opencode": true,
	"gemini":   true,
	"grok":     true,
	"kimi":     true,
	"hermes":   true,
}

// Hybrid routes agent operations to Primary (typically herdr) when supported
// and available, and falls back to Fallback (Native PTY) for unsupported kinds
// such as dsh or when Primary is unavailable.
type Hybrid struct {
	Primary  Executor
	Fallback Executor
	// PrimaryRuntimes overrides DefaultPrimaryRuntimes when non-nil.
	PrimaryRuntimes map[string]bool
}

func NewHybrid(primary, fallback Executor) *Hybrid {
	return &Hybrid{
		Primary:  primary,
		Fallback: fallback,
	}
}

func (h *Hybrid) Name() string {
	if h.Primary == nil {
		return "native"
	}
	return "hybrid"
}

func (h *Hybrid) Info(ctx context.Context) proto.HerdrInfo {
	if h.Primary == nil {
		if h.Fallback != nil {
			return h.Fallback.Info(ctx)
		}
		return proto.HerdrInfo{}
	}
	return h.Primary.Info(ctx)
}

func (h *Hybrid) supportsPrimary(kind string) bool {
	if h.Primary == nil {
		return false
	}
	k := strings.ToLower(strings.TrimSpace(kind))
	if env := strings.TrimSpace(os.Getenv("HERDR_SUPPORTED_RUNTIMES")); env != "" {
		for _, item := range strings.Split(env, ",") {
			if strings.ToLower(strings.TrimSpace(item)) == k {
				return true
			}
		}
		return false
	}
	if h.PrimaryRuntimes != nil {
		return h.PrimaryRuntimes[k]
	}
	return DefaultPrimaryRuntimes[k]
}

func isNativeID(terminalID string) bool {
	return strings.HasPrefix(terminalID, "nat_")
}

func isPrimaryFallbackErr(err error) bool {
	var pe *proto.Error
	if !errors.As(err, &pe) {
		return false
	}
	return pe.Code == proto.CodeHerdrUnavailable || pe.Code == proto.CodeUnsupported
}

func (h *Hybrid) List(ctx context.Context) ([]proto.NodeAgent, error) {
	seen := map[string]proto.NodeAgent{}
	var primaryErr error
	if h.Primary != nil {
		list, err := h.Primary.List(ctx)
		if err != nil {
			if !isPrimaryFallbackErr(err) {
				primaryErr = err
			}
		} else {
			for _, a := range list {
				seen[a.TerminalID] = a
			}
		}
	}
	if h.Fallback != nil {
		list, err := h.Fallback.List(ctx)
		if err != nil && primaryErr == nil {
			return nil, err
		}
		for _, a := range list {
			if _, exists := seen[a.TerminalID]; !exists {
				seen[a.TerminalID] = a
			}
		}
	}
	if primaryErr != nil && len(seen) == 0 {
		return nil, primaryErr
	}
	out := make([]proto.NodeAgent, 0, len(seen))
	for _, a := range seen {
		out = append(out, a)
	}
	sortAgents(out)
	return out, nil
}

func (h *Hybrid) Start(ctx context.Context, p StartParams) (proto.NodeAgent, error) {
	if strings.EqualFold(strings.TrimSpace(p.PtyMode), "raw") && h.Fallback != nil {
		return h.Fallback.Start(ctx, p)
	}
	if h.supportsPrimary(p.Runtime) && h.Primary.Info(ctx).Available {
		a, err := h.Primary.Start(ctx, p)
		if err == nil {
			return a, nil
		}
		if !isPrimaryFallbackErr(err) || h.Fallback == nil {
			return proto.NodeAgent{}, err
		}
	}
	if h.Fallback == nil {
		if h.Primary != nil {
			return h.Primary.Start(ctx, p)
		}
		return proto.NodeAgent{}, proto.Errf(proto.CodeUnsupported, "no executor available")
	}
	return h.Fallback.Start(ctx, p)
}

func (h *Hybrid) executorFor(ctx context.Context, terminalID string) Executor {
	if isNativeID(terminalID) && h.Fallback != nil {
		return h.Fallback
	}
	if h.Fallback != nil {
		if list, err := h.Fallback.List(ctx); err == nil {
			for _, a := range list {
				if a.TerminalID == terminalID || a.Name == terminalID {
					return h.Fallback
				}
			}
		}
	}
	if h.Primary != nil {
		return h.Primary
	}
	return h.Fallback
}

func (h *Hybrid) Prompt(ctx context.Context, terminalID, text string) error {
	return h.executorFor(ctx, terminalID).Prompt(ctx, terminalID, text)
}

func (h *Hybrid) Stop(ctx context.Context, terminalID string) error {
	return h.executorFor(ctx, terminalID).Stop(ctx, terminalID)
}

func (h *Hybrid) Read(ctx context.Context, p ReadParams) (string, error) {
	return h.executorFor(ctx, p.TerminalID).Read(ctx, p)
}

func (h *Hybrid) Input(ctx context.Context, terminalID, text string, keys []string) error {
	return h.executorFor(ctx, terminalID).Input(ctx, terminalID, text, keys)
}

func (h *Hybrid) InputSafe(ctx context.Context, terminalID, text string, keys []string, expectRevision uint64) error {
	ex := h.executorFor(ctx, terminalID)
	if si, ok := ex.(SafeInputter); ok {
		return si.InputSafe(ctx, terminalID, text, keys, expectRevision)
	}
	return ex.Input(ctx, terminalID, text, keys)
}

func (h *Hybrid) Resize(ctx context.Context, terminalID string, cols, rows int) error {
	ex := h.executorFor(ctx, terminalID)
	r, ok := ex.(Resizer)
	if !ok {
		return proto.Errf(proto.CodeUnsupported, "resize is not supported by executor")
	}
	return r.Resize(ctx, terminalID, cols, rows)
}

func (h *Hybrid) SubscribeRaw(ctx context.Context, terminalID string) (*RawSubscription, error) {
	ex := h.executorFor(ctx, terminalID)
	rs, ok := ex.(RawStreamer)
	if !ok {
		return nil, proto.Errf(proto.CodeUnsupported, "raw pty passthrough is not supported for this terminal")
	}
	return rs.SubscribeRaw(ctx, terminalID)
}

func (h *Hybrid) WriteRaw(ctx context.Context, terminalID string, data []byte) error {
	ex := h.executorFor(ctx, terminalID)
	rs, ok := ex.(RawStreamer)
	if !ok {
		return proto.Errf(proto.CodeUnsupported, "raw pty input is not supported for this terminal")
	}
	return rs.WriteRaw(ctx, terminalID, data)
}

type hybridWatcher struct {
	parent       Watcher
	forwardState bool
}

func (w hybridWatcher) Trigger() { w.parent.Trigger() }
func (w hybridWatcher) State(connected bool) {
	if w.forwardState {
		w.parent.State(connected)
	}
}

func (h *Hybrid) Watch(ctx context.Context, w Watcher) {
	var wg sync.WaitGroup
	if h.Primary != nil {
		wg.Add(1)
		go func() {
			defer wg.Done()
			h.Primary.Watch(ctx, hybridWatcher{parent: w, forwardState: true})
		}()
	}
	if h.Fallback != nil {
		wg.Add(1)
		go func() {
			defer wg.Done()
			h.Fallback.Watch(ctx, hybridWatcher{parent: w, forwardState: h.Primary == nil})
		}()
	}
	wg.Wait()
}
