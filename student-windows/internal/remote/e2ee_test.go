package remote

import (
	"encoding/base64"
	"encoding/json"
	"strings"
	"testing"
)

// 매니저 e2ee.test.ts, 태블릿 E2eeTest.kt 와 같은 값: 세 곳이 같은 형식인지 확인한다
const vector = "e1:AAECAwQFBgcICQoLnaWJfE1IQXh7XtY4CfmD6EtU_RS4alN76Z3-pIZksRU"

func testKey() []byte {
	k := make([]byte, 32)
	for i := range k {
		k[i] = byte(i + 1)
	}
	return k
}

func TestSameBytesAsWebAndTablet(t *testing.T) {
	nonce := []byte{0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11}
	if got := seal(testKey(), "data", "안녕 studymate", nonce); got != vector {
		t.Fatalf("seal = %s", got)
	}
	if v, ok := Open(testKey(), "data", vector); !ok || v != "안녕 studymate" {
		t.Fatalf("open = %q %v", v, ok)
	}
}

func TestWrongKeyOrField(t *testing.T) {
	if _, ok := Open(make([]byte, 32), "data", vector); ok {
		t.Fatal("다른 키로 풀렸다")
	}
	if _, ok := Open(testKey(), "text", vector); ok {
		t.Fatal("다른 필드로 풀렸다")
	}
	if _, ok := Open(nil, "data", vector); ok {
		t.Fatal("키 없이 풀렸다")
	}
	if _, ok := Open(testKey(), "data", "plain"); ok {
		t.Fatal("잠그는 공간인데 지어낸 맨 글자를 받았다")
	}
	if v, ok := Open(testKey(), "date", "2026-12-24"); !ok || v != "2026-12-24" {
		t.Fatal("잠그지 않는 필드는 그대로여야 한다")
	}
	if v, ok := Open(nil, "data", "plain"); !ok || v != "plain" {
		t.Fatal("키가 없는 공간은 그대로여야 한다")
	}
}

func TestSealFieldsKeepsDate(t *testing.T) {
	m := sealFields(testKey(), map[string]string{"date": "2026-12-22", "data": "{}"})
	if m["date"] != "2026-12-22" || !strings.HasPrefix(m["data"], "e1:") {
		t.Fatalf("%v", m)
	}
}

func TestPairingCarriesKey(t *testing.T) {
	x := base64.RawURLEncoding.EncodeToString(testKey())
	j, _ := json.Marshal(map[string]string{"p": "proj", "k": "api", "f": strings.Repeat("f", 28), "x": x})
	p, ok := ParsePairing("SM1." + base64.RawURLEncoding.EncodeToString(j))
	if !ok || p.Key != x {
		t.Fatalf("%+v %v", p, ok)
	}
}
