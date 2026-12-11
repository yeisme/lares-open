//go:build !linux && !darwin

package executor

import (
	"context"
	"sort"

	"lares/node/internal/proto"
)

// Native is unsupported on this platform (no pty); every method that would
// need one returns `unsupported`.
type Native struct {
	Override map[string][]string
	Logf     func(string, ...any)
}

func NewNative() *Native { return &Native{} }

func (*Native) Name() string                         { return "native" }
func (*Native) Info(context.Context) proto.HerdrInfo { return proto.HerdrInfo{} }

var errUnsupported = proto.Errf(proto.CodeUnsupported, "native executor is not supported on this platform")

func (*Native) List(context.Context) ([]proto.NodeAgent, error) { return nil, errUnsupported }
func (*Native) Start(context.Context, StartParams) (proto.NodeAgent, error) {
	return proto.NodeAgent{}, errUnsupported
}
func (*Native) Prompt(context.Context, string, string) error { return errUnsupported }
func (*Native) Stop(context.Context, string) error           { return errUnsupported }
func (*Native) Read(context.Context, ReadParams) (string, error) {
	return "", errUnsupported
}
func (*Native) Input(context.Context, string, string, []string) error { return errUnsupported }
func (*Native) Watch(ctx context.Context, w Watcher)                  { <-ctx.Done() }

func sortAgents(a []proto.NodeAgent) {
	sort.Slice(a, func(i, j int) bool { return a[i].TerminalID < a[j].TerminalID })
}
