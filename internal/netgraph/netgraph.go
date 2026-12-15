// Package netgraph 采集「已登录 SSH 服务器」的实时网络连接，并归纳成
// 一张可绘制的拓扑图：节点是 IP，连线是「服务名:端口」，方便一眼看清
// 这台机器正在和谁通信、对外开了哪些服务。
//
// 设计要点：
//   - 只在远端跑只读命令（ss / netstat / ip / ifconfig），不装任何东西、不改配置；
//   - 优先用 ss -p 拿进程名，拿不到（非 root）就按端口推断服务名；
//   - 同一对 IP 之间相同服务的多条连接合并成一条线，线上标数量，避免毛线团；
//   - 输出严格限量（节点/连线数量上限），保证前端布局不糊。
package netgraph

import (
	"fmt"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"remote-connect-manager/internal/auth"
	"remote-connect-manager/internal/config"
	"remote-connect-manager/internal/scripts"
)

// Listen 本机监听的一个端口
type Listen struct {
	Port    int    `json:"port"`
	Proto   string `json:"proto"`
	Service string `json:"service"`
	Family  string `json:"family"`
	Proc    string `json:"proc,omitempty"`
}

// Node 图上的一个节点，ip 即节点名
type Node struct {
	IP      string   `json:"ip"`
	Kind    string   `json:"kind"` // local / lan / wan
	Degree  int      `json:"degree"`
	Listens []Listen `json:"listens,omitempty"`
}

// Edge 一条连线：本机(或某内网地址) ↔ 对端
type Edge struct {
	Source  string `json:"source"`
	Target  string `json:"target"`
	Service string `json:"service"`
	Port    int    `json:"port"`
	Family  string `json:"family"`
	Proto   string `json:"proto"`
	State   string `json:"state"`
	Count   int    `json:"count"`
}

// Stats 概览数字
type Stats struct {
	Sockets     int `json:"sockets"`
	Established int `json:"established"`
	Listens     int `json:"listens"`
	SelfConns   int `json:"self_conns"`
}

// Graph 一次采集的结果
type Graph struct {
	Host  string `json:"host"`
	Nodes []Node `json:"nodes"`
	Edges []Edge `json:"edges"`
	Stats Stats  `json:"stats"`
	Note  string `json:"note,omitempty"`
}

const (
	maxNodes = 48
	maxEdges = 96
	// 远端采集脚本：分段输出，解析端按 @@ 标记切分
	collectScript = `echo "@@HOST"
(hostname 2>/dev/null || uname -n 2>/dev/null) | head -n 1
echo "@@ADDR"
{ ip -o -4 addr show 2>/dev/null | awk '{print $2" "$4}';
  ifconfig -a 2>/dev/null | awk '/^[a-zA-Z0-9]/ {iface=$1} /[: ]inet / {print iface" "$2}'; } 2>/dev/null | head -n 40
echo "@@SS"
if command -v ss >/dev/null 2>&1; then ss -tunalp 2>/dev/null; ss -tuna 2>/dev/null; fi
echo "@@NETSTAT"
if command -v netstat >/dev/null 2>&1; then netstat -tuna 2>/dev/null || netstat -tan 2>/dev/null; fi
echo "@@END"
`
)

// Handle GET /api/ssh/:id/netgraph
func Handle(c *gin.Context) {
	conn, err := config.GetConnectionByID(auth.WorkspaceID(c), c.Param("id"))
	if err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "连接不存在"})
		return
	}
	if conn.Type != "ssh" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "网络拓扑只支持 SSH 连接"})
		return
	}
	g, err := Run(conn)
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, g)
}

// Run 连上目标机采集并解析
func Run(conn *config.Connection) (*Graph, error) {
	res, err := scripts.Run(conn, scripts.Script{
		Shell:   "sh",
		Body:    collectScript,
		Timeout: 25,
	}, "")
	if err != nil {
		return nil, err
	}
	g := Analyze(res.Output)
	if g.Stats.Sockets == 0 {
		msg := strings.TrimSpace(res.Output)
		if msg == "" {
			msg = "远端没有返回任何套接字信息"
		}
		g.Note = "未能解析到连接：" + firstLine(msg)
	}
	return g, nil
}

func firstLine(s string) string {
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		s = s[:i]
	}
	if len(s) > 160 {
		s = s[:160] + "…"
	}
	return s
}

type sock struct {
	proto string
	state string
	local string
	peer  string
	proc  string
}

var (
	reQuotedProc = regexp.MustCompile(`"([^"]+)"`)
	reSlashProc  = regexp.MustCompile(`\b\d+/([^\s]+)`)
)

// Analyze 解析远端脚本的原始输出
func Analyze(raw string) *Graph {
	g := &Graph{Nodes: []Node{}, Edges: []Edge{}}
	var addrs []string
	var socks []sock
	section := ""

	for _, line := range strings.Split(raw, "\n") {
		line = strings.TrimRight(line, "\r")
		if strings.HasPrefix(line, "@@") {
			section = strings.TrimSpace(strings.TrimPrefix(line, "@@"))
			continue
		}
		if strings.TrimSpace(line) == "" {
			continue
		}
		switch section {
		case "HOST":
			if g.Host == "" {
				g.Host = strings.TrimSpace(line)
			}
		case "ADDR":
			if ip := addrIP(line); ip != "" {
				addrs = append(addrs, ip)
			}
		case "SS", "NETSTAT":
			if s, ok := parseSock(line); ok {
				socks = append(socks, s)
			}
		}
	}

	g.Stats.Sockets = len(socks)

	// 去重：ss -p 与 ss 两遍输出会重复同一条套接字
	seen := make(map[string]bool, len(socks))
	uniq := make([]sock, 0, len(socks))
	for _, s := range socks {
		key := s.proto + "|" + s.local + "|" + s.peer
		if seen[key] {
			// 后出现的可能带进程名，补上
			for i := range uniq {
				if uniq[i].proto+"|"+uniq[i].local+"|"+uniq[i].peer == key && uniq[i].proc == "" {
					uniq[i].proc = s.proc
				}
			}
			continue
		}
		seen[key] = true
		uniq = append(uniq, s)
	}

	locals := make(map[string]bool)
	primary := ""
	for _, ip := range addrs {
		if isLoopback(ip) || ip == "" {
			continue
		}
		if !locals[ip] {
			locals[ip] = true
			if primary == "" {
				primary = ip
			}
		}
	}
	if primary == "" {
		primary = "127.0.0.1"
		locals[primary] = true
	}

	nodes := map[string]*Node{}
	getNode := func(ip, kind string) *Node {
		if n, ok := nodes[ip]; ok {
			if kind == "local" {
				n.Kind = "local"
			}
			return n
		}
		n := &Node{IP: ip, Kind: kind}
		nodes[ip] = n
		return n
	}
	edges := map[string]*Edge{}
	seenListen := map[string]bool{}

	for _, s := range uniq {
		lHost, lPort, lok := splitAddr(s.local)
		pHost, pPort, pok := splitAddr(s.peer)
		if !lok || !pok {
			continue
		}
		lHost = resolveLocal(lHost, locals, primary)
		if lHost == "" {
			continue
		}

		// 监听要先判：ss/netstat 的 LISTEN 行对端是 0.0.0.0:* / *.*，
		// 归一化后主机名为空，不能当成「没有对端」丢掉
		if pPort == 0 || strings.EqualFold(s.state, "LISTEN") {
			n := getNode(lHost, "local")
			key := s.proto + ":" + strconv.Itoa(lPort)
			if !seenListen[lHost+"|"+key] {
				seenListen[lHost+"|"+key] = true
				n.Listens = append(n.Listens, listenOf(s.proto, lPort, s.proc))
				g.Stats.Listens++
			}
			continue
		}

		pHost = normalizeHost(pHost)
		if pHost == "" {
			continue
		}
		if lHost == pHost || (isLoopbackHost(lHost) && isLoopbackHost(pHost)) {
			g.Stats.SelfConns++
			getNode(lHost, "local")
			continue
		}

		// 用「服务端那一侧」的端口判定服务：对端临时端口很大、本机是知名端口时取本机端口
		svcPort := pPort
		svcProc := s.proc
		if isEphemeral(pPort) && !isEphemeral(lPort) {
			svcPort = lPort
			svcProc = ""
		}
		info := lookup(svcPort, svcProc)

		ln := getNode(lHost, "local")
		pn := getNode(pHost, kindOf(pHost))
		ln.Degree++
		pn.Degree++
		if strings.EqualFold(s.state, "ESTAB") || strings.EqualFold(s.state, "ESTABLISHED") {
			g.Stats.Established++
		}

		key := lHost + "|" + pHost + "|" + info.name + "|" + strconv.Itoa(svcPort) + "|" + s.proto
		if e, ok := edges[key]; ok {
			e.Count++
			continue
		}
		edges[key] = &Edge{
			Source:  lHost,
			Target:  pHost,
			Service: info.name,
			Port:    svcPort,
			Family:  info.family,
			Proto:   s.proto,
			State:   strings.ToUpper(s.state),
			Count:   1,
		}
	}

	// 节点按度数排序后裁剪：本机永远保留
	localList := make([]*Node, 0, len(nodes))
	peerList := make([]*Node, 0, len(nodes))
	for _, n := range nodes {
		if n.Kind == "local" {
			localList = append(localList, n)
		} else {
			peerList = append(peerList, n)
		}
	}
	sort.Slice(peerList, func(i, j int) bool {
		if peerList[i].Degree != peerList[j].Degree {
			return peerList[i].Degree > peerList[j].Degree
		}
		return peerList[i].IP < peerList[j].IP
	})
	keep := make(map[string]bool, len(nodes))
	for _, n := range localList {
		keep[n.IP] = true
	}
	room := maxNodes - len(localList)
	for _, n := range peerList {
		if room <= 0 {
			break
		}
		keep[n.IP] = true
		room--
	}

	edgeList := make([]*Edge, 0, len(edges))
	for _, e := range edges {
		if !keep[e.Source] || !keep[e.Target] {
			continue
		}
		edgeList = append(edgeList, e)
	}
	sort.Slice(edgeList, func(i, j int) bool {
		if edgeList[i].Count != edgeList[j].Count {
			return edgeList[i].Count > edgeList[j].Count
		}
		return edgeList[i].Port < edgeList[j].Port
	})
	if len(edgeList) > maxEdges {
		edgeList = edgeList[:maxEdges]
	}

	for _, n := range nodes {
		if !keep[n.IP] {
			continue
		}
		// 孤立的节点没有信息量：既没连线也没监听，或只有 127.0.0.1 的本地监听
		if n.Degree == 0 && (len(n.Listens) == 0 || n.IP == "127.0.0.1") {
			continue
		}
		sort.Slice(n.Listens, func(i, j int) bool { return n.Listens[i].Port < n.Listens[j].Port })
		g.Nodes = append(g.Nodes, *n)
	}
	sort.Slice(g.Nodes, func(i, j int) bool {
		if g.Nodes[i].Kind != g.Nodes[j].Kind {
			return g.Nodes[i].Kind == "local"
		}
		return g.Nodes[i].IP < g.Nodes[j].IP
	})
	for _, e := range edgeList {
		g.Edges = append(g.Edges, *e)
	}
	g.Stats.Sockets = len(uniq)
	if g.Stats.Established == 0 && len(g.Edges) > 0 {
		g.Note = "远端未返回连接状态，服务名按端口推断"
	}
	return g
}

// addrIP 从 «iface 192.168.1.5/24» 里取 IP
func addrIP(line string) string {
	f := strings.Fields(line)
	if len(f) < 2 {
		return ""
	}
	v := f[len(f)-1]
	if i := strings.IndexByte(v, '/'); i > 0 {
		v = v[:i]
	}
	if netIPRe(v) {
		return v
	}
	if len(f) >= 2 && netIPRe(f[1]) {
		return f[1]
	}
	return ""
}

var ipv4Re = regexp.MustCompile(`^\d{1,3}(\.\d{1,3}){3}$`)

func netIPRe(s string) bool { return ipv4Re.MatchString(s) }

// parseSock 兼容 ss 与 netstat 两种列序
func parseSock(line string) (sock, bool) {
	f := strings.Fields(line)
	if len(f) < 5 {
		return sock{}, false
	}
	proto := strings.ToLower(f[0])
	switch {
	case strings.HasPrefix(proto, "tcp"), strings.HasPrefix(proto, "udp"):
	default:
		return sock{}, false
	}
	if strings.HasPrefix(proto, "tcp") {
		proto = "tcp"
	} else {
		proto = "udp"
	}

	var state, local, peer string
	var rest []string
	if isNumeric(f[1]) && isNumeric(f[2]) {
		if len(f) < 6 {
			return sock{}, false
		}
		local, peer, state = f[3], f[4], f[5]
		rest = f[6:]
	} else {
		if len(f) < 6 {
			return sock{}, false
		}
		state, local, peer = f[1], f[4], f[5]
		rest = f[6:]
	}

	s := sock{proto: proto, state: state, local: local, peer: peer}
	if len(rest) > 0 {
		joined := strings.Join(rest, " ")
		if m := reQuotedProc.FindStringSubmatch(joined); m != nil {
			s.proc = m[1]
		} else if m := reSlashProc.FindStringSubmatch(joined); m != nil {
			s.proc = m[1]
		}
	}
	return s, true
}

func isNumeric(s string) bool {
	if s == "" {
		return false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

// splitAddr 解析 «ip:port» / «[v6]:port» / «macOS 的 ip.port»
func splitAddr(s string) (string, int, bool) {
	s = strings.TrimSpace(s)
	if s == "" {
		return "", 0, false
	}
	host, portStr := "", ""
	switch {
	case strings.HasPrefix(s, "["):
		i := strings.LastIndex(s, "]:")
		if i < 0 {
			return "", 0, false
		}
		host, portStr = s[1:i], s[i+2:]
	case strings.Contains(s, ":"):
		i := strings.LastIndex(s, ":")
		host, portStr = s[:i], s[i+1:]
	default:
		i := strings.LastIndex(s, ".")
		if i <= 0 {
			return "", 0, false
		}
		host, portStr = s[:i], s[i+1:]
	}
	port := 0
	if portStr != "*" && portStr != "" {
		v, err := strconv.Atoi(portStr)
		if err != nil {
			return "", 0, false
		}
		port = v
	}
	return strings.TrimSpace(host), port, true
}

// normalizeHost 去掉通配、映射到具体地址
func normalizeHost(h string) string {
	h = strings.Trim(h, "[]")
	switch h {
	case "", "*", "0.0.0.0", "::", ":::", "0":
		return ""
	}
	if i := strings.IndexByte(h, '%'); i > 0 {
		h = h[:i]
	}
	return h
}

func resolveLocal(h string, locals map[string]bool, primary string) string {
	h = normalizeHost(h)
	switch {
	case h == "":
		return primary
	case strings.HasPrefix(h, "127."), h == "::1":
		return "127.0.0.1"
	case locals[h]:
		return h
	default:
		// 远端报了本机没枚举到的地址（如 NAT 后的地址），仍然当本机节点用
		return h
	}
}

func isLoopbackHost(h string) bool { return strings.HasPrefix(h, "127.") || h == "::1" }

func isLoopback(ip string) bool { return isLoopbackHost(ip) }

func isEphemeral(p int) bool { return p >= 32768 }

func kindOf(ip string) string {
	switch {
	case isLoopbackHost(ip):
		return "local"
	case strings.HasPrefix(ip, "10."), strings.HasPrefix(ip, "192.168."), strings.HasPrefix(ip, "169.254."),
		strings.HasPrefix(ip, "fc"), strings.HasPrefix(ip, "fd"), strings.HasPrefix(ip, "fe80"):
		return "lan"
	}
	if strings.HasPrefix(ip, "172.") {
		parts := strings.Split(ip, ".")
		if len(parts) > 1 {
			if v, err := strconv.Atoi(parts[1]); err == nil && v >= 16 && v <= 31 {
				return "lan"
			}
		}
	}
	return "wan"
}

type svcInfo struct {
	name   string
	family string
}

var portServices = map[int]svcInfo{
	21: {"ftp", "file"}, 22: {"ssh", "remote"}, 23: {"telnet", "remote"}, 25: {"smtp", "mail"},
	53: {"dns", "net"}, 80: {"http", "web"}, 110: {"pop3", "mail"}, 111: {"rpcbind", "net"},
	123: {"ntp", "net"}, 135: {"msrpc", "net"}, 139: {"netbios", "file"}, 143: {"imap", "mail"},
	161: {"snmp", "net"}, 389: {"ldap", "dir"}, 443: {"https", "web"}, 445: {"smb", "file"},
	465: {"smtps", "mail"}, 514: {"syslog", "net"}, 587: {"smtp", "mail"}, 636: {"ldaps", "dir"},
	873: {"rsync", "file"}, 993: {"imaps", "mail"}, 995: {"pop3s", "mail"},
	1080: {"socks", "proxy"}, 1433: {"mssql", "db"}, 1521: {"oracle", "db"},
	222: {"ssh", "remote"}, 2022: {"ssh", "remote"}, 2049: {"nfs", "file"}, 2181: {"zookeeper", "mq"}, 2222: {"ssh", "remote"}, 6622: {"ssh", "remote"},
	2375: {"docker", "cloud"}, 2376: {"docker", "cloud"}, 3000: {"grafana", "web"},
	3128: {"squid", "proxy"}, 3260: {"iscsi", "file"}, 3306: {"mysql", "db"},
	3389: {"rdp", "remote"}, 4369: {"epmd", "mq"}, 5000: {"http", "web"},
	5432: {"postgres", "db"}, 5672: {"amqp", "mq"}, 5900: {"vnc", "remote"},
	5901: {"vnc", "remote"}, 5985: {"winrm", "remote"}, 5986: {"winrm", "remote"},
	6379: {"redis", "cache"}, 6443: {"k8s-api", "cloud"}, 7001: {"weblogic", "web"},
	8000: {"http", "web"}, 8009: {"ajp", "web"}, 8080: {"http", "web"},
	8081: {"http", "web"}, 8088: {"http", "web"}, 8090: {"http", "web"},
	8443: {"https", "web"}, 8888: {"http", "web"}, 9000: {"http", "web"},
	9090: {"prometheus", "web"}, 9092: {"kafka", "mq"}, 9200: {"elasticsearch", "db"},
	9300: {"elasticsearch", "db"}, 9418: {"git", "file"}, 11211: {"memcached", "cache"},
	15672: {"rabbitmq", "mq"}, 27017: {"mongo", "db"}, 50051: {"grpc", "api"},
}

var procServices = map[string]svcInfo{
	"sshd": {"ssh", "remote"}, "ssh": {"ssh", "remote"}, "nginx": {"http", "web"},
	"apache2": {"http", "web"}, "httpd": {"http", "web"}, "caddy": {"https", "web"},
	"mysqld": {"mysql", "db"}, "mariadbd": {"mysql", "db"}, "postgres": {"postgres", "db"},
	"redis-server": {"redis", "cache"}, "mongod": {"mongo", "db"}, "memcached": {"memcached", "cache"},
	"oracle": {"oracle", "db"}, "tnslsnr": {"oracle", "db"}, "java": {"java", "api"},
	"named": {"dns", "net"}, "dnsmasq": {"dns", "net"}, "chronyd": {"ntp", "net"},
	"ntpd": {"ntp", "net"}, "dockerd": {"docker", "cloud"}, "containerd": {"docker", "cloud"},
	"kube-apiserver": {"k8s-api", "cloud"}, "vncserver": {"vnc", "remote"},
	"Xvnc": {"vnc", "remote"}, "slapd": {"ldap", "dir"}, "smtpd": {"smtp", "mail"},
	"postfix": {"smtp", "mail"}, "dovecot": {"imap", "mail"}, "samba": {"smb", "file"},
	"smbd": {"smb", "file"}, "nfsd": {"nfs", "file"}, "rsyncd": {"rsync", "file"},
	"rabbitmq": {"amqp", "mq"}, "beam.smp": {"amqp", "mq"}, "kafka": {"kafka", "mq"},
	"elasticsearch": {"elasticsearch", "db"}, "guacd": {"guacd", "remote"},
	"node": {"http", "web"}, "python3": {"http", "web"}, "python": {"http", "web"},
	"haproxy": {"http", "web"}, "squid": {"squid", "proxy"}, "pd-server": {"tidb", "db"},
	"tidb-server": {"tidb", "db"},
}

func procName(s string) string {
	s = strings.TrimSpace(s)
	if i := strings.IndexByte(s, ':'); i > 0 {
		s = s[:i]
	}
	if i := strings.LastIndexByte(s, '/'); i >= 0 {
		s = s[i+1:]
	}
	return strings.TrimSpace(s)
}

func lookup(port int, proc string) svcInfo {
	// 端口表优先：443 上的 nginx 应该叫 https 而不是笼统的 http；
	// 端口不认识时才用进程名兜底（例如 50052 上的 java）
	if info, ok := portServices[port]; ok {
		return info
	}
	if proc != "" {
		if info, ok := procServices[procName(proc)]; ok {
			return info
		}
	}
	if proc != "" {
		return svcInfo{name: procName(proc), family: "other"}
	}
	if port > 0 {
		return svcInfo{name: fmt.Sprintf("port-%d", port), family: "other"}
	}
	return svcInfo{name: "unknown", family: "other"}
}

func listenOf(proto string, port int, proc string) Listen {
	info := lookup(port, proc)
	l := Listen{Port: port, Proto: proto, Service: info.name, Family: info.family}
	if proc != "" {
		l.Proc = procName(proc)
	}
	return l
}
