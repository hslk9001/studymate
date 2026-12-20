// Package policy: PC가 언제 잠기는지, 무엇을 딴짓으로 보는지 정하는 순수한 규칙. 운영체제와 상관없어서 리눅스에서도 테스트한다.
package policy

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"studymate/pc/internal/model"
)

// KST: 한국은 서머타임이 없어서 고정 +9 로 충분하다 (윈도우에 시간대 DB가 없어도 된다).
var KST = time.FixedZone("KST", 9*3600)

func DateKey(t time.Time) string { return t.In(KST).Format("2006-01-02") }

func DayStart(t time.Time) time.Time {
	k := t.In(KST)
	return time.Date(k.Year(), k.Month(), k.Day(), 0, 0, 0, 0, KST)
}

func MinuteOfDay(t time.Time) int {
	k := t.In(KST)
	return k.Hour()*60 + k.Minute()
}

func Ms(t time.Time) int64 { return t.UnixMilli() }

func reviewOf(c model.Command, date, itemID string) *model.Review {
	if r, ok := c.Reviews[date+"_"+itemID]; ok {
		return &r
	}
	return nil
}

func validItem(it model.ScheduleItem) bool {
	return it.StartMin() >= 0 && it.EndMin() > it.StartMin()
}

// CurrentItem: 지금 시간에 걸친 일정 (종류 상관없이)
func CurrentItem(s *model.Schedule, nowMin int) *model.ScheduleItem {
	if s == nil {
		return nil
	}
	for i := range s.Items {
		it := s.Items[i]
		if validItem(it) && nowMin >= it.StartMin() && nowMin < it.EndMin() {
			return &s.Items[i]
		}
	}
	return nil
}

// NextItem: 다음에 시작할 일정
func NextItem(s *model.Schedule, nowMin int) *model.ScheduleItem {
	if s == nil {
		return nil
	}
	var best *model.ScheduleItem
	for i := range s.Items {
		it := s.Items[i]
		if validItem(it) && it.StartMin() > nowMin && (best == nil || it.StartMin() < best.StartMin()) {
			best = &s.Items[i]
		}
	}
	return best
}

// ActiveStudy: 지금 딴짓을 막아야 하는 공부 일정 (면제된 건 빼고)
func ActiveStudy(s *model.Schedule, c model.Command, date string, nowMin int) *model.ScheduleItem {
	if s == nil || s.Date != date {
		return nil
	}
	for i := range s.Items {
		it := s.Items[i]
		if !it.IsStudy() || !validItem(it) || nowMin < it.StartMin() || nowMin >= it.EndMin() {
			continue
		}
		if r := reviewOf(c, date, it.ID); r != nil && r.Status == "exempt" {
			continue
		}
		return &s.Items[i]
	}
	return nil
}

// ---- 딴짓 판단 ----

// 절대 끄면 안 되는 윈도우 프로세스 (설정에 잘못 들어가도 무시)
var protectedExe = map[string]bool{
	"explorer.exe": true, "winlogon.exe": true, "csrss.exe": true, "lsass.exe": true, "services.exe": true,
	"svchost.exe": true, "dwm.exe": true, "smss.exe": true, "wininit.exe": true, "system": true,
	"studymatepc.exe": true, "taskhostw.exe": true, "sihost.exe": true, "fontdrvhost.exe": true,
	"ctfmon.exe": true, "searchhost.exe": true, "startmenuexperiencehost.exe": true, "textinputhost.exe": true,
	"shellexperiencehost.exe": true, "lockapp.exe": true, "logonui.exe": true, "conhost.exe": true,
}

func IsProtectedExe(exe string) bool { return protectedExe[strings.ToLower(exe)] }

// NormExe: "C:\\...\\Steam.exe" → "steam.exe"
func NormExe(exe string) string {
	e := strings.ToLower(strings.TrimSpace(filepath.Base(strings.ReplaceAll(exe, "\\", "/"))))
	if e != "" && e != "." && !strings.HasSuffix(e, ".exe") && e != "system" {
		e += ".exe"
	}
	return e
}

// BlockedApp: 공부 시간에 끌 프로그램인가
func BlockedApp(s model.Settings, exe string) bool {
	e := NormExe(exe)
	if e == "" || IsProtectedExe(e) {
		return false
	}
	for _, b := range s.PcBlockedApps {
		if NormExe(b) == e {
			return true
		}
	}
	return false
}

// DistractingTitle: 창 제목에 딴짓 단어가 있으면 그 단어를 돌려준다
func DistractingTitle(s model.Settings, title string) string {
	t := strings.ToLower(title)
	if strings.TrimSpace(t) == "" {
		return ""
	}
	for _, k := range s.PcDistractingKeywords {
		kk := strings.ToLower(strings.TrimSpace(k))
		if kk != "" && strings.Contains(t, kk) {
			return strings.TrimSpace(k)
		}
	}
	return ""
}

// ---- 잠금 판단 ----

type Input struct {
	Now      time.Time
	Settings model.Settings
	Command  model.Command
	Schedule *model.Schedule
	DeviceID string
	// 태블릿 등 다른 기기의 마지막 상태
	Others []model.DeviceStatus
	// 이 PC에서 일정별 딴짓 시도 횟수 (용서된 건 이미 0)
	Distractions     map[string]int
	PinOverrideUntil int64
	Previous         []model.LockReason
}

type Output struct {
	Reasons     []model.LockReason
	Locked      bool
	PinOverride bool
	Study       *model.ScheduleItem
	Current     *model.ScheduleItem
	Next        *model.ScheduleItem
}

// 다른 기기에서 따라올 잠금 종류 (형이 그 기기만 잠근 건 따라오지 않는다)
var followTypes = map[string]bool{"missing_photo": true, "rejected": true, "escalated": true, "quiz": true, "distraction": true}

func Decide(in Input) Output {
	now := in.Now
	date := DateKey(now)
	nowMin := MinuteOfDay(now)
	dayStartMs := DayStart(now).UnixMilli()
	out := Output{
		PinOverride: Ms(now) < in.PinOverrideUntil,
		Current:     CurrentItem(sched(in.Schedule, date), nowMin),
		Next:        NextItem(sched(in.Schedule, date), nowMin),
	}
	out.Study = ActiveStudy(in.Schedule, in.Command, date, nowMin)
	if out.PinOverride {
		out.Study = nil
	}

	var reasons []model.LockReason
	if in.Command.ManualLock.Locked {
		reasons = append(reasons, model.LockReason{Type: "manual", Message: in.Command.ManualLock.Message})
	} else if l, ok := in.Command.DeviceLocks[in.DeviceID]; ok && l.Locked && in.DeviceID != "" {
		reasons = append(reasons, model.LockReason{Type: "manual", Message: l.Message})
	}

	if in.Settings.PcFollowTablet {
		for _, d := range in.Others {
			if d.ID == in.DeviceID || d.Kind == "windows" || d.LastSeen < dayStartMs || !d.Locked {
				continue
			}
			if d.PinOverrideUntil > Ms(now) {
				continue
			}
			name := d.Name
			if name == "" {
				name = "태블릿"
			}
			for _, r := range d.LockReasons {
				if !followTypes[r.Type] {
					continue
				}
				r.Source = name
				r.Since = 0
				reasons = append(reasons, r)
			}
		}
	}

	if th := in.Settings.DistractionLockThreshold; th > 0 && in.Schedule != nil && in.Schedule.Date == date {
		for _, it := range in.Schedule.Items {
			if n := in.Distractions[it.ID]; n >= th {
				reasons = append(reasons, model.LockReason{
					Type: "distraction", ItemID: it.ID, Title: it.Title,
					Message: fmt.Sprintf("%s 시간에 PC에서 딴짓을 %d번 했어요.", it.Title, n),
				})
			}
		}
	}

	if out.PinOverride {
		reasons = nil
	}
	// 처음 잠긴 시각 유지
	for i := range reasons {
		reasons[i].Since = Ms(now)
		for _, p := range in.Previous {
			if p.Type == reasons[i].Type && p.ItemID == reasons[i].ItemID && p.Source == reasons[i].Source {
				reasons[i].Since = p.Since
				break
			}
		}
	}
	out.Reasons = reasons
	out.Locked = len(reasons) > 0
	return out
}

func sched(s *model.Schedule, date string) *model.Schedule {
	if s == nil || s.Date != date {
		return nil
	}
	return s
}

// SameReasons: 잠금 이유가 바뀌었는지 (알림/기록용)
func SameReasons(a, b []model.LockReason) bool {
	key := func(rs []model.LockReason) string {
		ks := make([]string, 0, len(rs))
		for _, r := range rs {
			ks = append(ks, r.Type+"|"+r.ItemID+"|"+r.Source)
		}
		sort.Strings(ks)
		return strings.Join(ks, ",")
	}
	return key(a) == key(b)
}

// Describe: 잠금 이유를 동생이 읽을 말로
func Describe(r model.LockReason, s model.Settings) string {
	m := s.ManagerName
	src := ""
	if r.Source != "" {
		src = " (" + r.Source + ")"
	}
	switch r.Type {
	case "manual":
		if r.Message != "" {
			return m + "이(가) 잠갔어요: " + r.Message
		}
		return m + "이(가) 잠갔어요"
	case "missing_photo":
		return "「" + r.Title + "」 인증 사진을 안 냈어요" + src
	case "rejected":
		return "「" + r.Title + "」 " + m + "이(가) 다시 하라고 했어요" + src
	case "escalated":
		return "「" + r.Title + "」 사진을 " + m + "이(가) 확인해야 해요" + src
	case "quiz":
		return "「" + r.Title + "」 복습 퀴즈를 안 풀었어요" + src
	case "distraction":
		if r.Message != "" {
			return r.Message + src
		}
		return "공부 시간에 딴짓" + src
	}
	return r.Type + src
}

// CheckPin: 매니저와 같은 sha256(salt+pin)
func CheckPin(s model.Settings, pin string) bool {
	if s.PinHash == "" || pin == "" {
		return false
	}
	h := sha256.Sum256([]byte(s.PinSalt + pin))
	return hex.EncodeToString(h[:]) == strings.ToLower(s.PinHash)
}

// ---- 보기 좋은 프로그램 이름 ----

var labels = map[string]string{
	"chrome.exe": "Chrome", "msedge.exe": "Edge", "firefox.exe": "Firefox", "whale.exe": "네이버 웨일",
	"opera.exe": "Opera", "brave.exe": "Brave", "iexplore.exe": "Internet Explorer",
	"explorer.exe": "파일 탐색기", "notepad.exe": "메모장", "hwp.exe": "한글", "winword.exe": "Word",
	"excel.exe": "Excel", "powerpnt.exe": "PowerPoint", "onenote.exe": "OneNote", "acrobat.exe": "Acrobat",
	"acrord32.exe": "Acrobat Reader", "kakaotalk.exe": "카카오톡", "discord.exe": "Discord", "steam.exe": "Steam",
	"zoom.exe": "Zoom", "teams.exe": "Teams", "ms-teams.exe": "Teams", "code.exe": "VS Code",
	"applicationframehost.exe": "앱", "spotify.exe": "Spotify", "potplayermini64.exe": "팟플레이어",
	"vlc.exe": "VLC", "leagueclient.exe": "리그 오브 레전드", "league of legends.exe": "리그 오브 레전드",
	"riotclientservices.exe": "Riot 클라이언트", "valorant-win64-shipping.exe": "발로란트", "tslgame.exe": "배틀그라운드",
	"maplestory.exe": "메이플스토리", "lostark.exe": "로스트아크", "robloxplayerbeta.exe": "로블록스",
	"minecraft.windows.exe": "마인크래프트", "javaw.exe": "Java 프로그램", "studymatepc.exe": "스터디메이트",
	"taskmgr.exe": "작업 관리자", "systemsettings.exe": "설정", "lockapp.exe": "잠금 화면",
}

func AppLabel(exe string) string {
	e := NormExe(exe)
	if l, ok := labels[e]; ok {
		return l
	}
	return strings.TrimSuffix(e, ".exe")
}
