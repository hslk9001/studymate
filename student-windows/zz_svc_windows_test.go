//go:build windows

package main

import (
	"fmt"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

func agents() (pids []uint32) {
	snap, _ := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	defer windows.CloseHandle(snap)
	var pe windows.ProcessEntry32
	pe.Size = uint32(unsafe.Sizeof(pe))
	for err := windows.Process32First(snap, &pe); err == nil; err = windows.Process32Next(snap, &pe) {
		var s uint32
		if strings.EqualFold(windows.UTF16ToString(pe.ExeFile[:]), exeName) && windows.ProcessIdToSessionId(pe.ProcessID, &s) == nil && s != 0 {
			pids = append(pids, pe.ProcessID)
		}
	}
	return
}

func inputDesktop() string {
	in := call(pOpenInputDesktop, 0, 0, desktopReadObjects)
	defer call(pCloseDesktop, in)
	name := make([]uint16, 128)
	call(pGetUserObjectInformationW, in, uoiName, uintptr(unsafe.Pointer(&name[0])), uintptr(len(name)*2), 0)
	return windows.UTF16ToString(name)
}

func TestZzOpen(t *testing.T) {
	for _, pid := range agents() {
		for _, r := range []struct {
			n string
			a uint32
		}{{"query", 0x1000}, {"terminate", 1}, {"suspend", 0x800}, {"vmwrite", 0x28}, {"dup", 0x40}, {"writedac", 0x40000}} {
			h, err := windows.OpenProcess(r.a, false, pid)
			fmt.Printf("ZZ open %d %s → %v\n", pid, r.n, err)
			if err == nil {
				windows.CloseHandle(h)
			}
		}
	}
	fmt.Println("ZZ admin:", windows.GetCurrentProcessToken().IsElevated())
}

func TestZzDesktop(t *testing.T) {
	fmt.Println("ZZ desktop before", inputDesktop())
	n, _ := windows.UTF16PtrFromString("play")
	d, _, err := user32.NewProc("CreateDesktopW").Call(uintptr(unsafe.Pointer(n)), 0, 0, 0, 0x10000000, 0)
	fmt.Println("ZZ create", d != 0, err)
	r := call(pSwitchDesktop, d)
	fmt.Println("ZZ switched", r, inputDesktop())
	for i := 0; i < 8; i++ {
		time.Sleep(500 * time.Millisecond)
		fmt.Println("ZZ +", i, inputDesktop())
	}
}

func TestZzKillLoop(t *testing.T) {
	end := time.Now().Add(75 * time.Second)
	n := 0
	for time.Now().Before(end) {
		for _, pid := range agents() {
			if exec.Command("taskkill", "/f", "/pid", fmt.Sprint(pid)).Run() == nil {
				n++
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
	fmt.Fprintln(os.Stdout, "ZZ killed", n)
}
