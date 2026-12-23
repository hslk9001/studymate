package guard

import (
	"errors"
	"net/url"
	"strings"
	"testing"
)

// 주소에는 공간 번호와 키가 들어 있다. 화면에 보이면 안 된다
func TestShortErrHidesURL(t *testing.T) {
	err := &url.Error{Op: "Get", URL: "https://firestore.googleapis.com/v1/families/SECRETID?key=K", Err: errors.New(strings.Repeat("가", 100))}
	if got := shortErr(err); got != strings.Repeat("가", 80) {
		t.Fatal(got)
	}
}
