//go:build windows

package main

import (
	"strings"
	"sync"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"

	"studymate/pc/internal/guard"
)

// winPlatform: 서비스(SYSTEM)가 쓰는 윈도우 기능
type winPlatform struct {
	mu     sync.Mutex
	sess   guard.Session
	sessAt time.Time
	osName string
}

// KillProcesses: 로그인한 사람들의 세션(0번 아님)에서 match 가 참인 프로그램을 끈다
func (p *winPlatform) KillProcesses(match func(exe string) bool) []string {
	return killProcesses(match, 0)
}

// killProcesses: except 는 끄지 않을 프로세스 번호 (0 이면 없음)
func killProcesses(match func(exe string) bool, except uint32) []string {
	snap, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return nil
	}
	defer windows.CloseHandle(snap)
	self := windows.GetCurrentProcessId()
	var pe windows.ProcessEntry32
	pe.Size = uint32(unsafe.Sizeof(pe))
	var killed []string
	seen := map[string]bool{}
	for err = windows.Process32First(snap, &pe); err == nil; err = windows.Process32Next(snap, &pe) {
		pid := pe.ProcessID
		if pid == 0 || pid == 4 || pid == self || pid == except {
			continue
		}
		var sid uint32
		if windows.ProcessIdToSessionId(pid, &sid) != nil || sid == 0 {
			continue
		}
		exe := strings.ToLower(windows.UTF16ToString(pe.ExeFile[:]))
		if !match(exe) {
			// 이름만 바꿔 켠 것도 끈다
			if exe = originalName(exePathOfPid(pid)); exe == "" || !match(exe) {
				continue
			}
		}
		h, err := windows.OpenProcess(windows.PROCESS_TERMINATE, false, pid)
		if err != nil {
			continue
		}
		if windows.TerminateProcess(h, 1) == nil && !seen[exe] {
			seen[exe] = true
			killed = append(killed, exe)
		}
		windows.CloseHandle(h)
	}
	return killed
}

func (p *winPlatform) Session() guard.Session {
	p.mu.Lock()
	defer p.mu.Unlock()
	if time.Since(p.sessAt) < 10*time.Second {
		return p.sess
	}
	p.sess = consoleSession()
	p.sessAt = time.Now()
	return p.sess
}

func (p *winPlatform) Battery() (int, bool) { return battery() }

func (p *winPlatform) OSName() string {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.osName == "" {
		p.osName = osName()
	}
	return p.osName
}

// activeSessionID: 지금 화면 앞(콘솔)에 있는 세션. 원격 데스크톱만 쓰면 그 세션.
func activeSessionID() (uint32, bool) {
	if id := windows.WTSGetActiveConsoleSessionId(); id != 0xFFFFFFFF && id != 0 {
		var t windows.Token
		if windows.WTSQueryUserToken(id, &t) == nil {
			t.Close()
			return id, true
		}
	}
	var infos *windows.WTS_SESSION_INFO
	var n uint32
	if windows.WTSEnumerateSessions(0, 0, 1, &infos, &n) != nil {
		return 0, false
	}
	defer windows.WTSFreeMemory(uintptr(unsafe.Pointer(infos)))
	for _, s := range unsafe.Slice(infos, n) {
		if s.State == windows.WTSActive && s.SessionID != 0 {
			var t windows.Token
			if windows.WTSQueryUserToken(s.SessionID, &t) == nil {
				t.Close()
				return s.SessionID, true
			}
		}
	}
	return 0, false
}

func consoleSession() guard.Session {
	id, ok := activeSessionID()
	if !ok {
		return guard.Session{}
	}
	var t windows.Token
	if windows.WTSQueryUserToken(id, &t) != nil {
		return guard.Session{ID: id}
	}
	defer t.Close()
	return guard.Session{ID: id, User: tokenUser(t), IsAdmin: tokenIsAdmin(t), LoggedOn: true}
}

func tokenUser(t windows.Token) string {
	u, err := t.GetTokenUser()
	if err != nil {
		return ""
	}
	acc, _, _, err := u.User.Sid.LookupAccount("")
	if err != nil {
		return u.User.Sid.String()
	}
	return acc
}

// tokenIsAdmin: 관리자 계정이면 참 (UAC 때문에 지금은 제한된 토큰이어도 관리자다)
func tokenIsAdmin(t windows.Token) bool {
	var et uint32
	var n uint32
	if windows.GetTokenInformation(t, windows.TokenElevationType, (*byte)(unsafe.Pointer(&et)), 4, &n) == nil {
		switch et {
		case 2, 3: // TokenElevationTypeFull, TokenElevationTypeLimited: 관리자 계정
			return true
		}
	}
	admins, err := windows.CreateWellKnownSid(windows.WinBuiltinAdministratorsSid)
	if err != nil {
		return false
	}
	g, err := t.GetTokenGroups()
	if err != nil {
		return false
	}
	for _, grp := range g.AllGroups() {
		if windows.EqualSid(grp.Sid, admins) {
			return true
		}
	}
	return false
}
