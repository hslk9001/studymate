//go:build windows

package main

import (
	"fmt"
	"testing"

	"studymate/pc/internal/policy"
)

func TestZzList(t *testing.T) {
	fg, list := collectWindows(0)
	fmt.Printf("FG %+v\n", fg)
	for _, w := range list {
		fmt.Printf("WIN %q %q pip=%v\n", w.Exe, w.Title, policy.IsPip(w.Exe, w.Title))
	}
}
