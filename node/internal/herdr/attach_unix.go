//go:build unix

package herdr

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"lares/node/internal/executor"
	"lares/node/internal/proto"
)

// AttachSession manages an ephemeral PTY running a `herdr` attach client
// process. Closing it terminates only the attach client process (SIGTERM ->
// SIGKILL) and never terminates the underlying Herdr pane.
type AttachSession struct {
	Sub *executor.RawSubscription

	mu        sync.Mutex
	master    *os.File
	cmd       *exec.Cmd
	done      chan struct{}
	waitCh    chan struct{}
	closeOnce sync.Once
}

func ptyIoctl(fd uintptr, req uintptr, arg unsafe.Pointer) error {
	if _, _, e := syscall.Syscall(syscall.SYS_IOCTL, fd, req, uintptr(arg)); e != 0 {
		return e
	}
	return nil
}

type ptyWinsize struct {
	Row    uint16
	Col    uint16
	Xpixel uint16
	Ypixel uint16
}

func openPTY() (master, slave *os.File, err error) {
	switch runtime.GOOS {
	case "darwin":
		m, err := os.OpenFile("/dev/ptmx", os.O_RDWR|syscall.O_NOCTTY, 0)
		if err != nil {
			return nil, nil, err
		}
		fail := func(e error) (*os.File, *os.File, error) { _ = m.Close(); return nil, nil, e }
		if err = ptyIoctl(m.Fd(), 0x20007454 /* TIOCPTYGRANT */, nil); err != nil {
			return fail(err)
		}
		if err = ptyIoctl(m.Fd(), 0x20007452 /* TIOCPTYUNLK */, nil); err != nil {
			return fail(err)
		}
		var name [128]byte
		if err = ptyIoctl(m.Fd(), 0x40807453 /* TIOCPTYGNAME */, unsafe.Pointer(&name[0])); err != nil {
			return fail(err)
		}
		n := 0
		for n < len(name) && name[n] != 0 {
			n++
		}
		s, err := os.OpenFile(string(name[:n]), os.O_RDWR|syscall.O_NOCTTY, 0)
		if err != nil {
			return fail(err)
		}
		return m, s, nil

	case "linux":
		m, err := os.OpenFile("/dev/ptmx", os.O_RDWR|syscall.O_NOCTTY, 0)
		if err != nil {
			return nil, nil, err
		}
		var unlock int32
		if err = ptyIoctl(m.Fd(), 0x40045431 /* TIOCSPTLCK */, unsafe.Pointer(&unlock)); err != nil {
			_ = m.Close()
			return nil, nil, err
		}
		var n uint32
		if err = ptyIoctl(m.Fd(), 0x80045430 /* TIOCGPTN */, unsafe.Pointer(&n)); err != nil {
			_ = m.Close()
			return nil, nil, err
		}
		s, err := os.OpenFile(fmt.Sprintf("/dev/pts/%d", n), os.O_RDWR|syscall.O_NOCTTY, 0)
		if err != nil {
			_ = m.Close()
			return nil, nil, err
		}
		return m, s, nil

	default:
		return nil, nil, proto.Errf(proto.CodeUnsupported, "ephemeral pty is not supported on "+runtime.GOOS)
	}
}

func setPTYSize(fd uintptr, cols, rows int) error {
	ws := ptyWinsize{Row: uint16(rows), Col: uint16(cols)}
	switch runtime.GOOS {
	case "darwin":
		return ptyIoctl(fd, 0x80087467 /* TIOCSWINSZ */, unsafe.Pointer(&ws))
	case "linux":
		return ptyIoctl(fd, 0x5414 /* TIOCSWINSZ */, unsafe.Pointer(&ws))
	default:
		return proto.Errf(proto.CodeUnsupported, "pty resize unsupported on "+runtime.GOOS)
	}
}

func resolveHerdrBin(binPath string) (string, error) {
	candidate := strings.TrimSpace(binPath)
	if candidate == "" {
		candidate = strings.TrimSpace(os.Getenv("HERDR_BIN"))
	}
	if candidate == "" {
		candidate = "herdr"
	}
	resolved, err := exec.LookPath(candidate)
	if err != nil {
		return "", proto.Errf(proto.CodeUnsupported, "herdr binary not found: "+candidate)
	}
	return resolved, nil
}

// AttachHerdrPTY spawns a `herdr` attach client inside an ephemeral PTY so raw
// terminal bytes can be streamed to a web client. Closing the returned session
// terminates ONLY the attach client process (SIGTERM -> SIGKILL) and never
// kills the underlying Herdr pane.
func AttachHerdrPTY(ctx context.Context, binPath, target string, takeover bool) (*AttachSession, error) {
	if strings.TrimSpace(target) == "" || strings.HasPrefix(target, "-") {
		return nil, proto.Errf(proto.CodeInvalidArgument, "valid agent attach target required")
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	resolvedBin, err := resolveHerdrBin(binPath)
	if err != nil {
		return nil, err
	}

	master, slave, err := openPTY()
	if err != nil {
		return nil, proto.Errf(proto.CodeInternal, "open pty: "+err.Error())
	}
	_ = setPTYSize(master.Fd(), 120, 36)

	args := []string{"agent", "attach", target}
	if takeover {
		args = append(args, "--takeover")
	}
	cmd := exec.Command(resolvedBin, args...)
	cmd.Stdin = slave
	cmd.Stdout = slave
	cmd.Stderr = slave
	cmd.Env = append(os.Environ(), "TERM=xterm-256color", "COLORTERM=truecolor")
	cmd.SysProcAttr = &syscall.SysProcAttr{
		Setsid:  true,
		Setctty: true,
		Ctty:    0,
	}

	if err := cmd.Start(); err != nil {
		_ = slave.Close()
		_ = master.Close()
		return nil, proto.Errf(proto.CodeInternal, "start herdr attach: "+err.Error())
	}
	_ = slave.Close()

	ch := make(chan []byte, 64)
	sess := &AttachSession{
		master: master,
		cmd:    cmd,
		done:   make(chan struct{}),
		waitCh: make(chan struct{}),
	}
	sess.Sub = &executor.RawSubscription{
		Ch:    ch,
		Close: sess.Close,
	}

	go func() {
		_ = cmd.Wait()
		close(sess.waitCh)
	}()

	go func() {
		defer close(ch)
		buf := make([]byte, 4096)
		for {
			n, rerr := master.Read(buf)
			if n > 0 {
				cp := make([]byte, n)
				copy(cp, buf[:n])
				select {
				case ch <- cp:
				case <-sess.done:
					return
				}
			}
			if rerr != nil {
				return
			}
		}
	}()

	return sess, nil
}

// Write forwards verbatim stdin bytes into the ephemeral attach PTY.
func (a *AttachSession) Write(data []byte) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.master == nil {
		return proto.Errf(proto.CodeNotFound, "herdr attach session closed")
	}
	if _, err := a.master.Write(data); err != nil {
		return proto.Errf(proto.CodeInternal, "write attach pty: "+err.Error())
	}
	return nil
}

// Resize updates the ephemeral attach PTY window dimensions (delivering SIGWINCH
// to the attach client process).
func (a *AttachSession) Resize(cols, rows int) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.master == nil {
		return proto.Errf(proto.CodeNotFound, "herdr attach session closed")
	}
	if err := setPTYSize(a.master.Fd(), cols, rows); err != nil {
		return proto.Errf(proto.CodeInternal, "resize attach pty: "+err.Error())
	}
	return nil
}

// Close detaches the ephemeral PTY and terminates ONLY the attach client
// process (SIGTERM followed by SIGKILL if it does not exit promptly).
func (a *AttachSession) Close() {
	a.closeOnce.Do(func() {
		close(a.done)

		if a.cmd != nil && a.cmd.Process != nil {
			_ = a.cmd.Process.Signal(syscall.SIGTERM)
			select {
			case <-a.waitCh:
			case <-time.After(500 * time.Millisecond):
				_ = a.cmd.Process.Signal(syscall.SIGKILL)
				select {
				case <-a.waitCh:
				case <-time.After(2 * time.Second):
				}
			}
		}
		a.mu.Lock()
		defer a.mu.Unlock()
		if a.master != nil {
			_ = a.master.Close()
			a.master = nil
		}
	})
}
