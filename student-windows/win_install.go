//go:build windows

package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"

	"github.com/jchv/go-webview2/webviewloader"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/mgr"

	"studymate/pc/internal/guard"
	"studymate/pc/internal/model"
	"studymate/pc/internal/remote"
)

const uninstallKey = `SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\StudyMatePC`

const doneText = "꼭 해 주세요:\n" +
	"1. 학생 윈도우 계정을 「표준 사용자」로 바꿔 주세요 (설정 → 계정 → 가족 및 다른 사용자). 관리자 계정이면 지킴이를 끌 수 있어요.\n" +
	"2. 관리자 계정 비밀번호는 학생이 모르게 해 주세요.\n" +
	"3. 학생 계정으로 로그인하면 지킴이가 자동으로 켜져요."

// runSetup: 그냥 더블클릭했을 때. 관리자 권한으로 다시 켜서 설치 화면을 보여 준다.
func runSetup() int {
	if !isElevated() {
		if err := runElevated("setup"); err != nil {
			if isCancelled(err) {
				msgBox("설치하려면 관리자 권한이 필요해요.\n보호자(또는 선생님) 관리자 계정으로 「예」를 눌러 주세요.", mbIconWarning)
			} else {
				msgBox("관리자 권한으로 다시 켜지 못했어요: "+err.Error(), mbIconError)
			}
			return 1
		}
		return 0
	}
	runtime.LockOSThread()
	setDpiAware()
	if v, err := webviewloader.GetInstalledVersion(); err != nil || v == "" {
		return setupFallback()
	}
	allowClose.Store(true)
	var u *webUI
	bind := map[string]any{
		"smInstall": func(code, name string) map[string]any {
			go func() {
				msg, err := doInstall(code, name)
				r := guard.Result{OK: err == nil, Message: msg}
				if err != nil {
					r.Message = err.Error()
				}
				b, _ := json.Marshal(r)
				u.w.Dispatch(func() { u.w.Eval("sm.installResult(" + string(b) + ")") })
			}()
			return map[string]any{"pending": true}
		},
		"smUninstall": func() guard.Result {
			msg, err := doUninstall()
			if err != nil {
				return guard.Result{Message: "제거 실패: " + err.Error()}
			}
			return guard.Result{OK: true, Message: msg}
		},
		"smClose": func() { call(pPostMessageW, uintptr(u.hwnd), wmClose, 0, 0) },
	}
	u = newWebUI(bind)
	if u == nil {
		return setupFallback()
	}
	cfg := readConfig(dataDir())
	host, _ := os.Hostname()
	info := map[string]any{"computerName": host, "deviceName": cfg.DeviceName, "installed": serviceExists(), "paired": cfg.Paired()}
	if c := clipboardText(); c != "" {
		if _, ok := remote.ParsePairing(c); ok {
			info["code"] = strings.TrimSpace(c)
		}
	}
	ib, _ := json.Marshal(info)
	u.onLoaded = func() { u.w.Eval("sm.show('setup');sm.setupInfo(" + string(ib) + ")") }
	s := dpiScale(u.hwnd)
	w, h := int32(580*s), int32(800*s)
	wa := workArea()
	if h > wa.Bottom-wa.Top-20 {
		h = wa.Bottom - wa.Top - 20
	}
	x, y := wa.Left+(wa.Right-wa.Left-w)/2, wa.Top+(wa.Bottom-wa.Top-h)/2
	setLong(u.hwnd, gwlStyle, wsOverlappedWindow|wsVisible)
	setLong(u.hwnd, gwlExStyle, wsExAppWindow)
	setPos(u.hwnd, 0, rect{x, y, x + w, y + h}, swpFrameChanged|swpShowWindow)
	forceForeground(u.hwnd)
	u.w.Run()
	return 0
}

// setupFallback: WebView2 가 없는 PC. 메시지 창과 클립보드로 설치한다.
func setupFallback() int {
	if msgBox("이 PC에는 화면 구성 요소(Microsoft Edge WebView2)가 없어서 간단하게 설치할게요.\n\n"+
		"1. 매니저 앱 → 설정 → 「학생 윈도우 PC 연결」에서 연결 코드를 복사해 이 PC로 보내 주세요 (카톡 PC 등).\n"+
		"2. 이 PC에서 연결 코드를 복사(Ctrl+C)한 다음 「확인」을 누르세요.", mbOKCancel|mbIconInfo) != idOK {
		return 1
	}
	host, _ := os.Hostname()
	msg, err := doInstall(clipboardText(), host)
	if err != nil {
		msgBox("설치 실패: "+err.Error(), mbIconError)
		return 1
	}
	text := "설치했어요! 매니저 앱에 " + model.Josa(host, "이", "가") + " 보이면 성공이에요.\n\n" + doneText +
		"\n\nWebView2 를 설치하면 잠금 화면에서 보호자 PIN 도 쓸 수 있어요: https://go.microsoft.com/fwlink/p/?LinkId=2124703"
	if msg != "" {
		text += "\n\n" + msg
	}
	msgBox(text, mbIconInfo)
	return 0
}

// runInstallCmd: StudyMatePC.exe install --code SM1... [--name 이름] [--quiet]
func runInstallCmd(args []string) int {
	a, err := parseInstallArgs(args)
	if err != nil {
		msgBox("사용법: StudyMatePC.exe install --code SM1... [--name 이름] [--quiet]\n"+err.Error(), mbIconWarning)
		return 2
	}
	if !isElevated() {
		q := []string{"install"}
		for _, s := range args {
			q = append(q, windows.EscapeArg(s))
		}
		if err := runElevated(strings.Join(q, " ")); err != nil {
			msgBox("관리자 권한이 필요해요: "+err.Error(), mbIconWarning)
			return 1
		}
		return 0
	}
	msg, err := doInstall(a.code, a.name)
	if err != nil {
		if !a.quiet {
			msgBox("설치 실패: "+err.Error(), mbIconError)
		}
		return 1
	}
	if !a.quiet {
		msgBox("설치했어요!\n\n"+doneText+"\n\n"+msg, mbIconInfo)
	}
	return 0
}

// runUninstallCmd: 설정 → 앱 에서 제거를 누르면 온다
func runUninstallCmd() int {
	if !isElevated() {
		if err := runElevated("uninstall"); err != nil && !isCancelled(err) {
			msgBox("관리자 권한이 필요해요: "+err.Error(), mbIconWarning)
		}
		return 0
	}
	if msgBox("PC 지킴이를 지울까요?\n선생님에게 「지킴이를 지웠어요」 알림이 가요.", mbYesNo|mbIconQuestion) != idYes {
		return 1
	}
	msg, err := doUninstall()
	if err != nil {
		msgBox("제거 실패: "+err.Error(), mbIconError)
		return 1
	}
	msgBox(msg, mbIconInfo)
	return 0
}

func readConfig(dir string) guard.Config {
	var c guard.Config
	if b, err := os.ReadFile(filepath.Join(dir, "config.json")); err == nil {
		_ = json.Unmarshal(b, &c)
	}
	return c
}

// doInstall: 연결 확인 → 프로그램 복사 → 설정 저장 → 서비스 등록·시작. 돌려주는 글은 경고(없으면 빈 글).
func doInstall(code, name string) (string, error) {
	p, ok := remote.ParsePairing(code)
	if !ok {
		return "", errors.New("연결 코드가 이상해요. 매니저 앱 → 설정 → 「학생 윈도우 PC 연결」에서 「연결 코드 복사」를 다시 눌러 주세요.")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	settings, err := guard.CheckPairing(ctx, p, "")
	if err != nil {
		return "", err
	}
	name = strings.TrimSpace(name)
	if name == "" {
		name, _ = os.Hostname()
	}
	if r := []rune(name); len(r) > 30 {
		name = string(r[:30])
	}
	var warn []string
	dir := dataDir()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", fmt.Errorf("폴더를 만들지 못했어요: %v", err)
	}
	if err := lockDownDir(dir); err != nil {
		return "", fmt.Errorf("설정 폴더 권한을 못 바꿨어요: %v", err)
	}
	_ = stopService(15 * time.Second)
	killProcesses(func(exe string) bool { return strings.EqualFold(exe, exeName) }, windows.GetCurrentProcessId())
	exe, err := installExe()
	if err != nil {
		return "", fmt.Errorf("프로그램을 복사하지 못했어요: %v", err)
	}
	old := readConfig(dir)
	cfg := guard.Config{Pairing: p, DeviceID: old.DeviceID, DeviceName: name}
	if old.Pairing.FID != p.FID || old.DeviceID == "" {
		cfg.DeviceID = guard.NewDeviceID()
		_ = os.Remove(filepath.Join(dir, "state.json"))
	}
	if err := guard.SaveConfig(dir, cfg); err != nil {
		return "", fmt.Errorf("설정을 저장하지 못했어요: %v", err)
	}
	guard.ClearUninstallMarker(dir)
	if err := installService(exe); err != nil {
		return "", fmt.Errorf("서비스를 등록하지 못했어요: %v", err)
	}
	if err := writeUninstallEntry(exe); err != nil {
		warn = append(warn, "「설정 → 앱」 목록에 못 넣었어요: "+err.Error())
	}
	if err := startService(20 * time.Second); err != nil {
		return "", fmt.Errorf("서비스를 켜지 못했어요: %v", err)
	}
	if settings.PinHash == "" {
		warn = append(warn, "보호자 PIN이 아직 없어요. 매니저 앱 설정에서 정해 두면 잠겼을 때 보호자가 PC에서 바로 풀 수 있어요.")
	}
	return strings.Join(warn, "\n"), nil
}

// lockDownDir: SYSTEM 과 관리자만 읽고 쓰게 (연결 정보와 SYSTEM 이 켤 업데이트 파일이 들어 있다).
// ProgramData 에는 학생도 폴더를 미리 만들어 둘 수 있어서, 주인과 예전 권한까지 전부 새로 정한다.
func lockDownDir(dir string) error {
	if fi, err := os.Lstat(dir); err != nil || !fi.IsDir() {
		return fmt.Errorf("진짜 폴더가 아니에요: %s", dir) // 다른 곳을 가리키는 연결(정션)
	}
	sys, err := windows.GetSystemDirectory()
	if err != nil {
		return err
	}
	for _, args := range [][]string{
		{"/setowner", "*S-1-5-32-544", "/T", "/C", "/Q"},
		{"/reset", "/T", "/C", "/Q"},
		{"/inheritance:r", "/grant:r", "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F", "/Q"},
	} {
		cmd := exec.Command(filepath.Join(sys, "icacls.exe"), append([]string{dir}, args...)...)
		cmd.SysProcAttr = hideConsoleAttr()
		if out, err := cmd.CombinedOutput(); err != nil {
			return fmt.Errorf("%v %s", err, strings.TrimSpace(string(out)))
		}
	}
	return nil
}

func installExe() (string, error) {
	self, err := os.Executable()
	if err != nil {
		return "", err
	}
	dst := filepath.Join(installDir(), exeName)
	if strings.EqualFold(filepath.Clean(self), filepath.Clean(dst)) {
		return dst, nil
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return "", err
	}
	if _, err := os.Stat(dst); err == nil {
		// 켜져 있는 실행 파일은 지울 수 없지만 이름은 바꿀 수 있다. 예전 것은 서비스가 다음에 켜질 때 지운다.
		old := dst + ".old"
		_ = os.Remove(old)
		if err := os.Rename(dst, old); err != nil {
			old = fmt.Sprintf("%s.old%d", dst, time.Now().Unix())
			if err := os.Rename(dst, old); err != nil {
				return "", err
			}
		}
	}
	in, err := os.Open(self)
	if err != nil {
		return "", err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o755)
	if err != nil {
		return "", err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return "", err
	}
	return dst, out.Close()
}

func serviceExists() bool {
	m, err := mgr.Connect()
	if err != nil {
		return false
	}
	defer m.Disconnect()
	s, err := m.OpenService(serviceName)
	if err != nil {
		return false
	}
	s.Close()
	return true
}

func installService(exe string) error {
	m, err := mgr.Connect()
	if err != nil {
		return err
	}
	defer m.Disconnect()
	desc := "학생 PC 사용 기록을 매니저 앱(스터디메이트)으로 보내고, 공부 시간 딴짓 차단과 원격 잠금을 해요."
	s, err := m.OpenService(serviceName)
	if err == nil {
		c, err := s.Config()
		if err != nil {
			s.Close()
			return err
		}
		c.BinaryPathName = windows.EscapeArg(exe) + " service"
		c.DisplayName, c.Description, c.StartType, c.ServiceStartName = serviceDisplay, desc, mgr.StartAutomatic, "LocalSystem"
		if err := s.UpdateConfig(c); err != nil {
			s.Close()
			return err
		}
	} else {
		s, err = m.CreateService(serviceName, exe, mgr.Config{DisplayName: serviceDisplay, Description: desc, StartType: mgr.StartAutomatic, ErrorControl: mgr.ErrorNormal}, "service")
		if err != nil {
			return err
		}
	}
	defer s.Close()
	// 누가 서비스를 죽여도 바로 다시 켜진다
	_ = s.SetRecoveryActions([]mgr.RecoveryAction{
		{Type: mgr.ServiceRestart, Delay: 2 * time.Second},
		{Type: mgr.ServiceRestart, Delay: 5 * time.Second},
		{Type: mgr.ServiceRestart, Delay: 10 * time.Second},
	}, 86400)
	_ = s.SetRecoveryActionsOnNonCrashFailures(true)
	return nil
}

var safeBootKeys = []string{
	`SYSTEM\CurrentControlSet\Control\SafeBoot\Minimal\` + serviceName,
	`SYSTEM\CurrentControlSet\Control\SafeBoot\Network\` + serviceName,
}

// registerSafeMode: 안전 모드에서도 서비스가 켜지게 한다 (선생님에게 알리려고. guard.OnSafeMode)
func registerSafeMode() {
	for _, key := range safeBootKeys {
		k, _, err := registry.CreateKey(registry.LOCAL_MACHINE, key, registry.SET_VALUE)
		if err != nil {
			log.Printf("안전 모드 등록 실패: %v", err)
			return
		}
		_ = k.SetStringValue("", "Service")
		k.Close()
	}
}

func withService(f func(*mgr.Service) error) error {
	m, err := mgr.Connect()
	if err != nil {
		return err
	}
	defer m.Disconnect()
	s, err := m.OpenService(serviceName)
	if err != nil {
		return err
	}
	defer s.Close()
	return f(s)
}

func waitState(s *mgr.Service, want svc.State, d time.Duration) error {
	end := time.Now().Add(d)
	for time.Now().Before(end) {
		st, err := s.Query()
		if err != nil {
			return err
		}
		if st.State == want {
			return nil
		}
		time.Sleep(300 * time.Millisecond)
	}
	return errors.New("시간 초과")
}

func stopService(d time.Duration) error {
	return withService(func(s *mgr.Service) error {
		st, err := s.Query()
		if err != nil || st.State == svc.Stopped {
			return err
		}
		if _, err := s.Control(svc.Stop); err != nil {
			return err
		}
		return waitState(s, svc.Stopped, d)
	})
}

func startService(d time.Duration) error {
	return withService(func(s *mgr.Service) error {
		if err := s.Start(); err != nil && !errors.Is(err, windows.ERROR_SERVICE_ALREADY_RUNNING) {
			return err
		}
		return waitState(s, svc.Running, d)
	})
}

func writeUninstallEntry(exe string) error {
	k, _, err := registry.CreateKey(registry.LOCAL_MACHINE, uninstallKey, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer k.Close()
	for name, v := range map[string]string{
		"DisplayName": serviceDisplay, "DisplayVersion": version, "Publisher": "StudyMate",
		"DisplayIcon": exe, "InstallLocation": filepath.Dir(exe), "UninstallString": windows.EscapeArg(exe) + " uninstall",
	} {
		if err := k.SetStringValue(name, v); err != nil {
			return err
		}
	}
	size := uint32(0)
	if fi, err := os.Stat(exe); err == nil {
		size = uint32(fi.Size() / 1024)
	}
	_ = k.SetDWordValue("EstimatedSize", size)
	_ = k.SetDWordValue("NoModify", 1)
	_ = k.SetDWordValue("NoRepair", 1)
	return nil
}

// doUninstall: 선생님에게 알리고 → 서비스 멈추고 지우고 → 파일 정리
func doUninstall() (string, error) {
	dir := dataDir()
	by := os.Getenv("USERNAME")
	if by == "" {
		by = "관리자"
	}
	guard.New(dir, &winPlatform{}).NotifyUninstall(context.Background(), by)
	_ = stopService(15 * time.Second)
	err := withService(func(s *mgr.Service) error { return s.Delete() })
	if err != nil && !errors.Is(err, windows.ERROR_SERVICE_DOES_NOT_EXIST) {
		return "", fmt.Errorf("서비스를 지우지 못했어요: %v", err)
	}
	killProcesses(func(exe string) bool { return strings.EqualFold(exe, exeName) }, windows.GetCurrentProcessId())
	for _, key := range append(safeBootKeys, uninstallKey) {
		_ = registry.DeleteKey(registry.LOCAL_MACHINE, key)
	}
	_ = os.RemoveAll(dir)
	inst := installDir()
	self, _ := os.Executable()
	if strings.HasPrefix(strings.ToLower(filepath.Clean(self)), strings.ToLower(filepath.Clean(inst))+`\`) {
		// 지금 켜져 있는 나 자신은 바로 못 지운다: 몇 초 뒤에 지운다
		sys, _ := windows.GetSystemDirectory()
		cmd := exec.Command(filepath.Join(sys, "cmd.exe"))
		cmd.Dir = sys // cmd 는 지금 폴더에서 먼저 찾는다. 학생이 둔 ping.exe 를 관리자로 켜지 않게
		cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000,
			CmdLine: `cmd.exe /c ping -n 4 127.0.0.1 >nul & rmdir /s /q "` + inst + `"`}
		_ = cmd.Start()
	} else {
		_ = os.RemoveAll(inst)
	}
	return "PC 지킴이를 지웠어요. 선생님에게 알림이 갔어요.", nil
}
