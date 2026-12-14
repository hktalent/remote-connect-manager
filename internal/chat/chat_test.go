package chat

import "testing"

func TestPickMAC(t *testing.T) {
	out := `@@IFACES
lo 00:00:00:00:00:00
docker0 02:42:ac:11:00:02
eth0 ac:1f:6b:11:22:33
wlan0 3c:22:fb:aa:bb:cc
@@ROUTE
eth0
@@END`
	if i, m := pickMAC(out); i != "eth0" || m != "ac:1f:6b:11:22:33" {
		t.Fatalf("got %s %s", i, m)
	}
	out2 := `@@IFACES
lo 00:00:00:00:00:00
docker0 02:42:ac:11:00:02
en0 0a:1b:2c:3d:4e:5f
@@ROUTE
@@END`
	if i, m := pickMAC(out2); i != "en0" || m != "0a:1b:2c:3d:4e:5f" {
		t.Fatalf("got %s %s", i, m)
	}
	out3 := "@@IFACES\nlo 00:00:00:00:00:00\n@@ROUTE\n\n@@END"
	if _, m := pickMAC(out3); m != "" {
		t.Fatalf("expected empty, got %s", m)
	}
}
