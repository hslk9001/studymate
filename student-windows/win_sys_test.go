//go:build windows

package main

import (
	"fmt"
	"net"
	"os"
	"os/exec"
	"testing"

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
