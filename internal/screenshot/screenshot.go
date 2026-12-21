package screenshot

import (
	"encoding/base64"
	"fmt"
	"os"
	"path/filepath"
	"sort"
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

// URL 静态访问路径
func URL(name string) string {
	return "/screenshots/" + filepath.Base(name)
}

// SaveScreenshotData 保存 base64 图片数据并返回静态路径。
// keep 是这条连接要保留的历史张数（含本次写入的这张）：
//   - keep == 0 表示不保留截图，此时删除该连接已有的截图并返回空路径
//   - keep > 0 时写入新图，并把该连接的截图裁剪到最近 keep 张
func SaveScreenshotData(ws, connID, base64Data string, keep int) (string, error) {
	if ws == "" {
		return "", fmt.Errorf("未登录：缺少工作区")
	}
	if keep <= 0 {
		Clear(ws, connID)
		return "", nil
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
	// 会话期间每 10 秒可能更新一次，只保留最近 keep 张，避免磁盘膨胀
	Prune(ws, connID, keep)
	return URL(filename), nil
}

// List 返回某连接的截图文件名，按时间从新到旧（列表首项就是卡片当前应显示的那张）
func List(ws, connID string) []string {
	if ws == "" || connID == "" {
		return nil
	}
	entries, err := os.ReadDir(dirFor(ws))
	if err != nil {
		return nil
	}
	type item struct {
		name string
		mod  time.Time
	}
	items := make([]item, 0, len(entries))
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		name := e.Name()
		owner, ok := ownerOf(name)
		if !ok || owner != connID {
			continue
		}
		fi, err := e.Info()
		if err != nil {
			continue
		}
		items = append(items, item{name: name, mod: fi.ModTime()})
	}
	sort.Slice(items, func(i, j int) bool {
		if items[i].mod.Equal(items[j].mod) {
			// 同一毫秒内按文件名兜底：文件名带纳秒时间戳，越大越新
			return items[i].name > items[j].name
		}
		return items[i].mod.After(items[j].mod)
	})
	out := make([]string, len(items))
	for i, it := range items {
		out[i] = it.name
	}
	return out
}

// ownerOf 从文件名 <connID>_<纳秒时间戳>.<ext> 里还原连接 id。
// 连接 id 本身可能带下划线，所以按「最后一个下划线 + 纯数字 + 扩展名」来切。
func ownerOf(name string) (string, bool) {
	ext := filepath.Ext(name)
	if ext != ".png" && ext != ".jpg" && ext != ".jpeg" {
		return "", false
	}
	base := strings.TrimSuffix(name, ext)
	idx := strings.LastIndex(base, "_")
	if idx <= 0 || idx == len(base)-1 {
		return "", false
	}
	for _, r := range base[idx+1:] {
		if r < '0' || r > '9' {
			return "", false
		}
	}
	return base[:idx], true
}

// Prune 只保留这条连接最近 keep 张截图；keep <= 0 时全部删除
func Prune(ws, connID string, keep int) {
	names := List(ws, connID)
	if len(names) == 0 {
		return
	}
	if keep <= 0 {
		Clear(ws, connID)
		return
	}
	if len(names) <= keep {
		return
	}
	for _, name := range names[keep:] {
		os.Remove(FilePath(ws, name))
	}
}

// PruneAll 把整个工作区所有连接的截图裁到 keep 张（keep <= 0 时清空目录）
func PruneAll(ws string, keep int) {
	dir := dirFor(ws)
	if keep <= 0 {
		entries, err := os.ReadDir(dir)
		if err != nil {
			return
		}
		for _, e := range entries {
			if !e.IsDir() {
				os.Remove(filepath.Join(dir, e.Name()))
			}
		}
		return
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	byConn := map[string]bool{}
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		if owner, ok := ownerOf(e.Name()); ok {
			byConn[owner] = true
		}
	}
	for connID := range byConn {
		Prune(ws, connID, keep)
	}
}

// Clear 删除这条连接的所有截图
func Clear(ws, connID string) {
	for _, name := range List(ws, connID) {
		os.Remove(FilePath(ws, name))
	}
}
