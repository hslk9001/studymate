// Package remote: Firestore REST, ntfy, 연결 코드. 태블릿의 core/FirestoreRest.kt, Ntfy.kt 와 같은 방식이다.
package remote

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// Pairing: 매니저의 연결 코드 "SM1.<base64url(json)>"
type Pairing struct {
	ProjectID string `json:"projectId"`
	APIKey    string `json:"apiKey"`
	FID       string `json:"fid"`
	Mode      string `json:"mode,omitempty"` // 연결 코드에 들어 있던 관리 강도
	Name      string `json:"name,omitempty"`
	Key       string `json:"key,omitempty"` // 종단간 암호화 키 (base64url). 비면 잠그지 않는다
}

func ParsePairing(code string) (Pairing, bool) {
	t := strings.TrimSpace(code)
	// 카톡 등으로 옮기다 보면 앞뒤에 다른 글자나 줄바꿈이 붙는다
	if i := strings.Index(t, "SM1."); i >= 0 {
		t = t[i:]
	} else {
		return Pairing{}, false
	}
	if j := strings.IndexAny(t, " \t\r\n\"'"); j >= 0 {
		t = t[:j]
	}
	raw, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(t[4:], "="))
	if err != nil {
		return Pairing{}, false
	}
	var o struct {
		P string `json:"p"`
		K string `json:"k"`
		F string `json:"f"`
		M string `json:"m"`
		N string `json:"n"`
		X string `json:"x"`
	}
	if json.Unmarshal(raw, &o) != nil || o.P == "" || o.K == "" || len(o.F) < 24 {
		return Pairing{}, false
	}
	m := o.M
	switch m {
	case "strong", "weak", "tutor":
	default:
		m = ""
	}
	x := o.X
	if KeyOf(x) == nil {
		x = ""
	}
	return Pairing{ProjectID: o.P, APIKey: o.K, FID: o.F, Mode: m, Name: o.N, Key: x}, true
}

type HTTPError struct {
	Code int
	Msg  string
}

func (e *HTTPError) Error() string { return fmt.Sprintf("HTTP %d: %s", e.Code, e.Msg) }

// Retryable: 다시 보내 볼 만한 실패인가 (인터넷 끊김, 서버 오류, 403 규칙 오류 등)
func Retryable(err error) bool {
	var he *HTTPError
	if errors.As(err, &he) {
		return he.Code >= 500 || he.Code == 403 || he.Code == 408 || he.Code == 429
	}
	return true
}

// Doc: 문자열/정수 필드만 쓴다. 큰 구조는 data(JSON 문자열)에 들어 있다.
type Doc struct {
	ID      string
	Strings map[string]string
	Ints    map[string]int64
}

func (d *Doc) Data() string {
	if d == nil {
		return ""
	}
	return d.Strings["data"]
}

type Firestore struct {
	P       Pairing
	BaseURL string // 비우면 https://firestore.googleapis.com, 테스트는 에뮬레이터 주소
	HTTP    *http.Client
	// OnServerTime: 응답의 Date 헤더 (기기 시계를 믿지 않으려고)
	OnServerTime func(time.Time)
}

func NewFirestore(p Pairing, base string, onTime func(time.Time)) *Firestore {
	if base == "" {
		base = "https://firestore.googleapis.com"
	}
	return &Firestore{P: p, BaseURL: strings.TrimRight(base, "/"), HTTP: &http.Client{Timeout: 30 * time.Second}, OnServerTime: onTime}
}

func (f *Firestore) url(path string, q url.Values) string {
	if q == nil {
		q = url.Values{}
	}
	q.Set("key", f.P.APIKey)
	return fmt.Sprintf("%s/v1/projects/%s/databases/(default)/documents/families/%s/%s?%s",
		f.BaseURL, url.PathEscape(f.P.ProjectID), url.PathEscape(f.P.FID), path, q.Encode())
}

func (f *Firestore) do(ctx context.Context, method, u string, body []byte) ([]byte, int, error) {
	var r io.Reader
	if body != nil {
		r = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, u, r)
	if err != nil {
		return nil, 0, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json; charset=utf-8")
	}
	res, err := f.HTTP.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer res.Body.Close()
	if f.OnServerTime != nil {
		if t, err := http.ParseTime(res.Header.Get("Date")); err == nil {
			f.OnServerTime(t)
		}
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, 8<<20))
	return b, res.StatusCode, err
}

type fsValue struct {
	StringValue  *string  `json:"stringValue,omitempty"`
	IntegerValue *string  `json:"integerValue,omitempty"`
	DoubleValue  *float64 `json:"doubleValue,omitempty"`
	BooleanValue *bool    `json:"booleanValue,omitempty"`
}

type fsDoc struct {
	Name   string             `json:"name"`
	Fields map[string]fsValue `json:"fields"`
}

// parseDoc: 잠긴 글자 필드는 key 로 푼다 (못 풀면 그 필드는 없는 것으로)
func parseDoc(d fsDoc, key []byte) *Doc {
	out := &Doc{Strings: map[string]string{}, Ints: map[string]int64{}}
	if i := strings.LastIndex(d.Name, "/"); i >= 0 {
		out.ID = d.Name[i+1:]
	}
	for k, v := range d.Fields {
		switch {
		case v.StringValue != nil:
			if s, ok := Open(key, k, *v.StringValue); ok {
				out.Strings[k] = s
			}
		case v.IntegerValue != nil:
			n, _ := strconv.ParseInt(*v.IntegerValue, 10, 64)
			out.Ints[k] = n
		case v.DoubleValue != nil:
			out.Ints[k] = int64(*v.DoubleValue)
		}
	}
	return out
}

// Get: 없으면 (nil, nil)
func (f *Firestore) Get(ctx context.Context, path string) (*Doc, error) {
	b, code, err := f.do(ctx, http.MethodGet, f.url(path, nil), nil)
	if err != nil {
		return nil, err
	}
	if code == 404 {
		return nil, nil
	}
	if code/100 != 2 {
		return nil, &HTTPError{code, trim(b)}
	}
	var d fsDoc
	if err := json.Unmarshal(b, &d); err != nil {
		return nil, err
	}
	return parseDoc(d, KeyOf(f.P.Key)), nil
}

// GetJSON: data 필드를 v 에 읽는다. 문서가 없으면 false
func (f *Firestore) GetJSON(ctx context.Context, path string, v any) (bool, error) {
	d, err := f.Get(ctx, path)
	if err != nil || d == nil {
		return false, err
	}
	if err := json.Unmarshal([]byte(d.Data()), v); err != nil {
		return false, fmt.Errorf("%s: %w", path, err)
	}
	return true, nil
}

// List: 컬렉션의 문서 (최대 100개)
func (f *Firestore) List(ctx context.Context, col string) ([]*Doc, error) {
	b, code, err := f.do(ctx, http.MethodGet, f.url(col, url.Values{"pageSize": {"100"}}), nil)
	if err != nil {
		return nil, err
	}
	if code == 404 {
		return nil, nil
	}
	if code/100 != 2 {
		return nil, &HTTPError{code, trim(b)}
	}
	var res struct {
		Documents []fsDoc `json:"documents"`
	}
	if err := json.Unmarshal(b, &res); err != nil {
		return nil, err
	}
	out := make([]*Doc, 0, len(res.Documents))
	key := KeyOf(f.P.Key)
	for _, d := range res.Documents {
		out = append(out, parseDoc(d, key))
	}
	return out, nil
}

// Set: 문서를 만들거나 통째로 바꾼다 (같은 경로로 여러 번 보내도 안전)
func (f *Firestore) Set(ctx context.Context, path string, strs map[string]string, ints map[string]int64) error {
	fields := map[string]fsValue{}
	for k, v := range sealFields(KeyOf(f.P.Key), strs) {
		v := v
		fields[k] = fsValue{StringValue: &v}
	}
	for k, v := range ints {
		s := strconv.FormatInt(v, 10)
		fields[k] = fsValue{IntegerValue: &s}
	}
	body, _ := json.Marshal(map[string]any{"fields": fields})
	b, code, err := f.do(ctx, http.MethodPatch, f.url(path, nil), body)
	if err != nil {
		return err
	}
	if code/100 != 2 {
		return &HTTPError{code, trim(b)}
	}
	return nil
}

func (f *Firestore) SetJSON(ctx context.Context, path string, v any, now int64) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return f.Set(ctx, path, map[string]string{"data": string(b)}, map[string]int64{"updatedAt": now})
}

func trim(b []byte) string {
	s := string(b)
	if len(s) > 200 {
		s = s[:200]
	}
	return s
}

// ---- ntfy ----

type NtfyMsg struct {
	Title    string   `json:"title"`
	Message  string   `json:"message"`
	Tags     []string `json:"tags,omitempty"`
	Priority int      `json:"priority"`
}

func SendNtfy(ctx context.Context, hc *http.Client, server, topic, click string, m NtfyMsg) error {
	if topic == "" {
		return nil
	}
	if server == "" {
		server = "https://ntfy.sh"
	}
	if m.Priority == 0 {
		m.Priority = 3
	}
	body := map[string]any{"topic": topic, "title": m.Title, "message": m.Message, "priority": m.Priority}
	if len(m.Tags) > 0 {
		body["tags"] = m.Tags
	}
	if click != "" {
		body["click"] = click
	}
	b, _ := json.Marshal(body)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(server, "/"), bytes.NewReader(b))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := hc.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode/100 != 2 {
		rb, _ := io.ReadAll(io.LimitReader(res.Body, 1000))
		return &HTTPError{res.StatusCode, trim(rb)}
	}
	return nil
}
