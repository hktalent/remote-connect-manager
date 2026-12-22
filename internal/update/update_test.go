package update

import (
	"archive/zip"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestCompare(t *testing.T) {
	cases := []struct {
		a, b string
		want int
	}{
		{"v1.2.3", "1.2.3", 0},
		{"1.2.3", "1.2.4", -1},
		{"1.2.10", "1.2.9", 1},
		{"v2.0.0", "1.9.9", 1},
		{"1.0", "1.0.0", 0},
		{"1.0.0-rc.1", "1.0.0", 0},
		{"dev", "1.0.0", -1},
	}
	for _, c := range cases {
		if got := Compare(c.a, c.b); got != c.want {
			t.Fatalf("Compare(%q,%q)=%d want %d", c.a, c.b, got, c.want)
		}
	}
}

func TestAssetForPicksPlatform(t *testing.T) {
	rel := &Release{Tag: "v1.2.3", Assets: []Asset{
		{Name: "remote-connect-manager_1.2.3_darwin_arm64.tar.gz", Size: 1},
		{Name: "remote-connect-manager-desktop_1.2.3_darwin_arm64.app.zip", Size: 2},
		{Name: "remote-connect-manager-desktop_1.2.3_darwin_amd64.app.zip", Size: 3},
		{Name: "remote-connect-manager-desktop_1.2.3_windows_amd64.zip", Size: 4},
		{Name: "SHA256SUMS", Size: 5},
	}}
	if a := AssetFor(rel, "darwin", "arm64"); a == nil || a.Size != 2 {
		t.Fatalf("darwin/arm64 选错：%+v", a)
	}
	if a := AssetFor(rel, "windows", "amd64"); a == nil || a.Size != 4 {
		t.Fatalf("windows/amd64 选错：%+v", a)
	}
	if a := AssetFor(rel, "linux", "amd64"); a != nil {
		t.Fatalf("没有对应资产时应返回 nil，实际 %+v", a)
	}
}

func TestRenderScriptsContainSafetyBits(t *testing.T) {
	darwin := renderScript("darwin", "app", "/Applications/RCM.app", "/tmp/staged/RCM.app", 4242, "/tmp/install.log", "/usr/bin/open \"/Applications/RCM.app\"")
	for _, want := range []string{"PID=4242", "kill -0", "ditto", "xattr", "/usr/bin/open", "mv \"$APP\" \"$OLD\""} {
		if !strings.Contains(darwin, want) {
			t.Fatalf("darwin 脚本缺少 %q:\n%s", want, darwin)
		}
	}
	win := renderScript("windows", "bin", `C:\Apps\rcm.exe`, `C:\Temp\rcm.exe`, 77, `C:\Temp\install.log`, `start "" "C:\Apps\rcm.exe" -data C:\Data`)
	for _, want := range []string{"tasklist", "PID eq 77", "move /Y", "start \"\""} {
		if !strings.Contains(win, want) {
			t.Fatalf("windows 脚本缺少 %q:\n%s", want, win)
		}
	}
	linux := renderScript("linux", "bin", "/opt/rcm/rcm", "/tmp/staged/rcm", 9, "/tmp/install.log", `nohup "/opt/rcm/rcm" -data /var/lib/rcm >/dev/null 2>&1 &`)
	for _, want := range []string{"PID=9", "chmod 755", "mv -f", "nohup"} {
		if !strings.Contains(linux, want) {
			t.Fatalf("linux 脚本缺少 %q:\n%s", want, linux)
		}
	}
}

// 解包后必须能找到本平台的可执行文件，否则拒绝升级
func TestStageRejectsForeignArchive(t *testing.T) {
	dir := t.TempDir()
	Init(dir, "1.0.0", true)

	archive := filepath.Join(dir, "fake.zip")
	f, err := os.Create(archive)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(f)
	w, _ := zw.Create("README.txt")
	_, _ = w.Write([]byte("nothing useful"))
	zw.Close()
	f.Close()

	if err := stage(archive); err == nil {
		t.Fatalf("不含可执行文件的包应该报错")
	}
}

func TestStageExtractsAndFindsTarget(t *testing.T) {
	dir := t.TempDir()
	Init(dir, "1.0.0", true)

	archive := filepath.Join(dir, "good.zip")
	f, _ := os.Create(archive)
	zw := zip.NewWriter(f)
	// 两个平台的产物都放进去，按运行平台各取所需
	w, _ := zw.Create("remote-connect-manager-desktop")
	_, _ = w.Write([]byte("#!/bin/sh\necho hi\n"))
	w, _ = zw.Create("RemoteConnectManager.app/Contents/MacOS/RemoteConnectManager")
	_, _ = w.Write([]byte("binary"))
	zw.Close()
	f.Close()

	if err := stage(archive); err != nil {
		t.Fatalf("stage: %v", err)
	}
	target, err := stagedTarget(filepath.Join(dir, "updates", "staged"))
	if err != nil {
		t.Fatalf("stagedTarget: %v", err)
	}
	if _, err := os.Stat(target); err != nil {
		t.Fatalf("staged 目标不存在：%v", err)
	}
}

func TestStageRejectsZipSlip(t *testing.T) {
	dir := t.TempDir()
	Init(dir, "1.0.0", true)
	archive := filepath.Join(dir, "evil.zip")
	f, _ := os.Create(archive)
	zw := zip.NewWriter(f)
	w, _ := zw.Create("../evil.sh")
	_, _ = w.Write([]byte("x"))
	zw.Close()
	f.Close()
	if err := stage(archive); err == nil {
		t.Fatalf("zip slip 应该被拒绝")
	}
}

// 真实网络下的下载/解包验证：RCM_TEST_LIVE=1 go test ./internal/update -run TestLiveDownload
// 只在显式开启时跑，平时不依赖网络。
func TestLiveDownload(t *testing.T) {
	if os.Getenv("RCM_TEST_LIVE") != "1" {
		t.Skip("set RCM_TEST_LIVE=1 to exercise the real GitHub release download")
	}
	dir := t.TempDir()
	Init(dir, "0.0.1", true)
	ctx, cancel := contextWithTimeout(5 * 60e9)
	defer cancel()
	res := Check(ctx, true)
	if res.Error != "" {
		t.Fatalf("check: %s", res.Error)
	}
	if !res.HasUpdate {
		t.Skipf("已是最新（%s）", res.Latest)
	}
	if res.Asset == nil {
		t.Skipf("release %s 没有本平台资产", res.Latest)
	}
	DownloadAsset(*res.Asset)
	var st DownloadState
	deadline := time.Now().Add(5 * time.Minute)
	for time.Now().Before(deadline) {
		st = State()
		if st.State == "ready" || st.State == "error" {
			break
		}
		time.Sleep(300 * time.Millisecond)
	}
	if st.State != "ready" {
		t.Fatalf("download 未完成：%+v", st)
	}
	target, err := stagedTarget(filepath.Join(dir, "updates", "staged"))
	if err != nil {
		t.Fatalf("stagedTarget: %v", err)
	}
	fi, err := os.Stat(target)
	if err != nil {
		t.Fatalf("staged 目标不存在: %v", err)
	}
	t.Logf("下载并解包成功：%s（%.1f MB，percent=%d verified=%v）",
		target, float64(fi.Size())/1024/1024, st.Percent, st.Verified)
}

// 命令行版：能从 Release 里挑出服务端二进制包，且不会误选桌面版 / 工具箱
func TestServerAssetFor(t *testing.T) {
	rel := &Release{Tag: "v1.2.3", Assets: []Asset{
		{Name: "remote-connect-manager-desktop_1.2.3_linux_amd64.tar.gz", Size: 1},
		{Name: "remote-connect-manager-toolbox_1.2.3.tar.gz", Size: 2},
		{Name: "remote-connect-manager_1.2.3_linux_amd64.tar.gz", Size: 3},
		{Name: "remote-connect-manager_1.2.3_linux_arm64.tar.gz", Size: 4},
		{Name: "SHA256SUMS", Size: 5},
	}}
	a := ServerAssetFor(rel, "linux", "amd64")
	if a == nil || a.Name != "remote-connect-manager_1.2.3_linux_amd64.tar.gz" {
		t.Fatalf("选错服务端包：%+v", a)
	}
	if a := ServerAssetFor(rel, "windows", "amd64"); a != nil {
		t.Fatalf("没有对应平台时应为 nil：%+v", a)
	}
	if a := AssetFor(rel, "linux", "amd64"); a == nil || a.Size != 1 {
		t.Fatalf("桌面版选择被影响：%+v", a)
	}
}

// 容器里不做自我替换，独立运行的服务端可以
func TestInstallableByMode(t *testing.T) {
	t.Setenv("RCM_IN_CONTAINER", "1")
	Init(t.TempDir(), "1.0.0", false)
	if Installable() || Mode() != "container" {
		t.Fatalf("容器内应不可自升级，mode=%s installable=%v", Mode(), Installable())
	}
	t.Setenv("RCM_IN_CONTAINER", "0")
	Init(t.TempDir(), "1.0.0", false)
	if !Installable() || Mode() != "server" {
		t.Fatalf("独立服务端应可自升级，mode=%s installable=%v", Mode(), Installable())
	}
	Init(t.TempDir(), "1.0.0", true)
	if !Installable() || Mode() != "desktop" {
		t.Fatalf("桌面版应可自升级，mode=%s installable=%v", Mode(), Installable())
	}
}

// 重启命令要保留原来的启动参数；托管环境交给 systemd，不自己抢进程
func TestRestartCommand(t *testing.T) {
	oldArgs := os.Args
	defer func() { os.Args = oldArgs }()
	os.Args = []string{"/opt/rcm/rcm", "-data", "/var/lib/rcm", "--port", "8080"}

	t.Setenv("RCM_RESTART_CMD", "")
	t.Setenv("RCM_NO_RELAUNCH", "")
	t.Setenv("INVOCATION_ID", "")
	cmd := restartCommand("bin", "/opt/rcm/rcm")
	for _, want := range []string{`nohup "/opt/rcm/rcm"`, `"-data"`, `"/var/lib/rcm"`, `"--port"`, `"8080"`, "&"} {
		if !strings.Contains(cmd, want) {
			t.Fatalf("重启命令缺少 %q：%s", want, cmd)
		}
	}
	if strings.Contains(cmd, "--desktop") {
		t.Fatalf("服务端不应带 --desktop：%s", cmd)
	}

	t.Setenv("INVOCATION_ID", "abc123") // systemd 托管
	if got := restartCommand("bin", "/opt/rcm/rcm"); got != "" {
		t.Fatalf("systemd 下不应自己拉起：%s", got)
	}

	t.Setenv("INVOCATION_ID", "")
	t.Setenv("RCM_RESTART_CMD", "systemctl --user restart rcm")
	if got := restartCommand("bin", "/opt/rcm/rcm"); got != "systemctl --user restart rcm" {
		t.Fatalf("自定义重启命令未生效：%s", got)
	}
}

// 重启命令要带上 PORT 这类环境变量，避免升级后跑回默认端口
func TestRestartCommandCarriesEnv(t *testing.T) {
	oldArgs := os.Args
	defer func() { os.Args = oldArgs }()
	os.Args = []string{"/opt/rcm/rcm", "-data", "/var/lib/rcm"}
	t.Setenv("RCM_NO_RELAUNCH", "")
	t.Setenv("INVOCATION_ID", "")
	t.Setenv("RCM_RESTART_CMD", "")
	t.Setenv("PORT", "18099")
	cmd := restartCommand("bin", "/opt/rcm/rcm")
	if !strings.Contains(cmd, `PORT="18099" `) {
		t.Fatalf("PORT 未带到重启命令：%s", cmd)
	}
}
