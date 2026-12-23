package guard

import (
	"encoding/json"
	"math/rand"
	"strings"
	"testing"
	"time"

	"studymate/pc/internal/model"
	"studymate/pc/internal/policy"
)

// 학생이 연결 코드로 망가진 기록을 심어도 지킴이가 죽으면 안 된다 (죽으면 잠금이 풀린다).
// 진짜 모양의 문서를 여기저기 이상한 값으로 바꿔서 화면·잠금·보고를 모두 돌려 본다.
func TestHostileDocumentsNeverCrashTheGuard(t *testing.T) {
	const (
		settings = `{"studentName":"민수","managerName":"형","remindBeforeEndMin":5,"distractionLockThreshold":3,"pinSalt":"s","pinHash":"p2:1000:ab","pinUnlockMinutes":60,"pcBlockDuringStudy":true,"pcBlockedApps":["steam.exe"],"pcDistractingKeywords":["유튜브"],"pcFollowTablet":true,"pcAllowedApps":["a.exe"],"pcAllowedKeywords":["인강"],"aiAppCheck":true,"provider":"gemini","aiRoutes":{"apps":{"provider":"openai","model":"x"}},"pushOn":true}`
		command  = `{"rev":3,"manualLock":{"locked":true,"message":"그만","at":5},"deviceLocks":{"pc1":{"locked":true,"message":"","at":1}},"revoked":["x"],"deviceModes":{"pc1":"strong"},"forgiveRev":1,"reviews":{"2026-03-02_m":{"status":"exempt","comment":"","at":3}}}`
		schedule = `{"date":"2026-03-02","items":[{"id":"m","start":"09:00","end":"10:00","title":"수학","subject":"수학","kind":"study","requirePhoto":true,"quiz":{"mode":"auto","count":3}},{"id":"r","start":"10:00","end":"10:20","title":"휴식","kind":"rest"}],"note":"","updatedAt":1}`
		device   = `{"id":"tab","kind":"android","name":"태블릿","lastSeen":1772409900000,"locked":true,"lockReasons":[{"type":"distraction","itemId":"m","title":"수학","since":1,"message":"x"}],"pinOverrideUntil":0,"today":{"date":"2026-03-02","items":{"m":{"state":"pending","attempts":1,"distractions":9}}},"mode":"strong"}`
	)
	rnd := rand.New(rand.NewSource(7))
	junk := []any{nil, true, -1.0, 0.0, 1e18, -1e18, 1e300, 1.5, "", " ", "x", "25:99", "24:00", "-1:00", "2026-03-02", "0000-00-00", strings.Repeat("가", 5000), "\x00\xff", "p2:0:", "p2:-5:zz", "p2:99999999999:ab", []any{}, []any{nil}, map[string]any{}, map[string]any{"": nil}}
	var bend func(v any) any
	bend = func(v any) any {
		if rnd.Intn(12) == 0 {
			return junk[rnd.Intn(len(junk))]
		}
		switch x := v.(type) {
		case map[string]any:
			for k := range x {
				x[k] = bend(x[k])
			}
		case []any:
			for i := range x {
				x[i] = bend(x[i])
			}
		}
		return v
	}
	doc := func(s string) []byte {
		var v any
		_ = json.Unmarshal([]byte(s), &v)
		b, _ := json.Marshal(bend(v))
		return b
	}
	now := at(9, 10)
	g, _ := newTestGuard(t, &now)
	for i := 0; i < 5000; i++ {
		now = at(rnd.Intn(24), rnd.Intn(60))
		if s, err := model.ParseSettings(string(doc(settings))); err == nil {
			s.AiAppCheck = false // 여기서는 인터넷을 쓰지 않는다
			g.st.Settings = s
		}
		var c model.Command
		if json.Unmarshal(doc(command), &c) == nil {
			g.st.Command = c
		}
		var sch model.Schedule
		if json.Unmarshal(doc(schedule), &sch) == nil {
			g.st.Schedule = &sch
			g.st.FetchedDate = policy.DateKey(now)
		}
		var ds model.DeviceStatus
		if json.Unmarshal(doc(device), &ds) == nil {
			g.st.Others = []model.DeviceStatus{ds}
		}
		g.Enforce()
		g.State()
		g.HandleReport(Report{Foreground: &WindowInfo{Hwnd: 1, Exe: "chrome.exe", Title: "유튜브"}, Windows: []WindowInfo{{Hwnd: 1, Exe: "chrome.exe", Title: "유튜브"}}})
		g.mu.Lock()
		g.statusLocked()
		g.mu.Unlock()
		if i%50 == 0 {
			start := time.Now()
			g.st.PinBlockedUntil = 0
			g.Pin("123456")
			if d := time.Since(start); d > 3*time.Second {
				t.Fatalf("PIN 확인이 %v 걸렸다: %q", d, g.st.Settings.PinHash)
			}
		}
	}
}
