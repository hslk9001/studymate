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
	"studymate/pc/internal/guard"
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

// CI 화면을 제한된 계정에도 열어 준다
func TestZzGrant(t *testing.T) {
	sd, err := windows.SecurityDescriptorFromString("D:(A;;GA;;;WD)")
	dacl, _, err2 := sd.DACL()
	fmt.Println("ZZ sd", err, err2)
	n, _ := windows.UTF16PtrFromString("winsta0")
	w := call(user32.NewProc("OpenWindowStationW"), uintptr(unsafe.Pointer(n)), 0, 0x60000)
	fmt.Println("ZZ winsta", w != 0, windows.SetSecurityInfo(windows.Handle(w), windows.SE_WINDOW_OBJECT, windows.DACL_SECURITY_INFORMATION, nil, nil, dacl, nil))
	n, _ = windows.UTF16PtrFromString("Default")
	d := call(pOpenDesktopW, uintptr(unsafe.Pointer(n)), 0, 0, 0x60000)
	fmt.Println("ZZ desk", d != 0, windows.SetSecurityInfo(windows.Handle(d), windows.SE_WINDOW_OBJECT, windows.DACL_SECURITY_INFORMATION, nil, nil, dacl, nil))
}

// 서비스 쪽에서 0 으로 끝난 것처럼 끈다
func TestZzKillZero(t *testing.T) {
	for _, pid := range agents() {
		h, err := windows.OpenProcess(1, false, pid)
		fmt.Println("ZZ zero", err)
		if err == nil {
			fmt.Println(windows.TerminateProcess(h, 0))
		}
	}
}

// 잠금 창을 숨기고 옮겨 본다
func TestZzHide(t *testing.T) {
	cb := windows.NewCallback(func(h windows.HWND, _ uintptr) uintptr {
		if windowText(h) == serviceDisplay {
			var r rect
			vis := func() string {
				call(user32.NewProc("GetWindowRect"), uintptr(h), uintptr(unsafe.Pointer(&r)))
				return fmt.Sprint(windows.IsWindowVisible(h), r)
			}
			fmt.Println("ZZ lock", h, windowPid(h), vis())
			call(pShowWindow, uintptr(h), 0)
			fmt.Println("ZZ after hide", vis())
			call(pSetWindowPos, uintptr(h), 0, 5000, 5000, 10, 10, 0)
			fmt.Println("ZZ after move", vis())
			call(pPostMessageW, uintptr(h), wmEndSession, 1, 0)
			time.Sleep(500 * time.Millisecond)
			fmt.Println("ZZ after endsession", vis())
		}
		return 1
	})
	_ = windows.EnumWindows(cb, nil)
}

func TestZzWindows(t *testing.T) {
	_, l := collectWindows(0)
	for _, w := range l {
		fmt.Println("ZZ win", w.Exe, w.Title, "iconic", call(pIsIconic, uintptr(w.Hwnd)))
	}
}

// 보통 수준의 학생 계정으로 명령을 돌린다: ZZCMD
func TestZzLim(t *testing.T) {
	var tok, p windows.Token
	err := windows.OpenProcessToken(windows.CurrentProcess(), windows.TOKEN_ALL_ACCESS, &tok)
	fmt.Println("ZZ dup", err, windows.DuplicateTokenEx(tok, windows.MAXIMUM_ALLOWED, nil, windows.SecurityAnonymous, windows.TokenPrimary, &p))
	const out = `C:\Users\Public\l.txt`
	_ = os.Remove(out)
	cl, _ := windows.UTF16PtrFromString(`cmd.exe /c ` + os.Getenv("ZZCMD") + ` > ` + out + ` 2>&1`)
	dir, _ := windows.UTF16PtrFromString(`C:\Users\Public`)
	si := windows.StartupInfo{}
	si.Cb = uint32(unsafe.Sizeof(si))
	var pi windows.ProcessInformation
	r, _, err := windows.NewLazySystemDLL("advapi32.dll").NewProc("CreateProcessWithTokenW").Call(uintptr(zzLimited(p)), 0, 0, uintptr(unsafe.Pointer(cl)), 0x08000000, 0, uintptr(unsafe.Pointer(dir)), uintptr(unsafe.Pointer(&si)), uintptr(unsafe.Pointer(&pi)))
	fmt.Println("ZZ start", r, err)
	windows.WaitForSingleObject(pi.Process, 15000)
	b, _ := os.ReadFile(out)
	fmt.Println(string(b))
}

func TestZzOrig(t *testing.T) {
	seen := map[string]bool{}
	for i := 0; i < 3; i++ {
		at := time.Now()
		n := 0
		killProcesses(func(e string) bool { n++; return false }, 0)
		fmt.Println("ZZ kill pass", n, time.Since(at))
	}
	snap, _ := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	var pe windows.ProcessEntry32
	pe.Size = uint32(unsafe.Sizeof(pe))
	for err := windows.Process32First(snap, &pe); err == nil; err = windows.Process32Next(snap, &pe) {
		p := exePathOfPid(pe.ProcessID)
		if p != "" && !seen[p] {
			seen[p] = true
			fmt.Printf("ZZ %q orig=%q sys=%v → %q\n", p, originalName(p), underSystemDirs(p), guard.JudgedExe(p, originalName(p), underSystemDirs(p)))
		}
	}
	for _, p := range []string{`c:\windows\system32\taskmgr.exe`, `c:\windows\system32\cmd.exe`, `c:\windows\system32\mspaint.exe`, `c:\windows\system32\windowspowershell\v1.0\powershell.exe`, `c:\program files\mozilla firefox\firefox.exe`, `c:\program files\google\chrome\application\chrome.exe`, `c:\program files (x86)\microsoft\edge\application\msedge.exe`, `c:\windows\system32\snippingtool.exe`, `c:\windows\system32\consent.exe`, `c:\windows\system32\openwith.exe`, `c:\windows\system32\mmc.exe`, `c:\windows\system32\control.exe`} {
		fmt.Printf("ZZ %q orig=%q\n", p, originalName(p))
	}
}

func press(keys ...uintptr) {
	k := user32.NewProc("keybd_event")
	for _, c := range keys {
		call(k, c, 0, 0, 0)
	}
	for i := len(keys) - 1; i >= 0; i-- {
		call(k, keys[i], 0, 2, 0)
	}
	time.Sleep(300 * time.Millisecond)
}

func allWindows() (out []string) {
	cb := windows.NewCallback(func(h windows.HWND, _ uintptr) uintptr {
		if windows.IsWindowVisible(h) && !isCloaked(h) {
			out = append(out, fmt.Sprintf("%s|%s|%q", exeOfPid(windowPid(h)), className(h), windowText(h)))
		}
		return 1
	})
	_ = windows.EnumWindows(cb, nil)
	return
}

func TestZzKeys(t *testing.T) {
	base := map[string]bool{}
	for _, w := range allWindows() {
		base[w] = true
	}
	fmt.Println("ZZ base", allWindows())
	const ctrl, shift, alt = 0x11, 0x10, 0x12
	for _, k := range [][]uintptr{{ctrl, 'P'}, {ctrl, shift, 'P'}, {ctrl, 'S'}, {ctrl, 'O'}, {ctrl, 'F'}, {ctrl, 'J'}, {ctrl, 'N'}, {ctrl, 'T'}, {ctrl, 'U'}, {ctrl, shift, 'I'}, {ctrl, shift, 'S'}, {ctrl, shift, 'O'}, {ctrl, shift, 'N'}, {0x70}, {0x72}, {0x74}, {0x76}, {0x7B}, {shift, 0x1B}, {shift, 0x79}, {0x5D}, {alt, 0x20}, {alt, 'F'}, {ctrl, 'P'}} {
		press(k...)
		for _, w := range allWindows() {
			if !base[w] {
				base[w] = true
				fmt.Printf("ZZ %x opened %s\n", k, w)
			}
		}
	}
	fg := windows.GetForegroundWindow()
	fmt.Println("ZZ fg", exeOfPid(windowPid(fg)), windowText(fg))
}

func TestZzStore(t *testing.T) {
	fg, wins := collectWindows(0)
	fmt.Println("ZZ fg", fg)
	for _, w := range wins {
		fmt.Printf("ZZ win %+v class=%s frame=%s\n", w, className(windows.HWND(uintptr(w.Hwnd))), exeOfPid(windowPid(windows.HWND(uintptr(w.Hwnd)))))
	}
}

func TestZzDesk(t *testing.T) {
	var lock windows.HWND
	for _, h := range topWindows() {
		if exeOfPid(windowPid(h)) == "studymatepc.exe" && className(h) == "webview" {
			lock = h
		}
	}
	fmt.Println("ZZ lock", lock, "cloaked", isCloaked(lock), "fg", windows.GetForegroundWindow() == lock)
	for _, k := range [][]uintptr{{0x5B, 0x11, 'D'}, {0x5B, 0x11, 0x25}, {0x5B, 0x11, 0x27}, {0x5B, 0x09}, {0x5B, 'R'}, {0x5B, 'D'}, {0x5B, 'X'}, {0x5B, 'A'}, {0x5B}} {
		press(k...)
		for i := 0; i < 3; i++ {
			fg := windows.GetForegroundWindow()
			fmt.Printf("ZZ %x +%ds cloaked=%v lockfg=%v fg=%s|%s\n", k, i+1, isCloaked(lock), fg == lock, exeOfPid(windowPid(fg)), className(fg))
			time.Sleep(time.Second)
		}
	}
}

func fgLine() string {
	fg := windows.GetForegroundWindow()
	return exeOfPid(windowPid(fg)) + "|" + className(fg) + "|" + windowText(fg)
}

func TestZzStart(t *testing.T) {
	for _, ks := range [][][]uintptr{{{0x5B}}, {{0x5B}, {'Y'}, {'O'}, {'U'}}, {{0x5B, 'S'}}, {{0x5B, 'S'}, {'Y'}, {'O'}, {'U'}}, {{0x5B, 'Q'}}, {{0x5B, 'N'}}, {{0x5B, 'W'}}, {{0x5B, 'V'}}, {{0x5B, 0xBE}}, {{0x5B, 'G'}}, {{0x5B, 'K'}}, {{0x5B, 'P'}}, {{0x5B, 'H'}}, {{0x5B, 0x0D}}, {{0x5B, 'E'}}, {{0x5B, 'I'}}, {{0x12, 0x09}}, {{0x11, 0x1B}}} {
		for _, k := range ks {
			press(k...)
		}
		out := ""
		for i := 0; i < 6; i++ {
			out += fmt.Sprintf(" +%d:%s", i+1, fgLine())
			time.Sleep(time.Second)
		}
		fmt.Printf("ZZ %x%s\n", ks, strings.ReplaceAll(out, "studymatepc.exe|webview|StudyMate PC 지킴이", "LOCK"))
	}
}
