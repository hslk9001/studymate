package update

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestNewer(t *testing.T) {
	cases := []struct {
		r, l string
		want bool
	}{
		{"1.0.12", "1.0.9", true},
		{"1.0.9", "1.0.12", false},
		{"1.0.9", "1.0.9", false},
		{"1.1", "1.0.50", true},
		{"1.0.3", "dev", false},
		{"bad", "1.0.1", false},
	}
	for _, c := range cases {
		if got := Newer(c.r, c.l); got != c.want {
			t.Errorf("Newer(%q,%q)=%v", c.r, c.l, got)
		}
	}
}

func TestFetchAndDownload(t *testing.T) {
	body := []byte("new exe bytes")
	sum := sha256.Sum256(body)
	info := Info{Version: "1.0.7", SHA256: hex.EncodeToString(sum[:]), Size: int64(len(body))}
	priv, _ := rsa.GenerateKey(rand.Reader, 2048)
	js := fmt.Sprintf(`{"version":%q,"sha256":%q,"size":%d}`, info.Version, info.SHA256, info.Size)
	jsSum := sha256.Sum256([]byte(js))
	sig, _ := rsa.SignPKCS1v15(rand.Reader, priv, crypto.SHA256, jsSum[:])
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/version.json":
			fmt.Fprint(w, js)
		case "/version.json.sig", "/forged.json.sig":
			fmt.Fprintln(w, base64.StdEncoding.EncodeToString(sig))
		case "/forged.json":
			fmt.Fprint(w, strings.Replace(js, "1.0.7", "9.9.9", 1))
		case "/unsigned.json":
			fmt.Fprint(w, js)
		case "/app.exe":
			w.Write(body)
		case "/bad.exe":
			w.Write([]byte("tampered!!!!!"))
		}
	}))
	defer srv.Close()
	ctx := context.Background()
	got, err := Fetch(ctx, srv.Client(), srv.URL+"/version.json", &priv.PublicKey)
	if err != nil || got != info {
		t.Fatalf("Fetch = %+v, %v", got, err)
	}
	for _, bad := range []string{"/forged.json", "/unsigned.json"} {
		if _, err := Fetch(ctx, srv.Client(), srv.URL+bad, &priv.PublicKey); err == nil {
			t.Fatalf("%s 는 거절해야 함", bad)
		}
	}
	if _, err := Fetch(ctx, srv.Client(), srv.URL+"/version.json", Key()); err == nil {
		t.Fatal("다른 키로 서명하면 거절해야 함")
	}
	dir := t.TempDir()
	dst := filepath.Join(dir, "new.exe")
	if err := Download(ctx, srv.Client(), srv.URL+"/app.exe", dst, info); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(dst); string(b) != string(body) {
		t.Fatal("내용이 다름")
	}
	bad := filepath.Join(dir, "bad.exe")
	if err := Download(ctx, srv.Client(), srv.URL+"/bad.exe", bad, info); err == nil {
		t.Fatal("바뀐 파일을 받아들이면 안 됨")
	}
	if _, err := os.Stat(bad); err == nil {
		t.Fatal("검사에 실패한 파일이 남아 있음")
	}
}
