// Package update 桌面版 / 服务版的自升级支持。
//
// 设计目标：不引入任何第三方依赖、不要求代码签名，并且升级过程对用户友好：
//  1. 启动后自动查一次最新 Release（结果缓存 6 小时，避免打满 GitHub 匿名 API 限额）；
//  2. 有新版就在顶栏显示一个小胶囊，点开能看到更新说明；桌面版可自动/一键下载；
//  3. 下载完成后校验大小（发布流水线还提供 SHA256SUMS），在 Go 里解包，
//     确认压缩包里确实是本平台的发布物，然后生成一个短脚本：等本进程退出 →
//     替换（macOS 换整个 .app、Windows/Linux 换可执行文件）→ 重新拉起。
//
// 服务端（非 --desktop）不做自我替换，只提示新版本与 docker 更新命令。
package update

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	// DefaultRepo 发布仓库；可用环境变量 RCM_UPDATE_REPO 覆盖（调试 / 自建镜像用）
	DefaultRepo = "hktalent/remote-connect-manager"
	// CacheTTL 检查结果缓存时长
	CacheTTL = 6 * time.Hour
	// DesktopAssetPrefix 桌面版发布包前缀
	DesktopAssetPrefix = "remote-connect-manager-desktop_"
	// ServerAssetPrefix 命令行版（服务模式）发布包前缀
	ServerAssetPrefix = "remote-connect-manager_"
)

type Asset struct {
	Name string `json:"name"`
	Size int64  `json:"size"`
	URL  string `json:"url"`
}

type Release struct {
	Tag       string    `json:"tag"`
	Version   string    `json:"version"`
	Name      string    `json:"name"`
	Notes     string    `json:"notes"`
	HTMLURL   string    `json:"html_url"`
	Published time.Time `json:"published_at"`
	Assets    []Asset   `json:"assets"`
}

type Status struct {
	Current     string    `json:"current"`
	Latest      string    `json:"latest"`
	HasUpdate   bool      `json:"has_update"`
	Repo        string    `json:"repo"`
	Mode        string    `json:"mode"` // desktop / server
	GOOS        string    `json:"goos"`
	GOARCH      string    `json:"goarch"`
	CheckedAt   time.Time `json:"checked_at"`
	Cached      bool      `json:"cached"`
	Checked     bool      `json:"checked"`
	Asset       *Asset    `json:"asset"`
	AllAssets   []Asset   `json:"all_assets"`
	Notes       string    `json:"notes"`
	HTMLURL     string    `json:"html_url"`
	PublishedAt time.Time `json:"published_at"`
	Installable bool      `json:"installable"` // 当前形态能否自我替换（容器内为 false）
	Container   bool      `json:"container"`   // 是否跑在容器里
	Error       string    `json:"error,omitempty"`
	// 下载/安装状态（服务端与桌面端共用一份进程内状态）
	Download DownloadState `json:"download"`
}

type DownloadState struct {
	State    string    `json:"state"` // idle / downloading / ready / installing / error
	Percent  int       `json:"percent"`
	Bytes    int64     `json:"bytes"`
	Total    int64     `json:"total"`
	Message  string    `json:"message,omitempty"`
	Asset    string    `json:"asset,omitempty"`
	Path     string    `json:"path,omitempty"`
	LogPath  string    `json:"log_path,omitempty"`
	Updated  time.Time `json:"updated_at"`
	Verified bool      `json:"verified"`
}

var (
	mu            sync.Mutex
	rootDir       string
	currentVer    = "dev"
	desktopMode   bool
	containerMode bool
	client        = &http.Client{Timeout: 20 * time.Second}
	// 安装包动辄十几 MB，不能设整体超时；只限制连接/TLS/首包，
	// 真正的总时长由调用方 ctx 控制（下载接口给 30 分钟）
	dlClient = &http.Client{
		Transport: &http.Transport{
			Proxy:                 http.ProxyFromEnvironment,
			DialContext:           (&net.Dialer{Timeout: 15 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
			TLSHandshakeTimeout:   15 * time.Second,
			ResponseHeaderTimeout: 60 * time.Second,
			ExpectContinueTimeout: 5 * time.Second,
			// 国内走代理时 TLS 上协商 h2 容易卡在等首包，统一用 HTTP/1.1 更稳
			ForceAttemptHTTP2: false,
		},
	}
	queue = make(chan struct{}, 1)
	state = DownloadState{State: "idle"}
)

// Init 由 main 调用；dataDir 用来放缓存、下载与安装日志
func Init(dataDir, version string, desktop bool) {
	rootDir = dataDir
	currentVer = version
	desktopMode = desktop
	containerMode = inContainer()
}

// inContainer 判断是不是跑在容器里：容器内没法替换镜像，只能提示用 docker 升级
func inContainer() bool {
	if v := os.Getenv("RCM_IN_CONTAINER"); v != "" {
		return v != "0" && !strings.EqualFold(v, "false")
	}
	for _, f := range []string{"/.dockerenv", "/run/.containerenv"} {
		if _, err := os.Stat(f); err == nil {
			return true
		}
	}
	for _, f := range []string{"/proc/1/cgroup", "/proc/self/cgroup"} {
		if data, err := os.ReadFile(f); err == nil {
			c := string(data)
			for _, k := range []string{"docker", "kubepods", "containerd", "lxc"} {
				if strings.Contains(c, k) {
					return true
				}
			}
		}
	}
	return false
}

// Installable 当前形态能否自我替换：桌面版可以，独立运行的服务端二进制可以，容器内不行
func Installable() bool {
	return desktopMode || !containerMode
}

// InContainer 供 API / 前端解释「为什么不能自动升级」
func InContainer() bool { return containerMode }

func updateDir() string { return filepath.Join(rootDir, "updates") }

func cacheFile() string { return filepath.Join(updateDir(), "latest.json") }

func repoName() string {
	if v := os.Getenv("RCM_UPDATE_REPO"); v != "" {
		return v
	}
	return DefaultRepo
}

func Mode() string {
	if desktopMode {
		return "desktop"
	}
	if containerMode {
		return "container"
	}
	return "server"
}

// Current 当前版本
func Current() string { return currentVer }

// Compare 比较两个版本号（去掉前缀 v，按数字逐段比，忽略 -rc.1 之类的后缀）。
// 返回 -1 / 0 / 1；任一方无法解析时按字符串相等判断。
func Compare(a, b string) int {
	pa, oka := parseVer(a)
	pb, okb := parseVer(b)
	// 开发构建（version=dev）永远算旧版本，避免开发机被提示「有新版」后误升级
	if !oka && strings.EqualFold(strings.TrimSpace(a), "dev") {
		return -1
	}
	if !okb && strings.EqualFold(strings.TrimSpace(b), "dev") {
		return 1
	}
	if !oka || !okb {
		switch {
		case a == b:
			return 0
		case a < b:
			return -1
		default:
			return 1
		}
	}
	n := len(pa)
	if len(pb) > n {
		n = len(pb)
	}
	for i := 0; i < n; i++ {
		var x, y int
		if i < len(pa) {
			x = pa[i]
		}
		if i < len(pb) {
			y = pb[i]
		}
		if x != y {
			if x < y {
				return -1
			}
			return 1
		}
	}
	return 0
}

func parseVer(v string) ([]int, bool) {
	v = strings.TrimSpace(v)
	v = strings.TrimPrefix(strings.TrimPrefix(v, "v"), "V")
	if i := strings.IndexAny(v, "-+"); i >= 0 {
		v = v[:i]
	}
	if v == "" {
		return nil, false
	}
	parts := strings.Split(v, ".")
	out := make([]int, 0, len(parts))
	for _, p := range parts {
		if p == "" {
			return nil, false
		}
		n, err := strconv.Atoi(p)
		if err != nil {
			return nil, false
		}
		out = append(out, n)
	}
	return out, true
}

// AssetFor 选出当前平台的桌面版发布包
func AssetFor(rel *Release, goos, goarch string) *Asset {
	return assetWithPrefix(rel, DesktopAssetPrefix, goos, goarch)
}

// ServerAssetFor 选出命令行版（服务模式）的发布包
func ServerAssetFor(rel *Release, goos, goarch string) *Asset {
	return assetWithPrefix(rel, ServerAssetPrefix, goos, goarch)
}

func assetWithPrefix(rel *Release, prefix, goos, goarch string) *Asset {
	if rel == nil {
		return nil
	}
	if goos == "" {
		goos = runtime.GOOS
	}
	if goarch == "" {
		goarch = runtime.GOARCH
	}
	want := fmt.Sprintf("_%s_%s", goos, goarch)
	var candidates []Asset
	for _, a := range rel.Assets {
		if !strings.HasPrefix(a.Name, prefix) {
			continue
		}
		// 服务端前缀同时是桌面版 / 工具箱的前缀段，这里按后缀精确匹配排除
		if prefix == ServerAssetPrefix &&
			(strings.HasPrefix(a.Name, DesktopAssetPrefix) || strings.Contains(a.Name, "-toolbox_")) {
			continue
		}
		if !strings.Contains(a.Name, want) {
			continue
		}
		candidates = append(candidates, a)
	}
	if len(candidates) == 0 {
		return nil
	}
	// 同一平台理论上只有一个；万一有多个，按名字排序取第一个，保证行为稳定
	sort.Slice(candidates, func(i, j int) bool { return candidates[i].Name < candidates[j].Name })
	c := candidates[0]
	return &c
}

type ghRelease struct {
	TagName     string    `json:"tag_name"`
	Name        string    `json:"name"`
	Body        string    `json:"body"`
	HTMLURL     string    `json:"html_url"`
	PublishedAt time.Time `json:"published_at"`
	Assets      []struct {
		Name string `json:"name"`
		Size int64  `json:"size"`
		URL  string `json:"browser_download_url"`
	} `json:"assets"`
}

// Check 查询最新版本。force=false 且缓存未过期时直接用缓存。
func Check(ctx context.Context, force bool) Status {
	mu.Lock()
	st := state
	mu.Unlock()

	out := Status{
		Current:  currentVer,
		Repo:     repoName(),
		Mode:     Mode(),
		GOOS:     runtime.GOOS,
		GOARCH:   runtime.GOARCH,
		Download: st,
	}
	if currentVer == "" || currentVer == "dev" {
		out.Error = "dev build: update check skipped"
		return out
	}

	var rel Release
	cached := false
	if !force {
		if r, at, ok := readCache(); ok && time.Since(at) < CacheTTL {
			rel, cached = r, true
		}
	}
	if rel.Tag == "" {
		r, err := fetchLatest(ctx)
		if err != nil {
			out.Error = err.Error()
			// 网络不通时回落到缓存（即使过期），至少还能提示用户有新版
			if old, at, ok := readCache(); ok {
				rel, cached = old, true
				out.Error = ""
				out.CheckedAt = at
			}
			if rel.Tag == "" {
				return out
			}
		} else {
			rel = r
			writeCache(rel)
		}
	}

	out.Checked = true
	if out.CheckedAt.IsZero() {
		out.CheckedAt = time.Now()
	}
	out.Cached = cached
	out.Latest = rel.Version
	out.Notes = rel.Notes
	out.HTMLURL = rel.HTMLURL
	out.PublishedAt = rel.Published
	out.AllAssets = rel.Assets
	out.HasUpdate = Compare(rel.Version, currentVer) > 0
	asset := AssetFor(&rel, "", "")
	if !desktopMode {
		asset = ServerAssetFor(&rel, "", "")
	}
	if asset != nil {
		out.Asset = asset
		out.Installable = Installable()
	}
	out.Container = containerMode
	return out
}

func fetchLatest(ctx context.Context) (Release, error) {
	url := "https://api.github.com/repos/" + repoName() + "/releases/latest"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return Release{}, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "remote-connect-manager/"+currentVer)
	resp, err := client.Do(req)
	if err != nil {
		return Release{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return Release{}, fmt.Errorf("还没有发布版本（%s）", repoName())
	}
	if resp.StatusCode != http.StatusOK {
		return Release{}, fmt.Errorf("GitHub API %s", resp.Status)
	}
	var gr ghRelease
	if err := json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(&gr); err != nil {
		return Release{}, err
	}
	rel := Release{
		Tag:       gr.TagName,
		Version:   strings.TrimPrefix(gr.TagName, "v"),
		Name:      gr.Name,
		Notes:     strings.TrimSpace(gr.Body),
		HTMLURL:   gr.HTMLURL,
		Published: gr.PublishedAt,
	}
	for _, a := range gr.Assets {
		rel.Assets = append(rel.Assets, Asset{Name: a.Name, Size: a.Size, URL: a.URL})
	}
	return rel, nil
}

func readCache() (Release, time.Time, bool) {
	data, err := os.ReadFile(cacheFile())
	if err != nil {
		return Release{}, time.Time{}, false
	}
	var wrap struct {
		Release
		SavedAt time.Time `json:"saved_at"`
	}
	if json.Unmarshal(data, &wrap) != nil {
		return Release{}, time.Time{}, false
	}
	return wrap.Release, wrap.SavedAt, true
}

func writeCache(rel Release) {
	_ = os.MkdirAll(updateDir(), 0o755)
	wrap := struct {
		Release
		SavedAt time.Time `json:"saved_at"`
	}{Release: rel, SavedAt: time.Now()}
	if data, err := json.MarshalIndent(wrap, "", "  "); err == nil {
		_ = os.WriteFile(cacheFile(), data, 0o644)
	}
}

func contextWithTimeout(d time.Duration) (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.Background(), d)
}

func setState(fn func(*DownloadState)) DownloadState {
	mu.Lock()
	defer mu.Unlock()
	fn(&state)
	state.Updated = time.Now()
	return state
}

// State 当前下载/安装状态
func State() DownloadState {
	mu.Lock()
	defer mu.Unlock()
	return state
}

// Reset 出错后允许重试
func Reset() {
	setState(func(s *DownloadState) { *s = DownloadState{State: "idle"} })
}

// DownloadAsset 后台下载 + 校验 + 解包，状态通过 State() 查询。
// 重复调用时若已有任务在跑则直接返回当前状态。
// DownloadAsset 后台下载并解包。内部自己管 30 分钟超时，不依赖调用方的
// 请求 ctx —— HTTP handler 一返回 request ctx 就会被取消，会把下载打断。
func DownloadAsset(a Asset) DownloadState {
	select {
	case queue <- struct{}{}:
		// 拿到并发令牌，真正开始
	default:
		return State() // 已经在下载/安装
	}
	st := setState(func(s *DownloadState) {
		*s = DownloadState{State: "downloading", Asset: a.Name, Total: a.Size}
	})
	go func() {
		defer func() { <-queue }()
		ctx, cancel := contextWithTimeout(30 * time.Minute)
		defer cancel()
		// GitHub 的 release 资源域名偶发等首包超时，重试 3 次再报错
		var err error
		for attempt := 1; attempt <= 3; attempt++ {
			if err = downloadAndStage(ctx, a); err == nil {
				break
			}
			if ctx.Err() != nil {
				break
			}
			os.Remove(filepath.Join(updateDir(), a.Name) + ".part")
			setState(func(s *DownloadState) {
				s.Message = fmt.Sprintf("第 %d 次下载失败，正在重试：%s", attempt, err)
			})
			time.Sleep(time.Duration(attempt) * 2 * time.Second)
		}
		if err != nil {
			setState(func(s *DownloadState) {
				s.State = "error"
				s.Message = err.Error()
			})
			return
		}
		setState(func(s *DownloadState) {
			s.State = "ready"
			s.Percent = 100
			s.Message = ""
		})
	}()
	return st
}

func downloadAndStage(ctx context.Context, a Asset) error {
	if err := os.MkdirAll(updateDir(), 0o755); err != nil {
		return err
	}
	archive := filepath.Join(updateDir(), a.Name)
	part := archive + ".part"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, a.URL, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "remote-connect-manager/"+currentVer)
	resp, err := dlClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("下载失败：%s", resp.Status)
	}
	f, err := os.Create(part)
	if err != nil {
		return err
	}
	h := sha256.New()
	total := resp.ContentLength
	if total <= 0 {
		total = a.Size
	}
	buf := make([]byte, 128<<10)
	var done int64
	last := time.Now()
	for {
		n, rerr := resp.Body.Read(buf)
		if n > 0 {
			if _, werr := f.Write(buf[:n]); werr != nil {
				f.Close()
				return werr
			}
			h.Write(buf[:n])
			done += int64(n)
			if time.Since(last) > 200*time.Millisecond {
				last = time.Now()
				pct := 0
				if total > 0 {
					pct = int(done * 100 / total)
				}
				setState(func(s *DownloadState) {
					s.Bytes = done
					s.Total = total
					s.Percent = pct
				})
			}
		}
		if rerr == io.EOF {
			break
		}
		if rerr != nil {
			f.Close()
			return rerr
		}
	}
	if err := f.Close(); err != nil {
		return err
	}
	sum := hex.EncodeToString(h.Sum(nil))
	if a.Size > 0 && done != a.Size {
		return fmt.Errorf("大小不符：期望 %d，实际 %d", a.Size, done)
	}
	// 发布流水线会附带 SHA256SUMS；有就核对，没有就跳过（老版本发布物）
	if err := verifyChecksum(ctx, a.Name, sum); err != nil {
		return err
	}
	if err := os.Rename(part, archive); err != nil {
		return err
	}
	if err := stage(archive); err != nil {
		return err
	}
	setState(func(s *DownloadState) {
		s.Path = archive
		s.Verified = true
	})
	return nil
}

func verifyChecksum(ctx context.Context, name, sum string) error {
	var url string
	rel, _, ok := readCache()
	if ok {
		for _, a := range rel.Assets {
			if strings.EqualFold(a.Name, "SHA256SUMS") || strings.EqualFold(a.Name, "sha256sums.txt") {
				url = a.URL
			}
		}
	}
	if url == "" {
		return nil // 没有校验文件时跳过（不阻断升级）
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil
	}
	req.Header.Set("User-Agent", "remote-connect-manager/"+currentVer)
	resp, err := dlClient.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil
	}
	for _, line := range strings.Split(string(data), "\n") {
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		want := fields[0]
		file := strings.TrimPrefix(fields[len(fields)-1], "./")
		if !strings.EqualFold(file, name) {
			continue
		}
		if !strings.EqualFold(want, sum) {
			return fmt.Errorf("SHA256 校验失败：发布包可能损坏或不是官方产物")
		}
		return nil
	}
	return nil
}

// stage 解包到 updates/staged，并确认里面确实是本平台的发布物
func stage(archive string) error {
	dst := filepath.Join(updateDir(), "staged")
	if err := os.RemoveAll(dst); err != nil {
		return err
	}
	if err := os.MkdirAll(dst, 0o755); err != nil {
		return err
	}
	var err error
	switch {
	case strings.HasSuffix(archive, ".zip"):
		err = unzip(archive, dst)
	case strings.HasSuffix(archive, ".tar.gz"), strings.HasSuffix(archive, ".tgz"):
		err = untgz(archive, dst)
	default:
		return fmt.Errorf("不支持的发布包格式：%s", filepath.Base(archive))
	}
	if err != nil {
		return err
	}
	if _, err := stagedTarget(dst); err != nil {
		return err
	}
	return nil
}

func unzip(src, dst string) error {
	zr, err := zip.OpenReader(src)
	if err != nil {
		return err
	}
	defer zr.Close()
	for _, f := range zr.File {
		name := filepath.Clean(f.Name)
		if strings.HasPrefix(name, "..") || filepath.IsAbs(name) {
			return fmt.Errorf("压缩包内路径异常：%s", f.Name)
		}
		target := filepath.Join(dst, name)
		if !strings.HasPrefix(target, dst+string(os.PathSeparator)) && target != dst {
			return fmt.Errorf("压缩包内路径异常：%s", f.Name)
		}
		if f.FileInfo().IsDir() {
			if err := os.MkdirAll(target, 0o755); err != nil {
				return err
			}
			continue
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		rc, err := f.Open()
		if err != nil {
			return err
		}
		w, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, f.Mode()|0o600)
		if err != nil {
			rc.Close()
			return err
		}
		_, err = io.Copy(w, io.LimitReader(rc, 1<<31))
		rc.Close()
		w.Close()
		if err != nil {
			return err
		}
	}
	return nil
}

func untgz(src, dst string) error {
	f, err := os.Open(src)
	if err != nil {
		return err
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		return err
	}
	defer gz.Close()
	tr := tar.NewReader(gz)
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
		name := filepath.Clean(hdr.Name)
		if strings.HasPrefix(name, "..") || filepath.IsAbs(name) {
			return fmt.Errorf("压缩包内路径异常：%s", hdr.Name)
		}
		target := filepath.Join(dst, name)
		if !strings.HasPrefix(target, dst+string(os.PathSeparator)) && target != dst {
			return fmt.Errorf("压缩包内路径异常：%s", hdr.Name)
		}
		switch hdr.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(target, 0o755); err != nil {
				return err
			}
		case tar.TypeReg:
			if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
				return err
			}
			w, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, os.FileMode(hdr.Mode)|0o600)
			if err != nil {
				return err
			}
			if _, err := io.Copy(w, io.LimitReader(tr, 1<<31)); err != nil {
				w.Close()
				return err
			}
			w.Close()
		}
	}
}

// stagedTarget 返回解包目录里「应该被安装的东西」：
// macOS 是 RemoteConnectManager.app，Windows / Linux 是可执行文件
func stagedTarget(dir string) (string, error) {
	if desktopMode {
		if runtime.GOOS == "darwin" {
			app := filepath.Join(dir, "RemoteConnectManager.app")
			if fi, err := os.Stat(app); err == nil && fi.IsDir() {
				return app, nil
			}
			return "", fmt.Errorf("桌面版发布包里没有 RemoteConnectManager.app")
		}
		for _, name := range []string{"remote-connect-manager-desktop", "remote-connect-manager-desktop.exe"} {
			p := filepath.Join(dir, name)
			if fi, err := os.Stat(p); err == nil && !fi.IsDir() {
				return p, nil
			}
		}
		return "", fmt.Errorf("桌面版发布包里没有可执行文件")
	}
	// 命令行版：包里是服务端二进制（macOS 也一样，不是 .app）
	for _, name := range []string{"remote-connect-manager", "remote-connect-manager.exe"} {
		p := filepath.Join(dir, name)
		if fi, err := os.Stat(p); err == nil && !fi.IsDir() {
			return p, nil
		}
	}
	return "", fmt.Errorf("命令行版发布包里没有 remote-connect-manager 可执行文件")
}
