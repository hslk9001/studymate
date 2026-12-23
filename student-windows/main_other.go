//go:build !windows

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"strings"
	"time"

	"studymate/pc/internal/guard"
	"studymate/pc/internal/model"
	"studymate/pc/internal/policy"
	"studymate/pc/internal/remote"
)

// 윈도우가 아니면 개발용 미리보기만 된다: go run . dev  →  http://127.0.0.1:8765
func run(cmd string, args []string) int {
	switch cmd {
	case "version":
		fmt.Println(version)
		return 0
	case "licenses":
		fmt.Print(licenses)
		return 0
	case "dev":
		return devServer(args)
	default:
		fmt.Fprintln(os.Stderr, "이 프로그램은 윈도우용이에요. 개발용 미리보기: go run . dev")
		return 2
	}
}

type devPlat struct{}

func (devPlat) KillProcesses(func(string) bool) []string { return nil }
func (devPlat) Session() guard.Session {
	return guard.Session{ID: 1, User: "학생", LoggedOn: true}
}
func (devPlat) Battery() (int, bool) { return 64, false }
func (devPlat) OSName() string       { return "Windows 11 (개발용)" }

// devServer: 가짜 서비스(Guard)를 띄우고 ui.html 을 브라우저로 본다. ?mode=lock|notice|setup
func devServer(args []string) int {
	addr := "127.0.0.1:8765"
	if len(args) > 0 {
		addr = args[0]
	}
	dir, err := os.MkdirTemp("", "studymate-dev-")
	if err != nil {
		log.Fatal(err)
	}
	defer os.RemoveAll(dir)
	// 연결된 것처럼: 에뮬레이터 주소가 없으면 동기화는 실패하고 저장된 상태로만 돈다
	_ = guard.SaveConfig(dir, guard.Config{Pairing: remote.Pairing{ProjectID: "demo-studymate", APIKey: "dev", FID: strings.Repeat("d", 28)}, DeviceID: "devpc0000000000a", DeviceName: "학생 노트북"})
	now := time.Now()
	date := policy.DateKey(now)
	min := policy.MinuteOfDay(now)
	hm := func(m int) string { m = (m + 1440) % 1440; return fmt.Sprintf("%02d:%02d", m/60, m%60) }
	sched := model.Schedule{Date: date, Items: []model.ScheduleItem{
		{ID: "a", Start: hm(min - 120), End: hm(min - 60), Title: "수학 문제집 3단원", Kind: "study", RequirePhoto: true},
		{ID: "b", Start: hm(min - 60), End: hm(min - 50), Title: "쉬는 시간", Kind: "rest"},
		{ID: "c", Start: hm(min - 50), End: hm(min + 40), Title: "영어 단어 50개", Kind: "study", RequirePhoto: true},
		{ID: "d", Start: hm(min + 40), End: hm(min + 100), Title: "국어 비문학 2지문", Kind: "study"},
	}}
	settings := model.DefaultSettings()
	settings.StudentName, settings.ManagerName = "민준", "선생님"
	st := guard.State{Settings: settings, Schedule: &sched, FetchedDate: date, LastFetchAt: now.UnixMilli(), LastSyncOk: now.UnixMilli()}
	st.Command.DeviceLocks = map[string]model.ManualLock{"devpc0000000000a": {Locked: true, Message: "숙제 다 하고 연락해"}}
	b, _ := json.Marshal(st)
	_ = os.WriteFile(dir+"/state.json", b, 0o600)
	g := guard.New(dir, devPlat{})
	g.BaseURL = "http://127.0.0.1:1" // 인터넷에 안 나가게

	shim := `<script>
window.smDev = async (name, args) => {
  const r = await fetch('/dev/' + name, {method: 'POST', body: JSON.stringify(args)});
  return r.json();
};
window.smReady = async () => {
  const mode = new URLSearchParams(location.search).get('mode') || 'lock';
  const s = await (await fetch('/dev/state')).json();
  const kind = new URLSearchParams(location.search).get('kind') || 'start';
  if (mode === 'notice') s.notice = s.notice || (kind === 'warn'
    ? {id: 1, kind, title: '경고 1/2 — 지금은 「영어 단어 50개」 시간 (~' + s.items[2].end + ')', text: '인벤은 쉬는 시간에 해요. 앞으로 2번 더 하면 PC가 잠기고 선생님한테 알림이 가요.'}
    : {id: 1, kind, title: '영어 단어 50개 시작', text: '지금부터 ' + s.items[2].end + '까지 영어 단어 50개. 다 하면 태블릿으로 인증해요.'});
  window.sm.show(mode); window.sm.render(s);
  if (mode === 'setup') window.sm.setupInfo({computerName: 'DESKTOP-7Q2K', installed: new URLSearchParams(location.search).has('installed'), paired: true, deviceName: '학생 노트북'});
};
</script>`
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte(strings.Replace(uiHTML, "<script>", shim+"\n<script>", 1)))
	})
	mux.HandleFunc("GET /dev/state", func(w http.ResponseWriter, r *http.Request) { _ = json.NewEncoder(w).Encode(g.State()) })
	mux.HandleFunc("POST /dev/{name}", func(w http.ResponseWriter, r *http.Request) {
		var a []string
		_ = json.NewDecoder(r.Body).Decode(&a)
		arg := func(i int) string {
			if i < len(a) {
				return a[i]
			}
			return ""
		}
		var out any = guard.Result{OK: true}
		switch r.PathValue("name") {
		case "smPin":
			out = g.Pin(arg(0))
		case "smUnlockRequest":
			out = g.UnlockRequest(arg(0))
		case "smInstall":
			if _, ok := remote.ParsePairing(arg(0)); !ok {
				out = guard.Result{Message: "연결 코드가 이상해요. 선생님 앱에서 다시 복사해 주세요."}
			}
		case "smUninstall":
			out = guard.Result{OK: true, Message: "지웠어요 (개발용)"}
		}
		_ = json.NewEncoder(w).Encode(out)
	})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go g.Run(ctx)
	log.Printf("개발용 미리보기: http://%s/?mode=lock | notice | setup", addr)
	if err := http.ListenAndServe(addr, mux); err != nil {
		log.Print(err)
		return 1
	}
	return 0
}
