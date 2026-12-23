package policy

import (
	"strings"
	"testing"
	"time"

	"studymate/pc/internal/model"
)

func at(h, m int) time.Time { return time.Date(2026, 3, 2, h, m, 0, 0, KST) }

func testSched() *model.Schedule {
	return &model.Schedule{Date: "2026-03-02", Items: []model.ScheduleItem{
		{ID: "m", Start: "09:00", End: "10:00", Title: "수학", Kind: "study", RequirePhoto: true},
		{ID: "r", Start: "10:00", End: "10:20", Title: "휴식", Kind: "rest"},
		{ID: "e", Start: "10:20", End: "11:00", Title: "영어", Kind: "study"},
		{ID: "q", Start: "21:00", End: "21:20", Title: "복습 퀴즈", Kind: "quiz"},
	}}
}

func TestActiveFocus(t *testing.T) {
	s := testSched()
	s.Items = append(s.Items,
		model.ScheduleItem{ID: "l", Start: "12:00", End: "13:00", Title: "점심", Kind: "meal"},
		model.ScheduleItem{ID: "o", Start: "13:00", End: "13:30", Title: "방 정리", Kind: "other"},
		model.ScheduleItem{ID: "w", Start: "12:30", End: "12:50", Title: "단어 암기", Kind: "study"},
		model.ScheduleItem{ID: "k", Start: "15:00", End: "17:00", Title: "병원", Kind: "sick"},
		model.ScheduleItem{ID: "z", Start: "23:00", End: "23:59", Title: "취침", Kind: "sleep"},
		model.ScheduleItem{ID: "o2", Start: "21:00", End: "21:30", Title: "샤워", Kind: "other"},
	)
	c := model.Command{}
	cases := []struct {
		min  int
		want string
	}{
		{9*60 + 30, "m"},  // 공부
		{10*60 + 5, ""},   // 휴식
		{21*60 + 5, "q"},  // 퀴즈가 「기타」보다 먼저
		{12*60 + 10, ""},  // 식사
		{12*60 + 40, "w"}, // 식사 안의 짧은 공부는 막는다
		{13*60 + 10, "o"}, // 기타도 쉬는 시간이 아니면 막는다
		{16 * 60, ""},     // 아픔·병원
		{23*60 + 10, ""},  // 취침
		{14 * 60, ""},     // 일정이 없는 빈 시간
	}
	for _, cs := range cases {
		got := ""
		if it := ActiveFocus(s, c, "2026-03-02", cs.min); it != nil {
			got = it.ID
		}
		if got != cs.want {
			t.Errorf("%02d:%02d → %q, want %q", cs.min/60, cs.min%60, got, cs.want)
		}
	}
	c.Reviews = map[string]model.Review{"2026-03-02_m": {Status: "exempt"}}
	if it := ActiveFocus(s, c, "2026-03-02", 9*60+30); it != nil {
		t.Fatal("면제된 일정은 막지 않는다")
	}
	if it := ActiveFocus(s, model.Command{}, "2026-03-03", 9*60+30); it != nil {
		t.Fatal("다른 날짜 일과표는 쓰지 않는다")
	}
}

func TestWarningLadder(t *testing.T) {
	s := model.DefaultSettings()
	if WarningsBeforeLock(s) != 2 || DistractionLocks(s, 2) || !DistractionLocks(s, 3) {
		t.Fatal("기준 3: 경고 2번, 3번째 잠금")
	}
	s.DistractionLockThreshold = 0
	if WarningsBeforeLock(s) != -1 || DistractionLocks(s, 100) {
		t.Fatal("기준 0: 경고만")
	}
	in := base(at(9, 30))
	in.Distractions = map[string]int{"m": 3}
	in.DistractionWhat = map[string]string{"m": "인벤"}
	o := Decide(in)
	if !o.Locked || !strings.Contains(o.Reasons[0].Message, "인벤") || !strings.Contains(o.Reasons[0].Message, "경고를 2번") {
		t.Fatalf("잠금 사유: %+v", o.Reasons)
	}
}

func TestAllowListsAndPageTitle(t *testing.T) {
	s := model.DefaultSettings()
	s.PcAllowedApps = []string{"Discord.exe"}
	s.PcAllowedKeywords = []string{"EBS"}
	if BlockedApp(s, "discord.exe") || !AllowedApp(s, `C:\x\DISCORD.EXE`) {
		t.Fatal("허용 프로그램은 막지 않는다")
	}
	if DistractingTitle(s, "EBS 수학 개념 강의 - YouTube - Chrome") != "" {
		t.Fatal("허용 단어가 딴짓 단어보다 우선")
	}
	if DistractingTitle(s, "먹방 - YouTube - Chrome") == "" {
		t.Fatal("허용 단어가 없으면 그대로 막는다")
	}
	for in, want := range map[string]string{
		"(3) 롤 패치노트 14.1 - 인벤 - Chrome":                   "롤 패치노트 14.1 - 인벤",
		"디시인사이드 - Microsoft\u200b Edge":                   "디시인사이드",
		"새 탭 - Chrome":                                    "",
		"Google - Chrome":                                 "",
		"수학 공부법 외 페이지 2개 - 개인 - Microsoft\u200b Edge":     "수학 공부법",
		"재밌는 영상 - YouTube - 프로필 1 - Microsoft\u200b Edge": "재밌는 영상 - YouTube", // 윈도우 서버 2025 의 진짜 엣지 제목
		"새 탭 - 프로필 1 - Microsoft\u200b Edge":              "",
		"쿠팡! - Whale":                                     "쿠팡!",
	} {
		if got := PageTitle(in); got != want {
			t.Errorf("PageTitle(%q) = %q, want %q", in, got, want)
		}
	}
	if !IsBrowser("C:\\Program Files\\Google\\Chrome\\chrome.exe") || IsBrowser("hwp.exe") {
		t.Fatal("브라우저 판단")
	}
}

func TestBlockedAndKeywords(t *testing.T) {
	s := model.DefaultSettings()
	for _, exe := range []string{"Steam.exe", `C:\Program Files (x86)\Steam\steam.exe`, "STEAM"} {
		if !BlockedApp(s, exe) {
			t.Errorf("%s 는 막혀야 함", exe)
		}
	}
	s.PcBlockedApps = append(s.PcBlockedApps, "explorer.exe", "svchost")
	if BlockedApp(s, "explorer.exe") || BlockedApp(s, "svchost.exe") {
		t.Error("윈도우 필수 프로세스는 설정에 있어도 끄지 않는다")
	}
	if BlockedApp(s, "hwp.exe") {
		t.Error("한글은 막지 않는다")
	}
	if k := DistractingTitle(s, "공부 브이로그 - YouTube - Chrome"); k != "YouTube" {
		t.Errorf("YouTube 를 찾아야 함: %q", k)
	}
	if k := DistractingTitle(s, "네이버 웹툰 - Whale"); k != "웹툰" {
		t.Errorf("웹툰: %q", k)
	}
	if k := DistractingTitle(s, "youtube music"); k != "YouTube" {
		t.Errorf("대소문자 무시: %q", k)
	}
	if k := DistractingTitle(s, "EBSi 고교강의 - Chrome"); k != "" {
		t.Errorf("인강 사이트는 괜찮다: %q", k)
	}
	s.PcDistractingKeywords = []string{"", "  "}
	if k := DistractingTitle(s, "아무거나"); k != "" {
		t.Error("빈 단어는 무시")
	}
}

func base(now time.Time) Input {
	return Input{Now: now, Settings: model.DefaultSettings(), Schedule: testSched(), DeviceID: "pc1", Distractions: map[string]int{}}
}

func TestManualLocks(t *testing.T) {
	in := base(at(9, 10))
	if Decide(in).Locked {
		t.Fatal("아무것도 없으면 안 잠김")
	}
	in.Command.ManualLock = model.ManualLock{Locked: true, Message: "전부"}
	o := Decide(in)
	if !o.Locked || o.Reasons[0].Type != "manual" || o.Reasons[0].Message != "전부" {
		t.Fatalf("모든 기기 잠금: %+v", o.Reasons)
	}
	in.Command.ManualLock = model.ManualLock{}
	in.Command.DeviceLocks = map[string]model.ManualLock{"tab": {Locked: true, Message: "태블릿만"}}
	if Decide(in).Locked {
		t.Fatal("다른 기기만 잠근 건 PC와 상관없음")
	}
	in.Command.DeviceLocks["pc1"] = model.ManualLock{Locked: true, Message: "PC만"}
	if o := Decide(in); !o.Locked || o.Reasons[0].Message != "PC만" {
		t.Fatalf("이 PC 잠금: %+v", o.Reasons)
	}
}

func TestFollowTablet(t *testing.T) {
	now := at(10, 30)
	in := base(now)
	tab := model.DeviceStatus{ID: "tab", Kind: "android", Name: "갤럭시 탭", LastSeen: at(10, 29).UnixMilli(), Locked: true,
		LockReasons: []model.LockReason{{Type: "missing_photo", ItemID: "m", Title: "수학"}, {Type: "manual", Message: "태블릿만"}}}
	in.Others = []model.DeviceStatus{tab}
	o := Decide(in)
	if !o.Locked || len(o.Reasons) != 1 || o.Reasons[0].Type != "missing_photo" || o.Reasons[0].Source != "갤럭시 탭" {
		t.Fatalf("태블릿 미인증 잠금은 따라가고, 태블릿만 건 잠금은 안 따라간다: %+v", o.Reasons)
	}
	in.Settings.PcFollowTablet = false
	if Decide(in).Locked {
		t.Fatal("따라가기 끄면 안 잠김")
	}
	in.Settings.PcFollowTablet = true
	stale := tab
	stale.LastSeen = at(10, 0).Add(-24 * time.Hour).UnixMilli()
	in.Others = []model.DeviceStatus{stale}
	if Decide(in).Locked {
		t.Fatal("어제 상태는 따라가지 않는다")
	}
	pin := tab
	pin.PinOverrideUntil = at(11, 0).UnixMilli()
	in.Others = []model.DeviceStatus{pin}
	if Decide(in).Locked {
		t.Fatal("태블릿이 보호자 PIN으로 풀려 있으면 따라가지 않는다")
	}
	other := tab
	other.Kind = "windows"
	in.Others = []model.DeviceStatus{other}
	if Decide(in).Locked {
		t.Fatal("다른 PC 잠금은 따라가지 않는다")
	}
}

func TestDistractionThresholdAndPin(t *testing.T) {
	in := base(at(9, 30))
	in.Distractions = map[string]int{"m": 2}
	if Decide(in).Locked {
		t.Fatal("2번은 아직")
	}
	in.Distractions["m"] = 3
	o := Decide(in)
	if !o.Locked || o.Reasons[0].Type != "distraction" || o.Reasons[0].ItemID != "m" {
		t.Fatalf("3번이면 잠금: %+v", o.Reasons)
	}
	if o.Focus == nil || o.Focus.ID != "m" {
		t.Fatal("집중 시간")
	}
	in.Settings.DistractionLockThreshold = 0
	if Decide(in).Locked {
		t.Fatal("0이면 딴짓으로 안 잠금")
	}
	in.Settings.DistractionLockThreshold = 3
	in.PinOverrideUntil = at(10, 30).UnixMilli()
	o = Decide(in)
	if o.Locked || !o.PinOverride || o.Focus != nil {
		t.Fatalf("보호자 PIN이면 잠금도 차단도 없음: %+v", o)
	}
}

func TestSinceKept(t *testing.T) {
	in := base(at(9, 30))
	in.Command.ManualLock = model.ManualLock{Locked: true}
	first := Decide(in)
	in.Now = at(9, 40)
	in.Previous = first.Reasons
	second := Decide(in)
	if second.Reasons[0].Since != at(9, 30).UnixMilli() {
		t.Fatalf("처음 잠긴 시각 유지: %d", second.Reasons[0].Since)
	}
	if !SameReasons(first.Reasons, second.Reasons) {
		t.Fatal("같은 이유")
	}
}

func TestCurrentNext(t *testing.T) {
	o := Decide(base(at(10, 10)))
	if o.Current == nil || o.Current.ID != "r" || o.Next == nil || o.Next.ID != "e" {
		t.Fatalf("지금/다음: %+v %+v", o.Current, o.Next)
	}
}

func TestPin(t *testing.T) {
	s := model.Settings{PinSalt: "saltX", PinHash: "a8a712ff69ad7bc596ed3becaed415046ad62265113b08194852d2606aa81ca4"}
	if !CheckPin(s, "1234") {
		t.Fatal("매니저와 같은 sha256(salt+pin)")
	}
	if CheckPin(s, "1235") || CheckPin(model.Settings{}, "") {
		t.Fatal("틀린 PIN")
	}
	s.PinHash = "p2:300000:ff2aeed6c6e4a9cebbb259b670b30fb0ea28a3bd3a55f17350389e50ff4d969c"
	if !CheckPin(s, "123456") || CheckPin(s, "123457") {
		t.Fatal("웹 util.test.ts, 태블릿 EngineTest.kt 와 같은 값")
	}
	for _, bad := range []string{"p2:", "p2:0:aa", "p2:x:aa", "p2:-1:aa"} {
		if CheckPin(model.Settings{PinSalt: "s", PinHash: bad}, "1234") {
			t.Fatal("망가진 모양", bad)
		}
	}
}

func TestKSTDates(t *testing.T) {
	// 한국 0시 30분 = UTC 전날 15시 30분
	u := time.Date(2026, 3, 1, 15, 30, 0, 0, time.UTC)
	if DateKey(u) != "2026-03-02" || MinuteOfDay(u) != 30 {
		t.Fatalf("%s %d", DateKey(u), MinuteOfDay(u))
	}
	if AppLabel(`C:\x\Chrome.exe`) != "Chrome" || AppLabel("someGame.exe") != "somegame" {
		t.Fatal(AppLabel("someGame.exe"))
	}
}
