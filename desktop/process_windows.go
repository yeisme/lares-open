//go:build windows

package main

import "os"

func terminateProcess(p Process) error {
	_ = p.Signal(os.Interrupt)
	return p.Kill()
}
