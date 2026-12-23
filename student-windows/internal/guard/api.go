package guard

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"strings"
	"time"

	"studymate/pc/internal/model"
	"studymate/pc/internal/remote"
)

// APIAddr: 서비스가 여는 주소. 이 PC 안에서만 접속된다.
const (
	APIAddr = "127.0.0.1:47391"
	APIPort = 47391
)

// HeaderName: 웹페이지가 몰래 부르지 못하게 하는 머리글 (브라우저는 이런 머리글을 붙이면 먼저 허락을 묻는데, 허락하지 않는다)
const HeaderName = "X-StudyMate"

// Handler: 화면 쪽 프로그램이 부르는 API
func (g *Guard) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/state", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, g.State()) })
	mux.HandleFunc("POST /v1/report", func(w http.ResponseWriter, r *http.Request) {
		var rep Report
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&rep); err != nil {
			http.Error(w, "bad json", http.StatusBadRequest)
			return
		}
		writeJSON(w, g.HandleReport(rep))
	})
	mux.HandleFunc("POST /v1/pin", func(w http.ResponseWriter, r *http.Request) {
		var b struct{ Pin string }
		_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&b)
		writeJSON(w, g.Pin(b.Pin))
	})
	mux.HandleFunc("POST /v1/unlock-request", func(w http.ResponseWriter, r *http.Request) {
		var b struct{ Text string }
		_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&b)
		writeJSON(w, g.UnlockRequest(b.Text))
	})
	return guardHeaders(mux)
}

func guardHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host, _, _ := net.SplitHostPort(r.Host)
		if r.Header.Get(HeaderName) != "1" || (host != "127.0.0.1" && host != "localhost") || r.Header.Get("Origin") != "" {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(v)
}

// ourListener: 우리 화면 쪽 프로그램이 건 연결만 받는다 (학생이 만든 프로그램이 가짜 보고를 보내지 못하게)
type ourListener struct {
	net.Listener
	ours func(net.Addr) bool
}

func (l ourListener) Accept() (net.Conn, error) {
	for {
		c, err := l.Listener.Accept()
		if err != nil || l.ours(c.RemoteAddr()) {
			return c, err
		}
		_ = c.Close()
	}
}

// Serve: 서비스에서 API 를 연다. ours 는 연결을 건 쪽이 우리 프로그램인지 본다.
func (g *Guard) Serve(ctx context.Context, addr string, ours func(net.Addr) bool) error {
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	ln = ourListener{ln, ours}
	srv := &http.Server{Handler: g.Handler(), ReadHeaderTimeout: 5 * time.Second}
	go func() {
		<-ctx.Done()
		c, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = srv.Shutdown(c)
	}()
	if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

// ---------------------------------------------------------------- 화면 쪽 프로그램이 쓰는 클라이언트

type Client struct {
	Base string
	HC   *http.Client
}

func NewClient(addr string) *Client {
	return &Client{Base: "http://" + addr, HC: &http.Client{Timeout: 4 * time.Second}}
}

func (c *Client) call(method, path string, in, out any) error {
	var body *strings.Reader
	if in != nil {
		b, _ := json.Marshal(in)
		body = strings.NewReader(string(b))
	} else {
		body = strings.NewReader("")
	}
	req, err := http.NewRequest(method, c.Base+path, body)
	if err != nil {
		return err
	}
	req.Header.Set(HeaderName, "1")
	req.Header.Set("Content-Type", "application/json")
	res, err := c.HC.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return errors.New(res.Status)
	}
	return json.NewDecoder(res.Body).Decode(out)
}

func (c *Client) State() (AgentState, error) {
	var s AgentState
	err := c.call("GET", "/v1/state", nil, &s)
	return s, err
}

func (c *Client) Report(r Report) (ReportResult, error) {
	var out ReportResult
	err := c.call("POST", "/v1/report", r, &out)
	return out, err
}

func (c *Client) Pin(pin string) (Result, error) {
	var out Result
	err := c.call("POST", "/v1/pin", map[string]string{"pin": pin}, &out)
	return out, err
}

func (c *Client) UnlockRequest(text string) (Result, error) {
	var out Result
	err := c.call("POST", "/v1/unlock-request", map[string]string{"text": text}, &out)
	return out, err
}

// ---------------------------------------------------------------- 설치할 때 연결 확인

// CheckPairing: 연결 코드로 Firestore 에 붙어 보고, 선생님 앱 첫 설정이 끝났는지 본다. 문제가 있으면 학생/엄마가 읽을 말.
func CheckPairing(ctx context.Context, p remote.Pairing, baseURL string) (model.Settings, error) {
	fs := remote.NewFirestore(p, baseURL, nil)
	d, err := fs.Get(ctx, "config/settings")
	if err != nil {
		var he *remote.HTTPError
		if errors.As(err, &he) {
			if he.Code == 403 {
				return model.Settings{}, errors.New("권한이 없어요. Firestore 보안 규칙을 README 대로 넣었는지 확인해 주세요.")
			}
			return model.Settings{}, errors.New("Firebase 연결 실패 (" + he.Error() + ")")
		}
		return model.Settings{}, errors.New("인터넷 연결을 확인해 주세요. (" + shortErr(err) + ")")
	}
	if d == nil {
		return model.Settings{}, errors.New("선생님 앱에서 첫 설정을 아직 안 끝냈어요.")
	}
	s, _ := model.ParseSettings(d.Data())
	return s, nil
}
