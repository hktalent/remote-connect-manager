package config

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"remote-connect-manager/internal/auth"
	"remote-connect-manager/internal/screenshot"
	"remote-connect-manager/internal/settings"
)

type Connection struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	Type        string    `json:"type"` // ssh, vnc, rdp, telnet
	Host        string    `json:"host"`
	Port        int       `json:"port"`
	Username    string    `json:"username"`
	Password    string    `json:"password,omitempty"`
	AuthType    string    `json:"auth_type"` // password, key
	KeyName     string    `json:"key_name,omitempty"`
	PrivateKey  string    `json:"private_key,omitempty"`
	PublicKey   string    `json:"public_key,omitempty"`
	Width       int       `json:"width"`
	Height      int       `json:"height"`
	Screenshot  string    `json:"screenshot,omitempty"`
	ColorDepth  int       `json:"color_depth,omitempty"`
	VNCQuality  string    `json:"vnc_quality,omitempty"` // high, medium, low
	Security    string    `json:"security,omitempty"`
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
	LastConnect time.Time `json:"last_connect,omitempty"`

	// Workspace 归属工作区：不入库，由 GetConnectionByID 按当前帐号回填，
	// 这样 ssh/vnc/rdp 等下层只需要 conn 就能找到对应的密钥与截图目录
	Workspace string `json:"-"`
}

var (
	rootDir string
	mu      sync.RWMutex
)

// InitDB 指定数据根目录；连接配置按工作区落在
// <dataDir>/workspaces/<workspaceID>/connections.db
func InitDB(dataDir string) error {
	rootDir = dataDir
	return os.MkdirAll(filepath.Join(dataDir, "workspaces"), 0755)
}

// DataDir 数据根目录（cwd.json 等进程级缓存放在这里）
func DataDir() string {
	return rootDir
}

func wsDir(ws string) string {
	return filepath.Join(rootDir, "workspaces", ws)
}

// dataFileFor 返回某工作区的连接配置文件，首次访问时建空库
func dataFileFor(ws string) (string, error) {
	if ws == "" {
		return "", fmt.Errorf("未登录：缺少工作区")
	}
	dir := wsDir(ws)
	if err := os.MkdirAll(dir, 0755); err != nil {
		return "", err
	}
	path := filepath.Join(dir, "connections.db")
	if _, err := os.Stat(path); os.IsNotExist(err) {
		if err := os.WriteFile(path, []byte("[]"), 0644); err != nil {
			return "", err
		}
	}
	return path, nil
}

func loadAll(ws string) ([]Connection, error) {
	path, err := dataFileFor(ws)
	if err != nil {
		return nil, err
	}
	mu.RLock()
	defer mu.RUnlock()
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var conns []Connection
	if err := json.Unmarshal(data, &conns); err != nil {
		return nil, err
	}
	for i := range conns {
		conns[i].Workspace = ws
	}
	return conns, nil
}

func saveAll(ws string, conns []Connection) error {
	path, err := dataFileFor(ws)
	if err != nil {
		return err
	}
	mu.Lock()
	defer mu.Unlock()
	data, err := json.MarshalIndent(conns, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, data, 0644)
}

func ListConnections(c *gin.Context) {
	conns, err := loadAll(auth.WorkspaceID(c))
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	// Strip secrets for listing
	out := make([]Connection, len(conns))
	for i, c2 := range conns {
		c2.Password = ""
		c2.PrivateKey = ""
		out[i] = c2
	}
	c.JSON(http.StatusOK, out)
}

func GetConnection(c *gin.Context) {
	id := c.Param("id")
	conn, err := GetConnectionByID(auth.WorkspaceID(c), id)
	if err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "not found"})
		return
	}
	c.JSON(http.StatusOK, conn)
}

// GetConnectionByID 按工作区取连接；跨帐号访问一律视为不存在
func GetConnectionByID(ws, id string) (*Connection, error) {
	conns, err := loadAll(ws)
	if err != nil {
		return nil, err
	}
	for i := range conns {
		if conns[i].ID == id {
			conns[i].Workspace = ws
			return &conns[i], nil
		}
	}
	return nil, os.ErrNotExist
}

func CreateConnection(c *gin.Context) {
	ws := auth.WorkspaceID(c)
	var conn Connection
	if err := c.ShouldBindJSON(&conn); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	if err := validateAuth(&conn); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	conn.ID = uuid.New().String()
	conn.CreatedAt = time.Now()
	conn.UpdatedAt = time.Now()
	if conn.Width == 0 {
		conn.Width = 1280
	}
	if conn.Height == 0 {
		conn.Height = 720
	}
	if conn.Port == 0 {
		switch conn.Type {
		case "ssh":
			conn.Port = 22
		case "vnc":
			conn.Port = 5900
		case "rdp":
			conn.Port = 3389
		case "telnet":
			conn.Port = 23
		}
	}
	conns, err := loadAll(ws)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	conns = append(conns, conn)
	if err := saveAll(ws, conns); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, conn)
}

func UpdateConnection(c *gin.Context) {
	ws := auth.WorkspaceID(c)
	id := c.Param("id")
	var conn Connection
	if err := c.ShouldBindJSON(&conn); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	conn.ID = id
	conn.UpdatedAt = time.Now()
	conns, err := loadAll(ws)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	found := false
	for i := range conns {
		if conns[i].ID == id {
			conn.CreatedAt = conns[i].CreatedAt
			conn.Screenshot = conns[i].Screenshot
			conn.LastConnect = conns[i].LastConnect
			// 列表接口不回传私钥内容，编辑时若前端没带 PrivateKey，沿用原值
			if conn.PrivateKey == "" {
				conn.PrivateKey = conns[i].PrivateKey
			}
			conns[i] = conn
			found = true
			break
		}
	}
	if !found {
		c.JSON(http.StatusNotFound, gin.H{"error": "not found"})
		return
	}
	if err := validateAuth(&conn); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	if err := saveAll(ws, conns); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, conn)
}

// validateAuth 拦截"密钥认证但没有密钥"的配置：
// 这种配置能保存成功，但连接时没有任何可用认证方式，看起来就像"密钥没生效"
func validateAuth(conn *Connection) error {
	if conn.AuthType != "key" {
		return nil
	}
	if conn.Type != "ssh" && conn.Type != "" {
		return nil
	}
	if conn.KeyName == "" && conn.PrivateKey == "" {
		return fmt.Errorf("选择密钥认证但没有指定密钥，请在密钥下拉框选择或导入私钥")
	}
	return nil
}

func DeleteConnection(c *gin.Context) {
	ws := auth.WorkspaceID(c)
	id := c.Param("id")
	conns, err := loadAll(ws)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	filtered := conns[:0]
	for _, c2 := range conns {
		if c2.ID != id {
			filtered = append(filtered, c2)
		}
	}
	if err := saveAll(ws, filtered); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"status": "ok"})
}

// RenameKeyReference 密钥改名后同步更新该工作区连接配置中的引用，避免配置指向不存在的密钥
func RenameKeyReference(ws, oldName, newName string) {
	conns, err := loadAll(ws)
	if err != nil {
		return
	}
	changed := false
	for i := range conns {
		if conns[i].KeyName == oldName {
			conns[i].KeyName = newName
			changed = true
		}
	}
	if changed {
		_ = saveAll(ws, conns)
	}
}

func UpdateScreenshot(ws, id, path string) error {
	conns, err := loadAll(ws)
	if err != nil {
		return err
	}
	for i := range conns {
		if conns[i].ID == id {
			conns[i].Screenshot = path
			conns[i].LastConnect = time.Now()
			break
		}
	}
	return saveAll(ws, conns)
}

func GetScreenshotURL(c *gin.Context) {
	id := c.Param("id")
	conn, err := GetConnectionByID(auth.WorkspaceID(c), id)
	if err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "not found"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"screenshot": conn.Screenshot})
}

func UploadScreenshot(c *gin.Context) {
	ws := auth.WorkspaceID(c)
	id := c.Param("id")
	var body struct {
		Data string `json:"data"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	keep := settings.Load(ws).ScreenshotKeep
	path, err := saveScreenshot(ws, id, body.Data, keep)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	if err := UpdateScreenshot(ws, id, path); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	// keep == 0 时 path 为空：前端据此把卡片背景退回图标
	c.JSON(http.StatusOK, gin.H{"screenshot": path, "keep": keep})
}

func saveScreenshot(ws, id, data string, keep int) (string, error) {
	// 前端可能提交 png 或 jpeg 的 data URL，统一交由 screenshot 包解析
	return screenshot.SaveScreenshotData(ws, id, data, keep)
}

// ListScreenshots 返回某条连接的历史截图（从新到旧），供卡片幻灯切换用
func ListScreenshots(c *gin.Context) {
	ws := auth.WorkspaceID(c)
	id := c.Param("id")
	if _, err := GetConnectionByID(ws, id); err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "not found"})
		return
	}
	names := screenshot.List(ws, id)
	urls := make([]string, len(names))
	for i, n := range names {
		urls[i] = screenshot.URL(n)
	}
	c.JSON(http.StatusOK, gin.H{"screenshots": urls, "keep": settings.Load(ws).ScreenshotKeep})
}

// ListAllScreenshots 一次把整个工作区所有连接的历史截图返回，避免首页 N 个卡片发 N 个请求
func ListAllScreenshots(c *gin.Context) {
	ws := auth.WorkspaceID(c)
	conns, err := loadAll(ws)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	items := make(map[string][]string, len(conns))
	for _, conn := range conns {
		names := screenshot.List(ws, conn.ID)
		if len(names) == 0 {
			continue
		}
		urls := make([]string, len(names))
		for i, n := range names {
			urls[i] = screenshot.URL(n)
		}
		items[conn.ID] = urls
	}
	c.JSON(http.StatusOK, gin.H{"items": items, "keep": settings.Load(ws).ScreenshotKeep})
}

// GetSettings 读取工作区设置
func GetSettings(c *gin.Context) {
	ws := auth.WorkspaceID(c)
	s := settings.Load(ws)
	c.JSON(http.StatusOK, gin.H{"screenshot_keep": s.ScreenshotKeep, "max_screenshot_keep": settings.MaxScreenshotKeep})
}

// UpdateSettings 修改工作区设置；改小保留张数（或改成 0）会立刻裁剪已有截图
func UpdateSettings(c *gin.Context) {
	ws := auth.WorkspaceID(c)
	var body struct {
		ScreenshotKeep *int `json:"screenshot_keep"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	s := settings.Load(ws)
	if body.ScreenshotKeep != nil {
		s.ScreenshotKeep = settings.Normalize(*body.ScreenshotKeep)
	}
	if err := settings.Save(ws, s); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	// 立刻按新配置裁剪，并把已被裁掉最新图的连接清空字段
	screenshot.PruneAll(ws, s.ScreenshotKeep)
	clearMissingScreenshots(ws)
	c.JSON(http.StatusOK, gin.H{"screenshot_keep": s.ScreenshotKeep, "max_screenshot_keep": settings.MaxScreenshotKeep})
}

// clearMissingScreenshots 把库里指向已不存在文件的 screenshot 字段清空
func clearMissingScreenshots(ws string) {
	conns, err := loadAll(ws)
	if err != nil {
		return
	}
	changed := false
	for i := range conns {
		if conns[i].Screenshot == "" {
			continue
		}
		name := filepath.Base(strings.TrimPrefix(conns[i].Screenshot, "/screenshots/"))
		if _, err := os.Stat(screenshot.FilePath(ws, name)); err != nil {
			conns[i].Screenshot = ""
			changed = true
		}
	}
	if changed {
		_ = saveAll(ws, conns)
	}
}
