package rsh

import (
	"encoding/json"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"gopkg.in/yaml.v3"
)

func freePort(t *testing.T) int {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	port := l.Addr().(*net.TCPAddr).Port
	_ = l.Close()
	return port
}

func initTest(t *testing.T, env EnvSetup) string {
	t.Helper()
	dir := t.TempDir()
	path := filepath.Join(dir, "rsh.json")
	c := Config{
		Hostname:        "rsh.example.com",
		Bind:            "127.0.0.1",
		Port:            freePort(t),
		AutoStart:       true,
		CloudflaredPath: "cloudflared",
		TunnelCommand:   "cloudflared tunnel --url tcp://127.0.0.1:4433",
		Env:             env,
		GitHub:          GitHubConfig{Visibility: "public", TagPrefix: "rsh-"},
	}
	data, _ := json.Marshal(c)
	if err := os.WriteFile(path, data, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := Init(path); err != nil {
		t.Fatalf("init: %v", err)
	}
	t.Cleanup(Stop)
	return path
}

func waitSession(t *testing.T, timeout time.Duration) *session {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		mu.RLock()
		for _, s := range sessions {
			mu.RUnlock()
			return s
		}
		mu.RUnlock()
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("没有收到回连会话")
	return nil
}

// 回连后浏览器挂上来时，应自动下发带当前行列的 stty 与 clear
func TestAttachSendsSetup(t *testing.T) {
	initTest(t, EnvSetup{Enabled: true, Template: "export TERM=xterm-256color\nstty rows {rows} cols {cols}\nclear"})
	addr := Address()
	if addr == "" {
		t.Fatal("监听地址为空")
	}
	conn, err := net.Dial("tcp", addr)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close()

	s := waitSession(t, time.Second)
	_, detach := s.Attach(100, 30)
	defer detach()

	// 初始化脚本是写给回连端的 stdin，由远端 shell 执行/回显
	_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	buf := make([]byte, 4096)
	var got strings.Builder
	for {
		n, err := conn.Read(buf)
		if n > 0 {
			got.Write(buf[:n])
			if strings.Contains(got.String(), "stty rows 30 cols 100") &&
				strings.Contains(got.String(), "TERM=xterm-256color") {
				return
			}
		}
		if err != nil {
			t.Fatalf("没有收到初始化脚本，已收到：%q（%v）", got.String(), err)
		}
	}
}

// 浏览器输入应原样写回回连的 shell
func TestInputReachesRemote(t *testing.T) {
	initTest(t, EnvSetup{Enabled: false})
	conn, err := net.Dial("tcp", Address())
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close()
	s := waitSession(t, time.Second)
	s.Input([]byte("echo hello\n"))

	_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	buf := make([]byte, 64)
	n, err := conn.Read(buf)
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if string(buf[:n]) != "echo hello\n" {
		t.Fatalf("收到 %q", string(buf[:n]))
	}
}

// 只有停在提示符时才允许补发 stty，避免打进 vi
func TestPromptLike(t *testing.T) {
	cases := []struct {
		in   string
		want bool
	}{
		{"root@host:/tmp# ", true},
		{"user@host:~$ ", true},
		{"\x1b[01;32muser@host\x1b[00m:~$ ", true},
		{"-- INSERT --", false},
		{"", false},
		{"total 4\n-rw-r--r-- 1 root root 12", false},
	}
	for _, c := range cases {
		if got := promptLike([]byte(c.in)); got != c.want {
			t.Fatalf("promptLike(%q)=%v，期望 %v", c.in, got, c.want)
		}
	}
}

// 配置未提供时补默认值，并拒绝非法主机名/端口
func TestConfigNormalizeAndValidate(t *testing.T) {
	initTest(t, EnvSetup{})
	c := ConfigCopy()
	if c.Hostname != "rsh.example.com" || c.Env.Template == "" || !c.Env.Enabled {
		t.Fatalf("默认配置未补齐：%+v", c)
	}
	bad := c
	bad.Hostname = "bad host; rm -rf /"
	if err := UpdateConfig(bad); err == nil {
		t.Fatal("非法主机名应被拒绝")
	}
	bad = c
	bad.Port = 70000
	if err := UpdateConfig(bad); err == nil {
		t.Fatal("非法端口应被拒绝")
	}
}

// 生成的工作流只含域名/端口与可选 Secrets 引用，不能出现凭据
func TestWorkflowTemplate(t *testing.T) {
	wf := fmt.Sprintf(workflowTemplate, "rsh-*", "rsh.51pwn.com", 4433)
	for _, want := range []string{"tags:", "rsh-*", `RSH_HOST: "rsh.51pwn.com"`, `RSH_PORT: "4433"`, "secrets.CF_ACCESS_CLIENT_ID", "rsh_agent.py"} {
		if !strings.Contains(wf, want) {
			t.Fatalf("工作流缺少 %q", want)
		}
	}
	for _, bad := range []string{"credentials-file", "TunnelID", "token:"} {
		if strings.Contains(wf, bad) {
			t.Fatalf("工作流不应包含敏感内容 %q", bad)
		}
	}
	if !strings.Contains(agentScript, "pty.fork") || !strings.Contains(agentScript, "xterm-256color") {
		t.Fatal("pty 脚本缺少 pty / TERM 设置")
	}
}

// 生成的工作流必须是合法 YAML，且 tag 触发规则可配置
func TestWorkflowYAMLParses(t *testing.T) {
	wf := fmt.Sprintf(workflowTemplate, "rsh-*", "rsh.example.com", 4433)
	var doc map[string]any
	if err := yaml.Unmarshal([]byte(wf), &doc); err != nil {
		t.Fatalf("工作流不是合法 YAML：%v", err)
	}
	on, ok := doc["on"].(map[string]any)
	if !ok {
		t.Fatalf("缺少 on 触发配置：%#v", doc["on"])
	}
	push, ok := on["push"].(map[string]any)
	if !ok {
		t.Fatalf("缺少 push 触发：%#v", on)
	}
	if !strings.Contains(fmt.Sprint(push["tags"]), "rsh-*") {
		t.Fatalf("tag 触发规则错误：%#v", push["tags"])
	}
	if _, ok := doc["jobs"].(map[string]any); !ok {
		t.Fatal("缺少 jobs")
	}
}

// pty 回连脚本必须能被 CPython 编译
func TestAgentScriptCompiles(t *testing.T) {
	py, err := exec.LookPath("python3")
	if err != nil {
		t.Skip("未安装 python3")
	}
	path := filepath.Join(t.TempDir(), "rsh_agent.py")
	if err := os.WriteFile(path, []byte(agentScript), 0o644); err != nil {
		t.Fatal(err)
	}
	if out, err := exec.Command(py, "-m", "py_compile", path).CombinedOutput(); err != nil {
		t.Fatalf("agent 脚本语法错误：%v\n%s", err, out)
	}
}
