package rsh

import (
	"bytes"
	"context"
	"os/exec"
	"runtime"
	"strings"
	"sync"
	"time"
)

// 外部命令执行方式。
// 本程序常以 Docker 方式部署，镜像里既没有 gh 也没有 cloudflared，
// 而这两样往往装在宿主机（或宿主机的另一个容器）里。
// docker 模式通过 docker exec 借用那台机器上的 gh 登录凭据与 cloudflared，
// 需要把 /var/run/docker.sock 挂进本容器，并且在页面里填写目标容器名。
const (
	ExecModeLocal  = "local"
	ExecModeDocker = "docker"
)

// ExecConfig gh / cloudflared 的执行方式
type ExecConfig struct {
	Mode       string `json:"mode"`        // local 本机 / docker 外部容器
	Container  string `json:"container"`   // docker exec 目标容器名
	DockerPath string `json:"docker_path"` // docker CLI 路径，默认 docker
}

// ExecStatus 执行环境探测结果，供界面提示
type ExecStatus struct {
	Mode           string `json:"mode"`
	Label          string `json:"label"`
	Container      string `json:"container,omitempty"`
	DockerPath     string `json:"docker_path,omitempty"`
	ContainerOK    bool   `json:"container_ok"`
	ContainerError string `json:"container_error,omitempty"`
}

// executor 执行 gh / cloudflared 的统一入口
type executor struct {
	mode      string
	container string
	docker    string
}

func currentExecutor() executor {
	c := ConfigCopy()
	e := executor{mode: ExecModeLocal, container: strings.TrimSpace(c.Exec.Container)}
	if c.Exec.Mode != ExecModeDocker {
		return e
	}
	e.mode = ExecModeDocker
	bin := strings.TrimSpace(c.Exec.DockerPath)
	if bin == "" {
		bin = "docker"
	}
	e.docker = findBinary(bin, "/usr/local/bin/docker", "/opt/homebrew/bin/docker", "/usr/bin/docker")
	return e
}

// Label 用于界面与错误信息
func (e executor) Label() string {
	if e.mode != ExecModeDocker {
		return "本机"
	}
	if e.container == "" {
		return "外部容器（未填写容器名）"
	}
	return "容器 " + e.container
}

// check 校验 docker 模式的前置条件（docker CLI + 容器名）
func (e executor) check() error {
	if e.mode != ExecModeDocker {
		return nil
	}
	if e.docker == "" {
		return errNoDocker
	}
	if e.container == "" {
		return errNoContainer
	}
	return nil
}

var (
	errNoDocker    = &execError{"未找到 docker CLI：docker exec 模式需要本环境有 docker 命令（镜像部署时挂载 /var/run/docker.sock），或在「外部执行」里改回本机"}
	errNoContainer = &execError{"docker exec 模式需要填写外部容器名（该容器里已安装 gh / cloudflared，并已执行 gh auth login）"}
)

type execError struct{ msg string }

func (e *execError) Error() string { return e.msg }

// wrap 把程序名与参数包成 docker exec 形式
func (e executor) wrap(program string, args []string) (string, []string, error) {
	if e.mode != ExecModeDocker {
		return program, args, nil
	}
	if err := e.check(); err != nil {
		return "", nil, err
	}
	return e.docker, append([]string{"exec", "-i", e.container, program}, args...), nil
}

// command 构造可执行命令（不立即运行），供隧道这类长驻进程使用
func (e executor) command(program string, args ...string) (*exec.Cmd, error) {
	name, full, err := e.wrap(program, args)
	if err != nil {
		return nil, err
	}
	return exec.Command(name, full...), nil
}

// run 执行命令并合并收集输出
func (e executor) run(ctx context.Context, program string, stdin []byte, args ...string) (string, error) {
	name, full, err := e.wrap(program, args)
	if err != nil {
		return "", err
	}
	cmd := exec.CommandContext(ctx, name, full...)
	if stdin != nil {
		cmd.Stdin = bytes.NewReader(stdin)
	}
	var buf bytes.Buffer
	cmd.Stdout = &buf
	cmd.Stderr = &buf
	err = cmd.Run()
	return buf.String(), err
}

// shellCommand 用 shell 执行一段命令（cloudflared 启动命令可能带引号与重定向）
func (e executor) shellCommand(cmdline string) (*exec.Cmd, error) {
	if e.mode != ExecModeDocker {
		if runtime.GOOS == "windows" {
			return exec.Command("cmd", "/C", cmdline), nil
		}
		return exec.Command("/bin/sh", "-c", cmdline), nil
	}
	return e.command("/bin/sh", "-c", cmdline)
}

// runShell 执行一段 shell 命令并收集输出（云隧道探测）
func (e executor) runShell(ctx context.Context, cmdline string) (string, error) {
	return e.run(ctx, "/bin/sh", nil, "-c", cmdline)
}

// ghBin 返回 gh 可执行命令
func (e executor) ghBin() (string, error) {
	if e.mode == ExecModeDocker {
		if err := e.check(); err != nil {
			return "", err
		}
		return "gh", nil
	}
	p := findBinary("gh", "/opt/homebrew/bin/gh", "/usr/local/bin/gh")
	if p == "" {
		return "", &execError{"未找到 gh CLI，请先安装并执行 gh auth login；容器部署时把「外部执行」改成 docker exec 外部容器"}
	}
	return p, nil
}

// runGh 执行 gh 子命令
func (e executor) runGh(ctx context.Context, stdin []byte, args ...string) (string, error) {
	bin, err := e.ghBin()
	if err != nil {
		return "", err
	}
	return e.run(ctx, bin, stdin, args...)
}

// cloudflaredBin 返回 cloudflared 可执行命令
func (e executor) cloudflaredBin() (string, error) {
	bin := strings.TrimSpace(ConfigCopy().CloudflaredPath)
	if bin == "" {
		bin = "cloudflared"
	}
	if e.mode == ExecModeDocker {
		if err := e.check(); err != nil {
			return "", err
		}
		return bin, nil
	}
	p := findBinary(bin, "/usr/local/bin/cloudflared", "/opt/homebrew/bin/cloudflared")
	if p == "" {
		return "", &execError{"未找到 cloudflared，请先安装或填写正确的路径"}
	}
	return p, nil
}

// stopShell 在外部容器里结束同一条 cloudflared 命令。
// 杀掉本地 docker exec 客户端后，容器内进程通常还在，需要单独清理。
func (e executor) stopShell(cmdline string) {
	if e.mode != ExecModeDocker || e.check() != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	_, _ = e.run(ctx, "/bin/sh", nil, "-c", "pkill -f "+shellQuote(cmdline)+" >/dev/null 2>&1 || true")
}

// shellQuote 单引号转义，拼进 shell 命令时安全
func shellQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

// 执行环境探测缓存：界面每几秒轮询一次，不必每次都 docker inspect
var (
	execMu      sync.Mutex
	execChecked time.Time
	execCache   ExecStatus
)

// currentExecStatus 返回执行环境状态（缓存 10 秒）
func currentExecStatus() ExecStatus {
	execMu.Lock()
	defer execMu.Unlock()
	if time.Since(execChecked) < 10*time.Second {
		return execCache
	}
	e := currentExecutor()
	st := ExecStatus{Mode: e.mode, Label: e.Label()}
	if e.mode == ExecModeDocker {
		st.Container = e.container
		st.DockerPath = e.docker
		switch {
		case e.docker == "":
			st.ContainerError = errNoDocker.msg
		case e.container == "":
			st.ContainerError = errNoContainer.msg
		default:
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			out, err := exec.CommandContext(ctx, e.docker, "inspect", "-f", "{{.State.Running}}", e.container).CombinedOutput()
			cancel()
			if err != nil {
				msg := strings.TrimSpace(string(out))
				if msg == "" {
					msg = err.Error()
				}
				st.ContainerError = "无法访问容器 " + e.container + "：" + msg
			} else if strings.TrimSpace(string(out)) != "true" {
				st.ContainerError = "容器 " + e.container + " 未运行"
			} else {
				st.ContainerOK = true
			}
		}
	}
	execCache = st
	execChecked = time.Now()
	return st
}

// resetExecCache 配置变化时清掉探测缓存
func resetExecCache() {
	execMu.Lock()
	execChecked = time.Time{}
	execMu.Unlock()
	cfMu.Lock()
	cfChecked = time.Time{}
	cfMu.Unlock()
	ghMu.Lock()
	ghChecked = time.Time{}
	ghMu.Unlock()
}
