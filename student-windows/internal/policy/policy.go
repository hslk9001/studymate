// Package policy: PC가 언제 잠기는지, 무엇을 딴짓으로 보는지 정하는 순수한 규칙. 운영체제와 상관없어서 리눅스에서도 테스트한다.
package policy

import (
	"crypto/pbkdf2"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"fmt"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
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

// Weakened: old 에 있던 집중 시간 일정 가운데 사라지거나 바뀐 것. 「수학 13:00–13:50」 (태블릿 Engine.weakened)
// 번호(id)도 본다: 면제받은 일정의 번호를 붙이면 면제된 것이 된다
func Weakened(old, items []model.ScheduleItem) []string {
	same := func(l []model.ScheduleItem, id string) (out []model.ScheduleItem) {
		for _, i := range l {
			if i.ID == id {
				out = append(out, i)
			}
		}
		return out
	}
	var out []string
	for _, i := range old {
		if i.IsFocus() && !slices.Equal(same(items, i.ID), same(old, i.ID)) {
			out = append(out, i.Title+" "+i.Start+"–"+i.End)
		}
	}
	return out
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

// ActiveFocus: 지금 오락을 막아야 하는 집중 시간 일정 — 쉬는 시간 계열(휴식·식사·취침·아픔)이 아닌 모든 일정.
// 일정이 없는 빈 시간과 면제된 일정은 막지 않는다. 겹치면 공부·퀴즈를 「기타」보다 먼저 고른다.
func ActiveFocus(s *model.Schedule, c model.Command, date string, nowMin int) *model.ScheduleItem {
	if s == nil || s.Date != date {
		return nil
	}
	var other *model.ScheduleItem
	for i := range s.Items {
		it := s.Items[i]
		if !it.IsFocus() || !validItem(it) || nowMin < it.StartMin() || nowMin >= it.EndMin() {
			continue
		}
		if r := reviewOf(c, date, it.ID); r != nil && r.Status == "exempt" {
			continue
		}
		if it.Kind == "other" {
			if other == nil {
				other = &s.Items[i]
			}
			continue
		}
		return &s.Items[i]
	}
	return other
}

// DistractionLocks: 오락 n번째에 잠그는지. 그 전까지는 경고만 한다 (기준 0 = 경고만)
func DistractionLocks(s model.Settings, n int) bool {
	return s.DistractionLockThreshold > 0 && n >= s.DistractionLockThreshold
}

// WarningsBeforeLock: 잠기기 전까지 받는 경고 수 (-1 = 잠그지 않음)
func WarningsBeforeLock(s model.Settings) int {
	if s.DistractionLockThreshold <= 0 {
		return -1
	}
	return s.DistractionLockThreshold - 1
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

// AllowedApp: 선생님이 언제나 허용한 프로그램
func AllowedApp(s model.Settings, exe string) bool {
	e := NormExe(exe)
	for _, a := range s.PcAllowedApps {
		if NormExe(a) == e {
			return true
		}
	}
	return false
}

// BlockedApp: 집중 시간에 끌 프로그램인가
func BlockedApp(s model.Settings, exe string) bool {
	e := NormExe(exe)
	if e == "" || IsProtectedExe(e) || AllowedApp(s, e) {
		return false
	}
	for _, b := range s.PcBlockedApps {
		if NormExe(b) == e {
			return true
		}
	}
	return false
}

func containsAny(title string, words []string) string {
	t := strings.ToLower(title)
	for _, k := range words {
		kk := strings.ToLower(strings.TrimSpace(k))
		if kk != "" && strings.Contains(t, kk) {
			return strings.TrimSpace(k)
		}
	}
	return ""
}

// AllowedTitle: 창 제목에 선생님이 허용한 말이 있으면 (예: 유튜브 인강 채널 이름) 딴짓 단어·AI 판단보다 우선해서 막지 않는다
func AllowedTitle(s model.Settings, title string) bool {
	return containsAny(title, s.PcAllowedKeywords) != ""
}

// DistractingTitle: 창 제목에 딴짓 단어가 있으면 그 단어를 돌려준다
func DistractingTitle(s model.Settings, title string) string {
	t := strings.ToLower(title)
	if strings.TrimSpace(t) == "" || AllowedTitle(s, title) {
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
	Distractions map[string]int
	// 일정별로 마지막에 막은 것 (잠금 사유에 씀)
	DistractionWhat  map[string]string
	PinOverrideUntil int64
	Previous         []model.LockReason
}

type Output struct {
	Reasons     []model.LockReason
	Locked      bool
	PinOverride bool
	Focus       *model.ScheduleItem // 지금 오락을 막는 집중 시간 일정
	Current     *model.ScheduleItem
	Next        *model.ScheduleItem
	// Soft: 약하게·과외용 기기에서 강하게였다면 잠갔을 이유 (선생님한테 알리기만 한다). guard 가 채운다
	Soft []model.LockReason
}

// 다른 기기에서 따라올 잠금 종류 (선생님이 그 기기만 잠근 건 따라오지 않는다)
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
	out.Focus = ActiveFocus(in.Schedule, in.Command, date, nowMin)
	if out.PinOverride {
		out.Focus = nil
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

	if in.Schedule != nil && in.Schedule.Date == date {
		for _, it := range in.Schedule.Items {
			if n := in.Distractions[it.ID]; DistractionLocks(in.Settings, n) {
				what := ""
				if w := in.DistractionWhat[it.ID]; w != "" {
					what = "(" + w + " 등)"
				}
				reasons = append(reasons, model.LockReason{
					Type: "distraction", ItemID: it.ID, Title: it.Title,
					Message: fmt.Sprintf("%s 시간에 PC에서 오락%s을 %d번 했어요. 경고를 %d번 받고도 또 해서 잠겼어요.", it.Title, what, n, n-1),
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

// Describe: 잠금 이유를 학생이 읽을 말로
func Describe(r model.LockReason, s model.Settings) string {
	who := model.Josa(s.ManagerName, "이", "가")
	src := ""
	if r.Source != "" {
		src = " (" + r.Source + ")"
	}
	switch r.Type {
	case "manual":
		if r.Message != "" {
			return who + " 잠갔어요: " + r.Message
		}
		return who + " 잠갔어요"
	case "missing_photo":
		return "「" + r.Title + "」 인증 사진을 안 냈어요" + src
	case "rejected":
		return "「" + r.Title + "」 " + who + " 다시 하라고 했어요" + src
	case "escalated":
		return "「" + r.Title + "」 사진을 " + who + " 확인해야 해요" + src
	case "quiz":
		return "「" + r.Title + "」 복습 퀴즈를 안 풀었어요" + src
	case "distraction":
		if r.Message != "" {
			return r.Message + src
		}
		return "집중 시간에 오락" + src
	}
	return r.Type + src
}

// MaxPinIter: 이보다 큰 횟수는 지어낸 것이다. 그대로 돌리면 몇 시간씩 멈춰서 잠금도 안 걸린다 (웹은 30만 번)
const MaxPinIter = 3_000_000

// CheckPin: 웹 util.ts pinFields 와 같은 모양 (p2:횟수:PBKDF2, 예전 것은 sha256(salt+pin))
func CheckPin(s model.Settings, pin string) bool {
	if s.PinHash == "" || pin == "" {
		return false
	}
	h := sha256.Sum256([]byte(s.PinSalt + pin))
	got := hex.EncodeToString(h[:])
	if p := strings.Split(s.PinHash, ":"); len(p) == 3 && p[0] == "p2" {
		iter, _ := strconv.Atoi(p[1])
		if iter < 1 || iter > MaxPinIter {
			return false
		}
		k, err := pbkdf2.Key(sha256.New, pin, []byte(s.PinSalt), iter, 32)
		if err != nil {
			return false
		}
		got = "p2:" + p[1] + ":" + hex.EncodeToString(k)
	}
	return subtle.ConstantTimeCompare([]byte(got), []byte(strings.ToLower(s.PinHash))) == 1
}

// ---- 보기 좋은 프로그램 이름 ----

var labels = map[string]string{
	"chrome.exe": "Chrome", "msedge.exe": "Edge", "firefox.exe": "Firefox", "whale.exe": "네이버 웨일",
	"opera.exe": "Opera", "brave.exe": "Brave", "iexplore.exe": "Internet Explorer",
	"explorer.exe": "파일 탐색기", "notepad.exe": "메모장", "hwp.exe": "한글", "winword.exe": "Word",
	"excel.exe": "Excel", "powerpnt.exe": "PowerPoint", "onenote.exe": "OneNote", "acrobat.exe": "Acrobat",
	"acrord32.exe": "Acrobat Reader", "kakaotalk.exe": "카카오톡", "discord.exe": "Discord", "steam.exe": "Steam",
	"zoom.exe": "Zoom", "teams.exe": "Teams", "ms-teams.exe": "Teams", "code.exe": "VS Code",
	"applicationframehost.exe": "앱", "calculatorapp.exe": "계산기", "photos.exe": "사진", "spotify.exe": "Spotify", "potplayermini64.exe": "팟플레이어",
	"vlc.exe": "VLC", "leagueclient.exe": "리그 오브 레전드", "league of legends.exe": "리그 오브 레전드",
	"riotclientservices.exe": "Riot 클라이언트", "valorant-win64-shipping.exe": "발로란트", "tslgame.exe": "배틀그라운드",
	"maplestory.exe": "메이플스토리", "lostark.exe": "로스트아크", "robloxplayerbeta.exe": "로블록스",
	"minecraft.windows.exe": "마인크래프트", "javaw.exe": "Java 프로그램", "studymatepc.exe": "스터디메이트",
	"taskmgr.exe": "작업 관리자", "systemsettings.exe": "설정", "lockapp.exe": "잠금 화면",
}

// ---- 브라우저 ----

var browsers = map[string]bool{
	"chrome.exe": true, "msedge.exe": true, "firefox.exe": true, "whale.exe": true, "opera.exe": true,
	"brave.exe": true, "iexplore.exe": true, "vivaldi.exe": true, "naverwhale.exe": true,
	"chromium.exe": true, "arc.exe": true, "duckduckgo.exe": true, "zen.exe": true, "librewolf.exe": true, "waterfox.exe": true,
	"comet.exe": true, "maxthon.exe": true, "thorium.exe": true, "floorp.exe": true, "mullvadbrowser.exe": true, "palemoon.exe": true,
	"seamonkey.exe": true, "slimjet.exe": true, "avastbrowser.exe": true, "avgbrowser.exe": true, "ucbrowser.exe": true, "puffin.exe": true,
}

func IsBrowser(exe string) bool { return browsers[NormExe(exe)] }

var browserSuffix = []string{
	" - google chrome", " - chrome", " - microsoft\u200b edge" /* 엣지 제목에는 보이지 않는 공백이 들어 있다 */, " - microsoft edge", " — mozilla firefox", " - mozilla firefox",
	" - whale", " - 네이버 웨일", " - naver whale", " - brave", " - opera", " - vivaldi", " - internet explorer",
}

var blankPages = map[string]bool{
	"": true, "새 탭": true, "new tab": true, "새 탭 - 개인": true, "about:blank": true, "시작 페이지": true,
	"google": true, "naver": true, "네이버": true, "daum": true, "다음": true, "start page": true,
}

// 엣지는 제목과 브라우저 이름 사이에 프로필 이름을 넣는다. 남겨 두면 AI가 이걸 사이트 이름으로 보고 엣지의 모든 페이지에 같은 판단을 쓸 수 있다
var edgeProfile = regexp.MustCompile(`(?i) - (개인|회사|personal|work|(프로필|profile) \d+|\[inprivate\])$`)

// PageTitle: 브라우저 창 제목에서 브라우저 이름과 알림 수를 떼어 낸 페이지 제목.
// 빈 탭이나 검색 첫 화면이면 "" (AI에게 묻지 않는다)
func PageTitle(title string) string {
	t := strings.TrimSpace(title)
	// "(3) 유튜브" 같은 알림 수
	if strings.HasPrefix(t, "(") {
		if i := strings.Index(t, ") "); i > 0 && i < 6 {
			t = t[i+2:]
		}
	}
	low := strings.ToLower(t)
	for _, suf := range browserSuffix {
		if strings.HasSuffix(low, suf) {
			t = strings.TrimSpace(t[:len(t)-len(suf)])
			low = strings.ToLower(t)
		}
	}
	// 엣지: "제목 외 페이지 2개 - 개인 - Microsoft Edge" → 앞부분
	for _, sep := range []string{" 외 페이지 ", " and "} {
		if i := strings.Index(t, sep); i > 0 && (strings.Contains(low, "페이지") || strings.Contains(low, "more page")) {
			t = t[:i]
		}
	}
	t = edgeProfile.ReplaceAllString(strings.TrimSpace(t), "")
	if blankPages[strings.ToLower(t)] || len([]rune(t)) < 2 {
		return ""
	}
	if r := []rune(t); len(r) > 120 {
		t = string(r[:120])
	}
	return t
}

// IsPip: 브라우저가 동영상을 따로 띄운 작은 창인지. 제목이 이것뿐이라 어느 사이트의 영상인지는 알 수 없다 (크롬 · 파이어폭스 · 엣지)
func IsPip(exe, title string) bool {
	t := strings.ToLower(strings.TrimSpace(title))
	return IsBrowser(exe) && (t == "pip" || strings.HasPrefix(t, "pip 모드") || strings.HasPrefix(t, "화면 속 화면") ||
		strings.HasPrefix(t, "picture in picture") || strings.HasPrefix(t, "picture-in-picture"))
}

// NamedWindow: 크롬·엣지의 「창 이름 지정」으로 페이지 제목을 가린 창인지. 이름을 정하면 창 제목이 그 이름만 남아서 끝의 「- Chrome」도 사라진다.
// 설치한 앱(PWA), 주소로 연 앱 창, 개발자 도구, 프로필 고르는 창도 「- Chrome」이 없지만 창의 앱 번호(appID)로 구별된다
func NamedWindow(exe, title string, appID func() string) bool {
	if e := NormExe(exe); (e != "chrome.exe" && e != "msedge.exe") || strings.TrimSpace(title) == "" {
		return false
	}
	low := strings.NewReplacer("–", "-", "—", "-").Replace(strings.ToLower(title)) // 언어에 따라 줄표 모양이 다르다
	last := low[strings.LastIndex(low, " - ")+1:]
	if strings.HasPrefix(last, "- ") && (strings.Contains(last, "chrome") || strings.HasSuffix(last, "edge")) {
		return false
	}
	id := appID()
	return id != "" && !strings.Contains(id, "/") && !strings.Contains(id, "_crx_") && !strings.Contains(id, "DevTools") && !strings.Contains(id, "SystemProfile")
}

func AppLabel(exe string) string {
	e := NormExe(exe)
	if l, ok := labels[e]; ok {
		return l
	}
	return strings.TrimSuffix(e, ".exe")
}
