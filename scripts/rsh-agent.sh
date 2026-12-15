#!/bin/sh
# 远端一键回连：把当前机器的 bash（pty）通过 Cloudflare 隧道回连到 RCM 的「云回连」网页终端。
#
# 用法（在任意 Linux / macOS 机器上执行）：
#   curl -fsSL https://raw.githubusercontent.com/hktalent/remote-connect-manager/main/scripts/rsh-agent.sh | sh
#
# 可覆盖的环境变量：
#   RSH_HOST=rsh.51pwn.com          隧道主机名（与面板里的「隧道主机名」一致）
#   RSH_PORT=4433                   本地临时端口（默认自动挑一个）
#   RSH_DOWNLOAD=1                  没有 cloudflared 时自动下载（默认 1）
#   CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET   域名启用了 Cloudflare Access 时必填
#
# 依赖：cloudflared（缺失时自动下载），以及 python3 或 socat 之一（优先 python3，pty 体验最好）。
set -eu

RSH_HOST=${RSH_HOST:-rsh.51pwn.com}
RSH_PORT=${RSH_PORT:-0}
RSH_DOWNLOAD=${RSH_DOWNLOAD:-1}
TMP=${TMPDIR:-/tmp}
CF_BIN=${CF_BIN:-}
CF_LOG="$TMP/rsh-cloudflared.log"

log() { printf '[rsh] %s\n' "$*" >&2; }
die() { printf '[rsh] 错误：%s\n' "$*" >&2; exit 1; }

# 1) cloudflared
if [ -z "$CF_BIN" ]; then
  CF_BIN=$(command -v cloudflared 2>/dev/null || true)
fi
if [ -z "$CF_BIN" ] && [ "$RSH_DOWNLOAD" = "1" ]; then
  case "$(uname -s)" in
    Linux)
      case "$(uname -m)" in
        x86_64|amd64) arch=amd64 ;;
        aarch64|arm64) arch=arm64 ;;
        *) die "不支持的 CPU 架构：$(uname -m)" ;;
      esac
      url="https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-$arch"
      log "下载 cloudflared 到 $TMP/cloudflared"
      if command -v curl >/dev/null 2>&1; then
        curl -fsSL -o "$TMP/cloudflared" "$url" || die "下载 cloudflared 失败，请手动安装后重试"
      elif command -v wget >/dev/null 2>&1; then
        wget -qO "$TMP/cloudflared" "$url" || die "下载 cloudflared 失败，请手动安装后重试"
      else
        die "缺少 curl/wget，无法自动下载 cloudflared"
      fi
      chmod +x "$TMP/cloudflared"
      CF_BIN="$TMP/cloudflared"
      ;;
    Darwin)
      die "macOS 请先安装：brew install cloudflared（或用 RSH_DOWNLOAD=0 手动指定 CF_BIN）"
      ;;
    *)
      die "不支持的系统：$(uname -s)"
      ;;
  esac
fi
[ -n "$CF_BIN" ] || die "未找到 cloudflared，请先安装：https://github.com/cloudflare/cloudflared/releases"
"$CF_BIN" --version >/dev/null 2>&1 || die "cloudflared 不可执行：$CF_BIN"

# 2) 本地临时端口
if [ "$RSH_PORT" = "0" ] || [ -z "$RSH_PORT" ]; then
  RSH_PORT=$(( ( $$ % 20000 ) + 20000 ))
fi

cleanup() {
  [ -n "${CF_PID:-}" ] && kill "$CF_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

# 3) cloudflared access：把远端隧道映射到本地 127.0.0.1:RSH_PORT
set -- access tcp --hostname "$RSH_HOST" --url "127.0.0.1:$RSH_PORT"
if [ -n "${CF_ACCESS_CLIENT_ID:-}" ]; then
  set -- "$@" --service-token-id "$CF_ACCESS_CLIENT_ID"
fi
if [ -n "${CF_ACCESS_CLIENT_SECRET:-}" ]; then
  set -- "$@" --service-token-secret "$CF_ACCESS_CLIENT_SECRET"
fi
log "连接隧道 $RSH_HOST → 127.0.0.1:$RSH_PORT"
"$CF_BIN" "$@" >"$CF_LOG" 2>&1 &
CF_PID=$!

# 等本地端口起来（最多 20 秒）
i=0
while [ "$i" -lt 40 ]; do
  if command -v python3 >/dev/null 2>&1; then
    python3 - "$RSH_PORT" <<'PY' && break
import socket, sys
try:
    socket.create_connection(("127.0.0.1", int(sys.argv[1])), timeout=1).close()
except OSError:
    sys.exit(1)
PY
  else
    # 没有 python3 时不做端口探测，给 cloudflared 两秒建立连接
    sleep 2
    break
  fi
  i=$((i + 1))
  sleep 0.5
done
[ "$i" -lt 40 ] || { log "隧道连接失败，cloudflared 日志："; tail -20 "$CF_LOG" >&2 || true; die "无法连接到 $RSH_HOST"; }

# 4) 把 bash 的 pty 挂到该端口（完整 python3 优先，退回 socat；精简版 python 可能缺 pty 模块）
if command -v python3 >/dev/null 2>&1 && python3 -c 'import pty, termios, fcntl, select' 2>/dev/null; then
  log "已连上，切换到交互 shell（python3 pty）"
  exec python3 - "$RSH_PORT" <<'PY'
import errno, fcntl, os, pty, select, signal, socket, struct, sys, termios

port = int(sys.argv[1])
sock = socket.create_connection(("127.0.0.1", port), timeout=10)
sock.settimeout(None)
env = dict(os.environ)
env.update({
    "TERM": "xterm-256color",
    "COLORTERM": "truecolor",
    "LANG": env.get("LANG", "C.UTF-8"),
    "PAGER": "less",
    "LESS": "-R",
})
env["PS1"] = env.get("PS1") or "\\[\\e[01;32m\\]\\u@\\h\\[\\e[00m\\]:\\[\\e[01;34m\\]\\w\\[\\e[00m\\]\\$ "
pid, fd = pty.fork()
if pid == 0:
    os.execvpe("/bin/sh", ["sh", "-li"], env)
try:
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))
    os.kill(pid, signal.SIGWINCH)
except OSError:
    pass
try:
    while True:
        r, _, _ = select.select([sock, fd], [], [])
        if fd in r:
            try:
                data = os.read(fd, 65536)
            except OSError as exc:
                if exc.errno == errno.EIO:
                    break
                raise
            if not data:
                break
            sock.sendall(data)
        if sock in r:
            data = sock.recv(65536)
            if not data:
                break
            os.write(fd, data)
except (BrokenPipeError, ConnectionResetError, OSError):
    pass
finally:
    try:
        os.kill(pid, signal.SIGHUP)
    except OSError:
        pass
    sock.close()
PY
fi

if command -v socat >/dev/null 2>&1; then
  log "已连上，切换到交互 shell（socat）"
  exec socat "TCP:127.0.0.1:$RSH_PORT" "EXEC:/bin/sh -li,pty,stderr,setsid,sigint,sane,rawer"
fi

die "缺少 python3 或 socat：请安装其一（apt install -y python3 或 socat）后重试"
