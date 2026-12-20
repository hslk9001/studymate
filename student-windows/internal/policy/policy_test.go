package policy

import (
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

func TestActiveStudy(t *testing.T) {
	s := testSched()
	c := model.Command{}
	if it := ActiveStudy(s, c, "2026-03-02", 9*60+30); it == nil || it.ID != "m" {
		t.Fatalf("수학 시간이어야 함: %v", it)
	}
	if it := ActiveStudy(s, c, "2026-03-02", 10*60+5); it != nil {
		t.Fatalf("휴식 시간엔 공부 아님: %v", it)
	}
	if it := ActiveStudy(s, c, "2026-03-02", 21*60+5); it == nil || it.ID != "q" {
		t.Fatalf("퀴즈 시간도 막는다: %v", it)
	}
	c.Reviews = map[string]model.Review{"2026-03-02_m": {Status: "exempt"}}
	if it := ActiveStudy(s, c, "2026-03-02", 9*60+30); it != nil {
		t.Fatal("면제된 일정은 막지 않는다")
	}
	if it := ActiveStudy(s, model.Command{}, "2026-03-03", 9*60+30); it != nil {
		t.Fatal("다른 날짜 일과표는 쓰지 않는다")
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
		t.Fatal("태블릿이 엄마 PIN으로 풀려 있으면 따라가지 않는다")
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
	if o.Study == nil || o.Study.ID != "m" {
		t.Fatal("공부 시간")
	}
	in.Settings.DistractionLockThreshold = 0
	if Decide(in).Locked {
		t.Fatal("0이면 딴짓으로 안 잠금")
	}
	in.Settings.DistractionLockThreshold = 3
	in.PinOverrideUntil = at(10, 30).UnixMilli()
	o = Decide(in)
	if o.Locked || !o.PinOverride || o.Study != nil {
		t.Fatalf("엄마 PIN이면 잠금도 차단도 없음: %+v", o)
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
