package update

import (
	"net/http"
	"os"
	goruntime "runtime"
	"time"

	"github.com/gin-gonic/gin"
)

// VersionInfo 前端启动时拿一次，判断要不要做更新检查
func VersionInfo(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{
		"version":     Current(),
		"mode":        Mode(),
		"goos":        goruntime.GOOS,
		"goarch":      goruntime.GOARCH,
		"repo":        repoName(),
		"container":   InContainer(),
		"installable": Installable(),
	})
}

// CheckLatest GET /api/update?force=1
func CheckLatest(c *gin.Context) {
	force := c.Query("force") == "1" || c.Query("force") == "true"
	ctx, cancel := contextWithTimeout(25 * time.Second)
	defer cancel()
	c.JSON(http.StatusOK, Check(ctx, force))
}

// Download GET/POST /api/update/download
func Download(c *gin.Context) {
	st := State()
	if st.State == "downloading" || st.State == "installing" {
		c.JSON(http.StatusOK, st)
		return
	}
	if st.State == "ready" {
		c.JSON(http.StatusOK, st)
		return
	}
	res := Check(c.Request.Context(), false)
	if res.Error != "" && !res.Checked {
		c.JSON(http.StatusBadGateway, gin.H{"error": res.Error})
		return
	}
	if !res.HasUpdate {
		c.JSON(http.StatusOK, gin.H{"state": "idle", "message": "已经是最新版本"})
		return
	}
	if res.Asset == nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "这次发布没有本平台的桌面版安装包"})
		return
	}
	if !Installable() {
		c.JSON(http.StatusBadRequest, gin.H{
			"error": "运行在容器里，无法在容器内替换镜像；请用 docker compose pull && docker compose up -d 升级",
		})
		return
	}
	c.JSON(http.StatusOK, DownloadAsset(*res.Asset))
}

// DownloadStatus GET /api/update/status
func DownloadStatus(c *gin.Context) {
	s := State()
	c.JSON(http.StatusOK, gin.H{"download": s, "log": InstallLog()})
}

// ApplyUpdate POST /api/update/apply —— 生成脚本、拉起、然后本进程退出
func ApplyUpdate(c *gin.Context) {
	plan, err := Apply()
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"state":  "installing",
		"plan":   plan,
		"notice": "程序会在几秒内退出，替换完成后自动重新打开新版本",
	})
	// 给响应留出写完的时间，然后退出，让脚本替换文件
	go func() {
		time.Sleep(600 * time.Millisecond)
		os.Exit(0)
	}()
}

// Retry POST /api/update/retry —— 下载/安装失败后重置状态
func Retry(c *gin.Context) {
	Reset()
	c.JSON(http.StatusOK, State())
}
