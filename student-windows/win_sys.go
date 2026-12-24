//go:build windows

package main

import (
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

// x/sys 에 없는 윈도우 함수들
var (
	user32   = windows.NewLazySystemDLL("user32.dll")
	kernel32 = windows.NewLazySystemDLL("kernel32.dll")
	gdi32    = windows.NewLazySystemDLL("gdi32.dll")
	iphlpapi = windows.NewLazySystemDLL("iphlpapi.dll")
	shell32  = windows.NewLazySystemDLL("shell32.dll")
	ole32    = windows.NewLazySystemDLL("ole32.dll")

	pSHGetPropertyStoreForWindow = shell32.NewProc("SHGetPropertyStoreForWindow")
	pPropVariantClear            = ole32.NewProc("PropVariantClear")

	pGetExtendedTcpTable = iphlpapi.NewProc("GetExtendedTcpTable")

	pGetWindowTextW                = user32.NewProc("GetWindowTextW")
	pGetWindowTextLengthW          = user32.NewProc("GetWindowTextLengthW")
	pIsIconic                      = user32.NewProc("IsIconic")
	pShowWindow                    = user32.NewProc("ShowWindow")
	pShowWindowAsync               = user32.NewProc("ShowWindowAsync")
	pGetWindowLongPtrW             = user32.NewProc("GetWindowLongPtrW")
	pSetWindowLongPtrW             = user32.NewProc("SetWindowLongPtrW")
	pSetWindowPos                  = user32.NewProc("SetWindowPos")
	pGetSystemMetrics              = user32.NewProc("GetSystemMetrics")
	pGetLastInputInfo              = user32.NewProc("GetLastInputInfo")
	pSetForegroundWindow           = user32.NewProc("SetForegroundWindow")
	pBringWindowToTop              = user32.NewProc("BringWindowToTop")
	pAttachThreadInput             = user32.NewProc("AttachThreadInput")
	pGetWindow                     = user32.NewProc("GetWindow")
	pCallWindowProcW               = user32.NewProc("CallWindowProcW")
	pDefWindowProcW                = user32.NewProc("DefWindowProcW")
	pSystemParametersInfoW         = user32.NewProc("SystemParametersInfoW")
	pGetDpiForWindow               = user32.NewProc("GetDpiForWindow")
	pSetProcessDpiAwarenessContext = user32.NewProc("SetProcessDpiAwarenessContext")
	pOpenClipboard                 = user32.NewProc("OpenClipboard")
	pCloseClipboard                = user32.NewProc("CloseClipboard")
	pGetClipboardData              = user32.NewProc("GetClipboardData")
	pRegisterClassExW              = user32.NewProc("RegisterClassExW")
	pCreateWindowExW               = user32.NewProc("CreateWindowExW")
	pDestroyWindow                 = user32.NewProc("DestroyWindow")
	pMouseEvent                    = user32.NewProc("mouse_event")
	pKeybdEvent                    = user32.NewProc("keybd_event")
	pFindWindowExW                 = user32.NewProc("FindWindowExW")
	pGetMessageW                   = user32.NewProc("GetMessageW")
	pTranslateMessage              = user32.NewProc("TranslateMessage")
	pDispatchMessageW              = user32.NewProc("DispatchMessageW")
	pPostThreadMessageW            = user32.NewProc("PostThreadMessageW")
	pBeginPaint                    = user32.NewProc("BeginPaint")
	pEndPaint                      = user32.NewProc("EndPaint")
	pFillRect                      = user32.NewProc("FillRect")
	pDrawTextW                     = user32.NewProc("DrawTextW")
	pGetClientRect                 = user32.NewProc("GetClientRect")
	pInvalidateRect                = user32.NewProc("InvalidateRect")
	pLoadCursorW                   = user32.NewProc("LoadCursorW")
	pPostMessageW                  = user32.NewProc("PostMessageW")
	pSetWindowDisplayAffinity      = user32.NewProc("SetWindowDisplayAffinity")
	pOpenInputDesktop              = user32.NewProc("OpenInputDesktop")
	pOpenDesktopW                  = user32.NewProc("OpenDesktopW")
	pSwitchDesktop                 = user32.NewProc("SwitchDesktop")
	pCloseDesktop                  = user32.NewProc("CloseDesktop")
	pGetUserObjectInformationW     = user32.NewProc("GetUserObjectInformationW")

	pGlobalLock           = kernel32.NewProc("GlobalLock")
	pGlobalUnlock         = kernel32.NewProc("GlobalUnlock")
	pGetSystemPowerStatus = kernel32.NewProc("GetSystemPowerStatus")
	pGetTickCount         = kernel32.NewProc("GetTickCount")
	pAttachConsole        = kernel32.NewProc("AttachConsole")

	pCreateSolidBrush = gdi32.NewProc("CreateSolidBrush")
	pCreateFontW      = gdi32.NewProc("CreateFontW")
	pSelectObject     = gdi32.NewProc("SelectObject")
	pSetTextColor     = gdi32.NewProc("SetTextColor")
	pSetBkMode        = gdi32.NewProc("SetBkMode")
	pDeleteObject     = gdi32.NewProc("DeleteObject")
)

const (
	gwlStyle    = ^uintptr(15) // -16
	gwlExStyle  = ^uintptr(19) // -20
	gwlpWndProc = ^uintptr(3)  // -4

	wsPopup            = 0x80000000
	wsVisible          = 0x10000000
	wsOverlappedWindow = 0x00CF0000
	wsExTopmost        = 0x00000008
	wsExToolWindow     = 0x00000080
	wsExNoActivate     = 0x08000000
	wsExAppWindow      = 0x00040000
	ssBlackRect        = 0x0004
	ssNotify           = 0x0100 // 누른 것이 뒤로 새지 않게

	swpNoSize       = 0x0001
	swpNoMove       = 0x0002
	swpNoZOrder     = 0x0004
	swpNoActivate   = 0x0010
	swpFrameChanged = 0x0020
	swpShowWindow   = 0x0040

	swHide         = 0
	swShowNormal   = 1
	swMinimize     = 6
	swShowNoActive = 4
	swShow         = 5

	smXVirtual  = 76
	smYVirtual  = 77
	smCXVirtual = 78
	smCYVirtual = 79

	spiGetWorkArea = 0x0030

	wmClose           = 0x0010
	wmQueryEndSession = 0x0011
	wmEndSession      = 0x0016
	wmPaint           = 0x000F
	wmEraseBkgnd      = 0x0014
	wmSysCommand      = 0x0112
	wmDestroy         = 0x0002
	wmApp             = 0x8000
	scClose           = 0xF060
	scMinimize        = 0xF020

	desktopReadObjects   = 0x0001
	desktopSwitchDesktop = 0x0100
	uoiName              = 2

	gwOwner       = 4
	mouseMove     = 1
	vkEscape      = 0x1B
	keyUp         = 2
	cfUnicodeText = 13
)

var hwndTopmost = ^uintptr(0) // HWND_TOPMOST = -1

type rect struct{ Left, Top, Right, Bottom int32 }

func call(p *windows.LazyProc, a ...uintptr) uintptr {
	r, _, _ := p.Call(a...)
	return r
}

func windowText(h windows.HWND) string {
	n := call(pGetWindowTextLengthW, uintptr(h))
	if n == 0 {
		return ""
	}
	if n > 512 {
		n = 512
	}
	buf := make([]uint16, n+1)
	call(pGetWindowTextW, uintptr(h), uintptr(unsafe.Pointer(&buf[0])), n+1)
	return windows.UTF16ToString(buf)
}

func className(h windows.HWND) string {
	buf := make([]uint16, 128)
	n, _ := windows.GetClassName(h, &buf[0], int32(len(buf)))
	return windows.UTF16ToString(buf[:n])
}

var (
	iidPropertyStore = windows.GUID{Data1: 0x886d8eeb, Data2: 0x8cf2, Data3: 0x4446, Data4: [8]byte{0x8d, 0x02, 0xcd, 0xba, 0x1d, 0xbd, 0xcf, 0x99}}
	// PKEY_AppUserModel_ID
	pkeyAppID = struct {
		id  windows.GUID
		pid uint32
	}{windows.GUID{Data1: 0x9f4c2855, Data2: 0x9f79, Data3: 0x4b39, Data4: [8]byte{0xa8, 0xd0, 0xe1, 0xd4, 0x2d, 0xe1, 0xd5, 0xf3}}, 5}
)

// windowAppID: 작업 표시줄이 창을 묶을 때 쓰는 앱 번호 (크롬은 "Chrome.…", 설치한 앱 창은 "Chrome._crx_…"). 없으면 빈칸
func windowAppID(h windows.HWND) string {
	var store *struct{ vtbl *[8]uintptr } // IPropertyStore: 2 = Release, 5 = GetValue
	if hr := call(pSHGetPropertyStoreForWindow, uintptr(h), uintptr(unsafe.Pointer(&iidPropertyStore)), uintptr(unsafe.Pointer(&store))); int32(hr) < 0 || store == nil {
		return ""
	}
	defer syscall.SyscallN(store.vtbl[2], uintptr(unsafe.Pointer(store)))
	var v struct { // PROPVARIANT
		vt  uint16
		_   [6]byte
		str *uint16
		_   uintptr
	}
	hr, _, _ := syscall.SyscallN(store.vtbl[5], uintptr(unsafe.Pointer(store)), uintptr(unsafe.Pointer(&pkeyAppID)), uintptr(unsafe.Pointer(&v)))
	if int32(hr) < 0 {
		return ""
	}
	defer call(pPropVariantClear, uintptr(unsafe.Pointer(&v)))
	const vtLPWSTR = 31
	if v.vt != vtLPWSTR {
		return ""
	}
	return windows.UTF16PtrToString(v.str)
}

func windowPid(h windows.HWND) uint32 {
	var pid uint32
	_, _ = windows.GetWindowThreadProcessId(h, &pid)
	return pid
}

// exeOfPid: 실행 파일 이름 (소문자, 경로 없이). 모르면 빈칸
func exeOfPid(pid uint32) string {
	p := exePathOfPid(pid)
	return p[strings.LastIndex(p, `\`)+1:]
}

// exePathOfPid: 실행 파일 전체 경로 (소문자). 모르면 빈칸
func exePathOfPid(pid uint32) string {
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return ""
	}
	defer windows.CloseHandle(h)
	buf := make([]uint16, windows.MAX_LONG_PATH)
	n := uint32(len(buf))
	if err := windows.QueryFullProcessImageName(h, 0, &buf[0], &n); err != nil {
		return ""
	}
	return strings.ToLower(windows.UTF16ToString(buf[:n]))
}

var origNames sync.Map // 파일(경로·크기·시각) → 원래 이름

// originalName: 만든 회사가 실행 파일 안에 적어 둔 원래 이름 (소문자). 파일 이름을 바꿔도 그대로다. 없으면 빈칸
func originalName(path string) string {
	if path == "" || strings.HasPrefix(path, `\\`) { // 네트워크 폴더에는 SYSTEM 으로 접속하지 않는다
		return ""
	}
	fi, err := os.Stat(path)
	if err != nil {
		return ""
	}
	key := fmt.Sprint(path, fi.Size(), fi.ModTime().UnixNano())
	if v, ok := origNames.Load(key); ok {
		return v.(string)
	}
	name := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(readOriginalName(path))), ".mui")
	origNames.Store(key, name)
	return name
}

func readOriginalName(path string) string {
	n, err := windows.GetFileVersionInfoSize(path, nil)
	if err != nil || n == 0 {
		return ""
	}
	buf := make([]byte, n)
	if windows.GetFileVersionInfo(path, 0, n, unsafe.Pointer(&buf[0])) != nil {
		return ""
	}
	var lang *[2]uint16 // 언어, 문자표
	var size uint32
	if windows.VerQueryValue(unsafe.Pointer(&buf[0]), `\VarFileInfo\Translation`, unsafe.Pointer(&lang), &size) != nil || size < 4 {
		return ""
	}
	var s *uint16
	if windows.VerQueryValue(unsafe.Pointer(&buf[0]), fmt.Sprintf(`\StringFileInfo\%04x%04x\OriginalFilename`, lang[0], lang[1]), unsafe.Pointer(&s), &size) != nil || size == 0 {
		return ""
	}
	return windows.UTF16ToString(unsafe.Slice(s, size))
}

var systemDirs = sync.OnceValue(func() (dirs []string) {
	for _, id := range []*windows.KNOWNFOLDERID{windows.FOLDERID_Windows, windows.FOLDERID_ProgramFiles, windows.FOLDERID_ProgramFilesX86} {
		if p, err := windows.KnownFolderPath(id, 0); err == nil && p != "" {
			dirs = append(dirs, strings.ToLower(p)+`\`)
		}
	}
	return
})

var windowsDir = sync.OnceValue(func() string {
	d, _ := windows.GetSystemWindowsDirectory()
	return strings.ToLower(d) + `\`
})

// underSystemDirs: 관리자만 고칠 수 있는 폴더(윈도우, Program Files)에 깔린 프로그램인지
func underSystemDirs(path string) bool {
	for _, d := range systemDirs() {
		if strings.HasPrefix(path, d) {
			return true
		}
	}
	return false
}

var ownExePath = sync.OnceValue(func() string { return exePathOfPid(windows.GetCurrentProcessId()) })

// ourPid: 이 PC 안에서 온 연결이 서비스와 같은 실행 파일(설치 폴더라 학생이 못 바꾼다)에서 왔으면 그 프로그램 번호, 아니면 0
func ourPid(a net.Addr) uint32 {
	t, ok := a.(*net.TCPAddr)
	if !ok || ownExePath() == "" {
		return 0
	}
	if pid := pidOfLocalPort(uint16(t.Port)); pid != 0 && exePathOfPid(pid) == ownExePath() {
		return pid
	}
	return 0
}

// tcpTable: 윈도우의 TCP 연결 표. 첫 칸이 줄 수, 그 뒤로 줄이 이어진다. 못 읽으면 nil
func tcpTable(family, class uintptr) []uint32 {
	size := uint32(64 << 10)
	for range 5 {
		buf := make([]uint32, size/4+1)
		r := call(pGetExtendedTcpTable, uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&size)), 0, family, class, 0)
		if r == uintptr(windows.ERROR_INSUFFICIENT_BUFFER) {
			continue // size 에 필요한 크기가 들어 있다
		}
		if r != 0 {
			return nil
		}
		return buf
	}
	return nil
}

func hostPort(v uint32) uint16 { p := uint16(v); return p<<8 | p>>8 } // 표의 포트는 네트워크 바이트 순서

// pidOfLocalPort: 127.0.0.1 의 그 포트로 연결을 건 프로세스 번호. 모르면 0
func pidOfLocalPort(port uint16) uint32 {
	const ownerPidConnections = 4
	buf := tcpTable(windows.AF_INET, ownerPidConnections)
	if buf == nil {
		return 0
	}
	// 줄마다 상태, 이쪽 주소, 이쪽 포트, 저쪽 주소, 저쪽 포트, 프로세스 번호
	for i, n := 1, int(buf[0]); n > 0 && i+6 <= len(buf); i, n = i+6, n-1 {
		if hostPort(buf[i+2]) == port && buf[i+1] == 0x0100007F {
			return buf[i+5]
		}
	}
	return 0
}

// evictPort: 그 포트를 열고 기다리는 다른 프로그램을 끈다. 끈 프로그램 이름들을 돌려준다.
// 서비스가 다시 켜지는 틈에 학생이 만든 프로그램이 포트를 먼저 차지하면, 화면 쪽 프로그램이 가짜 서비스와 이야기하게 되어서다.
func evictPort(port uint16) []string {
	const ownerPidListener = 3
	var killed []string
	// 줄의 칸 수, 포트 칸, 프로세스 번호 칸 (IPv6 줄은 주소가 길다)
	for _, t := range []struct {
		family         uintptr
		row, port, pid int
	}{{windows.AF_INET, 6, 2, 5}, {windows.AF_INET6, 14, 5, 13}} {
		buf := tcpTable(t.family, ownerPidListener)
		if buf == nil {
			continue
		}
		for i, n := 1, int(buf[0]); n > 0 && i+t.row <= len(buf); i, n = i+t.row, n-1 {
			pid := buf[i+t.pid]
			var sid uint32
			// 세션 0 은 윈도우 서비스들이다. 학생 프로그램은 거기서 돌 수 없다
			if hostPort(buf[i+t.port]) != port || pid == windows.GetCurrentProcessId() || windows.ProcessIdToSessionId(pid, &sid) != nil || sid == 0 {
				continue
			}
			exe := exeOfPid(pid)
			h, err := windows.OpenProcess(windows.PROCESS_TERMINATE, false, pid)
			if err != nil {
				continue
			}
			if windows.TerminateProcess(h, 1) == nil {
				killed = append(killed, exe)
			}
			windows.CloseHandle(h)
		}
	}
	return killed
}

const coreWindow = "Windows.UI.Core.CoreWindow"

// appPid: 창을 띄운 프로그램. 스토어 앱은 창틀이 모두 ApplicationFrameHost 것이라 그 안에 든 진짜 앱을 찾는다
func appPid(h windows.HWND) uint32 {
	if className(h) == "ApplicationFrameWindow" {
		c, _ := windows.UTF16PtrFromString(coreWindow)
		if in := call(pFindWindowExW, uintptr(h), 0, uintptr(unsafe.Pointer(c)), 0); in != 0 {
			return windowPid(windows.HWND(in))
		}
	}
	return windowPid(h)
}

func isIconic(h windows.HWND) bool { return call(pIsIconic, uintptr(h)) != 0 }

func isCloaked(h windows.HWND) bool {
	var v uint32
	if windows.DwmGetWindowAttribute(h, windows.DWMWA_CLOAKED, unsafe.Pointer(&v), 4) != nil {
		return false
	}
	return v != 0
}

func getLong(h windows.HWND, idx uintptr) uintptr { return call(pGetWindowLongPtrW, uintptr(h), idx) }
func setLong(h windows.HWND, idx, v uintptr) uintptr {
	return call(pSetWindowLongPtrW, uintptr(h), idx, v)
}

// idleSeconds: 마지막으로 키보드/마우스를 만진 뒤 지난 초
func idleSeconds() int {
	var lii struct{ Size, Time uint32 }
	lii.Size = 8
	if call(pGetLastInputInfo, uintptr(unsafe.Pointer(&lii))) == 0 {
		return 0
	}
	now := uint32(call(pGetTickCount))
	return int((now - lii.Time) / 1000)
}

func workArea() rect {
	var r rect
	call(pSystemParametersInfoW, spiGetWorkArea, 0, uintptr(unsafe.Pointer(&r)), 0)
	return r
}

func virtualScreen() rect {
	x := int32(call(pGetSystemMetrics, smXVirtual))
	y := int32(call(pGetSystemMetrics, smYVirtual))
	w := int32(call(pGetSystemMetrics, smCXVirtual))
	h := int32(call(pGetSystemMetrics, smCYVirtual))
	return rect{x, y, x + w, y + h}
}

func dpiScale(h windows.HWND) float64 {
	if pGetDpiForWindow.Find() != nil {
		return 1
	}
	d := call(pGetDpiForWindow, uintptr(h))
	if d == 0 {
		return 1
	}
	return float64(d) / 96
}

func setDpiAware() {
	if pSetProcessDpiAwarenessContext.Find() == nil {
		call(pSetProcessDpiAwarenessContext, ^uintptr(3)) // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4
	}
}

// battery: 배터리가 없으면 -1
func battery() (int, bool) {
	var s struct {
		ACLine, Flag, Percent, SaverOn byte
		LifeTime, FullLifeTime         uint32
	}
	if call(pGetSystemPowerStatus, uintptr(unsafe.Pointer(&s))) == 0 || s.Flag == 128 || s.Percent == 255 {
		return -1, false
	}
	return int(s.Percent), s.ACLine == 1
}

// safeMode: 윈도우를 안전 모드로 켰는지 (SM_CLEANBOOT)
func safeMode() bool { return call(pGetSystemMetrics, 67) != 0 }

// osName: "Windows 11 Home 24H2 (26100)"
func osName() string {
	v := windows.RtlGetVersion()
	name := "Windows 10"
	if v.MajorVersion == 10 && v.BuildNumber >= 22000 {
		name = "Windows 11"
	} else if v.MajorVersion != 10 {
		name = fmt.Sprintf("Windows %d.%d", v.MajorVersion, v.MinorVersion)
	}
	if k, err := registry.OpenKey(registry.LOCAL_MACHINE, `SOFTWARE\Microsoft\Windows NT\CurrentVersion`, registry.QUERY_VALUE); err == nil {
		defer k.Close()
		if ed, _, err := k.GetStringValue("EditionID"); err == nil {
			switch {
			case strings.HasPrefix(ed, "Core"):
				name += " Home"
			case strings.HasPrefix(ed, "Professional"):
				name += " Pro"
			case strings.HasPrefix(ed, "Education"):
				name += " Education"
			case ed != "":
				name += " " + ed
			}
		}
		if dv, _, err := k.GetStringValue("DisplayVersion"); err == nil && dv != "" {
			name += " " + dv
		}
	}
	return fmt.Sprintf("%s (%d)", name, v.BuildNumber)
}

func clipboardText() string {
	if call(pOpenClipboard, 0) == 0 {
		return ""
	}
	defer call(pCloseClipboard)
	h := call(pGetClipboardData, cfUnicodeText)
	if h == 0 {
		return ""
	}
	p := call(pGlobalLock, h)
	if p == 0 {
		return ""
	}
	defer call(pGlobalUnlock, h)
	// 윈도우가 준 메모리 주소 (Go 가 관리하는 메모리가 아니다)
	return windows.UTF16PtrToString(*(**uint16)(unsafe.Pointer(&p)))
}

const (
	mbOK            = 0x0
	mbOKCancel      = 0x1
	mbYesNo         = 0x4
	mbIconError     = 0x10
	mbIconQuestion  = 0x20
	mbIconWarning   = 0x30
	mbIconInfo      = 0x40
	mbTopmost       = 0x40000
	mbSetForeground = 0x10000
	idOK            = 1
	idYes           = 6
)

func msgBox(text string, flags uint32) int32 {
	t, _ := windows.UTF16PtrFromString(text)
	c, _ := windows.UTF16PtrFromString(serviceDisplay)
	r, _ := windows.MessageBox(0, t, c, flags|mbTopmost|mbSetForeground)
	return r
}

// attachConsole: 명령 프롬프트에서 selftest/version 을 부르면 그 창에 글을 쓴다 (출력을 파일로 돌렸으면 그대로 둔다)
func attachConsole() {
	if h, err := windows.GetStdHandle(windows.STD_OUTPUT_HANDLE); err == nil && h != 0 && h != windows.InvalidHandle {
		if t, err := windows.GetFileType(h); err == nil && t != windows.FILE_TYPE_UNKNOWN {
			return
		}
	}
	if call(pAttachConsole, ^uintptr(0)) == 0 { // ATTACH_PARENT_PROCESS
		return
	}
	if f, err := os.OpenFile("CONOUT$", os.O_WRONLY, 0); err == nil {
		os.Stdout = f
		os.Stderr = f
	}
}

func isElevated() bool { return windows.GetCurrentProcessToken().IsElevated() }

// runElevated: 관리자 권한으로 나를 다시 켠다 (UAC 창). 거절하면 에러.
func runElevated(args string) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	verb, _ := windows.UTF16PtrFromString("runas")
	file, _ := windows.UTF16PtrFromString(exe)
	a, _ := windows.UTF16PtrFromString(args)
	dir, _ := windows.UTF16PtrFromString(filepath.Dir(exe))
	return windows.ShellExecute(0, verb, file, a, dir, swShowNormal)
}

// isCancelled: UAC 창에서 「아니요」를 눌렀다
func isCancelled(err error) bool { return errors.Is(err, windows.ERROR_CANCELLED) }

func dataDir() string {
	pd := os.Getenv("ProgramData")
	if pd == "" {
		pd = `C:\ProgramData`
	}
	return filepath.Join(pd, "StudyMate")
}

func installDir() string {
	if p, err := windows.KnownFolderPath(windows.FOLDERID_ProgramFiles, 0); err == nil && p != "" {
		return filepath.Join(p, "StudyMate")
	}
	return `C:\Program Files\StudyMate`
}

func userDataDir() string {
	la := os.Getenv("LOCALAPPDATA")
	if la == "" {
		la = os.TempDir()
	}
	return filepath.Join(la, "StudyMate")
}

func hideConsoleAttr() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000} // CREATE_NO_WINDOW
}
