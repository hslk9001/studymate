//go:build windows

package main

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"studymate/pc/internal/update"
)

// 빌드할 때 -ldflags "-X main.updateRepo=owner/repo" 로 들어간다. 비어 있으면 자동 업데이트를 하지 않는다.
var updateRepo = ""

const (
	updateFirstDelay = 2 * time.Minute
	updateEvery      = 3 * time.Hour
)

func updateBase() string {
	if updateRepo == "" {
		return ""
	}
	return "https://github.com/" + updateRepo + "/releases/download/pc-app/"
}

// updater: 몇 시간마다 새 버전을 확인하고, 있으면 받아서 바꿔 끼운 뒤 서비스를 다시 켠다 (윈도우가 다시 켜 준다)
func (s *service) updater(ctx context.Context) {
	base := updateBase()
	if base == "" || version == "dev" {
		return
	}
	hc := &http.Client{Timeout: 10 * time.Minute}
	wait := updateFirstDelay
	for {
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
		wait = updateEvery
		ready, err := prepareUpdate(ctx, hc, base)
		if err != nil {
			log.Printf("업데이트 확인 실패: %v", err)
			continue
		}
		if ready == "" {
			continue
		}
		if err := swapExe(ready); err != nil {
			log.Printf("업데이트 바꿔 끼우기 실패: %v", err)
			continue
		}
		log.Printf("새 버전으로 바꿈. 서비스를 다시 켜요")
		select {
		case s.restart <- struct{}{}:
		default:
		}
		return
	}
}

// prepareUpdate: 새 버전이 있으면 받아서 검사한 파일 경로를 돌려준다. 없으면 ""
func prepareUpdate(ctx context.Context, hc *http.Client, base string) (string, error) {
	info, err := update.Fetch(ctx, hc, base+"version.json", update.Key())
	if err != nil {
		return "", err
	}
	if !update.Newer(info.Version, version) {
		return "", nil
	}
	dir := filepath.Join(dataDir(), "update")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	dst := filepath.Join(dir, "StudyMatePC-"+info.Version+".exe")
	if err := update.Download(ctx, hc, base+exeName, dst, info); err != nil {
		return "", err
	}
	// 받은 파일이 실제로 켜지고 그 버전이라고 말하는지 확인한다
	cctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(cctx, dst, "version")
	cmd.SysProcAttr = hideConsoleAttr()
	var out bytes.Buffer
	cmd.Stdout = &out
	if err := cmd.Run(); err != nil {
		_ = os.Remove(dst)
		return "", fmt.Errorf("새 파일 실행 확인 실패: %w", err)
	}
	if got := strings.TrimSpace(out.String()); got != info.Version {
		_ = os.Remove(dst)
		return "", fmt.Errorf("새 파일 버전이 이상해요: %q", got)
	}
	log.Printf("새 버전 %s 받음 (지금 %s)", info.Version, version)
	return dst, nil
}

// swapExe: 설치 폴더의 실행 파일을 새 것으로 바꾼다. 켜져 있는 파일은 이름만 바꿔 두고 다음에 켜질 때 지운다.
func swapExe(newExe string) error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	dst := filepath.Join(installDir(), exeName)
	if !strings.EqualFold(filepath.Clean(self), filepath.Clean(dst)) {
		return fmt.Errorf("설치 폴더에서 켠 게 아니에요: %s", self)
	}
	old := fmt.Sprintf("%s.old%d", dst, time.Now().Unix())
	if err := os.Rename(dst, old); err != nil {
		return err
	}
	if err := copyFile(newExe, dst); err != nil {
		_ = os.Remove(dst)
		_ = os.Rename(old, dst) // 되돌리기
		return err
	}
	_ = os.Remove(newExe)
	return nil
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o755)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}
