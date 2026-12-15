package rsh

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// stubDocker 生成一个假的 docker CLI：把参数与 stdin 落盘，便于断言命令拼装。
func stubDocker(t *testing.T) (docker, argsFile, stdinFile string) {
	t.Helper()
	dir := t.TempDir()
	argsFile = filepath.Join(dir, "args.txt")
	stdinFile = filepath.Join(dir, "stdin.txt")
	script := "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$STUB_ARGS\"\ncat > \"$STUB_STDIN\"\necho stub-ok\n"
	docker = filepath.Join(dir, "docker")
	if err := os.WriteFile(docker, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("STUB_ARGS", argsFile)
	t.Setenv("STUB_STDIN", stdinFile)
	return docker, argsFile, stdinFile
}

// docker exec 模式下 gh api 应包成 docker exec -i <容器> gh api ...，JSON 走 stdin
func TestExecutorDockerWrapsGhAPI(t *testing.T) {
	initTest(t, EnvSetup{})
	docker, argsFile, stdinFile := stubDocker(t)
	c := ConfigCopy()
	c.Exec = ExecConfig{Mode: ExecModeDocker, Container: "kali-gh", DockerPath: docker}
	if err := UpdateConfig(c); err != nil {
		t.Fatalf("保存 docker 执行配置：%v", err)
	}

	e := currentExecutor()
	out, err := e.ghAPI(context.Background(), "PUT", "/repos/octocat/rsh-x/contents/rsh_agent.py",
		map[string]any{"message": "m", "content": "YWJj"}, ".commit.sha")
	if err != nil {
		t.Fatalf("ghAPI: %v（输出 %q）", err, out)
	}
	if strings.TrimSpace(out) != "stub-ok" {
		t.Fatalf("输出 %q", out)
	}

	raw, err := os.ReadFile(argsFile)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"exec", "-i", "kali-gh", "gh", "api", "-X", "PUT",
		"/repos/octocat/rsh-x/contents/rsh_agent.py", "--input", "-", "--jq", ".commit.sha"}
	got := strings.Fields(string(raw))
	if strings.Join(got, " ") != strings.Join(want, " ") {
		t.Fatalf("命令拼装错误：\n得到 %v\n期望 %v", got, want)
	}

	body, err := os.ReadFile(stdinFile)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(body), `"content":"YWJj"`) || !strings.Contains(string(body), `"message":"m"`) {
		t.Fatalf("stdin JSON 不符合预期：%s", body)
	}

	// 隧道也要在外部容器里起：docker exec -i <容器> /bin/sh -c <启动命令>
	cmd, err := e.shellCommand("cloudflared tunnel --url tcp://host.docker.internal:4433")
	if err != nil {
		t.Fatalf("shellCommand: %v", err)
	}
	if cmd.Args[0] != docker || strings.Join(cmd.Args[1:4], " ") != "exec -i kali-gh" {
		t.Fatalf("隧道命令未走 docker exec：%v", cmd.Args)
	}
	if cmd.Args[4] != "/bin/sh" || cmd.Args[5] != "-c" {
		t.Fatalf("隧道命令未用 shell 执行：%v", cmd.Args)
	}
}

// docker 模式缺少 docker CLI / 容器名时要给出明确提示，而不是静默失败
func TestExecutorDockerValidation(t *testing.T) {
	initTest(t, EnvSetup{})
	c := ConfigCopy()

	bad := c
	bad.Exec = ExecConfig{Mode: ExecModeDocker, Container: "", DockerPath: "docker"}
	if err := UpdateConfig(bad); err == nil {
		t.Fatal("docker 模式空容器名应被拒绝")
	}

	c.Exec = ExecConfig{Mode: ExecModeDocker, Container: "kali-gh", DockerPath: "/nonexistent/docker"}
	if err := UpdateConfig(c); err != nil {
		t.Fatalf("保存配置：%v", err)
	}
	out, err := currentExecutor().runGh(context.Background(), nil, "auth", "status")
	if err == nil {
		t.Fatal("容器不可用时 gh 调用应失败")
	}
	// 没有 docker CLI 时提示 docker；有 docker 但容器不存在时提示容器名
	msg := strings.ToLower(out + " " + err.Error())
	if !strings.Contains(msg, "docker") && !strings.Contains(msg, "kali-gh") {
		t.Fatalf("错误提示不明确：%v", err)
	}

	// 改回本机后不再要求容器
	back := ConfigCopy()
	back.Exec = ExecConfig{Mode: ExecModeLocal}
	if err := UpdateConfig(back); err != nil {
		t.Fatal(err)
	}
	if currentExecutor().mode != ExecModeLocal {
		t.Fatal("应回到本机执行模式")
	}
}

// 建仓全流程走 gh api：在 docker exec 模式下用假 gh 验证调用顺序与提交内容。
func TestCreateRepoWithGhAPI(t *testing.T) {
	initTest(t, EnvSetup{})
	dir := t.TempDir()
	callLog := filepath.Join(dir, "calls.log")
	bodies := filepath.Join(dir, "bodies")
	if err := os.MkdirAll(bodies, 0o755); err != nil {
		t.Fatal(err)
	}
	ghPath := filepath.Join(dir, "gh")
	ghScript := `#!/bin/sh
printf '%s\n' "$*" >> "$CALL_LOG"
n=$(wc -l < "$CALL_LOG" | tr -d ' ')
cat > "$CAPTURE_DIR/body-$n.json"
case "$1:$2" in
  api:user) echo octocat ;;
  api:-X)
    case "$3:$4" in
      POST:/user/repos) echo '{"full_name":"octocat/rsh-test","default_branch":"main"}' ;;
      POST:*/git/refs) echo '{"ref":"refs/tags/rsh"}';;
      PUT:*) echo sha-from-put ;;
      DELETE:*) : ;;
    esac ;;
esac
`
	if err := os.WriteFile(ghPath, []byte(ghScript), 0o755); err != nil {
		t.Fatal(err)
	}
	dockerPath := filepath.Join(dir, "docker")
	// 去掉 "exec -i <容器>" 前缀后转给假 gh
	if err := os.WriteFile(dockerPath, []byte("#!/bin/sh\nshift 4\nexec \"$GH_BIN\" \"$@\"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CALL_LOG", callLog)
	t.Setenv("CAPTURE_DIR", bodies)
	t.Setenv("GH_BIN", ghPath)

	c := ConfigCopy()
	c.GitHub.Repo = "rsh-test"
	c.Exec = ExecConfig{Mode: ExecModeDocker, Container: "kali-gh", DockerPath: dockerPath}
	if err := UpdateConfig(c); err != nil {
		t.Fatalf("保存配置：%v", err)
	}

	res, err := CreateRepo()
	if err != nil {
		t.Fatalf("CreateRepo: %v", err)
	}
	if res.Repo != "octocat/rsh-test" {
		t.Fatalf("仓库名 %q", res.Repo)
	}
	if !strings.HasPrefix(res.Tag, "rsh-") {
		t.Fatalf("tag %q 未使用默认前缀", res.Tag)
	}
	cfg := ConfigCopy()
	if cfg.LastRepo != "octocat/rsh-test" || !cfg.LastRepoOwned {
		t.Fatalf("建仓结果未记录：%+v", cfg)
	}

	log, err := os.ReadFile(callLog)
	if err != nil {
		t.Fatal(err)
	}
	calls := string(log)
	for _, want := range []string{
		"api user --jq .login",
		"api -X POST /user/repos --input - --jq {full_name, default_branch}",
		"api -X PUT /repos/octocat/rsh-test/contents/.github/workflows/rsh.yml",
		"api -X PUT /repos/octocat/rsh-test/contents/rsh_agent.py",
		"api -X POST /repos/octocat/rsh-test/git/refs",
	} {
		if !strings.Contains(calls, want) {
			t.Fatalf("缺少调用 %q，实际：\n%s", want, calls)
		}
	}

	// 第 2 次调用是建仓：私有一致、不自动初始化
	raw, err := os.ReadFile(filepath.Join(bodies, "body-2.json"))
	if err != nil {
		t.Fatal(err)
	}
	var repoBody map[string]any
	if err := json.Unmarshal(raw, &repoBody); err != nil {
		t.Fatalf("建仓 body 不是 JSON：%s", raw)
	}
	if repoBody["private"] != false || repoBody["name"] != "rsh-test" {
		t.Fatalf("建仓参数不对：%v", repoBody)
	}

	// 第 3 次调用是工作流文件：content 必须是可解码的 base64，且含域名/端口
	raw, err = os.ReadFile(filepath.Join(bodies, "body-3.json"))
	if err != nil {
		t.Fatal(err)
	}
	var fileBody map[string]any
	if err := json.Unmarshal(raw, &fileBody); err != nil {
		t.Fatalf("文件 body 不是 JSON：%s", raw)
	}
	enc, _ := fileBody["content"].(string)
	decoded, err := base64.StdEncoding.DecodeString(enc)
	if err != nil {
		t.Fatalf("content 不是合法 base64：%v", err)
	}
	wf := string(decoded)
	if !strings.Contains(wf, `RSH_HOST: "rsh.example.com"`) || !strings.Contains(wf, "rsh-*") {
		t.Fatalf("工作流内容不对：%s", wf)
	}
	if _, ok := fileBody["branch"]; ok {
		t.Fatal("空仓库的第一个文件不应指定 branch")
	}
}
