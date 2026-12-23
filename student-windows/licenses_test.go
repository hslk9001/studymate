package main

import (
	"os"
	"regexp"
	"strings"
	"testing"
)

// 라이브러리를 새로 넣으면 licenses.txt 에도 저작권 표시를 넣어야 한다
func TestLicensesListEveryLibrary(t *testing.T) {
	mod, err := os.ReadFile("go.mod")
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range regexp.MustCompile(`(?m)^\s*(?:require )?([a-z][\w.-]*\.[a-z]+/\S+) v\S+`).FindAllStringSubmatch(string(mod), -1) {
		if !strings.Contains(licenses, m[1]+" ") {
			t.Errorf("licenses.txt 에 없음: %s", m[1])
		}
	}
}
