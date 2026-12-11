//go:build darwin

package executor

import (
	"os"
	"syscall"
	"unsafe"
)

func ioctl(fd uintptr, req uintptr, arg unsafe.Pointer) error {
	if _, _, e := syscall.Syscall(syscall.SYS_IOCTL, fd, req, uintptr(arg)); e != 0 {
		return e
	}
	return nil
}

// openPTY allocates a pty pair through /dev/ptmx (stdlib only).
func openPTY() (master, slave *os.File, err error) {
	m, err := os.OpenFile("/dev/ptmx", os.O_RDWR|syscall.O_NOCTTY, 0)
	if err != nil {
		return nil, nil, err
	}
	fail := func(e error) (*os.File, *os.File, error) { m.Close(); return nil, nil, e }
	if err = ioctl(m.Fd(), 0x20007454 /* TIOCPTYGRANT */, nil); err != nil {
		return fail(err)
	}
	if err = ioctl(m.Fd(), 0x20007452 /* TIOCPTYUNLK */, nil); err != nil {
		return fail(err)
	}
	var name [128]byte
	if err = ioctl(m.Fd(), 0x40807453 /* TIOCPTYGNAME */, unsafe.Pointer(&name[0])); err != nil {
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
}

type ptyWinsize struct {
	Row    uint16
	Col    uint16
	Xpixel uint16
	Ypixel uint16
}

func setPTYSize(fd uintptr, cols, rows int) error {
	ws := ptyWinsize{Row: uint16(rows), Col: uint16(cols)}
	return ioctl(fd, 0x80087467 /* TIOCSWINSZ */, unsafe.Pointer(&ws))
}
