package netgraph

import (
	"testing"
)

// 全部使用文档保留地址（REL 192.0.2.0/24、198.51.100.0/24、203.0.113.0/24），不含真实环境信息
const ssSample = `@@HOST
demo-host
@@ADDR
eth0 10.20.30.5/24
eth1 192.0.2.10/24
lo 127.0.0.1/8
@@SS
tcp LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=512,fd=3))
tcp LISTEN 0 128 0.0.0.0:3306 0.0.0.0:* users:(("mysqld",pid=777,fd=18))
tcp LISTEN 0 128 [::]:443 [::]:* users:(("nginx",pid=880,fd=6))
tcp ESTAB 0 0 10.20.30.5:22 198.51.100.7:51514 users:(("sshd",pid=900,fd=4))
tcp ESTAB 0 0 10.20.30.5:22 198.51.100.7:51516 users:(("sshd",pid=901,fd=4))
tcp ESTAB 0 0 10.20.30.5:41234 203.0.113.20:3306 users:(("app",pid=1200,fd=9))
tcp ESTAB 0 0 10.20.30.5:51000 203.0.113.20:3306 users:(("app",pid=1201,fd=9))
tcp ESTAB 0 0 10.20.30.5:52000 203.0.113.20:443 users:(("curl",pid=1300,fd=5))
udp UNCONN 0 0 0.0.0.0:123 0.0.0.0:* users:(("chronyd",pid=600,fd=3))
tcp ESTAB 0 0 127.0.0.1:8088 127.0.0.1:41234 users:(("rcm",pid=1500,fd=7))
@@NETSTAT
@@END
`

const macSample = `@@HOST
demo-mac
@@ADDR
en0 192.0.2.10/24
@@SS
@@NETSTAT
tcp4       0      0  192.0.2.10.5900        *.*                    LISTEN
tcp4       0      0  192.0.2.10.51514       198.51.100.7.22        ESTABLISHED
udp4       0      0  *.*                    *.*
@@END
`

func TestAnalyzeSS(t *testing.T) {
	g := Analyze(ssSample)
	if g.Host != "demo-host" {
		t.Fatalf("host = %q", g.Host)
	}
	if len(g.Nodes) == 0 {
		t.Fatal("没有节点")
	}
	var local *Node
	for i := range g.Nodes {
		if g.Nodes[i].IP == "10.20.30.5" {
			local = &g.Nodes[i]
		}
	}
	if local == nil {
		t.Fatal("缺少本机节点 10.20.30.5")
	}
	if local.Kind != "local" {
		t.Fatalf("kind = %q", local.Kind)
	}
	// 四个监听：22 ssh、3306 mysql、443 https（[::] 通配归到主 IP）、123/udp ntp
	if len(local.Listens) != 4 {
		t.Fatalf("监听数 = %d, %+v", len(local.Listens), local.Listens)
	}
	if local.Listens[0].Port != 22 || local.Listens[0].Service != "ssh" {
		t.Fatalf("监听[0] = %+v", local.Listens[0])
	}

	find := func(target string) *Edge {
		for i := range g.Edges {
			if g.Edges[i].Target == target {
				return &g.Edges[i]
			}
		}
		return nil
	}
	if e := find("198.51.100.7"); e == nil || e.Service != "ssh" || e.Port != 22 || e.Count != 2 {
		t.Fatalf("198.51.100.7 边 = %+v", e)
	}
	// 客户端方向：对端是 3306，服务应认成 mysql
	if e := find("203.0.113.20"); e == nil || e.Service != "mysql" || e.Family != "db" {
		t.Fatalf("203.0.113.20 边 = %+v", e)
	}
	// 本机内部回环不该出现在图上
	for _, e := range g.Edges {
		if e.Target == "127.0.0.1" {
			t.Fatalf("回环不应成边: %+v", e)
		}
	}
	if g.Stats.SelfConns != 1 {
		t.Fatalf("self conns = %d", g.Stats.SelfConns)
	}
	// 同一对端的不同服务应各自成边（mysql 与 https 不该合并）
	n := 0
	for _, e := range g.Edges {
		if e.Target == "203.0.113.20" {
			n++
		}
	}
	if n != 2 {
		t.Fatalf("203.0.113.20 边数 = %d, %+v", n, g.Edges)
	}
}

func TestAnalyzeMacNetstat(t *testing.T) {
	g := Analyze(macSample)
	// 本机 + 一个对端
	if len(g.Nodes) != 2 {
		t.Fatalf("节点 = %+v", g.Nodes)
	}
	if got := g.Nodes[0].IP; got != "192.0.2.10" {
		t.Fatalf("本机 IP = %s", got)
	}
	if len(g.Nodes[0].Listens) != 1 || g.Nodes[0].Listens[0].Service != "vnc" {
		t.Fatalf("监听 = %+v", g.Nodes[0].Listens)
	}
	if len(g.Edges) != 1 {
		t.Fatalf("边 = %+v", g.Edges)
	}
	if e := g.Edges[0]; e.Service != "ssh" || e.Port != 22 || e.Count != 1 {
		t.Fatalf("边 = %+v", e)
	}
}

func TestSplitAddr(t *testing.T) {
	cases := []struct {
		in   string
		host string
		port int
	}{
		{"10.0.0.1:22", "10.0.0.1", 22},
		{"10.0.0.1.22", "10.0.0.1", 22},
		{"[::1]:5432", "::1", 5432},
		{":::22", "::", 22},
		{"0.0.0.0:*", "0.0.0.0", 0},
		{"*.*", "*", 0},
	}
	for _, c := range cases {
		h, p, ok := splitAddr(c.in)
		if !ok || h != c.host || p != c.port {
			t.Fatalf("%s → %q %d %v", c.in, h, p, ok)
		}
	}
}

func TestPartsLimited(t *testing.T) {
	raw := "@@SS\n"
	for i := 0; i < 200; i++ {
		raw += "tcp ESTAB 0 0 10.9.9.9:40000 198.51.100." + itoa(i%250) + ":443\n"
	}
	raw += "@@END\n"
	g := Analyze(raw)
	if len(g.Nodes) > maxNodes {
		t.Fatalf("节点超限 %d", len(g.Nodes))
	}
	if len(g.Edges) > maxEdges {
		t.Fatalf("连线超限 %d", len(g.Edges))
	}
}

func itoa(v int) string {
	if v == 0 {
		return "0"
	}
	var b []byte
	for v > 0 {
		b = append([]byte{byte('0' + v%10)}, b...)
		v /= 10
	}
	return string(b)
}
