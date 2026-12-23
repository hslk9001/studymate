//go:build windows

package main

import (
	"fmt"
	"testing"

	"golang.org/x/sys/windows"
)

func TestZzList(t *testing.T) {
	fg, list := collectWindows(0)
	fmt.Printf("WIN FG %+v\n", fg)
	for _, w := range list {
		h := windows.HWND(w.Hwnd)
		fmt.Printf("WIN named=%v %q %q id=%q top=%v\n", w.Named, w.Exe, w.Title, windowAppID(h), getLong(h, gwlExStyle)&wsExTopmost != 0)
	}
}
