package ai

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestGeminiClassify(t *testing.T) {
	var got map[string]any
	var path, key string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path, key = r.URL.Path, r.Header.Get("x-goog-api-key")
		b, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(b, &got)
		inner, _ := json.Marshal(map[string]any{"entertainment": true, "category": "game", "label": "롤", "site": "", "reason": "게임이에요"})
		resp, _ := json.Marshal(map[string]any{"candidates": []any{map[string]any{"content": map[string]any{"parts": []any{
			map[string]any{"text": "음", "thought": true}, map[string]any{"text": string(inner)},
		}}, "finishReason": "STOP"}}})
		w.Write(resp)
	}))
	defer srv.Close()
	c := NewFor("gemini", "AIzaK", "", srv.URL)
	v, err := c.Classify(context.Background(), Target{Exe: "league.exe", Label: "League", Title: "League of Legends"}, time.Unix(100, 0))
	if err != nil {
		t.Fatal(err)
	}
	if path != "/v1beta/models/gemini-3.8-flash:generateContent" || key != "AIzaK" {
		t.Fatalf("요청 모양: %s %s", path, key)
	}
	gc := got["generationConfig"].(map[string]any)
	if gc["responseMimeType"] != "application/json" || gc["responseJsonSchema"] == nil {
		t.Fatalf("JSON 스키마: %v", gc)
	}
	if !v.Entertainment || v.Category != "game" || v.App != "league.exe" || v.Label != "롤" {
		t.Fatalf("판단: %+v", v)
	}
	if c.Provider() != "gemini" || NewFor("claude", "sk", "", "").Provider() != "claude" {
		t.Fatal("provider")
	}
}

func TestGeminiBlockedIsRefusal(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"candidates":[{"finishReason":"SAFETY"}]}`))
	}))
	defer srv.Close()
	_, err := NewFor("gemini", "k", "m", srv.URL).Classify(context.Background(), Target{Exe: "a.exe"}, time.Now())
	if err != ErrRefused {
		t.Fatalf("막힌 응답은 거절: %v", err)
	}
}

func TestGeminiAqKeyRetriesInQuery(t *testing.T) {
	var got []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = append(got, r.Header.Get("x-goog-api-key")+"|"+r.URL.Query().Get("key"))
		if r.Header.Get("x-goog-api-key") != "" {
			w.WriteHeader(401)
			_, _ = w.Write([]byte(`{"error":{"code":401,"message":"API key not valid. Please pass a valid API key.","status":"UNAUTHENTICATED","details":[{"reason":"ACCESS_TOKEN_TYPE_UNSUPPORTED"}]}}`))
			return
		}
		_, _ = w.Write([]byte(`{"candidates":[{"content":{"parts":[{"text":"{\"label\":\"유튜브\",\"entertainment\":true,\"category\":\"video\",\"reason\":\"영상\"}"}]},"finishReason":"STOP"}]}`))
	}))
	defer srv.Close()
	c := NewFor("gemini", " \"AQ.Ab8-x_y.z\"\n", "", srv.URL)
	if _, err := c.gemini(context.Background(), "test"); err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0] != "AQ.Ab8-x_y.z|" || got[1] != "|AQ.Ab8-x_y.z" {
		t.Fatalf("calls %v", got)
	}
	if CleanKey("x-goog-api-key: AIzaSyX") != "AIzaSyX" {
		t.Fatal("clean")
	}
}
