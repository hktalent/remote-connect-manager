package auth

import (
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

// Register 挂载登录 / 初始化 / 帐号管理路由（这些路由不走鉴权中间件）
func Register(api *gin.RouterGroup) {
	api.GET("/auth/status", Status)
	api.POST("/auth/setup", Setup)
	api.POST("/auth/login", Login)
	api.POST("/auth/logout", Logout)

	// 以下需要登录；帐号管理再叠加管理员限制
	g := api.Group("")
	g.Use(Middleware())
	g.POST("/auth/password", ChangePassword)

	ug := g.Group("/users")
	ug.Use(AdminOnly())
	{
		ug.GET("", ListUsersAPI)
		ug.POST("", CreateUserAPI)
		ug.PUT("/:id", UpdateUserAPI)
		ug.DELETE("/:id", DeleteUserAPI)
	}
}

// Status 登录状态：前端首屏据此决定显示登录框 / 初始化表单 / 主界面
func Status(c *gin.Context) {
	resp := gin.H{
		"setup_required": SetupRequired(),
		"authenticated":  false,
	}
	if u, ok := userByToken(tokenFromRequest(c)); ok {
		resp["authenticated"] = true
		resp["user"] = toPublic(*u, u.ID)
	}
	c.JSON(http.StatusOK, resp)
}

// Setup 首次初始化管理员帐号
func Setup(c *gin.Context) {
	var body struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	u, err := CreateAdmin(strings.TrimSpace(body.Username), body.Password)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	token := newSession(u.ID)
	setSessionCookie(c, token)
	c.JSON(http.StatusOK, gin.H{"user": toPublic(*u, u.ID)})
}

// Login 登录
func Login(c *gin.Context) {
	var body struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	username := strings.TrimSpace(body.Username)
	mu.RLock()
	var found *User
	for i := range users {
		if strings.EqualFold(users[i].Username, username) {
			u := users[i]
			found = &u
			break
		}
	}
	mu.RUnlock()
	if found == nil || !VerifyPassword(body.Password, found.PasswordHash) {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "用户名或密码错误"})
		return
	}
	if !found.Enabled {
		c.JSON(http.StatusForbidden, gin.H{"error": "帐号已被停用，请联系管理员"})
		return
	}
	mu.Lock()
	for i := range users {
		if users[i].ID == found.ID {
			users[i].LastLogin = time.Now()
			break
		}
	}
	_ = save()
	mu.Unlock()
	token := newSession(found.ID)
	setSessionCookie(c, token)
	c.JSON(http.StatusOK, gin.H{"user": toPublic(*found, found.ID)})
}

// Logout 退出（仅清掉当前令牌）
func Logout(c *gin.Context) {
	dropSession(tokenFromRequest(c))
	c.SetSameSite(http.SameSiteLaxMode)
	c.SetCookie(CookieName, "", -1, "/", "", false, true)
	c.JSON(http.StatusOK, gin.H{"status": "ok"})
}

// ChangePassword 修改自己的密码，改完其它会话仍然有效
func ChangePassword(c *gin.Context) {
	var body struct {
		OldPassword string `json:"old_password"`
		NewPassword string `json:"new_password"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	u := CurrentUser(c)
	if u == nil {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "unauthorized"})
		return
	}
	if !VerifyPassword(body.OldPassword, u.PasswordHash) {
		c.JSON(http.StatusBadRequest, gin.H{"error": "原密码不正确"})
		return
	}
	if len([]rune(body.NewPassword)) < 6 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "新密码至少 6 位"})
		return
	}
	hash, err := hashPassword(body.NewPassword)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	mu.Lock()
	for i := range users {
		if users[i].ID == u.ID {
			users[i].PasswordHash = hash
			break
		}
	}
	err = save()
	mu.Unlock()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"status": "ok"})
}

// ListUsersAPI 管理员查看全部帐号
func ListUsersAPI(c *gin.Context) {
	me := CurrentUser(c)
	mu.RLock()
	out := make([]PublicUser, 0, len(users))
	for _, u := range users {
		out = append(out, toPublic(u, me.ID))
	}
	mu.RUnlock()
	c.JSON(http.StatusOK, gin.H{"users": out})
}

// CreateUserAPI 管理员新增帐号（可选共享自己的工作区）
func CreateUserAPI(c *gin.Context) {
	me := CurrentUser(c)
	var body struct {
		Username string `json:"username"`
		Password string `json:"password"`
		Role     string `json:"role"`
		Share    bool   `json:"share"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	workspace := WsPrivate
	shareOf := ""
	if body.Share {
		workspace = WsShared
		shareOf = workspaceOf(me)
	}
	mu.Lock()
	u, err := createUser(strings.TrimSpace(body.Username), body.Password, body.Role, workspace, shareOf)
	var pub PublicUser
	if err == nil {
		err = save()
		pub = toPublic(*u, me.ID)
	}
	mu.Unlock()
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"user": pub})
}

// UpdateUserAPI 管理员改密码 / 启停 / 切换工作区共享
func UpdateUserAPI(c *gin.Context) {
	me := CurrentUser(c)
	id := c.Param("id")
	var body struct {
		Password *string `json:"password"`
		Enabled  *bool   `json:"enabled"`
		Share    *bool   `json:"share"`
		Role     *string `json:"role"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	mu.Lock()
	idx := -1
	for i := range users {
		if users[i].ID == id {
			idx = i
			break
		}
	}
	if idx < 0 {
		mu.Unlock()
		c.JSON(http.StatusNotFound, gin.H{"error": "帐号不存在"})
		return
	}
	target := &users[idx]
	killSessions := false
	if body.Enabled != nil && !*body.Enabled {
		if target.ID == me.ID {
			mu.Unlock()
			c.JSON(http.StatusBadRequest, gin.H{"error": "不能停用自己的帐号"})
			return
		}
		if target.Role == RoleAdmin && adminCount() <= 1 {
			mu.Unlock()
			c.JSON(http.StatusBadRequest, gin.H{"error": "至少保留一个启用的管理员"})
			return
		}
		target.Enabled = false
		killSessions = true
	} else if body.Enabled != nil {
		target.Enabled = true
	}
	if body.Password != nil && *body.Password != "" {
		if len([]rune(*body.Password)) < 6 {
			mu.Unlock()
			c.JSON(http.StatusBadRequest, gin.H{"error": "密码至少 6 位"})
			return
		}
		hash, err := hashPassword(*body.Password)
		if err != nil {
			mu.Unlock()
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		target.PasswordHash = hash
		if target.ID != me.ID {
			killSessions = true
		}
	}
	if body.Role != nil && *body.Role != "" && target.ID != me.ID {
		role := RoleUser
		if *body.Role == RoleAdmin {
			role = RoleAdmin
		}
		if target.Role == RoleAdmin && role == RoleUser && adminCount() <= 1 {
			mu.Unlock()
			c.JSON(http.StatusBadRequest, gin.H{"error": "至少保留一个管理员"})
			return
		}
		target.Role = role
	}
	if body.Share != nil && target.ID != me.ID {
		if *body.Share {
			target.Workspace = WsShared
			target.ShareOf = workspaceOf(me)
		} else {
			target.Workspace = WsPrivate
			target.ShareOf = ""
		}
	}
	pub := toPublic(*target, me.ID)
	err := save()
	mu.Unlock()
	if killSessions {
		dropUserSessions(id)
	}
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"user": pub})
}

// DeleteUserAPI 删除帐号（对方的工作区文件保留在磁盘上，避免误删数据）
func DeleteUserAPI(c *gin.Context) {
	me := CurrentUser(c)
	id := c.Param("id")
	if id == me.ID {
		c.JSON(http.StatusBadRequest, gin.H{"error": "不能删除自己的帐号"})
		return
	}
	mu.Lock()
	idx := -1
	for i := range users {
		if users[i].ID == id {
			idx = i
			break
		}
	}
	if idx < 0 {
		mu.Unlock()
		c.JSON(http.StatusNotFound, gin.H{"error": "帐号不存在"})
		return
	}
	target := users[idx]
	for _, u := range users {
		if u.ShareOf == id {
			mu.Unlock()
			c.JSON(http.StatusBadRequest, gin.H{"error": "仍有帐号共享该工作区，请先解除共享"})
			return
		}
	}
	if target.Role == RoleAdmin && adminCount() <= 1 {
		mu.Unlock()
		c.JSON(http.StatusBadRequest, gin.H{"error": "至少保留一个管理员"})
		return
	}
	users = append(users[:idx], users[idx+1:]...)
	err := save()
	mu.Unlock()
	dropUserSessions(id)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"status": "ok"})
}
