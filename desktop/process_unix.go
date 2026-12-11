//go:build !windows

package main

import "syscall"

func terminateProcess(p Process) error {
	return p.Signal(syscall.SIGTERM)
}
