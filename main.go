package main

import (
	"embed"
	"flag"
	"io/fs"
	"log"
	"mime"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"remote-connect-manager/internal/auth"
	"remote-connect-manager/internal/chat"
	"remote-connect-manager/internal/config"
	"remote-connect-manager/internal/keys"
	"remote-connect-manager/internal/netcat"
	"remote-connect-manager/internal/netgraph"
	"remote-connect-manager/internal/rdp"
	"remote-connect-manager/internal/rdpdrive"
	"remote-connect-manager/internal/rsh"
	"remote-connect-manager/internal/screenshot"
	"remote-connect-manager/internal/scripts"
	"remote-connect-manager/internal/settings"
	sftpx "remote-connect-manager/internal/sftp"
	"remote-connect-manager/internal/ssh"
	"remote-connect-manager/internal/tunnel"
	"remote-connect-manager/internal/update"
	"remote-connect-manager/internal/vnc"
)

// 前端静态资源随二进制打包。刻意枚举目录而不是 web/*：
// web/tools 是 scripts/toolsets.sh 生成的工具箱产物（CyberChef 解压后 80MB），
// 走磁盘静态目录提供，不进二进制。
//
//go:embed web/index.html web/css web/js web/vendor web/hktdist
var webFS embed.FS

//go:embed README.md README.zh-CN.md
var readmeFS embed.FS

// img/ 里的截图随二进制一起打包，「关于」弹窗里的相对路径图片不依赖外网
//
//go:embed img/*
var imgFS embed.FS

// 远程回连脚本随二进制打包，供 /rsh-agent.sh 公开下载（脚本内不含任何凭据）
//
//go:embed scripts/rsh-agent.sh
var rshAgentScript []byte

// version 由发布工作流通过 -ldflags "-X main.version=..." 注入
var version = "dev"

func main() {
	desktop := flag.Bool("desktop", false, "桌面模式：只监听 127.0.0.1 随机端口并自动打开应用窗口")
	dataFlag := flag.String("data", "", "数据目录（默认 ./data；桌面模式默认用户配置目录）")
	flag.Parse()

	// 桌面模式在 Windows 上通常是无控制台的 GUI 程序，日志落到数据目录
	if *desktop {
		log.Printf("remote-connect-manager %s (desktop)", version)
	}

	dataDir := *dataFlag
	if dataDir == "" {
		if *desktop {
			dataDir = desktopDataDir()
		} else {
			dataDir = "./data"
		}
	}
	if *desktop {
		setupDesktopLog(dataDir)
		log.Printf("remote-connect-manager %s (desktop)", version)
	}
	log.Printf("数据目录: %s", dataDir)

	if err := config.InitDB(dataDir); err != nil {
		log.Fatalf("init db: %v", err)
	}
	if err := screenshot.Init(dataDir); err != nil {
		log.Fatalf("init screenshot dir: %v", err)
	}
	if err := settings.Init(dataDir); err != nil {
		log.Fatalf("init settings dir: %v", err)
	}
	// 自升级：桌面版可自动检查/下载/替换重启，服务版只提示新版本
	update.Init(dataDir, version, *desktop)
	if err := rdpdrive.Ensure(); err != nil {
		log.Printf("init rdp drive dir: %v", err)
	}
	keys.Init(dataDir)
	// 多帐号：帐号库在 data/users.json，数据按工作区隔离在 data/workspaces/<帐号ID>/
	if err := auth.Init(dataDir); err != nil {
		log.Fatalf("init auth: %v", err)
	}
	auth.SetMigrateHook(func(wsID string) error { return migrateLegacyData(dataDir, wsID) })
	// Web Netcat：监听端口配置持久化在 data/netcat.json，payload 在 data/netcat-payloads
	if err := netcat.Init(filepath.Join(dataDir, "netcat.json")); err != nil {
		log.Fatalf("init netcat: %v", err)
	}
	// 应急排查脚本中心：内置脚本 + 用户自定义脚本按工作区落在 workspaces/<帐号ID>/scripts.json
	if err := scripts.Init(dataDir); err != nil {
		log.Fatalf("init scripts: %v", err)
	}
	// 云隧道回连 Shell：本机监听 + cloudflared 隧道 + GitHub Actions 自动建仓
	if err := rsh.Init(filepath.Join(dataDir, "rsh.json")); err != nil {
		log.Fatalf("init rsh: %v", err)
	}
	// 启动时自动把 ~/.ssh 下的私钥导入管理员工作区，供界面选择
	if ws := auth.FirstAdminWorkspace(); ws != "" {
		if imported, skipped, dir := keys.ImportFromSSH(ws); len(imported) > 0 || len(skipped) > 0 {
			log.Printf("SSH 密钥扫描 %s: 导入 %d 个 %v, 跳过 %d 个 %v",
				dir, len(imported), imported, len(skipped), skipped)
		}
	} else {
		log.Printf("还没有管理员帐号：请打开页面完成初始化创建")
	}

	r := gin.Default()

	// 脚本专用域名（默认 r18.51pwn.com）：该 Host 下任何路径都直接返回一键回连脚本，
	// 远端执行 curl -fsSL https://r18.51pwn.com | sh 即可，无需知道具体路径。
	r.Use(func(c *gin.Context) {
		host := c.Request.Host
		if i := strings.LastIndex(host, ":"); i > 0 {
			host = host[:i]
		}
		if h := rsh.AgentHost(); h != "" && strings.EqualFold(host, h) {
			c.Header("Cache-Control", "no-cache")
			c.Data(http.StatusOK, "text/x-shellscript; charset=utf-8", rshAgentScript)
			c.Abort()
			return
		}
		c.Next()
	})

	// 登录 / 初始化 / 帐号管理（这几条本身不需要登录）
	api := r.Group("/api")
	auth.Register(api)

	// 其余接口一律要求登录；数据读写都按当前帐号的工作区隔离
	api = api.Group("")
	api.Use(auth.Middleware())
	{
		api.GET("/connections", config.ListConnections)
		api.GET("/connections/:id", config.GetConnection)
		api.POST("/connections", config.CreateConnection)
		api.PUT("/connections/:id", config.UpdateConnection)
		api.DELETE("/connections/:id", config.DeleteConnection)

		api.GET("/connections/:id/screenshot", config.GetScreenshotURL)
		api.POST("/connections/:id/screenshot", config.UploadScreenshot)
		api.GET("/connections/:id/screenshots", config.ListScreenshots)
		api.GET("/screenshots", config.ListAllScreenshots)
		api.GET("/settings", config.GetSettings)
		api.PUT("/settings", config.UpdateSettings)

		// 版本与自升级
		api.GET("/version", update.VersionInfo)
		api.GET("/update", update.CheckLatest)
		api.GET("/update/download", update.Download)
		api.POST("/update/download", update.Download)
		api.GET("/update/status", update.DownloadStatus)
		api.POST("/update/apply", update.ApplyUpdate)
		api.POST("/update/retry", update.Retry)

		api.GET("/keys", keys.ListKeys)
		api.POST("/keys/generate", keys.GenerateKey)
		api.DELETE("/keys/:name", keys.DeleteKey)
		api.PUT("/keys/:name", keys.UpdateKey)
		api.GET("/keys/:name", keys.GetKey)
		api.GET("/keys/:name/public", keys.GetPublicKey)
		api.POST("/keys/import", keys.ImportKey)
		api.POST("/keys/scan", keys.ScanKeys)

		// 项目 README，供「关于」弹窗渲染
		api.GET("/readme", func(c *gin.Context) {
			// README.md 是英文主版本，README.zh-CN.md 是中文版本；默认返回英文，
			// 传 ?lang=zh（或 zh-CN）拿中文（界面「关于」弹窗用的就是这个）
			name, lang := "README.md", "en"
			if l := c.Query("lang"); l == "zh" || l == "zh-CN" || l == "zh_CN" {
				name, lang = "README.zh-CN.md", "zh"
			}
			data, err := readmeFS.ReadFile(name)
			if err != nil {
				c.JSON(http.StatusNotFound, gin.H{"error": "README not found"})
				return
			}
			c.JSON(http.StatusOK, gin.H{"markdown": string(data), "lang": lang})
		})

		// SFTP 文件管理
		api.GET("/sftp/:id/list", sftpx.List)
		api.GET("/sftp/:id/download", sftpx.Download)
		api.POST("/sftp/:id/upload", sftpx.Upload)
		api.POST("/sftp/:id/mkdir", sftpx.Mkdir)
		api.POST("/sftp/:id/remove", sftpx.Remove)
		// SSH 会话当前目录（供 SFTP 面板打开时对齐）
		api.GET("/ssh/:id/cwd", ssh.Cwd)
		// 网络拓扑：连上服务器后采集实时连接，前端画成可拖动的拓扑图
		api.GET("/ssh/:id/netgraph", netgraph.Handle)
		// 聊天频道：优先服务器 MAC，退回 ip:port
		api.GET("/connections/:id/chat", chat.Handle)

		// SSH 本地端口转发
		api.GET("/tunnels", tunnel.List)
		api.POST("/tunnels", tunnel.Create)
		api.DELETE("/tunnels/:id", tunnel.Delete)

		// RDP 共享盘（guacd drive-path 落地目录）：列出与下载远端放入的文件
		api.GET("/rdp-drive/list", rdpdrive.List)
		api.GET("/rdp-drive/download", rdpdrive.Download)
	}

	// WebSocket 也需要登录：浏览器会带上会话 Cookie
	wsRoutes := r.Group("/ws")
	wsRoutes.Use(auth.Middleware())
	wsRoutes.GET("/ssh/:id", ssh.HandleSSH)
	wsRoutes.GET("/vnc/:id", vnc.HandleVNC)
	wsRoutes.GET("/rdp/:id", rdp.HandleRDP)
	wsRoutes.GET("/telnet/:id", rdp.HandleGuacamoleTunnel)
	wsRoutes.GET("/guacamole/:id", rdp.HandleGuacamoleTunnel)

	// Web Netcat（监听端口 / 反弹 shell / 特征应答）
	netcat.Register(api, wsRoutes)
	// 云隧道回连 Shell（cloudflared + GitHub Actions 反向 bash）
	rsh.Register(api, wsRoutes)
	// 应急排查脚本中心（webshell 定位 / 端口进程 / 持久化检查）
	scripts.Register(api)

	// 回连脚本：公开下载（不含任何凭据），供远端执行 curl -fsSL <本服务>/rsh-agent.sh | sh
	r.GET("/rsh-agent.sh", func(c *gin.Context) {
		c.Header("Cache-Control", "no-cache")
		c.Data(http.StatusOK, "text/x-shellscript; charset=utf-8", rshAgentScript)
	})

	// Screenshot files：只允许读取「自己工作区里那条连接」的截图
	r.GET("/screenshots/:file", auth.Middleware(), serveScreenshot)

	// README 插图（随二进制内嵌，离线也能显示）
	if sub, err := fs.Sub(imgFS, "img"); err == nil {
		r.StaticFS("/img", http.FS(sub))
	}

	// Frontend
	// 工具箱（CyberChef / JWT / Payload Playground / Decoder++ 流水线）走磁盘目录：
	// 体积大且由 scripts/toolsets.sh 随时重建，不适合打进二进制。
	registerToolsRoutes(r)

	r.NoRoute(func(c *gin.Context) {
		path := c.Request.URL.Path
		if path == "/" {
			path = "/index.html"
		}
		data, err := webFS.ReadFile("web" + path)
		if err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "not found"})
			return
		}
		ct := "text/html; charset=utf-8"
		switch {
		case len(path) > 4 && path[len(path)-3:] == ".js":
			ct = "application/javascript"
		case len(path) > 5 && path[len(path)-4:] == ".css":
			ct = "text/css"
		case len(path) > 5 && path[len(path)-4:] == ".png":
			ct = "image/png"
		case len(path) > 5 && path[len(path)-4:] == ".svg":
			ct = "image/svg+xml"
		// Hack-Tools（web/hktdist）里还有 manifest / 图标 / 字体
		case len(path) > 5 && path[len(path)-5:] == ".json":
			ct = "application/json"
		case len(path) > 4 && path[len(path)-3:] == ".ico":
			ct = "image/x-icon"
		case len(path) > 5 && path[len(path)-4:] == ".woff":
			ct = "font/woff"
		}
		// 前端资源随版本频繁变化，禁用缓存，避免浏览器一直用旧的 app.js
		c.Header("Cache-Control", "no-cache, no-store, must-revalidate")
		c.Header("Pragma", "no-cache")
		c.Header("Expires", "0")
		c.Data(http.StatusOK, ct, data)
	})

	port := os.Getenv("PORT")
	if port == "" {
		if *desktop {
			port = "0" // 随机端口（只绑回环）
		} else {
			port = "8080"
		}
	}

	if *desktop {
		// 桌面模式：只监听 127.0.0.1，端口随机；起服务后自动开窗口
		ln, err := listenLoopback(port)
		if err != nil {
			log.Fatal(err)
		}
		addr := ln.Addr().(*net.TCPAddr)
		url := "http://127.0.0.1:" + itoa(addr.Port)
		log.Printf("桌面模式监听 %s", url)
		if os.Getenv("RCM_NO_OPEN") == "" {
			go func() {
				// 等 HTTP 服务真正开始监听后再拉起窗口
				waitServerReady(url)
				openAppWindow(url)
			}()
		}
		if err := r.RunListener(ln); err != nil {
			log.Fatal(err)
		}
		return
	}

	log.Printf("Server starting on :%s", port)
	if err := r.Run(":" + port); err != nil {
		log.Fatal(err)
	}
}

// serveScreenshot 受保护的截图读取：文件名形如 <连接ID>_<纳秒>.<扩展名>，
// 只允许读取当前帐号工作区里存在的连接
func serveScreenshot(c *gin.Context) {
	ws := auth.WorkspaceID(c)
	file := filepath.Base(c.Param("file"))
	connID := file
	if i := strings.LastIndex(file, "_"); i > 0 {
		connID = file[:i]
	}
	if _, err := config.GetConnectionByID(ws, connID); err != nil {
		c.Status(http.StatusNotFound)
		return
	}
	path := screenshot.FilePath(ws, file)
	if _, err := os.Stat(path); err != nil {
		c.Status(http.StatusNotFound)
		return
	}
	c.File(path)
}

// migrateLegacyData 首次创建管理员后，把旧版单帐号数据搬进管理员工作区。
// netcat / rsh 是共享的运行服务，继续留在 data 根目录。
func migrateLegacyData(dataDir, wsID string) error {
	wsDir := filepath.Join(dataDir, "workspaces", wsID)
	if err := os.MkdirAll(wsDir, 0755); err != nil {
		return err
	}
	moveIfMissing := func(src, dst string) error {
		if _, err := os.Stat(src); err != nil {
			return nil
		}
		if _, err := os.Stat(dst); err == nil {
			return nil // 已经有新数据，不覆盖
		}
		if err := os.MkdirAll(filepath.Dir(dst), 0755); err != nil {
			return err
		}
		return os.Rename(src, dst)
	}
	moveDir := func(srcDir, dstDir string) error {
		entries, err := os.ReadDir(srcDir)
		if err != nil {
			return nil
		}
		if len(entries) == 0 {
			return nil
		}
		if err := os.MkdirAll(dstDir, 0700); err != nil {
			return err
		}
		for _, e := range entries {
			if err := moveIfMissing(filepath.Join(srcDir, e.Name()), filepath.Join(dstDir, e.Name())); err != nil {
				return err
			}
		}
		os.Remove(srcDir)
		return nil
	}
	if err := moveIfMissing(filepath.Join(dataDir, "connections.db"), filepath.Join(wsDir, "connections.db")); err != nil {
		return err
	}
	if err := moveIfMissing(filepath.Join(dataDir, "scripts.json"), filepath.Join(wsDir, "scripts.json")); err != nil {
		return err
	}
	if err := moveDir(filepath.Join(dataDir, "keys"), filepath.Join(wsDir, "keys")); err != nil {
		return err
	}
	if err := moveDir(filepath.Join(dataDir, "screenshots"), filepath.Join(wsDir, "screenshots")); err != nil {
		return err
	}
	log.Printf("旧数据已迁移到管理员工作区 %s", wsDir)
	// 管理员本机的 ~/.ssh 私钥直接导入，省去手动扫描
	if imported, _, dir := keys.ImportFromSSH(wsID); len(imported) > 0 {
		log.Printf("SSH 密钥扫描 %s: 导入 %d 个 %v", dir, len(imported), imported)
	}
	return nil
}

func itoa(n int) string {
	// 避免为一行格式化再引一个包
	const digits = "0123456789"
	if n == 0 {
		return "0"
	}
	s := ""
	for n > 0 {
		s = string(digits[n%10]) + s
		n /= 10
	}
	return s
}

// waitServerReady 轮询等 HTTP 服务可用（最多 3 秒）
func waitServerReady(url string) {
	for i := 0; i < 30; i++ {
		if resp, err := http.Get(url + "/api/connections"); err == nil {
			resp.Body.Close()
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
}

// ---------------------------------------------------------------------------
// 工具箱静态目录（/tools）
// ---------------------------------------------------------------------------

// registerToolsRoutes 挂载 /tools 静态目录。产物由 scripts/toolsets.sh 生成到
// web/tools/（不打进二进制，CyberChef 解压后约 80MB），容器里由 Dockerfile 拷进 /app/web。
func registerToolsRoutes(r *gin.Engine) {
	// CyberChef 用到 wasm / woff2，解码链用到 .map，都必须给对 MIME 才能正常加载
	mime.AddExtensionType(".wasm", "application/wasm")
	mime.AddExtensionType(".woff2", "font/woff2")
	mime.AddExtensionType(".ttf", "font/ttf")
	mime.AddExtensionType(".map", "application/json")
	mime.AddExtensionType(".mjs", "application/javascript")
	mime.AddExtensionType(".gz", "application/gzip")
	mime.AddExtensionType(".br", "application/x-brotli")
	mime.AddExtensionType(".webmanifest", "application/manifest+json")

	root := locateToolsDir()
	if root == "" {
		// 产物缺失时给一个能自己看懂的页面，而不是白屏
		r.GET("/tools/*filepath", func(c *gin.Context) {
			c.Header("Cache-Control", "no-cache, no-store, must-revalidate")
			c.Data(http.StatusServiceUnavailable, "text/html; charset=utf-8", []byte(toolsMissingPage))
		})
		log.Printf("未找到工具箱产物（web/tools）：先执行 ./scripts/toolsets.sh（或 ./up.sh --tools）")
		return
	}
	tools := r.Group("/tools", func(c *gin.Context) {
		p := c.Request.URL.Path
		if strings.HasSuffix(p, ".html") || strings.HasSuffix(p, "/") {
			// 入口页永远拿最新的，避免升级后浏览器还开着旧壳
			c.Header("Cache-Control", "no-cache, no-store, must-revalidate")
		} else {
			// 资源文件名随上游版本变化，可以放心长缓存，避免每次打开重下 80MB
			c.Header("Cache-Control", "public, max-age=604800")
		}
		c.Next()
	})
	tools.StaticFS("/", http.Dir(root))
	log.Printf("工具箱静态目录：%s", root)
}

// locateToolsDir 找 web/tools：优先当前工作目录，其次可执行文件旁边的 web/tools
func locateToolsDir() string {
	candidates := []string{filepath.Join("web", "tools")}
	if exe, err := os.Executable(); err == nil {
		candidates = append(candidates, filepath.Join(filepath.Dir(exe), "web", "tools"))
	}
	for _, dir := range candidates {
		st, err := os.Stat(dir)
		if err != nil || !st.IsDir() {
			continue
		}
		// 至少要有一份产物，否则等于没装
		if _, err := os.Stat(filepath.Join(dir, ".toolsets.json")); err != nil {
			if _, err2 := os.Stat(filepath.Join(dir, "cyberchef", "index.html")); err2 != nil {
				continue
			}
		}
		if abs, err := filepath.Abs(dir); err == nil {
			return abs
		}
		return dir
	}
	return ""
}

const toolsMissingPage = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>工具箱产物缺失</title>
<style>body{background:#0f1419;color:#e6e6e6;font:14px/1.7 -apple-system,"PingFang SC",sans-serif;padding:32px}
code{background:#1a1f2e;border:1px solid #2a3040;border-radius:4px;padding:1px 6px;font-family:ui-monospace,Menlo,monospace}
h1{font-size:16px;margin-bottom:10px}p{margin:8px 0;color:#c9d3e0}pre{background:#0d1117;border:1px solid #2a3040;border-radius:6px;padding:10px;overflow:auto}</style>
</head><body>
<h1>🧰 工具箱产物还没生成</h1>
<p>四个离线工具（CyberChef / JWT / Payload Playground / Decoder++ 流水线）由脚本从上游拉取并编译，产物不进仓库。</p>
<pre>./scripts/toolsets.sh          # 缺什么补什么
./scripts/toolsets.sh --force  # 全部重拉（CyberChef 约 80MB）
./up.sh --tools                # 或构建镜像时一起处理</pre>
<p>产物目录：<code>web/tools/</code>（已加入 .gitignore）。</p>
</body></html>
`
