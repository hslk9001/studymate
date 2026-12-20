// Package guard: PC 지킴이 서비스의 본체. 윈도우 API는 Platform 뒤에 숨겨서 리눅스에서도 테스트한다.
//
// 서비스(관리자 권한, 동생 계정으로 못 끔)가 이 Guard 를 돌리고, 로그인한 화면 쪽 프로그램(agent)은
// 127.0.0.1 HTTP 로 상태를 받아 잠금 화면을 띄우고 맨 앞 창 정보를 보낸다.
package guard

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math/big"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"studymate/pc/internal/model"
	"studymate/pc/internal/policy"
	"studymate/pc/internal/remote"
)

var Version = "dev"

// Session: 지금 화면 앞에 로그인한 사용자
type Session struct {
	ID       uint32
	User     string
	IsAdmin  bool
	LoggedOn bool
}

type Platform interface {
	// KillProcesses: 로그인한 사용자 세션에서 match 가 참인 프로세스를 끄고 끈 실행 파일 이름을 돌려준다
	KillProcesses(match func(exe string) bool) []string
	Session() Session
	Battery() (pct int, charging bool) // 모르면 -1
	OSName() string
}

// Config: 설치할 때 정해지는 것 (ProgramData\StudyMate\config.json)
type Config struct {
	Pairing    remote.Pairing `json:"pairing"`
	DeviceID   string         `json:"deviceId"`
	DeviceName string         `json:"deviceName"`
}

func (c Config) Paired() bool { return c.Pairing.FID != "" && c.DeviceID != "" }

type outOp struct {
	Kind    string            `json:"kind"` // fs | ntfy
	Path    string            `json:"path,omitempty"`
	Strings map[string]string `json:"strings,omitempty"`
	Ints    map[string]int64  `json:"ints,omitempty"`
	Ntfy    *remote.NtfyMsg   `json:"ntfy,omitempty"`
	At      int64             `json:"at"`
}

// State: 서비스가 기억하는 것 (ProgramData\StudyMate\state.json). 인터넷이 끊겨도 이걸로 동작한다.
type State struct {
	Settings    model.Settings       `json:"settings"`
	Command     model.Command        `json:"command"`
	Schedule    *model.Schedule      `json:"schedule"`
	Others      []model.DeviceStatus `json:"others"`
	FetchedDate string               `json:"fetchedDate"`
	LastFetchAt int64                `json:"lastFetchAt"`
	LastSyncOk  int64                `json:"lastSyncOk"`
	LastError   string               `json:"lastError"`
	ClockOffset int64                `json:"clockOffset"`
	ForgiveSeen int64                `json:"forgiveSeen"`
	// 딴짓: key = 날짜_일정id
	Distractions    map[string]int     `json:"distractions"`
	LastDistraction map[string]int64   `json:"lastDistraction"`
	PinOverride     int64              `json:"pinOverrideUntil"`
	PinFailures     int                `json:"pinFailures"`
	PinBlockedUntil int64              `json:"pinBlockedUntil"`
	Reasons         []model.LockReason `json:"reasons"`
	UnlockReqAt     int64              `json:"unlockRequestAt"`
	Outbox          []outOp            `json:"outbox"`
	Noticed         map[string]bool    `json:"noticed"`
	AgentKills      int                `json:"agentKills"`
	AgentKillsDate  string             `json:"agentKillsDate"`
	LastTamperPush  int64              `json:"lastTamperPush"`
	LastStatusAt    int64              `json:"lastStatusAt"`
	LastStatusKey   string             `json:"lastStatusKey"`
	ProtKey         string             `json:"protKey"`
	Activity        Activity           `json:"activity"`
	Started         bool               `json:"started"`
}

// Notice: 화면 오른쪽 아래에 잠깐 띄우는 안내
type Notice struct {
	ID    int64  `json:"id"`
	At    int64  `json:"at"`
	Kind  string `json:"kind"` // start | soon | end | block
	Title string `json:"title"`
	Text  string `json:"text"`
}

type Guard struct {
	mu       sync.Mutex
	dir      string
	cfg      Config
	st       State
	clock    *Clock
	plat     Platform
	fs       *remote.Firestore
	hc       *http.Client
	BaseURL  string // 테스트용 Firestore 에뮬레이터 주소
	now      func() time.Time
	notice   *Notice
	noticeID int64
	kick     chan struct{}

	// 화면 쪽 프로그램 상태 (서비스가 지켜본다)
	agentRunning  bool
	agentWebview  bool
	lastReportAt  int64
	lastFgExe     string
	saveErrLogged bool
}

func New(dir string, plat Platform) *Guard {
	g := &Guard{dir: dir, plat: plat, hc: &http.Client{Timeout: 20 * time.Second}, kick: make(chan struct{}, 1), agentWebview: true}
	g.loadFiles()
	g.clock = NewClock(g.st.ClockOffset)
	g.now = g.clock.Now
	g.BaseURL = os.Getenv("FIRESTORE_EMULATOR_URL")
	return g
}

func (g *Guard) loadFiles() {
	g.st = State{Settings: model.DefaultSettings()}
	if b, err := os.ReadFile(filepath.Join(g.dir, "config.json")); err == nil {
		_ = json.Unmarshal(b, &g.cfg)
	}
	if b, err := os.ReadFile(filepath.Join(g.dir, "state.json")); err == nil {
		_ = json.Unmarshal(b, &g.st)
	}
	if g.st.Distractions == nil {
		g.st.Distractions = map[string]int{}
	}
	if g.st.LastDistraction == nil {
		g.st.LastDistraction = map[string]int64{}
	}
	if g.st.Noticed == nil {
		g.st.Noticed = map[string]bool{}
	}
}

func (g *Guard) Config() Config {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.cfg
}

// SaveConfig: 설치/연결 때 쓴다
func SaveConfig(dir string, c Config) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	return writeAtomic(filepath.Join(dir, "config.json"), c)
}

func writeAtomic(path string, v any) error {
	b, err := json.MarshalIndent(v, "", " ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// 호출하는 쪽이 g.mu 를 잡고 있어야 한다
func (g *Guard) saveLocked() {
	g.st.ClockOffset = g.clock.OffsetMs()
	if err := writeAtomic(filepath.Join(g.dir, "state.json"), g.st); err != nil && !g.saveErrLogged {
		log.Printf("state 저장 실패: %v", err)
		g.saveErrLogged = true
	}
}

func (g *Guard) firestore() *remote.Firestore {
	if g.fs == nil || g.fs.P != g.cfg.Pairing {
		g.fs = remote.NewFirestore(g.cfg.Pairing, g.BaseURL, g.clock.OnServerTime)
	}
	return g.fs
}

// Kick: 다음 동기화를 바로 하게 한다
func (g *Guard) Kick() {
	select {
	case g.kick <- struct{}{}:
	default:
	}
}

// Run: 서비스 본체. ctx 가 끝날 때까지 돈다.
func (g *Guard) Run(ctx context.Context) {
	syncT := time.NewTicker(15 * time.Second)
	local := time.NewTicker(3 * time.Second)
	defer syncT.Stop()
	defer local.Stop()
	g.Sync(ctx)
	for {
		select {
		case <-ctx.Done():
			return
		case <-syncT.C:
			g.Sync(ctx)
		case <-g.kick:
			g.Sync(ctx)
		case <-local.C:
			g.Enforce()
		}
	}
}

func randomID(n int) string {
	const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"
	b := make([]byte, n)
	for i := range b {
		k, _ := rand.Int(rand.Reader, big.NewInt(int64(len(alphabet))))
		b[i] = alphabet[k.Int64()]
	}
	return string(b)
}

func NewDeviceID() string { return randomID(16) }

// ---------------------------------------------------------------- 동기화

// Sync: 서버에서 명령/설정/일과표/다른 기기 상태를 받고, 판단하고, 상태를 올린다.
func (g *Guard) Sync(ctx context.Context) {
	g.mu.Lock()
	cfg := g.cfg
	g.mu.Unlock()
	if !cfg.Paired() {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, 40*time.Second)
	defer cancel()
	g.flushOutbox(ctx)
	g.fetch(ctx)

	g.mu.Lock()
	if g.st.Command.IsRevoked(cfg.DeviceID) {
		g.mu.Unlock()
		g.revoked(ctx)
		return
	}
	if !g.st.Started {
		g.st.Started = true
		g.eventLocked("app_started", fmt.Sprintf("💻 %s PC 지킴이가 켜졌어요 (%s)", g.deviceName(), g.plat.OSName()), nil)
	}
	g.decideLocked()
	g.protectionsLocked()
	status, key := g.statusLocked()
	due := key != g.st.LastStatusKey || g.now().UnixMilli()-g.st.LastStatusAt > 60_000
	g.saveLocked()
	g.mu.Unlock()

	if due {
		if err := g.firestore().SetJSON(ctx, "devices/"+cfg.DeviceID, status, g.now().UnixMilli()); err == nil {
			g.mu.Lock()
			g.st.LastStatusAt = g.now().UnixMilli()
			g.st.LastStatusKey = key
			g.mu.Unlock()
		}
	}
	g.flushOutbox(ctx)
	g.mu.Lock()
	g.saveLocked()
	g.mu.Unlock()
}

func (g *Guard) fetch(ctx context.Context) {
	g.mu.Lock()
	fs := g.firestore()
	myID := g.cfg.DeviceID
	g.mu.Unlock()
	now := g.now()
	date := policy.DateKey(now)
	var cmd model.Command
	ok, err := fs.GetJSON(ctx, "config/command", &cmd)
	if err != nil {
		g.mu.Lock()
		g.st.LastError = "인터넷 연결 안 됨: " + shortErr(err)
		g.mu.Unlock()
		return
	}
	if !ok {
		cmd = model.Command{}
	}
	g.mu.Lock()
	full := cmd.Rev != g.st.Command.Rev || g.st.FetchedDate != date || now.UnixMilli()-g.st.LastFetchAt > 10*60_000
	g.st.Command = cmd
	g.st.LastSyncOk = now.UnixMilli()
	g.st.LastError = ""
	follow := g.st.Settings.PcFollowTablet
	g.mu.Unlock()

	if full {
		d, err := fs.Get(ctx, "config/settings")
		if err == nil && d != nil {
			if s, err := model.ParseSettings(d.Data()); err == nil {
				g.mu.Lock()
				g.st.Settings = s
				follow = s.PcFollowTablet
				g.mu.Unlock()
			}
		}
		var sch model.Schedule
		found, err := fs.GetJSON(ctx, "schedules/"+date, &sch)
		if err == nil {
			g.mu.Lock()
			if found {
				if sch.Date == "" {
					sch.Date = date
				}
				g.st.Schedule = &sch
			} else {
				g.st.Schedule = nil
			}
			g.st.FetchedDate = date
			g.st.LastFetchAt = now.UnixMilli()
			g.mu.Unlock()
		}
	}
	if follow || full {
		docs, err := fs.List(ctx, "devices")
		if err == nil {
			var others []model.DeviceStatus
			for _, d := range docs {
				var ds model.DeviceStatus
				if json.Unmarshal([]byte(d.Data()), &ds) == nil {
					if ds.ID == "" {
						ds.ID = d.ID
					}
					if ds.Kind == "" {
						ds.Kind = "android"
					}
					if ds.ID != myID {
						others = append(others, ds)
					}
				}
			}
			g.mu.Lock()
			g.st.Others = others
			g.mu.Unlock()
		}
	}
}

func shortErr(err error) string {
	s := err.Error()
	if len(s) > 80 {
		s = s[:80]
	}
	return s
}

func (g *Guard) deviceName() string {
	if g.cfg.DeviceName != "" {
		return g.cfg.DeviceName
	}
	return "PC"
}

// 형이 매니저에서 이 PC 연결을 끊었다: 잠금·차단을 멈춘다.
func (g *Guard) revoked(ctx context.Context) {
	g.mu.Lock()
	g.eventLocked("unpaired", "💻 형이 "+g.deviceName()+" 연결을 끊었어요", nil)
	g.mu.Unlock()
	g.flushOutbox(ctx)
	g.mu.Lock()
	defer g.mu.Unlock()
	g.cfg = Config{}
	_ = os.Remove(filepath.Join(g.dir, "config.json"))
	g.st = State{Settings: model.DefaultSettings(), Distractions: map[string]int{}, LastDistraction: map[string]int64{}, Noticed: map[string]bool{}}
	g.saveLocked()
}

// ---------------------------------------------------------------- 판단

func (g *Guard) policyInput() policy.Input {
	now := g.now()
	date := policy.DateKey(now)
	d := map[string]int{}
	for k, v := range g.st.Distractions {
		if strings.HasPrefix(k, date+"_") {
			d[strings.TrimPrefix(k, date+"_")] = v
		}
	}
	return policy.Input{
		Now: now, Settings: g.st.Settings, Command: g.st.Command, Schedule: g.st.Schedule, DeviceID: g.cfg.DeviceID,
		Others: g.st.Others, Distractions: d, PinOverrideUntil: g.st.PinOverride, Previous: g.st.Reasons,
	}
}

func (g *Guard) decideLocked() policy.Output {
	// 형이 「잠금 모두 풀기」를 누르면 딴짓 기록을 용서한다
	if g.st.Command.ForgiveRev > g.st.ForgiveSeen {
		g.st.Distractions = map[string]int{}
		g.st.ForgiveSeen = g.st.Command.ForgiveRev
	}
	out := policy.Decide(g.policyInput())
	wasLocked := len(g.st.Reasons) > 0
	if g.cfg.Paired() && !policy.SameReasons(out.Reasons, g.st.Reasons) {
		switch {
		case out.Locked && !wasLocked:
			texts := make([]string, 0, len(out.Reasons))
			for _, r := range out.Reasons {
				texts = append(texts, policy.Describe(r, g.st.Settings))
			}
			text := strings.Join(texts, " / ")
			g.eventLocked("lock", "💻 PC 잠김: "+text, nil)
			prio := 4
			if len(out.Reasons) == 1 && out.Reasons[0].Type == "manual" {
				prio = 2 // 형이 직접 건 잠금은 조용히
			}
			g.pushLocked(remote.NtfyMsg{Title: "🔒 " + g.deviceName() + " 잠김", Message: text, Tags: []string{"lock"}, Priority: prio})
		case !out.Locked && wasLocked:
			g.eventLocked("unlock", "💻 PC 잠금 풀림", nil)
		}
	}
	g.st.Reasons = out.Reasons
	return out
}

func (g *Guard) protectionsLocked() {
	s := g.plat.Session()
	today := policy.DateKey(g.now())
	if g.st.AgentKillsDate != today {
		g.st.AgentKills = 0
		g.st.AgentKillsDate = today
	}
	key := fmt.Sprintf("%v|%v|%s", s.LoggedOn && s.IsAdmin, g.agentWebview, s.User)
	if key != g.st.ProtKey && g.st.ProtKey != "" && s.LoggedOn && s.IsAdmin {
		g.eventLocked("protection", "💻 관리자 계정("+s.User+")으로 로그인했어요. 이 계정은 지킴이를 끌 수 있어요", nil)
	}
	g.st.ProtKey = key
}

func (g *Guard) statusLocked() (model.DeviceStatus, string) {
	now := g.now()
	date := policy.DateKey(now)
	out := policy.Decide(g.policyInput())
	s := g.plat.Session()
	bat, charging := g.plat.Battery()
	items := map[string]model.ItemProgressSummary{}
	if g.st.Schedule != nil && g.st.Schedule.Date == date {
		for _, it := range g.st.Schedule.Items {
			if n := g.st.Distractions[date+"_"+it.ID]; n > 0 {
				items[it.ID] = model.ItemProgressSummary{Distractions: n}
			}
		}
	}
	act := g.st.Activity.Snapshot(now)
	cur := ""
	if out.Current != nil {
		cur = out.Current.ID
	}
	fg := ""
	if act.Current != nil {
		fg = act.Current.Label
	}
	agentAlive := g.agentRunning && now.UnixMilli()-g.lastReportAt < 20_000
	st := model.DeviceStatus{
		ID: g.cfg.DeviceID, Kind: "windows", Name: g.deviceName(), Model: g.plat.OSName(),
		LastSeen: now.UnixMilli(), AppVersion: Version, Battery: bat, Charging: charging,
		Locked: out.Locked, LockReasons: nonNil(out.Reasons), PinOverrideUntil: g.st.PinOverride, CurrentItemID: cur,
		Today: model.TodaySummary{Date: date, Items: items}, LastCommandRev: g.st.Command.Rev, ForegroundApp: fg,
		ClockSkewSec: g.clock.SkewSec(),
		Pc: &model.PcInfo{
			Protections: model.PcProtections{
				Service: true, Agent: agentAlive, AgentKills: g.st.AgentKills, StudentIsAdmin: s.LoggedOn && s.IsAdmin,
				Webview: g.agentWebview, UserName: s.User,
			},
			Activity: act,
		},
	}
	// 바뀌었을 때 바로 올릴지 판단하는 열쇠 (활동은 1분마다 올라가니 맨 앞 프로그램만 넣는다)
	b, _ := json.Marshal([]any{out.Locked, out.Reasons, g.st.PinOverride, cur, items, st.Pc.Protections, g.st.Command.Rev, fg})
	return st, string(b)
}

func nonNil(r []model.LockReason) []model.LockReason {
	if r == nil {
		return []model.LockReason{}
	}
	return r
}

// ---------------------------------------------------------------- 3초마다: 차단, 안내

// Enforce: 공부 시간에 막을 프로그램을 끄고, 일정 시작/끝 안내를 만든다. 인터넷 없이도 돈다.
func (g *Guard) Enforce() {
	g.mu.Lock()
	if !g.cfg.Paired() {
		g.mu.Unlock()
		return
	}
	out := g.decideLocked()
	s := g.st.Settings
	g.noticesLocked(out)
	g.mu.Unlock()

	var match func(string) bool
	switch {
	case out.Locked:
		// 잠겨 있을 때: 막을 프로그램 + 작업 관리자 (잠금 화면을 끄지 못하게)
		match = func(exe string) bool { return policy.BlockedApp(s, exe) || policy.NormExe(exe) == "taskmgr.exe" }
	case out.Study != nil && s.PcBlockDuringStudy:
		match = func(exe string) bool { return policy.BlockedApp(s, exe) }
	default:
		return
	}
	killed := g.plat.KillProcesses(match)
	if len(killed) == 0 {
		return
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	now := g.now()
	for _, exe := range killed {
		g.st.Activity.MarkBlocked(now, exe, "")
		if out.Study != nil && !out.Locked && policy.NormExe(exe) != "taskmgr.exe" {
			g.distractionLocked(out.Study, policy.AppLabel(exe)+" 실행")
		}
	}
	g.saveLocked()
}

func (g *Guard) noticesLocked(out policy.Output) {
	now := g.now()
	date := policy.DateKey(now)
	nowMin := policy.MinuteOfDay(now)
	if g.st.Schedule == nil || g.st.Schedule.Date != date {
		return
	}
	for k := range g.st.Noticed {
		if !strings.HasPrefix(k, date) {
			delete(g.st.Noticed, k)
		}
	}
	show := func(key, kind, title, text string) {
		if g.st.Noticed[key] {
			return
		}
		g.st.Noticed[key] = true
		g.noticeID++
		g.notice = &Notice{ID: g.noticeID, At: now.UnixMilli(), Kind: kind, Title: title, Text: text}
	}
	for _, it := range g.st.Schedule.Items {
		st, en := it.StartMin(), it.EndMin()
		if st < 0 || en <= st {
			continue
		}
		soon := en - g.st.Settings.RemindBeforeEndMin
		// 지난 지 2분이 넘은 안내는 띄우지 않는다 (PC를 늦게 켰을 때 한꺼번에 뜨지 않게)
		switch {
		case nowMin >= st && nowMin < st+2:
			show(date+"_"+it.ID+"_s", "start", "▶ "+it.Title+" 시작", fmt.Sprintf("%s까지예요.%s", it.End, studyHint(it, g.st.Settings)))
		case g.st.Settings.RemindBeforeEndMin > 0 && soon > st && nowMin >= soon && nowMin < soon+2:
			show(date+"_"+it.ID+"_r", "soon", "⏳ "+it.Title+" 곧 끝나요", fmt.Sprintf("%d분 남았어요.", en-nowMin))
		case nowMin >= en && nowMin < en+2:
			text := "수고했어요!"
			if it.NeedsProof() {
				text = "태블릿 스터디메이트로 인증해 주세요. 안 하면 잠겨요."
			}
			show(date+"_"+it.ID+"_e", "end", "⏰ "+it.Title+" 끝", text)
		}
	}
}

func studyHint(it model.ScheduleItem, s model.Settings) string {
	if it.IsStudy() && s.PcBlockDuringStudy {
		return " 게임·딴짓 사이트는 막혀요."
	}
	return ""
}

// distractionLocked: 공부 시간 딴짓 1번 (30초 안에 또 하면 같은 걸로 친다)
func (g *Guard) distractionLocked(item *model.ScheduleItem, what string) {
	now := g.now()
	key := policy.DateKey(now) + "_" + item.ID
	if now.UnixMilli()-g.st.LastDistraction[key] < 30_000 {
		return
	}
	g.st.LastDistraction[key] = now.UnixMilli()
	g.st.Distractions[key]++
	n := g.st.Distractions[key]
	g.eventLocked("distraction", fmt.Sprintf("💻 %s 시간에 %s → 막았어요 (%d번째)", item.Title, what, n), map[string]any{"itemId": item.ID, "what": what})
	g.noticeID++
	g.notice = &Notice{ID: g.noticeID, At: now.UnixMilli(), Kind: "block", Title: "⛔ 지금은 " + item.Title + " 시간", Text: what + "은(는) " + item.End + " 이후에 할 수 있어요."}
	if th := g.st.Settings.DistractionLockThreshold; th > 0 && n == th {
		g.pushLocked(remote.NtfyMsg{Title: "🎮 " + g.deviceName() + " 딴짓 " + fmt.Sprint(n) + "번", Message: item.Title + " 시간에 " + what, Tags: []string{"video_game"}, Priority: 4})
	}
}

// ---------------------------------------------------------------- 화면 쪽 프로그램과 주고받기

type WindowInfo struct {
	Hwnd  uint64 `json:"hwnd"`
	Exe   string `json:"exe"`
	Title string `json:"title"`
}

type Report struct {
	Foreground *WindowInfo  `json:"foreground"`
	Windows    []WindowInfo `json:"windows"`
	IdleSec    int          `json:"idleSec"`
	Webview    bool         `json:"webview"`
	Version    string       `json:"version"`
}

type ReportResult struct {
	Minimize []uint64 `json:"minimize"`
}

// HandleReport: 2초마다 오는 창 정보. 공부 시간이면 딴짓 창을 내리라고 답한다.
func (g *Guard) HandleReport(r Report) ReportResult {
	g.mu.Lock()
	defer g.mu.Unlock()
	now := g.now()
	g.lastReportAt = now.UnixMilli()
	g.agentWebview = r.Webview
	if !g.cfg.Paired() {
		return ReportResult{}
	}
	out := policy.Decide(g.policyInput())
	s := g.st.Settings
	res := ReportResult{Minimize: []uint64{}}
	fgBlocked := false
	if out.Study != nil && s.PcBlockDuringStudy && !out.Locked {
		for _, w := range r.Windows {
			kw := policy.DistractingTitle(s, w.Title)
			if kw == "" && !policy.BlockedApp(s, w.Exe) {
				continue
			}
			res.Minimize = append(res.Minimize, w.Hwnd)
			if r.Foreground != nil && r.Foreground.Hwnd == w.Hwnd {
				fgBlocked = true
			} else {
				g.st.Activity.MarkBlocked(now, w.Exe, w.Title)
			}
			what := kw
			if what == "" {
				what = policy.AppLabel(w.Exe)
			}
			g.distractionLocked(out.Study, what)
		}
	}
	if r.Foreground != nil {
		g.st.Activity.Observe(now, r.Foreground.Exe, r.Foreground.Title, r.IdleSec, fgBlocked)
		g.lastFgExe = r.Foreground.Exe
	} else {
		g.st.Activity.Observe(now, "", "", r.IdleSec, false)
	}
	return res
}

type ItemView struct {
	Start string `json:"start"`
	End   string `json:"end"`
	Title string `json:"title"`
	Kind  string `json:"kind"`
	Now   bool   `json:"now"`
	Proof bool   `json:"proof"`
}

type ReasonView struct {
	Type   string `json:"type"`
	Text   string `json:"text"`
	Source string `json:"source"`
	Since  int64  `json:"since"`
}

type AgentState struct {
	Paired           bool         `json:"paired"`
	Now              int64        `json:"now"`
	DeviceName       string       `json:"deviceName"`
	StudentName      string       `json:"studentName"`
	ManagerName      string       `json:"managerName"`
	Locked           bool         `json:"locked"`
	Reasons          []ReasonView `json:"reasons"`
	PinOverrideUntil int64        `json:"pinOverrideUntil"`
	PinBlockedUntil  int64        `json:"pinBlockedUntil"`
	PinSet           bool         `json:"pinSet"`
	Study            *ItemView    `json:"study"`
	Next             *ItemView    `json:"next"`
	Items            []ItemView   `json:"items"`
	Notice           *Notice      `json:"notice"`
	UnlockRequestAt  int64        `json:"unlockRequestAt"`
	Online           bool         `json:"online"`
	Version          string       `json:"version"`
}

func view(it *model.ScheduleItem, nowMin int) *ItemView {
	if it == nil {
		return nil
	}
	return &ItemView{Start: it.Start, End: it.End, Title: it.Title, Kind: it.Kind, Now: nowMin >= it.StartMin() && nowMin < it.EndMin(), Proof: it.NeedsProof()}
}

func (g *Guard) State() AgentState {
	g.mu.Lock()
	defer g.mu.Unlock()
	now := g.now()
	st := AgentState{Paired: g.cfg.Paired(), Now: now.UnixMilli(), Version: Version, Reasons: []ReasonView{}, Items: []ItemView{}}
	if !st.Paired {
		return st
	}
	out := policy.Decide(g.policyInput())
	nowMin := policy.MinuteOfDay(now)
	s := g.st.Settings
	st.DeviceName, st.StudentName, st.ManagerName = g.deviceName(), s.StudentName, s.ManagerName
	st.Locked = out.Locked
	for _, r := range out.Reasons {
		st.Reasons = append(st.Reasons, ReasonView{Type: r.Type, Text: policy.Describe(r, s), Source: r.Source, Since: r.Since})
	}
	st.PinOverrideUntil, st.PinBlockedUntil, st.PinSet = g.st.PinOverride, g.st.PinBlockedUntil, s.PinHash != ""
	st.Study = view(out.Study, nowMin)
	st.Next = view(out.Next, nowMin)
	if g.st.Schedule != nil && g.st.Schedule.Date == policy.DateKey(now) {
		for i := range g.st.Schedule.Items {
			st.Items = append(st.Items, *view(&g.st.Schedule.Items[i], nowMin))
		}
	}
	st.Notice = g.notice
	st.UnlockRequestAt = g.st.UnlockReqAt
	st.Online = now.UnixMilli()-g.st.LastSyncOk < 120_000
	return st
}

type Result struct {
	OK      bool   `json:"ok"`
	Message string `json:"message"`
}

var errNotPaired = errors.New("not paired")

// Pin: 엄마 PIN. 맞으면 정해진 시간 동안 잠금과 차단을 끈다. 5번 틀리면 5분 동안 못 넣는다.
func (g *Guard) Pin(pin string) Result {
	g.mu.Lock()
	defer g.mu.Unlock()
	if !g.cfg.Paired() {
		return Result{false, "연결이 안 돼 있어요"}
	}
	now := g.now().UnixMilli()
	s := g.st.Settings
	if now < g.st.PinBlockedUntil {
		return Result{false, fmt.Sprintf("너무 많이 틀렸어요. %d분 뒤에 다시 해 주세요.", (g.st.PinBlockedUntil-now)/60000+1)}
	}
	if s.PinHash == "" {
		return Result{false, "PIN이 아직 정해지지 않았어요"}
	}
	if !policy.CheckPin(s, strings.TrimSpace(pin)) {
		g.st.PinFailures++
		msg := "PIN이 틀렸어요"
		if g.st.PinFailures >= 5 {
			g.st.PinFailures = 0
			g.st.PinBlockedUntil = now + 5*60_000
			msg = "5번 틀려서 5분 동안 못 넣어요"
			g.eventLocked("tamper", "💻 엄마 PIN을 5번 틀렸어요", nil)
			g.pushLocked(remote.NtfyMsg{Title: "🚨 " + g.deviceName() + " PIN 5번 틀림", Message: "누군가 PC에서 엄마 PIN을 맞혀 보고 있어요", Tags: []string{"rotating_light"}, Priority: 4})
		}
		g.saveLocked()
		return Result{false, msg}
	}
	g.st.PinFailures = 0
	g.st.PinOverride = now + int64(s.PinUnlockMinutes)*60_000
	date := policy.DateKey(g.now())
	for k := range g.st.Distractions {
		if strings.HasPrefix(k, date+"_") {
			delete(g.st.Distractions, k)
		}
	}
	until := time.UnixMilli(g.st.PinOverride).In(policy.KST).Format("15:04")
	g.eventLocked("pin_unlock", fmt.Sprintf("💻 엄마 PIN으로 PC 잠금 해제 (%s까지)", until), nil)
	g.pushLocked(remote.NtfyMsg{Title: "🔑 " + g.deviceName() + " 엄마 PIN 해제", Message: until + "까지 잠금과 차단이 꺼져요", Tags: []string{"key"}, Priority: 3})
	g.decideLocked()
	g.saveLocked()
	go g.Kick()
	return Result{true, until + "까지 풀렸어요"}
}

// UnlockRequest: 잠금 화면에서 형에게 보내는 부탁 (3분에 한 번)
func (g *Guard) UnlockRequest(text string) Result {
	g.mu.Lock()
	defer g.mu.Unlock()
	if !g.cfg.Paired() {
		return Result{false, "연결이 안 돼 있어요"}
	}
	now := g.now().UnixMilli()
	if now-g.st.UnlockReqAt < 3*60_000 {
		return Result{false, "조금 전에 보냈어요. 3분 뒤에 다시 보낼 수 있어요."}
	}
	text = strings.TrimSpace(text)
	if r := []rune(text); len(r) > 200 {
		text = string(r[:200])
	}
	if text == "" {
		text = "잠금을 풀어 주세요"
	}
	g.st.UnlockReqAt = now
	g.eventLocked("unlock_request", "💻 "+text, nil)
	g.pushLocked(remote.NtfyMsg{Title: "🙏 " + g.st.Settings.StudentName + " 잠금 해제 요청 (" + g.deviceName() + ")", Message: text, Tags: []string{"pray"}, Priority: 4})
	g.saveLocked()
	go g.Kick()
	return Result{true, g.st.Settings.ManagerName + "에게 보냈어요"}
}

// ---------------------------------------------------------------- 서비스가 화면 쪽 프로그램을 지켜보며 부른다

// LastReportAt: 화면 쪽 프로그램이 마지막으로 창 정보를 보낸 때. 켜자마자 죽은 건지 잘 돌다 꺼진 건지 가른다.
func (g *Guard) LastReportAt() int64 {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.lastReportAt
}

func (g *Guard) SetAgentRunning(running bool) {
	g.mu.Lock()
	g.agentRunning = running
	g.mu.Unlock()
}

// OnAgentKilled: 화면 쪽 프로그램이 로그아웃이 아닌데 꺼졌다 (작업 관리자 등). 서비스가 바로 다시 켠다.
func (g *Guard) OnAgentKilled(user string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if !g.cfg.Paired() {
		return
	}
	today := policy.DateKey(g.now())
	if g.st.AgentKillsDate != today {
		g.st.AgentKills = 0
		g.st.AgentKillsDate = today
	}
	g.st.AgentKills++
	g.eventLocked("tamper", fmt.Sprintf("💻 PC 지킴이 화면을 강제로 껐어요 (%s, 오늘 %d번째) → 다시 켰어요", user, g.st.AgentKills), nil)
	now := g.now().UnixMilli()
	if now-g.st.LastTamperPush > 10*60_000 {
		g.st.LastTamperPush = now
		g.pushLocked(remote.NtfyMsg{Title: "🚨 " + g.deviceName() + " 지킴이 강제 종료", Message: "작업 관리자 등으로 지킴이를 끄려고 했어요. 바로 다시 켜졌어요.", Tags: []string{"rotating_light"}, Priority: 4})
	}
	g.saveLocked()
	go g.Kick()
}

// OnServiceStopping: 관리자가 서비스를 멈출 때 (동생 계정은 못 한다)
func (g *Guard) OnServiceStopping(ctx context.Context, shutdown bool) {
	g.mu.Lock()
	_, err := os.Stat(filepath.Join(g.dir, UninstallMarker))
	uninstalling := err == nil
	if g.cfg.Paired() && !shutdown && !uninstalling {
		g.eventLocked("tamper", "💻 PC 지킴이 서비스가 멈췄어요 (관리자 권한으로 멈춤)", nil)
		g.pushLocked(remote.NtfyMsg{Title: "🚨 " + g.deviceName() + " 지킴이 멈춤", Message: "관리자 계정으로 PC 지킴이를 멈췄어요.", Tags: []string{"rotating_light"}, Priority: 4})
	}
	g.saveLocked()
	g.mu.Unlock()
	if !shutdown {
		c, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		g.flushOutbox(c)
	}
}

// UninstallMarker: 제거하는 중이면 서비스가 멈출 때 「멈췄어요」 알림을 또 보내지 않는다
const UninstallMarker = "uninstalling"

// NotifyUninstall: 관리자 계정으로 지킴이를 지울 때. 형에게 바로 알리고 보낸다.
func (g *Guard) NotifyUninstall(ctx context.Context, by string) {
	g.mu.Lock()
	if !g.cfg.Paired() {
		g.mu.Unlock()
		return
	}
	_ = os.WriteFile(filepath.Join(g.dir, UninstallMarker), []byte(by), 0o600)
	g.eventLocked("tamper", "💻 PC 지킴이를 지웠어요 ("+by+" 계정)", nil)
	g.pushLocked(remote.NtfyMsg{Title: "🚨 " + g.deviceName() + " 지킴이 제거", Message: by + " 계정으로 PC 지킴이를 지웠어요. 이제 이 PC는 관리되지 않아요.", Tags: []string{"rotating_light"}, Priority: 4})
	g.saveLocked()
	g.mu.Unlock()
	c, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	g.flushOutbox(c)
}

// ClearUninstallMarker: 다시 설치할 때
func ClearUninstallMarker(dir string) { _ = os.Remove(filepath.Join(dir, UninstallMarker)) }

// ---------------------------------------------------------------- 기록, 알림, 보낼 것 모아두기

func (g *Guard) eventLocked(typ, text string, data map[string]any) {
	now := g.now()
	if data == nil {
		data = map[string]any{}
	}
	b, _ := json.Marshal(data)
	g.st.Outbox = append(g.st.Outbox, outOp{
		Kind: "fs", Path: "events/" + randomID(20),
		Strings: map[string]string{"date": policy.DateKey(now), "type": typ, "text": text, "data": string(b), "deviceId": g.cfg.DeviceID},
		Ints:    map[string]int64{"at": now.UnixMilli()},
		At:      now.UnixMilli(),
	})
	g.trimOutbox()
}

func (g *Guard) pushLocked(m remote.NtfyMsg) {
	g.st.Outbox = append(g.st.Outbox, outOp{Kind: "ntfy", Ntfy: &m, At: g.now().UnixMilli()})
	g.trimOutbox()
}

func (g *Guard) trimOutbox() {
	if len(g.st.Outbox) > 300 {
		g.st.Outbox = g.st.Outbox[len(g.st.Outbox)-300:]
	}
}

func (g *Guard) flushOutbox(ctx context.Context) {
	g.mu.Lock()
	ops := append([]outOp(nil), g.st.Outbox...)
	s := g.st.Settings
	paired := g.cfg.Paired()
	g.mu.Unlock()
	if !paired || len(ops) == 0 {
		return
	}
	g.mu.Lock()
	fs := g.firestore()
	g.mu.Unlock()
	done := 0
	for _, op := range ops {
		var err error
		switch op.Kind {
		case "fs":
			err = fs.Set(ctx, op.Path, op.Strings, op.Ints)
		case "ntfy":
			if g.now().UnixMilli()-op.At > 24*3600_000 {
				err = nil // 하루 지난 알림은 버린다
			} else if op.Ntfy != nil {
				err = remote.SendNtfy(ctx, g.hc, s.NtfyServer, s.NtfyTopic, s.ManagerURL, *op.Ntfy)
			}
		}
		if err != nil && remote.Retryable(err) {
			break // 인터넷이 끊겼으면 다음에 순서대로 다시
		}
		done++
	}
	g.mu.Lock()
	// 보내는 동안 새로 쌓인 것은 남긴다
	if done > 0 && len(g.st.Outbox) >= done {
		g.st.Outbox = g.st.Outbox[done:]
	}
	g.mu.Unlock()
}
