//go:build windows

package main

import (
	"context"
	"fmt"
	"log"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc"

	"studymate/pc/internal/guard"
)

// exitFrozen: 멈춰 있어서 서비스가 끔
const exitFrozen = 4

// exitBlank: WebView2 가 꺼졌거나 멈춰서 화면이 비어 있다
const exitBlank = 5

type agentProc struct {
	h          windows.Handle
	pid        uint32
	session    uint32
	user       string
	started    time.Time
	reportMark int64
	silence    guard.Silence
}

type service struct {
	g        *guard.Guard
	plat     *winPlatform
	wake     chan struct{}
	stopping atomic.Bool

	mu           sync.Mutex
	agents       map[uint32]*agentProc
	quickCrashes map[uint32]int
	nextSpawn    map[uint32]time.Time
	logoffAt     time.Time
	restart      chan struct{}
}

func runService() int {
	isSvc, err := svc.IsWindowsService()
	if err != nil || !isSvc {
		msgBox("이 명령은 윈도우 서비스로만 실행돼요. 설치하려면 그냥 StudyMatePC.exe 를 더블클릭하세요.", mbIconInfo)
		return 2
	}
	setupLog(filepath.Join(dataDir(), "service.log"))
	log.Printf("서비스 시작 %s", version)
	if err := svc.Run(serviceName, &service{}); err != nil {
		log.Printf("서비스 실패: %v", err)
		return 1
	}
	return 0
}

// start: 보통으로 켰을 때 하는 일들
func (s *service) start(ctx context.Context, wg *sync.WaitGroup) {
	wg.Add(4)
	go func() { defer wg.Done(); s.updater(ctx) }()
	go func() { defer wg.Done(); s.g.Run(ctx) }()
	go func() {
		defer wg.Done()
		for ctx.Err() == nil {
			if err := s.g.Serve(ctx, guard.APIAddr, s.ours); err != nil {
				log.Printf("API 열기 실패: %v", err)
				if exes := evictPort(guard.APIPort); len(exes) > 0 {
					log.Printf("API 포트를 차지한 프로그램을 끔: %v", exes)
					s.g.OnPortTaken(strings.Join(exes, ", "))
					continue
				}
			}
			select {
			case <-ctx.Done():
			case <-time.After(5 * time.Second):
			}
		}
	}()
	go func() { defer wg.Done(); s.supervise(ctx) }()
}

func (s *service) Execute(_ []string, r <-chan svc.ChangeRequest, st chan<- svc.Status) (bool, uint32) {
	st <- svc.Status{State: svc.StartPending}
	dir := dataDir()
	_ = os.MkdirAll(dir, 0o700)
	cleanupOldExe()
	s.plat = &winPlatform{}
	s.g = guard.New(dir, s.plat)
	s.wake = make(chan struct{}, 1)
	s.agents = map[uint32]*agentProc{}
	s.quickCrashes = map[uint32]int{}
	s.nextSpawn = map[uint32]time.Time{}
	s.restart = make(chan struct{}, 1)

	ctx, cancel := context.WithCancel(context.Background())
	var wg sync.WaitGroup
	if safeMode() {
		wg.Go(func() { s.g.OnSafeMode(ctx) })
	} else {
		if s.g.State().Paired {
			registerSafeMode()
		}
		s.start(ctx, &wg)
	}

	st <- svc.Status{State: svc.Running, Accepts: svc.AcceptStop | svc.AcceptShutdown | svc.AcceptSessionChange}
	for {
		var c svc.ChangeRequest
		select {
		case cr, ok := <-r:
			if !ok {
				cancel()
				return false, 0
			}
			c = cr
		case <-s.restart:
			// 새 버전으로 바꿔 끼웠다: 실패 코드로 끝내면 윈도우가 복구 설정대로 새 파일로 다시 켠다
			s.stopping.Store(true)
			st <- svc.Status{State: svc.StopPending, WaitHint: 10000}
			s.g.OnServiceStopping(context.Background(), false)
			cancel()
			s.stopAgents()
			done := make(chan struct{})
			go func() { wg.Wait(); close(done) }()
			select {
			case <-done:
			case <-time.After(5 * time.Second):
			}
			return false, 1
		}
		switch c.Cmd {
		case svc.Interrogate:
			st <- c.CurrentStatus
		case svc.SessionChange:
			switch c.EventType {
			case windows.WTS_SESSION_LOGOFF:
				s.mu.Lock()
				s.logoffAt = time.Now()
				s.mu.Unlock()
			case windows.WTS_SESSION_LOGON, windows.WTS_SESSION_UNLOCK, windows.WTS_CONSOLE_CONNECT, windows.WTS_REMOTE_CONNECT:
				s.poke()
			}
		case svc.Stop, svc.Shutdown:
			shutdown := c.Cmd == svc.Shutdown
			s.stopping.Store(true)
			st <- svc.Status{State: svc.StopPending, WaitHint: 10000}
			log.Printf("서비스 멈춤 (shutdown=%v)", shutdown)
			s.g.OnServiceStopping(context.Background(), shutdown)
			cancel()
			if !shutdown {
				s.stopAgents()
			}
			done := make(chan struct{})
			go func() { wg.Wait(); close(done) }()
			select {
			case <-done:
			case <-time.After(5 * time.Second):
			}
			return false, 0
		}
	}
}

// ours: 이 서비스가 켠 화면 쪽 프로그램이 건 연결인지. 학생이 우리 실행 파일을 따로 켜서 속을 고쳐도 가짜 보고를 보낼 수 없다.
// 연결 정보가 없으면(selftest-service) 켜 둔 것도 없으니 실행 파일만 본다
func (s *service) ours(a net.Addr) bool {
	pid := ourPid(a)
	if pid == 0 || !s.g.Config().Paired() {
		return pid != 0
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, p := range s.agents {
		if p.pid == pid {
			return true
		}
	}
	return false
}

func (s *service) poke() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

// supervise: 로그인한 화면마다 화면 쪽 프로그램을 켜 두고, 누가 끄면 다시 켜고 선생님에게 알린다
func (s *service) supervise(ctx context.Context) {
	t := time.NewTicker(2 * time.Second)
	defer t.Stop()
	for {
		s.superviseOnce()
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		case <-s.wake:
		}
	}
}

func (s *service) superviseOnce() {
	if s.stopping.Load() {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	for sid, a := range s.agents {
		ev, _ := windows.WaitForSingleObject(a.h, 0)
		if ev != windows.WAIT_OBJECT_0 {
			continue
		}
		var code uint32
		_ = windows.GetExitCodeProcess(a.h, &code)
		windows.CloseHandle(a.h)
		delete(s.agents, sid)
		ran := now.Sub(a.started)
		reported := s.g.LastReportAt() > a.reportMark
		switch {
		case s.stopping.Load() || now.Sub(s.logoffAt) < 30*time.Second:
		case code == 0:
			// 로그아웃·종료 때와 서비스에 90초 동안 못 닿았을 때 스스로 0 으로 끝난다. 그것도 아닌데 0 이면 누가 그 값으로 끈 것이다
			if now.UnixMilli()-s.g.LastReportAt() < 60_000 {
				time.AfterFunc(30*time.Second, func() {
					if !s.stopping.Load() && userLoggedOn(sid) {
						s.g.OnAgentKilled(a.user, "")
					}
				})
			}
		case code == exitBlank:
			log.Printf("WebView2 가 꺼져서 다시 켬 (세션 %d)", sid)
			go s.g.OnAgentKilled(a.user, "blank")
			// 5분 안에 두 번이면 WebView2 없이 켠다. 그 화면은 따로 꺼질 것이 없다
			if ran < 5*time.Minute {
				s.quickCrashes[sid]++
			} else {
				s.quickCrashes[sid] = 0
			}
		case !reported && (ran < 20*time.Second || code == exitFrozen):
			// 켜자마자 죽음: 화면 구성 요소(WebView2) 문제일 수 있다
			s.quickCrashes[sid]++
			n := s.quickCrashes[sid]
			log.Printf("화면 쪽 프로그램이 바로 꺼짐 (세션 %d, 코드 %d, %d번째)", sid, code, n)
			s.nextSpawn[sid] = now.Add(time.Duration(min(n*5, 60)) * time.Second)
			// 두 번 죽으면 WebView2 없이 켜는데 그것도 바로 꺼지면 누가 켜질 때마다 끄고 있을 가능성이 크다
			if n > 2 {
				go s.g.OnAgentKilled(a.user, "loop")
			}
		default:
			if userLoggedOn(sid) {
				log.Printf("화면 쪽 프로그램이 강제로 꺼짐 (세션 %d, %s, 코드 %d)", sid, a.user, code)
				why := ""
				if code == exitFrozen {
					why = "frozen"
				}
				go s.g.OnAgentKilled(a.user, why)
			}
		}
		if ran > time.Minute && code != exitBlank {
			s.quickCrashes[sid] = 0
		}
	}

	sid, ok := activeSessionID()
	running := ok && s.agents[sid] != nil
	if running && s.agents[sid].silence.Stuck(s.g.LastReportAt()) {
		log.Printf("화면 쪽 프로그램이 멈춰 있어서 다시 켬 (세션 %d)", sid)
		_ = windows.TerminateProcess(s.agents[sid].h, exitFrozen) // 다음 번에 꺼진 걸 보고 다시 켠다
	}
	if !ok || !s.g.Config().Paired() || running || now.Before(s.nextSpawn[sid]) {
		s.g.SetAgentRunning(running)
		return
	}
	if _, known := s.nextSpawn[sid]; !known {
		s.nextSpawn[sid] = now
		killStrayAgents(sid)
	}
	noWebview := s.quickCrashes[sid] >= 2
	a, err := s.spawnAgent(sid, noWebview)
	if err != nil {
		log.Printf("화면 쪽 프로그램 켜기 실패 (세션 %d): %v", sid, err)
		s.nextSpawn[sid] = now.Add(10 * time.Second)
		s.g.SetAgentRunning(false)
		return
	}
	s.agents[sid] = a
	s.g.SetAgentRunning(true)
}

// killStrayAgents: 서비스가 다시 켜지기 전부터 그 세션에서 돌던 화면 쪽 프로그램을 끈다 (둘이 뜨지 않게)
func killStrayAgents(sid uint32) {
	snap, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return
	}
	defer windows.CloseHandle(snap)
	var pe windows.ProcessEntry32
	pe.Size = uint32(unsafe.Sizeof(pe))
	for err = windows.Process32First(snap, &pe); err == nil; err = windows.Process32Next(snap, &pe) {
		var ps uint32
		// 이름만 같은 다른 프로그램은 건드리지 않게 경로까지 본다
		if pe.ProcessID == windows.GetCurrentProcessId() || windows.ProcessIdToSessionId(pe.ProcessID, &ps) != nil || ps != sid || exePathOfPid(pe.ProcessID) != ownExePath() {
			continue
		}
		if h, err := windows.OpenProcess(windows.PROCESS_TERMINATE, false, pe.ProcessID); err == nil {
			log.Printf("먼저 돌던 화면 쪽 프로그램을 끔 (세션 %d, pid %d)", sid, pe.ProcessID)
			_ = windows.TerminateProcess(h, 0)
			windows.CloseHandle(h)
		}
	}
}

func userLoggedOn(sid uint32) bool {
	var t windows.Token
	if windows.WTSQueryUserToken(sid, &t) != nil {
		return false
	}
	t.Close()
	return true
}

// spawnAgent: 서비스(SYSTEM)에서 로그인한 사람의 화면에 프로그램을 켠다
func (s *service) spawnAgent(sid uint32, noWebview bool) (*agentProc, error) {
	var tok windows.Token
	if err := windows.WTSQueryUserToken(sid, &tok); err != nil {
		return nil, fmt.Errorf("사용자 토큰: %w", err)
	}
	defer tok.Close()
	if zzOn("limited") {
		tok = zzLimited(tok)
	}
	if t, err := raised(tok); err != nil {
		log.Printf("화면 쪽 프로그램 수준: %v", err) // 보통 수준으로라도 켠다
	} else {
		defer t.Close()
		tok = t
	}
	var env *uint16
	if err := windows.CreateEnvironmentBlock(&env, tok, false); err != nil {
		return nil, fmt.Errorf("환경 변수: %w", err)
	}
	defer windows.DestroyEnvironmentBlock(env)
	exe, err := os.Executable()
	if err != nil {
		return nil, err
	}
	cmdline := windows.EscapeArg(exe) + " agent"
	if noWebview {
		cmdline += " --nowebview"
	}
	cl, _ := windows.UTF16FromString(cmdline)
	exeW, _ := windows.UTF16PtrFromString(exe)
	dirW, _ := windows.UTF16PtrFromString(filepath.Dir(exe))
	desktop, _ := windows.UTF16PtrFromString(`winsta0\default`)
	si := windows.StartupInfo{Desktop: desktop}
	si.Cb = uint32(unsafe.Sizeof(si))
	var pi windows.ProcessInformation
	user := tokenUser(tok)
	sa, err := agentSecurity(tok)
	if err != nil {
		log.Printf("화면 쪽 프로그램 권한: %v", err) // 보통 권한으로라도 켠다
	}
	if err := windows.CreateProcessAsUser(tok, exeW, &cl[0], sa, sa, false, windows.CREATE_UNICODE_ENVIRONMENT, env, dirW, &si, &pi); err != nil {
		return nil, fmt.Errorf("프로세스 만들기: %w", err)
	}
	windows.CloseHandle(pi.Thread)
	log.Printf("화면 쪽 프로그램 켬 (세션 %d, %s, pid %d, webview=%v)", sid, user, pi.ProcessId, !noWebview)
	return &agentProc{h: pi.Process, pid: pi.ProcessId, session: sid, user: user, started: time.Now(), reportMark: s.g.LastReportAt()}, nil
}

// raised: 같은 계정이지만 한 단계 높은(관리자로 실행한 것과 같은) 무결성 수준. 권한은 그대로다.
// 윈도우는 낮은 쪽이 높은 쪽 창을 숨기거나 옮기거나 거기에 입력을 보내지 못하게 하고, WebView2 도 끄지 못하게 한다. 관리자로 실행한 게임 창도 내릴 수 있다
func raised(tok windows.Token) (t windows.Token, err error) {
	if err = windows.DuplicateTokenEx(tok, windows.MAXIMUM_ALLOWED, nil, windows.SecurityAnonymous, windows.TokenPrimary, &t); err != nil {
		return 0, err
	}
	high, err := windows.CreateWellKnownSid(windows.WinHighLabelSid)
	if err == nil {
		l := windows.Tokenmandatorylabel{Label: windows.SIDAndAttributes{Sid: high, Attributes: windows.SE_GROUP_INTEGRITY}}
		err = windows.SetTokenInformation(t, windows.TokenIntegrityLevel, (*byte)(unsafe.Pointer(&l)), l.Size())
	}
	if err != nil {
		t.Close()
		return 0, err
	}
	return t, nil
}

// agentSecurity: 화면 쪽 프로그램은 학생 계정으로 돌지만 주인은 SYSTEM 이다. 관리자가 아닌 학생은 끄거나, 멈춰 두거나, 안을 고칠 수 없다
func agentSecurity(tok windows.Token) (*windows.SecurityAttributes, error) {
	u, err := tok.GetTokenUser()
	if err != nil {
		return nil, err
	}
	const see = windows.SYNCHRONIZE | windows.PROCESS_QUERY_LIMITED_INFORMATION
	sd, err := windows.SecurityDescriptorFromString(fmt.Sprintf("O:SYG:SYD:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;0x%x;;;%s)", see, u.User.Sid))
	if err != nil {
		return nil, err
	}
	return &windows.SecurityAttributes{Length: uint32(unsafe.Sizeof(windows.SecurityAttributes{})), SecurityDescriptor: sd}, nil
}

func (s *service) stopAgents() {
	s.mu.Lock()
	defer s.mu.Unlock()
	for sid, a := range s.agents {
		_ = windows.TerminateProcess(a.h, 0)
		windows.CloseHandle(a.h)
		delete(s.agents, sid)
	}
}

// cleanupOldExe: 업데이트할 때 이름을 바꿔 둔 예전 실행 파일 지우기
func cleanupOldExe() {
	exe, err := os.Executable()
	if err != nil {
		return
	}
	old, _ := filepath.Glob(filepath.Join(filepath.Dir(exe), exeName+".old*"))
	for _, f := range old {
		_ = os.Remove(f)
	}
}

// setupLog: 기록 파일. 1MB 넘으면 하나만 남기고 새로 쓴다.
func setupLog(path string) {
	_ = os.MkdirAll(filepath.Dir(path), 0o700)
	if fi, err := os.Stat(path); err == nil && fi.Size() > 1<<20 {
		_ = os.Rename(path, path+".1")
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return
	}
	log.SetOutput(f)
	log.SetFlags(log.LstdFlags)
}
