//go:build !unix

package herdr

import (
	"context"

	"lares/node/internal/executor"
	"lares/node/internal/proto"
)

// AttachSession is a stub on non-Unix platforms where ephemeral /dev/ptmx PTY
// attach is unavailable.
type AttachSession struct {
	Sub *executor.RawSubscription
}

// AttachHerdrPTY is unsupported on non-Unix platforms.
func AttachHerdrPTY(ctx context.Context, binPath, target string, takeover bool) (*AttachSession, error) {
	return nil, proto.Errf(proto.CodeUnsupported, "herdr_attach is only supported on unix")
}

func (a *AttachSession) Write(data []byte) error {
	return proto.Errf(proto.CodeUnsupported, "herdr_attach is only supported on unix")
}

func (a *AttachSession) Resize(cols, rows int) error {
	return proto.Errf(proto.CodeUnsupported, "herdr_attach is only supported on unix")
}

func (a *AttachSession) Close() {}
