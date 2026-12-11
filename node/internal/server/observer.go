package server

import (
	"context"
	"sync"
	"sync/atomic"
	"time"

	"lares/node/internal/proto"
)

// observer diffs executor listings into agent.status / agent.removed / observability events.
type observer struct {
	s *Server

	mu      sync.Mutex
	known   map[string]proto.NodeAgent
	inited  bool
	emitted string // last observability state emitted
	err     error

	connected atomic.Bool
	stateSeen atomic.Bool
	trig      chan struct{}
}

func (o *observer) init(s *Server) {
	o.s = s
	o.known = map[string]proto.NodeAgent{}
	o.trig = make(chan struct{}, 1)
}

// Trigger implements executor.Watcher.
func (o *observer) Trigger() { o.kick() }

// State implements executor.Watcher.
func (o *observer) State(connected bool) {
	o.connected.Store(connected)
	o.stateSeen.Store(true)
	if !connected {
		o.mu.Lock()
		o.setObs(proto.ObsDisconnected)
		o.mu.Unlock()
	}
	o.kick()
}

func (o *observer) kick() {
	select {
	case o.trig <- struct{}{}:
	default:
	}
}

func (o *observer) lastErr() error {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.err
}

// setObs emits an observability event when the state changes. Caller holds mu.
func (o *observer) setObs(st string) {
	if o.emitted == st {
		return
	}
	o.emitted = st
	o.s.event("observability", map[string]string{"state": st})
}

func same(a, b proto.NodeAgent) bool {
	a.UpdatedAt, b.UpdatedAt = "", ""
	return a == b
}

// refresh lists agents, emits diffs, and returns the current view.
func (o *observer) refresh(ctx context.Context) ([]proto.NodeAgent, string) {
	cctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	list, err := o.s.Exec.List(cctx)
	o.mu.Lock()
	defer o.mu.Unlock()
	o.err = err
	if err != nil {
		o.setObs(proto.ObsDisconnected)
		return []proto.NodeAgent{}, proto.ObsDisconnected
	}
	now := time.Now().UTC().Format(time.RFC3339)
	seen := map[string]bool{}
	for i := range list {
		a := list[i]
		seen[a.TerminalID] = true
		old, had := o.known[a.TerminalID]
		if !had || !same(old, a) {
			if o.inited {
				a.UpdatedAt = now
				o.s.event("agent.status", map[string]any{"agent": a})
			}
		} else {
			a.UpdatedAt = old.UpdatedAt
		}
		list[i] = a
		o.known[a.TerminalID] = a
	}
	for id := range o.known {
		if !seen[id] {
			delete(o.known, id)
			if o.inited {
				o.s.event("agent.removed", map[string]string{"terminal_id": id})
			}
		}
	}
	o.inited = true
	state := proto.ObsDisconnected
	// Before the stream has been attempted, a successful list means herdr is reachable.
	if o.connected.Load() || !o.stateSeen.Load() {
		state = proto.ObsConnected
	}
	o.setObs(state)
	return list, state
}

// loop debounces triggers and polls as a fallback.
func (o *observer) loop(ctx context.Context) {
	s := o.s
	o.refresh(ctx)
	for {
		wait := s.PollEvery
		if o.connected.Load() {
			wait = s.ReconcileInt
		}
		t := time.NewTimer(wait)
		select {
		case <-ctx.Done():
			t.Stop()
			return
		case <-o.trig:
			t.Stop()
			select { // debounce bursts
			case <-time.After(100 * time.Millisecond):
			case <-ctx.Done():
				return
			}
		case <-t.C:
		}
		o.refresh(ctx)
	}
}
