// Package auth 提供多帐号管理与工作区隔离。
//
// 设计要点：
//   - 首个帐号通过页面初始化创建，角色固定为 admin；管理员再添加普通帐号；
//   - 每个帐号有独立工作区（连接、密钥、脚本、截图、端口转发），
//     普通帐号也可以选择「共享管理员工作区」，此时看到的是管理员的数据；
//   - 密码用 PBKDF2-HMAC-SHA256 加盐存储，会话令牌只放内存 + HttpOnly Cookie，
//     进程重启后需要重新登录（不落盘任何令牌）。
package auth

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

const (
	// RoleAdmin 管理员：可管理帐号，工作区私有
	RoleAdmin = "admin"
	// RoleUser 普通帐号：功能不限制，只是不能管理帐号
	RoleUser = "user"

	// WsPrivate 独立工作区（自己的连接 / 密钥 / 脚本 / 截图）
	WsPrivate = "private"
	// WsShared 共享管理员的工作区
	WsShared = "shared"

	// CookieName 会话 Cookie
	CookieName = "rcm_session"

	sessionTTL = 7 * 24 * time.Hour
	pbkdf2Iter = 120000
	ctxUserKey = "rcm.user"
	ctxWSKey   = "rcm.workspace"
)

var usernameRe = regexp.MustCompile(`^[A-Za-z0-9_.-]{2,32}$`)

// User 一个帐号（含密码哈希，绝不返回给前端）
type User struct {
	ID           string    `json:"id"`
	Username     string    `json:"username"`
	PasswordHash string    `json:"password_hash"`
	Role         string    `json:"role"`
	Workspace    string    `json:"workspace"`
	ShareOf      string    `json:"share_of,omitempty"`
	Enabled      bool      `json:"enabled"`
	CreatedAt    time.Time `json:"created_at"`
	LastLogin    time.Time `json:"last_login,omitempty"`
}

// PublicUser 返回给前端的帐号信息（不含密码哈希）
type PublicUser struct {
	ID        string    `json:"id"`
	Username  string    `json:"username"`
	Role      string    `json:"role"`
	Workspace string    `json:"workspace"`
	ShareOf   string    `json:"share_of,omitempty"`
	Enabled   bool      `json:"enabled"`
	CreatedAt time.Time `json:"created_at"`
	LastLogin time.Time `json:"last_login,omitempty"`
	// WorkspaceID 该帐号实际读写的工作区 ID，方便排查数据落在哪
	WorkspaceID string `json:"workspace_id"`
	Self        bool   `json:"self,omitempty"`
}

type session struct {
	userID  string
	expires time.Time
}

var (
	mu       sync.RWMutex
	users    []User
	dataFile string
	rootDir  string
	sessions = map[string]session{}
	// migrate 首次创建管理员后触发，把旧版单帐号数据搬到管理员工作区
	migrate func(wsID string) error
)

// Init 载入帐号库；文件不存在时视为未初始化（页面会显示初始化管理员表单）
func Init(dataDir string) error {
	rootDir = dataDir
	dataFile = filepath.Join(dataDir, "users.json")
	if err := os.MkdirAll(filepath.Join(dataDir, "workspaces"), 0755); err != nil {
		return err
	}
	loaded := []User{}
	if b, err := os.ReadFile(dataFile); err == nil && len(b) > 0 {
		if err := json.Unmarshal(b, &loaded); err != nil {
			return fmt.Errorf("解析帐号库失败: %w", err)
		}
	}
	mu.Lock()
	users = loaded
	mu.Unlock()
	return nil
}

// SetMigrateHook 注册「首次创建管理员」后的数据迁移回调
func SetMigrateHook(fn func(wsID string) error) {
	mu.Lock()
	migrate = fn
	mu.Unlock()
}

// SetupRequired 还没有任何帐号时为 true（页面需要先创建管理员）
func SetupRequired() bool {
	mu.RLock()
	defer mu.RUnlock()
	return len(users) == 0
}

func save() error {
	b, err := json.MarshalIndent(users, "", "  ")
	if err != nil {
		return err
	}
	tmp := dataFile + ".tmp"
	if err := os.WriteFile(tmp, b, 0600); err != nil {
		return err
	}
	return os.Rename(tmp, dataFile)
}

// ------------------------------------------------------------------
// 密码
// ------------------------------------------------------------------

func hashPassword(pw string) (string, error) {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	key := pbkdf2Key([]byte(pw), salt, pbkdf2Iter, 32)
	return fmt.Sprintf("pbkdf2$%d$%s$%s", pbkdf2Iter, hex.EncodeToString(salt), hex.EncodeToString(key)), nil
}

// VerifyPassword 校验口令与哈希是否匹配（常量时间比较）
func VerifyPassword(pw, encoded string) bool {
	parts := strings.Split(encoded, "$")
	if len(parts) != 4 || parts[0] != "pbkdf2" {
		return false
	}
	var iter int
	if _, err := fmt.Sscanf(parts[1], "%d", &iter); err != nil || iter <= 0 {
		return false
	}
	salt, err := hex.DecodeString(parts[2])
	if err != nil {
		return false
	}
	want, err := hex.DecodeString(parts[3])
	if err != nil || len(want) == 0 {
		return false
	}
	got := pbkdf2Key([]byte(pw), salt, iter, len(want))
	return subtle.ConstantTimeCompare(got, want) == 1
}

// pbkdf2Key 标准 PBKDF2-HMAC-SHA256（只在标准库上实现，避免多引依赖）
func pbkdf2Key(password, salt []byte, iter, keyLen int) []byte {
	prf := hmac.New(sha256.New, password)
	hLen := prf.Size()
	blocks := (keyLen + hLen - 1) / hLen
	out := make([]byte, 0, blocks*hLen)
	var idx [4]byte
	for block := 1; block <= blocks; block++ {
		prf.Reset()
		prf.Write(salt)
		idx[0] = byte(block >> 24)
		idx[1] = byte(block >> 16)
		idx[2] = byte(block >> 8)
		idx[3] = byte(block)
		prf.Write(idx[:])
		u := prf.Sum(nil)
		t := make([]byte, len(u))
		copy(t, u)
		for i := 1; i < iter; i++ {
			prf.Reset()
			prf.Write(u)
			u = prf.Sum(nil)
			for j := range t {
				t[j] ^= u[j]
			}
		}
		out = append(out, t...)
	}
	return out[:keyLen]
}

// ------------------------------------------------------------------
// 会话
// ------------------------------------------------------------------

func newSession(userID string) string {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return ""
	}
	token := hex.EncodeToString(b)
	mu.Lock()
	sessions[token] = session{userID: userID, expires: time.Now().Add(sessionTTL)}
	mu.Unlock()
	return token
}

func dropSession(token string) {
	if token == "" {
		return
	}
	mu.Lock()
	delete(sessions, token)
	mu.Unlock()
}

func dropUserSessions(userID string) {
	mu.Lock()
	for t, s := range sessions {
		if s.userID == userID {
			delete(sessions, t)
		}
	}
	mu.Unlock()
}

// userByToken 按令牌取帐号；过期或帐号被停用都视为未登录
func userByToken(token string) (*User, bool) {
	if token == "" {
		return nil, false
	}
	mu.RLock()
	s, ok := sessions[token]
	var found *User
	if ok && time.Now().Before(s.expires) {
		for i := range users {
			if users[i].ID == s.userID {
				u := users[i]
				found = &u
				break
			}
		}
	}
	mu.RUnlock()
	if found == nil || !found.Enabled {
		return nil, false
	}
	return found, true
}

func tokenFromRequest(c *gin.Context) string {
	if tok, err := c.Cookie(CookieName); err == nil && tok != "" {
		return tok
	}
	if h := c.GetHeader("Authorization"); strings.HasPrefix(h, "Bearer ") {
		return strings.TrimSpace(strings.TrimPrefix(h, "Bearer "))
	}
	return ""
}

func setSessionCookie(c *gin.Context, token string) {
	c.SetSameSite(http.SameSiteLaxMode)
	c.SetCookie(CookieName, token, int(sessionTTL.Seconds()), "/", "", false, true)
}

// ------------------------------------------------------------------
// 上下文 / 中间件
// ------------------------------------------------------------------

// Middleware 校验会话；未登录统一返回 401（前端据此弹登录框）
func Middleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		u, ok := userByToken(tokenFromRequest(c))
		if !ok {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{
				"error":          "unauthorized",
				"setup_required": SetupRequired(),
			})
			return
		}
		c.Set(ctxUserKey, u)
		c.Set(ctxWSKey, workspaceOf(u))
		c.Next()
	}
}

// AdminOnly 仅管理员可访问
func AdminOnly() gin.HandlerFunc {
	return func(c *gin.Context) {
		u := CurrentUser(c)
		if u == nil || u.Role != RoleAdmin {
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": "仅管理员可操作"})
			return
		}
		c.Next()
	}
}

// CurrentUser 取当前登录帐号（未登录为 nil）
func CurrentUser(c *gin.Context) *User {
	v, ok := c.Get(ctxUserKey)
	if !ok {
		return nil
	}
	u, _ := v.(*User)
	return u
}

// WorkspaceID 当前请求读写的工作区 ID（未登录返回空串）
func WorkspaceID(c *gin.Context) string {
	v, ok := c.Get(ctxWSKey)
	if !ok {
		return ""
	}
	s, _ := v.(string)
	return s
}

// IsAdmin 当前请求是否管理员
func IsAdmin(c *gin.Context) bool {
	u := CurrentUser(c)
	return u != nil && u.Role == RoleAdmin
}

// workspaceOf 共享帐号落到管理员的 ID 上
func workspaceOf(u *User) string {
	if u == nil {
		return ""
	}
	if u.Workspace == WsShared && u.ShareOf != "" {
		return u.ShareOf
	}
	return u.ID
}

// FirstAdminWorkspace 返回第一个管理员的 ID（启动时导入 ~/.ssh 密钥用）
func FirstAdminWorkspace() string {
	mu.RLock()
	defer mu.RUnlock()
	for _, u := range users {
		if u.Role == RoleAdmin {
			return u.ID
		}
	}
	return ""
}

// ------------------------------------------------------------------
// 帐号管理
// ------------------------------------------------------------------

func toPublic(u User, selfID string) PublicUser {
	return PublicUser{
		ID:          u.ID,
		Username:    u.Username,
		Role:        u.Role,
		Workspace:   u.Workspace,
		ShareOf:     u.ShareOf,
		Enabled:     u.Enabled,
		CreatedAt:   u.CreatedAt,
		LastLogin:   u.LastLogin,
		WorkspaceID: workspaceOf(&u),
		Self:        u.ID == selfID,
	}
}

func validateCredentials(username, password string) error {
	if !usernameRe.MatchString(username) {
		return fmt.Errorf("用户名只能包含字母、数字、下划线、点、短横线，长度 2-32")
	}
	if len([]rune(password)) < 6 {
		return fmt.Errorf("密码至少 6 位")
	}
	return nil
}

func usernameTaken(username string, exceptID string) bool {
	for _, u := range users {
		if u.ID != exceptID && strings.EqualFold(u.Username, username) {
			return true
		}
	}
	return false
}

// createUser 调用方需持有写锁
func createUser(username, password, role, workspace, shareOf string) (*User, error) {
	if err := validateCredentials(username, password); err != nil {
		return nil, err
	}
	if usernameTaken(username, "") {
		return nil, fmt.Errorf("用户名已存在")
	}
	if role != RoleAdmin {
		role = RoleUser
	}
	hash, err := hashPassword(password)
	if err != nil {
		return nil, err
	}
	u := User{
		ID:           uuid.NewString(),
		Username:     username,
		PasswordHash: hash,
		Role:         role,
		Workspace:    WsPrivate,
		Enabled:      true,
		CreatedAt:    time.Now(),
	}
	if workspace == WsShared && shareOf != "" {
		u.Workspace = WsShared
		u.ShareOf = shareOf
	}
	users = append(users, u)
	return &users[len(users)-1], nil
}

func adminCount() int {
	n := 0
	for _, u := range users {
		if u.Role == RoleAdmin && u.Enabled {
			n++
		}
	}
	return n
}

// CreateAdmin 首次初始化：创建唯一的管理员帐号
func CreateAdmin(username, password string) (*User, error) {
	mu.Lock()
	if len(users) > 0 {
		mu.Unlock()
		return nil, fmt.Errorf("已经初始化过管理员帐号")
	}
	u, err := createUser(username, password, RoleAdmin, WsPrivate, "")
	if err == nil {
		if serr := save(); serr != nil {
			err = serr
		}
	}
	var hook func(string) error
	if err == nil {
		hook = migrate
	}
	mu.Unlock()
	if err != nil {
		return nil, err
	}
	if hook != nil {
		if merr := hook(u.ID); merr != nil {
			return u, merr
		}
	}
	cp := *u
	return &cp, nil
}

// TestUserMiddleware 仅用于单元测试：伪造一个已登录帐号的上下文。
// 生产环境的 /api、/ws 路由统一由 Middleware() 鉴权。
func TestUserMiddleware(ws string) gin.HandlerFunc {
	u := &User{ID: ws, Username: "test", Role: RoleAdmin, Workspace: WsPrivate, Enabled: true}
	return func(c *gin.Context) {
		c.Set(ctxUserKey, u)
		c.Set(ctxWSKey, workspaceOf(u))
		c.Next()
	}
}
