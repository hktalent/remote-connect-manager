package scripts

import (
	"os/exec"
	"strings"
	"testing"

	"golang.org/x/crypto/ssh"
	"remote-connect-manager/internal/config"
	"remote-connect-manager/internal/testutil"
)

// execWithStdin 把 session 通道接到本机 sh -s 上，
// 模拟真实 sshd 执行 `sh -s -- arg` 并把 stdin 喂给脚本
func execWithStdin(ch ssh.Channel, reqs <-chan *ssh.Request) {
	for req := range reqs {
		switch req.Type {
		case "exec":
			var p struct{ Cmd string }
			if err := ssh.Unmarshal(req.Payload, &p); err != nil {
				req.Reply(false, nil)
				return
			}
			req.Reply(true, nil)
			// 真实 sshd 是把整条命令交给登录 shell 执行（sh -c），
			// 这样命令里的引号才会按 POSIX 规则生效
			cmd := exec.Command("/bin/sh", "-c", p.Cmd)
			cmd.Stdin = ch
			cmd.Stdout = ch
			cmd.Stderr = ch.Stderr()
			code := 0
			if err := cmd.Run(); err != nil {
				code = 1
			}
			ch.SendRequest("exit-status", false, ssh.Marshal(struct{ Status uint32 }{uint32(code)}))
			ch.CloseWrite()
			ch.Close()
			return
		case "pty-req", "env", "window-change":
			req.Reply(true, nil)
		default:
			req.Reply(false, nil)
		}
	}
}

// 端到端：脚本内容经 stdin 推到远端 sh，输出与位置参数都要正确回传
func TestRunOverSSH(t *testing.T) {
	srv := testutil.StartSSH(t, execWithStdin)
	connID := testutil.RegisterConnection(t, srv)

	conn, err := config.GetConnectionByID(testutil.TestWorkspace, connID)
	if err != nil {
		t.Fatalf("get connection: %v", err)
	}

	s := Script{
		ID:      "t1",
		Name:    "echo test",
		Shell:   "sh",
		Timeout: 10,
		Body:    "echo host=$(hostname | cut -c1-4)\necho arg1=$1\nfor i in 1 2 3; do echo line$i; done\n",
	}
	res, err := Run(conn, s, "/var/www")
	if err != nil {
		t.Fatalf("run: %v", err)
	}
	out := res.Output
	for _, want := range []string{"arg1=/var/www", "line1", "line2", "line3"} {
		if !strings.Contains(out, want) {
			t.Fatalf("output missing %q:\n%s", want, out)
		}
	}
	if res.ExitCode != 0 {
		t.Fatalf("exit code = %d, output:\n%s", res.ExitCode, out)
	}
	if res.Duration == "" {
		t.Fatal("duration empty")
	}
}

// 带空格的位置参数不能被拆开
func TestRunArgWithSpaces(t *testing.T) {
	srv := testutil.StartSSH(t, execWithStdin)
	connID := testutil.RegisterConnection(t, srv)
	conn, err := config.GetConnectionByID(testutil.TestWorkspace, connID)
	if err != nil {
		t.Fatalf("get connection: %v", err)
	}
	s := Script{Name: "args", Shell: "sh", Timeout: 10, Body: "echo \"[$1]\"\n"}
	res, err := Run(conn, s, "/data/my site/web")
	if err != nil {
		t.Fatalf("run: %v", err)
	}
	if !strings.Contains(res.Output, "[/data/my site/web]") {
		t.Fatalf("arg was split: %q", res.Output)
	}
}

// 非 SSH 类型必须被拒绝，避免拿 VNC/RDP 连接去跑脚本
func TestRunRejectsNonSSH(t *testing.T) {
	conn := &config.Connection{ID: "x", Type: "rdp", Host: "127.0.0.1", Port: 3389}
	if _, err := Run(conn, Script{Name: "n", Body: "echo hi"}, ""); err == nil {
		t.Fatal("expected error for non-ssh connection")
	}
}

// 内置脚本必须能通过 shell 语法检查（sh -n）
func TestBuiltinScriptsSyntax(t *testing.T) {
	for _, s := range builtins() {
		if s.Shell != "sh" {
			continue
		}
		cmd := exec.Command("sh", "-n")
		cmd.Stdin = strings.NewReader(s.Body)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("%s syntax error: %v\n%s", s.ID, err, out)
		}
	}
}

// 存储层：新建 / 更新 / 删除 / 内置不可删
func TestStoreCRUD(t *testing.T) {
	if err := Init(t.TempDir()); err != nil {
		t.Fatalf("init: %v", err)
	}
	ws := "ws-crud"
	if n := len(List(ws)); n != len(builtins()) {
		t.Fatalf("expected %d builtins, got %d", len(builtins()), n)
	}
	s, err := Upsert(ws, Script{Name: "自定义", Body: "echo hi", Shell: "sh"})
	if err != nil {
		t.Fatalf("upsert: %v", err)
	}
	if s.ID == "" {
		t.Fatal("id not assigned")
	}
	s.Body = "echo changed"
	if _, err := Upsert(ws, s); err != nil {
		t.Fatalf("update: %v", err)
	}
	got, ok := Get(ws, s.ID)
	if !ok || got.Body != "echo changed" {
		t.Fatalf("update not persisted: %+v", got)
	}
	if err := Delete(ws, s.ID); err != nil {
		t.Fatalf("delete: %v", err)
	}
	if _, ok := Get(ws, s.ID); ok {
		t.Fatal("script still present after delete")
	}
	if err := Delete(ws, "webshell-hunt"); err == nil {
		t.Fatal("builtin should not be deletable")
	}
	// 非法解释器要被拒
	if _, err := Upsert(ws, Script{Name: "bad", Body: "x", Shell: "ruby"}); err == nil {
		t.Fatal("expected error for unsupported shell")
	}
	// 另一个工作区看不到别人的自定义脚本
	if _, ok := Get("ws-other", s.ID); ok {
		t.Fatal("script leaked across workspaces")
	}
}
