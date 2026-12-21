package screenshot

import (
	"encoding/base64"
	"fmt"
	"testing"
)

func dataURL(seed byte) string {
	png := []byte{0x89, 0x50, 0x4e, 0x47, seed}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(png)
}

func initWS(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	if err := Init(dir); err != nil {
		t.Fatalf("init: %v", err)
	}
	return "ws-test"
}

func TestSaveAndPruneKeepsOnlyN(t *testing.T) {
	ws := initWS(t)
	const conn = "conn-1"
	for i := 0; i < 8; i++ {
		if _, err := SaveScreenshotData(ws, conn, dataURL(byte(i)), 3); err != nil {
			t.Fatalf("save %d: %v", i, err)
		}
	}
	names := List(ws, conn)
	if len(names) != 3 {
		t.Fatalf("keep=3 应只剩 3 张，实际 %d：%v", len(names), names)
	}
	// 列表按时间从新到旧
	if names[0] <= names[1] || names[1] <= names[2] {
		t.Fatalf("列表应按新到旧排序：%v", names)
	}
}

func TestKeepZeroWritesNothing(t *testing.T) {
	ws := initWS(t)
	const conn = "conn-0"
	path, err := SaveScreenshotData(ws, conn, dataURL(1), 0)
	if err != nil {
		t.Fatalf("save: %v", err)
	}
	if path != "" {
		t.Fatalf("keep=0 应返回空路径，实际 %q", path)
	}
	if n := len(List(ws, conn)); n != 0 {
		t.Fatalf("keep=0 不应落盘，实际 %d 张", n)
	}
	// keep=0 还要清掉历史遗留
	if _, err := SaveScreenshotData(ws, conn, dataURL(2), 5); err != nil {
		t.Fatalf("save: %v", err)
	}
	if n := len(List(ws, conn)); n != 1 {
		t.Fatalf("期望 1 张，实际 %d", n)
	}
	if _, err := SaveScreenshotData(ws, conn, dataURL(3), 0); err != nil {
		t.Fatalf("save keep=0: %v", err)
	}
	if n := len(List(ws, conn)); n != 0 {
		t.Fatalf("切到 keep=0 后应清空，实际 %d", n)
	}
}

// 连接 id 互为前缀时（a 与 a_b），裁剪不能误伤另一条连接的图
func TestPruneDoesNotTouchLookalikeConnections(t *testing.T) {
	ws := initWS(t)
	for i := 0; i < 4; i++ {
		if _, err := SaveScreenshotData(ws, "a", dataURL(byte(i)), 10); err != nil {
			t.Fatal(err)
		}
		if _, err := SaveScreenshotData(ws, "a_b", dataURL(byte(i)), 10); err != nil {
			t.Fatal(err)
		}
	}
	Prune(ws, "a", 1)
	if n := len(List(ws, "a")); n != 1 {
		t.Fatalf("a 应剩 1 张，实际 %d", n)
	}
	if n := len(List(ws, "a_b")); n != 4 {
		t.Fatalf("a_b 不应被裁剪，实际 %d", n)
	}
}

func TestPruneAllZeroEmptiesWorkspace(t *testing.T) {
	ws := initWS(t)
	for _, c := range []string{"c1", "c2"} {
		for i := 0; i < 3; i++ {
			if _, err := SaveScreenshotData(ws, c, dataURL(byte(i)), 10); err != nil {
				t.Fatal(err)
			}
		}
	}
	PruneAll(ws, 0)
	for _, c := range []string{"c1", "c2"} {
		if n := len(List(ws, c)); n != 0 {
			t.Fatalf("%s 应被清空，实际 %d", c, n)
		}
	}
}

func TestOwnerOfRejectsForeignNames(t *testing.T) {
	cases := map[string]bool{
		"c1_1234567890.jpg": true,
		"c1_1234567890.png": true,
		"c1_1a.x":           false,
		"note.txt":          false,
		"_123.png":          false,
	}
	for name, want := range cases {
		if _, ok := ownerOf(name); ok != want {
			t.Fatalf("%s: want %v got %v", name, want, ok)
		}
	}
}

func TestURLIsBasenameOnly(t *testing.T) {
	if got := URL("../../etc/passwd"); got != "/screenshots/passwd" {
		t.Fatalf("URL 应只保留 basename，实际 %q", got)
	}
	if got := fmt.Sprint(URL("c_1.png")); got != "/screenshots/c_1.png" {
		t.Fatalf("unexpected %q", got)
	}
}
