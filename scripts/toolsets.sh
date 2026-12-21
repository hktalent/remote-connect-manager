#!/usr/bin/env bash
#
# 工具箱依赖同步：把 CyberChef / Payload Playground / 自建 JWT 解码器 / Decoder++ 风格流水线
# 统一产出到 web/tools/，供前端浮动窗口图层用 iframe 打开。
# ---------------------------------------------------------------------------
# 用法：
#   ./scripts/toolsets.sh              # 缺什么补什么（已有且版本一致就跳过）
#   ./scripts/toolsets.sh --force      # 全部重新拉取/重建
#   ./scripts/toolsets.sh --only jwt   # 只处理某一个：cyberchef|payload|jwt|decoder
#
# 产物（web/tools/ 不入库，见 .gitignore）：
#   cyberchef/            GCHQ/CyberChef release 包（解压后 index.html + assets/modules）
#   payload/index.html    Payload Playground 生成器 UI
#   payload/lib.js        payload-playground(npm) 浏览器版 bundle（MIT）
#   jwt/index.html        自建 JWT 解码/校验器
#   decoder/index.html    Decoder++ 风格编解码流水线
#   .toolsets.json        本次产物的版本与大小，前端「关于工具」展示用
#
set -euo pipefail
cd "$(cd "$(dirname "$0")/.." && pwd)"

ROOT="$PWD"
TOOLS_DIR="$ROOT/web/tools"
CACHE="$ROOT/.cache/toolsets"
SRC="$ROOT/tools-src"
VERSION_FILE="$ROOT/toolsets.version"

FORCE=0
ONLY=""
for arg in "$@"; do
  case "$arg" in
    --force) FORCE=1 ;;
    --only) shift || true ;;
    -h|--help) sed -n '3,22p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    cyberchef|payload|jwt|decoder) ONLY="$arg" ;;
    *) echo "未知参数：${arg}（可用 --force / --only <name> / --help）" >&2; exit 2 ;;
  esac
done

need() { [ "$FORCE" = "1" ] || [ -n "$ONLY" ] || ! "$@" ; }
# 提示一律走 stderr：脚本内部有 $(...) 捕获纯数据（例如 esbuild 路径），不能被日志污染
say() { printf '\033[36m== %s\033[0m\n' "$*" >&2; }
warn() { printf '\033[33m!! %s\033[0m\n' "$*" >&2; }

version_of() {
  # 读取 toolsets.version 里的 KEY=VALUE
  [ -f "$VERSION_FILE" ] || return 1
  sed -n "s/^$1=//p" "$VERSION_FILE" | head -1
}

CYBERCHEF_TAG="$(version_of CYBERCHEF_TAG || echo latest)"
PP_VERSION="$(version_of PAYLOAD_PLAYGROUND_VERSION || echo latest)"
ESBUILD_VERSION="$(version_of ESBUILD_VERSION || echo 0.25.10)"

mkdir -p "$TOOLS_DIR" "$CACHE"

# ---------------------------------------------------------------- CyberChef
sync_cyberchef() {
  local tag="$CYBERCHEF_TAG" out="$TOOLS_DIR/cyberchef" meta="$CACHE/cyberchef.tag"
  [ -f "$out/index.html" ] && [ "$FORCE" = "0" ] && [ -z "$ONLY" ] && [ "$(cat "$meta" 2>/dev/null)" = "$tag" ] && {
    say "CyberChef 已是 ${tag}，跳过（--force 可重拉）"; return 0; }

  if [ "$tag" = "latest" ]; then
    say "查询 CyberChef 最新 release"
    tag="$(curl -fsSL --http1.1 -m 30 https://api.github.com/repos/gchq/CyberChef/releases/latest \
      | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -1)"
    [ -n "$tag" ] || { warn "查不到 CyberChef 最新版本，请手动在 toolsets.version 里钉一个 tag"; return 1; }
  fi

  local zip="$CACHE/CyberChef_$tag.zip"
  if [ ! -s "$zip" ] || [ "$FORCE" = "1" ]; then
    say "下载 CyberChef ${tag}（约 80MB，支持断点续传）"
    local url asset
    # release 资产名带 commit 后缀，先问 API 拿真实文件名
    asset="$(curl -fsSL --http1.1 -m 30 "https://api.github.com/repos/gchq/CyberChef/releases/tags/$tag" \
      | sed -n 's/.*"browser_download_url"[[:space:]]*:[[:space:]]*"\([^"]*\.zip\)".*/\1/p' | head -1)"
    [ -n "$asset" ] || { warn "取不到 $tag 的 zip 下载地址"; return 1; }
    url="$asset"
    for i in 1 2 3; do
      curl -fsSL --http1.1 --retry 2 -C - -m 1800 "$url" -o "$zip" && break
      warn "下载中断（第 $i 次），3 秒后续传"
      sleep 3
    done
    [ -s "$zip" ] || { warn "CyberChef 下载失败"; return 1; }
  fi

  say "解压 CyberChef 到 web/tools/cyberchef"
  rm -rf "$out" && mkdir -p "$out"
  unzip -q "$zip" -d "$out"
  # 上游不同版本入口文件名不同：统一成 index.html
  if [ ! -f "$out/index.html" ]; then
    local alt
    alt="$(ls "$out"/CyberChef_*.html 2>/dev/null | head -1)"
    [ -n "$alt" ] && cp "$alt" "$out/index.html"
  fi
  [ -f "$out/index.html" ] || { warn "解压后没有找到 CyberChef 入口 html"; return 1; }
  # 预压缩副本（.br/.gz）本项目用不到，删掉省体积
  find "$out" -type f \( -name '*.br' -o -name '*.gz' \) -delete
  echo "$tag" > "$meta"
  say "CyberChef $tag 就绪（$(du -sh "$out" | awk '{print $1}')）"
}

# ------------------------------------------------------ Payload Playground
ensure_esbuild() {
  local dir="$CACHE/node"
  if [ ! -x "$dir/node_modules/.bin/esbuild" ]; then
    say "安装 esbuild ${ESBUILD_VERSION}（打包 payload-playground 用）"
    mkdir -p "$dir"
    ( cd "$dir" && npm init -y >/dev/null 2>&1 && npm i --silent "esbuild@$ESBUILD_VERSION" >/dev/null 2>&1 ) \
      || { warn "esbuild 安装失败（需要 npm 与网络）"; return 1; }
  fi
  echo "$dir/node_modules/esbuild"
}

sync_payload() {
  local version="$PP_VERSION" out="$TOOLS_DIR/payload" meta="$CACHE/payload.version"
  [ -f "$out/lib.js" ] && [ "$FORCE" = "0" ] && [ -z "$ONLY" ] && [ "$(cat "$meta" 2>/dev/null)" = "$version" ] && {
    say "Payload Playground 已是 ${version}，跳过"; return 0; }

  if [ "$version" = "latest" ]; then
    version="$(curl -fsSL -m 20 https://registry.npmjs.org/payload-playground \
      | sed -n 's/.*"latest"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -1)"
    [ -n "$version" ] || { warn "查不到 payload-playground 最新版本"; return 1; }
  fi

  local tarball="$CACHE/payload-playground-$version.tgz" extracted="$CACHE/payload-$version"
  if [ ! -s "$tarball" ] || [ "$FORCE" = "1" ]; then
    say "下载 payload-playground@$version"
    curl -fsSL -m 120 "https://registry.npmjs.org/payload-playground/-/payload-playground-$version.tgz" -o "$tarball" \
      || { warn "npm 包下载失败"; return 1; }
  fi
  rm -rf "$extracted" && mkdir -p "$extracted"
  tar xzf "$tarball" -C "$extracted"

  local esbuild
  esbuild="$(ensure_esbuild)" || return 1

  say "打包 payload-playground 为浏览器可用 bundle"
  mkdir -p "$out"
  ESBUILD_PATH="$esbuild" node "$SRC/payload/build.mjs" "$extracted/package" "$out/lib.js" \
    || { warn "bundle 失败"; return 1; }
  cp "$SRC/payload/index.html" "$out/index.html"
  echo "$version" > "$meta"
  say "Payload Playground $version 就绪（lib.js $(du -h "$out/lib.js" | awk '{print $1}')）"
}

# ------------------------------------------------- JWT / Decoder（自研页面）
sync_static() {
  local name="$1" out="$TOOLS_DIR/$1"
  [ -d "$SRC/$name" ] || { warn "缺少 $SRC/$name"; return 1; }
  mkdir -p "$out"
  cp "$SRC/$name/index.html" "$out/index.html"
  say "$name 页面已拷贝"
}

# ------------------------------------------------------------- manifest
write_manifest() {
  node - "$TOOLS_DIR" "$CYBERCHEF_TAG" "$PP_VERSION" <<'EOF'
const fs = require('fs');
const path = require('path');
const [dir, ccTag, ppVer] = process.argv.slice(2);
function walk(p, acc) {
  for (const e of fs.readdirSync(p, { withFileTypes: true })) {
    const q = path.join(p, e.name);
    if (e.isDirectory()) walk(q, acc);
    else acc.bytes += fs.statSync(q).size, acc.files += 1;
  }
  return acc;
}
const tools = {};
for (const id of ['cyberchef', 'payload', 'jwt', 'decoder']) {
  const p = path.join(dir, id);
  if (!fs.existsSync(p)) { tools[id] = { installed: false }; continue; }
  const st = walk(p, { bytes: 0, files: 0 });
  tools[id] = { installed: true, files: st.files, bytes: st.bytes };
}
if (tools.cyberchef && tools.cyberchef.installed) tools.cyberchef.version = ccTag;
if (tools.payload && tools.payload.installed) tools.payload.version = ppVer;
const out = { generated_at: new Date().toISOString(), tools };
fs.writeFileSync(path.join(dir, '.toolsets.json'), JSON.stringify(out, null, 2) + '\n');
console.log('manifest: web/tools/.toolsets.json');
EOF
}

run_one() {
  case "$1" in
    cyberchef) sync_cyberchef ;;
    payload) sync_payload ;;
    jwt) sync_static jwt ;;
    decoder) sync_static decoder ;;
  esac
}

if [ -n "$ONLY" ]; then
  # --only 允许强制重做
  FORCE=1
  run_one "$ONLY"
else
  sync_cyberchef
  sync_payload
  sync_static jwt
  sync_static decoder
fi
write_manifest
say "工具箱依赖已就绪：web/tools（$(du -sh "$TOOLS_DIR" | awk '{print $1}')）"
