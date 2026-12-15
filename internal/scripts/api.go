package scripts

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"remote-connect-manager/internal/auth"
	"remote-connect-manager/internal/config"
)

// Register 挂载脚本中心路由
func Register(api *gin.RouterGroup) {
	g := api.Group("/scripts")
	{
		g.GET("", ListAPI)
		g.GET("/:id", GetAPI)
		g.POST("", CreateAPI)
		g.PUT("/:id", UpdateAPI)
		g.DELETE("/:id", DeleteAPI)
		g.POST("/:id/reset", ResetAPI)
		// 一键推送到指定连接执行
		g.POST("/:id/run", RunAPI)
	}
}

// ListAPI 列出当前帐号工作区的全部脚本
func ListAPI(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{"scripts": List(auth.WorkspaceID(c))})
}

// GetAPI 取单个脚本
func GetAPI(c *gin.Context) {
	s, ok := Get(auth.WorkspaceID(c), c.Param("id"))
	if !ok {
		c.JSON(http.StatusNotFound, gin.H{"error": "脚本不存在"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"script": s})
}

// CreateAPI 新建脚本
func CreateAPI(c *gin.Context) {
	var s Script
	if err := c.ShouldBindJSON(&s); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	s.ID = ""
	out, err := Upsert(auth.WorkspaceID(c), s)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"script": out})
}

// UpdateAPI 修改脚本
func UpdateAPI(c *gin.Context) {
	ws := auth.WorkspaceID(c)
	var s Script
	if err := c.ShouldBindJSON(&s); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	s.ID = c.Param("id")
	if _, ok := Get(ws, s.ID); !ok {
		c.JSON(http.StatusNotFound, gin.H{"error": "脚本不存在"})
		return
	}
	out, err := Upsert(ws, s)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"script": out})
}

// DeleteAPI 删除自定义脚本
func DeleteAPI(c *gin.Context) {
	if err := Delete(auth.WorkspaceID(c), c.Param("id")); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"status": "ok"})
}

// ResetAPI 内置脚本恢复默认
func ResetAPI(c *gin.Context) {
	s, err := Reset(auth.WorkspaceID(c), c.Param("id"))
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"script": s})
}

// RunAPI 在指定连接上执行脚本
func RunAPI(c *gin.Context) {
	ws := auth.WorkspaceID(c)
	var req struct {
		ConnectionID string `json:"connection_id"`
		Arg          string `json:"arg"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	if req.ConnectionID == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "请选择要执行的连接"})
		return
	}
	s, ok := Get(ws, c.Param("id"))
	if !ok {
		c.JSON(http.StatusNotFound, gin.H{"error": "脚本不存在"})
		return
	}
	conn, err := config.GetConnectionByID(ws, req.ConnectionID)
	if err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "连接不存在"})
		return
	}
	res, err := Run(conn, s, req.Arg)
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"result": res,
		"script": gin.H{"id": s.ID, "name": s.Name},
		"conn":   gin.H{"id": conn.ID, "name": conn.Name, "host": conn.Host},
	})
}
