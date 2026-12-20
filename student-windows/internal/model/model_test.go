package model

import "testing"

func TestResolveAIRoutesAndFallback(t *testing.T) {
	s, _ := ParseSettings(`{"provider":"claude","model":"claude-sonnet-5-5","aiRoutes":{"apps":{"provider":"openai","model":""},"photo":{"provider":"gemini","model":"gemini-x"}}}`)
	all := Secrets{ClaudeAPIKey: "sk-ant", GeminiAPIKey: "AQ.x", OpenaiAPIKey: "sk-proj"}
	if r := ResolveAI(s, all, FeatureApps); r != (AiRoute{"openai", DefaultOpenaiModel}) {
		t.Fatalf("apps: %+v", r)
	}
	if r := ResolveAI(s, all, "photo"); r != (AiRoute{"gemini", "gemini-x"}) {
		t.Fatalf("photo: %+v", r)
	}
	if r := ResolveAI(s, all, "quiz"); r != (AiRoute{"claude", "claude-sonnet-5-5"}) {
		t.Fatalf("quiz: %+v", r)
	}
	// OpenAI 키가 없으면 기본 AI 로
	if r := ResolveAI(s, Secrets{ClaudeAPIKey: "sk-ant"}, FeatureApps); r != (AiRoute{"claude", "claude-sonnet-5-5"}) {
		t.Fatalf("fallback: %+v", r)
	}
	old, _ := ParseSettings(`{"provider":"gemini"}`)
	if r := old.RouteFor(FeatureApps); r != (AiRoute{"gemini", DefaultGeminiModel}) {
		t.Fatalf("old: %+v", r)
	}
	if (Secrets{OpenaiAPIKey: "k"}).KeyFor("openai") != "k" {
		t.Fatal("KeyFor")
	}
}
