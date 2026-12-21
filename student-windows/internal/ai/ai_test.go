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

func TestOpenAIClassifyRetriesWithoutReasoningAndReportsUsage(t *testing.T) {
	var bodies []map[string]any
	var auth, path string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth, path = r.Header.Get("Authorization"), r.URL.Path
		b, _ := io.ReadAll(r.Body)
		var m map[string]any
		_ = json.Unmarshal(b, &m)
		bodies = append(bodies, m)
		if _, ok := m["reasoning"]; ok {
			w.WriteHeader(400)
			_, _ = w.Write([]byte(`{"error":{"message":"Unsupported parameter: 'reasoning.effort'","type":"invalid_request_error","param":"reasoning.effort","code":"unsupported_parameter"}}`))
			return
		}
		inner, _ := json.Marshal(map[string]any{"entertainment": true, "category": "video", "label": "유튜브", "site": "YouTube", "reason": "영상"})
		resp, _ := json.Marshal(map[string]any{"status": "completed", "output": []any{
			map[string]any{"type": "reasoning"},
			map[string]any{"type": "message", "content": []any{map[string]any{"type": "output_text", "text": string(inner)}}},
		}, "usage": map[string]any{"input_tokens": 700, "output_tokens": 90}})
		_, _ = w.Write(resp)
	}))
	defer srv.Close()
	c := NewFor("openai", "Bearer sk-proj-X", "", srv.URL)
	var got []Usage
	c.OnUsage = func(u Usage) { got = append(got, u) }
	v, err := c.Classify(context.Background(), Target{Site: true, Label: "Chrome", Title: "재밌는 영상 - YouTube"}, time.Unix(100, 0))
	if err != nil {
		t.Fatal(err)
	}
	if path != "/v1/responses" || auth != "Bearer sk-proj-X" || c.Model() != "gpt-5.6-luna" || c.Provider() != "openai" {
		t.Fatalf("요청: %s %s %s", path, auth, c.Model())
	}
	if len(bodies) != 2 || bodies[0]["reasoning"] == nil || bodies[1]["reasoning"] != nil || bodies[1]["store"] != false {
		t.Fatalf("reasoning 빼고 다시: %v", bodies)
	}
	f := bodies[1]["text"].(map[string]any)["format"].(map[string]any)
	if f["type"] != "json_schema" || f["strict"] != true {
		t.Fatalf("형식: %v", f)
	}
	if !v.Entertainment || v.Type != "site" || v.App != "YouTube" {
		t.Fatalf("판단: %+v", v)
	}
	if len(got) != 1 || got[0].In != 700 || got[0].Out != 90 || got[0].Provider != "openai" {
		t.Fatalf("사용량: %+v", got)
	}
}

func TestOpenAIRefusalAndQuotaError(t *testing.T) {
	n := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n++
		if n == 1 {
			_, _ = w.Write([]byte(`{"status":"completed","output":[{"type":"message","content":[{"type":"refusal","refusal":"no"}]}]}`))
			return
		}
		w.WriteHeader(429)
		_, _ = w.Write([]byte(`{"error":{"message":"You exceeded your current quota","type":"insufficient_quota","code":"insufficient_quota"}}`))
	}))
	defer srv.Close()
	c := NewFor("openai", "sk-1", "gpt-x", srv.URL)
	if _, err := c.Classify(context.Background(), Target{Exe: "a.exe"}, time.Now()); err != ErrRefused {
		t.Fatalf("거절: %v", err)
	}
	if _, err := c.Classify(context.Background(), Target{Exe: "a.exe"}, time.Now()); err == nil || err.Error() != "openai 429 [insufficient_quota]" {
		t.Fatalf("한도: %v", err)
	}
	if CleanKey("Authorization: Bearer sk-proj-1") != "sk-proj-1" || CleanKey("OPENAI_API_KEY=sk-2") != "sk-2" {
		t.Fatal("clean")
	}
}

func TestRelayBase(t *testing.T) {
	if RelayBase("", "openai") != "" || RelayBase(" https://x.run.app/ ", "gemini") != "https://x.run.app/gemini" || RelayBase("https://x", "") != "https://x/claude" {
		t.Fatal("relay base")
	}
}
