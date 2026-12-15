package auth

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

func newTestAPI(t *testing.T) *gin.Engine {
	t.Helper()
	gin.SetMode(gin.TestMode)
	if err := Init(t.TempDir()); err != nil {
		t.Fatalf("init: %v", err)
	}
	mu.Lock()
	sessions = map[string]session{}
	users = nil
	migrate = nil
	mu.Unlock()
	r := gin.New()
	Register(r.Group("/api"))
	return r
}

func doJSON(t *testing.T, r *gin.Engine, method, path string, body any, cookie *http.Cookie) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatal(err)
		}
	}
	req := httptest.NewRequest(method, path, &buf)
	req.Header.Set("Content-Type", "application/json")
	if cookie != nil {
		req.AddCookie(cookie)
	}
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	return rec
}

// 密码哈希：正确口令通过，错误口令 / 篡改哈希都不通过
func TestPasswordHash(t *testing.T) {
	hash, err := hashPassword("s3cret-pass")
	if err != nil {
		t.Fatal(err)
	}
	if !VerifyPassword("s3cret-pass", hash) {
		t.Fatal("正确口令校验失败")
	}
	if VerifyPassword("wrong", hash) {
		t.Fatal("错误口令不应该通过")
	}
	if VerifyPassword("s3cret-pass", "pbkdf2$120000$zz$zz") {
		t.Fatal("非法哈希不应该通过")
	}
	// 同一口令两次哈希应不同（随机盐）
	hash2, _ := hashPassword("s3cret-pass")
	if hash == hash2 {
		t.Fatal("盐没有随机化")
	}
}

// 首次初始化：未登录只能看到 setup_required，创建管理员后自动登录
func TestSetupThenLogin(t *testing.T) {
	r := newTestAPI(t)

	rec := doJSON(t, r, http.MethodGet, "/api/auth/status", nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	var st map[string]any
	json.Unmarshal(rec.Body.Bytes(), &st)
	if st["setup_required"] != true || st["authenticated"] != false {
		t.Fatalf("初始状态不对: %v", st)
	}

	rec = doJSON(t, r, http.MethodPost, "/api/auth/setup",
		map[string]string{"username": "boss", "password": "admin-pw"}, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("setup = %d %s", rec.Code, rec.Body.String())
	}
	var setupResp struct {
		User PublicUser `json:"user"`
	}
	json.Unmarshal(rec.Body.Bytes(), &setupResp)
	if setupResp.User.Role != RoleAdmin {
		t.Fatalf("首个帐号必须是管理员: %+v", setupResp.User)
	}
	cookies := rec.Result().Cookies()
	if len(cookies) == 0 {
		t.Fatal("setup 后没有下发会话 Cookie")
	}
	sess := cookies[0]

	rec = doJSON(t, r, http.MethodGet, "/api/auth/status", nil, sess)
	var st2 map[string]any
	json.Unmarshal(rec.Body.Bytes(), &st2)
	if st2["authenticated"] != true {
		t.Fatalf("应该已登录: %v", st2)
	}

	// 再次 setup 应被拒绝
	rec = doJSON(t, r, http.MethodPost, "/api/auth/setup",
		map[string]string{"username": "hacker", "password": "whatever"}, nil)
	if rec.Code == http.StatusOK {
		t.Fatal("重复初始化不应该成功")
	}

	// 错误密码登录失败，正确密码成功
	rec = doJSON(t, r, http.MethodPost, "/api/auth/login",
		map[string]string{"username": "boss", "password": "bad"}, nil)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("错误密码应为 401, got %d", rec.Code)
	}
	rec = doJSON(t, r, http.MethodPost, "/api/auth/login",
		map[string]string{"username": "boss", "password": "admin-pw"}, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("登录失败: %d %s", rec.Code, rec.Body.String())
	}

	// 未登录访问受保护接口必须 401
	rec = doJSON(t, r, http.MethodGet, "/api/users", nil, nil)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("未登录应为 401, got %d", rec.Code)
	}
}

// 管理员添加普通帐号；默认独立工作区，「共享我的工作区」时落到管理员工作区
func TestCreateUsersAndWorkspace(t *testing.T) {
	r := newTestAPI(t)
	rec := doJSON(t, r, http.MethodPost, "/api/auth/setup",
		map[string]string{"username": "boss", "password": "admin-pw"}, nil)
	adminCookie := rec.Result().Cookies()[0]
	var setupResp struct {
		User PublicUser `json:"user"`
	}
	json.Unmarshal(rec.Body.Bytes(), &setupResp)
	adminID := setupResp.User.ID

	rec = doJSON(t, r, http.MethodPost, "/api/users",
		map[string]any{"username": "alice", "password": "alice-pw"}, adminCookie)
	if rec.Code != http.StatusOK {
		t.Fatalf("创建普通帐号失败: %d %s", rec.Code, rec.Body.String())
	}
	var created struct {
		User PublicUser `json:"user"`
	}
	json.Unmarshal(rec.Body.Bytes(), &created)
	if created.User.Role != RoleUser {
		t.Fatalf("默认应为普通帐号: %+v", created.User)
	}
	if created.User.WorkspaceID != created.User.ID {
		t.Fatalf("默认应该是独立工作区: %+v", created.User)
	}

	rec = doJSON(t, r, http.MethodPost, "/api/users",
		map[string]any{"username": "bob", "password": "bob-pw", "share": true}, adminCookie)
	json.Unmarshal(rec.Body.Bytes(), &created)
	if created.User.WorkspaceID != adminID {
		t.Fatalf("共享帐号应落到管理员工作区 %s, got %s", adminID, created.User.WorkspaceID)
	}

	// 普通帐号不能用帐号管理接口
	rec = doJSON(t, r, http.MethodPost, "/api/auth/login",
		map[string]string{"username": "alice", "password": "alice-pw"}, nil)
	alice := rec.Result().Cookies()[0]
	rec = doJSON(t, r, http.MethodGet, "/api/users", nil, alice)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("普通帐号应为 403, got %d", rec.Code)
	}

	// 管理员能列出两个帐号
	rec = doJSON(t, r, http.MethodGet, "/api/users", nil, adminCookie)
	var list struct {
		Users []PublicUser `json:"users"`
	}
	json.Unmarshal(rec.Body.Bytes(), &list)
	if len(list.Users) != 3 {
		t.Fatalf("应有 3 个帐号, got %d", len(list.Users))
	}
}

// 保护规则：不能删自己、不能删最后一个管理员、被共享的帐号不能删
func TestUserGuards(t *testing.T) {
	r := newTestAPI(t)
	rec := doJSON(t, r, http.MethodPost, "/api/auth/setup",
		map[string]string{"username": "boss", "password": "admin-pw"}, nil)
	admin := rec.Result().Cookies()[0]
	var setupResp struct {
		User PublicUser `json:"user"`
	}
	json.Unmarshal(rec.Body.Bytes(), &setupResp)
	adminID := setupResp.User.ID

	rec = doJSON(t, r, http.MethodDelete, "/api/users/"+adminID, nil, admin)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("删自己应为 400, got %d", rec.Code)
	}

	rec = doJSON(t, r, http.MethodPost, "/api/users",
		map[string]any{"username": "bob", "password": "bob-pw", "share": true}, admin)
	var created struct {
		User PublicUser `json:"user"`
	}
	json.Unmarshal(rec.Body.Bytes(), &created)

	// 停用最后一个管理员应被拒
	rec = doJSON(t, r, http.MethodPut, "/api/users/"+adminID,
		map[string]any{"enabled": false}, admin)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("停用唯一管理员应为 400, got %d", rec.Code)
	}

	// 共享者删除后，被共享的帐号仍可删除；但反过来先删被共享者应被拒
	rec = doJSON(t, r, http.MethodDelete, "/api/users/"+adminID, nil, admin)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("删除被共享的工作区应被拒, got %d", rec.Code)
	}
	rec = doJSON(t, r, http.MethodDelete, "/api/users/"+created.User.ID, nil, admin)
	if rec.Code != http.StatusOK {
		t.Fatalf("删除普通帐号失败: %d %s", rec.Code, rec.Body.String())
	}

	// 改密码后旧会话应失效（管理员给别人改密码）
	rec = doJSON(t, r, http.MethodPost, "/api/users",
		map[string]any{"username": "carol", "password": "carol-pw"}, admin)
	json.Unmarshal(rec.Body.Bytes(), &created)
	rec = doJSON(t, r, http.MethodPost, "/api/auth/login",
		map[string]string{"username": "carol", "password": "carol-pw"}, nil)
	carol := rec.Result().Cookies()[0]
	if rec = doJSON(t, r, http.MethodGet, "/api/users", nil, carol); rec.Code != http.StatusForbidden {
		t.Fatalf("carol 应为普通帐号, got %d", rec.Code)
	}
	doJSON(t, r, http.MethodPut, "/api/users/"+created.User.ID,
		map[string]any{"password": "new-pw-123"}, admin)
	// carol 的旧 Cookie 应已失效（401 而不是 403）
	if rec = doJSON(t, r, http.MethodGet, "/api/users", nil, carol); rec.Code != http.StatusUnauthorized {
		t.Fatalf("改密码后旧会话应失效, got %d", rec.Code)
	}
}

// 首次创建管理员时必须触发旧数据迁移
func TestMigrateHookRunsOnce(t *testing.T) {
	r := newTestAPI(t)
	var got string
	SetMigrateHook(func(wsID string) error {
		got = wsID
		return nil
	})
	rec := doJSON(t, r, http.MethodPost, "/api/auth/setup",
		map[string]string{"username": "boss", "password": "admin-pw"}, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("setup = %d %s", rec.Code, rec.Body.String())
	}
	var setupResp struct {
		User PublicUser `json:"user"`
	}
	json.Unmarshal(rec.Body.Bytes(), &setupResp)
	if got != setupResp.User.ID {
		t.Fatalf("迁移回调的工作区应为管理员 ID %s, got %q", setupResp.User.ID, got)
	}
}

// 用户名 / 密码校验
func TestCredentialValidation(t *testing.T) {
	r := newTestAPI(t)
	rec := doJSON(t, r, http.MethodPost, "/api/auth/setup",
		map[string]string{"username": "boss", "password": "admin-pw"}, nil)
	admin := rec.Result().Cookies()[0]

	for _, c := range []struct {
		name string
		body map[string]any
	}{
		{"短用户名", map[string]any{"username": "a", "password": "123456"}},
		{"非法字符", map[string]any{"username": "bad name", "password": "123456"}},
		{"短密码", map[string]any{"username": "okname", "password": "123"}},
	} {
		if rec := doJSON(t, r, http.MethodPost, "/api/users", c.body, admin); rec.Code != http.StatusBadRequest {
			t.Fatalf("%s 应为 400, got %d", c.name, rec.Code)
		}
	}
	// 重名
	doJSON(t, r, http.MethodPost, "/api/users", map[string]any{"username": "dup", "password": "123456"}, admin)
	if rec := doJSON(t, r, http.MethodPost, "/api/users",
		map[string]any{"username": "dup", "password": "123456"}, admin); rec.Code != http.StatusBadRequest {
		t.Fatalf("重名应为 400, got %d", rec.Code)
	}
	// 改自己的密码：原密码错要被拒，正确则生效并能用新密码登录
	if rec := doJSON(t, r, http.MethodPost, "/api/auth/password",
		map[string]any{"old_password": "bad", "new_password": "newpw1"}, admin); rec.Code != http.StatusBadRequest {
		t.Fatalf("原密码错误应为 400, got %d", rec.Code)
	}
	if rec := doJSON(t, r, http.MethodPost, "/api/auth/password",
		map[string]any{"old_password": "admin-pw", "new_password": "newpw1"}, admin); rec.Code != http.StatusOK {
		t.Fatalf("改密码失败: %d %s", rec.Code, rec.Body.String())
	}
	if rec := doJSON(t, r, http.MethodPost, "/api/auth/login",
		map[string]string{"username": "boss", "password": "newpw1"}, nil); rec.Code != http.StatusOK {
		t.Fatalf("新密码登录失败: %d", rec.Code)
	}
}
