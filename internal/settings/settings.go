// Package settings 保存工作区级的界面/存储偏好。
// 落盘位置：<dataDir>/workspaces/<workspaceID>/settings.json
// 目前只有「每条连接保留多少张历史截图」一项：0 表示一张都不留。
package settings

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
)

const (
	// DefaultScreenshotKeep 每条连接保留的历史截图张数（含当前最新那张）
	DefaultScreenshotKeep = 30
	// MaxScreenshotKeep 上限，避免有人填个 99999 把磁盘塞满
	MaxScreenshotKeep = 200
)

type Settings struct {
	ScreenshotKeep int `json:"screenshot_keep"`
}

var (
	rootDir string
	mu      sync.RWMutex
)

// Init 指定数据根目录，与 config / screenshot 包保持一致
func Init(dataDir string) error {
	rootDir = dataDir
	return os.MkdirAll(filepath.Join(dataDir, "workspaces"), 0755)
}

func fileFor(ws string) string {
	return filepath.Join(rootDir, "workspaces", ws, "settings.json")
}

// Normalize 夹到 [0, MaxScreenshotKeep]
func Normalize(n int) int {
	if n < 0 {
		return 0
	}
	if n > MaxScreenshotKeep {
		return MaxScreenshotKeep
	}
	return n
}

// Load 读工作区设置；文件不存在 / 损坏时回落到默认值。
// 注意：显式写入的 0 是合法值（= 不保留截图），只有字段缺失才用默认值。
func Load(ws string) Settings {
	s := Settings{ScreenshotKeep: DefaultScreenshotKeep}
	if ws == "" {
		return s
	}
	mu.RLock()
	data, err := os.ReadFile(fileFor(ws))
	mu.RUnlock()
	if err != nil {
		return s
	}
	var raw map[string]json.RawMessage
	if json.Unmarshal(data, &raw) != nil {
		return s
	}
	if v, ok := raw["screenshot_keep"]; ok {
		var n int
		if json.Unmarshal(v, &n) == nil {
			s.ScreenshotKeep = Normalize(n)
		}
	}
	return s
}

// Save 覆盖写工作区设置
func Save(ws string, s Settings) error {
	if ws == "" {
		return os.ErrPermission
	}
	s.ScreenshotKeep = Normalize(s.ScreenshotKeep)
	dir := filepath.Join(rootDir, "workspaces", ws)
	mu.Lock()
	defer mu.Unlock()
	if err := os.MkdirAll(dir, 0755); err != nil {
		return err
	}
	data, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	tmp := fileFor(ws) + ".tmp"
	if err := os.WriteFile(tmp, data, 0644); err != nil {
		return err
	}
	return os.Rename(tmp, fileFor(ws))
}
