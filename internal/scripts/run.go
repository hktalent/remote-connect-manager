package scripts

import (
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
	"remote-connect-manager/internal/config"
	sshx "remote-connect-manager/internal/ssh"
)

// capBuffer 限长缓冲，防止脚本刷爆内存 / 浏览器
type capBuffer struct {
	mu      sync.Mutex
	buf     []byte
	limit   int
	dropped bool
}

func (b *capBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	room := b.limit - len(b.buf)
	if room <= 0 {
		b.dropped = true
		return len(p), nil
	}
	if len(p) > room {
		b.buf = append(b.buf, p[:room]...)
		b.dropped = true
		return len(p), nil
	}
	b.buf = append(b.buf, p...)
	return len(p), nil
}

func (b *capBuffer) appendString(s string) {
	b.Write([]byte(s))
}

func (b *capBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	s := string(b.buf)
	if b.dropped {
		s += "\n[输出超过上限，已截断...]"
	}
	return s
}

// RunResult 一次执行的结果
type RunResult struct {
	Output    string `json:"output"`
	ExitCode  int    `json:"exit_code"`
	Duration  string `json:"duration"`
	Truncated bool   `json:"truncated"`
}

// Run 在指定连接上执行脚本：脚本体从 stdin 喂给解释器，
// 参数作为位置参数传入（sh 里对应 $1），全程只读。
func Run(conn *config.Connection, s Script, arg string) (*RunResult, error) {
	if conn == nil {
		return nil, fmt.Errorf("连接不存在")
	}
	if conn.Type != "ssh" {
		return nil, fmt.Errorf("只支持在 SSH 连接上执行脚本")
	}
	shell := s.Shell
	if shell == "" {
		shell = "sh"
	}
	timeout := s.Timeout
	if timeout <= 0 {
		timeout = DefaultTimeout
	}

	client, err := sshx.Dial(conn)
	if err != nil {
		return nil, fmt.Errorf("连接 %s 失败：%w", conn.Host, err)
	}
	defer client.Close()

	sess, err := client.NewSession()
	if err != nil {
		return nil, fmt.Errorf("创建会话失败：%w", err)
	}
	defer sess.Close()

	// 位置参数：sh/bash 用 `-s`，python/perl 用 `-`
	var cmdArgs []string
	switch shell {
	case "python3", "perl":
		cmdArgs = []string{"-"}
	default:
		cmdArgs = []string{"-s"}
	}
	if strings.TrimSpace(arg) != "" {
		// sh/bash 需要 -- 收尾，否则以 - 开头的参数会被当成选项；
		// python/perl 的 "-" 已经在读 stdin，直接接位置参数
		if shell == "sh" || shell == "bash" {
			cmdArgs = append(cmdArgs, "--")
		}
		cmdArgs = append(cmdArgs, arg)
	}
	out := &capBuffer{limit: MaxOutput}
	sess.Stdout = out
	sess.Stderr = out
	// StdinPipe 必须在 Start 之前拿，否则会报 after process started
	stdin, err := sess.StdinPipe()
	if err != nil {
		return nil, err
	}
	// Command 会按 POSIX 规则给参数加引号，含空格的路径不会被打散
	if err := sess.Start(shellCommand(shell, cmdArgs)); err != nil {
		return nil, fmt.Errorf("启动解释器失败：%w", err)
	}

	body := s.Body
	if !strings.HasSuffix(body, "\n") {
		body += "\n"
	}

	start := time.Now()
	done := make(chan error, 1)
	go func() {
		_, _ = stdin.Write([]byte(body))
		stdin.Close()
		done <- sess.Wait()
	}()

	var waitErr error
	select {
	case waitErr = <-done:
	case <-time.After(time.Duration(timeout) * time.Second):
		sess.Close()
		select {
		case <-done:
		case <-time.After(2 * time.Second):
		}
		return &RunResult{
			Output:   out.String() + fmt.Sprintf("\n[执行超时，已强制中断（%ds）]", timeout),
			ExitCode: -1,
			Duration: time.Since(start).Round(time.Millisecond).String(),
		}, nil
	}

	code := 0
	if waitErr != nil {
		var ee *ssh.ExitError
		if errors.As(waitErr, &ee) {
			code = ee.ExitStatus()
		} else {
			code = -1
			out.appendString("\n" + waitErr.Error() + "\n")
		}
	}
	return &RunResult{
		Output:    out.String(),
		ExitCode:  code,
		Duration:  time.Since(start).Round(time.Millisecond).String(),
		Truncated: out.dropped,
	}, nil
}

// shellCommand 拼出带引号的完整命令行，避免含空格的路径被 shell 拆开
func shellCommand(name string, args []string) string {
	parts := make([]string, 0, len(args)+1)
	parts = append(parts, shellQuote(name))
	for _, a := range args {
		parts = append(parts, shellQuote(a))
	}
	return strings.Join(parts, " ")
}

func shellQuote(s string) string {
	if s == "" {
		return "''"
	}
	if !strings.ContainsAny(s, " \t\n'\"`$&|;<>()*?[]#~\\!") {
		return s
	}
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}
