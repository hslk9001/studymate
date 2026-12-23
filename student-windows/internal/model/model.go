// Package model 은 매니저(manager/src/types.ts), 태블릿(core/Model.kt)과 같은 모양의 데이터다.
// Firestore 문서의 data 필드(JSON 문자열)에 들어간다. 모르는 필드는 무시하고, 없는 필드는 기본값을 쓴다.
package model

import (
	"encoding/json"
	"regexp"
	"strconv"
	"strings"
	"unicode"
)

type ScheduleItem struct {
	ID           string `json:"id"`
	Start        string `json:"start"`
	End          string `json:"end"`
	Title        string `json:"title"`
	Subject      string `json:"subject"`
	Detail       string `json:"detail"`
	Kind         string `json:"kind"` // study | quiz | other | rest | meal | sleep | sick
	RequirePhoto bool   `json:"requirePhoto"`
}

func (i ScheduleItem) StartMin() int { return ParseHM(i.Start) }
func (i ScheduleItem) EndMin() int   { return ParseHM(i.End) }

// IsStudy: 공부, 퀴즈
func (i ScheduleItem) IsStudy() bool { return i.Kind == "study" || i.Kind == "quiz" }

// RestKinds: 쉬는 시간 계열. 이때는 오락을 막지 않는다
var RestKinds = map[string]bool{"rest": true, "meal": true, "sleep": true, "sick": true}

// IsFocus: 집중 시간 — 쉬는 시간 계열이 아닌 모든 일정 (공부·퀴즈·기타). 게임·오락을 막는다
func (i ScheduleItem) IsFocus() bool { return !RestKinds[i.Kind] }

// NeedsProof: 끝나고 태블릿으로 인증해야 하는 일정
func (i ScheduleItem) NeedsProof() bool {
	return (i.RequirePhoto && i.Kind != "quiz") || i.Kind == "quiz"
}

// MaxItems: 하루 일정은 여기까지만 읽는다 (태블릿 Schedule.bounded 와 같다)
const MaxItems = 100

type Schedule struct {
	Date  string         `json:"date"`
	Items []ScheduleItem `json:"items"`
	Note  string         `json:"note"`
}

type Settings struct {
	StudentName              string             `json:"studentName"`
	ManagerName              string             `json:"managerName"`
	RemindBeforeEndMin       int                `json:"remindBeforeEndMin"`
	DistractionLockThreshold int                `json:"distractionLockThreshold"`
	PinSalt                  string             `json:"pinSalt"`
	PinHash                  string             `json:"pinHash"`
	PinUnlockMinutes         int                `json:"pinUnlockMinutes"`
	PushOn                   bool               `json:"pushOn"` // 선생님이 알림을 켰으면 notify 문서로 알린다
	AIBase                   string             `json:"aiBase"` // 서비스 모드의 AI 중계 서버 (비면 각 회사에 직접)
	PcBlockDuringStudy       bool               `json:"pcBlockDuringStudy"`
	PcBlockedApps            []string           `json:"pcBlockedApps"`
	PcDistractingKeywords    []string           `json:"pcDistractingKeywords"`
	PcFollowTablet           bool               `json:"pcFollowTablet"`
	PcAllowedApps            []string           `json:"pcAllowedApps"`
	PcAllowedKeywords        []string           `json:"pcAllowedKeywords"`
	AiAppCheck               bool               `json:"aiAppCheck"`
	Model                    string             `json:"model"`
	Provider                 string             `json:"provider"` // claude | gemini | openai
	GeminiModel              string             `json:"geminiModel"`
	OpenaiModel              string             `json:"openaiModel"`
	AiRoutes                 map[string]AiRoute `json:"aiRoutes"` // 기능별로 고른 AI (키: photo, schedule, quiz, qna, apps)
}

type Secrets struct {
	ClaudeAPIKey string `json:"claudeApiKey"`
	GeminiAPIKey string `json:"geminiApiKey"`
	OpenaiAPIKey string `json:"openaiApiKey"`
}

// KeyFor: 그 회사의 키
func (s Secrets) KeyFor(provider string) string {
	switch provider {
	case "gemini":
		return s.GeminiAPIKey
	case "openai":
		return s.OpenaiAPIKey
	}
	return s.ClaudeAPIKey
}

// AiRoute: 기능별 AI (매니저 types.ts 의 AiRoute). Model 이 비면 그 회사의 기본 모델
type AiRoute struct {
	Provider string `json:"provider"`
	Model    string `json:"model"`
}

// PC가 AI를 쓰는 기능 (프로그램·사이트 판단)
const FeatureApps = "apps"

func validProvider(p string) bool { return p == "claude" || p == "gemini" || p == "openai" }

// DefaultModelFor: 그 회사의 기본 모델
func (s Settings) DefaultModelFor(p string) string {
	var m string
	switch p {
	case "gemini":
		m, p = strings.TrimSpace(s.GeminiModel), DefaultGeminiModel
	case "openai":
		m, p = strings.TrimSpace(s.OpenaiModel), DefaultOpenaiModel
	default:
		m, p = strings.TrimSpace(s.Model), DefaultClaudeModel
	}
	if m == "" {
		return p
	}
	return m
}

// RouteFor: 이 기능에 쓸 회사·모델 (키는 보지 않는다)
func (s Settings) RouteFor(feature string) AiRoute {
	if r, ok := s.AiRoutes[feature]; ok && feature != "" && validProvider(r.Provider) {
		m := strings.TrimSpace(r.Model)
		if m == "" {
			m = s.DefaultModelFor(r.Provider)
		}
		return AiRoute{Provider: r.Provider, Model: m}
	}
	p := s.Provider
	if !validProvider(p) {
		p = "claude"
	}
	return AiRoute{Provider: p, Model: s.DefaultModelFor(p)}
}

// ResolveAI: 기능별로 고른 회사의 키가 없으면 기본 AI 로 한다
func ResolveAI(s Settings, sec Secrets, feature string) AiRoute {
	r := s.RouteFor(feature)
	if strings.TrimSpace(sec.KeyFor(r.Provider)) == "" && feature != "" {
		if b := s.RouteFor(""); strings.TrimSpace(sec.KeyFor(b.Provider)) != "" {
			return b
		}
	}
	return r
}

// UsageDoc: families/{id}/aiUsage/{id} 의 data. AI를 한 번 부를 때 쓴 토큰 (types.ts 의 UsageDoc)
type UsageDoc struct {
	Feature  string `json:"feature"`
	Provider string `json:"provider"`
	Model    string `json:"model"`
	InTok    int64  `json:"inTok"`
	OutTok   int64  `json:"outTok"`
	At       int64  `json:"at"`
	DeviceID string `json:"deviceId"`
	Source   string `json:"source"`
}

// 기기 관리 강도 (매니저 types.ts 의 DeviceMode)
const (
	ModeStrong = "strong" // 잠금 포함
	ModeWeak   = "weak"   // 경고·보고만
	ModeTutor  = "tutor"  // 일정 안내만 (프로그램을 보지 않는다)
)

// NormMode: 아는 값이면 그대로, 아니면 ""
func NormMode(m string) string {
	switch m {
	case ModeStrong, ModeWeak, ModeTutor:
		return m
	}
	return ""
}

func ModeLabel(m string) string {
	switch m {
	case ModeWeak:
		return "약하게 (경고·보고만)"
	case ModeTutor:
		return "과외용 (일정 안내만)"
	}
	return "강하게 (잠금 포함)"
}

const DefaultGeminiModel = "gemini-helium"
const DefaultOpenaiModel = "gpt-6-luna"
const DefaultClaudeModel = "claude-opus-5-6"

// AiAppVerdict: 목록에 없던 프로그램/사이트를 AI가 판단한 결과 (types.ts 와 같은 모양)
type AiAppVerdict struct {
	Type          string `json:"type"` // app | site
	App           string `json:"app"`  // 실행 파일 또는 사이트 이름
	Label         string `json:"label"`
	Entertainment bool   `json:"entertainment"`
	Category      string `json:"category"`
	Reason        string `json:"reason"`
	At            int64  `json:"at"`
}

// DefaultSettings 는 manager 의 defaultSettings() 와 같은 기본값 (PC에 필요한 것만).
func DefaultSettings() Settings {
	return Settings{
		StudentName:              "학생",
		ManagerName:              "선생님",
		RemindBeforeEndMin:       5,
		DistractionLockThreshold: 3,
		PinUnlockMinutes:         60,
		PcBlockDuringStudy:       true,
		PcBlockedApps:            append([]string(nil), DefaultBlockedApps...),
		PcDistractingKeywords:    append([]string(nil), DefaultKeywords...),
		PcFollowTablet:           true,
		AiAppCheck:               true,
		Model:                    "claude-opus-5-6",
	}
}

// ParseSettings 는 없는 필드를 기본값으로 채운다 (예전 매니저가 저장한 설정도 읽을 수 있게).
// json.Unmarshal 은 JSON에 없는 필드를 건드리지 않으므로 기본값 위에 덮어쓰면 된다.
func ParseSettings(data string) (Settings, error) {
	s := DefaultSettings()
	if err := json.Unmarshal([]byte(data), &s); err != nil {
		return DefaultSettings(), err
	}
	if s.PinUnlockMinutes <= 0 {
		s.PinUnlockMinutes = 60
	}
	if s.Model == "" {
		s.Model = "claude-opus-5-6"
	}
	return s, nil
}

var DefaultBlockedApps = []string{
	"steam.exe", "epicgameslauncher.exe", "riotclientservices.exe", "leagueclient.exe", "league of legends.exe",
	"valorant.exe", "valorant-win64-shipping.exe", "battle.net.exe", "overwatch.exe", "robloxplayerbeta.exe",
	"minecraftlauncher.exe", "minecraft.windows.exe", "tslgame.exe", "fortniteclient-win64-shipping.exe",
	"maplestory.exe", "lostark.exe", "discord.exe",
}

var DefaultKeywords = []string{
	"YouTube", "유튜브", "Netflix", "넷플릭스", "Twitch", "치지직", "CHZZK", "SOOP", "아프리카TV", "Instagram",
	"인스타그램", "TikTok", "틱톡", "웹툰", "Webtoon", "Discord", "Roblox", "디시인사이드", "Facebook",
}

type Review struct {
	Status  string `json:"status"` // approved | rejected | exempt
	Comment string `json:"comment"`
	At      int64  `json:"at"`
}

type ManualLock struct {
	Locked  bool   `json:"locked"`
	Message string `json:"message"`
	At      int64  `json:"at"`
}

type Command struct {
	Rev         int64                 `json:"rev"`
	ManualLock  ManualLock            `json:"manualLock"`
	DeviceLocks map[string]ManualLock `json:"deviceLocks"`
	Revoked     []string              `json:"revoked"`
	DeviceModes map[string]string     `json:"deviceModes"`
	ForgiveRev  int64                 `json:"forgiveRev"`
	Reviews     map[string]Review     `json:"reviews"`
	UpdatedAt   int64                 `json:"updatedAt"`
}

func (c Command) IsRevoked(id string) bool {
	for _, r := range c.Revoked {
		if r == id {
			return true
		}
	}
	return false
}

type LockReason struct {
	Type    string `json:"type"` // manual | missing_photo | rejected | escalated | quiz | distraction
	ItemID  string `json:"itemId"`
	Title   string `json:"title"`
	Since   int64  `json:"since"`
	Message string `json:"message"`
	Source  string `json:"source,omitempty"`
}

type ItemProgressSummary struct {
	State        string `json:"state"`
	Attempts     int    `json:"attempts"`
	LastVerdict  string `json:"lastVerdict"`
	Distractions int    `json:"distractions"`
}

type TodaySummary struct {
	Date  string                         `json:"date"`
	Items map[string]ItemProgressSummary `json:"items"`
}

type PcProtections struct {
	Service        bool   `json:"service"`
	Agent          bool   `json:"agent"`
	AgentKills     int    `json:"agentKills"`
	StudentIsAdmin bool   `json:"studentIsAdmin"`
	Webview        bool   `json:"webview"`
	UserName       string `json:"userName"`
}

type PcAppUsage struct {
	App     string  `json:"app"`
	Label   string  `json:"label"`
	Minutes float64 `json:"minutes"`
}

type PcWindowEvent struct {
	At      int64  `json:"at"`
	App     string `json:"app"`
	Label   string `json:"label"`
	Title   string `json:"title"`
	Blocked bool   `json:"blocked,omitempty"`
}

type PcActivity struct {
	Date    string          `json:"date"`
	Current *PcWindowEvent  `json:"current"`
	IdleSec int             `json:"idleSec"`
	Apps    []PcAppUsage    `json:"apps"`
	Recent  []PcWindowEvent `json:"recent"`
}

type PcInfo struct {
	Protections PcProtections `json:"protections"`
	Activity    PcActivity    `json:"activity"`
}

// DeviceStatus: devices/{id} 문서. 태블릿 것은 Protections, PC 것은 Pc 를 채운다.
type DeviceStatus struct {
	ID               string         `json:"id"`
	Kind             string         `json:"kind"`
	Name             string         `json:"name"`
	Model            string         `json:"model"`
	LastSeen         int64          `json:"lastSeen"`
	AppVersion       string         `json:"appVersion"`
	Battery          int            `json:"battery"`
	Charging         bool           `json:"charging"`
	Locked           bool           `json:"locked"`
	LockReasons      []LockReason   `json:"lockReasons"`
	PinOverrideUntil int64          `json:"pinOverrideUntil"`
	CurrentItemID    string         `json:"currentItemId"`
	Today            TodaySummary   `json:"today"`
	LastCommandRev   int64          `json:"lastCommandRev"`
	ForegroundApp    string         `json:"foregroundApp"`
	ClockSkewSec     int64          `json:"clockSkewSec"`
	Pc               *PcInfo        `json:"pc,omitempty"`
	AiApps           []AiAppVerdict `json:"aiApps,omitempty"`
	Mode             string         `json:"mode"`
	PinV             int            `json:"pinV"` // 2: 느린 PIN 해시(p2:…)를 안다
}

var hmRe = regexp.MustCompile(`^\s*(\d{1,2}):(\d{2})\s*$`)

// ParseHM "HH:MM" → 분. 형식이 틀리면 -1
func ParseHM(v string) int {
	m := hmRe.FindStringSubmatch(v)
	if m == nil {
		return -1
	}
	h, _ := strconv.Atoi(m[1])
	mi, _ := strconv.Atoi(m[2])
	if h > 24 || mi > 59 {
		return -1
	}
	return h*60 + mi
}

// Josa: 받침에 맞는 조사를 붙인다. Josa("민수", "이", "가") → 「민수가」. 한글로 끝나지 않으면 「Tom이(가)」
func Josa(word, a, b string) string {
	r := []rune(strings.TrimRightFunc(word, func(c rune) bool { return !unicode.IsLetter(c) && !unicode.IsDigit(c) }))
	if n := len(r); n > 0 && r[n-1] >= '가' && r[n-1] <= '힣' {
		if (r[n-1]-'가')%28 != 0 {
			return word + a
		}
		return word + b
	}
	return word + a + "(" + b + ")"
}
