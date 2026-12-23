package remote

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// 서비스 규칙은 기록을 고쳐 쓰지 못하게 한다. 이미 간 기록을 다시 보내 403 이 와도 대기열이 막히면 안 된다
func TestResentRecordCountsAsSent(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPatch:
			w.WriteHeader(403)
		case strings.HasSuffix(r.URL.Path, "/a"):
			_, _ = w.Write([]byte(`{"name":"x","fields":{}}`))
		default:
			w.WriteHeader(404)
		}
	}))
	defer srv.Close()
	fs := NewFirestore(Pairing{ProjectID: "p", APIKey: "k", FID: strings.Repeat("f", 24)}, srv.URL, nil)
	if err := fs.Set(context.Background(), "events/a", nil, nil); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"events/b", "devices/a"} {
		var he *HTTPError
		if err := fs.Set(context.Background(), path, nil, nil); !errors.As(err, &he) || he.Code != 403 {
			t.Fatal(path, err)
		}
	}
}
