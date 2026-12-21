// StudyMatePC: 학생 윈도우 PC 지킴이.
//
//	StudyMatePC.exe              설치 화면 (관리자 권한으로 다시 켜진다)
//	StudyMatePC.exe service      윈도우 서비스 (SYSTEM, 설치하면 자동)
//	StudyMatePC.exe agent        로그인한 화면에서 잠금 화면/안내를 띄우는 쪽 (서비스가 켠다)
//	StudyMatePC.exe install --code SM1... [--name 이름]
//	StudyMatePC.exe uninstall
//	StudyMatePC.exe selftest | version
package main

import (
	_ "embed"
	"flag"
	"fmt"
	"os"
	"strings"

	"studymate/pc/internal/guard"
)

//go:embed ui/ui.html
var uiHTML string

// 빌드할 때 -ldflags "-X main.version=1.0.3" 으로 바뀐다
var version = "dev"

const (
	serviceName    = "StudyMatePC"
	serviceDisplay = "StudyMate PC 지킴이"
	exeName        = "StudyMatePC.exe"
)

func main() {
	guard.Version = version
	cmd := ""
	args := []string{}
	if len(os.Args) > 1 {
		cmd = strings.TrimLeft(strings.ToLower(os.Args[1]), "-/")
		args = os.Args[2:]
	}
	os.Exit(run(cmd, args))
}

// installArgs: install 명령의 옵션
type installArgs struct {
	code, name string
	quiet      bool
}

func parseInstallArgs(args []string) (installArgs, error) {
	fs := flag.NewFlagSet("install", flag.ContinueOnError)
	var a installArgs
	fs.StringVar(&a.code, "code", "", "매니저 앱의 연결 코드 (SM1. 으로 시작)")
	fs.StringVar(&a.name, "name", "", "선생님 앱에 보일 이 PC 이름")
	fs.BoolVar(&a.quiet, "quiet", false, "끝나고 창을 띄우지 않는다")
	if err := fs.Parse(args); err != nil {
		return a, err
	}
	if a.code == "" {
		return a, fmt.Errorf("--code 가 필요해요")
	}
	return a, nil
}
