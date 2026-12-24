// Package guard: PC 지킴이 서비스의 본체. 윈도우 API는 Platform 뒤에 숨겨서 리눅스에서도 테스트한다.
//
// 서비스(관리자 권한, 학생 계정으로 못 끔)가 이 Guard 를 돌리고, 로그인한 화면 쪽 프로그램(agent)은
// 127.0.0.1 HTTP 로 상태를 받아 잠금 화면을 띄우고 맨 앞 창 정보를 보낸다.
package guard

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"maps"
	"math/big"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"studymate/pc/internal/ai"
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

// pushMsg: 선생님에게 갈 알림 한 건
type pushMsg struct {
	Title    string
	Message  string
	Priority int
}

type outOp struct {
	Kind    string            `json:"kind"` // fs (예전 버전이 남긴 다른 종류는 보내지 않고 지운다)
	Path    string            `json:"path,omitempty"`
	Strings map[string]string `json:"strings,omitempty"`
	Ints    map[string]int64  `json:"ints,omitempty"`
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
	// 선생님이 저장한 흔적(명령 번호) 없이 느슨해진 일정. 잠깐 뒤에도 그대로면 선생님에게 알린다 (oddEditLocked)
	OddEdit     string `json:"oddEdit"`
	OddEditAt   int64  `json:"oddEditAt"`
	ScheduleRev int64  `json:"scheduleRev"` // Schedule 을 받았을 때의 명령 번호 (명령만 받고 끊긴 때와 헷갈리지 않게)
	ClockOffset int64  `json:"clockOffset"`
	ForgiveSeen int64  `json:"forgiveSeen"`
	// 딴짓: key = 날짜_일정id
	Distractions    map[string]int     `json:"distractions"`
	LastDistraction map[string]int64   `json:"lastDistraction"`
	DistractionWhat map[string]string  `json:"distractionWhat"`
	PinOverride     int64              `json:"pinOverrideUntil"`
	PinFailures     int                `json:"pinFailures"`
	PinBlockedUntil int64              `json:"pinBlockedUntil"`
	PinBlocks       int                `json:"pinBlocks"` // 연달아 막힌 횟수 (막는 시간이 길어진다)
	Reasons         []model.LockReason `json:"reasons"`
	SoftReasons     []model.LockReason `json:"softReasons"`
	AppliedMode     string             `json:"appliedMode"`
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
	// AI 판단: key = app:실행파일 | page:페이지 제목
	AiApps      map[string]model.AiAppVerdict `json:"aiApps"`
	AiCallsDate string                        `json:"aiCallsDate"`
	AiCalls     int                           `json:"aiCalls"`
}

// Notice: 화면 오른쪽 아래에 잠깐 띄우는 안내
type Notice struct {
	ID    int64  `json:"id"`
	At    int64  `json:"at"`
	Kind  string `json:"kind"` // start | soon | end | block | warn(집중 시간 오락 경고: 가운데에 크게)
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
	fetchedOnce   bool

	// AI 판단 (키는 메모리에만 둔다. 화면 쪽 API로는 절대 내보내지 않는다)
	apiKey      string
	aiRoute     model.AiRoute // 프로그램·사이트 판단에 쓸 회사·모델 (기능별 AI 설정을 따른다)
	aiClient    *ai.Client
	aiClientKey string
	AIBaseURL   string     // 테스트용
	Classifier  Classifier // 테스트용
	aiInFlight  map[string]bool
	aiFailedAt  map[string]time.Time
	aiWG        sync.WaitGroup
	fgKey       string
	fgSince     time.Time
	flips       int // 맨 앞 창이 모르는 것으로 내리 바뀐 횟수
	flipsAsked  time.Time

	// 브라우저마다 마지막으로 맨 앞에 있던 페이지 제목, 작은 창(PIP)마다 그 창이 처음 보였을 때의 페이지 제목
	lastPage map[string]string
	pipPages map[uint64][]string
}

func New(dir string, plat Platform) *Guard {
	g := &Guard{dir: dir, plat: plat, hc: &http.Client{Timeout: 20 * time.Second}, kick: make(chan struct{}, 1), agentWebview: true,
		aiInFlight: map[string]bool{}, aiFailedAt: map[string]time.Time{}, lastPage: map[string]string{}, pipPages: map[uint64][]string{}}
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
	if g.st.DistractionWhat == nil {
		g.st.DistractionWhat = map[string]string{}
	}
	if g.st.AiApps == nil {
		g.st.AiApps = map[string]model.AiAppVerdict{}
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
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, err = f.Write(b)
	// 저장 직후 전원을 꺼도 빈 파일이 되지 않게 디스크까지 쓰고 나서 바꾼다
	if err := errors.Join(err, f.Sync(), f.Close()); err != nil {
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
	// 인터넷이 먹통이면 Sync 한 번이 40초까지 걸린다. 그동안에도 3초마다 막아야 하니 따로 돌린다
	synced := make(chan struct{})
	go func() {
		defer close(synced)
		t := time.NewTicker(15 * time.Second)
		defer t.Stop()
		for {
			g.Sync(ctx)
			select {
			case <-ctx.Done():
				return
			case <-t.C:
			case <-g.kick:
			}
		}
	}()
	local := time.NewTicker(3 * time.Second)
	defer local.Stop()
	for {
		select {
		case <-ctx.Done():
			<-synced
			return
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
		g.pushLocked(pushMsg{Title: "📱 " + g.st.Settings.StudentName + ": 새 기기가 연결됐어요", Message: "PC " + g.deviceName() + ". 모르는 기기면 설정 → 기기 → 「연결 코드 새로 만들기」를 눌러 주세요.", Priority: 3})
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
	g.mu.Lock()
	if !ok {
		cmd = g.st.Command // 망가졌거나 사라졌으면 마지막 것을 지킨다. 빈 명령으로 보면 선생님이 건 잠금이 풀린다
	}
	full := cmd.Rev != g.st.Command.Rev || g.st.FetchedDate != date || now.UnixMilli()-g.st.LastFetchAt > 10*60_000 || !g.fetchedOnce
	sameRev := cmd.Rev == g.st.ScheduleRev
	g.oddEditLocked(sameRev, now.UnixMilli())
	g.st.Command = cmd
	g.st.LastSyncOk = now.UnixMilli()
	g.st.LastError = ""
	follow := g.st.Settings.PcFollowTablet
	if full {
		g.st.LastFetchAt = 0 // 끝까지 받아야 다시 적는다. 중간에 끊기면 다음 동기화 때 처음부터 다시 받는다
	}
	g.mu.Unlock()

	if full {
		// 운영자가 막은 공간이면(서비스 모드) 연결이 끊긴 것과 똑같이 멈춘다
		if m, err := fs.Get(ctx, "config/meta"); err == nil && m != nil && m.Strings["blocked"] != "" {
			g.mu.Lock()
			g.st.Command.Revoked = append(g.st.Command.Revoked, myID)
			g.mu.Unlock()
			return
		}
		d, settingsErr := fs.Get(ctx, "config/settings")
		if settingsErr == nil && d != nil {
			if s, err := model.ParseSettings(d.Data()); err == nil {
				g.mu.Lock()
				g.st.Settings = s
				follow = s.PcFollowTablet
				g.mu.Unlock()
			}
		}
		g.mu.Lock()
		wantKey := g.st.Settings.AiAppCheck
		g.mu.Unlock()
		if wantKey {
			var sec model.Secrets
			if found, err := fs.GetJSON(ctx, "config/secrets", &sec); err == nil {
				g.mu.Lock()
				if !found {
					sec = model.Secrets{}
				}
				g.aiRoute = model.ResolveAI(g.st.Settings, sec, model.FeatureApps)
				g.apiKey = strings.TrimSpace(sec.KeyFor(g.aiRoute.Provider))
				g.mu.Unlock()
			}
		}
		var sch model.Schedule
		found, err := fs.GetJSON(ctx, "schedules/"+date, &sch)
		if err == nil {
			g.mu.Lock()
			if !found {
				sch = model.Schedule{}
			}
			if len(sch.Items) > model.MaxItems { // 지어낸 일정 수천 줄로 화면이 굳지 않게
				sch.Items = sch.Items[:model.MaxItems]
			}
			// 선생님이 저장하면 명령 번호가 꼭 오른다. 번호는 그대로인데 일정만 느슨해졌으면 다른 곳에서 바꾼 것이다
			if old := g.st.Schedule; sameRev && old != nil && g.st.FetchedDate == date && g.Mode() == model.ModeStrong {
				if odd := policy.Weakened(old.Items, sch.Items); len(odd) > 0 {
					g.st.OddEdit, g.st.OddEditAt = strings.Join(odd, "\n"), now.UnixMilli()
				}
			}
			if found {
				sch.Date = date // 문서 이름을 믿는다. 안에 적힌 날짜만 바꿔서 일정이 없는 날처럼 만들지 못하게
				g.st.Schedule = &sch
			} else {
				g.st.Schedule = nil
			}
			g.st.FetchedDate = date
			g.st.ScheduleRev = cmd.Rev
			if settingsErr == nil {
				g.st.LastFetchAt = now.UnixMilli()
			}
			g.fetchedOnce = true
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
					ds.ID = d.ID // 안에 이 PC 의 번호를 적어 두면 태블릿 잠금을 따라가지 않게 되므로 문서 이름을 믿는다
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

// oddEditLocked: 연결 코드를 뜯어내서 일정을 몰래 비우는 것을 알린다 (태블릿 Sync.reportOddEdit 와 같다).
// 선생님 앱은 일정을 쓰고 나서 번호를 올리니, 그 사이에 읽었을 수 있어 2분 기다려 본다
func (g *Guard) oddEditLocked(sameRev bool, now int64) {
	if g.st.OddEdit == "" || (sameRev && now-g.st.OddEditAt < 2*60_000) {
		return
	}
	odd := g.st.OddEdit
	g.st.OddEdit = ""
	if !sameRev {
		return
	}
	g.eventLocked("tamper", "💻 선생님 앱이 아닌 곳에서 일정이 바뀌었어요: "+strings.ReplaceAll(odd, "\n", ", "), nil)
	g.pushLocked(pushMsg{Title: "⚠️ " + g.st.Settings.StudentName + ": 다른 곳에서 일정이 바뀌었어요", Message: "없어졌거나 느슨해진 일정\n" + cut(odd, 300) + "\n학생이 앱에서 고친 게 아니면 설정 → 기기 → 「연결 코드 새로 만들기」를 눌러 주세요.", Priority: 4})
}

// shortErr: 화면에 보일 이유만. url.Error 는 주소(공간 번호가 들어 있다)로 80자를 다 채우므로 속 이유를 꺼낸다
func shortErr(err error) string {
	var ue *url.Error
	if errors.As(err, &ue) {
		err = ue.Err
	}
	r := []rune(err.Error())
	if len(r) > 80 {
		r = r[:80]
	}
	return string(r)
}

func (g *Guard) deviceName() string {
	if g.cfg.DeviceName != "" {
		return g.cfg.DeviceName
	}
	return "PC"
}

// 선생님이 매니저에서 이 PC 연결을 끊었다: 잠금·차단을 멈춘다.
func (g *Guard) revoked(ctx context.Context) {
	g.mu.Lock()
	g.eventLocked("unpaired", "💻 선생님이 "+g.deviceName()+" 연결을 끊었어요", nil)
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
	what := map[string]string{}
	for k, v := range g.st.DistractionWhat {
		if strings.HasPrefix(k, date+"_") {
			what[strings.TrimPrefix(k, date+"_")] = v
		}
	}
	return policy.Input{
		Now: now, Settings: g.st.Settings, Command: g.st.Command, Schedule: g.st.Schedule, DeviceID: g.cfg.DeviceID,
		Others: g.st.Others, Distractions: d, DistractionWhat: what, PinOverrideUntil: g.st.PinOverride, Previous: g.st.Reasons,
	}
}

// Mode: 이 PC 관리 강도. 선생님이 매니저에서 정한 값 → 연결 코드 → 강하게
func (g *Guard) Mode() string {
	if m := model.NormMode(g.st.Command.DeviceModes[g.cfg.DeviceID]); m != "" {
		return m
	}
	if m := model.NormMode(g.cfg.Pairing.Mode); m != "" {
		return m
	}
	return model.ModeStrong
}

// decide: 정책 판단에 관리 강도를 얹는다. 약하게·과외용은 잠그지 않고(Soft 로 옮김), 과외용은 오락도 막지 않는다
func (g *Guard) decide() policy.Output {
	in := g.policyInput()
	out := policy.Decide(in)
	mode := g.Mode()
	if mode != model.ModeStrong {
		out.Soft = out.Reasons
		out.Reasons = nil
		out.Locked = false
	}
	if mode == model.ModeTutor {
		out.Focus = nil
	}
	return out
}

func (g *Guard) decideLocked() policy.Output {
	// 선생님이 「잠금 모두 풀기」를 누르면 딴짓 기록을 용서한다
	if g.st.Command.ForgiveRev > g.st.ForgiveSeen {
		g.st.Distractions = map[string]int{}
		g.st.DistractionWhat = map[string]string{}
		g.st.ForgiveSeen = g.st.Command.ForgiveRev
	}
	out := g.decide()
	if mode := g.Mode(); mode != g.st.AppliedMode {
		if g.st.AppliedMode != "" && g.cfg.Paired() {
			g.eventLocked("mode", "💻 관리 방식: "+model.ModeLabel(g.st.AppliedMode)+" → "+model.ModeLabel(mode), nil)
			g.noticeID++
			g.notice = &Notice{ID: g.noticeID, At: g.now().UnixMilli(), Kind: "start", Title: "관리 방식이 바뀌었어요", Text: model.ModeLabel(mode)}
		}
		g.st.AppliedMode = mode
	}
	if g.cfg.Paired() {
		prev := map[string]bool{}
		for _, r := range g.st.SoftReasons {
			prev[r.Type+":"+r.ItemID] = true
		}
		var added []string
		for _, r := range out.Soft {
			if !prev[r.Type+":"+r.ItemID] {
				added = append(added, policy.Describe(r, g.st.Settings))
			}
		}
		if len(added) > 0 {
			text := strings.Join(added, " / ")
			g.eventLocked("report", "💻 "+text, map[string]any{"mode": g.Mode()})
			g.pushLocked(pushMsg{Title: "📣 " + g.deviceName() + " 알림", Message: text, Priority: 3})
		}
	}
	g.st.SoftReasons = out.Soft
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
				prio = 2 // 선생님이 직접 건 잠금은 조용히
			}
			g.pushLocked(pushMsg{Title: "🔒 " + g.deviceName() + " 잠김", Message: text, Priority: prio})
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
	out := g.decide()
	tutor := g.Mode() == model.ModeTutor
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
	if tutor {
		act = model.PcActivity{} // 과외용: 무엇을 하는지 보내지 않는다
	}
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
		AiApps:       g.aiListLocked(),
		Mode:         g.Mode(),
		PinV:         2,
		Pc: &model.PcInfo{
			Protections: model.PcProtections{
				Service: true, Agent: agentAlive, AgentKills: g.st.AgentKills, StudentIsAdmin: s.LoggedOn && s.IsAdmin,
				Webview: g.agentWebview, UserName: s.User,
			},
			Activity: act,
		},
	}
	// 바뀌었을 때 바로 올릴지 판단하는 열쇠 (활동은 1분마다 올라가니 맨 앞 프로그램만 넣는다)
	b, _ := json.Marshal([]any{out.Locked, out.Reasons, out.Soft, st.Mode, g.st.PinOverride, cur, items, st.Pc.Protections, g.st.Command.Rev, fg, len(st.AiApps), aiLatest(st.AiApps)})
	return st, string(b)
}

func nonNil(r []model.LockReason) []model.LockReason {
	if r == nil {
		return []model.LockReason{}
	}
	return r
}

// ---------------------------------------------------------------- 3초마다: 차단, 안내

// overlays: 잠금 화면보다 위에 뜰 수 있는 윈도우 부품. 게임 바(고정한 위젯)와 위젯 판(Win+W, 뉴스와 동영상)
var overlays = []string{"gamebar.exe", "widgets.exe", "widgetboard.exe"}

// Enforce: 집중 시간에 막을 프로그램을 끄고, 일정 시작/끝 안내를 만든다. 인터넷 없이도 돈다.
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
		// 잠겨 있을 때: 막을 프로그램 + 작업 관리자 (잠금 화면을 끄지 못하게) + 게임 바와 위젯 판
		match = func(exe string) bool {
			e := policy.NormExe(exe)
			return policy.BlockedApp(s, exe) || e == "taskmgr.exe" || slices.Contains(overlays, e)
		}
	case out.Focus != nil && s.PcBlockDuringStudy:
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
		if slices.Contains(overlays, policy.NormExe(exe)) && !policy.BlockedApp(s, exe) {
			continue // 뒤에서 늘 도는 프로그램이라 학생이 켠 것이 아닐 수 있다
		}
		g.st.Activity.MarkBlocked(now, exe, "")
		if out.Focus != nil && !out.Locked && policy.NormExe(exe) != "taskmgr.exe" {
			g.distractionLocked(out.Focus, policy.AppLabel(exe)+" 실행", "list")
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
			show(date+"_"+it.ID+"_s", "start", it.Title+" 시작", fmt.Sprintf("%s까지예요.%s", it.End, studyHint(it, g.st.Settings, g.Mode())))
		case g.st.Settings.RemindBeforeEndMin > 0 && soon > st && nowMin >= soon && nowMin < soon+2:
			show(date+"_"+it.ID+"_r", "soon", it.Title+" 곧 끝나요", fmt.Sprintf("%d분 남았어요.", en-nowMin))
		case nowMin >= en && nowMin < en+2:
			text := "수고했어요!"
			if it.NeedsProof() {
				text = "태블릿 스터디메이트로 인증해 주세요."
				if g.Mode() == model.ModeStrong {
					text += " 안 하면 잠겨요."
				}
			}
			show(date+"_"+it.ID+"_e", "end", it.Title+" 끝", text)
		}
	}
}

func studyHint(it model.ScheduleItem, s model.Settings, mode string) string {
	if mode == model.ModeTutor {
		return ""
	}
	if it.IsFocus() && s.PcBlockDuringStudy {
		if w := policy.WarningsBeforeLock(s); w > 0 && mode == model.ModeWeak {
			return fmt.Sprintf(" 쉬는 시간이 아니라서 게임·유튜브 같은 오락은 막혀요 (경고 %d번 뒤 %s한테 알림).", w, s.ManagerName)
		}
		if w := policy.WarningsBeforeLock(s); w > 0 {
			return fmt.Sprintf(" 쉬는 시간이 아니라서 게임·유튜브 같은 오락은 막혀요 (경고 %d번 뒤 잠금).", w)
		}
		return " 쉬는 시간이 아니라서 게임·유튜브 같은 오락은 막혀요."
	}
	return ""
}

// distractionLocked: 집중 시간 오락 1번 (30초 안에 또 하면 같은 걸로 친다).
// 먼저 PC 화면에 경고를 띄우고(선생님한테는 기록만), 경고를 다 쓰고 또 하면 잠근다 — 잠길 때 decideLocked 가 선생님한테 알린다.
// why: list(선생님이 정한 목록) | ai(AI 판단) | named(창 이름으로 제목을 가림)
func (g *Guard) distractionLocked(item *model.ScheduleItem, what, why string) {
	now := g.now()
	key := policy.DateKey(now) + "_" + item.ID
	if now.UnixMilli()-g.st.LastDistraction[key] < 30_000 {
		return
	}
	s := g.st.Settings
	g.st.LastDistraction[key] = now.UnixMilli()
	g.st.Distractions[key]++
	g.st.DistractionWhat[key] = what
	n := g.st.Distractions[key]
	locks := policy.DistractionLocks(s, n)
	warns := policy.WarningsBeforeLock(s)
	strong := g.Mode() == model.ModeStrong
	var step string
	switch {
	case locks && !strong:
		step = fmt.Sprintf("📣 %d번째라 %s한테 알림 (잠금 없음)", n, s.ManagerName)
	case locks:
		step = fmt.Sprintf("🔒 %d번째라 잠금", n)
	case warns < 0:
		step = fmt.Sprintf("⚠️ 경고 (%d번째, 잠금은 꺼져 있음)", n)
	default:
		step = fmt.Sprintf("⚠️ 경고 %d/%d", n, warns)
	}
	tag := ""
	if why == "ai" {
		tag = " · 🤖 AI 판단"
	}
	data := map[string]any{"itemId": item.ID, "what": what, "count": n, "why": why}
	if locks && strong {
		data["locked"] = true
	} else {
		data["warn"] = n
	}
	g.eventLocked("distraction", fmt.Sprintf("💻 「%s」 시간에 %s → %s%s", item.Title, what, step, tag), data)

	g.noticeID++
	nt := &Notice{ID: g.noticeID, At: now.UnixMilli(), Kind: "warn"}
	it := model.Josa(what, "은", "는")
	left := s.DistractionLockThreshold - n
	then := "PC가 잠기고 " + s.ManagerName + "한테 알림이 가요"
	if !strong {
		then = s.ManagerName + "한테 알림이 가요"
	}
	switch {
	case locks && !strong:
		nt.Title = fmt.Sprintf("%d번째라 %s한테 알렸어요", n, s.ManagerName)
		nt.Text = "지금은 「" + item.Title + "」 시간이에요. " + it + " 쉬는 시간에 해요."
	case locks:
		nt.Kind = "block"
		nt.Title = fmt.Sprintf("%d번째라 PC가 잠겨요", n)
		nt.Text = fmt.Sprintf("경고를 %d번 받고도 또 해서 잠기고 %s한테 알림이 가요.", n-1, s.ManagerName)
	case warns < 0:
		nt.Title = "지금은 「" + item.Title + "」 시간이에요"
		nt.Text = it + " 쉬는 시간에 해요. 몇 번 했는지는 " + model.Josa(s.ManagerName, "이", "가") + " 볼 수 있어요."
	default:
		nt.Title = fmt.Sprintf("경고 %d/%d — 지금은 「%s」 시간 (~%s)", n, warns, item.Title, item.End)
		if left == 1 {
			nt.Text = it + " 쉬는 시간에 해요. 한 번 더 하면 " + then + "."
		} else {
			nt.Text = fmt.Sprintf("%s 쉬는 시간에 해요. 앞으로 %d번 더 하면 %s.", it, left, then)
		}
	}
	if why == "named" {
		nt.Text = "브라우저에서 창 이름을 지우면 다시 쓸 수 있어요. " + nt.Text
	}
	g.notice = nt
}

func aiLatest(l []model.AiAppVerdict) int64 {
	if len(l) == 0 {
		return 0
	}
	return l[0].At
}

// ---------------------------------------------------------------- 화면 쪽 프로그램과 주고받기

type WindowInfo struct {
	Hwnd  uint64 `json:"hwnd"`
	Exe   string `json:"exe"`
	Title string `json:"title"`
	Named bool   `json:"named,omitempty"` // 학생이 붙인 창 이름에 페이지 제목이 가려진 창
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

// HandleReport: 2초마다 오는 창 정보. 집중 시간이면 오락 창을 내리라고 답하고, 목록에 없는 맨 앞 창은 AI에게 묻는다.
func (g *Guard) HandleReport(r Report) ReportResult {
	g.mu.Lock()
	defer g.mu.Unlock()
	now := g.now()
	g.lastReportAt = now.UnixMilli()
	g.agentWebview = r.Webview
	if !g.cfg.Paired() {
		return ReportResult{}
	}
	out := g.decide()
	s := g.st.Settings
	res := ReportResult{Minimize: []uint64{}}
	fgBlocked := false
	// 제목이 없거나 다른 창에 딸린 창은 목록에 없다. 맨 앞에 있으면 그것도 본다
	if f := r.Foreground; f != nil && !slices.ContainsFunc(r.Windows, func(w WindowInfo) bool { return w.Hwnd == f.Hwnd }) {
		r.Windows = append(r.Windows, *f)
	}
	if g.Mode() != model.ModeTutor {
		g.notePipLocked(r)
	}
	if out.Focus != nil && s.PcBlockDuringStudy && !out.Locked {
		for _, w := range r.Windows {
			what, why := g.distractingWindowLocked(s, w)
			for _, page := range g.pipPages[w.Hwnd] {
				if what == "" && policy.IsPip(w.Exe, w.Title) {
					w.Title = page
					what, why = g.distractingWindowLocked(s, w)
				}
			}
			if what == "" {
				continue
			}
			res.Minimize = append(res.Minimize, w.Hwnd)
			if r.Foreground != nil && r.Foreground.Hwnd == w.Hwnd {
				fgBlocked = true
			} else {
				g.st.Activity.MarkBlocked(now, w.Exe, w.Title)
			}
			g.distractionLocked(out.Focus, what, why)
		}
		if r.Foreground != nil && !fgBlocked {
			g.maybeClassifyLocked(s, *r.Foreground, now)
		}
	}
	if g.Mode() == model.ModeTutor {
		return res // 과외용: 화면 활동을 기록하지 않는다
	}
	if r.Foreground != nil {
		g.st.Activity.Observe(now, r.Foreground.Exe, r.Foreground.Title, r.IdleSec, fgBlocked)
		g.lastFgExe = r.Foreground.Exe
	} else {
		g.st.Activity.Observe(now, "", "", r.IdleSec, false)
	}
	return res
}

// notePipLocked: 쉬는 시간에 유튜브를 작은 창으로 띄우고 탭을 바꿔 두면 창 제목만으로는 알 수 없다. 작은 창은 맨 앞 탭에서만 띄울 수
// 있으므로, 그 창이 처음 보일 때(와 바로 앞 보고 때) 같은 브라우저의 맨 앞 페이지를 기억해 두고 그 제목으로 판단한다
func (g *Guard) notePipLocked(r Report) {
	page := map[string]string{}
	if f := r.Foreground; f != nil && policy.IsBrowser(f.Exe) && !policy.IsPip(f.Exe, f.Title) {
		page[policy.NormExe(f.Exe)] = f.Title
	}
	for _, w := range r.Windows {
		if _, ok := g.pipPages[w.Hwnd]; ok || !policy.IsPip(w.Exe, w.Title) {
			continue
		}
		if len(g.pipPages) > 100 {
			clear(g.pipPages)
		}
		e := policy.NormExe(w.Exe)
		pages := []string{}
		for _, t := range []string{g.lastPage[e], page[e]} {
			if t != "" {
				pages = append(pages, t)
			}
		}
		g.pipPages[w.Hwnd] = pages
	}
	maps.Copy(g.lastPage, page)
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
	Watch            bool         `json:"watch"` // 화면을 지켜봐야 하는 때 (잠겼거나, 오락을 막는 집중 시간)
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
	out := g.decide()
	nowMin := policy.MinuteOfDay(now)
	s := g.st.Settings
	st.DeviceName, st.StudentName, st.ManagerName = g.deviceName(), s.StudentName, s.ManagerName
	st.Locked = out.Locked
	st.Watch = out.Locked || (out.Focus != nil && s.PcBlockDuringStudy && g.Mode() != model.ModeTutor)
	for _, r := range out.Reasons {
		st.Reasons = append(st.Reasons, ReasonView{Type: r.Type, Text: policy.Describe(r, s), Source: r.Source, Since: r.Since})
	}
	st.PinOverrideUntil, st.PinBlockedUntil, st.PinSet = g.st.PinOverride, g.st.PinBlockedUntil, s.PinHash != ""
	st.Study = view(out.Focus, nowMin)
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

// Pin: 보호자 PIN. 맞으면 정해진 시간 동안 잠금과 차단을 끈다. 5번 틀리면 5분, 또 틀리면 15분, 60분 동안 못 넣는다.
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
		msg := fmt.Sprintf("PIN이 틀렸어요 (%d번 남음)", 5-g.st.PinFailures)
		if g.st.PinFailures >= 5 {
			block := []int64{5, 15, 60}[min(g.st.PinBlocks, 2)]
			g.st.PinFailures = 0
			g.st.PinBlocks++
			g.st.PinBlockedUntil = now + block*60_000
			msg = fmt.Sprintf("5번 틀려서 %d분 동안 못 넣어요", block)
			g.eventLocked("tamper", "💻 보호자 PIN을 5번 틀렸어요", nil)
			g.pushLocked(pushMsg{Title: "🚨 " + g.deviceName() + " PIN 5번 틀림", Message: "누군가 PC에서 보호자 PIN을 맞혀 보고 있어요", Priority: 4})
		}
		g.saveLocked()
		return Result{false, msg}
	}
	g.st.PinFailures, g.st.PinBlocks = 0, 0
	g.st.PinOverride = now + int64(s.PinUnlockMinutes)*60_000
	date := policy.DateKey(g.now())
	for k := range g.st.Distractions {
		if strings.HasPrefix(k, date+"_") {
			delete(g.st.Distractions, k)
		}
	}
	until := time.UnixMilli(g.st.PinOverride).In(policy.KST).Format("15:04")
	g.eventLocked("pin_unlock", fmt.Sprintf("💻 보호자 PIN으로 PC 잠금 해제 (%s까지)", until), nil)
	g.pushLocked(pushMsg{Title: "🔑 " + g.deviceName() + " 보호자 PIN 해제", Message: until + "까지 잠금과 차단이 꺼져요", Priority: 3})
	g.decideLocked()
	g.saveLocked()
	go g.Kick()
	return Result{true, until + "까지 풀렸어요"}
}

// UnlockRequest: 잠금 화면에서 선생님에게 보내는 부탁 (3분에 한 번)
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
	text = cut(strings.TrimSpace(text), 200)
	if text == "" {
		text = "잠금을 풀어 주세요"
	}
	g.st.UnlockReqAt = now
	g.eventLocked("unlock_request", "💻 "+text, nil)
	g.pushLocked(pushMsg{Title: "🙏 " + g.st.Settings.StudentName + " 잠금 해제 요청 (" + g.deviceName() + ")", Message: text, Priority: 4})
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

// Silence: 화면 쪽 프로그램이 켜져 있는데 창 정보를 안 보내는지 센다 (리소스 모니터의 「일시 중단」 등).
// 2초마다 부른다. 시계 대신 횟수로 세서 PC가 절전이었던 시간은 빠진다.
type Silence struct {
	last int64
	n    int
}

const silentTicks = 45 // 90초

func (s *Silence) Stuck(lastReport int64) bool {
	if lastReport != s.last {
		s.last, s.n = lastReport, 0
		return false
	}
	s.n++
	return s.n >= silentTicks
}

// OnAgentKilled: 화면 쪽 프로그램이 로그아웃이 아닌데 꺼졌다 (작업 관리자 등). 서비스가 바로 다시 켠다.
// why: frozen(꺼진 게 아니라 멈춰 있어서 서비스가 끄고 다시 켰다) | blank(WebView2 만 꺼졌다) | loop(켜질 때마다 바로 꺼진다) | ""
func (g *Guard) OnAgentKilled(user, why string) {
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
	event := "PC 지킴이 화면을 강제로 껐어요"
	push := pushMsg{Title: "🚨 " + g.deviceName() + " 지킴이 강제 종료", Message: "작업 관리자 등으로 지킴이를 끄려고 했어요. 바로 다시 켜졌어요.", Priority: 4}
	switch why {
	case "frozen":
		event = "PC 지킴이 화면이 멈춰 있었어요"
		push.Title, push.Message = "🚨 "+g.deviceName()+" 지킴이 멈춤", "지킴이를 일시 중단했거나 PC가 아주 느려서 멈췄어요. 다시 켰어요."
	case "blank":
		event = "PC 지킴이 화면을 그리는 프로그램(WebView2)이 꺼졌어요"
	case "loop":
		event = "PC 지킴이 화면이 켜지자마자 계속 꺼져요"
		push.Title, push.Message = "🚨 "+g.deviceName()+" 지킴이가 안 켜져요", "켜질 때마다 바로 꺼져서 잠금 화면을 띄울 수 없어요. 누가 계속 끄고 있거나 PC에 문제가 있어요."
	}
	// 프로그램을 써서 쉬지 않고 끄더라도 기록이 넘치지 않게, 하루 10번 뒤로는 알림을 보낼 때만 남긴다
	if g.tamperPushLocked(push) || g.st.AgentKills <= 10 {
		g.eventLocked("tamper", fmt.Sprintf("💻 %s (%s, 오늘 %d번째) → 다시 켰어요", event, user, g.st.AgentKills), nil)
	}
	g.saveLocked()
	go g.Kick()
}

// tamperPushLocked: 같은 일로 알림이 쏟아지지 않게 10분에 한 번만. 보냈으면 true
func (g *Guard) tamperPushLocked(push pushMsg) bool {
	now := g.now().UnixMilli()
	if now-g.st.LastTamperPush <= 10*60_000 {
		return false
	}
	g.st.LastTamperPush = now
	g.pushLocked(push)
	return true
}

// OnPortTaken: 다른 프로그램이 서비스 자리를 차지하고 있어서 껐다
func (g *Guard) OnPortTaken(exe string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if !g.cfg.Paired() {
		return
	}
	g.eventLocked("tamper", "💻 "+exe+" 프로그램이 지킴이 자리를 차지하고 있어서 껐어요", nil)
	g.tamperPushLocked(pushMsg{Title: "🚨 " + g.deviceName() + " 지킴이 방해", Message: exe + " 프로그램이 지킴이인 척하려고 했어요. 바로 껐어요.", Priority: 4})
	g.saveLocked()
	go g.Kick()
}

// OnSafeMode: 윈도우를 안전 모드로 켰다. 알리기만 하고 잠그거나 막지 않는다: 지킴이가 고장 났을 때 PC 를 고칠 길이다.
// 인터넷이 없는 안전 모드면 다음에 보통으로 켰을 때 보낸다.
func (g *Guard) OnSafeMode(ctx context.Context) {
	g.mu.Lock()
	if g.cfg.Paired() {
		g.eventLocked("tamper", "💻 PC를 안전 모드로 켰어요 (안전 모드에서는 잠금과 차단이 안 돼요)", nil)
		g.pushLocked(pushMsg{Title: "🚨 " + g.deviceName() + " 안전 모드", Message: "PC를 안전 모드로 켰어요. 안전 모드에서는 잠금과 차단이 안 돼요.", Priority: 4})
		g.saveLocked()
	}
	g.mu.Unlock()
	t := time.NewTicker(15 * time.Second)
	defer t.Stop()
	for ctx.Err() == nil {
		g.flushOutbox(ctx)
		select {
		case <-ctx.Done():
		case <-t.C:
		}
	}
}

// OnServiceStopping: 관리자가 서비스를 멈출 때 (학생 계정은 못 한다)
func (g *Guard) OnServiceStopping(ctx context.Context, shutdown bool) {
	g.mu.Lock()
	_, err := os.Stat(filepath.Join(g.dir, UninstallMarker))
	uninstalling := err == nil
	if g.cfg.Paired() && !shutdown && !uninstalling {
		g.eventLocked("tamper", "💻 PC 지킴이 서비스가 멈췄어요 (관리자 권한으로 멈춤)", nil)
		g.pushLocked(pushMsg{Title: "🚨 " + g.deviceName() + " 지킴이 멈춤", Message: "관리자 계정으로 PC 지킴이를 멈췄어요.", Priority: 4})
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

// NotifyUninstall: 관리자 계정으로 지킴이를 지울 때. 선생님에게 바로 알리고 보낸다.
func (g *Guard) NotifyUninstall(ctx context.Context, by string) {
	g.mu.Lock()
	if !g.cfg.Paired() {
		g.mu.Unlock()
		return
	}
	_ = os.WriteFile(filepath.Join(g.dir, UninstallMarker), []byte(by), 0o600)
	g.eventLocked("tamper", "💻 PC 지킴이를 지웠어요 ("+by+" 계정)", nil)
	g.pushLocked(pushMsg{Title: "🚨 " + g.deviceName() + " 지킴이 제거", Message: by + " 계정으로 PC 지킴이를 지웠어요. 이제 이 PC는 관리되지 않아요.", Priority: 4})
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
	if len(b) > 8000 { // 서비스 규칙이 큰 기록을 거절한다 (firestore.service.rules small)
		b = []byte("{}")
	}
	g.st.Outbox = append(g.st.Outbox, outOp{
		Kind: "fs", Path: "events/" + randomID(20),
		Strings: map[string]string{"date": policy.DateKey(now), "type": typ, "text": cut(text, 2000), "data": string(b), "deviceId": g.cfg.DeviceID},
		Ints:    map[string]int64{"at": now.UnixMilli()},
		At:      now.UnixMilli(),
	})
	g.trimOutbox()
}

// usageLocked: AI 사용량 한 건 (선생님이 매니저에서 이번 달 비용을 본다)
func (g *Guard) usageLocked(u ai.Usage) {
	now := g.now()
	b, _ := json.Marshal(model.UsageDoc{Feature: model.FeatureApps, Provider: u.Provider, Model: u.Model, InTok: u.In, OutTok: u.Out, At: now.UnixMilli(), DeviceID: g.cfg.DeviceID, Source: "pc"})
	g.st.Outbox = append(g.st.Outbox, outOp{
		Kind: "fs", Path: "aiUsage/" + randomID(20),
		Strings: map[string]string{"month": policy.DateKey(now)[:7], "data": string(b)},
		Ints:    map[string]int64{"at": now.UnixMilli()},
		At:      now.UnixMilli(),
	})
	g.trimOutbox()
}

// cut: 앞에서부터 n글자
func cut(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return string(r[:n])
	}
	return s
}

func (g *Guard) pushLocked(m pushMsg) {
	if !g.st.Settings.PushOn {
		return
	}
	// Set 이 제목·내용을 공간 키로 잠근다 (웹 db.notify, 태블릿 Remote.push 와 같은 모양). 잠긴 글이 서버에서 잘리면 못 풀어서 먼저 줄인다
	now := g.now().UnixMilli()
	g.st.Outbox = append(g.st.Outbox, outOp{
		Kind: "fs", Path: "notify/" + randomID(20),
		Strings: map[string]string{"t": cut(m.Title, 100), "b": cut(m.Message, 500)},
		Ints:    map[string]int64{"p": int64(m.Priority), "at": now},
		At:      now,
	})
	g.trimOutbox()
}

// trimOutbox: 오래 끊겨 있으면 오래된 것부터 버린다. 「보호 기능 꺼짐」(tamper)은 맨 나중에: 다른 기록을 쌓아서 밀어내지 못하게
func (g *Guard) trimOutbox() {
	for len(g.st.Outbox) > 300 {
		i := max(0, slices.IndexFunc(g.st.Outbox, func(o outOp) bool { return o.Strings["type"] != "tamper" }))
		g.st.Outbox = slices.Delete(g.st.Outbox, i, i+1)
	}
}

// refusedMax: 잇따라 이만큼 거절되면 기록 하나가 아니라 공간이 막힌 것으로 본다
const refusedMax = 20

func (g *Guard) flushOutbox(ctx context.Context) {
	g.mu.Lock()
	ops := append([]outOp(nil), g.st.Outbox...)
	paired := g.cfg.Paired()
	g.mu.Unlock()
	if !paired || len(ops) == 0 {
		return
	}
	g.mu.Lock()
	fs := g.firestore()
	g.mu.Unlock()
	done := map[string]bool{}
	var refused []string
	for _, op := range ops {
		var err error
		stale := strings.HasPrefix(op.Path, "notify/") && g.now().UnixMilli()-op.At > 24*3600_000 // 하루 지난 알림은 버린다
		if op.Kind == "fs" && !stale {
			err = fs.Set(ctx, op.Path, op.Strings, op.Ints)
		}
		if remote.Refused(err) {
			if refused = append(refused, op.Path); len(refused) >= refusedMax {
				break
			}
			continue
		}
		if err != nil && remote.Retryable(err) {
			break // 인터넷이 끊겼으면 다음에 순서대로 다시
		}
		done[op.Path] = true
		if err == nil && !stale {
			// 이것은 받으면서 앞의 것만 거절했다. 두면 뒤에 쌓인 기록까지 영영 막는다
			for _, p := range refused {
				done[p] = true
			}
			refused = nil
		}
	}
	g.mu.Lock()
	// 보내는 동안 새로 쌓인 것은 남긴다 (다른 곳에서 동시에 보내거나 앞이 잘렸을 수 있어서 개수로 세지 않는다)
	g.st.Outbox = slices.DeleteFunc(g.st.Outbox, func(o outOp) bool { return done[o.Path] })
	g.mu.Unlock()
}
