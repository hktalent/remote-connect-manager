package rsh

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

// workflowTemplate GitHub Actions 工作流：runner 先经 cloudflared 连到隧道，
// 再用 pty 拉起 bash，把完整终端（快捷键 / 颜色 / 行列）回连到本项目。
// 只使用仓库 Secrets 里的 Access 服务令牌（可选），不写入任何敏感信息。
const workflowTemplate = `name: rsh

on:
  push:
    tags:
      - "%s"
  workflow_dispatch:

permissions:
  contents: read

jobs:
  shell:
    runs-on: ubuntu-latest
    timeout-minutes: 350
    steps:
      - name: Checkout
        uses: actions/checkout@v4

      - name: Install cloudflared
        run: |
          set -euo pipefail
          curl -fsSL -o /tmp/cloudflared https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64
          chmod +x /tmp/cloudflared
          /tmp/cloudflared --version

      - name: Reverse bash over Cloudflare tunnel
        env:
          RSH_HOST: "%s"
          RSH_PORT: "%d"
          CF_ACCESS_CLIENT_ID: ${{ secrets.CF_ACCESS_CLIENT_ID }}
          CF_ACCESS_CLIENT_SECRET: ${{ secrets.CF_ACCESS_CLIENT_SECRET }}
        run: |
          set -euo pipefail
          args=()
          if [ -n "${CF_ACCESS_CLIENT_ID:-}" ]; then
            args+=(--service-token-id "$CF_ACCESS_CLIENT_ID")
          fi
          if [ -n "${CF_ACCESS_CLIENT_SECRET:-}" ]; then
            args+=(--service-token-secret "$CF_ACCESS_CLIENT_SECRET")
          fi
          /tmp/cloudflared access tcp --hostname "$RSH_HOST" --url "127.0.0.1:${RSH_PORT}" "${args[@]}" >/tmp/cloudflared.log 2>&1 &
          python3 rsh_agent.py

      - name: Tunnel log
        if: always()
        run: cat /tmp/cloudflared.log 2>/dev/null || true
`

// agentScript runner 侧的反向 bash：pty + 环境变量，保证 vi/top/more 的快捷键与颜色正常。
const agentScript = `#!/usr/bin/env python3
"""通过本地 cloudflared 代理把 bash（pty）回连到隧道对端。"""
import errno
import fcntl
import os
import pty
import select
import signal
import socket
import struct
import sys
import termios
import time

HOST = os.environ.get("RSH_LOCAL_HOST", "127.0.0.1")
PORT = int(os.environ.get("RSH_PORT", "4433"))
ROWS, COLS = 40, 120


def connect(timeout=90):
    deadline = time.time() + timeout
    while True:
        try:
            return socket.create_connection((HOST, PORT), timeout=5)
        except OSError as exc:
            if time.time() > deadline:
                raise SystemExit("connect failed: %s" % exc)
            time.sleep(1)


def main():
    sock = connect()
    sock.settimeout(None)
    env = dict(os.environ)
    env.update({
        "TERM": "xterm-256color",
        "COLORTERM": "truecolor",
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
        "PAGER": "less",
        "LESS": "-R",
    })
    env["PS1"] = "\\[\\e[01;32m\\]\\u@\\h\\[\\e[00m\\]:\\[\\e[01;34m\\]\\w\\[\\e[00m\\]\\$ "
    pid, fd = pty.fork()
    if pid == 0:
        os.execvpe("/bin/bash", ["bash", "-li"], env)
    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", ROWS, COLS, 0, 0))
        os.kill(pid, signal.SIGWINCH)
    except OSError:
        pass
    try:
        while True:
            r, _, _ = select.select([sock, fd], [], [])
            if fd in r:
                try:
                    data = os.read(fd, 65536)
                except OSError as exc:
                    if exc.errno == errno.EIO:
                        break
                    raise
                if not data:
                    break
                sock.sendall(data)
            if sock in r:
                data = sock.recv(65536)
                if not data:
                    break
                os.write(fd, data)
    except (BrokenPipeError, ConnectionResetError, OSError):
        pass
    finally:
        try:
            os.kill(pid, signal.SIGHUP)
        except OSError:
            pass
        try:
            sock.close()
        except OSError:
            pass


if __name__ == "__main__":
    main()
`

// GHStatus GitHub 侧状态
type GHStatus struct {
	Available bool     `json:"available"`
	LoggedIn  bool     `json:"logged_in"`
	Account   string   `json:"account,omitempty"`
	Repo      string   `json:"repo,omitempty"`
	RepoURL   string   `json:"repo_url,omitempty"`
	Tag       string   `json:"tag,omitempty"`
	Run       *RunInfo `json:"run,omitempty"`
	Error     string   `json:"error,omitempty"`
}

// RunInfo Actions 最近一次运行
type RunInfo struct {
	Status     string `json:"status"`
	Conclusion string `json:"conclusion"`
	URL        string `json:"url"`
	CreatedAt  string `json:"createdAt"`
	Event      string `json:"event"`
}

// CreateResult 自动建仓结果
type CreateResult struct {
	Repo       string   `json:"repo"`
	RepoURL    string   `json:"repo_url"`
	ActionsURL string   `json:"actions_url"`
	Tag        string   `json:"tag"`
	Log        []string `json:"log"`
}

var (
	ghMu      sync.Mutex
	ghCache   GHStatus
	ghChecked time.Time
	ghBusy    bool
)

// GitHubStatus 返回缓存的 GitHub 状态，过期时后台刷新，避免拖慢界面轮询
func GitHubStatus() GHStatus {
	ghMu.Lock()
	if ghChecked.IsZero() {
		ghCache = probeGitHub()
		ghChecked = time.Now()
	}
	needRefresh := time.Since(ghChecked) > 20*time.Second && !ghBusy
	if needRefresh {
		ghBusy = true
	}
	c := ConfigCopy()
	out := ghCache
	if c.LastRepo != "" {
		out.Repo = c.LastRepo
		out.RepoURL = c.LastRepoURL
		out.Tag = c.LastTag
	}
	ghMu.Unlock()

	if needRefresh {
		go func() {
			st := probeGitHub()
			ghMu.Lock()
			ghCache = st
			ghChecked = time.Now()
			ghBusy = false
			ghMu.Unlock()
		}()
	}
	return out
}

// probeGitHub 探测 gh 是否可用、是否已登录；gh 的调用统一走 executor，
// 因此本机没有 gh 时也能借用 docker exec 的外部容器。
func probeGitHub() GHStatus {
	var st GHStatus
	e := currentExecutor()
	if _, err := e.ghBin(); err != nil {
		st.Error = err.Error()
		return st
	}
	st.Available = true
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if out, err := e.runGh(ctx, nil, "auth", "status"); err != nil {
		st.Error = strings.TrimSpace(out)
		if st.Error == "" {
			st.Error = "gh 未登录，请在" + e.Label() + "执行 gh auth login"
		}
		return st
	}
	st.LoggedIn = true
	if out, err := e.runGh(ctx, nil, "api", "user", "--jq", ".login"); err == nil {
		st.Account = strings.TrimSpace(out)
	}
	c := ConfigCopy()
	if c.LastRepo != "" {
		st.Repo = c.LastRepo
		st.RepoURL = c.LastRepoURL
		st.Tag = c.LastTag
		runCtx, runCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer runCancel()
		out, err := e.runGh(runCtx, nil, "run", "list", "-R", c.LastRepo, "--limit", "1",
			"--json", "status,conclusion,url,createdAt,event")
		if err == nil {
			var runs []RunInfo
			if json.Unmarshal([]byte(out), &runs) == nil && len(runs) > 0 {
				st.Run = &runs[0]
			}
		}
	}
	return st
}

func refreshGitHubCache() {
	st := probeGitHub()
	ghMu.Lock()
	ghCache = st
	ghChecked = time.Now()
	ghMu.Unlock()
}

var repoNameRe = regexp.MustCompile(`^[A-Za-z0-9._-]{1,80}$`)
var tagPrefixRe = regexp.MustCompile(`^[A-Za-z0-9._-]{0,40}$`)

// CreateRepo 用 gh 账号创建仓库、写入工作流与 pty 脚本、创建 tag 触发运行。
// 全程只走 gh api，不依赖本地 git；「外部执行」为 docker exec 时命令在外部容器里跑，
// 凭据也沿用那台机器上已登录的 gh。
func CreateRepo() (*CreateResult, error) {
	c := ConfigCopy()
	e := currentExecutor()
	if _, err := e.ghBin(); err != nil {
		return nil, err
	}
	res := &CreateResult{}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()

	res.Log = append(res.Log, "执行位置："+e.Label())
	step := func(desc, method, apiPath string, body any, jq string) (string, error) {
		line := "$ gh api " + strings.TrimSpace(method+" "+apiPath)
		if body != nil {
			line += " --input -"
		}
		if jq != "" {
			line += " --jq " + jq
		}
		res.Log = append(res.Log, line)
		out, err := e.ghAPI(ctx, method, apiPath, body, jq)
		if s := strings.TrimSpace(out); s != "" {
			res.Log = append(res.Log, s)
		}
		if err != nil {
			msg := strings.TrimSpace(out)
			if msg == "" {
				msg = err.Error()
			}
			return out, fmt.Errorf("%s失败：%s", desc, msg)
		}
		return out, nil
	}

	out, err := step("读取 GitHub 账号", "", "user", nil, ".login")
	if err != nil {
		return nil, fmt.Errorf("gh 未登录或不可用：请在%s执行 gh auth login 后重试（%v）", e.Label(), err)
	}
	login := strings.TrimSpace(out)
	if login == "" {
		return nil, fmt.Errorf("无法获取 GitHub 账号")
	}
	owner := strings.TrimSpace(c.GitHub.Owner)
	if owner == "" {
		owner = login
	}
	repo := strings.TrimSpace(c.GitHub.Repo)
	if repo == "" {
		repo = "rsh-" + randHex(8)
	}
	if !repoNameRe.MatchString(repo) {
		return nil, fmt.Errorf("仓库名不合法（只允许字母数字 . _ -）")
	}
	full := owner + "/" + repo
	isPrivate := c.GitHub.Visibility == "private"
	prefix := c.GitHub.TagPrefix
	if prefix == "" {
		prefix = "rsh-"
	}
	if !tagPrefixRe.MatchString(prefix) {
		return nil, fmt.Errorf("tag 前缀不合法（只允许字母数字 . _ -）")
	}

	// 上一次自动创建的临时仓库还留着时先清理，避免反复测试堆出一堆仓库。
	if c.LastRepoOwned && c.LastRepo != "" && !strings.EqualFold(c.LastRepo, full) {
		if _, derr := step("清理旧临时仓库 ", "DELETE", "/repos/"+c.LastRepo, nil, ""); derr == nil {
			res.Log = append(res.Log, "已清理上一个临时仓库 "+c.LastRepo)
		} else {
			res.Log = append(res.Log, "清理旧临时仓库失败（可忽略）："+derr.Error())
		}
	}

	// 建仓库：自己名下用 /user/repos，组织名下用 /orgs/{org}/repos
	createPath := "/user/repos"
	if !strings.EqualFold(owner, login) {
		createPath = "/orgs/" + owner + "/repos"
	}
	raw, err := step("创建仓库 ", "POST", createPath, map[string]any{
		"name":         repo,
		"private":      isPrivate,
		"description":  "临时回连 Shell 通道（用后请删除）",
		"has_issues":   false,
		"has_wiki":     false,
		"has_projects": false,
	}, "{full_name, default_branch}")
	if err != nil {
		return nil, err
	}
	var created struct {
		FullName      string `json:"full_name"`
		DefaultBranch string `json:"default_branch"`
	}
	_ = json.Unmarshal([]byte(raw), &created)
	if created.FullName != "" {
		full = created.FullName
	}
	branch := created.DefaultBranch
	if branch == "" {
		branch = "main"
	}
	// 仓库刚建好时 contents API 偶尔会短暂 404，稍等一下再写文件
	time.Sleep(800 * time.Millisecond)

	// 建仓之后任何一步失败（常见是令牌缺 workflow 权限），把半成品仓库删掉，避免堆空仓库
	keepRepo := false
	defer func() {
		if keepRepo {
			return
		}
		delCtx, delCancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer delCancel()
		if _, derr := e.ghAPI(delCtx, "DELETE", "/repos/"+full, nil, ""); derr == nil {
			res.Log = append(res.Log, "已回滚删除半成品仓库 "+full)
		}
	}()

	// 两个文件都通过 contents API 提交：空仓库的第一个文件不指定 branch，
	// 由 GitHub 建默认分支；第二个文件再显式指定，避免依赖本地 git。
	workflow := fmt.Sprintf(workflowTemplate, prefix+"*", c.Hostname, c.Port)
	files := []struct{ path, content string }{
		{".github/workflows/rsh.yml", workflow},
		{"rsh_agent.py", agentScript},
	}
	headSHA := ""
	for i, f := range files {
		body := map[string]any{
			"message": "rsh: 写入 " + f.path,
			"content": base64.StdEncoding.EncodeToString([]byte(f.content)),
		}
		if i > 0 {
			body["branch"] = branch
		}
		out, err := step("写入 "+f.path+" ", "PUT", "/repos/"+full+"/contents/"+f.path, body, ".commit.sha")
		if err != nil {
			lower := strings.ToLower(err.Error())
			// GitHub 对缺少 workflow 权限的令牌写 .github/workflows/* 时返回 404 Not Found
			// （故意隐藏，不返回 403），这里翻译成人能看懂的提示。
			if strings.HasPrefix(f.path, ".github/workflows/") &&
				(strings.Contains(lower, "not found") || strings.Contains(lower, "404") || strings.Contains(lower, "scope")) {
				return nil, fmt.Errorf("写入 %s 被 GitHub 拒绝（404）：gh 令牌缺少 workflow 权限。请在%s执行 gh auth refresh -s workflow 后重试", f.path, e.Label())
			}
			if strings.Contains(lower, "workflow") && strings.Contains(lower, "scope") {
				return nil, fmt.Errorf("当前 gh 令牌缺少 workflow 权限：请在%s执行 gh auth refresh -s workflow 后重试", e.Label())
			}
			return nil, err
		}
		if sha := strings.TrimSpace(out); sha != "" {
			headSHA = sha
		}
	}
	if headSHA == "" {
		out, err := step("读取分支提交 ", "", "/repos/"+full+"/git/ref/heads/"+branch, nil, ".object.sha")
		if err != nil {
			return nil, err
		}
		headSHA = strings.TrimSpace(out)
	}
	if headSHA == "" {
		return nil, fmt.Errorf("无法获取 %s 的提交 SHA，tag 未创建", full)
	}

	tag := prefix + time.Now().Format("20060102-150405") + "-" + randHex(2)
	if _, err := step("创建 tag "+tag+" ", "POST", "/repos/"+full+"/git/refs", map[string]any{
		"ref": "refs/tags/" + tag,
		"sha": headSHA,
	}, ""); err != nil {
		return nil, err
	}

	repoURL := "https://github.com/" + full
	res.Repo = full
	res.RepoURL = repoURL
	res.ActionsURL = repoURL + "/actions"
	res.Tag = tag

	c.LastRepo = full
	c.LastRepoURL = repoURL
	c.LastTag = tag
	c.LastRepoOwned = true
	setConfig(c)
	if err := save(); err != nil {
		return nil, err
	}
	keepRepo = true
	go refreshGitHubCache()
	return res, nil
}

// ghAPI 调 GitHub REST API。body 非空时以 JSON 从 stdin 传入（--input -），
// jq 非空时只输出指定字段，方便上层直接取值。
func (e executor) ghAPI(ctx context.Context, method, apiPath string, body any, jq string) (string, error) {
	args := []string{"api"}
	if method != "" {
		args = append(args, "-X", method)
	}
	args = append(args, apiPath)
	var stdin []byte
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return "", err
		}
		stdin = b
		args = append(args, "--input", "-")
	}
	if jq != "" {
		args = append(args, "--jq", jq)
	}
	return e.runGh(ctx, stdin, args...)
}

// CreateRepoAPI 自动建仓并推送 tag
func CreateRepoAPI(c *gin.Context) {
	res, err := CreateRepo()
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, res)
}

// DeleteResult 删除临时仓库的结果
type DeleteResult struct {
	Repo string `json:"repo"`
	Log  string `json:"log,omitempty"`
}

// DeleteRepo 删除最近一次由本功能自动创建的临时仓库。
// 只有 LastRepoOwned 为 true 时才执行，防止误删用户自己配置的仓库。
func DeleteRepo() (*DeleteResult, error) {
	c := ConfigCopy()
	repo := strings.TrimSpace(c.LastRepo)
	if repo == "" {
		return nil, fmt.Errorf("没有待删除的临时仓库")
	}
	if !c.LastRepoOwned {
		return nil, fmt.Errorf("仓库 %s 不是本功能自动创建的，已跳过删除", repo)
	}
	e := currentExecutor()
	if _, err := e.ghBin(); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	out, err := e.ghAPI(ctx, "DELETE", "/repos/"+repo, nil, "")
	if err != nil {
		msg := strings.TrimSpace(out)
		if msg == "" {
			msg = err.Error()
		}
		if strings.Contains(strings.ToLower(msg), "delete_repo") || strings.Contains(strings.ToLower(msg), "scope") {
			return nil, fmt.Errorf("删除 %s 失败：%s（缺少删除权限时在%s执行 gh auth refresh -s delete_repo）", repo, msg, e.Label())
		}
		return nil, fmt.Errorf("删除 %s 失败：%s", repo, msg)
	}

	// 仓库已删，先断开仍在回连的 runner，让对应 Actions 任务尽快结束
	closeAllSessions()

	c.LastRepo = ""
	c.LastRepoURL = ""
	c.LastTag = ""
	c.LastRepoOwned = false
	setConfig(c)
	if err := save(); err != nil {
		return nil, err
	}
	go refreshGitHubCache()
	return &DeleteResult{Repo: repo, Log: strings.TrimSpace(out)}, nil
}

// DeleteRepoAPI 删除临时仓库
func DeleteRepoAPI(c *gin.Context) {
	res, err := DeleteRepo()
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"status": "ok",
		"repo":   res.Repo,
		"log":    res.Log,
		"github": GitHubStatus(),
	})
}
