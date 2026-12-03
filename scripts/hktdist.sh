#!/usr/bin/env bash
#
# 构建上游 LasCC/HackTools，产出 web/hktdist
# ---------------------------------------------------------------------------
# Hack-Tools 是一个 webpack + React 的浏览器扩展（npm run build → ./dist），
# 这里直接拉上游源码在本地构建，把 ./dist 原样同步到 web/hktdist，
# 由 Go 的 embed.FS 打进二进制，运行后挂在 /hktdist/ 下。
#
# 版本策略：
#   · 默认每次都向上游查最新 release tag（拿不到就用 hktdist.version 里的值）
#   · 想固定版本：把 tag 写进仓库根目录的 hktdist.version（例如 0.5.0）
#   · 构建结果一致时跳过重建（省一次 npm install），加 --force 强制重来
#
# 用法：
#   ./scripts/hktdist.sh            # 取最新版本，必要时构建
#   ./scripts/hktdist.sh --force    # 强制重新下载并构建
#   ./scripts/hktdist.sh --check    # 只打印将要使用的版本，不构建
#   ./scripts/hktdist.sh --ref=0.4.0  # 指定某个 tag / 分支 / commit
#
# 环境变量：
#   HKT_REPO   上游仓库，默认 LasCC/HackTools
#   HKT_REF    强制指定 tag / 分支 / commit
#   HKT_NPM    npm 命令，默认 npm（也可填 pnpm / yarn 的等价用法见下）
#
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
REPO=${HKT_REPO:-LasCC/HackTools}
OUT=${HKT_OUT:-$ROOT/web/hktdist}
PIN_FILE="$ROOT/hktdist.version"
STAMP="$OUT/.hktdist.json"
FORCE=0
CHECK=0

for arg in "$@"; do
  case "$arg" in
    --force|-f) FORCE=1 ;;
    --check)    CHECK=1 ;;
    --ref=*)    HKT_REF="${arg#*=}" ;;
    --out=*)    OUT="${arg#*=}"; STAMP="$OUT/.hktdist.json" ;;
    -h|--help)  sed -n '2,30p' "$0"; exit 0 ;;
    *) echo "未知参数：${arg}（可用 --force / --check / --ref=TAG / --out=DIR）" >&2; exit 2 ;;
  esac
done

say()  { printf '\033[36m[hktdist]\033[0m %s\n' "$*"; }
warn() { printf '\033[33m[hktdist]\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[31m[hktdist]\033[0m %s\n' "$*" >&2; exit 1; }

# 读固定版本（文件里第一个非空、非 # 开头的行）
pinned_ref() {
  [ -f "$PIN_FILE" ] || return 0
  awk 'NF && $1 !~ /^#/ { print $1; exit }' "$PIN_FILE"
}

# 查上游最新 release tag；失败返回空
latest_ref() {
  local body tag
  body=$(curl -fsSL -m 20 -H 'Accept: application/vnd.github+json' \
    "https://api.github.com/repos/$REPO/releases/latest" 2>/dev/null) || return 0
  tag=$(printf '%s' "$body" | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)
  [ -n "$tag" ] && printf '%s' "$tag"
}

resolve_ref() {
  if [ -n "${HKT_REF:-}" ]; then printf '%s' "$HKT_REF"; return; fi
  local pin latest
  pin=$(pinned_ref)
  if [ -n "$pin" ] && [ "$pin" != "latest" ]; then printf '%s' "$pin"; return; fi
  latest=$(latest_ref)
  if [ -n "$latest" ]; then printf '%s' "$latest"; return; fi
  # 网络/限流失败：先用上次构建成功的版本，再退到已知可用版本，保证构建不中断
  if [ -f "$STAMP" ]; then
    local last
    last=$(sed -n 's/.*"ref"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$STAMP" | head -n 1)
    if [ -n "$last" ]; then warn "查询最新版本失败，沿用上次构建的 $last"; printf '%s' "$last"; return; fi
  fi
  warn "查询最新版本失败，回退到 0.5.0"
  printf '%s' "0.5.0"
}

REF=$(resolve_ref)
say "上游仓库：$REPO"
say "目标版本：$REF"
say "输出目录：$OUT"

if [ "$CHECK" = "1" ]; then
  if [ -f "$STAMP" ]; then say "当前已构建：$(cat "$STAMP")"; fi
  exit 0
fi

# 已经用同一个 ref 构建过、产物完整：跳过（--force 可覆盖）
if [ "$FORCE" != "1" ] && [ -f "$STAMP" ] && [ -f "$OUT/index.html" ] && [ -f "$OUT/app.bundle.js" ]; then
  if grep -q "\"ref\": \"$REF\"" "$STAMP" 2>/dev/null; then
    say "已是最新（${REF}），跳过重建；要强制重建用 --force"
    exit 0
  fi
fi

command -v curl >/dev/null || die "缺少 curl"
command -v tar  >/dev/null || die "缺少 tar"
command -v npm  >/dev/null || die "缺少 npm（需要 Node.js 18+ 才能构建 Hack-Tools）"

# 每个 ref 一个持久构建目录，第二次构建不用重装依赖（node_modules ~570MB）
CACHE_ROOT=${HKT_CACHE:-$ROOT/.cache/hktdist}
WORK="$CACHE_ROOT/$(printf '%s' "$REF" | tr '/:@' '___')"
mkdir -p "$CACHE_ROOT"

command -v curl >/dev/null || die "缺少 curl"
command -v tar  >/dev/null || die "缺少 tar"
command -v npm  >/dev/null || die "缺少 npm（需要 Node.js 18+ 才能构建 Hack-Tools）"

# 首次为新 ref 准备源码
if [ ! -f "$WORK/package.json" ]; then
  say "下载源码 tarball（${REF}）…"
  TMP=$(mktemp -d "${TMPDIR:-/tmp}/hktdist.XXXXXX")
  trap 'rm -rf "$TMP"' EXIT
  if ! curl -fsSL -m 180 -o "$TMP/src.tar.gz" "https://codeload.github.com/$REPO/tar.gz/$REF"; then
    rm -rf "$TMP"
    if [ -f "$OUT/index.html" ]; then
      warn "下载失败，继续使用已有的 web/hktdist（版本可能是旧的）"
      exit 0
    fi
    die "下载上游源码失败，且本地没有可用的 web/hktdist"
  fi
  rm -rf "$WORK"
  mkdir -p "$WORK"
  tar -xzf "$TMP/src.tar.gz" -C "$WORK" --strip-components=1
  rm -rf "$TMP"
  trap - EXIT
  say "源码解压到 $WORK"
else
  say "复用源码缓存：$WORK"
fi

cd "$WORK"

# ---- 构建配置修补 ----------------------------------------------------------
# 上游 webpack.config.js 把 react-dom 别名指向 @hot-loader/react-dom@17（热重载用），
# 这会把一份 React 17 打进产物；antd 5 运行时取不到 React.useInsertionEffect，
# 页面直接白屏。生产/嵌入用不到热重载，构建前去掉该别名和 React Refresh 插件。
node <<'PATCHJS'
const fs = require('fs');
const path = 'webpack.config.js';
if (!fs.existsSync(path)) process.exit(0);
let s = fs.readFileSync(path, 'utf8');
const before = s;
s = s.replace(/\s*'react-dom'\s*:\s*'@hot-loader\/react-dom'\s*,?/, '');
s = s.replace(/\s*new ReactRefreshWebpackPlugin\(\),/, '');
s = s.replace(/\s*const ReactRefreshWebpackPlugin = require\('@pmmmwh\/react-refresh-webpack-plugin'\);/, '');
if (s !== before) {
  fs.writeFileSync(path, s);
  console.log('[hktdist] 已修补 webpack.config.js：去掉 react-dom→hot-loader 别名（避免混入 React 17）');
}
PATCHJS

# ---- 依赖钉版 --------------------------------------------------------------
# 上游没有 lock 文件，且依赖全是 ^ 范围，今天直接装会拉到不兼容的新版本：
#   · antd 5.1.0 与 @ant-design/pro-card 的 peer 要求冲突（npm 直接 ERESOLVE）
#   · carets 会把 react 18.3 / @types/react 18.3 拉进来，TS 报
#     "missing onPointerEnterCapture"（React 19 类型才要求的属性）
# 所以这里钉住这几项，让 0.5.0 的源码在现在的时间点也能稳定构建出来。
PIN_DEPS=(
  "react@18.2.0"
  "react-dom@18.2.0"
  "typescript@4.9.5"
  "@types/react@18.0.28"
  "@types/react-dom@18.0.11"
)
deps_stamp() { printf '%s\n' "${PIN_DEPS[@]}" | shasum | awk '{print $1}'; }
DEPS_HASH=$(deps_stamp)

if [ "$FORCE" != "1" ] && [ -f "$WORK/.deps_hash" ] && [ "$(cat "$WORK/.deps_hash")" = "$DEPS_HASH" ] && [ -d "$WORK/node_modules" ]; then
  say "依赖已就绪（钉版一致），跳过 npm install"
else
  say "安装依赖（npm install --legacy-peer-deps，第一次较慢，约 3 分钟）…"
  npm install --no-audit --no-fund --loglevel=error --legacy-peer-deps
  npm install --no-audit --no-fund --loglevel=error --legacy-peer-deps --save-exact "${PIN_DEPS[@]}"
  printf '%s' "$DEPS_HASH" > "$WORK/.deps_hash"
fi

say "构建（npm run build → ./dist）…"
BUILD_LOG=$(mktemp "${TMPDIR:-/tmp}/hktdist-build.XXXXXX")
if ! npm run build >"$BUILD_LOG" 2>&1; then
  warn "上游构建失败，最后 20 行日志："
  tail -n 20 "$BUILD_LOG" >&2
  rm -f "$BUILD_LOG"
  die "Hack-Tools 构建失败"
fi
rm -f "$BUILD_LOG"

DIST="$WORK/dist"
[ -f "$DIST/index.html" ] || die "构建结束但没找到 $DIST/index.html"
[ -f "$DIST/app.bundle.js" ] || die "构建结束但没找到 $DIST/app.bundle.js"

say "同步到 ${OUT#"$ROOT"/}…"
rm -rf "$OUT"
mkdir -p "$OUT"
cp -R "$DIST"/. "$OUT"/
find "$OUT" -maxdepth 2 -name '*.map' -delete 2>/dev/null || true

# manifest 里的 version 是扩展自身的版本号，作为元信息记下来
APP_VER=""
if [ -f "$OUT/manifest.json" ]; then
  APP_VER=$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$OUT/manifest.json" | head -n 1)
fi
BUILT_AT=$(date -u '+%Y-%m-%dT%H:%M:%SZ')
# codeload tarball 不带 .git，用 API 补 commit sha（失败留空，不影响构建）
COMMIT=$(curl -fsSL -m 15 -H 'Accept: application/vnd.github+json' \
  "https://api.github.com/repos/$REPO/commits/$REF" 2>/dev/null \
  | sed -n 's/.*"sha"[[:space:]]*:[[:space:]]*"\([0-9a-f]\{40\}\)".*/\1/p' | head -n 1) || true

cat > "$STAMP" <<JSON
{
  "repo": "$REPO",
  "ref": "$REF",
  "commit": "$COMMIT",
  "extension_version": "$APP_VER",
  "built_at": "$BUILT_AT",
  "built_by": "scripts/hktdist.sh",
  "pinned_deps": "${PIN_DEPS[*]}",
  "kilobytes": $(du -sk "$OUT" | awk '{print $1}')
}
JSON

say "完成：${REF}（扩展版本 ${APP_VER:-未知}），产物 $(du -sh "$OUT" | awk '{print $1}')"
cat "$STAMP"
