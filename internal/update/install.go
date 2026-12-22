package update

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

// InstallPlan 描述这次升级要替换什么
type InstallPlan struct {
	Kind     string `json:"kind"`     // app（macOS .app）/ bin（可执行文件）
	Target   string `json:"target"`   // 被替换的路径
	Staged   string `json:"staged"`   // 解包出来的新产物
	Script   string `json:"script"`   // 生成的替换脚本
	LogPath  string `json:"log_path"` // 脚本输出
	AutoOpen bool   `json:"auto_open"`
}

// installTarget 判断当前进程的安装形态：
//   - macOS 在 .app 里跑 → 替换整个 .app
//   - 其他情况 → 替换可执行文件本身
func installTarget() (kind, target string, err error) {
	exe, err := os.Executable()
	if err != nil {
		return "", "", err
	}
	if resolved, rerr := filepath.EvalSymlinks(exe); rerr == nil {
		exe = resolved
	}
	if runtime.GOOS == "darwin" {
		// /Applications/RemoteConnectManager.app/Contents/MacOS/RemoteConnectManager
		if i := strings.Index(exe, ".app/Contents/MacOS/"); i > 0 {
			return "app", exe[:i+len(".app")], nil
		}
	}
	return "bin", exe, nil
}

// writable 预检：目录能写才敢生成替换脚本，否则给出友好提示
func writable(path string) bool {
	dir := path
	if fi, err := os.Stat(path); err == nil && !fi.IsDir() {
		dir = filepath.Dir(path)
	}
	f, err := os.CreateTemp(dir, ".rcm-write-test-*")
	if err != nil {
		return false
	}
	name := f.Name()
	f.Close()
	os.Remove(name)
	return true
}

// Prepare 生成安装计划（不执行）。要求当前状态是 ready。
func Prepare() (InstallPlan, error) {
	if !Installable() {
		return InstallPlan{}, fmt.Errorf("运行在容器里，不能在容器内替换镜像；请用 docker compose pull && docker compose up -d 升级")
	}
	st := State()
	if st.State != "ready" {
		return InstallPlan{}, fmt.Errorf("发布包还没下载完成（当前状态：%s）", st.State)
	}
	stagedRoot := filepath.Join(updateDir(), "staged")
	staged, err := stagedTarget(stagedRoot)
	if err != nil {
		return InstallPlan{}, err
	}
	kind, target, err := installTarget()
	if err != nil {
		return InstallPlan{}, err
	}
	if kind == "app" && target != staged {
		// 正常情况
	} else if kind == "bin" && strings.HasSuffix(target, ".app") {
		return InstallPlan{}, fmt.Errorf("安装路径识别异常：%s", target)
	}
	if !writable(target) {
		return InstallPlan{}, fmt.Errorf("没有写入权限：%s（把程序放到有权限的目录，或用管理员权限运行后再升级）", filepath.Dir(target))
	}
	if err := os.MkdirAll(updateDir(), 0o755); err != nil {
		return InstallPlan{}, err
	}
	logPath := filepath.Join(updateDir(), "install.log")
	scriptPath := filepath.Join(updateDir(), installScriptName())
	body := renderScript(runtime.GOOS, kind, target, staged, os.Getpid(), logPath, restartCommand(kind, target))
	if err := os.WriteFile(scriptPath, []byte(body), 0o755); err != nil {
		return InstallPlan{}, err
	}
	return InstallPlan{
		Kind: kind, Target: target, Staged: staged,
		Script: scriptPath, LogPath: logPath, AutoOpen: true,
	}, nil
}

func installScriptName() string {
	if runtime.GOOS == "windows" {
		return "install.bat"
	}
	return "install.sh"
}

// restartCommand 决定换完文件后怎么把程序拉回来：
//   - RCM_RESTART_CMD：完全自定义（比如 systemctl --user restart xxx、docker compose up -d）
//   - RCM_NO_RELAUNCH=1 或 systemd（INVOCATION_ID）：交给服务管理器重启，脚本不自己拉
//   - 其余：后台按原命令行参数重新拉起（桌面版/独立运行的服务端都适用）
//
// relaunchEnvKeys 重启时要带过去的环境变量（都是本项目的运行参数）
var relaunchEnvKeys = []string{
	"PORT", "RCM_DATA_DIR", "GUACD_ADDR", "RCM_DRIVE_PATH", "SSH_SCAN_DIR",
	"TUNNEL_PORT_BASE", "TUNNEL_PORT_MAX", "NETCAT_PUBLIC_HOST", "RCM_UPDATE_REPO",
}

func restartCommand(kind, target string) string {
	if v := strings.TrimSpace(os.Getenv("RCM_RESTART_CMD")); v != "" {
		return v
	}
	if os.Getenv("RCM_NO_RELAUNCH") == "1" || os.Getenv("INVOCATION_ID") != "" {
		return ""
	}
	q := func(x string) string { return `"` + strings.ReplaceAll(x, `"`, `\"`) + `"` }
	if runtime.GOOS == "darwin" && kind == "app" {
		return "/usr/bin/open " + q(target)
	}
	var b strings.Builder
	if runtime.GOOS == "windows" {
		b.WriteString(`start "" ` + q(target))
	} else {
		// 常用运行参数在环境变量里（PORT / RCM_DATA_DIR ...），重启时必须带上，
		// 否则升级后会跑到默认端口
		for _, k := range relaunchEnvKeys {
			if v, ok := os.LookupEnv(k); ok && v != "" {
				b.WriteString(k + "=" + q(v) + " ")
			}
		}
		b.WriteString("nohup " + q(target))
	}
	// 保留用户原来给的参数（-data / PORT / --port 之类）
	for _, a := range os.Args[1:] {
		b.WriteString(" " + q(a))
	}
	if runtime.GOOS == "windows" {
		return b.String()
	}
	b.WriteString(" >/dev/null 2>&1 &")
	return b.String()
}

// renderScript 生成「等本进程退出 → 换文件 → 重新拉起」的脚本。
// 拆成函数是为了能被单测覆盖（避免真的替换文件）。
func renderScript(goos, kind, target, staged string, pid int, logPath, restart string) string {
	q := func(s string) string { return `"` + strings.ReplaceAll(s, `"`, `\"`) + `"` }
	switch goos {
	case "windows":
		openCmd := restart
		if openCmd == "" {
			openCmd = ">nul echo 已替换，等待服务管理器重启"
		}
		return strings.Join([]string{
			"@echo off",
			"chcp 65001 >nul",
			fmt.Sprintf(`>>%s echo [%%DATE%% %%TIME%%] install start`, q(logPath)),
			":wait",
			fmt.Sprintf(`tasklist /FI "PID eq %d" 2>nul | find "%d" >nul`, pid, pid),
			"if not errorlevel 1 (",
			"  timeout /t 1 /nobreak >nul",
			"  goto wait",
			")",
			fmt.Sprintf(`move /Y %s %s >nul || (>>%s echo move failed & exit /b 1)`, q(staged), q(target), q(logPath)),
			openCmd,
			fmt.Sprintf(`>>%s echo [%%DATE%% %%TIME%%] install done`, q(logPath)),
			"",
		}, "\r\n")
	case "linux":
		return strings.Join([]string{
			"#!/bin/bash",
			"exec >>" + q(logPath) + " 2>&1",
			"echo \"== install $(date) ==\"",
			fmt.Sprintf("PID=%d", pid),
			"for i in $(seq 1 300); do kill -0 $PID 2>/dev/null || break; sleep 0.3; done",
			fmt.Sprintf("cp -f %s %s.new || exit 1", q(staged), q(target)),
			fmt.Sprintf("chmod 755 %s.new && mv -f %s.new %s || exit 1", q(target), q(target), q(target)),
			relaunchLine(restart),
			"echo done",
			"",
		}, "\n")
	default: // darwin
		if kind == "app" {
			return strings.Join([]string{
				"#!/bin/bash",
				"exec >>" + q(logPath) + " 2>&1",
				"echo \"== install $(date) ==\"",
				fmt.Sprintf("PID=%d", pid),
				"for i in $(seq 1 300); do kill -0 $PID 2>/dev/null || break; sleep 0.3; done",
				fmt.Sprintf("APP=%s", q(target)),
				"OLD=\"$APP.rcm-old\"",
				"rm -rf \"$OLD\" 2>/dev/null",
				"mv \"$APP\" \"$OLD\" || exit 1",
				fmt.Sprintf("/usr/bin/ditto %s \"$APP\" || { mv \"$OLD\" \"$APP\"; exit 1; }", q(staged)),
				"/usr/bin/xattr -dr com.apple.quarantine \"$APP\" 2>/dev/null",
				"rm -rf \"$OLD\"",
				relaunchLine(restart),
				"echo done",
				"",
			}, "\n")
		}
		return strings.Join([]string{
			"#!/bin/bash",
			"exec >>" + q(logPath) + " 2>&1",
			"echo \"== install $(date) ==\"",
			fmt.Sprintf("PID=%d", pid),
			"for i in $(seq 1 300); do kill -0 $PID 2>/dev/null || break; sleep 0.3; done",
			fmt.Sprintf("cp -f %s %s.new || exit 1", q(staged), q(target)),
			fmt.Sprintf("chmod 755 %s.new && mv -f %s.new %s || exit 1", q(target), q(target), q(target)),
			relaunchLine(restart),
			"echo done",
			"",
		}, "\n")
	}
}

// relaunchLine 重启行；托管环境下给一句日志，脚本不去抢着起进程
func relaunchLine(restart string) string {
	if strings.TrimSpace(restart) == "" {
		return `echo "已替换完成，等待服务管理器（systemd / 启动项）重启"`
	}
	return restart
}

// Apply 启动替换脚本。调用方应在返回后几百毫秒内退出进程，
// 脚本会等这个 PID 消失再动手，最后把新版本重新拉起来。
func Apply() (InstallPlan, error) {
	plan, err := Prepare()
	if err != nil {
		return InstallPlan{}, err
	}
	setState(func(s *DownloadState) {
		s.State = "installing"
		s.Message = "正在替换并重启"
		s.LogPath = plan.LogPath
	})
	var cmd *exec.Cmd
	if runtime.GOOS == "windows" {
		cmd = exec.Command("cmd", "/C", plan.Script)
	} else {
		cmd = exec.Command("/bin/bash", plan.Script)
	}
	if err := cmd.Start(); err != nil {
		setState(func(s *DownloadState) {
			s.State = "error"
			s.Message = "启动安装脚本失败：" + err.Error()
		})
		return InstallPlan{}, err
	}
	go func() { _ = cmd.Wait() }()
	return plan, nil
}

// InstallLog 安装脚本最后几十行，方便升级失败后排查
func InstallLog() string {
	data, err := os.ReadFile(filepath.Join(updateDir(), "install.log"))
	if err != nil {
		return ""
	}
	lines := strings.Split(strings.TrimRight(string(data), "\n"), "\n")
	if len(lines) > 40 {
		lines = lines[len(lines)-40:]
	}
	return strings.Join(lines, "\n")
}
