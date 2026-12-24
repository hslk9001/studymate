package guard

import (
	"context"
	"fmt"
	"log"
	"sort"
	"strings"
	"time"

	"studymate/pc/internal/ai"
	"studymate/pc/internal/model"
	"studymate/pc/internal/policy"
)

// 선생님이 정한 목록에 없는 프로그램/사이트를 집중 시간에 쓰면 AI에게 한 번 묻는다.
// - 프로그램: 실행 파일마다 한 번 (5초 넘게 앞에 있을 때)
// - 브라우저: 페이지 제목마다 한 번 (15초 넘게 앞에 있을 때). AI가 알려 준 사이트 이름으로 같은 사이트의 다른 페이지도 판단한다
// 묻는 동안은 막지 않는다. 결과는 state.json 에 저장하고 매니저 기기 화면에 올린다.

const (
	aiDailyLimit = 40
	aiRetryAfter = 10 * time.Minute
	aiAppDwell   = 5 * time.Second
	aiPageDwell  = 15 * time.Second
	aiFlips      = 12               // 제목이 이만큼 내리 바뀌면 그 자리에서 묻는다
	aiFlipsAgain = 30 * time.Minute // 남은 시간을 제목에 적는 공부 타이머에 하루 횟수를 다 쓰지 않게
	aiMaxCache   = 300
)

// 묻지 않아도 되는 흔한 공부·업무·시스템 프로그램 (비용 아끼기)
var aiSkipExe = map[string]bool{
	"applicationframehost.exe": true, "taskmgr.exe": true, "systemsettings.exe": true, "searchapp.exe": true,
	"searchui.exe": true, "mmc.exe": true, "control.exe": true, "cmd.exe": true, "powershell.exe": true,
	"windowsterminal.exe": true, "notepad.exe": true, "hwp.exe": true, "winword.exe": true, "excel.exe": true,
	"powerpnt.exe": true, "onenote.exe": true, "acrobat.exe": true, "acrord32.exe": true, "code.exe": true,
	"zoom.exe": true, "teams.exe": true, "ms-teams.exe": true, "mspaint.exe": true, "calc.exe": true,
	"calculatorapp.exe": true, "snippingtool.exe": true, "screensketch.exe": true, "photos.exe": true,
	"kakaotalk.exe": true, "openwith.exe": true, "rundll32.exe": true, "msiexec.exe": true, "consent.exe": true,
}

// JudgedExe: 실행 파일 이름만 바꿔서 피하지 못하게, 무엇으로 볼지 정한다. orig 는 파일 안에 적힌 원래 이름(없으면 빈칸), installed 는 학생이 못 바꾸는 폴더에 있는지.
// - 브라우저를 hwp.exe 로 바꿔 두면 브라우저로 본다
// - 이름만 보고 믿어 주는 프로그램(시스템·흔한 공부 프로그램)인데 속이 다르면 "hwp.exe (game.exe)" 로 보고 여느 프로그램처럼 따진다
//
// shortcut: 파일에 원래 이름이 없는 게임을 선생님이 허용한 이름으로 바꾸면 모른다. 서명까지 보려면 WinVerifyTrust
func JudgedExe(path, orig string, installed bool) string {
	exe := policy.NormExe(path)
	if orig != "" {
		orig = policy.NormExe(orig)
	}
	if orig == exe || exe == "" {
		return exe
	}
	if policy.IsBrowser(orig) && !policy.IsBrowser(exe) {
		return orig
	}
	if (policy.IsProtectedExe(exe) || aiSkipExe[exe]) && !installed {
		if orig == "" {
			orig = "정보 없음"
		}
		return exe + " (" + orig + ")"
	}
	return exe
}

// Classifier: 테스트에서 바꿔 끼운다. nil 이면 Claude API
type Classifier func(ctx context.Context, t ai.Target) (model.AiAppVerdict, error)

func appKey(exe string) string   { return "app:" + policy.NormExe(exe) }
func pageKey(page string) string { return "page:" + strings.ToLower(page) }
func siteMatch(title, site string) bool {
	s := strings.ToLower(strings.TrimSpace(site))
	return len([]rune(s)) >= 2 && strings.Contains(strings.ToLower(title), s)
}

// aiVerdictLocked: 이 창에 대한 AI 판단 (없으면 nil)
func (g *Guard) aiVerdictLocked(w WindowInfo) *model.AiAppVerdict {
	if policy.IsBrowser(w.Exe) {
		page := policy.PageTitle(w.Title)
		if page == "" {
			return nil
		}
		if v, ok := g.st.AiApps[pageKey(page)]; ok {
			return &v
		}
		// 같은 사이트를 이미 판단했으면 그걸 쓴다 (오락 사이트, 또는 공부 사이트)
		for _, v := range g.st.AiApps {
			if v.Type == "site" && (v.Entertainment || v.Category == "study") && siteMatch(page, v.App) {
				vv := v
				return &vv
			}
		}
		return nil
	}
	if v, ok := g.st.AiApps[appKey(w.Exe)]; ok {
		return &v
	}
	return nil
}

// distractingWindowLocked: 집중 시간에 막을 창이면 (보여 줄 이름, 이유)
func (g *Guard) distractingWindowLocked(s model.Settings, w WindowInfo) (string, string) {
	if policy.BlockedApp(s, w.Exe) {
		return policy.AppLabel(w.Exe), "list"
	}
	if kw := policy.DistractingTitle(s, w.Title); kw != "" {
		return kw, "list"
	}
	if w.Named {
		return "창 이름으로 제목을 가린 브라우저", "named"
	}
	if !s.AiAppCheck || policy.AllowedApp(s, w.Exe) || policy.IsProtectedExe(w.Exe) {
		return "", ""
	}
	if policy.IsBrowser(w.Exe) && policy.AllowedTitle(s, w.Title) {
		return "", ""
	}
	if v := g.aiVerdictLocked(w); v != nil && v.Entertainment {
		return v.Label, "ai"
	}
	return "", ""
}

// maybeClassifyLocked: 맨 앞 창이 목록에도 AI 기록에도 없으면, 충분히 오래 앞에 있을 때 AI에게 묻는다
func (g *Guard) maybeClassifyLocked(s model.Settings, fg WindowInfo, now time.Time) {
	if !s.AiAppCheck || (g.apiKey == "" && g.Classifier == nil) {
		return
	}
	exe := policy.NormExe(fg.Exe)
	if exe == "" || policy.IsProtectedExe(exe) || policy.AllowedApp(s, exe) || aiSkipExe[exe] {
		return
	}
	var key string
	var dwell time.Duration
	t := ai.Target{Exe: exe, Label: policy.AppLabel(exe), Title: strings.TrimSpace(fg.Title)}
	if policy.IsBrowser(exe) {
		page := policy.PageTitle(fg.Title)
		if page == "" || policy.IsPip(exe, fg.Title) || policy.AllowedTitle(s, fg.Title) {
			g.fgKey = ""
			return
		}
		key, dwell = pageKey(page), aiPageDwell
		t.Site, t.Title = true, page
	} else {
		key, dwell = appKey(exe), aiAppDwell
	}
	if g.aiVerdictLocked(fg) != nil {
		g.flips = 0
		return
	}
	if key != g.fgKey {
		g.fgKey, g.fgSince = key, now
		// 제목 글자가 흐르거나 깜빡이는 사이트는 한 제목으로 15초를 못 채운다
		if g.flips++; !t.Site || g.flips < aiFlips || now.Sub(g.flipsAsked) < aiFlipsAgain {
			return
		}
		g.flipsAsked, dwell = now, 0
	}
	if now.Sub(g.fgSince) < dwell {
		return
	}
	g.flips = 0
	if g.aiInFlight[key] || now.Sub(g.aiFailedAt[key]) < aiRetryAfter {
		return
	}
	day := policy.DateKey(now)
	if g.st.AiCallsDate != day {
		g.st.AiCallsDate, g.st.AiCalls = day, 0
	}
	if g.st.AiCalls >= aiDailyLimit {
		return
	}
	if g.st.AiCalls++; g.st.AiCalls == aiDailyLimit {
		// 학생이 여러 페이지를 일부러 넘겨 다 써 버리면 그 뒤로는 아무것도 안 걸린다
		g.eventLocked("protection", fmt.Sprintf("💻 오늘 AI가 새 프로그램·페이지를 판단하는 횟수(%d번)를 다 썼어요. 내일까지는 막을 목록에 있는 것만 막아요", aiDailyLimit), nil)
	}
	g.aiInFlight[key] = true
	classify := g.Classifier
	if classify == nil {
		r := g.aiRoute
		if r.Provider == "" {
			r = s.RouteFor(model.FeatureApps)
		}
		base := g.AIBaseURL
		if base == "" {
			base = ai.RelayBase(s.AIBase, r.Provider)
		}
		if ck := r.Provider + "|" + r.Model + "|" + g.apiKey + "|" + base; g.aiClient == nil || g.aiClientKey != ck {
			g.aiClient = ai.NewFor(r.Provider, g.apiKey, r.Model, base)
			g.aiClient.OnUsage = func(u ai.Usage) {
				g.mu.Lock()
				g.usageLocked(u)
				g.mu.Unlock()
			}
			g.aiClientKey = ck
		}
		c := g.aiClient
		classify = func(ctx context.Context, t ai.Target) (model.AiAppVerdict, error) { return c.Classify(ctx, t, g.now()) }
	}
	g.aiWG.Add(1)
	go func() {
		defer g.aiWG.Done()
		ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
		defer cancel()
		v, err := classify(ctx, t)
		g.mu.Lock()
		delete(g.aiInFlight, key)
		if err != nil {
			g.aiFailedAt[key] = g.now()
			log.Printf("AI 판단 실패 %s: %s", key, shortErr(err)) // 주소에 AI 키가 들어 있을 수 있다
			g.mu.Unlock()
			return
		}
		if v.At == 0 {
			v.At = g.now().UnixMilli()
		}
		g.st.AiApps[key] = v
		g.pruneAiLocked()
		log.Printf("AI 판단 %s → 오락=%v (%s) %s", key, v.Entertainment, v.Category, v.Reason)
		g.saveLocked()
		g.mu.Unlock()
		g.Kick() // 기기 상태(매니저 화면)에 바로 올린다
	}()
}

// WaitAI: 테스트용. 진행 중인 AI 판단이 끝날 때까지 기다린다
func (g *Guard) WaitAI() { g.aiWG.Wait() }

func (g *Guard) pruneAiLocked() {
	if len(g.st.AiApps) <= aiMaxCache {
		return
	}
	type kv struct {
		k  string
		at int64
	}
	all := make([]kv, 0, len(g.st.AiApps))
	for k, v := range g.st.AiApps {
		all = append(all, kv{k, v.At})
	}
	sort.Slice(all, func(i, j int) bool { return all[i].at < all[j].at })
	for _, e := range all[:len(all)-aiMaxCache] {
		delete(g.st.AiApps, e.k)
	}
}

// aiListLocked: 매니저에 보여 줄 AI 판단 (최근 것 먼저, 같은 사이트는 한 번만)
func (g *Guard) aiListLocked() []model.AiAppVerdict {
	list := make([]model.AiAppVerdict, 0, len(g.st.AiApps))
	seen := map[string]bool{}
	for _, v := range g.st.AiApps {
		list = append(list, v)
	}
	sort.Slice(list, func(i, j int) bool { return list[i].At > list[j].At })
	out := list[:0]
	for _, v := range list {
		k := v.Type + ":" + strings.ToLower(v.App)
		if seen[k] {
			continue
		}
		seen[k] = true
		out = append(out, v)
		if len(out) >= 40 {
			break
		}
	}
	return out
}
