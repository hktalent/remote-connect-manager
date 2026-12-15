// Package scripts 提供「应急排查脚本中心」：
// 把常用的排查脚本（webshell 定位、监听端口、持久化检查等）做成可在线编辑、
// 可一键推送到指定 SSH 连接执行的对象，脚本内容与执行结果全程可控可审计。
//
// 设计要点：
//   - 脚本以纯文本保存，用户可改；内置脚本可「恢复默认」但不会被覆盖；
//   - 通过 SSH 会话的 stdin 把脚本喂给解释器，避免层层引号转义；
//   - 输出有大小上限与超时，防止把浏览器拖死；
//   - 不做任何隐藏、清理、绕过类动作，全部是只读排查；
//   - 脚本库按帐号工作区隔离，落在 <dataDir>/workspaces/<workspaceID>/scripts.json。
package scripts

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

// Script 一条排查脚本
type Script struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Category    string `json:"category"` // forensics / network / persist / custom
	Description string `json:"description"`
	Shell       string `json:"shell"` // sh / bash / python3 / perl
	Body        string `json:"body"`
	Builtin     bool   `json:"builtin"`
	Timeout     int    `json:"timeout"` // 秒，0 用默认值
	// Rev 内置脚本的内容版本：随代码升级时递增，
	// 旧版本（Rev 更小）的内置脚本会被自动升级成本次发布的内容
	Rev       int    `json:"rev,omitempty"`
	UpdatedAt string `json:"updated_at,omitempty"`
}

// DefaultTimeout 单次执行默认超时
const DefaultTimeout = 120

// MaxOutput 单次执行回传的最大字节数
const MaxOutput = 4 * 1024 * 1024

// wsStore 一个工作区的脚本库（懒加载）
type wsStore struct {
	file    string
	scripts []Script
}

var (
	mu      sync.Mutex
	rootDir string
	stores  = map[string]*wsStore{}
)

// Init 指定数据根目录；脚本库按工作区懒加载
func Init(dataDir string) error {
	rootDir = dataDir
	return os.MkdirAll(filepath.Join(dataDir, "workspaces"), 0755)
}

func dataFileFor(ws string) string {
	return filepath.Join(rootDir, "workspaces", ws, "scripts.json")
}

// loadStore 载入某工作区脚本库（调用方需持有 mu）
func loadStore(ws string) (*wsStore, error) {
	if ws == "" {
		return nil, fmt.Errorf("未登录：缺少工作区")
	}
	file := dataFileFor(ws)
	if err := os.MkdirAll(filepath.Dir(file), 0755); err != nil {
		return nil, err
	}
	loaded := []Script{}
	if b, err := os.ReadFile(file); err == nil && len(b) > 0 {
		if err := json.Unmarshal(b, &loaded); err != nil {
			return nil, fmt.Errorf("解析脚本库失败: %w", err)
		}
	}
	// 内置脚本按 ID 补齐：老版本升级后能拿到新增的内置项，
	// 但用户改过的同名脚本不会被覆盖
	index := map[string]int{}
	for i, s := range loaded {
		index[s.ID] = i
	}
	for _, d := range builtins() {
		if i, ok := index[d.ID]; ok {
			// 内置脚本跟随代码升级：旧 Rev 直接换成新内容
			if loaded[i].Rev < d.Rev {
				loaded[i] = d
			} else {
				loaded[i].Builtin = true
			}
			continue
		}
		loaded = append(loaded, d)
	}
	s := &wsStore{file: file, scripts: loaded}
	stores[ws] = s
	if err := saveStore(s); err != nil {
		return nil, err
	}
	return s, nil
}

// store 取（必要时加载）某工作区的脚本库（调用方需持有 mu）
func store(ws string) (*wsStore, error) {
	if s, ok := stores[ws]; ok {
		return s, nil
	}
	return loadStore(ws)
}

// saveStore 原子写入脚本库
func saveStore(s *wsStore) error {
	b, err := json.MarshalIndent(s.scripts, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.file + ".tmp"
	if err := os.WriteFile(tmp, b, 0644); err != nil {
		return err
	}
	return os.Rename(tmp, s.file)
}

// List 返回某工作区全部脚本（内置在前，其余按名称）
func List(ws string) []Script {
	mu.Lock()
	defer mu.Unlock()
	s, err := store(ws)
	if err != nil {
		return []Script{}
	}
	out := make([]Script, len(s.scripts))
	copy(out, s.scripts)
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Builtin != out[j].Builtin {
			return out[i].Builtin
		}
		return out[i].Name < out[j].Name
	})
	return out
}

// Get 按 ID 取脚本
func Get(ws, id string) (Script, bool) {
	mu.Lock()
	defer mu.Unlock()
	s, err := store(ws)
	if err != nil {
		return Script{}, false
	}
	for _, it := range s.scripts {
		if it.ID == id {
			return it, true
		}
	}
	return Script{}, false
}

// Upsert 新建或更新；id 为空则新建
func Upsert(ws string, in Script) (Script, error) {
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" {
		return in, fmt.Errorf("脚本名称不能为空")
	}
	if strings.TrimSpace(in.Body) == "" {
		return in, fmt.Errorf("脚本内容不能为空")
	}
	if in.Shell == "" {
		in.Shell = "sh"
	}
	switch in.Shell {
	case "sh", "bash", "python3", "perl":
	default:
		return in, fmt.Errorf("不支持的解释器：%s（可选 sh/bash/python3/perl）", in.Shell)
	}
	if in.Timeout <= 0 || in.Timeout > 1800 {
		in.Timeout = DefaultTimeout
	}
	in.UpdatedAt = time.Now().Format("2006-01-02 15:04:05")

	mu.Lock()
	defer mu.Unlock()
	s, err := store(ws)
	if err != nil {
		return in, err
	}
	for i := range s.scripts {
		if s.scripts[i].ID == in.ID && in.ID != "" {
			in.Builtin = s.scripts[i].Builtin
			in.Rev = s.scripts[i].Rev
			s.scripts[i] = in
			return in, saveStore(s)
		}
	}
	in.ID = uuid.NewString()
	in.Builtin = false
	s.scripts = append(s.scripts, in)
	return in, saveStore(s)
}

// Delete 删除自定义脚本；内置脚本不允许删除（只能恢复默认）
func Delete(ws, id string) error {
	mu.Lock()
	defer mu.Unlock()
	s, err := store(ws)
	if err != nil {
		return err
	}
	for i, it := range s.scripts {
		if it.ID != id {
			continue
		}
		if it.Builtin {
			return fmt.Errorf("内置脚本不能删除，可「恢复默认」")
		}
		s.scripts = append(s.scripts[:i], s.scripts[i+1:]...)
		return saveStore(s)
	}
	return fmt.Errorf("脚本不存在")
}

// Reset 把内置脚本恢复成出厂内容
func Reset(ws, id string) (Script, error) {
	for _, d := range builtins() {
		if d.ID != id {
			continue
		}
		d.UpdatedAt = time.Now().Format("2006-01-02 15:04:05")
		mu.Lock()
		defer mu.Unlock()
		s, err := store(ws)
		if err != nil {
			return d, err
		}
		for i := range s.scripts {
			if s.scripts[i].ID == id {
				s.scripts[i] = d
				return d, saveStore(s)
			}
		}
		return d, fmt.Errorf("脚本不存在")
	}
	return Script{}, fmt.Errorf("只有内置脚本可以恢复默认")
}
