//go:build windows

package main

import (
	"encoding/json"
	"log"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unsafe"

	webview2 "github.com/jchv/go-webview2"
	"github.com/jchv/go-webview2/pkg/edge"
	"github.com/jchv/go-webview2/webviewloader"
	"golang.org/x/sys/windows"

	"studymate/pc/internal/guard"
	"studymate/pc/internal/model"
	"studymate/pc/internal/policy"
)

// agentUI: 잠금 화면/안내를 그리는 쪽. 보통은 WebView2, 없으면 간단한 GDI 화면.
type agentUI interface {
	HWND() windows.HWND
	Dispatch(func())
	Run()
	Render(mode string, st guard.AgentState) // UI 스레드에서만
	IsWeb() bool
}

func runAgent(args []string) int {
	runtime.LockOSThread()
	setDpiAware()
	setupLog(filepath.Join(userDataDir(), "agent.log"))
	noWebview := false
	for _, a := range args {
		if strings.TrimLeft(a, "-/") == "nowebview" {
			noWebview = true
		}
	}
	if !noWebview {
		if v, err := webviewloader.GetInstalledVersion(); err != nil || v == "" {
			log.Printf("WebView2 없음: %v", err)
			noWebview = true
		}
	}
	a := &agent{client: guard.NewClient(guard.APIAddr), kick: make(chan struct{}, 1)}
	var ui agentUI
	if !noWebview {
		if w := newWebUI(a.bindings()); w != nil {
			ui = w
		}
	}
	if ui == nil {
		ui = newGdiUI()
	}
	a.ui = ui
	log.Printf("화면 쪽 프로그램 시작 %s (webview=%v)", version, ui.IsWeb())
	go a.loop()
	ui.Run()
	return 0
}

type agent struct {
	ui     agentUI
	client *guard.Client
	kick   chan struct{}

	// UI 스레드에서만 만진다
	mode         string // "" | lock | notice
	noticeShown  int64
	noticeHideAt time.Time
}

func (a *agent) bindings() map[string]any {
	return map[string]any{
		"smPin": func(pin string) guard.Result {
			r, err := a.client.Pin(pin)
			if err != nil {
				return guard.Result{Message: "지킴이와 연결이 안 돼요. 잠시 뒤 다시 해 보세요."}
			}
			a.poke()
			return r
		},
		"smUnlockRequest": func(text string) guard.Result {
			r, err := a.client.UnlockRequest(text)
			if err != nil {
				return guard.Result{Message: "지킴이와 연결이 안 돼요. 잠시 뒤 다시 해 보세요."}
			}
			return r
		},
		"smHideNotice": func() {
			if a.mode == "notice" {
				a.mode = ""
				hideWindow(a.ui.HWND())
			}
		},
		"smClose": func() {},
	}
}

func (a *agent) poke() {
	select {
	case a.kick <- struct{}{}:
	default:
	}
}

// loop: 1초마다 서비스에서 상태를 받고, 창 정보를 보내고, 화면을 맞춘다
func (a *agent) loop() {
	self := windows.GetCurrentProcessId()
	var failSince time.Time
	for {
		st, err := a.client.State()
		if err != nil {
			if failSince.IsZero() {
				failSince = time.Now()
			}
			// 서비스가 없어졌다 (관리자가 멈추거나 지움): 화면을 내리고 끝낸다. 서비스가 다시 켜지면 다시 켜 준다.
			if time.Since(failSince) > 90*time.Second {
				log.Printf("서비스와 연결 안 됨: %v → 끝냄", err)
				os.Exit(0)
			}
			a.wait(2 * time.Second)
			continue
		}
		failSince = time.Time{}
		fg, wins := collectWindows(self)
		res, err := a.client.Report(guard.Report{Foreground: fg, Windows: wins, IdleSec: idleSeconds(), Webview: a.ui.IsWeb(), Version: version})
		if err == nil {
			for _, h := range res.Minimize {
				call(pShowWindowAsync, uintptr(h), swMinimize)
			}
		}
		if st.Locked {
			// 잠겨 있으면 다른 창은 전부 내린다
			for _, w := range wins {
				call(pShowWindowAsync, uintptr(w.Hwnd), swMinimize)
			}
		}
		if st.Watch {
			backToDefaultDesktop()
		}
		a.ui.Dispatch(func() { a.apply(st) })
		a.wait(time.Second)
	}
}

func (a *agent) wait(d time.Duration) {
	select {
	case <-time.After(d):
	case <-a.kick:
	}
}

// apply: UI 스레드에서
func (a *agent) apply(st guard.AgentState) {
	h := a.ui.HWND()
	now := time.Now()
	if u, ok := a.ui.(*webUI); ok {
		u.ping()
	}
	if !st.Locked {
		uncover()
	}
	switch {
	case st.Locked:
		blockMinimize.Store(true)
		coverOthers(h, virtualScreen())
		a.ui.Render("lock", st)
		if a.mode != "lock" {
			a.mode = "lock"
			showLock(h)
		}
		keepLockOnTop(h)
	case st.Notice != nil && st.Notice.ID != a.noticeShown && st.Now-st.Notice.At < 120_000:
		blockMinimize.Store(false)
		a.noticeShown = st.Notice.ID
		a.mode = "notice"
		d := 10 * time.Second
		switch st.Notice.Kind {
		case "block":
			d = 6 * time.Second
		case "warn":
			d = 20 * time.Second // 경고: 화면 가운데에 크게, 누를 때까지 (최대 20초)
		}
		a.noticeHideAt = now.Add(d)
		a.ui.Render("notice", st)
		if st.Notice.Kind == "warn" {
			showWarning(h)
		} else {
			showNotice(h)
		}
	case a.mode == "notice" && now.Before(a.noticeHideAt):
	default:
		blockMinimize.Store(false)
		if a.mode != "" {
			a.mode = ""
			hideWindow(h)
		}
	}
}

// backToDefaultDesktop: 다른 데스크톱(Sysinternals Desktops 같은 도구로 만든 것)에서는 잠금 화면도 안 보이고 창도 셀 수 없다. 원래 데스크톱으로 데려온다.
// 윈도우의 「가상 데스크톱」은 모두 같은 데스크톱이라 상관없다. 관리자 승인 창과 로그인 화면(Winlogon)은 열리지 않아서 그냥 지나간다
func backToDefaultDesktop() {
	in := call(pOpenInputDesktop, 0, 0, desktopReadObjects)
	if in == 0 {
		return
	}
	defer call(pCloseDesktop, in)
	name := make([]uint16, 128)
	if call(pGetUserObjectInformationW, in, uoiName, uintptr(unsafe.Pointer(&name[0])), uintptr(len(name)*2), 0) == 0 {
		return
	}
	if n := windows.UTF16ToString(name); strings.EqualFold(n, "Default") || strings.EqualFold(n, "Screen-saver") {
		return
	} else {
		log.Printf("다른 데스크톱(%s)에서 데려옴", n)
	}
	def, _ := windows.UTF16PtrFromString("Default")
	if d := call(pOpenDesktopW, uintptr(unsafe.Pointer(def)), 0, 0, desktopSwitchDesktop); d != 0 {
		call(pSwitchDesktop, d)
		call(pCloseDesktop, d)
	}
}

// ---------------------------------------------------------------- 창 정보 모으기

var (
	enumMu   sync.Mutex
	enumList []windows.HWND
	enumCb   = windows.NewCallback(func(h windows.HWND, _ uintptr) uintptr {
		enumList = append(enumList, h)
		return 1
	})
)

func topWindows() []windows.HWND {
	enumMu.Lock()
	defer enumMu.Unlock()
	enumList = enumList[:0]
	_ = windows.EnumWindows(enumCb, nil)
	return append([]windows.HWND(nil), enumList...)
}

// 작업 표시줄, 바탕 화면, 시작 메뉴 같은 것: 내리지도 세지도 않는다
var shellClasses = map[string]bool{
	"Shell_TrayWnd": true, "Shell_SecondaryTrayWnd": true, "Progman": true, "WorkerW": true,
	"NotifyIconOverflowWindow": true, "XamlExplorerHostIslandWindow": true,
	"TopLevelWindowForOverflowXamlIsland": true, "ForegroundStaging": true, "MultitaskingViewFrame": true,
	"Shell_InputSwitchTopLevelWindow": true, "TaskListThumbnailWnd": true,
}

func windowInfo(h windows.HWND, exe, title string) guard.WindowInfo {
	w := guard.WindowInfo{Hwnd: uint64(h), Exe: exe, Title: title}
	// 진짜 PIP 창은 늘 맨 위에 떠 있다. 여느 창에 「PIP 모드」라는 이름만 붙인 것은 아니다
	if policy.IsPip(exe, title) && getLong(h, gwlExStyle)&wsExTopmost != 0 {
		return w
	}
	w.Named = policy.NamedWindow(exe, title, func() string { return windowAppID(h) })
	return w
}

// collectWindows: 맨 앞 창과 화면에 보이는 창들 (내 창, 작업 표시줄 등은 빼고)
func collectWindows(self uint32) (*guard.WindowInfo, []guard.WindowInfo) {
	exes := map[uint32]string{}
	exe := func(pid uint32) string {
		if e, ok := exes[pid]; ok {
			return e
		}
		path := exePathOfPid(pid)
		e := guard.JudgedExe(path, originalName(path), path == ownExePath() || underSystemDirs(path))
		exes[pid] = e
		return e
	}
	shell := func(h windows.HWND) bool {
		c := className(h)
		if c != coreWindow {
			return shellClasses[c]
		}
		// 게임 바에 붙이는 위젯(브라우저 등)도 시작 메뉴와 같은 종류의 창이라, 윈도우 폴더에 있는 것만 셸로 친다
		p := exePathOfPid(windowPid(h))
		return p == "" || strings.HasPrefix(p, windowsDir())
	}
	list := []guard.WindowInfo{}
	for _, h := range topWindows() {
		if !windows.IsWindowVisible(h) || isIconic(h) || isCloaked(h) || call(pGetWindow, uintptr(h), gwOwner) != 0 {
			continue
		}
		ex := getLong(h, gwlExStyle)
		if ex&wsExToolWindow != 0 && ex&wsExAppWindow == 0 {
			continue
		}
		pid := appPid(h)
		if pid == self || shell(h) {
			continue
		}
		title := windowText(h)
		if title == "" {
			continue
		}
		list = append(list, windowInfo(h, exe(pid), title))
		if len(list) >= 60 {
			break
		}
	}
	var fg *guard.WindowInfo
	if h := windows.GetForegroundWindow(); h != 0 {
		if pid := appPid(h); pid != self && !shell(h) {
			w := windowInfo(h, exe(pid), windowText(h))
			fg = &w
		}
	}
	return fg, list
}

// ---------------------------------------------------------------- 창 모양 바꾸기 (UI 스레드에서)

var (
	origWndProc   uintptr
	allowClose    atomic.Bool
	blockMinimize atomic.Bool
	subclassCb    = windows.NewCallback(subclassProc)
)

// subclass: Alt+F4 같은 걸로 못 닫게 한다. 로그아웃/종료 때는 스스로 끝낸다 (서비스가 강제 종료와 구별한다).
func subclass(h windows.HWND) {
	origWndProc = setLong(h, gwlpWndProc, subclassCb)
}

func subclassProc(hwnd, msg, wp, lp uintptr) uintptr {
	switch msg {
	case wmClose:
		if !allowClose.Load() {
			return 0
		}
	case wmSysCommand:
		switch wp & 0xFFF0 {
		case scClose:
			if !allowClose.Load() {
				return 0
			}
		case scMinimize:
			if blockMinimize.Load() {
				return 0
			}
		}
	case wmQueryEndSession:
		return 1
	case wmEndSession:
		if wp != 0 {
			os.Exit(0)
		}
		return 0
	}
	return call(pCallWindowProcW, origWndProc, hwnd, msg, wp, lp)
}

func setPos(h windows.HWND, after uintptr, r rect, flags uintptr) {
	call(pSetWindowPos, uintptr(h), after, uintptr(r.Left), uintptr(r.Top), uintptr(r.Right-r.Left), uintptr(r.Bottom-r.Top), flags)
}

func primaryScreen() rect {
	return rect{0, 0, int32(call(pGetSystemMetrics, 0)), int32(call(pGetSystemMetrics, 1))}
}

func showLock(h windows.HWND) {
	setLong(h, gwlStyle, wsPopup|wsVisible)
	setLong(h, gwlExStyle, wsExTopmost|wsExToolWindow)
	call(pSetWindowDisplayAffinity, uintptr(h), 1) // WDA_MONITOR: 화면 녹화로 보호자가 누르는 PIN 을 알아내지 못하게 (녹화에는 까맣게 나온다)
	setPos(h, hwndTopmost, primaryScreen(), swpFrameChanged|swpShowWindow)
	forceForeground(h)
}

// keepLockOnTop: 1초마다. 모니터를 옮기거나 다른 창이 앞에 와도 다시 덮는다.
func keepLockOnTop(h windows.HWND) {
	setPos(h, hwndTopmost, primaryScreen(), swpShowWindow|swpNoActivate)
	fg := windows.GetForegroundWindow()
	if fg == h {
		return
	}
	// 시작 메뉴와 검색창은 잠금 화면보다 위에 뜨고 앞자리를 내주지 않는다. 사람이 닫듯이 Esc 로 닫는다
	if className(fg) == coreWindow {
		call(pKeybdEvent, vkEscape, 0, 0, 0)
		call(pKeybdEvent, vkEscape, 0, keyUp, 0)
	}
	forceForeground(h)
}

var cover uintptr // 검은 창

// coverOthers: 잠금 화면은 주 모니터에만 뜬다. 다른 모니터는 그 뒤에 깐 검은 창으로 덮는다
func coverOthers(lock windows.HWND, all rect) {
	if all == primaryScreen() {
		uncover()
		return
	}
	if cover == 0 {
		static, _ := windows.UTF16PtrFromString("Static")
		cover = call(pCreateWindowExW, wsExTopmost|wsExToolWindow|wsExNoActivate, uintptr(unsafe.Pointer(static)), 0, wsPopup|ssBlackRect|ssNotify, 0, 0, 0, 0, 0, 0, 0, 0)
	}
	setPos(windows.HWND(cover), uintptr(lock), all, swpShowWindow|swpNoActivate)
}

func uncover() {
	if cover != 0 {
		call(pDestroyWindow, cover)
		cover = 0
	}
}

func showNotice(h windows.HWND) {
	s := dpiScale(h)
	w, ht, m := int32(420*s), int32(150*s), int32(16*s)
	wa := workArea()
	r := rect{wa.Right - w - m, wa.Bottom - ht - m, wa.Right - m, wa.Bottom - m}
	setLong(h, gwlStyle, wsPopup)
	setLong(h, gwlExStyle, wsExTopmost|wsExToolWindow|wsExNoActivate)
	setPos(h, hwndTopmost, r, swpNoActivate|swpFrameChanged|swpShowWindow)
}

// showWarning: 집중 시간 오락 경고. 화면 가운데에 크게 띄우고 앞으로 가져온다 (잠금은 아님: 닫을 수 있다)
func showWarning(h windows.HWND) {
	s := dpiScale(h)
	w, ht := int32(560*s), int32(300*s)
	wa := workArea()
	x, y := wa.Left+(wa.Right-wa.Left-w)/2, wa.Top+(wa.Bottom-wa.Top-ht)/2
	setLong(h, gwlStyle, wsPopup)
	setLong(h, gwlExStyle, wsExTopmost|wsExToolWindow)
	setPos(h, hwndTopmost, rect{x, y, x + w, y + ht}, swpFrameChanged|swpShowWindow)
	forceForeground(h)
}

func hideWindow(h windows.HWND) { call(pShowWindow, uintptr(h), swHide) }

// forceForeground: 다른 프로그램이 앞에 있어도 잠금 화면을 맨 앞으로 (키보드 입력이 오게)
func forceForeground(h windows.HWND) {
	fg := windows.GetForegroundWindow()
	if fg == h {
		return
	}
	my := windows.GetCurrentThreadId()
	var other uint32
	if fg != 0 {
		other, _ = windows.GetWindowThreadProcessId(fg, nil)
	}
	if other != 0 && other != my {
		call(pAttachThreadInput, uintptr(my), uintptr(other), 1)
		defer call(pAttachThreadInput, uintptr(my), uintptr(other), 0)
	}
	call(pShowWindow, uintptr(h), swShow)
	call(pBringWindowToTop, uintptr(h))
	// 윈도우는 마지막 입력을 받은 프로그램만 앞으로 나오게 한다. 제자리에서 마우스를 움직인 셈 친다 (아니면 새로 연 창이 몇 초씩 앞에 남는다)
	call(pMouseEvent, mouseMove, 0, 0, 0, 0)
	call(pSetForegroundWindow, uintptr(h))
}

// ---------------------------------------------------------------- WebView2 화면

type webUI struct {
	w        webview2.WebView
	hwnd     windows.HWND
	loaded   bool
	ticks    int // 1초에 하나씩
	unheard  int // 대답 없는 확인 횟수
	pending  string
	onLoaded func()
}

// WebView2 가 있는지 보기 전에
func init() {
	dropWebviewEnv()
	// go-webview2 는 WebView2Loader.dll 을 PATH 에서 먼저 찾는다. 학생이 계정 PATH 에 넣어 둔 가짜를 불러오지 않게 시스템 폴더만 본다
	if err := windows.SetDefaultDllDirectories(windows.LOAD_LIBRARY_SEARCH_SYSTEM32); err != nil {
		log.Printf("DLL 찾는 곳을 못 정함: %v", err)
	}
}

// dropWebviewEnv: 학생이 계정 환경 변수(setx)로 WebView2 를 바꾸지 못하게 한다. 디버그 포트를 열면 보호자가 치는 PIN 을 엿볼 수 있고,
// 브라우저 폴더를 바꾸면 우리 프로그램 안에서 학생 코드가 돈다
func dropWebviewEnv() {
	for _, e := range os.Environ() {
		if k, _, _ := strings.Cut(e, "="); strings.HasPrefix(strings.ToUpper(k), "WEBVIEW2_") {
			_ = os.Unsetenv(k)
		}
	}
}

func newWebUI(bind map[string]any) *webUI {
	w := webview2.NewWithOptions(webview2.WebViewOptions{
		AutoFocus:     true,
		DataPath:      filepath.Join(userDataDir(), "WebView2"),
		WindowOptions: webview2.WindowOptions{Title: serviceDisplay, Width: 1, Height: 1},
	})
	if w == nil {
		return nil
	}
	u := &webUI{w: w, hwnd: windows.HWND(uintptr(w.Window()))}
	hideWindow(u.hwnd)
	subclass(u.hwnd)
	noBrowserKeys(w)
	for name, f := range bind {
		_ = w.Bind(name, f)
	}
	_ = w.Bind("smLoaded", func() {
		u.loaded = true
		if u.onLoaded != nil {
			u.onLoaded()
		}
		if u.pending != "" {
			w.Eval(u.pending)
			u.pending = ""
		}
	})
	_ = w.Bind("smAlive", func() { u.unheard = 0 })
	w.SetHtml(uiHTML)
	return u
}

// noBrowserKeys: 브라우저 단축키(내려받기, 찾기, Shift+Esc 작업 관리자 등)를 끈다. ui.html 에서도 막지만 그쪽은 화면이 멈추면 듣지 못한다.
// go-webview2 가 설정을 내주지 않아서 안쪽 것을 꺼내 쓴다
func noBrowserKeys(w webview2.WebView) {
	f := reflect.ValueOf(w).Elem().FieldByName("browser")
	if !f.IsValid() {
		log.Print("브라우저 단축키를 못 끔: go-webview2 가 바뀜")
		return
	}
	c, ok := reflect.NewAt(f.Type(), f.Addr().UnsafePointer()).Elem().Interface().(*edge.Chromium)
	if !ok {
		log.Print("브라우저 단축키를 못 끔: go-webview2 가 바뀜")
		return
	}
	set, err := c.GetSettings()
	if err == nil {
		err = set.PutAreBrowserAcceleratorKeysEnabled(false)
	}
	if err != nil {
		log.Printf("브라우저 단축키를 못 끔: %v", err)
	}
}

// ping: WebView2 는 따로 도는 프로그램이라 그것만 꺼지면 잠금 화면이 빈 화면으로 남는다. 10초마다 물어봐서 1분 동안 대답이 없으면 끝낸다 (서비스가 다시 켠다)
func (u *webUI) ping() {
	if u.ticks++; u.ticks%10 != 0 {
		return
	}
	if u.unheard++; u.unheard > 6 {
		log.Print("WebView2 가 대답하지 않음 → 끝냄")
		os.Exit(exitBlank)
	}
	if u.loaded {
		u.w.Eval("smAlive()")
	}
}

func (u *webUI) HWND() windows.HWND { return u.hwnd }
func (u *webUI) Dispatch(f func())  { u.w.Dispatch(f) }
func (u *webUI) Run()               { u.w.Run() }
func (u *webUI) IsWeb() bool        { return true }

func (u *webUI) eval(js string) {
	if !u.loaded {
		u.pending = js
		return
	}
	u.w.Eval(js)
}

func (u *webUI) Render(mode string, st guard.AgentState) {
	b, _ := json.Marshal(st)
	u.eval("sm.render(" + string(b) + ");sm.show(" + jsonString(mode) + ")")
}

func jsonString(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}

// ---------------------------------------------------------------- WebView2 가 없을 때: 글자만 있는 화면

type wndClassEx struct {
	Size, Style        uint32
	WndProc            uintptr
	ClsExtra, WndExtra int32
	Instance, Icon     windows.Handle
	Cursor, Background windows.Handle
	MenuName           *uint16
	ClassName          *uint16
	IconSm             windows.Handle
}

type winMsg struct {
	Hwnd    windows.HWND
	Message uint32
	WParam  uintptr
	LParam  uintptr
	Time    uint32
	Pt      struct{ X, Y int32 }
	Private uint32
}

type gdiUI struct {
	hwnd  windows.HWND
	tid   uint32
	mu    sync.Mutex
	queue []func()
	mode  string
	title string
	body  string
	fonts [4]uintptr // 큰 제목, 본문, 안내 제목, 안내 본문
}

var theGdi *gdiUI

func newGdiUI() *gdiUI {
	g := &gdiUI{tid: windows.GetCurrentThreadId()}
	theGdi = g
	var inst windows.Handle
	_ = windows.GetModuleHandleEx(0, nil, &inst)
	cls, _ := windows.UTF16PtrFromString("StudyMateFallback")
	wc := wndClassEx{WndProc: windows.NewCallback(gdiProc), Instance: inst, ClassName: cls,
		Cursor: windows.Handle(call(pLoadCursorW, 0, 32512))}
	wc.Size = uint32(unsafe.Sizeof(wc))
	call(pRegisterClassExW, uintptr(unsafe.Pointer(&wc)))
	title, _ := windows.UTF16PtrFromString(serviceDisplay)
	g.hwnd = windows.HWND(call(pCreateWindowExW, wsExToolWindow, uintptr(unsafe.Pointer(cls)), uintptr(unsafe.Pointer(title)), wsPopup, 0, 0, 1, 1, 0, 0, uintptr(inst), 0))
	s := dpiScale(g.hwnd)
	face, _ := windows.UTF16PtrFromString("Malgun Gothic")
	for i, f := range []struct{ size, weight int }{{52, 800}, {24, 400}, {20, 700}, {16, 400}} {
		g.fonts[i] = call(pCreateFontW, uintptr(-int(float64(f.size)*s)), 0, 0, 0, uintptr(f.weight), 0, 0, 0, 1, 0, 0, 5, 0, uintptr(unsafe.Pointer(face)))
	}
	return g
}

func (g *gdiUI) HWND() windows.HWND { return g.hwnd }
func (g *gdiUI) IsWeb() bool        { return false }

func (g *gdiUI) Dispatch(f func()) {
	g.mu.Lock()
	g.queue = append(g.queue, f)
	g.mu.Unlock()
	call(pPostThreadMessageW, uintptr(g.tid), wmApp, 0, 0)
}

func (g *gdiUI) Run() {
	var m winMsg
	for {
		r := call(pGetMessageW, uintptr(unsafe.Pointer(&m)), 0, 0, 0)
		if int32(r) <= 0 {
			return
		}
		if m.Hwnd == 0 && m.Message == wmApp {
			g.mu.Lock()
			q := g.queue
			g.queue = nil
			g.mu.Unlock()
			for _, f := range q {
				f()
			}
			continue
		}
		call(pTranslateMessage, uintptr(unsafe.Pointer(&m)))
		call(pDispatchMessageW, uintptr(unsafe.Pointer(&m)))
	}
}

func (g *gdiUI) Render(mode string, st guard.AgentState) {
	title, body := g.title, g.body
	switch mode {
	case "lock":
		title = "잠겼어요"
		lines := []string{}
		for _, r := range st.Reasons {
			lines = append(lines, "· "+r.Text)
		}
		mgr := st.ManagerName
		if mgr == "" {
			mgr = "선생님"
		}
		lines = append(lines, "", "태블릿 스터디메이트에서 인증하거나 "+model.Josa(mgr, "이", "가")+" 풀어 주면 자동으로 풀려요.",
			"", "(이 PC에 Microsoft Edge WebView2 가 없어서 간단한 화면이에요. 설치하면 보호자 PIN 으로도 풀 수 있어요.)")
		body = strings.Join(lines, "\n")
	case "notice":
		if st.Notice != nil {
			title, body = st.Notice.Title, st.Notice.Text
		}
	}
	if mode == g.mode && title == g.title && body == g.body {
		return
	}
	g.mode, g.title, g.body = mode, title, body
	call(pInvalidateRect, uintptr(g.hwnd), 0, 1)
}

func gdiProc(hwnd, msg, wp, lp uintptr) uintptr {
	switch msg {
	case wmPaint:
		if theGdi != nil {
			theGdi.paint(windows.HWND(hwnd))
			return 0
		}
	case wmEraseBkgnd:
		return 1
	case wmClose:
		return 0
	case wmSysCommand:
		if wp&0xFFF0 == scClose || (wp&0xFFF0 == scMinimize && blockMinimize.Load()) {
			return 0
		}
	case wmQueryEndSession:
		return 1
	case wmEndSession:
		if wp != 0 {
			os.Exit(0)
		}
		return 0
	}
	return call(pDefWindowProcW, hwnd, msg, wp, lp)
}

func (g *gdiUI) paint(h windows.HWND) {
	var ps [72]byte // PAINTSTRUCT
	hdc := call(pBeginPaint, uintptr(h), uintptr(unsafe.Pointer(&ps[0])))
	defer call(pEndPaint, uintptr(h), uintptr(unsafe.Pointer(&ps[0])))
	var rc rect
	call(pGetClientRect, uintptr(h), uintptr(unsafe.Pointer(&rc)))
	lock := g.mode == "lock"
	bg, fg := uintptr(0xF5F0FF), uintptr(0x40231D) // BGR
	if lock {
		bg, fg = 0x30120D, 0xFFFFFF
	}
	brush := call(pCreateSolidBrush, bg)
	call(pFillRect, hdc, uintptr(unsafe.Pointer(&rc)), brush)
	call(pDeleteObject, brush)
	call(pSetBkMode, hdc, 1) // TRANSPARENT
	call(pSetTextColor, hdc, fg)
	const dtCenter, dtWordBreak, dtNoPrefix = 0x1, 0x10, 0x800
	draw := func(font uintptr, s string, r rect, flags uintptr) {
		call(pSelectObject, hdc, font)
		t, _ := windows.UTF16FromString(s)
		call(pDrawTextW, hdc, uintptr(unsafe.Pointer(&t[0])), ^uintptr(0), uintptr(unsafe.Pointer(&r)), flags|dtWordBreak|dtNoPrefix)
	}
	w, ht := rc.Right-rc.Left, rc.Bottom-rc.Top
	if lock {
		pad := w / 8
		draw(g.fonts[0], g.title, rect{pad, ht / 4, w - pad, ht/4 + ht/8}, dtCenter)
		draw(g.fonts[1], g.body, rect{pad, ht/4 + ht/8 + 20, w - pad, ht - 40}, dtCenter)
		return
	}
	pad := w / 20
	draw(g.fonts[2], g.title, rect{pad, ht / 8, w - pad, ht/8 + ht/3}, 0)
	draw(g.fonts[3], g.body, rect{pad, ht/8 + ht/3, w - pad, ht - ht/10}, 0)
}
