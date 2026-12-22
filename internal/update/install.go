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
	if !desktopMode {
		return InstallPlan{}, fmt.Errorf("服务端模式不支持自动替换，请用 docker / 二进制包手动升级")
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
	body := renderScript(runtime.GOOS, kind, target, staged, os.Getpid(), logPath)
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

// renderScript 生成「等本进程退出 → 换文件 → 重新拉起」的脚本。
// 拆成函数是为了能被单测覆盖（避免真的替换文件）。
func renderScript(goos, kind, target, staged string, pid int, logPath string) string {
	q := func(s string) string { return `"` + strings.ReplaceAll(s, `"`, `\"`) + `"` }
	switch goos {
	case "windows":
		openCmd := fmt.Sprintf(`start "" %s --desktop`, q(target))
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
			fmt.Sprintf("nohup %s --desktop >/dev/null 2>&1 &", q(target)),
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
				"/usr/bin/open \"$APP\"",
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
			"/usr/bin/open " + q(target),
			"echo done",
			"",
		}, "\n")
	}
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
