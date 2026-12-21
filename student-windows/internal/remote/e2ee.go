package remote

// 종단간 암호화. 매니저 manager/src/e2ee.ts, 태블릿 core/E2ee.kt 와 같은 형식:
// "e1:" + base64url(nonce 12 | AES-256-GCM 암호문 | 태그 16), AAD = 필드 이름.
// 키는 연결 코드의 x 로만 온다. Firebase 에는 잠긴 글자만 간다.

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"strings"
)

const e2eePrefix = "e1:"

// plainFields: 검색·규칙에 쓰여서 잠그지 않는 필드
var plainFields = map[string]bool{"date": true, "month": true, "owner": true}

// KeyOf: 연결 코드의 키 글자 → 키 (모양이 틀리면 nil)
func KeyOf(s string) []byte {
	if s == "" {
		return nil
	}
	b, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(s, "="))
	if err != nil || len(b) != 32 {
		return nil
	}
	return b
}

func gcmOf(k []byte) cipher.AEAD {
	block, err := aes.NewCipher(k)
	if err != nil {
		panic(err) // KeyOf 가 32바이트만 돌려주므로 오지 않는다
	}
	g, err := cipher.NewGCM(block)
	if err != nil {
		panic(err)
	}
	return g
}

func seal(k []byte, field, text string, nonce []byte) string {
	if nonce == nil {
		nonce = make([]byte, 12)
		if _, err := rand.Read(nonce); err != nil {
			panic(err)
		}
	}
	out := gcmOf(k).Seal(append([]byte{}, nonce...), nonce, []byte(text), []byte(field))
	return e2eePrefix + base64.RawURLEncoding.EncodeToString(out)
}

// Open: 잠긴 값이면 푼다. 키가 없거나 틀리면 ok=false (없는 필드처럼 다룬다)
func Open(k []byte, field, v string) (string, bool) {
	if !strings.HasPrefix(v, e2eePrefix) {
		return v, true
	}
	if k == nil {
		return "", false
	}
	b, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(v[len(e2eePrefix):], "="))
	if err != nil || len(b) < 28 {
		return "", false
	}
	p, err := gcmOf(k).Open(nil, b[:12], b[12:], []byte(field))
	if err != nil {
		return "", false
	}
	return string(p), true
}

func sealFields(k []byte, m map[string]string) map[string]string {
	if k == nil {
		return m
	}
	out := make(map[string]string, len(m))
	for f, v := range m {
		if plainFields[f] {
			out[f] = v
		} else {
			out[f] = seal(k, f, v, nil)
		}
	}
	return out
}

// GenericNtfy: 암호화를 켠 공간은 ntfy 서버가 내용을 못 보게 일반 문구만 보낸다
func GenericNtfy(m NtfyMsg) NtfyMsg {
	return NtfyMsg{Title: "스터디메이트", Message: "새 알림이 있어요. 앱에서 확인해 주세요.", Priority: m.Priority}
}
