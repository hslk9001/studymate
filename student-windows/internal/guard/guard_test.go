package guard

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"studymate/pc/internal/model"
	"studymate/pc/internal/policy"
	"studymate/pc/internal/remote"
)

type fakePlat struct {
	mu      sync.Mutex
	running []string
	killed  []string
	sess    Session
}

func (f *fakePlat) KillProcesses(match func(string) bool) []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out, keep []string
	for _, p := range f.running {
		if match(p) {
			out = append(out, p)
		} else {
			keep = append(keep, p)
		}
	}
	f.running = keep
	f.killed = append(f.killed, out...)
	return out
}
func (f *fakePlat) Session() Session     { return f.sess }
func (f *fakePlat) Battery() (int, bool) { return -1, false }
func (f *fakePlat) OSName() string       { return "Windows 11 (테스트)" }

func at(h, m int) time.Time { return time.Date(2026, 3, 2, h, m, 0, 0, policy.KST) }

func newTestGuard(t *testing.T, now *time.Time) (*Guard, *fakePlat) {
	t.Helper()
	dir := t.TempDir()
	p := &fakePlat{sess: Session{ID: 1, User: "동생", LoggedOn: true}}
	g := New(dir, p)
	g.now = func() time.Time { return *now }
	g.cfg = Config{Pairing: remote.Pairing{ProjectID: "demo", APIKey: "k", FID: strings.Repeat("f", 28)}, DeviceID: "pc1", DeviceName: "동생 PC"}
	g.st.Settings = model.DefaultSettings()
	g.st.Settings.PinSalt = "saltX"
	g.st.Settings.PinHash = "a8a712ff69ad7bc596ed3becaed415046ad62265113b08194852d2606aa81ca4"
	g.st.Schedule = &model.Schedule{Date: "2026-03-02", Items: []model.ScheduleItem{
		{ID: "m", Start: "09:00", End: "10:00", Title: "수학", Kind: "study", RequirePhoto: true},
		{ID: "r", Start: "10:00", End: "10:20", Title: "휴식", Kind: "rest"},
	}}
	return g, p
}

func TestReportMinimizesDistractingWindowsDuringStudy(t *testing.T) {
	now := at(9, 10)
	g, _ := newTestGuard(t, &now)
	rep := Report{
		Foreground: &WindowInfo{Hwnd: 1, Exe: "chrome.exe", Title: "재밌는 영상 - YouTube - Chrome"},
		Windows: []WindowInfo{
			{Hwnd: 1, Exe: "chrome.exe", Title: "재밌는 영상 - YouTube - Chrome"},
			{Hwnd: 2, Exe: "hwp.exe", Title: "수학 오답노트.hwp - 한글"},
			{Hwnd: 3, Exe: "whale.exe", Title: "네이버 웹툰"},
		},
		Webview: true,
	}
	res := g.HandleReport(rep)
	if len(res.Minimize) != 2 || res.Minimize[0] != 1 || res.Minimize[1] != 3 {
		t.Fatalf("유튜브와 웹툰 창을 내려야 함: %v", res.Minimize)
	}
	if g.st.Distractions["2026-03-02_m"] != 1 {
		t.Fatalf("30초 안 여러 창은 1번으로 친다: %v", g.st.Distractions)
	}
	if g.notice == nil || g.notice.Kind != "block" {
		t.Fatal("막았다는 안내")
	}
	// 30초 뒤 또, 또 → 3번째에 잠김
	for i := 0; i < 2; i++ {
		now = now.Add(31 * time.Second)
		g.HandleReport(rep)
	}
	if !g.State().Locked {
		t.Fatalf("딴짓 3번이면 잠김: %+v", g.st.Distractions)
	}
	// 잠겨 있을 땐 창을 내리지 않는다 (잠금 화면이 덮는다)
	now = now.Add(31 * time.Second)
	if r := g.HandleReport(rep); len(r.Minimize) != 0 {
		t.Fatal("잠금 중엔 따로 안 내림")
	}
	// 기록에 남았는지
	if g.st.Activity.Current == nil || !g.st.Activity.Current.Blocked {
		t.Fatalf("맨 앞 창이 막혔다고 기록: %+v", g.st.Activity.Current)
	}
	var kinds []string
	for _, op := range g.st.Outbox {
		if op.Kind == "fs" {
			kinds = append(kinds, op.Strings["type"])
		} else {
			kinds = append(kinds, "ntfy")
		}
	}
	if !strings.Contains(strings.Join(kinds, ","), "distraction") || !strings.Contains(strings.Join(kinds, ","), "ntfy") {
		t.Fatalf("딴짓 기록과 형 알림: %v", kinds)
	}
}

func TestNoBlockingOutsideStudy(t *testing.T) {
	now := at(10, 5)
	g, p := newTestGuard(t, &now)
	p.running = []string{"steam.exe", "chrome.exe"}
	res := g.HandleReport(Report{Windows: []WindowInfo{{Hwnd: 1, Exe: "chrome.exe", Title: "YouTube"}}})
	if len(res.Minimize) != 0 {
		t.Fatal("휴식 시간엔 안 막음")
	}
	g.Enforce()
	if len(p.killed) != 0 {
		t.Fatal("휴식 시간엔 안 끔")
	}
}

func TestEnforceKillsBlockedAppsAndTaskManagerWhenLocked(t *testing.T) {
	now := at(9, 10)
	g, p := newTestGuard(t, &now)
	p.running = []string{"steam.exe", "hwp.exe", "taskmgr.exe", "explorer.exe"}
	g.Enforce()
	if strings.Join(p.killed, ",") != "steam.exe" {
		t.Fatalf("공부 시간엔 게임만 끈다: %v", p.killed)
	}
	if g.st.Distractions["2026-03-02_m"] != 1 {
		t.Fatal("게임 실행도 딴짓 1번")
	}
	g.st.Command.ManualLock = model.ManualLock{Locked: true}
	p.running = append(p.running, "steam.exe")
	g.Enforce()
	if !strings.Contains(strings.Join(p.killed, ","), "taskmgr.exe") {
		t.Fatalf("잠겨 있으면 작업 관리자도 끈다: %v", p.killed)
	}
	for _, k := range p.killed {
		if k == "explorer.exe" || k == "hwp.exe" {
			t.Fatal("다른 프로그램은 건드리지 않는다")
		}
	}
	// 잠금 중 게임을 끈 건 딴짓 횟수에 안 넣는다
	if g.st.Distractions["2026-03-02_m"] != 1 {
		t.Fatalf("%v", g.st.Distractions)
	}
}

func TestPinUnlockAndLimit(t *testing.T) {
	now := at(9, 10)
	g, _ := newTestGuard(t, &now)
	g.st.Command.ManualLock = model.ManualLock{Locked: true}
	g.Enforce()
	if !g.State().Locked {
		t.Fatal("잠김")
	}
	for i := 0; i < 4; i++ {
		if r := g.Pin("0000"); r.OK {
			t.Fatal("틀린 PIN")
		}
	}
	if r := g.Pin("1111"); r.OK || !strings.Contains(r.Message, "5분") {
		t.Fatalf("5번째 틀리면 5분 막힘: %+v", r)
	}
	if r := g.Pin("1234"); r.OK {
		t.Fatal("막혀 있는 동안엔 맞아도 안 됨")
	}
	now = now.Add(6 * time.Minute)
	if r := g.Pin("1234"); !r.OK {
		t.Fatalf("맞는 PIN: %+v", r)
	}
	st := g.State()
	if st.Locked || st.Study != nil {
		t.Fatalf("PIN으로 풀리면 잠금·차단 없음: %+v", st)
	}
	now = now.Add(61 * time.Minute)
	if !g.State().Locked {
		t.Fatal("60분 지나면 형 잠금이 다시 걸림")
	}
}

func TestUnlockRequestThrottle(t *testing.T) {
	now := at(9, 10)
	g, _ := newTestGuard(t, &now)
	if r := g.UnlockRequest("숙제 다 했어요"); !r.OK {
		t.Fatal(r)
	}
	if r := g.UnlockRequest("또"); r.OK {
		t.Fatal("3분 안에 또 못 보냄")
	}
	now = now.Add(3*time.Minute + time.Second)
	if r := g.UnlockRequest(""); !r.OK {
		t.Fatal("3분 뒤엔 됨")
	}
}

func TestNoticesAndForgive(t *testing.T) {
	now := at(9, 0)
	g, _ := newTestGuard(t, &now)
	g.Enforce()
	if g.notice == nil || g.notice.Kind != "start" || !strings.Contains(g.notice.Title, "수학") {
		t.Fatalf("시작 안내: %+v", g.notice)
	}
	id := g.notice.ID
	g.Enforce()
	if g.notice.ID != id {
		t.Fatal("같은 안내는 한 번만")
	}
	now = at(9, 55)
	g.Enforce()
	if g.notice.Kind != "soon" {
		t.Fatalf("5분 전: %+v", g.notice)
	}
	now = at(10, 0)
	g.Enforce()
	if g.notice.Kind != "end" && g.notice.Kind != "start" {
		t.Fatalf("끝/휴식 시작: %+v", g.notice)
	}
	// 늦게 켠 PC: 지난 안내는 안 띄운다
	now2 := at(9, 30)
	g2, _ := newTestGuard(t, &now2)
	g2.Enforce()
	if g2.notice != nil {
		t.Fatalf("지난 안내: %+v", g2.notice)
	}
	// 용서: 형이 잠금 모두 풀기
	g2.st.Distractions["2026-03-02_m"] = 5
	g2.Enforce()
	if !g2.State().Locked {
		t.Fatal("딴짓 5번 잠김")
	}
	g2.st.Command.ForgiveRev = 1
	g2.Enforce()
	if g2.State().Locked {
		t.Fatal("용서하면 풀림")
	}
}

func TestActivityUsage(t *testing.T) {
	now := at(14, 0)
	var a Activity
	for i := 0; i < 30; i++ { // 1분 동안 2초마다 Chrome
		a.Observe(now, "chrome.exe", "EBSi - Chrome", 0, false)
		now = now.Add(2 * time.Second)
	}
	for i := 0; i < 30; i++ { // 1분 동안 한글
		a.Observe(now, `C:\HNC\Hwp.exe`, "오답노트 - 한글", 0, false)
		now = now.Add(2 * time.Second)
	}
	for i := 0; i < 30; i++ { // 자리 비움 1분: 안 센다
		a.Observe(now, "hwp.exe", "오답노트 - 한글", 300, false)
		now = now.Add(2 * time.Second)
	}
	snap := a.Snapshot(now)
	if len(snap.Apps) != 2 {
		t.Fatalf("%+v", snap.Apps)
	}
	for _, u := range snap.Apps {
		if u.Minutes < 0.9 || u.Minutes > 1.2 {
			t.Fatalf("1분 정도: %+v", u)
		}
	}
	if len(snap.Recent) != 2 || snap.Recent[0].Label != "한글" {
		t.Fatalf("최근 창: %+v", snap.Recent)
	}
	if snap.Current == nil || snap.IdleSec != 300 {
		t.Fatal("지금 창")
	}
	// 다음 날이면 새로
	if s := a.Snapshot(now.Add(24 * time.Hour)); len(s.Apps) != 0 || len(s.Recent) != 0 {
		t.Fatal("날짜 바뀌면 비움")
	}
}

func TestClockUsesServerTimeWhenSystemClockIsChanged(t *testing.T) {
	wall := time.Date(2026, 3, 2, 9, 0, 0, 0, time.UTC)
	var mono time.Duration
	c := NewClock(0)
	c.sys = func() time.Time { return wall }
	c.mono = func() time.Duration { return mono }
	c.OnServerTime(wall)
	wall, mono = wall.Add(time.Minute), mono+time.Minute
	if !c.Now().Equal(wall) {
		t.Fatal("시계가 맞으면 기기 시계")
	}
	// 동생이 시계를 3시간 뒤로 돌림. 실제로는 1초만 흘렀다
	wall, mono = wall.Add(-3*time.Hour+time.Second), mono+time.Second
	want := time.Date(2026, 3, 2, 9, 1, 1, 0, time.UTC)
	if got := c.Now(); !got.Equal(want) {
		t.Fatalf("서버 기준: %v", got)
	}
	if s := c.SkewSec(); s != -3*3600 {
		t.Fatalf("시계가 3시간 틀림: %d", s)
	}
	// 서비스가 다시 켜져서 기준점이 없을 때: 저장해 둔 차이로
	c2 := NewClock(c.OffsetMs())
	c2.sys = func() time.Time { return wall }
	if got := c2.Now(); !got.Equal(want) {
		t.Fatalf("저장한 차이: %v", got)
	}
}

func TestAPIRejectsBrowsers(t *testing.T) {
	now := at(9, 10)
	g, _ := newTestGuard(t, &now)
	srv := httptest.NewServer(g.Handler())
	defer srv.Close()
	addr := strings.TrimPrefix(srv.URL, "http://")
	cl := NewClient(addr)
	st, err := cl.State()
	if err != nil || !st.Paired || st.Study == nil || st.Study.Title != "수학" {
		t.Fatalf("상태: %+v %v", st, err)
	}
	r, err := cl.Pin("1234")
	if err != nil || !r.OK {
		t.Fatalf("PIN: %+v %v", r, err)
	}
	// 머리글 없이 / 웹페이지에서(Origin) 부르면 거절
	res, _ := http.Get(srv.URL + "/v1/state")
	if res.StatusCode != 403 {
		t.Fatal("머리글 없음")
	}
	req, _ := http.NewRequest("POST", srv.URL+"/v1/pin", strings.NewReader(`{"pin":"1234"}`))
	req.Header.Set(HeaderName, "1")
	req.Header.Set("Origin", "https://evil.example")
	res, _ = http.DefaultClient.Do(req)
	if res.StatusCode != 403 {
		t.Fatal("웹페이지")
	}
}

func TestStatePersistsAcrossRestart(t *testing.T) {
	now := at(9, 10)
	g, p := newTestGuard(t, &now)
	if err := SaveConfig(g.dir, g.cfg); err != nil {
		t.Fatal(err)
	}
	g.st.Distractions["2026-03-02_m"] = 2
	g.mu.Lock()
	g.saveLocked()
	g.mu.Unlock()
	g2 := New(g.dir, p)
	g2.now = func() time.Time { return now }
	if !g2.Config().Paired() || g2.st.Distractions["2026-03-02_m"] != 2 || g2.st.Schedule == nil {
		t.Fatalf("다시 켜도 기억: %+v", g2.st.Distractions)
	}
}

// ---------------------------------------------------------------- Firestore 에뮬레이터 통합 테스트
// FIRESTORE_EMULATOR_URL=http://127.0.0.1:8080 go test ./...

func TestWithFirestoreEmulator(t *testing.T) {
	base := os.Getenv("FIRESTORE_EMULATOR_URL")
	if base == "" {
		t.Skip("FIRESTORE_EMULATOR_URL 없음")
	}
	ctx := context.Background()
	pair := remote.Pairing{ProjectID: "demo-studymate", APIKey: "fake", FID: "itest" + strings.Repeat("x", 18) + time.Now().Format("150405")}
	fs := remote.NewFirestore(pair, base, nil)
	nowReal := time.Now()
	date := policy.DateKey(nowReal)
	s := model.DefaultSettings()
	s.StudentName = "민수"
	s.NtfyTopic = "" // 테스트에서 알림은 안 보냄
	must(t, fs.SetJSON(ctx, "config/settings", s, 1))
	must(t, fs.SetJSON(ctx, "config/command", model.Command{Rev: 1}, 1))
	hm := func(d time.Duration) string { return nowReal.Add(d).In(policy.KST).Format("15:04") }
	sch := model.Schedule{Date: date, Items: []model.ScheduleItem{{ID: "now", Start: hm(-10 * time.Minute), End: hm(50 * time.Minute), Title: "국어", Kind: "study"}}}
	if hm(-10*time.Minute) > hm(50*time.Minute) {
		t.Skip("자정 근처")
	}
	must(t, fs.SetJSON(ctx, "schedules/"+date, sch, 1))
	tab := model.DeviceStatus{ID: "tab1", Kind: "android", Name: "갤럭시 탭", LastSeen: nowReal.UnixMilli(), Locked: true,
		LockReasons: []model.LockReason{{Type: "missing_photo", ItemID: "x", Title: "수학"}}}
	must(t, fs.SetJSON(ctx, "devices/tab1", tab, 1))

	if _, err := CheckPairing(ctx, pair, base); err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	must(t, SaveConfig(dir, Config{Pairing: pair, DeviceID: "pc1", DeviceName: "민수 PC"}))
	p := &fakePlat{sess: Session{ID: 1, User: "minsu", LoggedOn: true}}
	g := New(dir, p)
	g.BaseURL = base
	g.SetAgentRunning(true)
	g.HandleReport(Report{Foreground: &WindowInfo{Hwnd: 9, Exe: "hwp.exe", Title: "국어 숙제"}, Webview: true})
	g.Sync(ctx)

	var got model.DeviceStatus
	ok, err := fs.GetJSON(ctx, "devices/pc1", &got)
	if err != nil || !ok {
		t.Fatalf("PC 상태를 올려야 함: %v", err)
	}
	if got.Kind != "windows" || got.Name != "민수 PC" || got.Pc == nil || !got.Locked || got.LockReasons[0].Source != "갤럭시 탭" {
		t.Fatalf("PC 상태: %+v", got)
	}
	if got.Pc.Activity.Current == nil || got.Pc.Activity.Current.Label != "한글" || !got.Pc.Protections.Agent {
		t.Fatalf("활동: %+v", got.Pc)
	}
	st := g.State()
	if !st.Locked || st.StudentName != "민수" || st.Study == nil || st.Study.Title != "국어" {
		t.Fatalf("화면 상태: %+v", st)
	}
	// 이벤트가 올라갔는지 (시작 + 잠금)
	evs, err := fs.List(ctx, "events")
	must(t, err)
	types := map[string]bool{}
	for _, e := range evs {
		types[e.Strings["type"]] = true
		if e.Strings["deviceId"] != "pc1" || e.Ints["at"] == 0 || e.Strings["date"] != date {
			t.Fatalf("이벤트 모양: %+v", e)
		}
	}
	if !types["app_started"] || !types["lock"] {
		t.Fatalf("이벤트: %v", types)
	}

	// 태블릿이 풀리면 → PC 도 풀림. PC만 잠그기 → 잠김
	tab.Locked, tab.LockReasons = false, nil
	must(t, fs.SetJSON(ctx, "devices/tab1", tab, 2))
	must(t, fs.SetJSON(ctx, "config/command", model.Command{Rev: 2, DeviceLocks: map[string]model.ManualLock{"pc1": {Locked: true, Message: "PC만"}}}, 2))
	g.Sync(ctx)
	st = g.State()
	if !st.Locked || len(st.Reasons) != 1 || st.Reasons[0].Type != "manual" {
		t.Fatalf("PC만 잠금: %+v", st.Reasons)
	}
	// 연결 끊기
	must(t, fs.SetJSON(ctx, "config/command", model.Command{Rev: 3, Revoked: []string{"pc1"}}, 3))
	g.Sync(ctx)
	if g.Config().Paired() || g.State().Locked {
		t.Fatal("형이 연결을 끊으면 멈춘다")
	}
	if _, err := os.Stat(dir + "/config.json"); !os.IsNotExist(err) {
		t.Fatal("연결 정보 지움")
	}
	b, _ := json.Marshal(got)
	t.Logf("PC 상태 문서 %d바이트", len(b))
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func TestUninstallNotifiesOnceAndStopIsQuiet(t *testing.T) {
	now := at(9, 10)
	g, _ := newTestGuard(t, &now)
	g.BaseURL = "http://127.0.0.1:1" // 보내기는 실패해서 보낼 것 목록에 남는다
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	g.NotifyUninstall(ctx, "엄마")
	count := func(kind, contains string) int {
		n := 0
		for _, op := range g.st.Outbox {
			txt := op.Strings["text"]
			if op.Ntfy != nil {
				txt = op.Ntfy.Title + " " + op.Ntfy.Message
			}
			if op.Kind == kind && strings.Contains(txt, contains) {
				n++
			}
		}
		return n
	}
	if count("fs", "지웠어요 (엄마 계정)") != 1 || count("ntfy", "지킴이 제거") != 1 {
		t.Fatalf("제거 기록과 알림이 하나씩 있어야 함: %+v", g.st.Outbox)
	}
	// 제거 중에 서비스가 멈추면 「멈췄어요」 알림을 또 보내지 않는다
	g.OnServiceStopping(ctx, false)
	if count("fs", "멈췄어요") != 0 || count("ntfy", "멈춤") != 0 {
		t.Fatal("제거 중에는 멈춤 알림을 보내면 안 됨")
	}
	// 다시 설치하면 표시를 지우고, 그다음 멈추면 알린다
	ClearUninstallMarker(g.dir)
	g.OnServiceStopping(ctx, false)
	if count("fs", "멈췄어요") != 1 {
		t.Fatal("다시 설치한 뒤 멈추면 알려야 함")
	}
}
