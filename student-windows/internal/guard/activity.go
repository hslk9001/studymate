package guard

import (
	"sort"
	"strings"
	"time"

	"studymate/pc/internal/model"
	"studymate/pc/internal/policy"
)

const (
	maxRecent   = 40
	maxTitleLen = 120
	idleCutoff  = 120 // 이만큼(초) 입력이 없으면 사용 시간에 넣지 않는다
)

// Activity: 오늘 어떤 프로그램을 얼마나 썼는지, 최근 창 바뀜 기록.
type Activity struct {
	Date    string                `json:"date"`
	Minutes map[string]float64    `json:"minutes"` // exe → 분
	Recent  []model.PcWindowEvent `json:"recent"`
	Current *model.PcWindowEvent  `json:"current"`
	IdleSec int                   `json:"idleSec"`
	LastAt  int64                 `json:"lastAt"`
}

func cleanTitle(t string) string {
	t = strings.Join(strings.Fields(t), " ")
	if r := []rune(t); len(r) > maxTitleLen {
		t = string(r[:maxTitleLen]) + "…"
	}
	return t
}

// Observe: 화면 쪽 프로그램이 2초마다 보내는 맨 앞 창 정보를 반영한다.
func (a *Activity) Observe(now time.Time, exe, title string, idleSec int, blocked bool) {
	date := policy.DateKey(now)
	if a.Date != date {
		*a = Activity{Date: date}
	}
	if a.Minutes == nil {
		a.Minutes = map[string]float64{}
	}
	ms := now.UnixMilli()
	exe = policy.NormExe(exe)
	title = cleanTitle(title)
	// 지난 보고 이후 시간을 앞 창 프로그램에 더한다 (너무 오래 비었으면 최대 10초만)
	if a.Current != nil && a.LastAt > 0 && a.IdleSec < idleCutoff {
		gap := float64(ms-a.LastAt) / 60000
		if gap > 10.0/60 {
			gap = 10.0 / 60
		}
		if gap > 0 {
			a.Minutes[a.Current.App] += gap
		}
	}
	a.LastAt = ms
	a.IdleSec = idleSec
	if exe == "" {
		a.Current = nil
		return
	}
	if a.Current == nil || a.Current.App != exe || a.Current.Title != title {
		ev := model.PcWindowEvent{At: ms, App: exe, Label: policy.AppLabel(exe), Title: title, Blocked: blocked}
		a.Current = &ev
		a.Recent = append([]model.PcWindowEvent{ev}, a.Recent...)
		if len(a.Recent) > maxRecent {
			a.Recent = a.Recent[:maxRecent]
		}
	} else if blocked && !a.Current.Blocked {
		a.Current.Blocked = true
		if len(a.Recent) > 0 {
			a.Recent[0].Blocked = true
		}
	}
}

// MarkBlocked: 맨 앞이 아닌 창이 막혔을 때도 기록에 남긴다.
func (a *Activity) MarkBlocked(now time.Time, exe, title string) {
	if a.Date != policy.DateKey(now) {
		return
	}
	ev := model.PcWindowEvent{At: now.UnixMilli(), App: policy.NormExe(exe), Label: policy.AppLabel(exe), Title: cleanTitle(title), Blocked: true}
	if len(a.Recent) > 0 && a.Recent[0].App == ev.App && a.Recent[0].Title == ev.Title && a.Recent[0].Blocked {
		return
	}
	a.Recent = append([]model.PcWindowEvent{ev}, a.Recent...)
	if len(a.Recent) > maxRecent {
		a.Recent = a.Recent[:maxRecent]
	}
}

func (a *Activity) Snapshot(now time.Time) model.PcActivity {
	out := model.PcActivity{Date: a.Date, Current: a.Current, IdleSec: a.IdleSec, Recent: a.Recent}
	if a.Date != policy.DateKey(now) {
		return model.PcActivity{Date: policy.DateKey(now), Recent: []model.PcWindowEvent{}, Apps: []model.PcAppUsage{}}
	}
	// 보고가 끊겼으면(잠금 화면/로그아웃) 지금 창은 없다고 본다
	if a.LastAt > 0 && now.UnixMilli()-a.LastAt > 30_000 {
		out.Current = nil
	}
	for app, m := range a.Minutes {
		if m < 0.5 {
			continue
		}
		out.Apps = append(out.Apps, model.PcAppUsage{App: app, Label: policy.AppLabel(app), Minutes: float64(int(m*10+0.5)) / 10})
	}
	sort.Slice(out.Apps, func(i, j int) bool { return out.Apps[i].Minutes > out.Apps[j].Minutes })
	if len(out.Apps) > 12 {
		out.Apps = out.Apps[:12]
	}
	if out.Apps == nil {
		out.Apps = []model.PcAppUsage{}
	}
	if out.Recent == nil {
		out.Recent = []model.PcWindowEvent{}
	}
	return out
}
