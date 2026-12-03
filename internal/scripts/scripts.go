// Package scripts 提供「应急排查脚本中心」：
// 把常用的排查脚本（webshell 定位、监听端口、持久化检查等）做成可在线编辑、
// 可一键推送到指定 SSH 连接执行的对象，脚本内容与执行结果全程可控可审计。
//
// 设计要点：
//   - 脚本以纯文本保存，用户可改；内置脚本可「恢复默认」但不会被覆盖；
//   - 通过 SSH 会话的 stdin 把脚本喂给解释器，避免层层引号转义；
//   - 输出有大小上限与超时，防止把浏览器拖死；
//   - 不做任何隐藏、清理、绕过类动作，全部是只读排查。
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

var (
	mu       sync.RWMutex
	store    []Script
	dataFile string
)

// DefaultTimeout 单次执行默认超时
const DefaultTimeout = 120

// MaxOutput 单次执行回传的最大字节数
const MaxOutput = 4 * 1024 * 1024

// Init 载入脚本库；文件不存在时写入内置脚本
func Init(path string) error {
	dataFile = path
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		return err
	}
	loaded := []Script{}
	if b, err := os.ReadFile(path); err == nil && len(b) > 0 {
		if err := json.Unmarshal(b, &loaded); err != nil {
			return fmt.Errorf("解析脚本库失败: %w", err)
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
	mu.Lock()
	store = loaded
	mu.Unlock()
	return save()
}

// save 读锁版本：调用方未持锁时使用
func save() error {
	mu.RLock()
	defer mu.RUnlock()
	return saveLocked()
}

// saveLocked 要求调用方已持有 mu（读锁或写锁），避免重复加锁导致死锁
func saveLocked() error {
	b, err := json.MarshalIndent(store, "", "  ")
	if err != nil {
		return err
	}
	tmp := dataFile + ".tmp"
	if err := os.WriteFile(tmp, b, 0644); err != nil {
		return err
	}
	return os.Rename(tmp, dataFile)
}

// List 返回全部脚本（内置在前，其余按名称）
func List() []Script {
	mu.RLock()
	defer mu.RUnlock()
	out := make([]Script, len(store))
	copy(out, store)
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Builtin != out[j].Builtin {
			return out[i].Builtin
		}
		return out[i].Name < out[j].Name
	})
	return out
}

// Get 按 ID 取脚本
func Get(id string) (Script, bool) {
	mu.RLock()
	defer mu.RUnlock()
	for _, s := range store {
		if s.ID == id {
			return s, true
		}
	}
	return Script{}, false
}

// Upsert 新建或更新；id 为空则新建
func Upsert(s Script) (Script, error) {
	s.Name = strings.TrimSpace(s.Name)
	if s.Name == "" {
		return s, fmt.Errorf("脚本名称不能为空")
	}
	if strings.TrimSpace(s.Body) == "" {
		return s, fmt.Errorf("脚本内容不能为空")
	}
	if s.Shell == "" {
		s.Shell = "sh"
	}
	switch s.Shell {
	case "sh", "bash", "python3", "perl":
	default:
		return s, fmt.Errorf("不支持的解释器：%s（可选 sh/bash/python3/perl）", s.Shell)
	}
	if s.Timeout <= 0 || s.Timeout > 1800 {
		s.Timeout = DefaultTimeout
	}
	s.UpdatedAt = time.Now().Format("2006-01-02 15:04:05")

	mu.Lock()
	defer mu.Unlock()
	for i := range store {
		if store[i].ID == s.ID && s.ID != "" {
			s.Builtin = store[i].Builtin
			s.Rev = store[i].Rev
			store[i] = s
			if err := saveLocked(); err != nil {
				return s, err
			}
			return s, nil
		}
	}
	s.ID = uuid.NewString()
	s.Builtin = false
	store = append(store, s)
	if err := saveLocked(); err != nil {
		return s, err
	}
	return s, nil
}

// Delete 删除自定义脚本；内置脚本不允许删除（只能恢复默认）
func Delete(id string) error {
	mu.Lock()
	defer mu.Unlock()
	for i, s := range store {
		if s.ID != id {
			continue
		}
		if s.Builtin {
			return fmt.Errorf("内置脚本不能删除，可「恢复默认」")
		}
		store = append(store[:i], store[i+1:]...)
		return saveLocked()
	}
	return fmt.Errorf("脚本不存在")
}

// Reset 把内置脚本恢复成出厂内容
func Reset(id string) (Script, error) {
	for _, d := range builtins() {
		if d.ID != id {
			continue
		}
		mu.Lock()
		for i := range store {
			if store[i].ID == id {
				d.UpdatedAt = time.Now().Format("2006-01-02 15:04:05")
				store[i] = d
				mu.Unlock()
				return d, save()
			}
		}
		mu.Unlock()
		return d, fmt.Errorf("脚本不存在")
	}
	return Script{}, fmt.Errorf("只有内置脚本可以恢复默认")
}
