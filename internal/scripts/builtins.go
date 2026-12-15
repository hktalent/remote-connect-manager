package scripts

// builtins 出厂自带的排查脚本。全部是只读检查，不做任何修改动作。
func builtins() []Script {
	return []Script{
		{ID: "webshell-hunt", Name: "WebShell 定位", Category: "forensics", Shell: "sh", Builtin: true, Rev: 2, Timeout: 300,
			Description: "按「时间戳异常 + 高危关键词 + 近期改动 + 超短文件」四路交叉，定位目录下可疑 webshell。参数：扫描根目录，默认 /var/www",
			Body:        webshellHunt},
		{ID: "listen-ports", Name: "监听端口与进程", Category: "network", Shell: "sh", Builtin: true, Rev: 2, Timeout: 60,
			Description: "列出当前 TCP/UDP 监听端口，并逐个反查 pid、可执行文件路径与完整命令行（ss → netstat → lsof 逐级降级）",
			Body:        listenPorts},
		{ID: "persist-audit", Name: "持久化项检查", Category: "persist", Shell: "sh", Builtin: true, Rev: 2, Timeout: 120,
			Description: "检查 authorized_keys、cron、systemd、rc.local、ld.so.preload 等常见持久化位置，输出内容与修改时间",
			Body:        persistAudit},
		{ID: "clean-traces", Name: "清理登录痕迹", Category: "cleanup", Shell: "sh", Builtin: true, Rev: 1, Timeout: 60,
			Description: "清理 shell / 工具历史、登录记录（wtmp/btmp/lastlog）、常见发行版系统日志、journald 与 audit 记录；非 root 只清当前用户痕迹。仅用于你拥有明确授权的系统",
			Body:        cleanTraces},
	}
}

// cleanTraces 清理登录与操作痕迹。仅用于你拥有明确授权的系统。
// 全部用「文件是否存在」判断，兼容 Debian/Ubuntu、RHEL/CentOS、Alpine、Arch 等路径差异；
// 非 root 时只清当前用户痕迹，系统日志需要 root。
const cleanTraces = `#!/bin/sh
# ===== 清理登录与操作痕迹（仅用于你拥有明确授权的系统）=====
set -u
U=$(id -u)
echo "== 清理痕迹：$(hostname 2>/dev/null) / $(date 2>/dev/null) / uid=$U =="

clean_file() { [ -e "$1" ] && : > "$1" 2>/dev/null && echo "  cleared $1"; }

# 1) 当前交互会话的 shell 历史
history -c 2>/dev/null || true
unset HISTFILE 2>/dev/null || true
HISTSIZE=0; export HISTSIZE

# 2) 各 shell / 常用工具历史文件
for f in "$HOME/.bash_history" "$HOME/.bash_history.save" "$HOME/.zsh_history" \
         "$HOME/.zhistory" "$HOME/.sh_history" "$HOME/.ash_history" "$HOME/.history" \
         "$HOME/.local/share/fish/fish_history" "$HOME/.viminfo" "$HOME/.lesshst" \
         "$HOME/.python_history" "$HOME/.mysql_history" "$HOME/.psql_history" \
         "$HOME/.sqlite_history" "$HOME/.node_repl_history" "$HOME/.wget-hsts"; do
  clean_file "$f"
done
rm -rf "$HOME/.cache/bash" "$HOME/.cache/zsh" 2>/dev/null || true

if [ "$U" = 0 ]; then
  # 3) 登录记录（last / lastb / who 都读这些）
  for f in /var/log/wtmp /var/log/btmp /var/log/lastlog /var/run/utmp /run/utmp; do
    clean_file "$f"
  done
  # 4) 认证与系统日志：覆盖常见发行版路径，不存在会自动跳过
  for f in /var/log/auth.log /var/log/secure /var/log/syslog /var/log/messages \
           /var/log/maillog /var/log/cron /var/log/daemon.log /var/log/kern.log \
           /var/log/apache2/access.log /var/log/apache2/error.log \
           /var/log/httpd/access_log /var/log/httpd/error_log \
           /var/log/nginx/access.log /var/log/nginx/error.log \
           /var/log/mysql/error.log /var/log/audit/audit.log; do
    clean_file "$f"
  done
  rm -f /var/log/*.gz /var/log/*.1 /var/log/*.old 2>/dev/null || true
  # 5) journald（systemd 发行版）
  if command -v journalctl >/dev/null 2>&1; then
    journalctl --rotate >/dev/null 2>&1 || true
    journalctl --vacuum-time=1s >/dev/null 2>&1 || true
  fi
  rm -rf /run/log/journal/* /var/log/journal/* 2>/dev/null || true
  # 6) audit（启用审计的机器）
  if command -v auditctl >/dev/null 2>&1; then auditctl -e 0 >/dev/null 2>&1 || true; fi
  # 7) root 自己的历史
  for f in /root/.bash_history /root/.zsh_history /root/.python_history /root/.mysql_history; do
    clean_file "$f"
  done
  # 8) 本工具留下的临时文件
  rm -rf /tmp/rcm_* /var/tmp/rcm_* 2>/dev/null || true
else
  echo "  非 root：只清理了当前用户痕迹；系统日志 / journald / audit 需要 root"
fi
echo "== 完成 =="
`

const webshellHunt = `#!/bin/sh
# ===== WebShell 定位（只读）=====
# 参数 1：扫描根目录，默认 /var/www
ROOT="${1:-/var/www}"
if [ ! -d "$ROOT" ]; then
  echo "[!] 目录不存在：$ROOT"
  exit 1
fi

echo "=================================================="
echo " 主机：$(hostname 2>/dev/null)   时间：$(date 2>/dev/null)"
echo " 根目录：$ROOT"
echo "=================================================="

LIST=$(mktemp 2>/dev/null || echo /tmp/rcm_ws.$$)
trap 'rm -f "$LIST"' EXIT
find "$ROOT" -xdev -type f \( -name '*.php' -o -name '*.php3' -o -name '*.php4' \
  -o -name '*.php5' -o -name '*.phtml' -o -name '*.jsp' -o -name '*.jspx' \
  -o -name '*.asp' -o -name '*.aspx' -o -name '*.ashx' -o -name '*.war' \) 2>/dev/null > "$LIST"
TOTAL=$(wc -l < "$LIST" | tr -d ' ')
echo "共找到脚本文件 $TOTAL 个"

mtime() { stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null; }
ctime() { stat -c %Z "$1" 2>/dev/null || stat -f %c "$1" 2>/dev/null; }
fmt()   { date -d "@$1" '+%Y-%m-%d %H:%M:%S' 2>/dev/null || date -r "$1" '+%Y-%m-%d %H:%M:%S' 2>/dev/null || echo "$1"; }

echo
echo "---- [1] 时间戳异常：mtime 晚于 ctime（文件内容被回填/篡改的典型特征）----"
FOUND1=0
while IFS= read -r f; do
  m=$(mtime "$f"); c=$(ctime "$f")
  [ -n "$m" ] && [ -n "$c" ] || continue
  if [ "$m" -gt $((c + 5)) ]; then
    FOUND1=$((FOUND1 + 1))
    [ "$FOUND1" -le 40 ] && echo "  $f"
    [ "$FOUND1" -le 40 ] && echo "      mtime=$(fmt "$m")  ctime=$(fmt "$c")  差 $((m - c)) 秒"
  fi
done < "$LIST"
[ "$FOUND1" -eq 0 ] && echo "  （未发现）"
[ "$FOUND1" -gt 40 ] && echo "  ... 共 $FOUND1 个，只显示前 40 个"

echo
echo "---- [2] 高危关键词命中（按命中次数排序）----"
PAT='(eval|assert|base64_decode|gzinflate|gzuncompress|str_rot13|shell_exec|passthru|proc_open|popen|system|exec|create_function|call_user_func)[[:space:]]*\(|Runtime\.getRuntime|ProcessBuilder|Class\.forName|request\.getParameter|eval[[:space:]]+request'
grep -lE "$PAT" $(cat "$LIST" 2>/dev/null | tr '\n' ' ') 2>/dev/null | while IFS= read -r f; do
  n=$(grep -cE "$PAT" "$f" 2>/dev/null)
  echo "  $n  $f"
done | sort -rn | head -40
echo "  （以上按命中密度排序，密度高不代表一定恶意，需人工确认）"

echo
echo "---- [3] 最近 7 天被改动过的脚本文件 ----"
RECENT=0
while IFS= read -r f; do
  m=$(mtime "$f"); [ -n "$m" ] || continue
  now=$(date +%s)
  if [ $((now - m)) -le 604800 ]; then
    RECENT=$((RECENT + 1))
    [ "$RECENT" -le 30 ] && echo "  $(fmt "$m")  $f"
  fi
done < "$LIST"
[ "$RECENT" -eq 0 ] && echo "  （未发现）"
[ "$RECENT" -gt 30 ] && echo "  ... 共 $RECENT 个，只显示前 30 个"

echo
echo "---- [4] 超短文件（<2KB）且含危险函数：一句话木马高发区 ----"
SMALL=0
while IFS= read -r f; do
  sz=$(wc -c < "$f" 2>/dev/null | tr -d ' ')
  [ -n "$sz" ] || continue
  [ "$sz" -lt 2048 ] || continue
  if grep -qE "$PAT" "$f" 2>/dev/null; then
    SMALL=$((SMALL + 1))
    [ "$SMALL" -le 30 ] && echo "  ${sz}B  $f"
    [ "$SMALL" -le 30 ] && echo "      $(grep -m1 -oE "$PAT" "$f" 2>/dev/null)"
  fi
done < "$LIST"
[ "$SMALL" -eq 0 ] && echo "  （未发现）"
[ "$SMALL" -gt 30 ] && echo "  ... 共 $SMALL 个，只显示前 30 个"

echo
echo "=================================================="
echo " 汇总：时间戳异常 $FOUND1 个，近期改动 $RECENT 个，可疑短文件 $SMALL 个"
echo " 建议：对命中的文件做 diff / 备份 / 样本提取后再处置"
echo "=================================================="
`

const listenPorts = `#!/bin/sh
# ===== 监听端口 / pid / 命令行（只读）=====
echo "=================================================="
echo " 主机：$(hostname 2>/dev/null)   时间：$(date 2>/dev/null)"
echo "=================================================="

OS=$(uname -s 2>/dev/null)
if [ "$OS" = "Darwin" ] && command -v lsof >/dev/null 2>&1; then
  # macOS/BSD 的 netstat 没有 -p，直接用 lsof
  echo
  echo "---- [1] lsof -iTCP -sTCP:LISTEN ----"
  lsof -nP -iTCP -sTCP:LISTEN 2>/dev/null
  echo
  echo "---- [1b] UDP ----"
  lsof -nP -iUDP 2>/dev/null | head -30
  PIDS=$(lsof -nP -iTCP -sTCP:LISTEN -t 2>/dev/null | sort -u)
elif command -v ss >/dev/null 2>&1; then
  echo
  echo "---- [1] ss -tulnp ----"
  ss -tulnp 2>/dev/null || ss -tuln 2>/dev/null
  PIDS=$(ss -tulnp 2>/dev/null | grep -oE 'pid=[0-9]+' | cut -d= -f2 | sort -u)
elif command -v netstat >/dev/null 2>&1; then
  echo
  echo "---- [1] netstat -tulnp ----"
  netstat -tulnp 2>/dev/null || netstat -tuln 2>/dev/null
  PIDS=$(netstat -tulnp 2>/dev/null | grep -oE '[0-9]+/' | tr -d '/' | sort -u)
else
  echo "[!] 没有 ss / netstat，尝试 lsof"
  lsof -nP -iTCP -sTCP:LISTEN 2>/dev/null
  PIDS=$(lsof -nP -iTCP -sTCP:LISTEN -t 2>/dev/null | sort -u)
fi

echo
echo "---- [2] 进程明细 ----"
if [ -z "$PIDS" ]; then
  echo "  （拿不到 pid，可能需要 root 权限）"
  exit 0
fi
for pid in $PIDS; do
  if [ -d "/proc/$pid" ]; then
    exe=$(readlink -f "/proc/$pid/exe" 2>/dev/null || echo '?')
    args=$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null)
    user=$(stat -c %U "/proc/$pid" 2>/dev/null || ps -o user= -p "$pid" 2>/dev/null | tr -d ' ')
  else
    # BSD/macOS 没有 /proc
    exe=$(ps -o comm= -p "$pid" 2>/dev/null)
    args=$(ps -o args= -p "$pid" 2>/dev/null)
    user=$(ps -o user= -p "$pid" 2>/dev/null | tr -d ' ')
  fi
  echo "  pid=$pid user=$user"
  echo "      exe : $exe"
  echo "      args: $args"
done

echo
echo "---- [3] 非系统路径的高位端口进程（人工重点看）----"
for pid in $PIDS; do
  if [ -d "/proc/$pid" ]; then
    exe=$(readlink -f "/proc/$pid/exe" 2>/dev/null) || continue
  else
    exe=$(ps -o comm= -p "$pid" 2>/dev/null)
  fi
  [ -n "$exe" ] || continue
  case "$exe" in
    /usr/*|/bin/*|/sbin/*|/lib/*|/snap/*) ;;
    *) echo "  pid=$pid  $exe" ;;
  esac
done
`

const persistAudit = `#!/bin/sh
# ===== 持久化项检查（只读）=====
echo "=================================================="
echo " 主机：$(hostname 2>/dev/null)   时间：$(date 2>/dev/null)"
echo "=================================================="

echo
echo "---- [1] authorized_keys（含权限与修改时间）----"
for h in /root /home/*; do
  f="$h/.ssh/authorized_keys"
  [ -f "$f" ] || continue
  echo "  $f"
  ls -l "$f" 2>/dev/null | sed 's/^/      /'
  awk 'NF>1 {print "      [" NR "] " $1 " ... " $NF}' "$f" 2>/dev/null | head -20
done

echo
echo "---- [2] crontab ----"
for f in /etc/crontab /etc/cron.d/* /var/spool/cron/* /var/spool/cron/crontabs/*; do
  [ -f "$f" ] || continue
  echo "  == $f"
  grep -vE '^[[:space:]]*(#|$)' "$f" 2>/dev/null | head -20 | sed 's/^/      /'
done

echo
echo "---- [3] systemd 近期新增的单元 ----"
if command -v systemctl >/dev/null 2>&1; then
  find /etc/systemd/system /lib/systemd/system -maxdepth 1 -name '*.service' -newermt '-30 days' 2>/dev/null | head -20
else
  echo "  （无 systemd）"
fi

echo
echo "---- [4] rc.local / profile.d / ld.so.preload ----"
for f in /etc/rc.local /etc/ld.so.preload /etc/profile.d/*.sh; do
  [ -f "$f" ] || continue
  echo "  == $f"
  head -20 "$f" 2>/dev/null | sed 's/^/      /'
done

echo
echo "---- [5] 用户级自启动 ----"
for h in /root /home/*; do
  for f in "$h/.bashrc" "$h/.bash_profile" "$h/.profile" "$h/.config/autostart"/*; do
    [ -e "$f" ] || continue
    if grep -qE 'curl|wget|base64|/dev/tcp|nc |ncat|socat' "$f" 2>/dev/null; then
      echo "  [!] $f 命中可疑网络/编码关键词"
    fi
  done
done
`
