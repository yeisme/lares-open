// Package executor abstracts the terminal/agent multiplexer behind the node.
package executor

import (
	"context"

	"lares/node/internal/proto"
)

type StartParams struct {
	Cwd      string
	Runtime  string
	Name     string
	Prompt   string
	PtyMode  string // "" | "auto" | "raw" (forces Native PTY passthrough)
	Worktree *Worktree
}

type Worktree struct {
	Branch string `json:"branch"`
	Base   string `json:"base"`
}

type ReadParams struct {
	TerminalID string
	Source     string // visible | recent
	Lines      int
	Format     string // text | ansi
}

// Watcher receives observation signals from an executor.
type Watcher interface {
	// Trigger says "something may have changed, re-list".
	Trigger()
	// State reports whether the live event stream is connected.
	State(connected bool)
}

type Executor interface {
	Name() string
	Info(ctx context.Context) proto.HerdrInfo
	List(ctx context.Context) ([]proto.NodeAgent, error)
	Start(ctx context.Context, p StartParams) (proto.NodeAgent, error)
	Prompt(ctx context.Context, terminalID, text string) error
	Stop(ctx context.Context, terminalID string) error
	Read(ctx context.Context, p ReadParams) (string, error)
	Input(ctx context.Context, terminalID, text string, keys []string) error
	// Watch blocks until ctx is done, reconnecting as needed.
	Watch(ctx context.Context, w Watcher)
}

// Resizer is an optional capability for executors that support PTY resizing.
type Resizer interface {
	Resize(ctx context.Context, terminalID string, cols, rows int) error
}

// SafeInputter is an optional capability for executors that enforce per-pane
// write locking, expect_revision conflict checks (409 screen_changed, zero auto-retry),
// and control-character smuggling guards.
type SafeInputter interface {
	InputSafe(ctx context.Context, terminalID, text string, keys []string, expectRevision uint64) error
}

// RawSubscription receives verbatim PTY byte chunks from a live terminal.
type RawSubscription struct {
	// Initial holds bounded recent raw PTY bytes (ring buffer snapshot) for immediate redraw on attach.
	Initial []byte
	// Ch delivers subsequent raw PTY byte chunks; closed when unsubscribed or process exits.
	Ch <-chan []byte
	// Close detaches the subscription cleanly.
	Close func()
}

// RawStreamer is an optional capability for executors backed by a real OS PTY
// that can stream verbatim output bytes and accept verbatim stdin bytes.
type RawStreamer interface {
	SubscribeRaw(ctx context.Context, terminalID string) (*RawSubscription, error)
	WriteRaw(ctx context.Context, terminalID string, data []byte) error
}
