//go:build windows

package main

import "syscall"

func syscall_(fn uintptr, a ...uintptr) uintptr {
	r, _, _ := syscall.SyscallN(fn, a...)
	return r
}
