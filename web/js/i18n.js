/*
 * 轻量 i18n：不引入框架，两种机制并用
 *   1) data-i18n="key"       —— 静态文案，键值精确匹配
 *   2) 中文短语词典           —— 动态渲染出来的文案（app.js 里有大量模板字符串），
 *                              按「整段文本完全相等」匹配，命中才替换，避免误伤用户数据
 * 切换语言时把原始文本存进 WeakMap，切回中文可以完整还原。
 */
(function () {
  'use strict';

  const DICT = {
    zh: {
      'app.title': '远程连接管理器',
      'top.add': '+ 新建连接',
      'top.netcat': '网络监听',
      'top.rsh': '云回连',
      'rsh.title': '云隧道回连 Shell',
      'rsh.refresh': '刷新',
      'rsh.card.tunnel': '隧道与本机监听',
      'rsh.host': '隧道主机名',
      'rsh.bind': '监听地址',
      'rsh.port': '监听端口',
      'rsh.cfPath': 'cloudflared 路径',
      'rsh.tunnelCmd': 'cloudflared 启动命令',
      'rsh.execMode': 'gh / cloudflared 执行位置',
      'rsh.execLocal': '本机（当前环境已安装）',
      'rsh.execDocker': 'docker exec 外部容器',
      'rsh.execContainer': '外部容器名',
      'rsh.dockerPath': 'docker 路径',
      'rsh.autoStart': '程序启动时自动开始监听',
      'rsh.autoTunnel': '一键启动时自动拉起 cloudflared（命名隧道已在外部跑时关掉）',
      'rsh.oneclick': '一键启动并回连',
      'rsh.save': '保存配置',
      'rsh.stopAll': '停止全部',
      'rsh.logClear': '清空日志',
      'rsh.note.external': '隧道已在别处运行时（例如系统服务或外部容器），不需要再点「启动 cloudflared」，只要保证本机监听与 ingress 端口一致。',
      'rsh.note.docker': '本程序跑在 Docker 里时，镜像通常没有 gh / cloudflared。把 /var/run/docker.sock 挂进本容器，执行位置选「docker exec 外部容器」并填宿主机上「已装 gh + cloudflared、且已 gh auth login」的容器名即可借用它的命令与凭据；此时 cloudflared 回源到本容器要写 tcp://host.docker.internal:4433（不是 127.0.0.1）。',
      'rsh.card.github': 'GitHub Actions 自动项目',
      'rsh.owner': '账号',
      'rsh.repo': '仓库名',
      'rsh.vis': '可见性',
      'rsh.visPublic': '公开',
      'rsh.visPrivate': '私有',
      'rsh.tagPrefix': 'tag 前缀',
      'rsh.autoDelete': '关闭全部网页终端后自动删除临时仓库',
      'rsh.openRepo': '打开仓库',
      'rsh.actions': 'Actions 运行',
      'rsh.note.github': '依赖 gh CLI（先 gh auth login）：建仓、写工作流、创建 tag 全部走 gh api，不依赖本地 git。本程序跑在容器里时，把上方「执行位置」设为 docker exec 外部容器，就会借用那个容器里的 gh 与登录状态。仓库只包含工作流与 pty 回连脚本，不含任何令牌。若域名启用了 Cloudflare Access，在仓库 Secrets 里配置 CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET，工作流会自动使用。',
      'rsh.sessions': '回连会话',
      'rsh.remote.title': '远程一键回连（任意机器）',
      'rsh.remote.start': '启动监听',
      'rsh.remote.desc': '在目标机器上执行下面这条命令，即可把该机器的 shell 回连成这里的网页终端：',
      'rsh.remote.vars': '可覆盖：RSH_HOST（默认 rsh.51pwn.com）、RSH_PORT（本地临时端口）、CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET（域名启用 Cloudflare Access 时必填）。依赖 cloudflared（缺失自动下载）与 python3 或 socat。',
      'rsh.remote.multi': '支持多台机器、多条回连同时在线（上限 120 条），每条回连自动弹出独立网页终端，互不干扰。',
      'rsh.autoOpen': '新回连自动弹终端',
      'rsh.openLatest': '打开最新',
      'rsh.guide.env': '终端环境自动设置（TERM / PS1 / stty，决定快捷键、颜色与文本宽度）',
      'rsh.guide.envHint': '浏览器终端第一次挂到会话时自动下发；{rows} {cols} 会替换成当前终端行列。窗口尺寸变化时，只有在 shell 空闲且停在提示符时才会补发 stty，避免打进 vi / top。',
      'rsh.envEnabled': '启用自动环境设置',
      'rsh.envSave': '保存环境设置',
      'rsh.guide.steps': 'cloudflared 运行位置与配置步骤（不涉及任何密钥 / 证书内容）',
      'rsh.guide.tips': '不要把 cloudflared 的 credentials JSON、tunnel token、证书或 Access 令牌写进仓库和文档，本程序也不会保存这些内容。',
      'top.scripts': '应急排查',
      'top.toolbox': '🧰 工具箱',
      'top.toolboxTitle': '工具箱：CyberChef / JWT / Payload Playground / Decoder++（Ctrl+Shift+K）',
      'top.keys': '密钥管理',
      'top.users': '帐号管理',
      'top.chat': '聊天室',
      'settings.title': '设置',
      'settings.shotKeep': '每条连接保留的历史截图张数',
      'settings.shotKeepHint': '默认 30。卡片缩略图先显示最后一次连接的画面，再在这几张历史图之间用随机过渡轮播；填 0 表示不保留任何截图，卡片只显示类型图标。改小会立刻裁掉多余的历史文件。',
      'settings.wallSpeed': '3D 卡片墙自转速度（度/秒）',
      'settings.wallHint': '长按 Ctrl 进入 3D 卡片墙；填 0 表示不自转，只用鼠标拖动旋转。',
      'settings.save': '保存',
      'settings.saved': '已保存',
      'settings.saveFail': '保存失败',
      'update.title': '版本升级',
      'update.checking': '正在检查更新…',
      'update.current': '当前版本',
      'update.latest': '最新版本',
      'update.upToDate': '已经是最新版本。',
      'update.asset': '本次升级包',
      'update.notes': '更新说明',
      'update.releasePage': '打开发布页面',
      'update.openRelease': '打开发布页',
      'update.download': '下载升级包',
      'update.downloading': '正在下载…',
      'update.restart': '立即重启并升级',
      'update.installing': '正在替换并重启…',
      'update.readyHint': '升级包已下载并校验完成，可以重启升级。',
      'update.readyShort': '⟳ 重启升级',
      'update.installingShort': '⟳ 升级中',
      'update.failedShort': '⚠ 升级失败',
      'update.pillTitle': '发现新版本，点击查看',
      'update.retry': '重试',
      'update.applyConfirm': '现在替换程序并重启？当前所有会话会中断。',
      'update.noAsset': '这次发布没有本平台的桌面安装包，可到 Releases 页面手动下载。',
      'update.copyCmd': '复制升级命令',
      'update.copied': '已复制',
      'update.autoCheck': '启动时自动检查新版本',
      'update.autoDownload': '发现新版本后自动下载（桌面版 / 独立运行版）',
      'update.containerHint': '当前运行在容器里，镜像无法从容器内部替换：请在宿主机执行下面的命令完成升级。',
      'settings.badKeep': '请填 0 或正整数',
      'wall.title': '3D 卡片墙',
      'wall.tip': '拖动旋转 · 滚轮缩放 · 悬停暂停 · 点击进入 · Esc 退出',
      'wall.close': '退出卡片墙（Esc）',
      'top.logout': '退出',
      'auth.loginTitle': '登录',
      'auth.setupTitle': '初始化管理员帐号',
      'auth.loginDesc': '请输入帐号密码。普通帐号由管理员创建。',
      'auth.setupDesc': '第一次使用：创建管理员帐号。旧版本的所有连接、密钥、脚本、截图会自动迁移到该帐号。',
      'auth.username': '用户名',
      'auth.password': '密码',
      'auth.confirm': '确认密码',
      'auth.submitLogin': '登录',
      'auth.submitSetup': '创建并登录',
      'auth.needBoth': '请填写用户名和密码',
      'auth.pwdMismatch': '两次输入的密码不一致',
      'auth.expired': '登录状态已失效，请重新登录',
      'auth.loading': '加载中…',
      'auth.tip': '普通帐号由管理员在「帐号管理」里添加；每个帐号有独立工作区（连接 / 密钥 / 脚本 / 截图），也可以选择共享管理员的工作区。',
      'users.title': '帐号管理',
      'users.admin': '管理员',
      'users.user': '普通帐号',
      'users.sharedOn': '共享工作区',
      'users.private': '独立工作区',
      'users.disabled': '已停用',
      'users.disable': '停用',
      'users.enable': '启用',
      'users.resetPwd': '重置密码',
      'users.newPwd': '输入新密码（至少 6 位）',
      'users.saved': '已保存',
      'users.share': '共享我的工作区',
      'users.unshare': '改为独立工作区',
      'users.delete': '删除',
      'users.confirmDelete': '确定删除该帐号？其数据文件会保留在磁盘上。',
      'top.about': '关于',
      'about.repo': 'GitHub 仓库',
      'scripts.title': '应急排查脚本',
      'scripts.new': '+ 新建脚本',
      'scripts.name': '名称',
      'scripts.shell': '解释器',
      'scripts.timeout': '超时(秒)',
      'scripts.desc': '说明',
      'scripts.save': '保存',
      'scripts.reset': '恢复默认',
      'scripts.delete': '删除',
      'scripts.run': '推送执行',
      'scripts.output': '输出',
      'scripts.copy': '复制',
      'scripts.clear': '清空',
      'nc.auto': '新连接自动弹窗',
      'nc.tile': '平铺窗口',
      'nc.closeall': '关闭全部窗口',
      'nc.win.kill': '断开会话',
      'nc.win.max': '放大（双击标题栏）',
      'nc.win.restore': '还原',
      'nc.win.close': '关闭窗口（会话保持）',
      'nc.win.send': '发送',
      'nc.win.cmd': '输入命令后回车发送（也可直接在终端里输入）',
      'nc.win.ended': '会话已结束',
      'snip.title': '命令片段',
      'snip.search': '搜索名称 / 分组 / 内容',
      'snip.new': '+ 新建',
      'snip.import': '批量导入',
      'snip.export': '导出',
      'snip.save': '保存',
      'snip.cancel': '取消',
      'snip.name': '名称',
      'snip.group': '分组',
      'snip.paste': '粘贴',
      'snip.import.ok': '导入',
      'snip.import.head': '每段以「## 名称 [分组]」开头，下面到下一个 ## 之前都是内容：',
      'snip.hint': '单击片段名 = 粘贴（不回车）；Shift+单击 = 粘贴并回车',
      'snip.btn': '命令片段：点名称粘贴到终端（Shift+点击直接执行）',
      'ng.btn': '网络拓扑：分析这台服务器当前的连接与开放服务',
      'chat.btn': '服务器聊天：新窗口打开，频道按服务器 MAC（拿不到则 ip:port）自动区分',
      'ng.title': '网络拓扑',
      'ng.hint': '拖动节点 = 手动调整 · 拖背景 = 平移 · 滚轮 = 缩放 · 双击节点 = 聚焦',
    },
    en: {
      'app.title': 'Remote Connect Manager',
      'top.add': '+ New Connection',
      'top.netcat': 'Listeners',
      'top.rsh': 'Cloud Shell',
      'rsh.title': 'Cloud Shell over a tunnel',
      'rsh.refresh': 'Refresh',
      'rsh.card.tunnel': 'Tunnel and local listener',
      'rsh.host': 'Tunnel hostname',
      'rsh.bind': 'Listen address',
      'rsh.port': 'Listen port',
      'rsh.cfPath': 'cloudflared path',
      'rsh.tunnelCmd': 'cloudflared command',
      'rsh.execMode': 'Where gh / cloudflared run',
      'rsh.execLocal': 'This host (already installed)',
      'rsh.execDocker': 'docker exec in another container',
      'rsh.execContainer': 'Container name',
      'rsh.dockerPath': 'docker path',
      'rsh.autoStart': 'Start listening when the app starts',
      'rsh.autoTunnel': 'Start cloudflared on one-click (turn off when a named tunnel already runs elsewhere)',
      'rsh.oneclick': 'One-click start & connect',
      'rsh.save': 'Save config',
      'rsh.stopAll': 'Stop all',
      'rsh.logClear': 'Clear log',
      'rsh.note.external': 'When the tunnel already runs elsewhere (system service or another container), you do not need to start cloudflared here; just keep the local listener and the tunnel ingress port aligned.',
      'rsh.note.docker': 'Inside Docker the image ships neither gh nor cloudflared. Mount /var/run/docker.sock into this container, pick "docker exec in another container" and fill in a container that has gh + cloudflared installed and gh auth login done; for that case point the tunnel origin at tcp://host.docker.internal:4433 (not 127.0.0.1).',
      'rsh.card.github': 'GitHub Actions project',
      'rsh.owner': 'Account',
      'rsh.repo': 'Repository',
      'rsh.vis': 'Visibility',
      'rsh.visPublic': 'Public',
      'rsh.visPrivate': 'Private',
      'rsh.tagPrefix': 'tag prefix',
      'rsh.autoDelete': 'Delete the temporary repo after all web terminals are closed',
      'rsh.openRepo': 'Open repo',
      'rsh.actions': 'Actions run',
      'rsh.note.github': 'Requires the gh CLI (gh auth login first): repo creation, workflow upload and tag creation all go through gh api, no local git needed. When this app runs in a container, set "Where gh / cloudflared run" to docker exec in another container to borrow that container gh login. The repo only contains the workflow and the pty agent, with no tokens. If Cloudflare Access protects the hostname, add CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET as repository secrets.',
      'rsh.sessions': 'Reverse shells',
      'rsh.remote.title': 'One-command reverse shell (any host)',
      'rsh.remote.start': 'Start listening',
      'rsh.remote.desc': 'Run this single command on the target host to turn its shell into a web terminal here:',
      'rsh.remote.vars': 'Overrides: RSH_HOST (default rsh.51pwn.com), RSH_PORT (local temp port), CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET (required when the hostname is behind Cloudflare Access). Requires cloudflared (auto-downloaded when missing) plus python3 or socat.',
      'rsh.remote.multi': 'Many hosts and many concurrent reverse shells are supported (up to 120); each one opens its own web terminal.',
      'rsh.autoOpen': 'Open a terminal automatically on connect',
      'rsh.openLatest': 'Open latest',
      'rsh.guide.env': 'Automatic terminal setup (TERM / PS1 / stty controls shortcuts, colors and width)',
      'rsh.guide.envHint': 'Sent when a browser terminal first attaches; {rows} and {cols} are replaced with the current size. On resize, stty is only re-sent when the shell is idle at a prompt, so it never lands inside vi / top.',
      'rsh.envEnabled': 'Enable automatic setup',
      'rsh.envSave': 'Save setup script',
      'rsh.guide.steps': 'Where cloudflared runs, download link and setup steps (no secrets involved)',
      'rsh.guide.tips': 'Never commit cloudflared credentials JSON, tunnel tokens, certificates or Access tokens; this app does not store them either.',
      'top.scripts': 'IR Scripts',
      'top.toolbox': '🧰 Toolbox',
      'top.toolboxTitle': 'Toolbox: CyberChef / JWT / Payload Playground / Decoder++ (Ctrl+Shift+K)',
      'top.keys': 'Keys',
      'top.users': 'Accounts',
      'top.chat': 'Team chat',
      'settings.title': 'Settings',
      'settings.shotKeep': 'Screenshots kept per connection',
      'settings.shotKeepHint': 'Default 30. Card thumbnails show the latest frame, then cycle through the older ones with random transitions. 0 = keep no screenshots at all (cards fall back to the type icon). Lowering the number prunes files immediately.',
      'settings.wallSpeed': '3D card wall spin (deg/sec)',
      'settings.wallHint': 'Hold Ctrl to open the 3D card wall. 0 = no auto-spin, drag with the mouse instead.',
      'settings.save': 'Save',
      'settings.saved': 'Saved',
      'settings.saveFail': 'Save failed',
      'update.title': 'Update',
      'update.checking': 'Checking for updates…',
      'update.current': 'Current',
      'update.latest': 'Latest',
      'update.upToDate': 'You are on the latest version.',
      'update.asset': 'Package',
      'update.notes': 'Release notes',
      'update.releasePage': 'Open release page',
      'update.openRelease': 'Open releases',
      'update.download': 'Download update',
      'update.downloading': 'Downloading…',
      'update.restart': 'Restart & install',
      'update.installing': 'Installing, restarting…',
      'update.readyHint': 'Package downloaded and verified. Ready to install.',
      'update.readyShort': '⟳ Restart',
      'update.installingShort': '⟳ Updating',
      'update.failedShort': '⚠ Failed',
      'update.pillTitle': 'New version available, click for details',
      'update.retry': 'Retry',
      'update.applyConfirm': 'Replace the app and restart now? All sessions will be closed.',
      'update.noAsset': 'This release has no desktop package for your platform; download it from Releases.',
      'update.copyCmd': 'Copy upgrade command',
      'update.copied': 'Copied',
      'update.autoCheck': 'Check for updates on startup',
      'update.autoDownload': 'Download updates automatically (desktop / standalone)',
      'update.containerHint': 'Running inside a container: the image cannot replace itself. Run the command below on the host to upgrade.',
      'settings.badKeep': 'Enter 0 or a positive integer',
      'wall.title': '3D card wall',
      'wall.tip': 'Drag to spin · wheel to zoom · hover to pause · click to open · Esc to exit',
      'wall.close': 'Exit card wall (Esc)',
      'top.logout': 'Sign out',
      'auth.loginTitle': 'Sign in',
      'auth.setupTitle': 'Create admin account',
      'auth.loginDesc': 'Enter your credentials. Normal accounts are created by the admin.',
      'auth.setupDesc': 'First run: create the admin account. Existing connections, keys, scripts and screenshots are migrated into it automatically.',
      'auth.username': 'Username',
      'auth.password': 'Password',
      'auth.confirm': 'Confirm password',
      'auth.submitLogin': 'Sign in',
      'auth.submitSetup': 'Create and sign in',
      'auth.needBoth': 'Username and password are required',
      'auth.pwdMismatch': 'Passwords do not match',
      'auth.expired': 'Session expired, please sign in again',
      'auth.loading': 'Loading…',
      'auth.tip': 'Normal accounts are added by the admin under "Accounts". Each account has its own workspace (connections / keys / scripts / screenshots), or can share the admin workspace.',
      'users.title': 'Accounts',
      'users.admin': 'Admin',
      'users.user': 'User',
      'users.sharedOn': 'Shared workspace',
      'users.private': 'Own workspace',
      'users.disabled': 'Disabled',
      'users.disable': 'Disable',
      'users.enable': 'Enable',
      'users.resetPwd': 'Reset password',
      'users.newPwd': 'New password (min 6 chars)',
      'users.saved': 'Saved',
      'users.share': 'Share my workspace',
      'users.unshare': 'Use own workspace',
      'users.delete': 'Delete',
      'users.confirmDelete': 'Delete this account? Its data files stay on disk.',
      'top.about': 'About',
      'about.repo': 'GitHub Repo',
      'scripts.title': 'Incident Response Scripts',
      'scripts.new': '+ New Script',
      'scripts.name': 'Name',
      'scripts.shell': 'Shell',
      'scripts.timeout': 'Timeout (s)',
      'scripts.desc': 'Description',
      'scripts.save': 'Save',
      'scripts.reset': 'Restore Default',
      'scripts.delete': 'Delete',
      'scripts.run': 'Run on Host',
      'scripts.output': 'Output',
      'scripts.copy': 'Copy',
      'scripts.clear': 'Clear',
      'nc.auto': 'Auto-open new sessions',
      'nc.tile': 'Tile windows',
      'nc.closeall': 'Close all windows',
      'nc.win.kill': 'Kill session',
      'nc.win.max': 'Maximize (or double-click title)',
      'nc.win.restore': 'Restore',
      'nc.win.close': 'Close window (session stays alive)',
      'nc.win.send': 'Send',
      'nc.win.cmd': 'Type a command and press Enter (or type directly in the terminal)',
      'nc.win.ended': 'Session ended',
      'snip.title': 'Snippets',
      'snip.search': 'Search name / group / content',
      'snip.new': '+ New',
      'snip.import': 'Bulk import',
      'snip.export': 'Export',
      'snip.save': 'Save',
      'snip.cancel': 'Cancel',
      'snip.name': 'Name',
      'snip.group': 'Group',
      'snip.paste': 'Paste',
      'snip.import.ok': 'Import',
      'snip.import.head': 'Each block starts with "## name [group]"; everything until the next ## is its content:',
      'snip.hint': 'Click a snippet = paste (no Enter); Shift+Click = paste and run',
      'snip.btn': 'Snippets: click a name to paste into the terminal (Shift+Click to run)',
      'ng.btn': 'Network map: analyze this server\'s live connections and open services',
      'chat.btn': 'Server chat: opens in a new window, channel keyed by the server MAC (falls back to ip:port)',
      'ng.title': 'Network Map',
      'ng.hint': 'Drag a node to move it · drag the background to pan · wheel to zoom · double-click to focus',
    },
  };

  // 中文短语 → 英文。只做「整段相等」替换
  const PH = {
    '远程连接管理器': 'Remote Connect Manager',
    '新建连接': 'New Connection',
    '网络监听': 'Listeners',
    '应急排查': 'IR Scripts',
    '密钥管理': 'Keys',
    '关于': 'About',
    '名称': 'Name',
    '类型': 'Type',
    '主机': 'Host',
    '端口': 'Port',
    '用户名': 'Username',
    '密码': 'Password',
    '确认密码': 'Confirm password',
    '保存': 'Save',
    '取消': 'Cancel',
    '删除': 'Delete',
    '编辑': 'Edit',
    '关闭': 'Close',
    '启动': 'Start',
    '停止': 'Stop',
    '重连': 'Reconnect',
    '全屏': 'Fullscreen',
    '最小化': 'Minimize',
    '发送': 'Send',
    '复制': 'Copy',
    '清空': 'Clear',
    '上传': 'Upload',
    '下载': 'Download',
    '刷新': 'Refresh',
    '新建': 'New',
    '确认': 'Confirm',
    '连接': 'Connect',
    '断开': 'Disconnect',
    '文件管理': 'Files',
    '端口转发': 'Tunnels',
    '命令历史': 'History',
    '共享盘': 'Shared Drive',
    '上传文件到远程共享盘': 'Upload to remote drive',
    '共享盘文件下载': 'Download from remote drive',
    '文件管理（SFTP）': 'File manager (SFTP)',
    '端口转发': 'Port forwarding',
    '命令历史（最近 200 条，可定义）': 'Command history (last 200, configurable)',
    '重连 (Ctrl+R)': 'Reconnect (Ctrl+R)',
    '缩小': 'Zoom out',
    '重置': 'Reset',
    '放大': 'Zoom in',
    '关闭会话 (Ctrl+X)': 'Close session (Ctrl+X)',
    '最小化到卡片': 'Minimize to card',
    '关于': 'About',
    'Web Netcat': 'Web Netcat',
    'Payload 文件': 'Payload Files',
    '+ 新建监听': '+ New Listener',
    '会话': 'Sessions',
    '规则': 'Rules',
    '事件': 'Events',
    '终端': 'Terminal',
    '在线': 'online',
    '已结束': 'ended',
    '终端已挂载': 'terminal attached',
    '左侧选一个监听查看会话与事件': 'Select a listener to inspect sessions and events',
    '这个监听还没有连接进来': 'No connections yet on this listener',
    '还没有监听': 'No listeners yet',
    '暂无事件': 'No events yet',
    '加载失败': 'Failed to load',
    '删除选中': 'Delete selected',
    '全选': 'Select all',
    '命令历史': 'Command history',
    '保留': 'Keep',
    '条': '',
    '单击把命令填进终端（不执行）；Shift+单击直接执行':
      'Click to fill the command (no execution); Shift+Click to run it',
    'SSH 密钥管理': 'SSH Key Management',
    '扫描 ~/.ssh': 'Scan ~/.ssh',
    '生成新密钥': 'Generate new key',
    '-- 选择密钥 --': '-- Select a key --',
    '-- 不发送 --': '-- Do not send --',
    '监听端口对外开放：反弹 shell 请用': 'The listener is exposed: use this for a reverse shell',
    '+ 新建连接': '+ New Connection',
    '均衡（默认）': 'Balanced (default)',
    '高清（画质优先）': 'High (quality first)',
    '流畅（省带宽，抗卡顿）': 'Smooth (low bandwidth)',
    '自动命令集（连接后自动下发，每行一条）': 'Auto commands (sent after connect, one per line)',
    '特征 → Payload 规则': 'Signature → Payload rules',
    '正向（本地 → 远端）': 'Local forward (local → remote)',
    '按请求路径返回 payload 文件（.class / .jar / exp.so）':
      'Serve payload files by request path (.class / .jar / exp.so)',
    '默认 Payload 文件（收到客户端数据后发送）': 'Default payload file (sent on client data)',
    'RMI 载荷': 'RMI payload',
    '连接后延迟（ms）': 'Delay after connect (ms)',
    '超时(秒)': 'Timeout (s)',
    '输出': 'Output',
    '说明': 'Description',
    '解释器': 'Shell',
    '推送执行': 'Run on Host',
    '恢复默认': 'Restore Default',
    '+ 新建脚本': '+ New Script',
    '应急排查脚本': 'Incident Response Scripts',
    '新连接自动弹窗': 'Auto-open new sessions',
    '平铺窗口': 'Tile windows',
    '关闭全部窗口': 'Close all windows',
    '断开会话': 'Kill session',
    '平铺': 'Tile',
    '层叠': 'Cascade',
    '全部关闭': 'Close all',
    '放大': 'Maximize',
    '还原': 'Restore',
    '个窗口': 'windows',
    '启动监听': 'Start',
    '停止监听': 'Stop',
    '编辑监听配置': 'Edit listener',
    '删除监听': 'Delete listener',
    '未启动': 'stopped',
    '个会话': 'sessions',
    '在线': 'online',
    '已结束': 'ended',
    '终端已挂载': 'terminal attached',
    '会话': 'Sessions',
    '规则': 'Rules',
    '事件': 'Events',
    '暂无事件': 'No events yet',
    '这个监听还没有连接进来': 'No connections yet',
    '还没有监听': 'No listeners yet',
    '新建监听': 'New listener',
    '左侧选一个监听': 'Select a listener',
    '应急': 'IR',
    '网络': 'Network',
    '持久化': 'Persistence',
    '自定义': 'Custom',
    '删除选中': 'Delete selected',
    '全选': 'Select all',
    '收': 'in',
    '发': 'out',
    '规则命中': 'rule hits',
    '规则数': 'rules',
    '会话数': 'sessions',
    '自动命令': 'auto cmds',
    '密钥库中不存在': 'not in key store',
    '复制失败': 'copy failed',
    '复制成功': 'copied',
    '加载失败': 'Failed to load',
    '操作失败': 'Operation failed',
    '上传失败': 'Upload failed',
    '保存失败': 'Save failed',
    '执行失败': 'Run failed',
    '执行中': 'running',
  };

  const SKIP_TAGS = { PRE: 1, CODE: 1, TEXTAREA: 1, SCRIPT: 1, STYLE: 1, INPUT: 1, SELECT: 1, OPTION: 1 };
  const store = new WeakMap(); // TextNode -> original
  const attrStore = new WeakMap(); // Element -> {attr: original}
  let applying = false;

  const I18N = {
    lang: 'zh',
    t(key) {
      const d = DICT[I18N.lang] || DICT.zh;
      return d[key] != null ? d[key] : (DICT.zh[key] != null ? DICT.zh[key] : key);
    },
    phrase(zh) {
      if (I18N.lang === 'zh') return zh;
      return PH[zh] || zh;
    },
    setLang(lang) {
      I18N.lang = lang === 'en' ? 'en' : 'zh';
      try { localStorage.setItem('rcm.lang', I18N.lang); } catch (e) {}
      I18N.apply();
      document.documentElement.lang = I18N.lang === 'en' ? 'en' : 'zh-CN';
      document.dispatchEvent(new CustomEvent('i18n:changed', { detail: { lang: I18N.lang } }));
    },
    toggle() {
      I18N.setLang(I18N.lang === 'zh' ? 'en' : 'zh');
    },
    apply(root) {
      applying = true;
      try {
        walk(root || document.body);
      } finally {
        applying = false;
      }
      // 已经带 data-i18n 的元素单独处理
      document.querySelectorAll('[data-i18n]').forEach((el) => {
        const key = el.getAttribute('data-i18n');
        if (!key) return;
        if (el.hasAttribute('data-i18n-attr')) {
          el.setAttribute(el.getAttribute('data-i18n-attr'), I18N.t(key));
        } else {
          setText(el, I18N.t(key));
        }
        const ph = el.getAttribute('data-i18n-placeholder');
        if (ph) el.setAttribute('placeholder', I18N.t(ph));
        const ti = el.getAttribute('data-i18n-title');
        if (ti) el.setAttribute('title', I18N.t(ti));
      });
      // 只翻译属性、没有主文案的元素（输入框 placeholder、纯图标按钮 title）
      document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
        if (!el.hasAttribute('data-i18n')) el.setAttribute('placeholder', I18N.t(el.getAttribute('data-i18n-placeholder')));
      });
      document.querySelectorAll('[data-i18n-title]').forEach((el) => {
        if (!el.hasAttribute('data-i18n')) el.setAttribute('title', I18N.t(el.getAttribute('data-i18n-title')));
      });
    },
  };

  function setText(el, text) {
    // 保留原有子节点结构会被破坏，这里只用于纯文本元素
    if (el.children.length === 0) el.textContent = text;
  }

  function translateTextNode(node) {
    const raw = node.nodeValue;
    if (!raw) return;
    const trimmed = raw.trim();
    if (!trimmed) return;
    const target = PH[trimmed];
    if (!target) return;
    if (!store.has(node)) store.set(node, raw);
    const orig = store.get(node);
    if (I18N.lang === 'zh') {
      if (node.nodeValue !== orig) node.nodeValue = orig;
      return;
    }
    const indent = raw.slice(0, raw.indexOf(trimmed));
    const tail = raw.slice(raw.indexOf(trimmed) + trimmed.length);
    const next = indent + target + tail;
    if (node.nodeValue !== next) node.nodeValue = next;
  }

  function translateAttrs(el) {
    ['placeholder', 'title', 'aria-label'].forEach((attr) => {
      const v = el.getAttribute && el.getAttribute(attr);
      if (!v) return;
      const trimmed = v.trim();
      if (!PH[trimmed]) return;
      let saved = attrStore.get(el);
      if (!saved) { saved = {}; attrStore.set(el, saved); }
      if (!(attr in saved)) saved[attr] = v;
      const orig = saved[attr];
      const origTrim = orig.trim();
      const next = I18N.lang === 'zh' ? orig
        : orig.slice(0, orig.indexOf(origTrim)) + PH[origTrim] +
          orig.slice(orig.indexOf(origTrim) + origTrim.length);
      if (v !== next) el.setAttribute(attr, next);
    });
  }

  function walk(root) {
    if (!root || root.nodeType === 3) {
      if (root && root.nodeType === 3) translateTextNode(root);
      return;
    }
    if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
    if (root.nodeType === 1) {
      if (SKIP_TAGS[root.tagName] || root.classList && root.classList.contains('xterm')) return;
      translateAttrs(root);
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        const p = n.parentElement;
        if (!p) return NodeFilter.FILTER_REJECT;
        if (SKIP_TAGS[p.tagName]) return NodeFilter.FILTER_REJECT;
        if (p.closest('.xterm, .no-i18n, #script-output, #hkt-frame')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    nodes.forEach(translateTextNode);
    const els = root.querySelectorAll ? root.querySelectorAll('*') : [];
    els.forEach(translateAttrs);
  }

  let timer = null;
  function scheduleRescan() {
    if (applying || I18N.lang === 'zh') return;
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      applying = true;
      try { walk(document.body); } finally { applying = false; }
    }, 80);
  }

  const mo = new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === 'childList' && m.addedNodes.length) { scheduleRescan(); return; }
      if (m.type === 'characterData') { scheduleRescan(); return; }
    }
  });

  I18N.init = function () {
    let saved = 'zh';
    try { saved = localStorage.getItem('rcm.lang') || 'zh'; } catch (e) {}
    I18N.lang = saved === 'en' ? 'en' : 'zh';
    document.documentElement.lang = I18N.lang === 'en' ? 'en' : 'zh-CN';
    I18N.apply();
    mo.observe(document.body, { childList: true, subtree: true, characterData: true });
    const btn = document.getElementById('btn-lang');
    if (btn) {
      const sync = () => { btn.textContent = I18N.lang === 'zh' ? 'EN' : '中'; };
      sync();
      btn.addEventListener('click', () => { I18N.toggle(); sync(); });
      document.addEventListener('i18n:changed', sync);
    }
  };

  window.I18N = I18N;
  window.t = (k) => I18N.t(k);

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => I18N.init());
  } else {
    I18N.init();
  }
})();
