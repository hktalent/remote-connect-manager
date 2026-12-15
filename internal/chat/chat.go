// Package chat 为「已连接的服务器」算一个聊天频道：优先用服务器网卡的
// MAC 地址，拿不到就退回 ip:port。同一台机器（同一块网卡）的其他人因此
// 会落进同一个频道，方便临时协作，不需要事先约定房间名。
//
// 设计要点：
//   - 只在 SSH 连接上跑只读命令（读 /sys/class/net 或 ifconfig），不装东西、不改配置；
//   - 优先取默认路由所在网卡的 MAC，跳过 docker/veth/br/tun 之类的虚拟网卡；
//   - 结果按连接缓存一段时间，点一次聊天的代价只有第一次要握手；
//   - VNC / RDP / Telnet 没有 shell，直接用 ip:port 当频道。
package chat

import (
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"remote-connect-manager/internal/auth"
	"remote-connect-manager/internal/config"
	"remote-connect-manager/internal/scripts"
)

// BaseURL 聊天站地址；?cnId=&atRd=true&stChat=1 是它认的入参
const BaseURL = "https://chat.51pwn.com/"

// Info 一次解析的结果
type Info struct {
	Channel string `json:"channel"` // 频道名，直接塞进 cnId
	Kind    string `json:"kind"`    // mac / addr
	Host    string `json:"host"`
	Port    int    `json:"port"`
	MAC     string `json:"mac,omitempty"`
	Iface   string `json:"iface,omitempty"`
}

type cached struct {
	info Info
	at   time.Time
}

var (
	mu    sync.Mutex
	cache = map[string]cached{}

	// 缓存有效期内不再连远端
	cacheTTL = 10 * time.Minute
)

// 远端采集脚本：输出分两段，@@IFACES 是「网卡 MAC」，@@ROUTE 是默认路由出口
const macScript = `echo "@@IFACES"
if [ -d /sys/class/net ]; then
  for d in /sys/class/net/*; do
    n=$(basename "$d")
    [ "$n" = "lo" ] && continue
    a=$(cat "$d/address" 2>/dev/null)
    [ -n "$a" ] && echo "$n $a"
  done
else
  ifconfig -a 2>/dev/null | awk '/^[a-zA-Z0-9]/ {i=$1} /(ether|HWaddr)/ {print i" "$2}'
fi
echo "@@ROUTE"
ip route get 1.1.1.1 2>/dev/null | sed -n 's/.* dev \([^ ]*\).*/\1/p' | head -n 1
route -n get 1.1.1.1 2>/dev/null | sed -n 's/.*interface: //p' | head -n 1
echo "@@END"
`

var (
	reMAC = regexp.MustCompile(`^(?:[0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}$`)
	// 这些网卡代表不了「这台机器」，优先级最低
	virtualIfaces = []string{"docker", "veth", "br-", "virbr", "tun", "tap", "utun", "tailscale", "zt", "vmnet", "vboxnet", "bridge", "awdl", "llw", "anpi", "gif", "stf"}
	// 有这些前缀的多半是物理网卡
	physicalIfaces = []string{"eth", "en", "wlan", "wlp", "enp", "ens", "em", "eno", "wl"}
)

// AddrChannel ip:port 兜底频道
func AddrChannel(conn *config.Connection) string {
	return fmt.Sprintf("%s:%d", conn.Host, conn.Port)
}

// Resolve 算出这条连接对应的聊天频道（带缓存）
func Resolve(conn *config.Connection) Info {
	if conn == nil {
		return Info{}
	}
	fallback := Info{Channel: AddrChannel(conn), Kind: "addr", Host: conn.Host, Port: conn.Port}
	if conn.Type != "ssh" {
		return fallback
	}

	mu.Lock()
	if c, ok := cache[conn.ID]; ok && time.Since(c.at) < cacheTTL {
		mu.Unlock()
		return c.info
	}
	mu.Unlock()

	res, err := scripts.Run(conn, scripts.Script{Shell: "sh", Body: macScript, Timeout: 15}, "")
	if err != nil {
		return fallback
	}
	iface, mac := pickMAC(res.Output)
	if mac == "" {
		return fallback
	}

	info := Info{
		Channel: strings.ToLower(mac),
		Kind:    "mac",
		Host:    conn.Host,
		Port:    conn.Port,
		MAC:     strings.ToLower(mac),
		Iface:   iface,
	}
	mu.Lock()
	cache[conn.ID] = cached{info: info, at: time.Now()}
	mu.Unlock()
	return info
}

// pickMAC 从脚本输出里挑出最像「这台机器身份」的那块网卡
func pickMAC(out string) (iface, mac string) {
	ifaces := map[string]string{}
	routeDev := ""
	section := ""
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(line)
		switch line {
		case "@@IFACES":
			section = "ifaces"
			continue
		case "@@ROUTE":
			section = "route"
			continue
		case "@@END":
			section = ""
			continue
		}
		if section == "" || line == "" {
			continue
		}
		if section == "route" {
			if routeDev == "" {
				routeDev = strings.TrimSuffix(line, ":")
			}
			continue
		}
		f := strings.Fields(line)
		if len(f) < 2 {
			continue
		}
		name := strings.TrimSuffix(f[0], ":")
		hw := strings.ToLower(strings.TrimSuffix(f[1], ":"))
		if !reMAC.MatchString(hw) || hw == "00:00:00:00:00:00" {
			continue
		}
		ifaces[name] = hw
	}
	// 1) 默认路由所在网卡
	if hw, ok := ifaces[routeDev]; ok && !isVirtual(routeDev) {
		return routeDev, hw
	}
	// 2) 物理网卡前缀
	for name, hw := range ifaces {
		if isVirtual(name) {
			continue
		}
		for _, p := range physicalIfaces {
			if strings.HasPrefix(name, p) {
				return name, hw
			}
		}
	}
	// 3) 剩下任意一块非虚拟网卡
	for name, hw := range ifaces {
		if !isVirtual(name) {
			return name, hw
		}
	}
	return "", ""
}

func isVirtual(name string) bool {
	for _, p := range virtualIfaces {
		if strings.HasPrefix(name, p) {
			return true
		}
	}
	return false
}

// Handle GET /api/connections/:id/chat
func Handle(c *gin.Context) {
	conn, err := config.GetConnectionByID(auth.WorkspaceID(c), c.Param("id"))
	if err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "连接不存在"})
		return
	}
	c.JSON(http.StatusOK, Resolve(conn))
}
