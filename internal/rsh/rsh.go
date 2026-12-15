// Package rsh 提供「云隧道回连 Shell」：本机监听一个 TCP 端口，
// 通过 cloudflared 隧道把端口映射成域名（默认 rsh.51pwn.com），
// GitHub Actions 里的 bash 经隧道回连后，在这里变成可在网页里操作的终端。
//
// 与 Web Netcat 的 shell 模式相比，这里多做两件事：
//   - 浏览器终端挂上来时自动下发 TERM / LANG / PS1 / stty，
//     让 vi、top、more 的快捷键、颜色与行列宽度和 SSH 登录一致；
//   - 浏览器尺寸变化时，在 shell 空闲且停在提示符时才补发 stty，
//     避免把命令文字打进正在运行的 vi 里。
package rsh

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/gorilla/websocket"
)

const (
	// DefaultHostname 隧道域名，可在界面里改
	DefaultHostname = "rsh.51pwn.com"
	// DefaultBind 本机监听地址；Docker 部署时由界面改成 0.0.0.0
	DefaultBind = "0.0.0.0"
	// DefaultPort 本机监听端口，与 cloudflared ingress 的 tcp://127.0.0.1:4433 对应
	DefaultPort = 4433
	// DefaultTunnelCommand 本地快速隧道命令（临时测试用；命名隧道改成 cloudflared tunnel run）
	DefaultTunnelCommand = "cloudflared tunnel --url tcp://127.0.0.1:4433"
	// DefaultAgentHost 一键回连脚本的专用域名；该 Host 下任何路径都直接返回脚本，
	// 供远端执行 curl -fsSL https://r18.51pwn.com | sh
	DefaultAgentHost = "r18.51pwn.com"

	maxSessions     = 120
	maxHistoryBytes = 512 * 1024
	maxTailBytes    = 512
)

// DefaultSetupTemplate 浏览器终端挂上来时自动下发的初始化脚本。
// {rows} / {cols} 会在下发前替换成当前终端行列。
const DefaultSetupTemplate = `export TERM=xterm-256color
export COLORTERM=truecolor
export LANG=C.UTF-8
export LC_ALL=C.UTF-8
export PAGER=less
export LESS=-R
export PS1='\[\e[01;32m\]\u@\h\[\e[00m\]:\[\e[01;34m\]\w\[\e[00m\]\$ '
stty rows {rows} cols {cols}
clear`

// wsUpgrader 回连终端 WebSocket 升级器
var wsUpgrader = websocket.Upgrader{
	CheckOrigin:     func(r *http.Request) bool { return true },
	ReadBufferSize:  8192,
	WriteBufferSize: 8192,
}

// EnvSetup 终端环境自动设置
type EnvSetup struct {
	Enabled  bool   `json:"enabled"`
	Template string `json:"template"`
}

// GitHubConfig GitHub 自动建仓参数
type GitHubConfig struct {
	Owner      string `json:"owner,omitempty"`      // 留空 = 本地 gh 登录账号
	Repo       string `json:"repo,omitempty"`       // 留空 = 随机名称
	Visibility string `json:"visibility,omitempty"` // public / private
	TagPrefix  string `json:"tag_prefix,omitempty"` // 默认 rsh-
	// AutoDelete 关闭全部网页终端后是否自动删除临时仓库。
	// 用指针是为了兼容旧配置：缺省视为开启。
	AutoDelete *bool `json:"auto_delete,omitempty"`
}

// Config 回连功能配置，持久化在 data/rsh.json
type Config struct {
	Hostname string `json:"hostname"`
	// AgentHost 脚本专用域名（默认 r18.51pwn.com）
	AgentHost       string       `json:"agent_host"`
	Bind            string       `json:"bind"`
	Port            int          `json:"port"`
	AutoStart       bool         `json:"auto_start"`
	CloudflaredPath string       `json:"cloudflared_path"`
	TunnelCommand   string       `json:"tunnel_command"`
	Exec            ExecConfig   `json:"exec"`
	Env             EnvSetup     `json:"env"`
	GitHub          GitHubConfig `json:"github"`

	// AutoTunnel 一键启动时是否由本程序拉起 cloudflared。
	// 命名隧道已在系统服务 / 别的容器里跑时关掉它，避免多起一条随机隧道。
	AutoTunnel *bool `json:"auto_tunnel,omitempty"`

	// 最近一次建仓结果（只读回显，不参与表单提交）
	LastRepo    string `json:"last_repo,omitempty"`
	LastRepoURL string `json:"last_repo_url,omitempty"`
	LastTag     string `json:"last_tag,omitempty"`
	// LastRepoOwned 标记 LastRepo 是否由本功能自动创建，只有 true 才允许自动删除，
	// 避免误删用户在配置里手填的既有仓库。
	LastRepoOwned bool `json:"last_repo_owned,omitempty"`
}

var (
	mu        sync.RWMutex
	cfg       Config
	cfgFile   string
	ln        net.Listener
	listening bool
	lastErr   string
	startedAt time.Time
	sessions  = map[string]*session{}
	order     []string
)

// session 一条回连的 TCP 连接
type session struct {
	id      string
	remote  string
	started time.Time
	conn    net.Conn

	wmu sync.Mutex

	mu          sync.Mutex
	hist        []byte
	subs        map[int]chan []byte
	nextSub     int
	tail        []byte
	initialized bool
	lastInput   time.Time

	closed    atomic.Bool
	closeOnce sync.Once
	bytesIn   int64
	bytesOut  int64
}

// SessionView 供 API / 前端使用
type SessionView struct {
	ID        string `json:"id"`
	Remote    string `json:"remote"`
	StartedAt string `json:"started_at"`
	BytesIn   int64  `json:"bytes_in"`
	BytesOut  int64  `json:"bytes_out"`
	Attached  bool   `json:"attached"`
	Closed    bool   `json:"closed"`
}

// Init 读取配置；文件不存在时写入默认配置。
// auto_start 为 true 时会立刻拉起监听。
func Init(path string) error {
	cfgFile = path
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	c := Config{}
	if data, err := os.ReadFile(path); err == nil && len(strings.TrimSpace(string(data))) > 0 {
		if err := json.Unmarshal(data, &c); err != nil {
			return fmt.Errorf("解析 %s: %w", path, err)
		}
	} else {
		c = Config{
			Hostname:        DefaultHostname,
			AgentHost:       DefaultAgentHost,
			Bind:            DefaultBind,
			Port:            DefaultPort,
			AutoStart:       true,
			CloudflaredPath: "cloudflared",
			TunnelCommand:   DefaultTunnelCommand,
			Env:             EnvSetup{Enabled: true, Template: DefaultSetupTemplate},
			GitHub:          GitHubConfig{Visibility: "public", TagPrefix: "rsh-"},
		}
	}
	normalize(&c)

	mu.Lock()
	// 重复初始化时先停掉旧监听
	oldLn := ln
	oldSessions := sessions
	ln = nil
	listening = false
	sessions = map[string]*session{}
	order = nil
	cfg = c
	mu.Unlock()
	if oldLn != nil {
		_ = oldLn.Close()
	}
	for _, s := range oldSessions {
		s.close()
	}

	if err := save(); err != nil {
		return err
	}
	if c.AutoStart {
		if err := Start(); err != nil {
			mu.Lock()
			lastErr = err.Error()
			mu.Unlock()
		}
	}
	return nil
}

// normalize 补齐默认值并校验关键字段
func normalize(c *Config) {
	if strings.TrimSpace(c.Hostname) == "" {
		c.Hostname = DefaultHostname
	}
	if strings.TrimSpace(c.AgentHost) == "" {
		c.AgentHost = DefaultAgentHost
	}
	if strings.TrimSpace(c.Bind) == "" {
		c.Bind = DefaultBind
	}
	if c.Port <= 0 || c.Port > 65535 {
		c.Port = DefaultPort
	}
	if strings.TrimSpace(c.CloudflaredPath) == "" {
		c.CloudflaredPath = "cloudflared"
	}
	if strings.TrimSpace(c.TunnelCommand) == "" {
		c.TunnelCommand = DefaultTunnelCommand
	}
	if c.Exec.Mode != ExecModeDocker {
		c.Exec.Mode = ExecModeLocal
	}
	if strings.TrimSpace(c.Exec.DockerPath) == "" {
		c.Exec.DockerPath = "docker"
	}
	c.Exec.Container = strings.TrimSpace(c.Exec.Container)
	c.Exec.DockerPath = strings.TrimSpace(c.Exec.DockerPath)
	if c.AutoTunnel == nil {
		def := true
		c.AutoTunnel = &def
	}
	if strings.TrimSpace(c.Env.Template) == "" {
		c.Env.Template = DefaultSetupTemplate
		c.Env.Enabled = true
	}
	if c.GitHub.Visibility != "private" {
		c.GitHub.Visibility = "public"
	}
	if strings.TrimSpace(c.GitHub.TagPrefix) == "" {
		c.GitHub.TagPrefix = "rsh-"
	}
	if c.GitHub.AutoDelete == nil {
		def := true
		c.GitHub.AutoDelete = &def
	}
	c.Hostname = strings.TrimSpace(c.Hostname)
	c.Bind = strings.TrimSpace(c.Bind)
}

func save() error {
	mu.RLock()
	c := cfg
	mu.RUnlock()
	out, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(cfgFile, out, 0o644)
}

// Config 返回配置副本
func ConfigCopy() Config {
	mu.RLock()
	defer mu.RUnlock()
	return cfg
}

func setConfig(c Config) {
	mu.Lock()
	cfg = c
	mu.Unlock()
}

// UpdateConfig 保存配置；监听地址/端口变化时自动重启监听
func UpdateConfig(in Config) error {
	if !hostnameRe.MatchString(strings.TrimSpace(in.Hostname)) {
		return fmt.Errorf("隧道主机名不合法")
	}
	if v := strings.TrimSpace(in.AgentHost); v != "" && !hostnameRe.MatchString(v) {
		return fmt.Errorf("脚本域名不合法")
	}
	if in.Port < 1 || in.Port > 65535 {
		return fmt.Errorf("监听端口必须在 1-65535")
	}
	if strings.TrimSpace(in.Bind) == "" {
		return fmt.Errorf("监听地址不能为空")
	}
	if !tagPrefixRe.MatchString(strings.TrimSpace(in.GitHub.TagPrefix)) {
		return fmt.Errorf("tag 前缀不合法（只允许字母数字 . _ -）")
	}
	if len(in.Env.Template) > 64*1024 {
		return fmt.Errorf("环境设置脚本过长")
	}
	if in.Exec.Mode == ExecModeDocker && strings.TrimSpace(in.Exec.Container) == "" {
		return fmt.Errorf("docker exec 模式需要填写外部容器名（留空请改回本机执行）")
	}
	normalize(&in)

	mu.Lock()
	old := cfg
	in.LastRepo = old.LastRepo
	in.LastRepoURL = old.LastRepoURL
	in.LastTag = old.LastTag
	in.LastRepoOwned = old.LastRepoOwned
	wasListening := listening
	c := in
	cfg = c
	mu.Unlock()
	if err := save(); err != nil {
		return err
	}
	if old.CloudflaredPath != c.CloudflaredPath || old.Exec != c.Exec {
		resetExecCache()
	}
	if wasListening && (old.Bind != c.Bind || old.Port != c.Port) {
		Stop()
		if err := Start(); err != nil {
			return fmt.Errorf("端口已改动，重启监听失败：%w", err)
		}
	}
	return nil
}

var hostnameRe = regexp.MustCompile(`^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$`)

// Start 启动 TCP 监听
func Start() error {
	mu.Lock()
	if listening {
		mu.Unlock()
		return nil
	}
	c := cfg
	addr := net.JoinHostPort(c.Bind, fmt.Sprintf("%d", c.Port))
	l, err := net.Listen("tcp", addr)
	if err != nil {
		lastErr = err.Error()
		mu.Unlock()
		return err
	}
	ln = l
	listening = true
	lastErr = ""
	startedAt = time.Now()
	mu.Unlock()

	go acceptLoop(l)
	return nil
}

// Stop 停止监听并断开会话
func Stop() {
	mu.Lock()
	l := ln
	ln = nil
	listening = false
	all := make([]*session, 0, len(sessions))
	for _, s := range sessions {
		all = append(all, s)
	}
	mu.Unlock()
	if l != nil {
		_ = l.Close()
	}
	for _, s := range all {
		s.close()
	}
}

// Address 当前监听地址（未监听时为空）
func Address() string {
	mu.RLock()
	defer mu.RUnlock()
	if ln == nil {
		return ""
	}
	return ln.Addr().String()
}

// Running 是否处于监听状态
func Running() bool {
	mu.RLock()
	defer mu.RUnlock()
	return listening
}

// ListenError 最近一次监听错误
func ListenError() string {
	mu.RLock()
	defer mu.RUnlock()
	return lastErr
}

// StartedAt 监听启动时间
func StartedAt() time.Time {
	mu.RLock()
	defer mu.RUnlock()
	return startedAt
}

func acceptLoop(l net.Listener) {
	for {
		conn, err := l.Accept()
		if err != nil {
			return
		}
		go handleConn(conn)
	}
}

func handleConn(conn net.Conn) {
	mu.Lock()
	if !listening {
		mu.Unlock()
		_ = conn.Close()
		return
	}
	active := 0
	for _, s := range sessions {
		if !s.closed.Load() {
			active++
		}
	}
	if active >= maxSessions {
		mu.Unlock()
		_, _ = conn.Write([]byte("too many sessions\r\n"))
		_ = conn.Close()
		return
	}
	s := &session{
		id:      uuid.New().String(),
		remote:  conn.RemoteAddr().String(),
		started: time.Now(),
		conn:    conn,
		hist:    make([]byte, 0, 4096),
		subs:    map[int]chan []byte{},
	}
	sessions[s.id] = s
	order = append(order, s.id)
	// 会话过多时淘汰最旧的已结束会话
	if len(order) > maxSessions {
		for _, id := range order {
			if old, ok := sessions[id]; ok && old.closed.Load() {
				delete(sessions, id)
				if len(sessions) <= maxSessions {
					break
				}
			}
		}
		kept := order[:0]
		for _, id := range order {
			if _, ok := sessions[id]; ok {
				kept = append(kept, id)
			}
		}
		order = kept
	}
	mu.Unlock()

	s.serve()
}

// serve 读对端输出并回放给所有挂载的浏览器终端
func (s *session) serve() {
	defer func() {
		if v := recover(); v != nil {
			// 单个会话异常不能拖垮监听
			_ = v
		}
		s.close()
	}()
	buf := make([]byte, 16*1024)
	for {
		n, err := s.conn.Read(buf)
		if n > 0 {
			s.onData(buf[:n])
		}
		if err != nil {
			if err != io.EOF {
				// 连接被重置等同样按结束处理
				_ = err
			}
			return
		}
	}
}

func (s *session) onData(b []byte) {
	atomic.AddInt64(&s.bytesIn, int64(len(b)))
	s.mu.Lock()
	s.hist = append(s.hist, b...)
	if len(s.hist) > maxHistoryBytes {
		s.hist = append([]byte(nil), s.hist[len(s.hist)-maxHistoryBytes:]...)
	}
	s.tail = append(s.tail, b...)
	if len(s.tail) > maxTailBytes {
		s.tail = append([]byte(nil), s.tail[len(s.tail)-maxTailBytes:]...)
	}
	for _, ch := range s.subs {
		select {
		case ch <- b:
		default:
			// 终端卡住时丢掉最旧的一帧，避免拖死回连端
			select {
			case <-ch:
			default:
			}
			select {
			case ch <- b:
			default:
			}
		}
	}
	s.mu.Unlock()
}

func (s *session) send(b []byte) (int, error) {
	if len(b) == 0 || s.closed.Load() {
		return 0, nil
	}
	s.wmu.Lock()
	defer s.wmu.Unlock()
	n, err := s.conn.Write(b)
	if n > 0 {
		atomic.AddInt64(&s.bytesOut, int64(n))
	}
	return n, err
}

func (s *session) close() {
	s.closeOnce.Do(func() {
		s.closed.Store(true)
		_ = s.conn.Close()
		s.mu.Lock()
		for id, ch := range s.subs {
			close(ch)
			delete(s.subs, id)
		}
		s.mu.Unlock()
		// 连接关闭 10 秒后彻底移除：列表、历史输出、尾部缓冲都不保留
		time.AfterFunc(10*time.Second, func() {
			mu.Lock()
			if cur, ok := sessions[s.id]; ok && cur == s {
				delete(sessions, s.id)
				kept := order[:0]
				for _, id := range order {
					if id != s.id {
						kept = append(kept, id)
					}
				}
				order = kept
			}
			mu.Unlock()
			s.mu.Lock()
			s.hist = nil
			s.tail = nil
			s.mu.Unlock()
		})
	})
}

// Input 浏览器键入的原始字节写回 shell
func (s *session) Input(b []byte) {
	s.mu.Lock()
	s.lastInput = time.Now()
	s.mu.Unlock()
	_, _ = s.send(b)
}

// Exec 下发一条命令（自动补换行）
func (s *session) Exec(cmd string) error {
	if s.closed.Load() {
		return fmt.Errorf("会话已关闭")
	}
	_, err := s.send([]byte(strings.TrimRight(cmd, "\r\n") + "\n"))
	return err
}

// Attach 把浏览器终端挂到会话上：先回放历史输出，再持续推送新数据。
// 第一次挂上来时自动下发环境设置（TERM/PS1/stty）。
func (s *session) Attach(cols, rows int) (<-chan []byte, func()) {
	if cols <= 0 || rows <= 0 {
		cols, rows = 120, 40
	}
	s.mu.Lock()
	id := s.nextSub
	s.nextSub++
	ch := make(chan []byte, 512)
	if len(s.hist) > 0 {
		ch <- append([]byte(nil), s.hist...)
	}
	if s.closed.Load() {
		close(ch)
		s.mu.Unlock()
		return ch, func() {}
	}
	s.subs[id] = ch
	needSetup := !s.initialized
	if needSetup {
		s.initialized = true
	}
	s.mu.Unlock()

	if needSetup {
		s.applySetup(cols, rows)
	}

	return ch, func() {
		s.mu.Lock()
		if c, ok := s.subs[id]; ok {
			delete(s.subs, id)
			close(c)
		}
		s.mu.Unlock()
	}
}

// applySetup 下发初始化脚本（TERM / PS1 / stty / clear）
func (s *session) applySetup(cols, rows int) {
	env := ConfigCopy().Env
	if !env.Enabled {
		return
	}
	script := strings.ReplaceAll(env.Template, "{cols}", fmt.Sprintf("%d", cols))
	script = strings.ReplaceAll(script, "{rows}", fmt.Sprintf("%d", rows))
	script = strings.TrimRight(script, "\r\n") + "\n"
	_, _ = s.send([]byte(script))
}

var ansiRe = regexp.MustCompile(`\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07]*\x07`)

// promptLike 判断输出末尾是不是 shell 提示符，只有停在提示符时才补发 stty，
// 避免把「stty rows ...」打进正在运行的 vi / top 里。
func promptLike(tail []byte) bool {
	if len(tail) == 0 {
		return false
	}
	s := ansiRe.ReplaceAllString(string(tail), "")
	s = strings.TrimRight(s, " \t\r\n")
	if s == "" {
		return false
	}
	switch s[len(s)-1] {
	case '$', '#', '%', '>':
		return true
	}
	return false
}

// Resize 浏览器终端尺寸变化：空闲且停在提示符时补发 stty
func (s *session) Resize(cols, rows int) {
	if cols <= 0 || rows <= 0 {
		return
	}
	s.mu.Lock()
	idle := time.Since(s.lastInput) > 1200*time.Millisecond
	ready := s.initialized && idle && promptLike(s.tail)
	s.mu.Unlock()
	if !ready {
		return
	}
	_, _ = s.send([]byte(fmt.Sprintf("stty rows %d cols %d\n", rows, cols)))
}

// ForceResize 用户点「适配尺寸」时强制执行
func (s *session) ForceResize(cols, rows int) {
	if cols <= 0 || rows <= 0 {
		return
	}
	_, _ = s.send([]byte(fmt.Sprintf("stty rows %d cols %d\n", rows, cols)))
}

// ListSessions 全部会话（按开始时间倒序）
func ListSessions() []SessionView {
	mu.RLock()
	list := make([]*session, 0, len(sessions))
	for _, s := range sessions {
		list = append(list, s)
	}
	mu.RUnlock()
	out := make([]SessionView, 0, len(list))
	for _, s := range list {
		out = append(out, s.view())
	}
	sort.Slice(out, func(i, j int) bool { return out[i].StartedAt > out[j].StartedAt })
	return out
}

// CountSessions 返回会话总数与活跃数
func CountSessions() (total, active int) {
	mu.RLock()
	defer mu.RUnlock()
	for _, s := range sessions {
		total++
		if !s.closed.Load() {
			active++
		}
	}
	return
}

func (s *session) view() SessionView {
	return SessionView{
		ID:        s.id,
		Remote:    s.remote,
		StartedAt: s.started.Format("2006-01-02 15:04:05"),
		BytesIn:   atomic.LoadInt64(&s.bytesIn),
		BytesOut:  atomic.LoadInt64(&s.bytesOut),
		Attached:  s.attached(),
		Closed:    s.closed.Load(),
	}
}

func (s *session) attached() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.subs) > 0
}

func getSession(id string) *session {
	mu.RLock()
	defer mu.RUnlock()
	return sessions[id]
}

// closeAllSessions 断开全部回连（保留监听），返回断开的数量
func closeAllSessions() int {
	mu.RLock()
	all := make([]*session, 0, len(sessions))
	for _, s := range sessions {
		all = append(all, s)
	}
	mu.RUnlock()
	for _, s := range all {
		s.close()
	}
	return len(all)
}

// KillSession 主动断开某条回连
func KillSession(id string) error {
	s := getSession(id)
	if s == nil {
		return fmt.Errorf("会话不存在")
	}
	s.close()
	return nil
}

// ------------------------------------------------------------------
// HTTP / WebSocket 接口
// ------------------------------------------------------------------

// Register 挂载回连 Shell 相关路由；wsRoutes 是已带鉴权的 /ws 分组
func Register(api *gin.RouterGroup, wsRoutes gin.IRoutes) {
	g := api.Group("/rsh")
	{
		g.GET("/status", StatusAPI)
		g.PUT("/config", UpdateConfigAPI)
		g.POST("/listen/start", StartListenAPI)
		g.POST("/listen/stop", StopListenAPI)
		g.GET("/sessions", ListSessionsAPI)
		g.DELETE("/sessions/:id", KillSessionAPI)
		g.POST("/sessions/:id/exec", ExecAPI)
		g.POST("/tunnel/start", StartTunnelAPI)
		g.POST("/tunnel/stop", StopTunnelAPI)
		g.POST("/oneclick", OneClickAPI)
		g.POST("/job/clear", ClearJobAPI)
		g.POST("/stop", StopAllAPI)
		g.POST("/github/create", CreateRepoAPI)
		g.DELETE("/github/repo", DeleteRepoAPI)
	}
	wsRoutes.GET("/rsh/:id", HandleWS)
}

// AgentHost 脚本专用域名（Host 命中时任何路径都返回一键回连脚本）
func AgentHost() string {
	return strings.TrimSpace(ConfigCopy().AgentHost)
}

// StatusAPI 返回配置 + 运行状态 + 隧道 / GitHub 状态
func StatusAPI(c *gin.Context) {
	total, active := CountSessions()
	addr := Address()
	since := ""
	if t := StartedAt(); !t.IsZero() {
		since = t.Format("2006-01-02 15:04:05")
	}
	c.JSON(http.StatusOK, gin.H{
		"config":       ConfigCopy(),
		"listening":    Running(),
		"address":      addr,
		"listen_error": ListenError(),
		"started_at":   since,
		"sessions":     total,
		"active":       active,
		"tunnel":       TunnelStatus(),
		"exec":         currentExecStatus(),
		"job":          JobStatus(),
		"github":       GitHubStatus(),
		"defaults": gin.H{
			"hostname":       DefaultHostname,
			"agent_host":     DefaultAgentHost,
			"bind":           DefaultBind,
			"port":           DefaultPort,
			"tunnel_command": DefaultTunnelCommand,
			"setup_template": DefaultSetupTemplate,
		},
	})
}

// UpdateConfigAPI 保存配置
func UpdateConfigAPI(c *gin.Context) {
	var in Config
	if err := c.ShouldBindJSON(&in); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	if err := UpdateConfig(in); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	total, active := CountSessions()
	c.JSON(http.StatusOK, gin.H{
		"config":    ConfigCopy(),
		"listening": Running(),
		"address":   Address(),
		"sessions":  total,
		"active":    active,
	})
}

// StartListenAPI 启动本地监听
func StartListenAPI(c *gin.Context) {
	if err := Start(); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"status": "ok", "address": Address()})
}

// StopListenAPI 停止本地监听
func StopListenAPI(c *gin.Context) {
	Stop()
	c.JSON(http.StatusOK, gin.H{"status": "ok"})
}

// ListSessionsAPI 会话列表
func ListSessionsAPI(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{"sessions": ListSessions()})
}

// KillSessionAPI 断开某个会话
func KillSessionAPI(c *gin.Context) {
	if err := KillSession(c.Param("id")); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"status": "ok"})
}

// ExecAPI 在会话里下发命令
func ExecAPI(c *gin.Context) {
	var req struct {
		Cmd string `json:"cmd"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.Cmd) == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "cmd 不能为空"})
		return
	}
	s := getSession(c.Param("id"))
	if s == nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "会话不存在"})
		return
	}
	if err := s.Exec(req.Cmd); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"status": "ok"})
}

// HandleWS 把浏览器 xterm 挂到回连会话上。
// 文本帧是控制消息（{"rcm":"resize",...}），二进制帧是键盘输入。
func HandleWS(c *gin.Context) {
	s := getSession(c.Param("id"))
	if s == nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "会话不存在"})
		return
	}
	ws, err := wsUpgrader.Upgrade(c.Writer, c.Request, nil)
	if err != nil {
		return
	}
	cols := atoiDefault(c.Query("cols"), 120)
	rows := atoiDefault(c.Query("rows"), 40)
	ch, detach := s.Attach(cols, rows)
	defer detach()
	defer ws.Close()

	go func() {
		for b := range ch {
			if err := ws.WriteMessage(websocket.BinaryMessage, b); err != nil {
				_ = ws.Close()
				return
			}
		}
		_ = ws.WriteMessage(websocket.BinaryMessage, []byte("\r\n\x1b[31m[回连已断开]\x1b[0m\r\n"))
		_ = ws.Close()
	}()

	for {
		mt, data, err := ws.ReadMessage()
		if err != nil {
			return
		}
		if mt == websocket.BinaryMessage {
			s.Input(data)
			continue
		}
		var ctrl struct {
			RCM  string `json:"rcm"`
			Cols int    `json:"cols"`
			Rows int    `json:"rows"`
			Kind string `json:"t"`
		}
		if err := json.Unmarshal(data, &ctrl); err == nil && ctrl.RCM == "resize" {
			if ctrl.Kind == "force" {
				s.ForceResize(ctrl.Cols, ctrl.Rows)
			} else {
				s.Resize(ctrl.Cols, ctrl.Rows)
			}
		}
	}
}

func atoiDefault(s string, def int) int {
	if s == "" {
		return def
	}
	var n int
	if _, err := fmt.Sscanf(s, "%d", &n); err != nil || n <= 0 {
		return def
	}
	return n
}

func randHex(n int) string {
	b := make([]byte, (n+1)/2)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(b)[:n]
}

// findBinary 先查 PATH，再兜底常见安装目录。
// 桌面模式双击启动时 PATH 往往只有 /usr/bin:/bin，gh / cloudflared 会找不到。
func findBinary(name string, extra ...string) string {
	if p, err := exec.LookPath(name); err == nil {
		return p
	}
	for _, p := range extra {
		if st, err := os.Stat(p); err == nil && !st.IsDir() {
			return p
		}
	}
	return ""
}
