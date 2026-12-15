package rsh

import (
	"fmt"
	"net/http"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

// 阶段状态
const (
	stepRunning = "running"
	stepOK      = "ok"
	stepSkip    = "skip"
	stepFail    = "fail"
)

// jobTimeLayout 日志时间格式：年月日时分秒，便于跨天区分
const jobTimeLayout = "2006-01-02 15:04:05"

// JobStep 一键流程里的一个阶段
type JobStep struct {
	Key    string `json:"key"`
	Label  string `json:"label"`
	State  string `json:"state"`
	Detail string `json:"detail,omitempty"`
	At     string `json:"at,omitempty"`
}

// Job 一键任务：后台跑完整条链路，前端轮询展示进度
type Job struct {
	Running    bool      `json:"running"`
	StartedAt  string    `json:"started_at,omitempty"`
	FinishedAt string    `json:"finished_at,omitempty"`
	Phase      string    `json:"phase,omitempty"`
	Steps      []JobStep `json:"steps"`
	Error      string    `json:"error,omitempty"`

	mu     sync.Mutex
	cancel bool
}

func (j *Job) add(key, label, state, detail string) {
	j.mu.Lock()
	defer j.mu.Unlock()
	now := time.Now().Format(jobTimeLayout)
	j.Phase = key
	for i := range j.Steps {
		if j.Steps[i].Key == key {
			j.Steps[i].State = state
			j.Steps[i].Detail = detail
			j.Steps[i].At = now
			return
		}
	}
	j.Steps = append(j.Steps, JobStep{Key: key, Label: label, State: state, Detail: detail, At: now})
}

func (j *Job) snapshot() Job {
	j.mu.Lock()
	defer j.mu.Unlock()
	cp := Job{Running: j.Running, StartedAt: j.StartedAt, FinishedAt: j.FinishedAt, Phase: j.Phase, Error: j.Error}
	cp.Steps = append([]JobStep(nil), j.Steps...)
	return cp
}

func (j *Job) cancelled() bool {
	j.mu.Lock()
	defer j.mu.Unlock()
	return j.cancel
}

var (
	jobMu  sync.Mutex
	curJob *Job
)

// JobStatus 当前一键任务快照（没有任务时返回 nil）
func JobStatus() *Job {
	jobMu.Lock()
	j := curJob
	jobMu.Unlock()
	if j == nil {
		return nil
	}
	cp := j.snapshot()
	return &cp
}

// StartOneClick 启动一键任务；已有任务在跑时直接返回它
func StartOneClick() *Job {
	jobMu.Lock()
	if curJob != nil && curJob.Running {
		cp := curJob.snapshot()
		jobMu.Unlock()
		return &cp
	}
	j := &Job{Running: true, StartedAt: time.Now().Format(jobTimeLayout)}
	curJob = j
	jobMu.Unlock()

	go runJob(j)
	cp := j.snapshot()
	return &cp
}

func runJob(j *Job) {
	// finish 统一收尾：任务结束（成功或失败）都停止监听、关闭本程序拉起的 cloudflared，
	// 失败时再补删已经建出来的临时项目，避免留下半成品和空转的隧道。
	finish := func(err error) {
		j.mu.Lock()
		j.Running = false
		j.FinishedAt = time.Now().Format(jobTimeLayout)
		if err != nil {
			j.Error = err.Error()
		}
		j.mu.Unlock()

		j.add("shutdown", "停止监听 / 关闭 cloudflared", stepRunning, "")
		StopAll()
		j.add("shutdown", "停止监听 / 关闭 cloudflared", stepOK, "已完成")

		if err != nil {
			if c := ConfigCopy(); c.LastRepoOwned && c.LastRepo != "" {
				repo := c.LastRepo
				j.add("cleanup", "移除临时项目", stepRunning, repo)
				if _, derr := DeleteRepo(); derr != nil {
					j.add("cleanup", "移除临时项目", stepFail, derr.Error())
				} else {
					j.add("cleanup", "移除临时项目", stepOK, repo+" 已删除")
				}
			}
		}
	}

	// 1) 监听
	j.add("listen", "执行监听", stepRunning, "")
	if Running() {
		j.add("listen", "执行监听", stepOK, "已在监听 "+Address())
	} else if err := Start(); err != nil {
		j.add("listen", "执行监听", stepFail, err.Error())
		finish(err)
		return
	} else {
		j.add("listen", "执行监听", stepOK, "已监听 "+Address())
	}

	// 2) cloudflared（可用且未运行时才启动；外部命名隧道场景会跳过）
	j.add("tunnel", "启动 cloudflared", stepRunning, "")
	c := ConfigCopy()
	switch {
	case c.AutoTunnel != nil && !*c.AutoTunnel:
		j.add("tunnel", "启动 cloudflared", stepSkip, "按配置使用外部命名隧道")
	case tunnelRunning():
		j.add("tunnel", "启动 cloudflared", stepOK, "已在运行")
	case func() bool { _, v := detectCloudflared(); return v == "" }():
		j.add("tunnel", "启动 cloudflared", stepSkip, "未检测到 cloudflared，使用外部隧道")
	default:
		if err := StartTunnel(); err != nil {
			j.add("tunnel", "启动 cloudflared", stepSkip, "启动失败，继续使用外部隧道："+err.Error())
		} else {
			j.add("tunnel", "启动 cloudflared", stepOK, c.TunnelCommand)
		}
	}

	// 3) 建公开临时项目 + 工作流 + tag
	j.add("repo", "创建公开临时项目", stepRunning, "")
	res, err := CreateRepo()
	if err != nil {
		j.add("repo", "创建公开临时项目", stepFail, err.Error())
		finish(err)
		return
	}
	j.add("repo", "创建公开临时项目", stepOK, res.Repo)
	j.add("tag", "推送 tag 触发运行", stepOK, res.Tag)

	// 4) 等 runner 回连
	j.add("connect", "等待 runner 回连", stepRunning, "")
	deadline := time.Now().Add(5 * time.Minute)
	connected := false
	for time.Now().Before(deadline) {
		if j.cancelled() {
			j.add("connect", "等待 runner 回连", stepSkip, "已取消")
			finish(nil)
			return
		}
		if _, active := CountSessions(); active > 0 {
			j.add("connect", "等待 runner 回连", stepOK, fmt.Sprintf("回连成功（%d 个会话）", active))
			connected = true
			break
		}
		time.Sleep(2 * time.Second)
	}
	if !connected {
		j.add("connect", "等待 runner 回连", stepFail, "5 分钟内没有回连，请检查 Actions 运行与隧道")
		finish(fmt.Errorf("等待回连超时"))
		return
	}

	// 5) 等待操作结束（全部会话关闭）
	j.add("wait", "等待操作结束", stepRunning, "关闭全部网页终端后自动收尾")
	var idleSince time.Time
	for !j.cancelled() {
		if _, active := CountSessions(); active == 0 {
			if idleSince.IsZero() {
				idleSince = time.Now()
			} else if time.Since(idleSince) > 5*time.Second {
				break
			}
		} else {
			idleSince = time.Time{}
		}
		time.Sleep(2 * time.Second)
	}
	j.add("wait", "等待操作结束", stepOK, "会话已全部结束")

	// 6) 移除临时项目
	c = ConfigCopy()
	if c.GitHub.AutoDelete != nil && *c.GitHub.AutoDelete && c.LastRepoOwned && c.LastRepo != "" {
		repo := c.LastRepo
		j.add("cleanup", "移除临时项目", stepRunning, repo)
		if _, derr := DeleteRepo(); derr != nil {
			j.add("cleanup", "移除临时项目", stepFail, derr.Error())
		} else {
			j.add("cleanup", "移除临时项目", stepOK, repo+" 已删除")
		}
	} else {
		j.add("cleanup", "移除临时项目", stepSkip, "未开启自动删除或仓库非本功能创建")
	}
	finish(nil)
}

// StopAll 并行停止监听与 cloudflared，并让一键任务收尾（会删除临时项目）
func StopAll() map[string]string {
	jobMu.Lock()
	if curJob != nil && curJob.Running {
		curJob.mu.Lock()
		curJob.cancel = true
		curJob.mu.Unlock()
	}
	jobMu.Unlock()

	out := map[string]string{}
	var mu sync.Mutex
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		Stop()
		mu.Lock()
		out["listen"] = "已停止监听"
		mu.Unlock()
	}()
	go func() {
		defer wg.Done()
		StopTunnel()
		mu.Lock()
		out["tunnel"] = "已停止 cloudflared"
		mu.Unlock()
	}()
	wg.Wait()
	return out
}

// ClearJob 清空一键任务日志；任务运行中不允许清空
func ClearJob() error {
	jobMu.Lock()
	defer jobMu.Unlock()
	if curJob != nil && curJob.Running {
		return fmt.Errorf("任务正在运行，请先停止全部再清空日志")
	}
	curJob = nil
	return nil
}

// ClearJobAPI 清空日志
func ClearJobAPI(c *gin.Context) {
	if err := ClearJob(); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"status": "ok"})
}

// OneClickAPI 一键启动（后台任务，立即返回进度快照）
func OneClickAPI(c *gin.Context) {
	job := StartOneClick()
	c.JSON(http.StatusOK, gin.H{"status": "ok", "job": job})
}

// StopAllAPI 一键停止
func StopAllAPI(c *gin.Context) {
	res := StopAll()
	c.JSON(http.StatusOK, gin.H{"status": "ok", "result": res, "job": JobStatus()})
}
