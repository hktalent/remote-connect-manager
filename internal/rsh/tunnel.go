package rsh

import (
	"context"
	"fmt"
	"net/http"
	"os/exec"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

// TunnelInfo cloudflared 进程信息
type TunnelInfo struct {
	Available bool   `json:"available"`
	Path      string `json:"path,omitempty"`
	Version   string `json:"version,omitempty"`
	Running   bool   `json:"running"`
	PID       int    `json:"pid,omitempty"`
	Command   string `json:"command"`
	Where     string `json:"where,omitempty"`
	StartedAt string `json:"started_at,omitempty"`
	Log       string `json:"log,omitempty"`
	Error     string `json:"error,omitempty"`
}

// ringLog 保留最近一段 cloudflared 输出，供界面查看
type ringLog struct {
	mu  sync.Mutex
	buf []byte
	max int
}

func (r *ringLog) Write(p []byte) (int, error) {
	r.mu.Lock()
	r.buf = append(r.buf, p...)
	if len(r.buf) > r.max {
		r.buf = append([]byte(nil), r.buf[len(r.buf)-r.max:]...)
	}
	r.mu.Unlock()
	return len(p), nil
}

func (r *ringLog) String() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	s := string(r.buf)
	if len(s) > 4000 {
		s = s[len(s)-4000:]
	}
	return s
}

var (
	tunnelMu        sync.Mutex
	tunnelCmd       *exec.Cmd
	tunnelLog       = &ringLog{max: 32 * 1024}
	tunnelStarted   time.Time
	tunnelLastError string
)

// detectCloudflared 检查 cloudflared 是否可用（版本号缓存 60 秒）。
// docker 模式下在外部容器里执行，返回的路径会带上容器名前缀仅供展示。
var (
	cfMu      sync.Mutex
	cfChecked time.Time
	cfPath    string
	cfVersion string
)

func detectCloudflared() (path, version string) {
	cfMu.Lock()
	defer cfMu.Unlock()
	if time.Since(cfChecked) < time.Minute {
		return cfPath, cfVersion
	}
	cfChecked = time.Now()
	cfPath, cfVersion = "", ""
	e := currentExecutor()
	bin, err := e.cloudflaredBin()
	if err != nil {
		return "", ""
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	// 只有命令本身成功才算可用，否则 docker / sh 的错误文本会被误当成版本号
	out, err := e.run(ctx, bin, nil, "--version")
	if err != nil {
		return "", ""
	}
	cfVersion = strings.TrimSpace(out)
	if cfVersion == "" {
		return "", ""
	}
	if e.mode == ExecModeDocker {
		cfPath = e.Label() + ":" + bin
	} else {
		cfPath = bin
	}
	return cfPath, cfVersion
}

// TunnelStatus 当前 cloudflared 进程状态
func TunnelStatus() TunnelInfo {
	path, version := detectCloudflared()
	e := currentExecutor()
	tunnelMu.Lock()
	defer tunnelMu.Unlock()
	info := TunnelInfo{
		Available: path != "",
		Path:      path,
		Version:   version,
		Command:   ConfigCopy().TunnelCommand,
		Where:     e.Label(),
		Log:       tunnelLog.String(),
		Error:     tunnelLastError,
	}
	if tunnelCmd != nil && tunnelCmd.Process != nil {
		info.Running = true
		info.PID = tunnelCmd.Process.Pid
		info.StartedAt = tunnelStarted.Format("2006-01-02 15:04:05")
	}
	return info
}

// StartTunnel 拉起 cloudflared：本机模式直接启动，docker 模式在外部容器里启动。
// 命名隧道已在别处运行时不需要点这个按钮，只要启动本地监听即可。
func StartTunnel() error {
	c := ConfigCopy()
	e := currentExecutor()
	if _, err := e.cloudflaredBin(); err != nil {
		return err
	}
	cmdline := strings.TrimSpace(c.TunnelCommand)
	if cmdline == "" {
		return fmt.Errorf("启动命令为空")
	}
	tunnelMu.Lock()
	if tunnelCmd != nil {
		tunnelMu.Unlock()
		return fmt.Errorf("cloudflared 已在运行")
	}
	cmd, err := e.shellCommand(cmdline)
	if err != nil {
		tunnelMu.Unlock()
		return err
	}
	cmd.Stdout = tunnelLog
	cmd.Stderr = tunnelLog
	if err := cmd.Start(); err != nil {
		tunnelLastError = err.Error()
		tunnelMu.Unlock()
		return err
	}
	tunnelCmd = cmd
	tunnelStarted = time.Now()
	tunnelLastError = ""
	tunnelMu.Unlock()

	go func() {
		err := cmd.Wait()
		tunnelMu.Lock()
		if tunnelCmd == cmd {
			tunnelCmd = nil
		}
		if err != nil {
			tunnelLastError = "cloudflared 已退出：" + err.Error()
		} else {
			tunnelLastError = "cloudflared 已退出"
		}
		tunnelMu.Unlock()
		if err != nil {
			_, _ = tunnelLog.Write([]byte("\n[cloudflared exited] " + err.Error() + "\n"))
		}
	}()
	return nil
}

// tunnelRunning 是否已有本程序拉起的 cloudflared
func tunnelRunning() bool {
	tunnelMu.Lock()
	defer tunnelMu.Unlock()
	return tunnelCmd != nil
}

// StopTunnel 停止本程序拉起的 cloudflared（不影响外部自行运行的隧道）
func StopTunnel() {
	tunnelMu.Lock()
	cmd := tunnelCmd
	tunnelCmd = nil
	tunnelMu.Unlock()
	if cmd != nil && cmd.Process != nil {
		_ = cmd.Process.Kill()
		// docker exec 模式下容器内进程不会跟着退出，需要单独结束
		currentExecutor().stopShell(strings.TrimSpace(ConfigCopy().TunnelCommand))
	}
}

// StartTunnelAPI 启动隧道
func StartTunnelAPI(c *gin.Context) {
	if err := StartTunnel(); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"status": "ok", "tunnel": TunnelStatus()})
}

// StopTunnelAPI 停止隧道
func StopTunnelAPI(c *gin.Context) {
	StopTunnel()
	c.JSON(http.StatusOK, gin.H{"status": "ok", "tunnel": TunnelStatus()})
}
