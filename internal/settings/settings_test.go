package settings

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func initWS(t *testing.T) string {
	t.Helper()
	if err := Init(t.TempDir()); err != nil {
		t.Fatalf("init: %v", err)
	}
	return "ws-test"
}

func TestLoadDefaultWhenMissing(t *testing.T) {
	ws := initWS(t)
	if got := Load(ws).ScreenshotKeep; got != DefaultScreenshotKeep {
		t.Fatalf("默认应为 %d，实际 %d", DefaultScreenshotKeep, got)
	}
}

// 显式写入的 0 必须被当成「不保留截图」，不能被默认值覆盖
func TestZeroIsPreserved(t *testing.T) {
	ws := initWS(t)
	if err := Save(ws, Settings{ScreenshotKeep: 0}); err != nil {
		t.Fatalf("save: %v", err)
	}
	if got := Load(ws).ScreenshotKeep; got != 0 {
		t.Fatalf("0 应原样保留，实际 %d", got)
	}
	data, err := os.ReadFile(filepath.Join(rootDir, "workspaces", ws, "settings.json"))
	if err != nil {
		t.Fatalf("读设置文件：%v", err)
	}
	if !strings.Contains(string(data), `"screenshot_keep": 0`) {
		t.Fatalf("settings.json 应写入 screenshot_keep: 0，实际 %s", data)
	}
}

func TestNormalizeClamps(t *testing.T) {
	cases := map[int]int{-5: 0, 0: 0, 1: 1, 30: 30, MaxScreenshotKeep: MaxScreenshotKeep, 9999: MaxScreenshotKeep}
	for in, want := range cases {
		if got := Normalize(in); got != want {
			t.Fatalf("Normalize(%d)=%d want %d", in, got, want)
		}
	}
}

func TestSaveRoundTrip(t *testing.T) {
	ws := initWS(t)
	if err := Save(ws, Settings{ScreenshotKeep: 12}); err != nil {
		t.Fatalf("save: %v", err)
	}
	if got := Load(ws).ScreenshotKeep; got != 12 {
		t.Fatalf("期望 12，实际 %d", got)
	}
}
