//go:build windows

package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"time"

	"github.com/jchv/go-webview2/webviewloader"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/mgr"

	"studymate/pc/internal/guard"
	"studymate/pc/internal/model"
	"studymate/pc/internal/policy"
)

func run(cmd string, args []string) int {
	switch cmd {
	case "", "setup":
		return runSetup()
	case "service":
		return runService()
	case "agent":
		return runAgent(args)
	case "install":
		return runInstallCmd(args)
	case "uninstall":
		return runUninstallCmd()
	case "selftest":
		return runSelftest()
	case "selftest-service":
		return runServiceSelftest()
	case "version":
		attachConsole()
		fmt.Println(version)
		return 0
	case "licenses":
		attachConsole()
		fmt.Print(licenses)
		return 0
	default:
		msgBox("모르는 명령이에요: "+cmd+"\n\n그냥 더블클릭하면 설치 화면이 나와요.", mbIconWarning)
		return 2
	}
}

// runSelftest: 이 PC에서 윈도우 기능이 되는지 확인 (CI, 문제 해결용). 아무것도 바꾸지 않는다.
func runSelftest() int {
	attachConsole()
	r := map[string]any{"version": version, "os": osName(), "elevated": isElevated(), "dataDir": dataDir(), "installDir": installDir()}
	pct, charging := battery()
	r["battery"], r["charging"] = pct, charging
	if v, err := webviewloader.GetInstalledVersion(); err != nil {
		r["webview2"] = "없음: " + err.Error()
	} else {
		r["webview2"] = v
	}
	tok := windows.GetCurrentProcessToken()
	r["user"], r["userIsAdmin"] = tokenUser(tok), tokenIsAdmin(tok)
	fg, wins := collectWindows(windows.GetCurrentProcessId())
	r["windows"], r["idleSec"] = len(wins), idleSeconds()
	if fg != nil {
		r["foregroundExe"] = fg.Exe
	}
	seen := 0
	killProcesses(func(string) bool { seen++; return false }, 0)
	r["processes"] = seen
	s := model.DefaultSettings()
	r["blocksSteam"] = policy.BlockedApp(s, `C:\Program Files (x86)\Steam\steam.exe`)
	r["neverBlocksExplorer"] = !policy.BlockedApp(s, "explorer.exe")
	dir, err := os.MkdirTemp("", "smpc-selftest")
	if err == nil {
		defer os.RemoveAll(dir)
		st := guard.New(dir, &winPlatform{}).State()
		r["guardPaired"] = st.Paired
	}
	// 학생이 미리 열어 둔 폴더(모두에게 권한)도 잠그면 SYSTEM 과 관리자만 남는지
	r["dirLocked"] = "관리자 아님"
	if isElevated() {
		_ = exec.Command("icacls.exe", dir, "/grant", "*S-1-1-0:(OI)(CI)F", "/Q").Run()
		err := lockDownDir(dir)
		sd, sdErr := windows.GetNamedSecurityInfo(dir, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
		if err != nil || sdErr != nil {
			r["dirLocked"] = fmt.Sprint(err, sdErr)
		} else {
			sddl := sd.String()
			r["dirAcl"] = sddl
			r["dirLocked"] = strings.HasPrefix(sddl, "O:BA") && strings.Count(sddl, "(A;") == 2 && strings.Contains(sddl, ";SY)") && strings.Contains(sddl, ";BA)")
		}
	}
	ok := seen > 0 && r["blocksSteam"] == true && r["neverBlocksExplorer"] == true && (!isElevated() || r["dirLocked"] == true)
	r["ok"] = ok
	b, _ := json.MarshalIndent(r, "", "  ")
	fmt.Println(string(b))
	if !ok {
		return 1
	}
	return 0
}

// runServiceSelftest: (CI 용, 관리자 권한) 시험용 서비스를 만들어 켜 보고, 로컬 API 가 답하는지 본 다음 지운다.
// 연결 정보가 없으니 동기화나 잠금은 하지 않는다.
func runServiceSelftest() int {
	attachConsole()
	if !isElevated() {
		fmt.Println("관리자 권한이 필요해요")
		return 2
	}
	exe, err := os.Executable()
	if err != nil {
		fmt.Println(err)
		return 1
	}
	m, err := mgr.Connect()
	if err != nil {
		fmt.Println("서비스 관리자:", err)
		return 1
	}
	defer m.Disconnect()
	const name = "StudyMatePCSelftest"
	if old, err := m.OpenService(name); err == nil {
		_, _ = old.Control(svc.Stop)
		_ = waitState(old, svc.Stopped, 10*time.Second)
		_ = old.Delete()
		old.Close()
		time.Sleep(time.Second)
	}
	s, err := m.CreateService(name, exe, mgr.Config{DisplayName: "StudyMate selftest", StartType: mgr.StartManual}, "service")
	if err != nil {
		fmt.Println("서비스 만들기:", err)
		return 1
	}
	defer func() {
		_, _ = s.Control(svc.Stop)
		_ = waitState(s, svc.Stopped, 15*time.Second)
		_ = s.Delete()
		s.Close()
	}()
	r := map[string]any{}
	if err := s.Start(); err != nil {
		fmt.Println("서비스 켜기:", err)
		return 1
	}
	r["running"] = waitState(s, svc.Running, 20*time.Second) == nil
	c := guard.NewClient(guard.APIAddr)
	var st guard.AgentState
	for i := 0; i < 40; i++ {
		if st, err = c.State(); err == nil {
			break
		}
		time.Sleep(250 * time.Millisecond)
	}
	r["api"] = err == nil
	r["paired"] = st.Paired
	r["serviceVersion"] = st.Version
	// 웹페이지(브라우저)가 부르면 막혀야 한다
	req, _ := http.NewRequest("GET", "http://"+guard.APIAddr+"/v1/state", nil)
	req.Header.Set(guard.HeaderName, "1")
	req.Header.Set("Origin", "https://example.com")
	if res, err := http.DefaultClient.Do(req); err == nil {
		r["browserBlocked"] = res.StatusCode == http.StatusForbidden
		res.Body.Close()
	}
	// 다른 프로그램은 머리글을 똑같이 붙여도 끊겨야 한다
	out, curlErr := exec.Command("curl.exe", "-s", "-m", "5", "-H", guard.HeaderName+": 1", "http://"+guard.APIAddr+"/v1/state").Output()
	r["curlAnswer"] = string(out)
	r["otherExeBlocked"] = curlErr != nil && !errors.Is(curlErr, exec.ErrNotFound) && len(out) == 0
	ok := r["running"] == true && r["api"] == true && r["browserBlocked"] == true && r["otherExeBlocked"] == true && st.Version == version
	r["ok"] = ok
	b, _ := json.MarshalIndent(r, "", "  ")
	fmt.Println(string(b))
	if !ok {
		return 1
	}
	return 0
}
