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
      'top.scripts': '应急排查',
      'top.keys': '密钥管理',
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
      'top.scripts': 'IR Scripts',
      'top.keys': 'Keys',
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
