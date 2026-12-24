package guard

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"studymate/pc/internal/ai"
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
	p := &fakePlat{sess: Session{ID: 1, User: "학생", LoggedOn: true}}
	g := New(dir, p)
	g.now = func() time.Time { return *now }
	g.cfg = Config{Pairing: remote.Pairing{ProjectID: "demo", APIKey: "k", FID: strings.Repeat("f", 28)}, DeviceID: "pc1", DeviceName: "학생 PC"}
	g.st.Settings = model.DefaultSettings()
	g.st.Settings.PushOn = true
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
	if g.notice == nil || g.notice.Kind != "warn" || !strings.Contains(g.notice.Title, "경고 1/2") {
		t.Fatalf("먼저 가운데에 경고: %+v", g.notice)
	}
	// 30초 뒤 또 → 경고 2/2 (한 번 더 하면 잠김), 선생님한테는 아직 알림 없음
	now = now.Add(31 * time.Second)
	g.HandleReport(rep)
	g.Enforce()
	if g.State().Locked || !strings.Contains(g.notice.Text, "한 번 더") {
		t.Fatalf("두 번째도 경고만: %+v", g.notice)
	}
	for _, op := range g.st.Outbox {
		if strings.HasPrefix(op.Path, "notify/") {
			t.Fatal("경고 단계에서는 선생님한테 알리지 않는다")
		}
	}
	// 또 → 3번째에 잠김
	now = now.Add(31 * time.Second)
	g.HandleReport(rep)
	if !g.State().Locked {
		t.Fatalf("딴짓 3번이면 잠김: %+v", g.st.Distractions)
	}
	g.Enforce() // 잠금을 기록하고 선생님한테 알린다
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
		kinds = append(kinds, op.Strings["type"], strings.Split(op.Path, "/")[0])
	}
	if !strings.Contains(strings.Join(kinds, ","), "distraction") || !strings.Contains(strings.Join(kinds, ","), "notify") {
		t.Fatalf("딴짓 기록과 선생님 알림: %v", kinds)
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
	p.running = []string{"steam.exe", "hwp.exe", "taskmgr.exe", "explorer.exe", "Widgets.exe"}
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
	if k := strings.Join(p.killed, ","); !strings.Contains(k, "taskmgr.exe") || !strings.Contains(k, "Widgets.exe") {
		t.Fatalf("잠겨 있으면 작업 관리자와 위젯 판도 끈다: %v", p.killed)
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
	for i := 0; i < 4; i++ {
		g.Pin("0000")
	}
	if r := g.Pin("0000"); !strings.Contains(r.Message, "15분") {
		t.Fatalf("또 5번 틀리면 15분: %+v", r)
	}
	now = now.Add(16 * time.Minute)
	if r := g.Pin("1234"); !r.OK {
		t.Fatalf("맞는 PIN: %+v", r)
	}
	st := g.State()
	if st.Locked || st.Study != nil {
		t.Fatalf("PIN으로 풀리면 잠금·차단 없음: %+v", st)
	}
	now = now.Add(61 * time.Minute)
	if !g.State().Locked {
		t.Fatal("60분 지나면 선생님 잠금이 다시 걸림")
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
	// 용서: 선생님이 잠금 모두 풀기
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
	// 학생이 시계를 3시간 뒤로 돌림. 실제로는 1초만 흘렀다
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

func TestServeOnlyAnswersOurs(t *testing.T) {
	now := at(9, 10)
	g, _ := newTestGuard(t, &now)
	for _, ours := range []bool{true, false} {
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		addr := ln.Addr().String()
		ln.Close()
		ctx, cancel := context.WithCancel(context.Background())
		go g.Serve(ctx, addr, func(net.Addr) bool { return ours })
		cl := NewClient(addr)
		for range 40 { // 열릴 때까지
			if c, err := net.Dial("tcp", addr); err == nil {
				c.Close()
				break
			}
			time.Sleep(25 * time.Millisecond)
		}
		if _, err := cl.State(); (err == nil) != ours {
			t.Fatalf("ours=%v: %v", ours, err)
		}
		cancel()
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

func TestSilenceCountsOnlyMissingReports(t *testing.T) {
	var s Silence
	for i := range int64(3) {
		for n := 1; n < silentTicks; n++ {
			if s.Stuck(i + 1) {
				t.Fatal("아직 90초가 안 됐다")
			}
		}
	}
	s = Silence{}
	stuck := false
	for n := 0; n <= silentTicks; n++ {
		stuck = s.Stuck(7)
	}
	if !stuck || s.Stuck(8) {
		t.Fatal("90초 동안 소식이 없으면 멈춘 것, 다시 보내면 아니다")
	}
}

func TestFetchRetriesWhenCutHalfway(t *testing.T) {
	now := at(9, 10)
	g, _ := newTestGuard(t, &now)
	cut := true
	doc := func(w http.ResponseWriter, v any) {
		b, _ := json.Marshal(v)
		_ = json.NewEncoder(w).Encode(map[string]any{"name": "x/y/z", "fields": map[string]any{"data": map[string]string{"stringValue": string(b)}}})
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "config/command"):
			doc(w, model.Command{Rev: 77})
		case strings.Contains(r.URL.Path, "/schedules/") && cut:
			w.WriteHeader(503)
		case strings.Contains(r.URL.Path, "/schedules/"):
			doc(w, model.Schedule{Date: "2026-03-02", Items: []model.ScheduleItem{{ID: "new", Title: "바뀐 일정", Start: "09:00", End: "10:00", Kind: "study"}}})
		case strings.HasSuffix(r.URL.Path, "/devices"):
			_, _ = w.Write([]byte("{}"))
		default:
			w.WriteHeader(404)
		}
	}))
	defer srv.Close()
	g.BaseURL = srv.URL
	g.fetch(t.Context())
	if g.st.Schedule.Items[0].ID == "new" {
		t.Fatal("끊겼는데 받았다")
	}
	cut = false
	g.fetch(t.Context())
	if g.st.Schedule.Items[0].ID != "new" {
		t.Fatal("같은 명령 번호라도 못 받은 것은 바로 다시 받아야 한다")
	}
}

// 보내는 동안 새로 쌓인 기록과, 다른 곳에서 같은 것을 동시에 보낸 뒤에 쌓인 기록은 남아야 한다
func TestFlushKeepsWhatWasNotSent(t *testing.T) {
	now := at(9, 10)
	g, _ := newTestGuard(t, &now)
	depth := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if depth++; depth == 1 { // 첫 기록을 보내는 중에 다른 곳에서 먼저 다 보내고, 새 기록이 쌓였다
			g.flushOutbox(context.Background())
			g.mu.Lock()
			for range 3 {
				g.eventLocked("note", "새 기록", nil)
			}
			g.mu.Unlock()
		}
		_, _ = w.Write([]byte(`{}`))
	}))
	defer srv.Close()
	g.BaseURL = srv.URL
	g.st.Outbox = nil
	g.mu.Lock()
	g.eventLocked("note", "하나", nil)
	g.eventLocked("note", "둘", nil)
	g.mu.Unlock()
	g.flushOutbox(t.Context())
	if len(g.st.Outbox) != 3 || g.st.Outbox[0].Strings["text"] != "새 기록" {
		t.Fatalf("%+v", g.st.Outbox)
	}
}

// 서버가 거절한 기록 하나가 뒤에 쌓인 것까지 막지 않는다. 공간이 통째로 막혔을 때는 아무것도 버리지 않는다
func TestOneRefusedRecordDoesNotBlockTheQueue(t *testing.T) {
	now := at(9, 10)
	g, _ := newTestGuard(t, &now)
	closed, sent := true, 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if closed || strings.HasSuffix(r.URL.Path, "/bad") {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		sent++
		_, _ = w.Write([]byte(`{}`))
	}))
	defer srv.Close()
	g.BaseURL = srv.URL
	g.st.Outbox = nil
	for _, id := range []string{"bad", "a", "b"} {
		g.st.Outbox = append(g.st.Outbox, outOp{Kind: "fs", Path: "status/" + id, Strings: map[string]string{"data": "{}"}})
	}
	g.flushOutbox(t.Context())
	if len(g.st.Outbox) != 3 {
		t.Fatalf("막힌 동안 버렸다: %+v", g.st.Outbox)
	}
	closed = false
	g.flushOutbox(t.Context())
	if sent != 2 || len(g.st.Outbox) != 0 {
		t.Fatalf("보낸 것 %d, 남은 것 %+v", sent, g.st.Outbox)
	}
}

// 붙기만 하고 답이 없는 인터넷을 기다리는 동안에도 3초마다 막는다
func TestDeadNetworkDoesNotStopBlocking(t *testing.T) {
	now := at(9, 10)
	g, p := newTestGuard(t, &now)
	p.running = []string{"steam.exe"}
	stop := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { <-stop }))
	defer srv.Close()
	defer close(stop)
	g.BaseURL = srv.URL
	ctx, cancel := context.WithCancel(t.Context())
	ended := make(chan struct{})
	go func() { g.Run(ctx); close(ended) }()
	time.Sleep(4 * time.Second)
	p.mu.Lock()
	killed := slices.Clone(p.killed)
	p.mu.Unlock()
	if len(killed) != 1 {
		t.Errorf("막아야 할 프로그램이 그대로 있다: %v", killed)
	}
	cancel()
	select {
	case <-ended:
	case <-time.After(3 * time.Second):
		t.Error("서비스를 멈추면 바로 끝나야 한다")
	}
}

func TestFloodCannotPushOutTamperRecord(t *testing.T) {
	now := at(9, 10)
	g, _ := newTestGuard(t, &now)
	g.mu.Lock()
	defer g.mu.Unlock()
	g.st.Outbox = nil
	g.eventLocked("tamper", "보호 끔", nil)
	for range 1000 {
		g.eventLocked("distraction", "딴짓", nil)
	}
	if len(g.st.Outbox) != 300 || g.st.Outbox[0].Strings["type"] != "tamper" {
		t.Fatalf("%d %+v", len(g.st.Outbox), g.st.Outbox[0])
	}
}

// 서버에서 명령이 사라져도(누가 지웠거나 망가졌거나) 선생님이 건 잠금이 풀리면 안 된다
func TestMissingCommandKeepsLock(t *testing.T) {
	now := at(9, 10)
	g, _ := newTestGuard(t, &now)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(404) }))
	defer srv.Close()
	g.BaseURL = srv.URL
	g.st.Command = model.Command{Rev: 5, ManualLock: model.ManualLock{Locked: true}}
	g.fetch(t.Context())
	if !g.st.Command.ManualLock.Locked || g.st.LastSyncOk != now.UnixMilli() {
		t.Fatalf("%+v", g.st.Command)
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
	must(t, fs.SetJSON(ctx, "config/secrets", model.Secrets{ClaudeAPIKey: "sk-secret-test"}, 1))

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
	// AI 키는 받아 두되, 화면 쪽 API와 state.json 에는 절대 나가지 않는다
	if g.apiKey != "sk-secret-test" {
		t.Fatal("AI 판단을 켜 두면 API 키를 받아 온다")
	}
	if b, _ := json.Marshal(st); strings.Contains(string(b), "sk-secret") {
		t.Fatal("화면 쪽 상태에 키가 들어 있으면 안 됨")
	}
	if b, _ := os.ReadFile(dir + "/state.json"); strings.Contains(string(b), "sk-secret") {
		t.Fatal("state.json 에 키가 들어 있으면 안 됨")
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
		t.Fatal("선생님이 연결을 끊으면 멈춘다")
	}
	if _, err := os.Stat(dir + "/config.json"); !os.IsNotExist(err) {
		t.Fatal("연결 정보 지움")
	}
	// 운영자가 막은 공간: 명령에 내 id 가 없어도 멈춘다
	must(t, fs.SetJSON(ctx, "config/command", model.Command{Rev: 4}, 4))
	must(t, fs.Set(ctx, "config/meta", map[string]string{"owner": "t", "blocked": "student"}, nil))
	dir2 := t.TempDir()
	must(t, SaveConfig(dir2, Config{Pairing: pair, DeviceID: "pc2", DeviceName: "새 PC"}))
	g2 := New(dir2, p)
	g2.BaseURL = base
	g2.Sync(ctx)
	if g2.Config().Paired() {
		t.Fatal("운영자가 막은 공간에서는 멈춘다")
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
	count := func(col, contains string) int {
		n := 0
		for _, op := range g.st.Outbox {
			if strings.HasPrefix(op.Path, col+"/") && strings.Contains(op.Strings["text"]+op.Strings["t"], contains) {
				n++
			}
		}
		return n
	}
	if count("events", "지웠어요 (엄마 계정)") != 1 || count("notify", "지킴이 제거") != 1 {
		t.Fatalf("제거 기록과 알림이 하나씩 있어야 함: %+v", g.st.Outbox)
	}
	// 제거 중에 서비스가 멈추면 「멈췄어요」 알림을 또 보내지 않는다
	g.OnServiceStopping(ctx, false)
	if count("events", "멈췄어요") != 0 || count("notify", "멈춤") != 0 {
		t.Fatal("제거 중에는 멈춤 알림을 보내면 안 됨")
	}
	// 다시 설치하면 표시를 지우고, 그다음 멈추면 알린다
	ClearUninstallMarker(g.dir)
	g.OnServiceStopping(ctx, false)
	if count("events", "멈췄어요") != 1 {
		t.Fatal("다시 설치한 뒤 멈추면 알려야 함")
	}
}

// 안전 모드: 선생님에게 알리고, 못 보냈으면 남겨 둔다. 잠그지는 않는다 (고칠 길)
func TestSafeModeIsReportedAndKeptWhenOffline(t *testing.T) {
	now := at(9, 10)
	g, _ := newTestGuard(t, &now)
	g.BaseURL = "http://127.0.0.1:1"
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	g.OnSafeMode(ctx)
	b, _ := json.Marshal(g.st.Outbox)
	if n := strings.Count(string(b), "안전 모드로 켰어요"); n < 2 {
		t.Fatalf("기록과 알림이 있어야 함: %s", b)
	}
}

// ---------------------------------------------------------------- AI 판단

type fakeAI struct {
	mu    sync.Mutex
	calls []ai.Target
	reply func(ai.Target) model.AiAppVerdict
}

func (f *fakeAI) classify(_ context.Context, t ai.Target) (model.AiAppVerdict, error) {
	f.mu.Lock()
	f.calls = append(f.calls, t)
	f.mu.Unlock()
	return f.reply(t), nil
}

func (f *fakeAI) n() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.calls)
}

func TestAIJudgesUnknownProgramThenWarns(t *testing.T) {
	now := at(9, 10)
	g, _ := newTestGuard(t, &now)
	f := &fakeAI{reply: func(t ai.Target) model.AiAppVerdict {
		return model.AiAppVerdict{Type: "app", App: t.Exe, Label: "브롤스타즈", Entertainment: true, Category: "game", Reason: "게임이에요"}
	}}
	g.Classifier = f.classify
	fg := &WindowInfo{Hwnd: 7, Exe: `C:\Games\Brawl.exe`, Title: "Brawl Stars"}
	rep := Report{Foreground: fg, Windows: []WindowInfo{*fg}}
	// 처음 보면 기다린다 (잠깐 열었다 닫는 건 묻지 않는다)
	if r := g.HandleReport(rep); len(r.Minimize) != 0 || f.n() != 0 {
		t.Fatal("모르는 프로그램은 AI 답이 올 때까지 막지 않는다")
	}
	now = now.Add(6 * time.Second)
	g.HandleReport(rep)
	g.WaitAI()
	if f.n() != 1 || f.calls[0].Site || f.calls[0].Exe != "brawl.exe" {
		t.Fatalf("5초 넘게 앞에 있으면 한 번 묻는다: %+v", f.calls)
	}
	now = now.Add(2 * time.Second)
	r := g.HandleReport(rep)
	if len(r.Minimize) != 1 || g.notice == nil || g.notice.Kind != "warn" {
		t.Fatalf("AI가 오락이라고 하면 경고하고 내린다: %v %+v", r.Minimize, g.notice)
	}
	var ev string
	for _, op := range g.st.Outbox {
		if op.Strings["type"] == "distraction" {
			ev = op.Strings["text"]
		}
	}
	if !strings.Contains(ev, "AI 판단") || !strings.Contains(ev, "경고 1/2") {
		t.Fatalf("기록에 AI 판단과 경고 단계: %q", ev)
	}
	// 기기 상태에 올라간다
	st, _ := g.statusLocked()
	if len(st.AiApps) != 1 || st.AiApps[0].App != "brawl.exe" || !st.AiApps[0].Entertainment {
		t.Fatalf("매니저에 보이는 AI 판단: %+v", st.AiApps)
	}
	// 선생님이 허용하면 AI 판단보다 우선
	g.st.Settings.PcAllowedApps = []string{"brawl.exe"}
	now = now.Add(31 * time.Second)
	if r := g.HandleReport(rep); len(r.Minimize) != 0 {
		t.Fatal("허용한 프로그램은 막지 않는다")
	}
	if f.n() != 1 {
		t.Fatal("다시 묻지 않는다")
	}
}

func TestAIJudgesSiteOnceForWholeSite(t *testing.T) {
	now := at(9, 10)
	g, _ := newTestGuard(t, &now)
	f := &fakeAI{reply: func(t ai.Target) model.AiAppVerdict {
		return model.AiAppVerdict{Type: "site", App: "인벤", Label: "인벤", Entertainment: true, Category: "community", Reason: "게임 커뮤니티"}
	}}
	g.Classifier = f.classify
	page := func(title string) Report {
		w := WindowInfo{Hwnd: 3, Exe: "chrome.exe", Title: title + " - Chrome"}
		return Report{Foreground: &w, Windows: []WindowInfo{w}}
	}
	g.HandleReport(page("롤 패치노트 14.1 - 인벤"))
	now = now.Add(10 * time.Second)
	g.HandleReport(page("롤 패치노트 14.1 - 인벤"))
	g.WaitAI()
	if f.n() != 0 {
		t.Fatal("사이트는 15초 넘게 볼 때만 묻는다")
	}
	now = now.Add(6 * time.Second)
	g.HandleReport(page("롤 패치노트 14.1 - 인벤"))
	g.WaitAI()
	if f.n() != 1 || !f.calls[0].Site || f.calls[0].Title != "롤 패치노트 14.1 - 인벤" {
		t.Fatalf("페이지 제목으로 묻는다: %+v", f.calls)
	}
	if r := g.HandleReport(page("롤 패치노트 14.1 - 인벤")); len(r.Minimize) != 1 {
		t.Fatal("오락 사이트면 내린다")
	}
	// 같은 사이트의 다른 페이지는 다시 묻지 않고 바로 막는다
	now = now.Add(31 * time.Second)
	if r := g.HandleReport(page("자유게시판 - 인벤")); len(r.Minimize) != 1 || f.n() != 1 {
		t.Fatalf("사이트 이름으로 판단: %v calls=%d", r.Minimize, f.n())
	}
	// 선생님이 허용 단어로 넣으면 막지 않는다
	g.st.Settings.PcAllowedKeywords = []string{"인벤"}
	now = now.Add(31 * time.Second)
	if r := g.HandleReport(page("자유게시판 - 인벤")); len(r.Minimize) != 0 {
		t.Fatal("허용 단어가 AI 판단보다 우선")
	}
}

// 제목이 계속 움직이는 사이트는 15초를 못 채워도 묻는다. 공부 타이머가 하루 횟수를 다 쓰지는 않게 30분에 한 번만
func TestAIJudgesSitesWhoseTitleKeepsMoving(t *testing.T) {
	now := at(9, 0)
	g, _ := newTestGuard(t, &now)
	f := &fakeAI{reply: func(t ai.Target) model.AiAppVerdict {
		return model.AiAppVerdict{Type: "site", App: "다시보기", Label: "다시보기", Entertainment: strings.Contains(t.Title, "다시보기"), Category: "video"}
	}}
	g.Classifier = f.classify
	look := func(from, n int, title string) (minimized int) {
		for i := from; i < from+n; i++ {
			w := WindowInfo{Hwnd: 3, Exe: "chrome.exe", Title: fmt.Sprintf("%d %s - Chrome", i, title)}
			minimized += len(g.HandleReport(Report{Foreground: &w, Windows: []WindowInfo{w}}).Minimize)
			g.WaitAI()
			now = now.Add(2 * time.Second)
		}
		return
	}
	look(0, 300, "초 남음") // 10분
	if f.n() != 1 {
		t.Fatalf("타이머는 한 번만: %d", f.n())
	}
	now = now.Add(20 * time.Minute)
	if look(300, 30, "다시보기") == 0 || f.n() != 2 {
		t.Fatalf("흐르는 제목도 잡는다: %d", f.n())
	}
}

func TestAINotUsedInRestOrWithoutKeyOrOverLimit(t *testing.T) {
	now := at(10, 5) // 휴식
	g, _ := newTestGuard(t, &now)
	f := &fakeAI{reply: func(t ai.Target) model.AiAppVerdict { return model.AiAppVerdict{Entertainment: true} }}
	g.Classifier = f.classify
	fg := &WindowInfo{Hwnd: 7, Exe: "brawl.exe", Title: "Brawl"}
	for i := 0; i < 3; i++ {
		g.HandleReport(Report{Foreground: fg, Windows: []WindowInfo{*fg}})
		now = now.Add(10 * time.Second)
	}
	g.WaitAI()
	if f.n() != 0 {
		t.Fatal("쉬는 시간엔 묻지도 막지도 않는다")
	}
	// 키도 없고 테스트용 판단기도 없으면 묻지 않는다
	now = at(9, 10)
	g.Classifier = nil
	for i := 0; i < 3; i++ {
		g.HandleReport(Report{Foreground: fg, Windows: []WindowInfo{*fg}})
		now = now.Add(10 * time.Second)
	}
	if len(g.aiInFlight) != 0 || len(g.st.AiApps) != 0 || g.st.AiCalls != 0 {
		t.Fatal("API 키가 없으면 AI를 쓰지 않는다")
	}
	// 하루 한도
	g.Classifier = f.classify
	g.st.AiCallsDate, g.st.AiCalls = "2026-03-02", aiDailyLimit
	for i := 0; i < 3; i++ {
		g.HandleReport(Report{Foreground: fg, Windows: []WindowInfo{*fg}})
		now = now.Add(10 * time.Second)
	}
	g.WaitAI()
	if f.n() != 0 {
		t.Fatal("하루 한도를 넘으면 묻지 않는다")
	}
	// 마지막 한 번을 쓰면 선생님에게 남긴다
	told := func() (n int) {
		for _, op := range g.st.Outbox {
			if strings.Contains(op.Strings["text"], "판단하는 횟수") {
				n++
			}
		}
		return
	}
	g.st.AiCalls = aiDailyLimit - 2
	for i, want := range []int{0, 1, 1} {
		w := &WindowInfo{Hwnd: 9, Exe: string(rune('a'+i)) + "pp.exe", Title: "창"}
		for range 3 {
			g.HandleReport(Report{Foreground: w, Windows: []WindowInfo{*w}})
			now = now.Add(10 * time.Second)
		}
		g.WaitAI()
		if told() != want {
			t.Fatalf("%d번째 앱 뒤 알림 %d개", i+1, told())
		}
	}
}

func TestWarnOnlyModeNeverLocks(t *testing.T) {
	now := at(9, 10)
	g, _ := newTestGuard(t, &now)
	g.st.Settings.DistractionLockThreshold = 0
	w := WindowInfo{Hwnd: 1, Exe: "chrome.exe", Title: "먹방 - YouTube - Chrome"}
	for i := 0; i < 6; i++ {
		g.HandleReport(Report{Foreground: &w, Windows: []WindowInfo{w}})
		now = now.Add(31 * time.Second)
	}
	if g.State().Locked || g.notice.Kind != "warn" || g.st.Distractions["2026-03-02_m"] != 6 {
		t.Fatalf("경고만: %+v %v", g.notice, g.st.Distractions)
	}
}

// 실제 SDK로 보내는 요청 모양 (가짜 Claude 서버)
func TestAIClientRequestShape(t *testing.T) {
	var got map[string]any
	var beta string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		beta = r.Header.Get("anthropic-beta")
		_ = json.NewDecoder(r.Body).Decode(&got)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"id":"msg_1","type":"message","role":"assistant","model":"claude-opus-5-5",
			"content":[{"type":"text","text":"{\"entertainment\":true,\"category\":\"community\",\"label\":\"디시\",\"site\":\"디시인사이드\",\"reason\":\"커뮤니티\"}"}],
			"stop_reason":"end_turn","stop_sequence":null,"usage":{"input_tokens":5,"output_tokens":5}}`))
	}))
	defer srv.Close()
	c := ai.New("sk-test", "claude-opus-5-5", srv.URL)
	v, err := c.Classify(context.Background(), ai.Target{Site: true, Exe: "chrome.exe", Label: "Chrome", Title: "실시간 베스트 - 디시인사이드"}, at(9, 0))
	if err != nil {
		t.Fatal(err)
	}
	if v.Type != "site" || v.App != "디시인사이드" || !v.Entertainment || v.Category != "community" {
		t.Fatalf("판단 결과: %+v", v)
	}
	if !strings.Contains(beta, "server-side-fallback-2026-07-01") || got["fallbacks"] != "default" {
		t.Fatalf("거절 폴백: beta=%q fallbacks=%v", beta, got["fallbacks"])
	}
	oc, _ := got["output_config"].(map[string]any)
	if oc["effort"] != "low" || oc["format"] == nil {
		t.Fatalf("output_config: %v", oc)
	}
	b, _ := json.Marshal(got["messages"])
	if !strings.Contains(string(b), "실시간 베스트 - 디시인사이드") {
		t.Fatalf("페이지 제목을 보낸다: %s", b)
	}
}

func TestWeakModeWarnsAndReportsButNeverLocks(t *testing.T) {
	now := at(9, 10)
	g, p := newTestGuard(t, &now)
	g.st.Command.DeviceModes = map[string]string{"pc1": "weak"}
	rep := Report{Foreground: &WindowInfo{Hwnd: 1, Exe: "chrome.exe", Title: "영상 - YouTube - Chrome"}, Windows: []WindowInfo{{Hwnd: 1, Exe: "chrome.exe", Title: "영상 - YouTube - Chrome"}}}
	for i := 0; i < 4; i++ {
		res := g.HandleReport(rep)
		if len(res.Minimize) != 1 {
			t.Fatalf("약하게도 오락 창은 내린다: %v", res.Minimize)
		}
		now = now.Add(31 * time.Second)
	}
	g.Enforce()
	if g.State().Locked {
		t.Fatal("약하게는 잠그지 않는다")
	}
	if len(g.st.SoftReasons) == 0 || g.st.SoftReasons[0].Type != "distraction" {
		t.Fatalf("잠갔을 이유는 선생님한테 알릴 것으로 남는다: %+v", g.st.SoftReasons)
	}
	if !strings.Contains(g.notice.Title, "알렸어요") {
		t.Fatalf("경고 화면에 잠금 대신 알림: %+v", g.notice)
	}
	reports, pushes := 0, 0
	for _, op := range g.st.Outbox {
		if op.Strings["type"] == "report" {
			reports++
		}
		if strings.Contains(op.Strings["t"], "알림") {
			pushes++
		}
		if op.Strings["type"] == "lock" {
			t.Fatal("잠금 기록이 있으면 안 됨")
		}
	}
	if reports != 1 || pushes != 1 {
		t.Fatalf("선생님한테 한 번 알린다: %d %d", reports, pushes)
	}
	st, _ := g.statusLocked()
	if st.Mode != "weak" || st.Locked {
		t.Fatalf("상태에 관리 강도가 들어간다: %+v", st.Mode)
	}
	// 수업 끝나고 인증 안 해도 잠그지 않는다
	now = at(10, 40)
	g.Enforce()
	if g.State().Locked {
		t.Fatal("인증을 안 해도 약하게는 안 잠근다")
	}
	_ = p
}

func TestTutorModeDoesNotWatch(t *testing.T) {
	now := at(9, 10)
	g, p := newTestGuard(t, &now)
	g.cfg.Pairing.Mode = "tutor"
	p.running = []string{"steam.exe"}
	g.st.Settings.PcBlockedApps = []string{"steam.exe"}
	res := g.HandleReport(Report{Foreground: &WindowInfo{Hwnd: 1, Exe: "chrome.exe", Title: "영상 - YouTube - Chrome"}, Windows: []WindowInfo{{Hwnd: 1, Exe: "chrome.exe", Title: "영상 - YouTube - Chrome"}}})
	g.Enforce()
	if len(res.Minimize) != 0 || len(p.killed) != 0 || g.st.Distractions["2026-03-02_m"] != 0 {
		t.Fatalf("과외용은 막지도 세지도 않는다: %v %v", res.Minimize, p.killed)
	}
	st, _ := g.statusLocked()
	if st.Pc.Activity.Current != nil || st.ForegroundApp != "" || st.Mode != "tutor" {
		t.Fatalf("과외용은 활동을 보내지 않는다: %+v", st.Pc.Activity)
	}
}

func TestFrontWindowOutsideTheListIsSeen(t *testing.T) {
	now := at(9, 10)
	g, _ := newTestGuard(t, &now)
	res := g.HandleReport(Report{Foreground: &WindowInfo{Hwnd: 5, Exe: policy.NormExe(g.st.Settings.PcBlockedApps[0])}, Windows: []WindowInfo{{Hwnd: 2, Exe: "hwp.exe", Title: "숙제"}}})
	if len(res.Minimize) != 1 || res.Minimize[0] != 5 {
		t.Fatalf("제목 없는 맨 앞 창도 내린다: %v", res.Minimize)
	}
}

// 쉬는 시간에 유튜브를 작은 창(PIP)으로 띄우고 탭을 바꿔 두면 제목이 「PIP 모드」뿐이라 어떤 영상인지 기억해 두고 판단한다
func TestSmallVideoWindowIsJudgedByThePageItCameFrom(t *testing.T) {
	const pip = "PIP 모드"
	rep := func(front string, wins ...WindowInfo) Report {
		return Report{Foreground: &WindowInfo{Hwnd: 1, Exe: "chrome.exe", Title: front}, Windows: append([]WindowInfo{{Hwnd: 1, Exe: "chrome.exe", Title: front}}, wins...)}
	}
	small := WindowInfo{Hwnd: 7, Exe: "chrome.exe", Title: pip}
	for _, c := range []struct {
		from string
		want int
	}{{"재밌는 영상 - YouTube - Chrome", 1}, {"수학 개념 강의 - EBSi - Chrome", 0}} {
		now := at(8, 50) // 공부 시간 전
		g, _ := newTestGuard(t, &now)
		g.HandleReport(rep(c.from))
		g.HandleReport(rep("수능특강 답지 - Chrome", small)) // 작은 창이 뜨면서 탭도 바꿨다
		now = at(9, 10)
		for i := 0; i < 2; i++ { // 내렸던 창을 다시 올려도
			res := g.HandleReport(rep("수능특강 답지 - Chrome", small))
			if len(res.Minimize) != c.want {
				t.Fatalf("%s → %v", c.from, res.Minimize)
			}
			g.HandleReport(rep("수능특강 답지 - Chrome"))
		}
		if g.st.Distractions["2026-03-02_m"] != c.want {
			t.Fatalf("%s: 센 횟수 %v", c.from, g.st.Distractions)
		}
	}
	for _, title := range []string{"Picture in picture", "화면 속 화면", "Picture-in-Picture"} {
		if !policy.IsPip("msedge.exe", title) {
			t.Fatal(title)
		}
	}
	if policy.IsPip("hwp.exe", pip) || policy.IsPip("chrome.exe", "PIP 설치하는 법 - 블로그 - Chrome") {
		t.Fatal("작은 창이 아니다")
	}
}

// 크롬·엣지의 「창 이름 지정」을 쓰면 창 제목이 그 이름만 남는다 (제목과 앱 번호는 진짜 윈도우의 크롬·엣지에서 본 것)
func TestRenamedBrowserWindowIsBlocked(t *testing.T) {
	for _, c := range []struct {
		exe, title, id string
		want           bool
	}{
		{"chrome.exe", "공부", "Chrome.chrome.Default", true},
		{"msedge.exe", "공부 - 영어", "MSEdge", true},
		{"chrome.exe", "PIP 모드", "Chrome", true},
		{"chrome.exe", "재밌는 영상 - YouTube - Chrome", "Chrome", false},
		{"chrome.exe", "재밌는 영상 - YouTube - Google Chrome", "Chrome", false},
		{"msedge.exe", "재밌는 영상 - YouTube - 프로필 1 - Microsoft\u200b Edge", "MSEdge.msedge.Default", false},
		{"msedge.exe", "재밌는 영상 - YouTube - [InPrivate] - Microsoft\u200b Edge", "MSEdge", false},
		{"chrome.exe", "EBSi", "Chrome._crx_agimnkijcaahngcdmfeangaknmldooml", false},
		{"chrome.exe", "EBSi", "Chrome.www.ebsi.co.kr_/", false},
		{"chrome.exe", "DevTools - localhost", "Chrome.DevToolsApp", false},
		{"chrome.exe", "Chrome", "Chrome.UserData.SystemProfile", false},
		{"chrome.exe", "업데이트 중", "", false},
		{"chrome.exe", "", "Chrome", false},
		{"hwp.exe", "공부", "Hwp", false},
	} {
		if got := policy.NamedWindow(c.exe, c.title, func() string { return c.id }); got != c.want {
			t.Errorf("%q %q %q → %v", c.exe, c.title, c.id, got)
		}
	}
	now := at(9, 10)
	g, _ := newTestGuard(t, &now)
	w := WindowInfo{Hwnd: 3, Exe: "chrome.exe", Title: "공부", Named: true}
	if res := g.HandleReport(Report{Foreground: &w, Windows: []WindowInfo{w}}); len(res.Minimize) != 1 {
		t.Fatalf("내리지 않았다: %v", res.Minimize)
	}
	if g.st.Distractions["2026-03-02_m"] != 1 || !strings.Contains(g.notice.Text, "창 이름을 지우면") {
		t.Fatalf("경고: %v %+v", g.st.Distractions, g.notice)
	}
	if got := policy.PageTitle("수학 - [InPrivate] - Microsoft\u200b Edge"); got != "수학" {
		t.Fatal(got)
	}
}

func TestRenamedProgramIsJudgedByWhatItIs(t *testing.T) {
	for _, c := range []struct {
		path, orig string
		installed  bool
		want       string
	}{
		{`C:\Program Files\Hnc\Office\Bin\Hwp.exe`, "Hwp.exe", true, "hwp.exe"},
		{`C:\Program Files\Hnc\Office\Bin\Hwp.exe`, "HwpApp", true, "hwp.exe"},
		{`C:\Windows\explorer.exe`, "EXPLORER.EXE", true, "explorer.exe"},
		{`C:\Users\s\AppData\Local\Programs\Microsoft VS Code\Code.exe`, "electron.exe", false, "code.exe (electron.exe)"},
		{`C:\Users\s\Downloads\hwp.exe`, "chrome.exe", false, "chrome.exe"},
		{`C:\Program Files\WindowsApps\Microsoft.WindowsCalculator_11\CalculatorApp.exe`, "", true, "calculatorapp.exe"},
		{`C:\Users\s\Downloads\explorer.exe`, "", false, "explorer.exe (정보 없음)"},
		{`C:\Users\s\Downloads\hwp.exe`, "Game.exe", false, "hwp.exe (game.exe)"},
		{`C:\Users\s\Downloads\game.exe`, "Game2.exe", false, "game.exe"},
		{"whale.exe", "chrome.exe", true, "whale.exe"},
	} {
		got := JudgedExe(c.path, c.orig, c.installed)
		if got != c.want {
			t.Errorf("%s %s → %s", c.path, c.orig, got)
		}
		if strings.Contains(got, " (") && (policy.IsProtectedExe(got) || aiSkipExe[policy.NormExe(got)]) {
			t.Errorf("%s 를 여전히 믿는다", got)
		}
	}
}

func TestPortSquatterIsReportedOncePerTenMinutes(t *testing.T) {
	now := at(9, 10)
	g, _ := newTestGuard(t, &now)
	g.st.Settings.PushOn = true
	g.OnPortTaken("fake.exe")
	g.OnPortTaken("fake.exe")
	events, pushes := 0, 0
	for _, op := range g.st.Outbox {
		if strings.HasPrefix(op.Path, "events/") && op.Strings["type"] == "tamper" {
			events++
		}
		if strings.HasPrefix(op.Path, "notify/") {
			pushes++
		}
	}
	if events != 2 || pushes != 1 {
		t.Fatalf("기록은 두 번, 알림은 한 번: %d %d", events, pushes)
	}
}

// 프로그램으로 쉬지 않고 꺼도 기록이 넘쳐서 다른 기록을 밀어내지 않는다
func TestEndlessKillsDoNotFloodTheRecord(t *testing.T) {
	now := at(9, 10)
	g, _ := newTestGuard(t, &now)
	for i := 0; i < 600; i++ { // 5초마다 한 번씩 50분
		g.OnAgentKilled("학생", "loop")
		now = now.Add(5 * time.Second)
	}
	n := 0
	for _, op := range g.st.Outbox {
		if op.Strings["type"] == "tamper" {
			n++
		}
	}
	if n < 10 || n > 16 || g.st.AgentKills != 600 {
		t.Fatalf("기록 %d개, 센 횟수 %d", n, g.st.AgentKills)
	}
}

// 서버(push.js payloadOf)는 제목 600자, 내용 2400자에서 자른다. 잠긴 글이 거기서 잘리면 선생님 기기가 못 푼다
func TestLongPushStillOpensAfterTheServerCut(t *testing.T) {
	now := at(9, 10)
	g, _ := newTestGuard(t, &now)
	g.st.Settings.PushOn = true
	g.pushLocked(pushMsg{Title: strings.Repeat("가", 900), Message: strings.Repeat("나", 9000)})
	op := g.st.Outbox[len(g.st.Outbox)-1]
	sealed := func(s string) int { return 3 + (len(s)+28)*4/3 + 1 }
	if sealed(op.Strings["t"]) > 600 || sealed(op.Strings["b"]) > 2400 {
		t.Fatalf("너무 길다: %d %d", sealed(op.Strings["t"]), sealed(op.Strings["b"]))
	}
}

// 연결 코드를 뜯어낸 학생이 일정을 비우면(명령 번호는 못 올린다) 선생님에게 알리고, 선생님이 고친 것은 알리지 않는다
func TestScheduleEmptiedBehindTheTeachersBackIsReported(t *testing.T) {
	now := at(9, 10)
	g, _ := newTestGuard(t, &now)
	cmd := model.Command{Rev: 5}
	items, date := g.st.Schedule.Items, "2026-03-02"
	down := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		doc := func(v any) {
			b, _ := json.Marshal(v)
			_ = json.NewEncoder(w).Encode(map[string]any{"name": "x/y/z", "fields": map[string]any{"data": map[string]string{"stringValue": string(b)}}})
		}
		switch {
		case strings.HasSuffix(r.URL.Path, "config/command"):
			doc(cmd)
		case strings.Contains(r.URL.Path, "/schedules/") && down:
			w.WriteHeader(503)
		case strings.Contains(r.URL.Path, "/schedules/"):
			doc(model.Schedule{Date: date, Items: items})
		default:
			w.WriteHeader(404)
		}
	}))
	defer srv.Close()
	g.BaseURL = srv.URL
	reports := func(min int) (n int) {
		now = now.Add(time.Duration(min) * time.Minute)
		g.fetch(t.Context())
		for _, o := range g.st.Outbox {
			if strings.Contains(o.Strings["t"], "다른 곳에서 일정이") {
				n++
			}
		}
		return n
	}
	reports(0)
	full := items
	// 선생님이 고침: 쓰고 나서 번호가 오른다. 그 사이에 읽어도, 번호만 받고 끊겨도 알리지 않는다
	items = nil
	reports(11)
	cmd.Rev = 6
	down = true
	reports(1)
	down, items = false, full[:1]
	if n := reports(11) + reports(3) + reports(11); n != 0 {
		t.Fatalf("선생님이 고친 것을 알렸다: %d", n)
	}
	// 학생이 몰래 비움
	items = nil
	if n := reports(11); n != 0 {
		t.Fatal("바로 알리면 안 된다 (선생님이 쓰는 중일 수 있다)")
	}
	if n := reports(3); n != 1 {
		t.Fatalf("알려야 한다: %d", n)
	}
	if n := reports(11); n != 1 {
		t.Fatalf("한 번만 알린다: %d", n)
	}
	// 날짜만 바꿔 적어도 오늘 일정이다
	items, date = full, "2020-01-01"
	reports(11)
	if s := g.st.Schedule; s == nil || s.Date != "2026-03-02" {
		t.Fatalf("안에 적힌 날짜를 믿었다: %+v", s)
	}
	// 번호만 바꿔도 알아챈다 (면제받은 일정의 번호를 붙이는 것)
	items = slices.Clone(full)
	items[0].ID = "x"
	if n := reports(11) + reports(3); n != 3 {
		t.Fatalf("번호를 바꾼 것을 알려야 한다: %d", n)
	}
}
