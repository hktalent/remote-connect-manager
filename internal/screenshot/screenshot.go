package screenshot

import (
	"encoding/base64"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

var rootDir string

// Init 指定数据根目录；截图按工作区落在
// <dataDir>/workspaces/<workspaceID>/screenshots
func Init(dataDir string) error {
	rootDir = dataDir
	return os.MkdirAll(filepath.Join(dataDir, "workspaces"), 0755)
}

func dirFor(ws string) string {
	return filepath.Join(rootDir, "workspaces", ws, "screenshots")
}

// FilePath 返回某工作区下截图文件的绝对路径（文件名已做 basename 清洗）
func FilePath(ws, name string) string {
	return filepath.Join(dirFor(ws), filepath.Base(name))
}

// SaveScreenshotData saves base64 image data and returns the relative path
func SaveScreenshotData(ws, connID, base64Data string) (string, error) {
	if ws == "" {
		return "", fmt.Errorf("未登录：缺少工作区")
	}
	ext := "png"
	if i := strings.Index(base64Data, ";base64,"); i >= 0 {
		mime := base64Data[:i]
		if strings.Contains(mime, "jpeg") || strings.Contains(mime, "jpg") {
			ext = "jpg"
		}
		base64Data = base64Data[i+len(";base64,"):]
	}
	data, err := base64.StdEncoding.DecodeString(base64Data)
	if err != nil {
		return "", fmt.Errorf("decode base64: %w", err)
	}
	dir := dirFor(ws)
	if err := os.MkdirAll(dir, 0755); err != nil {
		return "", err
	}
	filename := fmt.Sprintf("%s_%d.%s", connID, time.Now().UnixNano(), ext)
	fullPath := filepath.Join(dir, filename)
	if err := os.WriteFile(fullPath, data, 0644); err != nil {
		return "", fmt.Errorf("write file: %w", err)
	}
	// 会话期间背景图会每 10 秒更新一次，只保留该连接最新的一张，避免磁盘膨胀
	CleanupOldScreenshots(ws, connID)
	// Return relative URL path
	return "/screenshots/" + filename, nil
}

// CleanupOldScreenshots removes screenshots except the latest one for a connection
func CleanupOldScreenshots(ws, connID string) {
	matches, _ := filepath.Glob(filepath.Join(dirFor(ws), connID+"_*"))
	if len(matches) <= 1 {
		return
	}
	// keep only the most recent
	latest := ""
	var latestMod time.Time
	for _, m := range matches {
		fi, err := os.Stat(m)
		if err != nil {
			continue
		}
		if latest == "" || fi.ModTime().After(latestMod) {
			latest = m
			latestMod = fi.ModTime()
		}
	}
	for _, m := range matches {
		if m != latest {
			os.Remove(m)
		}
	}
}
