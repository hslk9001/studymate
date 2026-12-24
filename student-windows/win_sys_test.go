//go:build windows

package main

import (
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"unsafe"

	"golang.org/x/sys/windows"
)

// 다른 프로그램이 우리 포트를 차지하면 찾아서 끈다 (윈도우 서비스와 우리 자신은 놔둔다)
func TestEvictPort(t *testing.T) {
	if addr := os.Getenv("SMPC_SQUAT"); addr != "" {
		if _, err := net.Listen("tcp", addr); err != nil {
			fmt.Println("fail", err)
			return
		}
		fmt.Println("ready")
		select {}
	}
	for _, host := range []string{"127.0.0.1", "0.0.0.0", "[::]"} {
		l, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		port := l.Addr().(*net.TCPAddr).Port
		if got := evictPort(uint16(port)); len(got) != 0 {
			t.Fatalf("우리 자신을 껐다: %v", got)
		}
		l.Close()
		cmd := exec.Command(os.Args[0], "-test.run=TestEvictPort")
		cmd.Env = append(os.Environ(), fmt.Sprintf("SMPC_SQUAT=%s:%d", host, port))
		out, _ := cmd.StdoutPipe()
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		var line string
		if _, err := fmt.Fscanln(out, &line); err != nil || line != "ready" {
			t.Fatalf("%s 차지하지 못함: %q %v", host, line, err)
		}
		var sid uint32
		_ = windows.ProcessIdToSessionId(uint32(cmd.Process.Pid), &sid)
		got := evictPort(uint16(port))
		if want := min(sid, 1); len(got) != int(want) {
			t.Errorf("%s (세션 %d): 끈 것 %v", host, sid, got)
		}
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		if l, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port)); err != nil {
			t.Errorf("%s 끈 뒤에도 못 연다: %v", host, err)
		} else {
			l.Close()
		}
	}
}

func TestDropWebviewEnv(t *testing.T) {
	t.Setenv("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", "--remote-debugging-port=9222")
	t.Setenv("WebView2_Browser_Executable_Folder", `C:\Users\student\fake`)
	t.Setenv("SMPC_KEEP", "1")
	dropWebviewEnv()
	for _, k := range []string{"WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", "WEBVIEW2_BROWSER_EXECUTABLE_FOLDER"} {
		if v, ok := os.LookupEnv(k); ok {
			t.Errorf("%s 가 남아 있다: %q", k, v)
		}
	}
	if os.Getenv("SMPC_KEEP") != "1" {
		t.Error("다른 변수까지 지웠다")
	}
}

// 학생이 PATH 나 받은 폴더에 둔 가짜 DLL 을 불러오지 않는다
func TestPlantedDllIsNotLoaded(t *testing.T) {
	sys, _ := windows.GetSystemDirectory()
	b, err := os.ReadFile(filepath.Join(sys, "version.dll"))
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "WebView2Loader.dll"), b, 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir)
	t.Chdir(dir)
	if h, err := windows.LoadLibrary("WebView2Loader.dll"); err == nil {
		windows.FreeLibrary(h)
		t.Fatal("PATH 에 있는 가짜를 불러왔다")
	}
}

func TestOriginalNameSurvivesRenaming(t *testing.T) {
	sys, _ := windows.GetSystemDirectory()
	b, err := os.ReadFile(filepath.Join(sys, "notepad.exe"))
	if err != nil {
		t.Fatal(err)
	}
	p := filepath.Join(t.TempDir(), "hwp.exe")
	if err := os.WriteFile(p, b, 0o644); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{filepath.Join(sys, "notepad.exe"), p} {
		if got := originalName(strings.ToLower(f)); got != "notepad.exe" {
			t.Errorf("%s → %q", f, got)
		}
	}
	if self, _ := os.Executable(); originalName(self) != "" || originalName(`\\server\share\a.exe`) != "" {
		t.Error("적힌 이름이 없으면 빈칸")
	}
	if !underSystemDirs(strings.ToLower(sys)+`\notepad.exe`) || underSystemDirs(strings.ToLower(p)) {
		t.Error("폴더 구별")
	}
}

func TestCoverSitsRightBehindTheLock(t *testing.T) {
	static, _ := windows.UTF16PtrFromString("Static")
	lock := windows.HWND(call(pCreateWindowExW, wsExTopmost|wsExToolWindow, uintptr(unsafe.Pointer(static)), 0, wsPopup|wsVisible, 0, 0, 100, 100, 0, 0, 0, 0))
	defer call(pDestroyWindow, uintptr(lock))
	all := primaryScreen()
	coverOthers(lock, all)
	if cover != 0 {
		t.Fatal("모니터가 하나면 필요 없다")
	}
	all.Right += 800
	for range 3 {
		coverOthers(lock, all)
		if cover == 0 || !windows.IsWindowVisible(windows.HWND(cover)) || getLong(windows.HWND(cover), gwlExStyle)&wsExTopmost == 0 {
			t.Fatal("덮개가 안 떴다")
		}
		if next := call(pGetWindow, uintptr(lock), 2); next != cover { // GW_HWNDNEXT
			t.Errorf("잠금 화면 바로 뒤가 아님: %x %x", next, cover)
		}
	}
	old := cover
	uncover()
	if cover != 0 || windows.IsWindow(windows.HWND(old)) {
		t.Error("걷히지 않음")
	}
}
