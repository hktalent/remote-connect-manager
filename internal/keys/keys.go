package keys

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/gin-gonic/gin"
	"golang.org/x/crypto/ssh"
	"remote-connect-manager/internal/auth"
	"remote-connect-manager/internal/config"
)

var rootDir string

// Init 指定数据根目录；密钥按工作区落在
// <dataDir>/workspaces/<workspaceID>/keys，不同帐号互不可见
func Init(dataDir string) {
	rootDir = dataDir
	os.MkdirAll(filepath.Join(dataDir, "workspaces"), 0700)
}

// keysDirFor 返回某工作区的密钥目录（不存在时创建）；未登录时返回空串
func keysDirFor(ws string) string {
	if ws == "" {
		return ""
	}
	dir := filepath.Join(rootDir, "workspaces", ws, "keys")
	os.MkdirAll(dir, 0700)
	return dir
}

// SSHDir 返回要扫描的 ~/.ssh 目录（容器内默认 /host-ssh，本地默认 $HOME/.ssh）
func SSHDir() string {
	if d := os.Getenv("SSH_SCAN_DIR"); d != "" {
		return d
	}
	if fi, err := os.Stat("/host-ssh"); err == nil && fi.IsDir() {
		return "/host-ssh"
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".ssh")
}

type KeyInfo struct {
	Name      string `json:"name"`
	PublicKey string `json:"public_key,omitempty"`
	CreatedAt string `json:"created_at"`
	Source    string `json:"source,omitempty"`
	Encrypted bool   `json:"encrypted,omitempty"`
}

// 记录每个密钥的来源（生成 / 从 ~/.ssh 导入）
const manifestName = ".manifest.json"

func readManifest(ws string) map[string]string {
	m := map[string]string{}
	dir := keysDirFor(ws)
	if dir == "" {
		return m
	}
	data, err := os.ReadFile(filepath.Join(dir, manifestName))
	if err == nil {
		_ = json.Unmarshal(data, &m)
	}
	return m
}

func writeManifest(ws string, m map[string]string) {
	dir := keysDirFor(ws)
	if dir == "" {
		return
	}
	data, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return
	}
	os.WriteFile(filepath.Join(dir, manifestName), data, 0600)
}

func ListKeys(c *gin.Context) {
	dir := keysDirFor(auth.WorkspaceID(c))
	if dir == "" {
		c.JSON(http.StatusOK, []KeyInfo{})
		return
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		c.JSON(http.StatusOK, []KeyInfo{})
		return
	}
	manifest := readManifest(auth.WorkspaceID(c))
	keys := []KeyInfo{}
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		name := e.Name()
		if strings.HasSuffix(name, ".pub") || strings.HasPrefix(name, ".") {
			continue
		}
		info, _ := e.Info()
		ki := KeyInfo{Name: name, CreatedAt: info.ModTime().Format("2006-01-02 15:04:05")}
		if pub, err := os.ReadFile(filepath.Join(dir, name+".pub")); err == nil {
			ki.PublicKey = strings.TrimSpace(string(pub))
		}
		if src, ok := manifest[name]; ok {
			ki.Source = src
		}
		if raw, err := os.ReadFile(filepath.Join(dir, name)); err == nil {
			if _, perr := ssh.ParsePrivateKey(raw); perr != nil && looksLikePrivateKey(raw) {
				ki.Encrypted = true
			}
		}
		keys = append(keys, ki)
	}
	sort.Slice(keys, func(i, j int) bool { return keys[i].Name < keys[j].Name })
	c.JSON(http.StatusOK, keys)
}

// ScanKeys 手动触发扫描 ~/.ssh 并导入其中的私钥到当前帐号的工作区
func ScanKeys(c *gin.Context) {
	imported, skipped, dir := ImportFromSSH(auth.WorkspaceID(c))
	c.JSON(http.StatusOK, gin.H{"dir": dir, "imported": imported, "skipped": skipped})
}

// ImportFromSSH 扫描 ~/.ssh，把可解析的私钥复制进指定工作区的密钥库（同名同内容跳过）
func ImportFromSSH(ws string) (imported []string, skipped []string, dir string) {
	target := keysDirFor(ws)
	dir = SSHDir()
	if target == "" {
		return []string{}, []string{"未登录：缺少工作区"}, dir
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return []string{}, []string{fmt.Sprintf("无法读取 %s: %v", dir, err)}, dir
	}
	manifest := readManifest(ws)
	manifestChanged := false

	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || strings.HasPrefix(name, ".") {
			continue
		}
		if strings.HasSuffix(name, ".pub") ||
			name == "config" || name == "known_hosts" ||
			strings.HasPrefix(name, "known_hosts.") ||
			name == "authorized_keys" || name == "authorized_keys2" {
			continue
		}
		data, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			continue
		}
		signer, err := ssh.ParsePrivateKey(data)
		encrypted := false
		if err != nil {
			if !looksLikePrivateKey(data) {
				// 既不是私钥也不是可解析文件，跳过
				skipped = append(skipped, name)
				continue
			}
			// 带口令的加密私钥：仍然导入，连接时再提供口令
			encrypted = true
		}

		keyName := sanitizeName(name)
		keyPath := filepath.Join(target, keyName)
		if existing, err := os.ReadFile(keyPath); err == nil {
			if string(existing) == string(data) {
				if _, ok := manifest[keyName]; !ok {
					manifest[keyName] = dir + "/" + name
					manifestChanged = true
				}
				continue // 已存在且内容一致
			}
			sum := sha256.Sum256(data)
			keyName = keyName + "_" + hex.EncodeToString(sum[:])[:6]
			keyPath = filepath.Join(target, keyName)
		}

		if err := os.WriteFile(keyPath, data, 0600); err != nil {
			skipped = append(skipped, name)
			continue
		}
		var pub []byte
		if signer != nil {
			pub = ssh.MarshalAuthorizedKey(signer.PublicKey())
		} else if p, err := os.ReadFile(filepath.Join(dir, name+".pub")); err == nil {
			// 加密私钥无法解析，直接沿用同目录下的公钥文件
			pub = p
		}
		if len(pub) > 0 {
			os.WriteFile(keyPath+".pub", pub, 0644)
		}
		manifest[keyName] = dir + "/" + name
		manifestChanged = true
		if encrypted {
			imported = append(imported, keyName+"(加密)")
		} else {
			imported = append(imported, keyName)
		}
	}
	if manifestChanged {
		writeManifest(ws, manifest)
	}
	if imported == nil {
		imported = []string{}
	}
	if skipped == nil {
		skipped = []string{}
	}
	return imported, skipped, dir
}

func sanitizeName(name string) string {
	replacer := strings.NewReplacer("/", "_", "\\", "_", " ", "_")
	return replacer.Replace(name)
}

// looksLikePrivateKey 判断文件头是否是私钥（含加密私钥）
func looksLikePrivateKey(data []byte) bool {
	s := string(data)
	if !strings.Contains(s, "PRIVATE KEY-----") {
		return false
	}
	return strings.Contains(s, "BEGIN OPENSSH PRIVATE KEY") ||
		strings.Contains(s, "BEGIN RSA PRIVATE KEY") ||
		strings.Contains(s, "BEGIN EC PRIVATE KEY") ||
		strings.Contains(s, "BEGIN DSA PRIVATE KEY") ||
		strings.Contains(s, "BEGIN PRIVATE KEY") ||
		strings.Contains(s, "BEGIN ENCRYPTED PRIVATE KEY")
}

// LoadSigner 加载某工作区下的私钥，若是加密私钥则用 passphrase 解密
func LoadSigner(ws, keyName, passphrase string) (ssh.Signer, error) {
	pemBytes, err := LoadPrivateKey(ws, keyName)
	if err != nil {
		return nil, err
	}
	signer, err := ssh.ParsePrivateKey([]byte(pemBytes))
	if err == nil {
		return signer, nil
	}
	if passphrase == "" {
		return nil, fmt.Errorf("密钥 %s 已加密，需要在密码栏填写密钥口令", keyName)
	}
	return ssh.ParsePrivateKeyWithPassphrase([]byte(pemBytes), []byte(passphrase))
}

func GenerateKey(c *gin.Context) {
	ws := auth.WorkspaceID(c)
	dir := keysDirFor(ws)
	var body struct {
		Name string `json:"name"`
	}
	if err := c.ShouldBindJSON(&body); err != nil || body.Name == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "name required"})
		return
	}
	priv, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	privBytes := x509.MarshalPKCS1PrivateKey(priv)
	privPEM := pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: privBytes})

	pubSSH, err := ssh.NewPublicKey(&priv.PublicKey)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	pubBytes := ssh.MarshalAuthorizedKey(pubSSH)

	privPath := filepath.Join(dir, body.Name)
	pubPath := filepath.Join(dir, body.Name+".pub")
	if err := os.WriteFile(privPath, privPEM, 0600); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	os.WriteFile(pubPath, pubBytes, 0644)

	c.JSON(http.StatusOK, gin.H{
		"name":       body.Name,
		"public_key": strings.TrimSpace(string(pubBytes)),
	})
}

func ImportKey(c *gin.Context) {
	dir := keysDirFor(auth.WorkspaceID(c))
	var body struct {
		Name       string `json:"name"`
		PrivateKey string `json:"private_key"`
		PublicKey  string `json:"public_key"`
	}
	if err := c.ShouldBindJSON(&body); err != nil || body.Name == "" || body.PrivateKey == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "name and private_key required"})
		return
	}
	privPath := filepath.Join(dir, body.Name)
	if err := os.WriteFile(privPath, []byte(body.PrivateKey), 0600); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	if body.PublicKey == "" {
		// derive public key from private
		block, _ := pem.Decode([]byte(body.PrivateKey))
		if block != nil {
			priv, err := x509.ParsePKCS1PrivateKey(block.Bytes)
			if err == nil {
				pubSSH, _ := ssh.NewPublicKey(&priv.PublicKey)
				if pubSSH != nil {
					body.PublicKey = strings.TrimSpace(string(ssh.MarshalAuthorizedKey(pubSSH)))
				}
			}
		}
	}
	if body.PublicKey != "" {
		os.WriteFile(filepath.Join(dir, body.Name+".pub"), []byte(body.PublicKey+"\n"), 0644)
	}
	c.JSON(http.StatusOK, gin.H{"name": body.Name, "public_key": body.PublicKey})
}

func DeleteKey(c *gin.Context) {
	dir := keysDirFor(auth.WorkspaceID(c))
	name := c.Param("name")
	if sanitizeName(name) != name || name == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "非法密钥名"})
		return
	}
	os.Remove(filepath.Join(dir, name))
	os.Remove(filepath.Join(dir, name+".pub"))
	c.JSON(http.StatusOK, gin.H{"status": "ok"})
}

// UpdateKey 编辑已有密钥：可改名、替换私钥内容、更新公钥
func UpdateKey(c *gin.Context) {
	ws := auth.WorkspaceID(c)
	dir := keysDirFor(ws)
	oldName := c.Param("name")
	if sanitizeName(oldName) != oldName {
		c.JSON(http.StatusBadRequest, gin.H{"error": "非法密钥名"})
		return
	}
	var body struct {
		NewName    string `json:"new_name"`
		PrivateKey string `json:"private_key"`
		PublicKey  string `json:"public_key"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	oldPriv := filepath.Join(dir, oldName)
	oldPub := oldPriv + ".pub"
	if _, err := os.Stat(oldPriv); err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "密钥不存在"})
		return
	}

	newName := oldName
	if body.NewName != "" && body.NewName != oldName {
		newName = sanitizeName(body.NewName)
		if newName == "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "密钥名不能为空"})
			return
		}
		if _, err := os.Stat(filepath.Join(dir, newName)); err == nil {
			c.JSON(http.StatusConflict, gin.H{"error": "同名密钥已存在"})
			return
		}
	}

	privData := body.PrivateKey
	if privData == "" {
		// 未修改私钥内容，沿用原文件
		if raw, err := os.ReadFile(oldPriv); err == nil {
			privData = string(raw)
		}
	} else if !looksLikePrivateKey([]byte(privData)) {
		c.JSON(http.StatusBadRequest, gin.H{"error": "私钥内容格式不正确"})
		return
	}

	newPriv := filepath.Join(dir, newName)
	if newName != oldName {
		if err := os.Rename(oldPriv, newPriv); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		if _, err := os.Stat(oldPub); err == nil {
			os.Rename(oldPub, newPriv+".pub")
		}
	}
	if err := os.WriteFile(newPriv, []byte(privData), 0600); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}

	// 公钥：优先用传入值，否则尝试由私钥推导
	pub := strings.TrimSpace(body.PublicKey)
	if pub == "" {
		if signer, err := ssh.ParsePrivateKey([]byte(privData)); err == nil {
			pub = strings.TrimSpace(string(ssh.MarshalAuthorizedKey(signer.PublicKey())))
		} else if raw, err := os.ReadFile(newPriv + ".pub"); err == nil {
			pub = strings.TrimSpace(string(raw))
		}
	}
	if pub != "" {
		os.WriteFile(newPriv+".pub", []byte(pub+"\n"), 0644)
	}

	// 同步 manifest 中的来源记录
	if manifest := readManifest(ws); len(manifest) > 0 {
		if src, ok := manifest[oldName]; ok {
			delete(manifest, oldName)
			manifest[newName] = src
			writeManifest(ws, manifest)
		}
	}

	// 改名后同步更新该工作区连接配置里的密钥引用
	if newName != oldName {
		config.RenameKeyReference(ws, oldName, newName)
	}

	c.JSON(http.StatusOK, gin.H{"name": newName, "public_key": pub})
}

func GetKey(c *gin.Context) {
	dir := keysDirFor(auth.WorkspaceID(c))
	name := c.Param("name")
	if sanitizeName(name) != name || name == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "非法密钥名"})
		return
	}
	data, err := os.ReadFile(filepath.Join(dir, name))
	if err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "not found"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"name": name, "private_key": string(data)})
}

func GetPublicKey(c *gin.Context) {
	dir := keysDirFor(auth.WorkspaceID(c))
	name := c.Param("name")
	if sanitizeName(name) != name || name == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "非法密钥名"})
		return
	}
	data, err := os.ReadFile(filepath.Join(dir, name+".pub"))
	if err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "not found"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"name": name, "public_key": strings.TrimSpace(string(data))})
}

// LoadPrivateKey loads a named private key from the workspace key store
func LoadPrivateKey(ws, name string) (string, error) {
	data, err := os.ReadFile(filepath.Join(keysDirFor(ws), name))
	if err != nil {
		return "", fmt.Errorf("key %s not found: %w", name, err)
	}
	return string(data), nil
}
