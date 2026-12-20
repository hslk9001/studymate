// Package update: 릴리스의 version.json 을 보고 새 버전을 받아 검사한다 (윈도우 서비스가 쓴다).
package update

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
)

// Info: CI가 릴리스에 같이 올리는 version.json
type Info struct {
	Version string `json:"version"`
	SHA256  string `json:"sha256"`
	Size    int64  `json:"size"`
}

// Newer: remote 가 local 보다 새 버전인지. 숫자를 점으로 나눠 앞에서부터 비교한다. local 이 "dev" 면 업데이트하지 않는다.
func Newer(remote, local string) bool {
	r, ok1 := parse(remote)
	l, ok2 := parse(local)
	if !ok1 || !ok2 {
		return false
	}
	for i := 0; i < len(r) || i < len(l); i++ {
		var a, b int
		if i < len(r) {
			a = r[i]
		}
		if i < len(l) {
			b = l[i]
		}
		if a != b {
			return a > b
		}
	}
	return false
}

func parse(v string) ([]int, bool) {
	v = strings.TrimPrefix(strings.TrimSpace(v), "v")
	if v == "" {
		return nil, false
	}
	var out []int
	for _, p := range strings.Split(v, ".") {
		n, err := strconv.Atoi(p)
		if err != nil || n < 0 {
			return nil, false
		}
		out = append(out, n)
	}
	return out, true
}

// Fetch: version.json 을 받는다
func Fetch(ctx context.Context, hc *http.Client, url string) (Info, error) {
	var info Info
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return info, err
	}
	req.Header.Set("Cache-Control", "no-cache")
	res, err := hc.Do(req)
	if err != nil {
		return info, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return info, fmt.Errorf("version.json: HTTP %d", res.StatusCode)
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 64<<10)).Decode(&info); err != nil {
		return info, fmt.Errorf("version.json: %w", err)
	}
	info.SHA256 = strings.ToLower(strings.TrimSpace(info.SHA256))
	if _, ok := parse(info.Version); !ok || len(info.SHA256) != 64 || info.Size <= 0 {
		return info, fmt.Errorf("version.json 내용이 이상해요")
	}
	return info, nil
}

// Download: url 을 dst 로 받고 크기와 SHA-256 이 맞을 때만 남긴다
func Download(ctx context.Context, hc *http.Client, url, dst string, want Info) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	res, err := hc.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("다운로드: HTTP %d", res.StatusCode)
	}
	part := dst + ".part"
	f, err := os.OpenFile(part, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, h), io.LimitReader(res.Body, want.Size+1))
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err == nil && n != want.Size {
		err = fmt.Errorf("크기가 달라요 (%d / %d)", n, want.Size)
	}
	if got := hex.EncodeToString(h.Sum(nil)); err == nil && got != want.SHA256 {
		err = fmt.Errorf("SHA-256 이 달라요")
	}
	if err != nil {
		_ = os.Remove(part)
		return err
	}
	_ = os.Remove(dst)
	return os.Rename(part, dst)
}
