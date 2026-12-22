// ====== State ======
let connections = [];
// 会话按连接 id 保活：最小化只是把窗口缩回卡片位置，连接不中断
const sessions = new Map();
let activeSessionId = null;
let zoomLevel = 1;

const typeIcons = { ssh: '🖥', vnc: '🖱', rdp: '🪟' };
const typeColors = { ssh: '#4f8cff', vnc: '#28a745', rdp: '#ffc107' };

// 顶栏 💬 聊天室：新窗口打开，atRd（已读回执）/ stChat 由对端服务解析
const CHAT_URL = 'https://chat.51pwn.com/?cnId=remote-connect-manager&atRd=true&stChat=1';

// ====== Init ======
// 先做登录检查（见 auth.js）：未登录时不加载任何业务数据
document.addEventListener('DOMContentLoaded', () => {
  if (window.RCMAuth) {
    window.RCMAuth.boot(startApp);
  } else {
    startApp();
  }
});

let appStarted = false;
function startApp() {
  if (appStarted) return;
  appStarted = true;
  loadConnections();
  document.getElementById('btn-add').addEventListener('click', () => openConfigModal());
  document.getElementById('btn-keys').addEventListener('click', openKeysModal);
  document.getElementById('config-form').addEventListener('submit', onSaveConfig);
  document.getElementById('btn-close-session').addEventListener('click', closeSession);
  document.getElementById('btn-reconnect').addEventListener('click', reconnectActiveSession);

  // 会话快捷键（捕获阶段处理，终端里也生效，且不再把按键送给远端 shell）：
  //   Ctrl+R 重连当前 SSH 会话（顺手拦掉浏览器刷新）
  //   Ctrl+X 关闭当前会话
  document.addEventListener('keydown', (e) => {
    if (!e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    const t = e.target;
    const inTerm = !!(t && t.closest && t.closest('.xterm'));
    const tag = ((t && t.tagName) || '').toLowerCase();
    if (!inTerm && (tag === 'input' || tag === 'textarea' || tag === 'select')) return;
    const k = (e.key || '').toLowerCase();
    if (k === 'r') {
      const s = activeSession();
      if (!s) return;
      e.preventDefault(); // 始终拦掉浏览器刷新
      // 连接还活着时不抢 Ctrl+R：它就是 shell 的「历史反查」，照旧送给终端
      if (s.online === true) return;
      e.stopPropagation();
      reconnectActiveSession();
    } else if (k === 'x') {
      if (!activeSession()) return;
      e.preventDefault(); e.stopPropagation();
      closeSession();
    }
  }, true);
  document.getElementById('btn-minimize').addEventListener('click', minimizeSession);
  document.getElementById('btn-zoom-in').addEventListener('click', () => changeZoom(0.1));
  document.getElementById('btn-zoom-out').addEventListener('click', () => changeZoom(-0.1));
  document.getElementById('btn-zoom-reset').addEventListener('click', () => setZoom(1));
  document.getElementById('btn-fullscreen').addEventListener('click', toggleFullscreen);
  document.getElementById('btn-vnc-fill').addEventListener('click', () => {
    const s = activeSession();
    if (s && s.toggleFill) s.toggleFill();
  });
  document.getElementById('btn-about').addEventListener('click', openAboutModal);
  document.getElementById('btn-settings').addEventListener('click', openSettingsModal);
  document.getElementById('settings-save').addEventListener('click', saveSettings);
  // 自升级：启动时静默检查新版本（桌面版可一键替换重启）
  if (window.RCMUpdate) window.RCMUpdate.init();
  // 聊天室（顶栏常驻，固定频道）：与会话工具条上的按服务器聊天互不干扰
  const chatRoomBtn = document.getElementById('btn-chat-room');
  if (chatRoomBtn) {
    chatRoomBtn.addEventListener('click', () => {
      window.open(CHAT_URL, 'rcm-chat-room', 'noopener,width=1024,height=760');
    });
  }
  // 卡片区域：数字快筛 + 方向键/Tab/Enter 键盘导航
  document.addEventListener('keydown', onCardFilterKeydown);
  document.getElementById('card-grid').addEventListener('keydown', onCardGridKeydown);
  document.getElementById('btn-upload').addEventListener('click', pickFileForUpload);
  document.getElementById('btn-sftp').addEventListener('click', () => {
    const s = activeSession();
    if (s) openSftpModal(s.conn);
  });
  document.getElementById('btn-tunnel').addEventListener('click', () => {
    const s = activeSession();
    if (s) openTunnelModal(s.conn);
  });
  // 网络拓扑：采集这台 SSH 服务器当前的连接，画成可拖动的 SVG 拓扑图
  document.getElementById('btn-netgraph').addEventListener('click', () => {
    const s = activeSession();
    if (!s || !s.conn || s.conn.type !== 'ssh') return;
    if (window.RCMNetgraph && window.RCMNetgraph.isOpen()) {
      window.RCMNetgraph.close();
      return;
    }
    if (window.RCMNetgraph) window.RCMNetgraph.open(s.conn.id, s.conn.name);
  });
  document.getElementById('btn-chat').addEventListener('click', openServerChat);
  document.getElementById('btn-history').addEventListener('click', toggleHistoryPanel);
  document.getElementById('history-close').addEventListener('click', hideHistoryPanel);
  document.getElementById('history-list').addEventListener('click', onHistoryListClick);
  document.getElementById('history-select-all').addEventListener('change', (e) => {
    document.querySelectorAll('#history-list .history-check').forEach((cb) => { cb.checked = e.target.checked; });
    updateHistorySel();
  });
  document.getElementById('history-del-sel').addEventListener('click', deleteSelectedHistory);
  document.getElementById('history-clear').addEventListener('click', clearHistoryAll);
  document.getElementById('history-limit').addEventListener('change', onHistoryLimitChange);
  document.getElementById('btn-drive').addEventListener('click', () => {
    const s = activeSession();
    if (s) openDriveModal(s.conn);
  });
  document.getElementById('sftp-upload-btn').addEventListener('click', uploadSftpFile);
  document.getElementById('sftp-mkdir-btn').addEventListener('click', mkdirSftp);
  document.getElementById('sftp-del-btn').addEventListener('click', () => {
    removeSftpItems(Array.from(sftpSelected, ([path, dir]) => ({ path, dir })), true);
  });
  document.getElementById('sftp-sync-btn').addEventListener('click', () => {
    if (!sftpConn) return;
    syncToLocal(sftpSource(sftpConn.id), sftpCurrent || '.');
  });
  document.getElementById('drive-sync-btn').addEventListener('click', () => {
    syncToLocal(driveSource(), driveCurrent || '');
  });
  document.getElementById('sftp-up').addEventListener('click', () => {
    if (!sftpCurrent) return;
    const parent = sftpCurrent.replace(/\/+$/, '').split('/').slice(0, -1).join('/') || '/';
    loadSftp(parent);
  });
  document.getElementById('sftp-go').addEventListener('click', () => {
    loadSftp(document.getElementById('sftp-path').value.trim() || '/');
  });
  document.getElementById('sftp-path').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') loadSftp(e.target.value.trim() || '/');
  });
  document.getElementById('tunnel-form').addEventListener('submit', createTunnel);
  document.querySelectorAll('input[name="tunnel_mode"]').forEach((el) => {
    el.addEventListener('change', () => toggleTunnelMode());
  });
  document.getElementById('drive-refresh').addEventListener('click', () => loadDrive(driveCurrent));
  document.getElementById('drive-up').addEventListener('click', () => {
    if (!driveCurrent) return;
    const parent = driveCurrent.split('/').slice(0, -1).join('/');
    loadDrive(parent);
  });
  // 系统剪贴板粘贴（Cmd+V / Ctrl+V）直接转发到当前会话
  document.addEventListener('paste', pasteToSession, true);
  // 系统复制命令（Cmd+C / 菜单复制）把终端选区写入系统剪贴板
  document.addEventListener('copy', copySessionSelection, true);
  // 拖拽文件/文件夹上传（仅 SSH 会话）
  const viewer = document.getElementById('session-viewer');
  viewer.addEventListener('dragover', onDragOver);
  viewer.addEventListener('dragleave', onDragLeave);
  viewer.addEventListener('drop', onDrop);
  document.getElementById('upload-close').addEventListener('click', closeUploadPanel);
}

// 浏览器菜单或系统复制快捷键触发：把会话里选中的文本写进剪贴板
function copySessionSelection(e) {
  // 弹窗里的输入框保留浏览器默认复制
  if (e.target && e.target.closest && e.target.closest('.modal')) return;
  const sess = activeSession();
  if (!sess || typeof sess.getSelection !== 'function') return;
  const text = sess.getSelection();
  if (!text) return;
  if (e.clipboardData) {
    e.clipboardData.setData('text/plain', text);
    e.preventDefault();
  }
}

// 捕获阶段处理粘贴：避免依赖终端内部 textarea 是否获得焦点
function pasteToSession(e) {
  const viewer = document.getElementById('session-viewer');
  if (!viewer || viewer.classList.contains('hidden')) return;
  // 弹窗里的输入框保留浏览器默认粘贴；xterm 的隐藏 textarea 交给会话处理
  if (e.target && e.target.closest && e.target.closest('.modal')) return;
  const sess = activeSession();
  if (!sess) return;

  // 剪贴板里是文件：SSH 会话直接上传，其余协议提示不支持
  const files = clipboardFiles(e.clipboardData || window.clipboardData);
  if (files.length) {
    e.preventDefault();
    e.stopPropagation();
    if (sess.conn.type === 'ssh') {
      uploadItemsToSession(sess, files.map((f) => ({ file: f, rel: f.name })));
    } else {
      showUploadUnsupported();
    }
    return;
  }

  if (typeof sess.paste !== 'function') return;
  const cd = e.clipboardData || window.clipboardData;
  const text = cd ? cd.getData('text') : '';
  if (!text) return;
  e.preventDefault();
  e.stopPropagation();
  sess.paste(text);
}

// clipboardFiles 从剪贴板取出文件列表（浏览器对普通文件的粘贴支持不一致，能取到就用）
function clipboardFiles(cd) {
  if (!cd) return [];
  if (cd.files && cd.files.length) return Array.from(cd.files);
  const out = [];
  if (cd.items) {
    for (const it of Array.from(cd.items)) {
      if (it.kind !== 'file') continue;
      const f = it.getAsFile ? it.getAsFile() : null;
      if (f) out.push(f);
    }
  }
  return out;
}

async function loadConnections() {
  const res = await fetch('/api/connections');
  connections = await res.json();
  // 卡片幻灯需要每条连接的历史截图；一次请求拿全，避免 N 个卡片发 N 个请求
  if (window.RCMShots) await window.RCMShots.loadAll();
  // 监听卡片也要跟连接卡片一起展示，这里顺带拉一次监听状态
  try {
    const nres = await fetch('/api/netcat/listeners');
    ncListeners = (await nres.json()).listeners || [];
  } catch (e) { /* 监听接口不可用时不影响连接卡片 */ }
  renderCards();
}

function renderCards() {
  // 3D 卡片墙里卡片被搬到别的容器，重渲染前先退出来
  window.dispatchEvent(new CustomEvent('rcm:cards-before-render'));
  if (window.RCMShots) window.RCMShots.stopAll();
  const grid = document.getElementById('card-grid');
  grid.innerHTML = '';
  connections.forEach(conn => {
    const card = document.createElement('div');
    card.className = 'card' + (conn.screenshot ? '' : ' no-screenshot') + (sessions.has(conn.id) ? ' live' : '');
    card.dataset.id = conn.id;
    card.dataset.ip = conn.host || '';
    // 卡片可聚焦：上下左右 / Tab 切换焦点，Enter 打开
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', `${conn.name} ${conn.host}:${conn.port}`);

    const bg = document.createElement('div');
    bg.className = 'card-bg';
    if (conn.screenshot) {
      bg.style.backgroundImage = `url('${conn.screenshot}?t=${Date.now()}')`;
    } else {
      bg.dataset.typeIcon = typeIcons[conn.type] || '🔗';
    }

    const overlay = document.createElement('div');
    overlay.className = 'card-overlay';

    const badge = document.createElement('div');
    badge.className = 'card-type-badge';
    badge.textContent = conn.type.toUpperCase();
    badge.style.color = typeColors[conn.type] || '#fff';

    const btns = document.createElement('div');
    btns.className = 'card-btns';
    btns.innerHTML = `
      <button class="icon-btn" title="编辑配置" onclick="event.stopPropagation(); openConfigModal('${conn.id}')">⚙</button>
      <button class="icon-btn danger" title="删除" onclick="event.stopPropagation(); deleteConnection('${conn.id}')">✕</button>
    `;
    // 卡片内小按钮不参与 Tab 顺序，Tab 直接在卡片之间切换
    btns.querySelectorAll('.icon-btn').forEach((b) => { b.tabIndex = -1; });

    const info = document.createElement('div');
    info.className = 'card-info';
    const left = document.createElement('div');
    left.innerHTML = `
      <div class="card-name">${escapeHtml(conn.name)}</div>
      <div class="card-meta">${conn.host}:${conn.port} · ${conn.username || ''}</div>
    `;
    info.appendChild(left);

    card.appendChild(bg);
    card.appendChild(overlay);
    card.appendChild(badge);
    card.appendChild(btns);
    card.appendChild(info);

    card.addEventListener('click', () => openSession(conn));
    grid.appendChild(card);
    // 缩略图接上历史截图幻灯（没有历史时自动保持图标态）
    if (window.RCMShots) window.RCMShots.attach(card, conn.id, conn.screenshot);
  });
  renderNcCards(grid);
  // 重新渲染后保持当前数字筛选状态
  applyCardFilter(cardFilter);
  // 页面加载完成后默认聚焦第一张卡片，方便直接键盘操作
  focusFirstCardOnLoad();
}

let initialCardFocused = false;
function focusFirstCardOnLoad() {
  if (initialCardFocused || cardFilter) return;
  const auth = document.getElementById('auth-overlay');
  if (auth && !auth.classList.contains('hidden')) return;
  if (document.querySelector('.modal:not(.hidden)')) return;
  const card = document.querySelector('#card-grid .card:not(.card-filtered-out)');
  if (!card) return;
  initialCardFocused = true;
  card.focus({ preventScroll: true });
}

// 每个 Netcat 监听也是一张卡片：点卡片进监听详情，可直接开终端
function renderNcCards(grid) {
  (ncListeners || []).forEach((l) => {
    const card = document.createElement('div');
    card.className = 'card nc-card no-screenshot' + (l.running ? ' live' : '');
    card.dataset.ncid = l.id;
    card.dataset.ip = l.bind || '';
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', `${l.name} ${l.bind || '0.0.0.0'}:${l.port}`);
    card.innerHTML = `
      <div class="card-bg" data-type-icon="🛰"></div>
      <div class="card-overlay"></div>
      <div class="card-type-badge">NETCAT</div>
      <div class="card-btns">
        <button class="icon-btn" title="${l.running ? '停止监听' : '启动监听'}">${l.running ? '■' : '▶'}</button>
        <button class="icon-btn" title="编辑监听配置">⚙</button>
        <button class="icon-btn danger" title="删除监听">✕</button>
      </div>
      <div class="card-info"><div>
        <div class="card-name">${escapeHtml(l.name)}</div>
        <div class="card-meta">${escapeHtml(l.bind || '0.0.0.0')}:${l.port} · ${l.mode} · ${l.active} 个会话${l.running ? '' : ' · 未启动'}</div>
      </div></div>`;
    const [btnToggle, btnEdit, btnDel] = card.querySelectorAll('.card-btns .icon-btn');
    btnToggle.tabIndex = -1; btnEdit.tabIndex = -1; btnDel.tabIndex = -1;
    btnToggle.addEventListener('click', async (e) => {
      e.stopPropagation();
      await toggleListener(l);
      loadConnections();
    });
    btnEdit.addEventListener('click', (e) => {
      e.stopPropagation();
      openListenerForm(l.id);
    });
    btnDel.addEventListener('click', async (e) => {
      e.stopPropagation();
      await deleteListener(l.id);
      loadConnections();
    });
    card.addEventListener('click', () => openNetcatFor(l.id));
    grid.appendChild(card);
  });
}

// ====== 卡片键盘导航与数字快筛 ======
// 没有任何连接/弹窗打开时，直接按数字键按 IP 过滤卡片；
// 过滤后只剩 1 张卡片则自动聚焦，回车即可打开。
let cardFilter = '';

function isCardQuickKeyBlocked() {
  const ae = document.activeElement;
  if (ae) {
    const tag = (ae.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || ae.isContentEditable) return true;
  }
  const auth = document.getElementById('auth-overlay');
  if (auth && !auth.classList.contains('hidden')) return true;
  const viewer = document.getElementById('session-viewer');
  if (viewer && !viewer.classList.contains('hidden')) return true;
  if (document.querySelector('.modal:not(.hidden)')) return true;
  if (typeof ncWindows !== 'undefined' && ncWindows && ncWindows.size) return true;
  if (typeof hktOpen === 'function' && hktOpen()) return true;
  return false;
}

function applyCardFilter(query) {
  cardFilter = query || '';
  const grid = document.getElementById('card-grid');
  if (!grid) return;
  const cards = Array.from(grid.querySelectorAll('.card'));
  let shown = 0;
  let only = null;
  cards.forEach((card) => {
    const hostDigits = String(card.dataset.ip || '').replace(/\D/g, '');
    const ok = !cardFilter || hostDigits.includes(cardFilter);
    card.classList.toggle('card-filtered-out', !ok);
    if (ok) { shown++; only = card; }
  });
  const bar = document.getElementById('card-filter-bar');
  if (bar) {
    if (!cardFilter) {
      bar.classList.add('hidden');
    } else {
      const en = window.I18N && I18N.lang === 'en';
      const hint = shown === 1
        ? (en ? 'Enter to open · Esc to clear' : 'Enter 打开 · Esc 清除')
        : (en ? 'Esc to clear' : 'Esc 清除');
      bar.textContent = en
        ? `IP filter "${cardFilter}" · ${shown} match${shown === 1 ? '' : 'es'} · ${hint}`
        : `IP 筛选 "${cardFilter}" · 匹配 ${shown} 张 · ${hint}`;
      bar.classList.remove('hidden');
    }
  }
  if (cardFilter && shown === 1 && only) only.focus();
}

function clearCardFilter() {
  if (cardFilter) applyCardFilter('');
}

// 方向键在可见卡片间按空间位置移动焦点
function focusAdjacentCard(card, dir) {
  const cards = Array.from(document.querySelectorAll('#card-grid .card'))
    .filter((c) => !c.classList.contains('card-filtered-out'));
  const r = card.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  let best = null;
  let bestScore = Infinity;
  cards.forEach((c) => {
    if (c === card) return;
    const cr = c.getBoundingClientRect();
    const dx = (cr.left + cr.width / 2) - cx;
    const dy = (cr.top + cr.height / 2) - cy;
    let primary;
    let secondary;
    if (dir === 'right') { if (dx <= 4) return; primary = dx; secondary = Math.abs(dy); }
    else if (dir === 'left') { if (dx >= -4) return; primary = -dx; secondary = Math.abs(dy); }
    else if (dir === 'down') { if (dy <= 4) return; primary = dy; secondary = Math.abs(dx); }
    else { if (dy >= -4) return; primary = -dy; secondary = Math.abs(dx); }
    const score = primary + secondary * 2.5;
    if (score < bestScore) { bestScore = score; best = c; }
  });
  if (best) {
    best.focus();
    best.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}

function onCardFilterKeydown(e) {
  if (e.defaultPrevented) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (isCardQuickKeyBlocked()) return;
  const k = e.key;
  if (/^[0-9]$/.test(k)) {
    e.preventDefault();
    applyCardFilter(cardFilter + k);
    return;
  }
  if (k === 'Backspace' && cardFilter) {
    e.preventDefault();
    applyCardFilter(cardFilter.slice(0, -1));
    return;
  }
  if (k === 'Escape' && cardFilter) {
    e.preventDefault();
    e.stopPropagation();
    clearCardFilter();
  }
}

function onCardGridKeydown(e) {
  const card = e.target && e.target.closest ? e.target.closest('.card') : null;
  if (!card || e.target !== card) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    card.click();
    return;
  }
  const dirs = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };
  const dir = dirs[e.key];
  if (!dir) return;
  e.preventDefault();
  focusAdjacentCard(card, dir);
}

function escapeHtml(s) {
  const d = document.createElement('div');
  d.textContent = s;
  return d.innerHTML;
}

// ====== Config Modal ======
async function openConfigModal(id) {
  const form = document.getElementById('config-form');
  form.reset();
  document.getElementById('modal-title').textContent = id ? '编辑连接' : '新建连接';

  // 必须等密钥选项真正填进 select 之后再回填 key_name：
  // 之前这里是 fire-and-forget，回填时 select 里还没有对应 option，
  // 给 select.value 赋不存在的值会被浏览器静默丢弃，保存时空 key_name 落库，
  // 表现为「选了密钥 / 原来配好的密钥，保存后就不生效了」。
  await loadKeyOptions();
  resetConnNcSection();

  if (id) {
    // 列表里没有密码，编辑时取完整配置，避免保存时把密码清空
    let conn = connections.find(c => c.id === id);
    try {
      const res = await fetch(`/api/connections/${id}`);
      if (res.ok) conn = await res.json();
    } catch (e) {}
    if (conn) {
      form.id.value = conn.id;
      form.name.value = conn.name;
      form.type.value = conn.type;
      form.host.value = conn.host;
      form.port.value = conn.port;
      form.username.value = conn.username;
      form.auth_type.value = conn.auth_type || 'key';
      setKeySelection(conn.key_name || '');
      form.password.value = conn.password || '';
      form.width.value = conn.width || 1280;
      form.height.value = conn.height || 720;
      form.color_depth.value = conn.color_depth || 24;
      form.vnc_quality.value = conn.vnc_quality || 'medium';
    }
  } else {
    form.id.value = '';
    form.type.value = 'ssh';
    form.port.value = 22;
    form.width.value = 1280;
    form.height.value = 720;
  }
  onTypeChange();
  onAuthChange();
  onKeySelectChange();
  document.getElementById('config-modal').classList.remove('hidden');
}

function closeModal() {
  document.getElementById('config-modal').classList.add('hidden');
}

// 每次打开「新建连接」都把 Netcat 区恢复成默认，避免上一次的规则残留
function resetConnNcSection() {
  const form = document.getElementById('config-form');
  const box = document.getElementById('conn-nc-rules');
  if (box) box.innerHTML = '';
  if (!form) return;
  if (form.nc_mode) form.nc_mode.value = 'shell';
  if (form.nc_auto_start) form.nc_auto_start.checked = true;
  if (form.nc_auto_cmds) form.nc_auto_cmds.value = '';
  if (form.nc_java_code_base) form.nc_java_code_base.value = '';
  if (form.nc_java_class_name) form.nc_java_class_name.value = 'Exploit';
  if (form.nc_serve_payload_dir) form.nc_serve_payload_dir.checked = true;
  onConnNcModeChange();
  // RMI / 规则都要按 payload 文件选择
  loadNcPayloadOptions().then(() => {
    const sel = document.getElementById('nc-conn-payload-file');
    if (sel) fillPayloadSelect(sel, '');
  });
}

function onConnNcModeChange() {
  const modeEl = document.getElementById('nc-conn-mode');
  if (!modeEl) return;
  const mode = modeEl.value;
  document.getElementById('nc-conn-autocmd-row').classList.toggle('hidden', mode !== 'shell');
  document.getElementById('nc-conn-ldap').classList.toggle('hidden', mode !== 'ldap');
  document.getElementById('nc-conn-http').classList.toggle('hidden', mode !== 'http');
  document.getElementById('nc-conn-rmi').classList.toggle('hidden', mode !== 'rmi');
}

function onTypeChange() {
  const type = document.getElementById('conn-type').value;
  const portMap = { ssh: 22, vnc: 5900, rdp: 3389, telnet: 23, netcat: 8888 };
  const portInput = document.querySelector('input[name="port"]');
  if (!portInput.value || [22, 5900, 3389, 23, 8888].includes(parseInt(portInput.value))) {
    portInput.value = portMap[type];
  }
  const isNc = type === 'netcat';
  // 监听不需要主机 / 用户名 / 分辨率这些连接字段
  document.querySelectorAll('#config-form .conn-only').forEach((el) => el.classList.toggle('hidden', isNc));
  document.getElementById('nc-conn-section').classList.toggle('hidden', !isNc);
  document.getElementById('auth-section').style.display = isNc ? 'none' : '';
  document.getElementById('quality-row').classList.toggle('hidden', isNc || type !== 'rdp');
  document.getElementById('vnc-quality-row').classList.toggle('hidden', isNc || type !== 'vnc');
  document.querySelector('input[name="host"]').required = !isNc;
  const portLabel = document.getElementById('port-label');
  if (portLabel) portLabel.textContent = isNc ? '监听端口' : '端口';

  if (isNc) {
    onConnNcModeChange();
    return;
  }

  // SSH 用密钥/密码二选一；VNC/RDP/Telnet 只需要密码
  document.getElementById('auth-type').parentElement.classList.toggle('hidden', type !== 'ssh');
  if (type === 'ssh') {
    onAuthChange();
  } else {
    document.getElementById('key-section').classList.add('hidden');
    document.getElementById('pass-section').classList.remove('hidden');
  }
}

function onAuthChange() {
  const auth = document.getElementById('auth-type').value;
  document.getElementById('key-section').classList.toggle('hidden', auth !== 'key');
  document.getElementById('pass-section').classList.toggle('hidden', auth !== 'password');
}

async function loadKeyOptions() {
  try {
    const res = await fetch('/api/keys');
    const keys = await res.json();
    window._keysCache = keys;
    const sel = document.getElementById('key-select');
    sel.innerHTML = '<option value="">-- 选择密钥 --</option>';
    keys.forEach(k => {
      const opt = document.createElement('option');
      opt.value = k.name;
      opt.textContent = k.encrypted
        ? `${k.name}（加密）`
        : (k.source ? `${k.name}  (${k.source})` : k.name);
      sel.appendChild(opt);
    });
  } catch (e) {}
}

// 选中密钥；若该密钥已不在密钥库里，仍然把原值保留显示出来，
// 避免「一打开编辑就把 key_name 空掉」再保存回库里
function setKeySelection(value) {
  const sel = document.getElementById('key-select');
  if (!sel) return;
  if (!value) {
    sel.value = '';
    return;
  }
  if (!Array.from(sel.options).some((o) => o.value === value)) {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = `${value}（密钥库中不存在）`;
    sel.appendChild(opt);
  }
  sel.value = value;
}

// 选中加密密钥时，密码栏变为"密钥口令"并显示
function onKeySelectChange() {
  const sel = document.getElementById('key-select');
  const keys = window._keysCache || [];
  const k = keys.find(x => x.name === sel.value);
  const passSection = document.getElementById('pass-section');
  const passLabel = passSection.querySelector('label');
  const passInput = passSection.querySelector('input');
  if (k && k.encrypted) {
    passSection.classList.remove('hidden');
    passLabel.textContent = '密钥口令（该私钥已加密）';
    passInput.placeholder = '输入私钥口令';
  } else {
    passLabel.textContent = '密码';
    passInput.placeholder = '';
    document.getElementById('pass-section').classList.toggle(
      'hidden', document.getElementById('auth-type').value !== 'password');
  }
}

async function onSaveConfig(e) {
  e.preventDefault();
  const form = e.target;

  // 「Netcat 监听」不写连接库，直接建一条监听
  if (form.type.value === 'netcat') {
    const body = {
      name: (form.name.value || '').trim() || `监听 ${form.port.value}`,
      bind: '0.0.0.0',
      port: parseInt(form.port.value, 10),
      mode: form.nc_mode.value,
      auto_start: form.nc_auto_start.checked,
      banner: '',
      auto_cmds: parseNcAutoCmds(form.nc_auto_cmds.value),
      rules: collectNcRules(document.getElementById('conn-nc-rules')),
      java_code_base: (form.nc_java_code_base.value || '').trim(),
      java_class_name: (form.nc_java_class_name.value || '').trim(),
      serve_payload_dir: !!form.nc_serve_payload_dir.checked,
      payload_file: form.nc_payload_file.value,
    };
    const res = await fetch('/api/netcat/listeners', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      alert('创建监听失败：' + (d.error || res.statusText));
      return;
    }
    closeModal();
    if (d.listener && d.listener.id) ncSelectedId = d.listener.id;
    await loadConnections();
    return;
  }

  const isSSH = form.type.value === 'ssh';
  // 密钥认证但没选中密钥时直接拦住：这种配置以前能"保存成功"，但一连接就
  // 没有可用的认证方式，只剩密码兜底，表现得像"密钥保存了却不生效"
  if (isSSH && form.auth_type.value === 'key' && !form.key_name.value) {
    alert('当前是「密钥」认证，但没有选中任何密钥。请在下拉框里选择一个私钥，或到「密钥」页导入/生成。');
    return;
  }
  const data = {
    name: form.name.value,
    type: form.type.value,
    host: form.host.value,
    port: parseInt(form.port.value),
    username: form.username.value,
    auth_type: isSSH ? form.auth_type.value : 'password',
    key_name: isSSH ? form.key_name.value : '',
    password: form.password.value,
    width: parseInt(form.width.value),
    height: parseInt(form.height.value),
    color_depth: parseInt(form.color_depth.value) || 24,
    vnc_quality: form.vnc_quality.value || 'medium',
  };
  const id = form.id.value;
  const url = id ? `/api/connections/${id}` : '/api/connections';
  const method = id ? 'PUT' : 'POST';
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    alert('保存失败：' + (d.error || res.statusText));
    return;
  }
  closeModal();
  loadConnections();
}

async function deleteConnection(id) {
  if (!confirm('确认删除该连接？')) return;
  await fetch(`/api/connections/${id}`, { method: 'DELETE' });
  loadConnections();
}

// ====== Keys Modal ======
async function openKeysModal() {
  await loadKeysList();
  document.getElementById('keys-modal').classList.remove('hidden');
}

function closeKeysModal() {
  document.getElementById('keys-modal').classList.add('hidden');
}

async function loadKeysList() {
  const res = await fetch('/api/keys');
  const keys = await res.json();
  const list = document.getElementById('keys-list');
  list.innerHTML = '';
  keys.forEach(k => {
    const item = document.createElement('div');
    item.className = 'key-item';
    item.dataset.name = k.name;
    item.innerHTML = `
      <div class="key-item-header">
        <span class="key-item-name">${escapeHtml(k.name)}${
          k.source ? ` <span class="key-source">${escapeHtml(k.source)}</span>` : ''
        }</span>
        <span class="key-item-date">${k.created_at}</span>
      </div>
      <div class="key-pub">${escapeHtml(k.public_key || '(无公钥)')}</div>
      <div class="key-actions">
        <button class="btn-secondary" onclick="copyPubKey('${k.name}')">复制公钥</button>
        <button class="btn-secondary" onclick="editKey(this)">编辑</button>
        <button class="btn-secondary danger" onclick="deleteKey('${k.name}')">删除</button>
      </div>
    `;
    list.appendChild(item);
  });
}

// ====== 密钥编辑 ======
async function editKey(btn) {
  const item = btn.closest('.key-item');
  if (item.querySelector('.key-edit')) return;
  const name = item.dataset.name;
  let priv = '';
  try {
    const res = await fetch(`/api/keys/${encodeURIComponent(name)}`);
    const data = await res.json();
    priv = data.private_key || '';
  } catch (e) {}

  const pubText = item.querySelector('.key-pub').textContent.trim();
  const editor = document.createElement('div');
  editor.className = 'key-edit';
  editor.innerHTML = `
    <label>密钥名称</label>
    <input class="edit-name" value="${escapeHtml(name)}">
    <label>私钥内容</label>
    <textarea class="edit-priv" spellcheck="false"></textarea>
    <label>公钥内容（留空则自动从私钥推导）</label>
    <textarea class="edit-pub" spellcheck="false"></textarea>
    <div class="key-edit-actions">
      <button type="button" class="btn-secondary" onclick="cancelKeyEdit(this)">取消</button>
      <button type="button" class="btn-primary" onclick="saveKeyEdit(this)">保存</button>
    </div>`;
  editor.querySelector('.edit-priv').value = priv;
  editor.querySelector('.edit-pub').value = pubText.startsWith('(') ? '' : pubText;
  item.appendChild(editor);
  editor.querySelector('.edit-name').focus();
}

function cancelKeyEdit(btn) {
  const editor = btn.closest('.key-edit');
  if (editor) editor.remove();
}

async function saveKeyEdit(btn) {
  const item = btn.closest('.key-item');
  const oldName = item.dataset.name;
  const newName = item.querySelector('.edit-name').value.trim();
  const priv = item.querySelector('.edit-priv').value;
  const pub = item.querySelector('.edit-pub').value.trim();
  if (!newName) return alert('密钥名称不能为空');
  if (!priv) return alert('私钥内容不能为空');

  const res = await fetch(`/api/keys/${encodeURIComponent(oldName)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ new_name: newName, private_key: priv, public_key: pub }),
  });
  if (!res.ok) {
    let msg = '保存失败';
    try { msg = (await res.json()).error || msg; } catch (e) {}
    return alert(msg);
  }
  await loadKeysList();
}

async function scanSSHKeys() {  const res = await fetch('/api/keys/scan', { method: 'POST' });
  const data = await res.json();
  const imported = data.imported || [];
  const skipped = data.skipped || [];
  let msg = `扫描目录: ${data.dir}\n新导入 ${imported.length} 个`;
  if (imported.length) msg += `: ${imported.join(', ')}`;
  if (skipped.length) msg += `\n跳过 ${skipped.length} 个（已存在/加密/非私钥）: ${skipped.join(', ')}`;
  alert(msg);
  loadKeysList();
}

async function generateKey() {
  const name = document.getElementById('new-key-name').value.trim();
  if (!name) return alert('请输入密钥名称');
  await fetch('/api/keys/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  document.getElementById('new-key-name').value = '';
  loadKeysList();
}

async function copyPubKey(name) {
  const res = await fetch(`/api/keys/${name}/public`);
  const data = await res.json();
  navigator.clipboard.writeText(data.public_key);
  alert('公钥已复制到剪贴板，请添加到目标服务器的 ~/.ssh/authorized_keys');
}

async function deleteKey(name) {
  if (!confirm(`确认删除密钥 ${name}？`)) return;
  await fetch(`/api/keys/${name}`, { method: 'DELETE' });
  loadKeysList();
}

// ====== Session ======
function activeSession() {
  return activeSessionId ? sessions.get(activeSessionId) : null;
}

function sessionPool() {
  return document.getElementById('session-pool');
}

// 会话头部的连接状态：仅 SSH 会话显示
function syncConnStatus() {
  const wrap = document.getElementById('conn-status');
  const btn = document.getElementById('btn-reconnect');
  if (!wrap || !btn) return;
  const sess = (typeof activeSession === 'function') ? activeSession() : null;
  if (!sess || sess.conn.type !== 'ssh') {
    wrap.classList.add('hidden');
    btn.classList.add('hidden');
    return;
  }
  wrap.classList.remove('hidden');
  const online = sess.online;
  const state = online === true ? 'online' : (online === false ? 'offline' : 'connecting');
  wrap.classList.remove('status-online', 'status-offline', 'status-connecting');
  wrap.classList.add('status-' + state);
  document.getElementById('conn-status-text').textContent =
    state === 'online' ? '已连接' : (state === 'offline' ? '已断开' : '连接中…');
  // 只有确认断开后才给「重连」按钮，连接中/已连接时隐藏
  btn.classList.toggle('hidden', state !== 'offline');
}

function reconnectActiveSession() {
  const sess = activeSession();
  if (!sess || typeof sess.reconnect !== 'function') return;
  sess.reconnect();
}

// ====== 服务器聊天 ======
// 频道规则：SSH 优先用服务器的网卡 MAC（同一台机器的人自动进同一个房间），
// 拿不到 MAC、或本来就是 VNC / RDP / Telnet 时退回 ip:port，保证任何时候都进得去。
const CHAT_BASE = 'https://chat.51pwn.com/';
const chatChannels = new Map(); // 连接 id → 频道

function chatBase() {
  try {
    const v = localStorage.getItem('rcm.chat.base');
    if (v && /^https?:\/\//.test(v)) return v;
  } catch (e) {}
  return CHAT_BASE;
}

function chatURL(channel) {
  const base = chatBase();
  const sep = base.includes('?') ? '&' : '?';
  // MAC 里的冒号在 query 里合法，保留原样更好读，也避免对方页面按字符串比对时对不上
  const id = encodeURIComponent(channel).replace(/%3A/gi, ':');
  return `${base}${sep}cnId=${id}&atRd=true&stChat=1`;
}

async function resolveChatChannel(conn) {
  if (chatChannels.has(conn.id)) return chatChannels.get(conn.id);
  let channel = `${conn.host}:${conn.port}`;
  if (conn.type === 'ssh') {
    try {
      const res = await fetch(`/api/connections/${encodeURIComponent(conn.id)}/chat`, { cache: 'no-store' });
      if (res.ok) {
        const d = await res.json();
        if (d && d.channel) channel = d.channel;
      }
    } catch (e) {}
  }
  chatChannels.set(conn.id, channel);
  return channel;
}

// 菜单栏 💬：在新窗口打开聊天，同一条连接复用同一个窗口
async function openServerChat() {
  const sess = activeSession();
  if (!sess || !sess.conn) return;
  const conn = sess.conn;
  const btn = document.getElementById('btn-chat');
  if (btn.dataset.busy === '1') return;
  // 先占位再等接口：弹窗必须在点击手势里创建，否则会被浏览器拦掉
  const win = window.open('', `rcm-chat-${conn.id}`);
  if (!win) {
    snipToast(I18N.lang === 'en' ? 'Popup blocked: allow popups for this site' : '弹窗被拦截：请允许本站弹出窗口');
    return;
  }
  btn.dataset.busy = '1';
  let channel;
  try {
    channel = await resolveChatChannel(conn);
  } finally {
    btn.dataset.busy = '';
  }
  if (win.closed) return;
  win.location.href = chatURL(channel);
  btn.title = (I18N.lang === 'en' ? 'Server chat · channel ' : '服务器聊天 · 频道 ') + channel;
  snipToast((I18N.lang === 'en' ? 'Chat channel: ' : '聊天频道：') + channel);
}

function showViewer(sess) {
  document.getElementById('session-title').textContent =
    `${sess.conn.name} (${sess.conn.type.toUpperCase()})`;
  // 文件上传只对 RDP（共享盘）提供；SFTP 与端口转发只对 SSH 提供
  const type = sess.conn.type;
  document.getElementById('btn-upload').classList.toggle('hidden', type !== 'rdp');
  document.getElementById('btn-drive').classList.toggle('hidden', type !== 'rdp');
  document.getElementById('btn-sftp').classList.toggle('hidden', type !== 'ssh');
  document.getElementById('btn-tunnel').classList.toggle('hidden', type !== 'ssh');
  document.getElementById('btn-history').classList.toggle('hidden', type !== 'ssh');
  document.getElementById('btn-snippets').classList.toggle('hidden', type !== 'ssh');
  document.getElementById('btn-vnc-fill').classList.toggle('hidden', type !== 'vnc');
  document.getElementById('btn-netgraph').classList.toggle('hidden', type !== 'ssh');
  // 聊天对所有会话类型开放：SSH 用服务器 MAC 当频道，其余退回 ip:port
  document.getElementById('btn-chat').classList.toggle('hidden', false);
  // 网络拓扑面板只属于 SSH 会话，切走/最小化时收回
  if (type !== 'ssh' && window.RCMNetgraph && window.RCMNetgraph.isOpen()) window.RCMNetgraph.close();
  syncVncFillButton();
  hideHistoryPanel();
  hideSnippetPanel();
  syncConnStatus();
  document.getElementById('session-viewer').classList.remove('hidden');
}

function markCardLive(connId, live) {
  const card = document.querySelector(`.card[data-id="${connId}"]`);
  if (card) card.classList.toggle('live', live);
}

// VNC 显示模式按钮：底色高亮表示当前是「铺满裁切」，否则是「适应窗口」
function syncVncFillButton() {
  const btn = document.getElementById('btn-vnc-fill');
  const sess = (typeof activeSession === 'function') ? activeSession() : null;
  const on = !!(sess && sess.conn && sess.conn.type === 'vnc' && sess.fill);
  btn.classList.toggle('on', on);
  btn.title = on ? '当前：铺满（裁切溢出）→ 点击恢复「适应窗口」'
                 : '当前：适应窗口（等比留边）→ 点击「铺满裁切」';
}

// 取该连接最后已知的 shell 目录（后端在会话断开后仍保留），用于登录/重连后还原
async function fetchLastCwd(connId, timeoutMs = 2500) {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const res = await fetch(`/api/ssh/${connId}/cwd`, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) return '';
    const d = await res.json();
    if (d && typeof d.cwd === 'string' && d.cwd.startsWith('/')) return d.cwd;
  } catch (e) {}
  return '';
}

async function openSession(conn) {
  clearCardFilter();
  // 已有存活会话：从卡片位置等比放大回来，不重建连接
  const alive = sessions.get(conn.id);
  if (alive) {
    restoreSession(alive);
    return;
  }

  // 列表接口不返回密码，这里取完整配置（VNC/RDP 需要密码）
  try {
    const res = await fetch(`/api/connections/${conn.id}`);
    if (res.ok) conn = await res.json();
  } catch (e) {}

  const body = document.getElementById('session-body');
  body.innerHTML = '';
  const stage = document.createElement('div');
  stage.className = 'session-stage';
  body.appendChild(stage);

  let sess = null;
  if (conn.type === 'ssh') {
    // 登录时也还原上次的目录：先问后端这个连接最后停在哪
    const lastCwd = await fetchLastCwd(conn.id);
    sess = startSSHSession(conn, stage, lastCwd);
  }
  else if (conn.type === 'vnc') sess = startVNCSession(conn, stage);
  else if (conn.type === 'rdp' || conn.type === 'telnet') sess = startGuacSession(conn, stage);
  if (!sess) {
    body.innerHTML = '';
    return;
  }

  sessions.set(conn.id, sess);
  activeSessionId = conn.id;
  zoomLevel = 1;
  sess.zoom = 1;
  showViewer(sess);
  // 会话是先建后显示的：可见之后再量一次，避免按隐藏状态（0 尺寸/旧字体）算出的行列
  if (sess.refit) sess.refit();
  markCardLive(conn.id, true);
  startBackgroundUpdater(sess);
}

// 计算舞台与卡片之间的等比缩放和位移，最小化/恢复共用
function stageCardDelta(sess) {
  const card = document.querySelector(`.card[data-id="${sess.conn.id}"]`);
  if (!card) return null;
  const from = sess.stage.getBoundingClientRect();
  const to = card.getBoundingClientRect();
  if (!from.width || !from.height || !to.width || !to.height) return null;
  return {
    scale: Math.min(to.width / from.width, to.height / from.height),
    dx: to.left + to.width / 2 - (from.left + from.width / 2),
    dy: to.top + to.height / 2 - (from.top + from.height / 2),
  };
}

// 最小化：等比例缩小并动画归位到该连接的卡片，连接保持存活
function minimizeSession() {
  const sess = activeSession();
  if (!sess) return;
  if (window.RCMNetgraph && window.RCMNetgraph.isOpen()) window.RCMNetgraph.close();

  const delta = stageCardDelta(sess);
  const header = document.querySelector('.session-header');
  let anim = null;
  if (delta) {
    anim = sess.stage.animate([
      { transform: 'translate(0, 0) scale(1)', opacity: 1 },
      { transform: `translate(${delta.dx}px, ${delta.dy}px) scale(${delta.scale})`, opacity: 0.2 },
    ], { duration: 420, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', fill: 'forwards' });
  }
  header.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 240, fill: 'forwards' });

  const finish = () => {
    if (anim) anim.cancel();
    header.getAnimations().forEach(a => a.cancel());
    document.getElementById('session-viewer').classList.add('hidden');
    // 移到离屏容器保活，后台继续按 10 秒间隔更新卡片背景
    sessionPool().appendChild(sess.stage);
    activeSessionId = null;
  };
  if (anim) anim.onfinish = finish;
  else setTimeout(finish, 0);
}

// 从卡片位置等比放大恢复会话窗口
function restoreSession(sess) {
  const body = document.getElementById('session-body');
  body.innerHTML = '';
  body.appendChild(sess.stage);
  showViewer(sess);
  if (sess.refit) sess.refit();

  activeSessionId = sess.conn.id;
  zoomLevel = sess.zoom || 1;
  applyZoom();

  const delta = stageCardDelta(sess);
  if (delta) {
    sess.stage.animate([
      { transform: `translate(${delta.dx}px, ${delta.dy}px) scale(${delta.scale})`, opacity: 0.2 },
      { transform: 'translate(0, 0) scale(1)', opacity: 1 },
    ], { duration: 420, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' });
  }
  document.querySelector('.session-header')
    .animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240 });
}

async function closeSession() {
  const sess = activeSession();
  if (window.RCMNetgraph && window.RCMNetgraph.isOpen()) window.RCMNetgraph.close();
  document.getElementById('session-viewer').classList.add('hidden');
  if (!sess) return;

  stopBackgroundUpdater(sess);
  // 先截图并等上传完成，再断开连接，保证关闭后卡片背景图是最新画面。
  // 但连接失败/超时的会话截出来只是错误提示，不能拿它覆盖原来的好图。
  if (canSnapshot(sess)) {
    try {
      const up = await uploadScreenshot(sess.conn.id, snapshotDataUrl(sess));
      applyShotResult(sess.conn.id, up);
    } catch (e) {}
  }

  // 关闭前先让后端把当前目录落一次盘（即使 prompt 不可解析，也能记住跟踪到的 cd 目录）
  if (sess.conn.type === 'ssh') await fetchLastCwd(sess.conn.id);

  sess.closed = true;
  try { sess.close(); } catch (e) {}
  try { sess.stage.remove(); } catch (e) {}
  sessions.delete(sess.conn.id);
  activeSessionId = null;
  markCardLive(sess.conn.id, false);
  document.getElementById('session-body').innerHTML = '';
  await loadConnections();
}

// ====== SSH 命令历史 ======
const HIST_LIMIT_KEY = 'rcm.cmdHistoryLimit';
const HIST_DEFAULT_LIMIT = 200;
let historyConnId = null;

function histStorageKey(id) { return `rcm.cmdHistory.${id}`; }

function getHistLimit() {
  const v = parseInt(localStorage.getItem(HIST_LIMIT_KEY) || '', 10);
  if (!Number.isFinite(v) || v < 10) return HIST_DEFAULT_LIMIT;
  return Math.min(v, 2000);
}

function loadHistory(id) {
  if (!id) return [];
  try {
    const arr = JSON.parse(localStorage.getItem(histStorageKey(id)) || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch (e) {
    return [];
  }
}

function saveHistory(id, arr) {
  try {
    localStorage.setItem(histStorageKey(id), JSON.stringify(arr.slice(0, getHistLimit())));
  } catch (e) {}
}

// 记录一条命令：相同命令只保留一份（重复执行时把它移到最前），方便点击复用
function pushHistory(id, cmd) {
  cmd = String(cmd || '').trim();
  if (!cmd) return;
  const arr = loadHistory(id);
  const idx = arr.indexOf(cmd);
  if (idx === 0) return; // 已经在最前，不用再记
  if (idx > 0) arr.splice(idx, 1);
  arr.unshift(cmd);
  saveHistory(id, arr);

  const panel = document.getElementById('history-panel');
  if (historyConnId === id && panel && !panel.classList.contains('hidden')) {
    if (idx > 0) {
      // 先摘掉旧的那一行（此时行列顺序仍与旧数组一致），再插到最前面
      const list = document.getElementById('history-list');
      const rows = list ? list.querySelectorAll('.history-row') : [];
      if (rows[idx]) {
        rows[idx].remove();
        renumberHistoryRows();
      }
    }
    insertHistoryRowTop(cmd);
  }
}

// 读取终端当前行（含提示符）到光标位置的文本，用于还原「整条命令」
function readLineText(term, maxLines = 8) {
  try {
    const buf = term.buffer.active;
    const endY = buf.baseY + buf.cursorY;
    const startY = Math.max(0, endY - (maxLines - 1));
    let text = '';
    for (let y = startY; y <= endY; y++) {
      const line = buf.getLine(y);
      if (!line) continue;
      const part = y === endY
        ? line.translateToString(true, 0, buf.cursorX)
        : line.translateToString(true);
      text += (y === startY ? '' : '\n') + part;
    }
    return text;
  } catch (e) {
    return '';
  }
}

// 读取从 promptStartY（绝对行号）到光标所在行的文本，命令从提示符那一行开始
function readCommandText(term, promptStartY) {
  if (!term || !term.buffer) return '';
  try {
    const buf = term.buffer.active;
    const endY = buf.baseY + buf.cursorY;
    if (typeof promptStartY !== 'number' || promptStartY > endY) return readLineText(term);
    let text = '';
    for (let y = promptStartY; y <= endY; y++) {
      const line = buf.getLine(y);
      if (!line) continue;
      const part = y === endY
        ? line.translateToString(true, 0, buf.cursorX)
        : line.translateToString(true);
      text += (y === promptStartY ? '' : '\n') + part;
    }
    return text;
  } catch (e) {
    return '';
  }
}

// 从终端输入里取出「已提交的命令行」，忽略方向键等 ESC 序列。
// 客户端只看得到按键：Tab 补全、方向键回放都由远端 shell 完成，
// 因此回车后以终端里实际显示的那一行（提示符之后）为准，按键缓冲只作兜底。
function feedHistoryBuffer(id, st, data, term) {
  for (let i = 0; i < data.length; i++) {
    const ch = data[i];
    if (st.esc) {
      // CSI/SS3 序列：读到终止字符为止
      if (ch >= '@' && ch <= '~' && ch !== '[' && ch !== 'O') st.esc = false;
      continue;
    }
    if (ch === '\x1b') { st.esc = true; continue; }
    if (ch === '\r' || ch === '\n') {
      // 回车这一刻光标还在命令行末尾，立刻读，避免读到下一行的新提示符
      commitHistoryLine(id, st, term ? readCommandText(term, st.startY) : '');
      continue;
    }
    if (ch === '\x7f' || ch === '\b') { st.cur = st.cur.slice(0, -1); continue; }
    if (ch === '\x03' || ch === '\x15') {
      // Ctrl-C / Ctrl-U：放弃当前未完成的（多行）命令
      st.cur = '';
      st.prompt = null;
      st.startY = null;
      st.lines = [];
      continue;
    }
    if (ch < ' ') continue;
    if (!st.prompt && term) {
      // 只取光标所在那一段（zsh 多行提示符的末行），并记住命令起始的绝对行号
      st.prompt = readLineText(term, 1);
      try { st.startY = term.buffer.active.baseY + term.buffer.active.cursorY; } catch (e) { st.startY = null; }
    }
    st.cur += ch;
  }
}

// 行尾是否以未转义的反斜杠结尾（奇数个 \ 才算续行）
function endsWithContinuation(line) {
  let n = 0;
  for (let i = line.length - 1; i >= 0 && line[i] === '\\'; i--) n++;
  return n % 2 === 1;
}

// 引号是否还没闭合（' " `），决定 shell 是否进入 PS2 续行
function hasUnclosedQuote(text) {
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote === '') {
      if (ch === "'" || ch === '"' || ch === '`') quote = ch;
      continue;
    }
    if (ch === '\\' && quote !== "'") { i++; continue; } // 双引号/反引号内反斜杠转义
    if (ch === quote) quote = '';
  }
  return quote !== '';
}

// 提交一条历史：以「回车时终端上光标之前那一行」为准（含 Tab 补全内容），
// 按键缓冲兜底。行尾反斜杠续行、引号未闭合时继续累积，最后合成完整一条命令。
function commitHistoryLine(id, st, termLine) {
  const typed = st.cur.trim();
  const prompt = st.prompt || '';
  st.cur = '';
  st.prompt = null;
  st.startY = null;

  // Ctrl+R / Ctrl+S 历史检索：检索时输入的不是真正要执行的命令，
  // 光标那行形如 (reverse-i-search)`air': ps -ef|grep "aireplay-ng"
  const isSearch = /i-search/.test(prompt);
  if (!typed && !(st.lines && st.lines.length) && !isSearch) return;

  let shown = String(termLine || '').replace(/\s+$/, '');
  let stripped = false;
  if (isSearch) {
    // 取最后一个 "': " 之后的内容，就是被检索出来、即将执行的命令
    const at = shown.lastIndexOf("': ");
    if (at >= 0) {
      shown = shown.slice(at + 3);
      stripped = true;
    }
  }
  if (prompt) {
    if (shown.startsWith(prompt)) {
      shown = shown.slice(prompt.length);
      stripped = true;
    } else {
      // 提示符可能被重绘/换行打断，退回到最后一次出现的提示符
      const idx = shown.lastIndexOf(prompt);
      if (idx >= 0) { shown = shown.slice(idx + prompt.length); stripped = true; }
    }
  }
  // PS2 续行兜底：没能捕获提示符时，去掉行首形如 dquote> / quote> / > 的续行标记
  if (!stripped && st.lines && st.lines.length > 0) {
    shown = shown.replace(/^[^\s>]{0,20}>\s*/, '').replace(/^>\s*/, '');
  }
  shown = shown.replace(/\s+$/, '').trim();
  // 没剥掉提示符就别用终端文本（会把 ┌──(root…)# 写进历史），退回按键缓冲
  const line = (stripped && shown.length >= typed.length) ? shown : typed;
  if (!line) return;

  st.lines = st.lines || [];
  st.lines.push(line);
  const joined = st.lines.join('\n');
  // 还没输完：继续收集下一行（PS2 提示符会在下一行重新捕获）
  if (endsWithContinuation(line) || hasUnclosedQuote(joined)) return;

  st.lines = [];
  pushHistory(id, joined);
}

// 生成一行历史（列表顶部的行）
function historyRowHTML(cmd, i) {
  const oneLine = String(cmd).replace(/\s*\n\s*/g, ' ⏎ ');
  const badge = String(cmd).includes('\n') ? '<span class="history-badge">多行</span>' : '';
  return `
    <div class="history-row" data-i="${i}">
      <input type="checkbox" class="history-check">
      ${badge}<code class="history-cmd" title="${escapeHTML(cmd)}">${escapeHTML(oneLine)}</code>
      <button class="history-del" title="删除这条">✕</button>
    </div>`;
}

// 面板已打开时把新命令插到最前面：只动首行和既有行的序号，不整表重绘
function insertHistoryRowTop(cmd) {
  const list = document.getElementById('history-list');
  if (!list) return;
  const empty = list.querySelector('.history-empty');
  if (empty) empty.remove();
  // 既有行整体后移一位（数据集里存的是在数组中的下标）
  list.querySelectorAll('.history-row').forEach((row) => {
    row.dataset.i = String(Number(row.dataset.i) + 1);
  });
  list.insertAdjacentHTML('afterbegin', historyRowHTML(cmd, 0));
  // 超过保留上限就把末尾多出来的行摘掉
  const limit = getHistLimit();
  const rows = list.querySelectorAll('.history-row');
  for (let i = rows.length - 1; i >= limit; i--) rows[i].remove();
  updateHistorySel();
}

function renderHistory() {
  const panel = document.getElementById('history-panel');
  const list = document.getElementById('history-list');
  document.getElementById('history-limit').value = getHistLimit();
  document.getElementById('history-select-all').checked = false;
  const arr = loadHistory(historyConnId);
  if (!arr.length) {
    list.innerHTML = '<div class="history-empty">还没有记录到命令，在终端里执行命令后会自动出现</div>';
    updateHistorySel();
    return;
  }
  list.innerHTML = arr.map((cmd, i) => historyRowHTML(cmd, i)).join('');
  updateHistorySel();
  if (panel) panel.scrollTop = 0;
}

function updateHistorySel() {
  const rows = document.querySelectorAll('#history-list .history-row');
  const selected = Array.from(document.querySelectorAll('#history-list .history-check')).filter((cb) => cb.checked).length;
  document.getElementById('history-del-sel').disabled = selected === 0;
  document.getElementById('history-del-sel').textContent = selected ? `删除选中(${selected})` : '删除选中';
  const all = document.getElementById('history-select-all');
  if (all) all.checked = rows.length > 0 && selected === rows.length;
}

function renumberHistoryRows() {
  document.querySelectorAll('#history-list .history-row').forEach((row, i) => { row.dataset.i = i; });
}

// 单条删除：只摘掉这一行 DOM，不重绘整个列表
function removeHistoryRow(rowEl) {
  const arr = loadHistory(historyConnId);
  const idx = Number(rowEl.dataset.i);
  if (Number.isNaN(idx) || idx < 0 || idx >= arr.length) return;
  arr.splice(idx, 1);
  saveHistory(historyConnId, arr);
  rowEl.remove();
  renumberHistoryRows();
  if (!arr.length) renderHistory();
  else updateHistorySel();
}

function onHistoryListClick(e) {
  const row = e.target.closest('.history-row');
  if (!row) return;
  if (e.target.classList.contains('history-check')) { updateHistorySel(); return; }
  if (e.target.classList.contains('history-del')) { removeHistoryRow(row); return; }
  const arr = loadHistory(historyConnId);
  const cmd = arr[Number(row.dataset.i)];
  if (!cmd) return;
  const sess = activeSession();
  if (!sess) return;
  // 用粘贴（bracketed paste）而不是逐字符输入：多行命令不会被 shell 拆成
  // 「第一行 + dquote> 续行提示 + 第二行」，看起来就像原样贴回去
  if (typeof sess.paste === 'function') sess.paste(cmd);
  else if (typeof sess.sendInput === 'function') sess.sendInput(cmd);
  if (e.shiftKey) {
    if (typeof sess.sendInput === 'function') {
      setTimeout(() => sess.sendInput('\r'), 80);
    }
    hideHistoryPanel();
  }
}

// 多条删除：批量摘 DOM 行，无整表重绘、无闪烁
function deleteSelectedHistory() {
  const rows = Array.from(document.querySelectorAll('#history-list .history-row'));
  const idx = rows
    .filter((row) => row.querySelector('.history-check').checked)
    .map((row) => Number(row.dataset.i));
  if (!idx.length) return;
  const arr = loadHistory(historyConnId);
  idx.sort((a, b) => b - a).forEach((i) => {
    if (i >= 0 && i < arr.length) arr.splice(i, 1);
  });
  saveHistory(historyConnId, arr);
  rows.forEach((row) => {
    if (row.querySelector('.history-check').checked) row.remove();
  });
  renumberHistoryRows();
  if (!arr.length) renderHistory();
  else updateHistorySel();
}

function clearHistoryAll() {
  if (!historyConnId) return;
  if (!confirm('清空该会话的全部命令历史？')) return;
  saveHistory(historyConnId, []);
  renderHistory();
}

function onHistoryLimitChange(e) {
  const v = Math.max(10, Math.min(2000, parseInt(e.target.value, 10) || HIST_DEFAULT_LIMIT));
  e.target.value = v;
  try { localStorage.setItem(HIST_LIMIT_KEY, String(v)); } catch (err) {}
  if (!historyConnId) return;
  let arr = loadHistory(historyConnId);
  if (arr.length > v) {
    arr = arr.slice(0, v);
    saveHistory(historyConnId, arr);
    // 只摘掉超出的行，不重绘
    document.querySelectorAll('#history-list .history-row').forEach((row) => {
      if (Number(row.dataset.i) >= v) row.remove();
    });
    renumberHistoryRows();
    updateHistorySel();
  }
}

function toggleHistoryPanel() {
  const panel = document.getElementById('history-panel');
  if (!panel.classList.contains('hidden')) { hideHistoryPanel(); return; }
  const sess = activeSession();
  if (!sess) return;
  historyConnId = sess.conn.id;
  hideSnippetPanel();
  renderHistory();
  panel.classList.remove('hidden');
}

function hideHistoryPanel() {
  const panel = document.getElementById('history-panel');
  if (panel) panel.classList.add('hidden');
}

// ====== SSH ======
function startSSHSession(conn, stage, restoreCwd) {
  const termDiv = document.createElement('div');
  termDiv.id = 'terminal';
  stage.appendChild(termDiv);

  const term = new Terminal({
    cursorBlink: true,
    fontSize: 14,
    fontFamily: 'Menlo, Monaco, "Courier New", monospace',
    theme: { background: '#000000', foreground: '#e6e6e6' },
  });
  const fitAddon = new FitAddon.FitAddon();
  term.loadAddon(fitAddon);
  // canvas 渲染器：xterm 默认 DOM 渲染无法截图，加载后才有 canvas 可导出
  if (window.CanvasAddon && CanvasAddon.CanvasAddon) {
    try { term.loadAddon(new CanvasAddon.CanvasAddon()); } catch (e) {}
  }
  term.open(termDiv);
  // SSH 终端右上角：一键清理痕迹（可在线编辑后推送执行）
  attachCleanBtn(termDiv, () => {
    const s = typeof activeSession === 'function' ? activeSession() : null;
    return s ? { sess: s } : null;
  });

  // canvas 渲染的选区不是 DOM 选区，浏览器原生 Cmd+C 拷不到；
  // macOS 用 Cmd+C，Windows/Linux 用 Ctrl+Shift+C（Ctrl+C 必须留给 SIGINT）
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown') return true;
    const key = String(e.key || '').toLowerCase();
    const macCopy = e.metaKey && !e.ctrlKey && !e.altKey && key === 'c';
    const winCopy = e.ctrlKey && e.shiftKey && !e.metaKey && key === 'c';
    if (!macCopy && !winCopy) return true;
    const sel = term.getSelection();
    if (!sel) return true;
    writeLocalClipboard(sel);
    e.preventDefault();
    return false;
  });

  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  let ws = null;

  // 隐藏（session-viewer.hidden / 离屏容器）时容器尺寸是 0，此时 fit 出来的行列是垃圾值，
  // 会把 canvas 画成比容器宽（或窄）再被裁掉——必须等真正可见后再测量。
  const measurable = () => !sess.closed && stage.clientWidth > 0 && stage.clientHeight > 0;
  const fit = () => {
    if (!measurable()) return;
    try { fitAddon.fit(); } catch (e) {}
  };
  // 画布比容器宽 = 列数算多了（字宽测量偏小），右侧会被 #terminal{overflow:hidden} 裁掉
  const overflowX = () => {
    const scr = termDiv.querySelector('.xterm-screen');
    if (!scr) return false;
    return Math.round(scr.getBoundingClientRect().width) > termDiv.clientWidth + 2;
  };

  let lastDims = '';
  // 测量一次并在行列变化时重排远端 PTY；返回 true 表示这次测量已经和容器吻合
  const applyFit = () => {
    if (!measurable()) return false;
    fit();
    let dims = null;
    try { dims = fitAddon.proposeDimensions(); } catch (e) {}
    if (dims && dims.cols > 0 && dims.rows > 0) {
      const key = dims.cols + 'x' + dims.rows;
      if (key !== lastDims && ws && ws.readyState === WebSocket.OPEN) {
        lastDims = key;
        ws.send(JSON.stringify({ type: 'resize', cols: dims.cols, rows: dims.rows }));
      }
    }
    return !overflowX();
  };
  const onResize = () => { applyFit(); };

  // 页面刚打开就点连接时，字体可能还没就绪、布局也还在第一次回流，单次 fit 会按错误的
  // 字符宽度算出列数（字宽偏小 → 列更多 → canvas 比容器宽被裁）。这里按固定节奏补测，
  // 并且只要还检测到「画布比容器宽」就继续下一轮，直到吻合或用完重试次数。
  const settleTimers = [];
  const settle = () => {
    const steps = [0, 50, 120, 200, 320, 480, 700, 1000];
    let tries = 0;
    const schedule = (ms) => new Promise((resolve) => {
      const t = setTimeout(() => { if (sess.closed) return; resolve(); }, ms);
      settleTimers.push(t);
    });
    (async () => {
      for (const ms of steps) {
        await schedule(ms);
        if (sess.closed) return;
        tries += 1;
        if (applyFit()) return; // 已经吻合，不用再补测
        if (tries >= steps.length) return;
      }
    })().catch(() => {});
    // 字体就绪后字符宽度可能变化，再量一次纠正 cols
    const fonts = document.fonts;
    if (fonts && fonts.ready && fonts.ready.then) {
      fonts.ready.then(() => { if (!sess.closed) applyFit(); }).catch(() => {});
    }
  };

  const sess = {
    conn, stage, element: termDiv, zoom: 1, timer: null, closed: false, online: null, failed: false,
    snapshot: () => compositeTerminalCanvas(termDiv),
    refit: settle,
    getSelection: () => term.getSelection(),
    focus: () => { try { term.focus(); } catch (e) {} },
    paste: (text) => {
      try { term.paste(text); } catch (e) {
        if (ws && ws.readyState === WebSocket.OPEN) ws.send(text);
      }
    },
    close: () => {
      sess.closed = true;
      settleTimers.forEach((t) => clearTimeout(t));
      window.removeEventListener('resize', onResize);
      try { ro && ro.disconnect(); } catch (e) {}
      try { if (ws) ws.close(); } catch (e) {}
    },
  };

  // 容器尺寸变化（浏览器窗口缩放、全屏切换、布局变化）时同步终端行列数
  let ro = null;
  if (window.ResizeObserver) {
    ro = new ResizeObserver(() => {
      if (sess.closed) return;
      requestAnimationFrame(() => { applyFit(); });
    });
    ro.observe(stage);
  }

  // 建立（或重建）SSH 传输层：重连只需要换一条 WebSocket + 一条新的 SSH 会话
  const connect = (restoreCwd) => {
    sess.online = null;
    sess.failed = false;
    startBackgroundUpdater(sess);
    syncConnStatus();
    const q = restoreCwd ? `?cwd=${encodeURIComponent(restoreCwd)}` : '';
    const socket = new WebSocket(`${proto}://${location.host}/ws/ssh/${conn.id}${q}`);
    ws = socket;
    socket.binaryType = 'arraybuffer';

    // WebSocket 打开 ≠ SSH 连上：只有收到远端第一个字节（提示符）才算「已连接」，
    // 否则 SSH 认证/建会话失败时会一直显示绿灯却一片空白
    let firstData = false;
    socket.onopen = () => {
      if (ws !== socket) return;
      settle();
    };
    socket.onmessage = (ev) => {
      if (ws !== socket) return;
      if (typeof ev.data === 'string' && ev.data.startsWith('{')) {
        try {
          const m = JSON.parse(ev.data);
          if (m && m.type === 'error') {
            sess.online = false;
            sess.failed = true;
            stopBackgroundUpdater(sess);
            syncConnStatus();
            term.write('\r\n\x1b[31m[连接失败] ' + String(m.data || '') + '\x1b[0m\r\n');
            return;
          }
        } catch (e) {}
      }
      if (!firstData) {
        firstData = true;
        sess.online = true;
        syncConnStatus();
        // 登录成功后把焦点切到终端光标处，用户不用先点一下才能打字
        focusTerm();
      }
      if (typeof ev.data === 'string') {
        term.write(ev.data);
      } else {
        term.write(new Uint8Array(ev.data));
      }
    };
    socket.onclose = () => {
      // 已被新连接取代的旧 socket：忽略它的关闭事件，别把状态写成断开
      if (sess.closed || ws !== socket) return;
      // 先按「断开前最后一帧」更新卡片，再写断线提示：
      // 从没连上过（firstData=false）就说明是连接失败，不截图也不改背景图
      const wasOnline = sess.online === true;
      if (wasOnline) refreshCardBackground(sess);
      sess.online = false;
      if (!wasOnline && !firstData) {
        sess.failed = true;
        stopBackgroundUpdater(sess);
      }
      syncConnStatus();
      term.write('\r\n\x1b[31m[连接已断开，点 ↻ 重连]\x1b[0m\r\n');
    };
    socket.onerror = () => {
      if (sess.closed || ws !== socket) return;
      sess.online = false;
      syncConnStatus();
    };
    setTimeout(() => {
      if (sess.closed || ws !== socket || firstData) return;
      sess.online = false;
      sess.failed = true;
      stopBackgroundUpdater(sess);
      syncConnStatus();
      term.write('\r\n\x1b[31m[连接超时：12 秒内没有收到远端输出，请检查主机/端口/账号][0m\r\n');
    }, 12000);
  };

  // 重连：先取该连接最后一次确认过的目录（提示符/pwd 输出），连上后由后端 cd 回去
  sess.reconnect = async () => {
    if (sess.closed) return;
    term.write('\r\n\x1b[33m[正在重新连接…]\x1b[0m\r\n');
    sess.online = null;
    syncConnStatus();
    const cwd = await fetchLastCwd(conn.id);
    if (sess.closed) return;
    try { if (ws) ws.close(); } catch (e) {}
    connect(cwd);
  };

  sess.sendInput = (text) => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(text);
  };

  // 记录用户敲下的命令（回车提交），供会话头部的「命令历史」面板使用
  const histBuf = { cur: '', esc: false, prompt: null, lines: [], startY: null };
  term.onData((data) => {
    feedHistoryBuffer(conn.id, histBuf, data, term);
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(data);
  });

  window.addEventListener('resize', onResize);
  fit();
  // 打开会话即聚焦终端（光标就在提示符位置），连接成功后 onmessage 里会再补一次
  // 用函数声明（提升到本作用域顶部），onmessage 里可以安全引用
  function focusTerm() { try { term.focus(); } catch (e) {} }
  focusTerm();
  setTimeout(focusTerm, 60);
  connect(restoreCwd || '');
  return sess;
}

// ====== VNC ======
// Apple 的 ARD / macOS 屏幕共享不发光标形状（没有 Cursor pseudo-encoding），
// noVNC 只能用初始的全透明光标，于是 canvas 的 cursor 变成 none —— 鼠标看不见。
// noVNC 的兜底光标是 RFB.cursors.dot（3x3 小点），这里换成标准箭头，肉眼正常。
function installVncFallbackCursor() {
  const RFB = window.RFB;
  if (!RFB || !RFB.cursors || RFB.cursors.__arrow) return;
  const w = 18, h = 18;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.beginPath();
  ctx.moveTo(1.5, 1.5);
  ctx.lineTo(1.5, 13.5);
  ctx.lineTo(4.6, 10.6);
  ctx.lineTo(6.8, 15.6);
  ctx.lineTo(9.1, 14.6);
  ctx.lineTo(6.9, 9.7);
  ctx.lineTo(11.2, 9.7);
  ctx.closePath();
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#000000';
  ctx.stroke();
  const rgba = ctx.getImageData(0, 0, w, h).data;
  RFB.cursors.dot = { rgbaPixels: new Uint8ClampedArray(rgba), w, h, hotx: 1, hoty: 1 };
  RFB.cursors.__arrow = true;
}

// macOS 的 Option 在浏览器里是「组合键」，两处会让远端收不到真正的 Alt：
//   1) noVNC 认为 Mac 的 Option 更像 AltGr，把 Alt_L 改写成 Mode_switch(0xFF7E)，
//      远端 macOS 不认这个 keysym，修饰键等于没按下 —— Option+点击（Safari 强制刷新）、⌥⌘R 全部失效；
//   2) Option+R 的 keydown.key 是组合出来的字符 "®"（0xAE），远端收到的是字符而不是 Alt+r。
// 所以在容器捕获阶段抢下 Option 相关按键：自己发真正的 Alt_L/Alt_R，字母/数字/符号按物理键位发。
const VNC_ALT_KEYSYM = { AltLeft: 0xFFE9, AltRight: 0xFFEA };
const VNC_LATIN_KEYSYM = (() => {
  const m = {};
  for (let i = 0; i < 26; i++) m['Key' + String.fromCharCode(65 + i)] = 0x61 + i;
  for (let i = 0; i <= 9; i++) m['Digit' + i] = 0x30 + i;
  return Object.assign(m, {
    Minus: 0x2D, Equal: 0x3D, BracketLeft: 0x5B, BracketRight: 0x5D, Backslash: 0x5C,
    Semicolon: 0x3B, Quote: 0x27, Comma: 0x2C, Period: 0x2E, Slash: 0x2F,
    Backquote: 0x60, Space: 0x20,
  });
})();

function installVncAltKeys(rfb, host) {
  if (rfb.__altKeysInstalled) return;
  rfb.__altKeysInstalled = true;
  const held = { AltLeft: false, AltRight: false };

  const sendAlt = (code, down) => {
    held[code] = down;
    try { rfb.sendKey(VNC_ALT_KEYSYM[code], code, down); } catch (e) {}
  };
  const releaseAll = () => {
    Object.keys(held).forEach((code) => { if (held[code]) sendAlt(code, false); });
  };
  const isAlt = (e) => e.key === 'Alt' || e.code === 'AltLeft' || e.code === 'AltRight';

  const onKeyDown = (e) => {
    if (isAlt(e)) {
      e.preventDefault();
      e.stopPropagation();
      if (!held[e.code]) sendAlt(e.code, true);
      return;
    }
    if (!e.altKey) return;
    const sym = VNC_LATIN_KEYSYM[e.code];
    // 方向键/F1 之类的 key 本身就是正确 keysym，交回 noVNC
    if (!sym) return;
    e.preventDefault();
    e.stopPropagation();
    // 敲一下即可：Alt 已经由上面单独发下去了，远端 macOS 会自己组合出 ⌥R 的效果
    try {
      rfb.sendKey(sym, e.code, true);
      rfb.sendKey(sym, e.code, false);
    } catch (err) {}
  };
  const onKeyUp = (e) => {
    if (!isAlt(e)) return;
    e.preventDefault();
    e.stopPropagation();
    if (held[e.code]) sendAlt(e.code, false);
  };

  host.addEventListener('keydown', onKeyDown, true);
  host.addEventListener('keyup', onKeyUp, true);
  // 焦点跑掉时按键收不到 keyup，不能把 Alt 留在按下状态
  window.addEventListener('blur', releaseAll);
  rfb.__altKeysCleanup = () => {
    host.removeEventListener('keydown', onKeyDown, true);
    host.removeEventListener('keyup', onKeyUp, true);
    window.removeEventListener('blur', releaseAll);
    releaseAll();
  };
}

function startVNCSession(conn, stage) {
  if (!window.RFB) {
    alert('noVNC 尚未加载完成，请稍后重试');
    return null;
  }
  installVncFallbackCursor();
  const div = document.createElement('div');
  div.id = 'vnc-container';
  div.style.width = '100%';
  div.style.height = '100%';
  stage.appendChild(div);

  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const url = `${proto}://${location.host}/ws/vnc/${conn.id}`;
  const rfb = new window.RFB(div, url);
  rfb.scaleViewport = true;
  rfb.resizeSession = false;
  // 服务端光标全透明（macOS/ARD 的常态）时改用兜底箭头；服务端真的发了光标则不生效
  rfb.showDotCursor = true;
  // macOS 的 Option 默认被 noVNC 改写成 Mode_switch，远端收不到 Alt，这里纠正
  installVncAltKeys(rfb, div);
  // 画质预设：qualityLevel 越高越清晰，compressionLevel 越高越省带宽
  const presets = { high: [9, 3], medium: [6, 6], low: [3, 9] };
  const [ql, cl] = presets[conn.vnc_quality] || presets.medium;
  try {
    rfb.qualityLevel = ql;
    rfb.compressionLevel = cl;
  } catch (e) {}

  // noVNC 的 scaleViewport 只做「等比包含」(contain)：容器宽高比和远端桌面不一致时必然留黑边。
  // 这台 macOS 的 VNC 服务端不支持 SetDesktopSize（实测 _supportsSetDesktopSize=false），
  // 远端分辨率改不了，所以「铺满」只能按「等比覆盖」(cover) 放大再让容器裁掉溢出部分。
  // 注意必须改 display 的 scale 本身，不能加 CSS transform——noVNC 用 scale 换算鼠标坐标，
  // 用 transform 会让点击位置整体偏移。
  const screen = div.firstElementChild;
  if (screen) {
    screen.style.overflow = 'hidden';
    screen.style.justifyContent = 'center';
    screen.style.alignItems = 'center';
  }
  let fillMode = false;
  let zoomFactor = 1; // 头部 +/− 按钮：VNC 必须缩放 display 本身，不能用 CSS transform
  const applyView = () => {
    if (!screen) return;
    const cw = div.clientWidth, ch = div.clientHeight;
    const fw = rfb._fbWidth, fh = rfb._fbHeight;
    if (!cw || !ch || !fw || !fh) return;
    const ratio = (fillMode
      ? Math.max(cw / fw, ch / fh)
      : Math.min(cw / fw, ch / fh)) * zoomFactor;
    try { rfb._display._rescale(ratio); } catch (e) {}
    screen.style.overflow = 'hidden';
  };
  // 包一层：无论 noVNC 自己何时重算（容器尺寸变化 / 窗口 resize），都用我们的规则覆盖
  const origUpdateScale = rfb._updateScale.bind(rfb);
  rfb._updateScale = () => {
    try { origUpdateScale(); } catch (e) {}
    applyView();
  };

  const sess = {
    conn, stage, element: div, zoom: 1, timer: null, closed: false, online: null, failed: false,
    fill: false,
    snapshot: () => div.querySelector('canvas'),
    refit: () => {
      zoomFactor = zoomLevel || 1;
      try { rfb._updateScale(); } catch (e) {}
    },
    toggleFill: () => {
      fillMode = !fillMode;
      sess.fill = fillMode;
      applyView();
      syncVncFillButton();
    },
    paste: (text) => { try { rfb.clipboardPasteFrom(text); } catch (e) {} },
    close: () => {
      sess.closed = true;
      try { rfb.__altKeysCleanup && rfb.__altKeysCleanup(); } catch (e) {}
      try { vncRO && vncRO.disconnect(); } catch (e) {}
      try { rfb.disconnect(); } catch (e) {}
    },
  };

  // 记录认证进度：Apple 的 ARD 认证（security type 30）要求用户名+密码，
  // 密码错了会再次抛出 credentialsrequired；没有上限就会无限弹窗、永远连不上
  let credRounds = 0;
  const overlay = document.createElement('div');
  overlay.style.cssText = 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;' +
    'color:#c9c9c9;font-size:13px;line-height:1.7;text-align:center;padding:24px;pointer-events:none';
  overlay.textContent = '正在连接 VNC…';
  stage.appendChild(overlay);

  let settled = false;
  const say = (text) => { if (overlay.isConnected) overlay.textContent = text; };
  const fail = (text) => {
    if (settled) return;
    settled = true;
    clearTimeout(connectTimer);
    sess.failed = true;
    sess.online = false;
    stopBackgroundUpdater(sess);
    syncConnStatus();
    say(text);
  };
  // 一直停在「正在连接」说明握手卡住（例如远端不是 RFB、或代理通了但服务端不回包）
  const connectTimer = setTimeout(() => {
    if (settled) return;
    fail('VNC 连接超时：15 秒内未收到远端画面，请检查地址/端口是否可达、服务端是否为标准 VNC');
    try { rfb.disconnect(); } catch (e) {}
  }, 15000);

  rfb.addEventListener('credentialsrequired', (e) => {
    const types = (e.detail && e.detail.types) || ['username', 'password'];
    const creds = {};
    if (types.indexOf('username') >= 0) creds.username = conn.username || '';
    if (types.indexOf('password') >= 0) {
      // 第一轮先用保存的密码；被拒绝后再问一次，之后判定失败，不再无限弹窗
      if (credRounds === 0 && conn.password) {
        creds.password = conn.password;
      } else if (credRounds <= 1) {
        const input = prompt('请输入 VNC 密码：');
        if (input === null) {
          fail('已取消输入密码');
          try { rfb.disconnect(); } catch (err) {}
          return;
        }
        creds.password = input;
      } else {
        fail('VNC 认证失败：用户名或密码不正确（Apple 远程管理需要「用户名 + VNC 密码」）');
        try { rfb.disconnect(); } catch (err) {}
        return;
      }
    }
    credRounds += 1;
    rfb.sendCredentials(creds);
  });

  rfb.addEventListener('connect', () => {
    settled = true;
    clearTimeout(connectTimer);
    overlay.remove();
    sess.online = true;
    syncConnStatus();
    applyView(); // 拿到远端分辨率后再定一次缩放
  });
  // 远端改了分辨率（旋转屏幕等）时重新算缩放
  rfb.addEventListener('resize', () => { if (!sess.closed) applyView(); });

  // 容器尺寸一变就重算：noVNC 自己的 ResizeObserver 在「期望尺寸」判断上有机会跳过，
  // 会出现窗口放大后画面不跟着放大、周围一大片空白的情况
  let vncRO = null;
  if (window.ResizeObserver) {
    vncRO = new ResizeObserver(() => {
      if (sess.closed) return;
      requestAnimationFrame(() => {
        if (sess.closed) return;
        try { rfb._updateScale(); } catch (e) {}
      });
    });
    vncRO.observe(div);
  }
  rfb.addEventListener('securityfailure', (e) => {
    const reason = (e.detail && e.detail.reason) || '用户名或密码不正确';
    fail('VNC 认证失败：' + reason);
  });
  rfb.addEventListener('disconnect', (e) => {
    clearTimeout(connectTimer);
    if (sess.closed) return;
    // 只有真连上过才保存最后一帧；连不上时截出来只是黑屏/错误页
    if (sess.online === true) refreshCardBackground(sess);
    else { sess.failed = true; stopBackgroundUpdater(sess); }
    if (!settled) {
      settled = true;
      const clean = !!(e.detail && e.detail.clean);
      say(clean ? 'VNC 连接被远端关闭' : 'VNC 连接失败：握手未完成（密码错误、无权限，或服务端未返回画面）');
    }
    sess.online = false;
    syncConnStatus();
  });

  // 远端桌面里复制文本 → 本地系统剪贴板
  rfb.addEventListener('clipboard', (e) => {
    const text = e.detail && e.detail.text;
    if (text) writeLocalClipboard(text);
  });

  return sess;
}

// ====== RDP / Telnet（Guacamole） ======
function startGuacSession(conn, stage) {
  if (!window.Guacamole) {
    alert('Guacamole 库尚未加载完成，请稍后重试');
    return null;
  }
  const isTelnet = conn.type === 'telnet';
  const div = document.createElement('div');
  div.id = 'guac-container';
  div.style.width = '100%';
  div.style.height = '100%';
  stage.appendChild(div);

  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const path = isTelnet ? 'telnet' : 'guacamole';
  const tunnel = new Guacamole.WebSocketTunnel(`${proto}://${location.host}/ws/${path}/${conn.id}`);
  const client = new Guacamole.Client(tunnel);

  div.appendChild(client.getDisplay().getElement());
  client.getDisplay().getElement().style.display = 'block';
  client.getDisplay().getElement().style.margin = 'auto';

  const sess = {
    conn, stage, element: div, zoom: 1, timer: null, closed: false, online: null, failed: false,
    snapshot: () => div.querySelector('canvas'),
    refit: () => {},
    // 通过 clipboard 流把文本送入远端剪贴板，需在远端桌面内粘贴
    paste: (text) => {
      try {
        const writer = new Guacamole.StringWriter(client.createClipboardStream('text/plain'));
        writer.sendText(text);
        writer.sendEnd();
      } catch (e) {}
    },
    // RDP 共享盘上传：远端 Windows 在 \\tsclient\rcm，xrdp 在 ~/thinclient_drives/rcm
    upload: isTelnet ? null : (file) => uploadToDrive(client, file),
    close: () => {
      sess.closed = true;
      try { client.disconnect(); } catch (e) {}
    },
  };

  // 远端剪贴板 → 本地系统剪贴板
  client.onclipboard = (stream, mimetype) => {    if (mimetype !== 'text/plain') {
      try { stream.sendAck('Unsupported', 0x0100); } catch (e) {}
      return;
    }
    const reader = new Guacamole.StringReader(stream);
    let text = '';
    reader.ontext = (chunk) => { text += chunk; };
    reader.onend = () => { if (text) writeLocalClipboard(text); };
  };

  // RDP 共享盘：远端写入的文件以 body 指令下发，直接触发浏览器下载。
  // 注意 guacd 下发的 filesystem 名称固定为 "Shared Drive"，不能用 drive-name 判断。
  client.onfilesystem = (object) => {
    object.onbody = (stream, mimetype, filename) => {
      try {
        const reader = new Guacamole.BlobReader(stream, mimetype || 'application/octet-stream');
        reader.onend = () => saveBlob(reader.getBlob(), filename);
      } catch (e) {
        console.error('共享盘下载失败', e);
      }
    };
  };

  // guacd 1.5 把共享盘下载以 file 指令推给浏览器（部分版本走 filesystem/body）
  client.onfile = (stream, mimetype, filename) => {
    try {
      const reader = new Guacamole.BlobReader(stream, mimetype || 'application/octet-stream');
      reader.onend = () => saveBlob(reader.getBlob(), filename);
    } catch (e) {
      console.error('共享盘下载失败', e);
    }
  };

  // 握手由后端完成，这里不需要传连接参数
  client.connect('');

  // 输入处理
  const display = client.getDisplay();
  const kb = new Guacamole.Keyboard(document);
  kb.onkeydown = (keysym) => client.sendKeyEvent(1, keysym);
  kb.onkeyup = (keysym) => client.sendKeyEvent(0, keysym);

  const mouse = new Guacamole.Mouse(display.getElement());
  mouse.onmousedown = (state) => client.sendMouseState(state);
  mouse.onmouseup = (state) => client.sendMouseState(state);
  mouse.onmousemove = (state) => client.sendMouseState(state);

  // 远端第一帧画完（onsync）才算连上：握手成功但 guacd 报错/黑屏时不该截图。
  // 内置的 guacamole-common 没有 onconnect，只有 onsync / onerror / onend。
  client.onsync = () => { sess.online = true; };
  client.onerror = (status) => {
    // RDP/Telnet 握手失败：画面是 Guacamole 的错误页，不能存成卡片背景
    console.error('Guacamole 错误', status);
    sess.failed = true;
    sess.online = false;
    stopBackgroundUpdater(sess);
  };
  client.onend = () => {
    if (sess.closed) return;
    if (sess.online === true) refreshCardBackground(sess);
    sess.online = false;
  };

  return sess;
}

function pickFileForUpload() {
  const sess = activeSession();
  if (!sess || typeof sess.upload !== 'function') return;
  const input = document.createElement('input');
  input.type = 'file';
  input.onchange = () => {
    if (input.files && input.files[0]) sess.upload(input.files[0]);
  };
  input.click();
}

function uploadToDrive(client, file) {
  try {
    const name = file.name.replace(/[\\/]/g, '_');
    const stream = client.createFileStream(file.type || 'application/octet-stream', `rcm\\${name}`);
    const writer = new Guacamole.BlobWriter(stream);
    writer.sendBlob(file);
  } catch (e) {
    console.error('上传失败', e);
  }
}

function writeLocalClipboard(text) {
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(text).catch(() => fallbackCopyText(text));
  } else {
    fallbackCopyText(text);
  }
}

function fallbackCopyText(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); } catch (e) {}
  ta.remove();
}

// ====== Screenshot ======
// xterm canvas 渲染器会分层绘制（背景/文字/光标），需要逐层叠加
function compositeTerminalCanvas(termDiv) {
  const layers = Array.from(termDiv.querySelectorAll('.xterm-screen canvas'));
  if (layers.length === 0) return null;
  const canvas = document.createElement('canvas');
  canvas.width = layers[0].width;
  canvas.height = layers[0].height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  layers.forEach(layer => {
    try { ctx.drawImage(layer, 0, 0); } catch (e) {}
  });
  return canvas;
}

// 降采样后再编码，避免每次更新都上传整屏 PNG
function canvasToDataUrl(canvas, maxWidth = 1280) {
  if (!canvas || !canvas.width || !canvas.height) return null;
  let src = canvas;
  if (canvas.width > maxWidth) {
    const scale = maxWidth / canvas.width;
    const tmp = document.createElement('canvas');
    tmp.width = maxWidth;
    tmp.height = Math.max(1, Math.round(canvas.height * scale));
    tmp.getContext('2d').drawImage(canvas, 0, 0, tmp.width, tmp.height);
    src = tmp;
  }
  try { return src.toDataURL('image/jpeg', 0.85); } catch (e) { return null; }
}

function snapshotDataUrl(sess) {
  if (!sess || !sess.snapshot) return null;
  let canvas = null;
  try { canvas = sess.snapshot(); } catch (e) { return null; }
  return canvasToDataUrl(canvas);
}

async function uploadScreenshot(connId, dataUrl) {
  if (!dataUrl) return null;
  try {
    const res = await fetch(`/api/connections/${connId}/screenshot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: dataUrl }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    // keep === 0 时后端不落盘、path 为空：卡片要退回类型图标
    return { path: data.screenshot || '', keep: Number.isFinite(data.keep) ? data.keep : null };
  } catch (e) {
    return null;
  }
}

// 只有真正连上过的会话才允许截图：连接失败/超时/握手中断时，
// 画面上只有「[连接失败] …」或错误页，存成卡片背景会覆盖掉之前那张好图。
function canSnapshot(sess) {
  if (!sess || sess.failed) return false;
  return sess.online === true;
}

// 立即截图上传并把该连接卡片背景换成新图
async function refreshCardBackground(sess) {
  if (!canSnapshot(sess)) return;
  const up = await uploadScreenshot(sess.conn.id, snapshotDataUrl(sess));
  applyShotResult(sess.conn.id, up);
}

// 上传结果 → 卡片：正常路径换新图并插入幻灯；keep=0 或已清空时退回图标
function applyShotResult(connId, up) {
  if (!up) return;
  if (up.keep !== null && window.RCMShots) RCMShots.setKeep(up.keep);
  if (up.keep === 0) {
    dropCardScreenshot(connId);
    return;
  }
  if (!up.path) return;
  updateCardBackground(connId, up.path);
  if (window.RCMShots) RCMShots.onNewShot(connId, up.path);
}

// 把卡片退回到「无截图」图标态（设置里关掉了截图保留时用）
function dropCardScreenshot(connId) {
  const card = document.querySelector(`.card[data-id="${CSS.escape(connId)}"]`);
  if (card) {
    card.classList.add('no-screenshot');
    const bg = card.querySelector('.card-bg');
    if (bg) {
      bg.querySelectorAll('.card-slide').forEach((n) => n.remove());
      bg.style.backgroundImage = '';
      const badge = card.querySelector('.card-type-badge');
      const t = badge ? badge.textContent.trim().toLowerCase() : '';
      bg.dataset.typeIcon = t === 'vnc' ? '🖱' : t === 'rdp' ? '🪟' : '🖥';
    }
  }
  const c = connections.find((x) => x.id === connId);
  if (c) c.screenshot = '';
}

function updateCardBackground(connId, path) {
  if (!path) return;
  const card = document.querySelector(`.card[data-id="${connId}"]`);
  if (card) {
    card.classList.remove('no-screenshot');
    const bg = card.querySelector('.card-bg');
    if (bg) bg.style.backgroundImage = `url('${path}?t=${Date.now()}')`;
  }
  // 同步内存数据，避免下次整表渲染时回退为旧图
  const c = connections.find(x => x.id === connId);
  if (c) c.screenshot = path;
}

// 画面变化检测：降采样成小图后做指纹比对
function canvasHash(canvas) {
  if (!canvas || !canvas.width || !canvas.height) return null;
  const w = 32, h = 18;
  const tmp = document.createElement('canvas');
  tmp.width = w;
  tmp.height = h;
  const ctx = tmp.getContext('2d', { willReadFrequently: true });
  try { ctx.drawImage(canvas, 0, 0, w, h); } catch (e) { return null; }
  let data = null;
  try { data = ctx.getImageData(0, 0, w, h).data; } catch (e) { return null; }
  let hash = 2166136261;
  for (let i = 0; i < data.length; i += 4) {
    const v = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
    hash = ((hash ^ v) * 16777619) >>> 0;
  }
  return hash;
}

const BG_POLL_MS = 2000;     // 每 2 秒检测一次界面是否变化
const BG_UPLOAD_MS = 10000;  // 有变化时，最短每 10 秒更新一次卡片背景

function startBackgroundUpdater(sess) {
  if (sess.timer) return;
  let baseline = null;
  let pending = false;
  let lastUpload = 0;
  sess.timer = setInterval(() => {
    if (sess.closed || sess.failed || sess.online !== true) return;
    const canvas = sess.snapshot && sess.snapshot();
    if (!canvas) return;
    const hash = canvasHash(canvas);
    if (hash === null) return;
    if (baseline === null) { baseline = hash; return; }
    if (hash !== baseline) { baseline = hash; pending = true; }
    if (!pending) return;
    const now = Date.now();
    if (now - lastUpload < BG_UPLOAD_MS) return;
    pending = false;
    lastUpload = now;
    refreshCardBackground(sess);
  }, BG_POLL_MS);
}

function stopBackgroundUpdater(sess) {
  if (sess.timer) {
    clearInterval(sess.timer);
    sess.timer = null;
  }
}

// ====== Zoom ======
function changeZoom(delta) {
  setZoom(Math.max(0.1, Math.min(3, zoomLevel + delta)));
}

function setZoom(level) {
  zoomLevel = level;
  const sess = activeSession();
  if (sess) sess.zoom = level;
  applyZoom();
}

// 缩放只作用于舞台内部元素，避免与最小化动画的 transform 冲突
function applyZoom() {
  const sess = activeSession();
  if (!sess || !sess.element) return;
  // VNC 的鼠标坐标是用 noVNC 自己的 scale 换算的，套 CSS transform 会让点击整体偏移，
  // 所以 VNC 走 refit（在 applyView 里乘上缩放倍数）
  if (sess.conn && sess.conn.type === 'vnc') {
    sess.element.style.transform = '';
    if (sess.refit) sess.refit();
    return;
  }
  sess.element.style.transformOrigin = 'center center';
  sess.element.style.transform = zoomLevel === 1 ? '' : `scale(${zoomLevel})`;
}

function toggleFullscreen() {
  const el = document.getElementById('session-viewer');
  if (!document.fullscreenElement) {
    el.requestFullscreen?.();
  } else {
    document.exitFullscreen?.();
  }
}

// ====== 关于（渲染 README） ======
const REPO_URL = 'https://github.com/hktalent/remote-connect-manager';

// 当前界面语言 -> README 版本；中文界面读 README.zh-CN.md，其余读英文主版本
function readmeLang() {
  return (window.I18N && I18N.lang === 'en') ? 'en' : 'zh';
}

async function openAboutModal(force) {
  document.getElementById('about-modal').classList.remove('hidden');
  const box = document.getElementById('readme-content');
  const want = readmeLang();
  // 已经加载过同一语言就不重复请求；切换语言后强制重取
  if (!force && box.dataset.loadedLang === want) return;
  box.dataset.loadedLang = '';
  try {
    const res = await fetch('/api/readme?lang=' + want, { cache: 'no-store' });
    const data = await res.json();
    box.innerHTML = renderMarkdown(data.markdown || '');
    box.dataset.loadedLang = want;
  } catch (e) {
    box.textContent = (want === 'en' ? 'Failed to load README: ' : 'README 加载失败：') + e.message;
  }
}

function closeAboutModal() {
  document.getElementById('about-modal').classList.add('hidden');
}

// ====== 设置：历史截图保留张数 / 3D 卡片墙速度 ======
const WALL_SPEED_KEY = 'rcm.wallSpeed';

async function openSettingsModal() {
  document.getElementById('settings-modal').classList.remove('hidden');
  const keepInput = document.getElementById('settings-shot-keep');
  const speedInput = document.getElementById('settings-wall-speed');
  const status = document.getElementById('settings-status');
  status.textContent = '';
  status.classList.remove('is-error');
  speedInput.value = String(window.RCMWall ? RCMWall.speed() : 4.5);
  try {
    const res = await fetch('/api/settings', { cache: 'no-store' });
    if (res.ok) {
      const d = await res.json();
      keepInput.value = String(d.screenshot_keep);
      if (d.max_screenshot_keep) keepInput.max = String(d.max_screenshot_keep);
    }
  } catch (e) { /* 读不到就先留空，保存时会报错 */ }
}

function closeSettingsModal() {
  document.getElementById('settings-modal').classList.add('hidden');
}

async function saveSettings() {
  const keepInput = document.getElementById('settings-shot-keep');
  const speedInput = document.getElementById('settings-wall-speed');
  const status = document.getElementById('settings-status');
  const raw = keepInput.value.trim();
  const max = parseInt(keepInput.max, 10) || 200;
  if (raw === '' || !/^\d+$/.test(raw)) {
    status.textContent = t('settings.badKeep');
    status.classList.add('is-error');
    return;
  }
  const keep = Math.max(0, Math.min(max, parseInt(raw, 10)));
  const speed = Math.max(0, Math.min(30, parseFloat(speedInput.value) || 0));
  try {
    const res = await fetch('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ screenshot_keep: keep }),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const d = await res.json();
    if (window.RCMShots) {
      RCMShots.setKeep(d.screenshot_keep);
      if (d.screenshot_keep === 0) RCMShots.dropAll();
    }
    try { localStorage.setItem(WALL_SPEED_KEY, String(speed)); } catch (e) { /* 隐私模式忽略 */ }
    if (window.RCMWall) RCMWall.setSpeed(speed);
    status.textContent = t('settings.saved');
    status.classList.remove('is-error');
    // 重新拉一遍连接与历史截图：裁掉的文件、被清空的 screenshot 字段都要反映到卡片上
    await loadConnections();
    setTimeout(closeSettingsModal, 600);
  } catch (e) {
    status.textContent = t('settings.saveFail') + ': ' + e.message;
    status.classList.add('is-error');
  }
}

document.addEventListener('i18n:changed', () => {
  const m = document.getElementById('about-modal');
  if (m && !m.classList.contains('hidden')) openAboutModal(true);
});

function escapeHTML(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// 行内格式：图片、链接、行内代码、粗体、斜体
function renderInline(text) {
  let s = escapeHTML(text);
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (m, alt, src) => {
    // 相对路径的插图由后端内嵌在 /img/ 下，离线也能显示；外链原样保留
    const url = /^https?:\/\//.test(src)
      ? src
      : '/' + src.replace(/^\.?\//, '');
    return `<img alt="${alt}" src="${url}">`;
  });
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label, href) => {
    const url = /^(https?:|#|\/)/.test(href)
      ? href
      : `${REPO_URL}/blob/main/${href.replace(/^\.\//, '')}`;
    return `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>');
  return s;
}

// 轻量 Markdown 渲染：覆盖 README 用到的标题、列表、表格、代码块、引用、分割线
function renderMarkdown(md) {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;

  const isTableSep = (l) => /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(l) && l.includes('-');
  const isTableStart = (idx) => lines[idx] && lines[idx].includes('|')
    && idx + 1 < lines.length && isTableSep(lines[idx + 1]);
  const splitRow = (l) => l.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map((c) => c.trim());
  const isListStart = (l) => /^\s*([-*+]|\d+\.)\s+/.test(l);

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    // 代码块
    if (/^```/.test(line)) {
      const lang = line.slice(3).trim();
      i++;
      const buf = [];
      while (i < lines.length && !/^```/.test(lines[i])) { buf.push(lines[i]); i++; }
      i++;
      out.push(`<pre><code class="lang-${escapeHTML(lang)}">${escapeHTML(buf.join('\n'))}</code></pre>`);
      continue;
    }

    // 标题
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      out.push(`<h${h[1].length}>${renderInline(h[2])}</h${h[1].length}>`);
      i++;
      continue;
    }

    // 分割线
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { out.push('<hr>'); i++; continue; }

    // 表格
    if (isTableStart(i)) {
      const head = splitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        rows.push(splitRow(lines[i]));
        i++;
      }
      out.push('<table><thead><tr>' + head.map((c) => `<th>${renderInline(c)}</th>`).join('') + '</tr></thead><tbody>'
        + rows.map((r) => '<tr>' + r.map((c) => `<td>${renderInline(c)}</td>`).join('') + '</tr>').join('')
        + '</tbody></table>');
      continue;
    }

    // 引用
    if (/^>\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^>\s?/, ''));
        i++;
      }
      out.push(`<blockquote>${renderInline(buf.join(' '))}</blockquote>`);
      continue;
    }

    // 列表
    if (isListStart(line)) {
      const ordered = /^\s*\d+\.\s+/.test(line);
      const items = [];
      while (i < lines.length && (ordered ? /^\s*\d+\.\s+/ : /^\s*[-*+]\s+/).test(lines[i])) {
        items.push(lines[i].replace(/^\s*([-*+]|\d+\.)\s+/, ''));
        i++;
        // 缩进续行并入上一条
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !isListStart(lines[i])) {
          items[items.length - 1] += ' ' + lines[i].trim();
          i++;
        }
      }
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag}>` + items.map((t) => `<li>${renderInline(t)}</li>`).join('') + `</${tag}>`);
      continue;
    }

    // 段落
    const buf = [];
    while (i < lines.length && lines[i].trim()
      && !/^(```|#{1,6}\s|>\s?)/.test(lines[i])
      && !isListStart(lines[i]) && !isTableStart(i)) {
      buf.push(lines[i].trim());
      i++;
    }
    if (buf.length) out.push(`<p>${renderInline(buf.join(' '))}</p>`);
  }

  return out.join('\n');
}

// ====== SFTP 文件管理 ======
let sftpConn = null;
let sftpCurrent = '';
let sftpEntries = [];
let sftpSelected = new Map(); // path -> dir，批量删除用
let sftpOpening = false;      // 防止连点：打开流程未结束时忽略重复点击

// 图标按钮的忙碌态：禁用 + 转圈图标 + 提示文案，避免“点了没反应”反复点
function setSftpBusy(on) {
  const btn = document.getElementById('btn-sftp');
  if (!btn) return;
  btn.disabled = on;
  btn.classList.toggle('loading', on);
  btn.textContent = on ? '⏳' : '🗂';
  btn.title = on ? '正在打开文件管理…' : '文件管理（SFTP）';
}

async function openSftpModal(conn) {
  if (sftpOpening) return;
  sftpOpening = true;
  setSftpBusy(true);
  sftpConn = conn;
  sftpCurrent = '';
  sftpEntries = [];
  sftpSelected.clear();
  document.getElementById('sftp-title').textContent = `文件管理 - ${conn.name}`;
  document.getElementById('sftp-path').value = '';
  // 立刻弹出面板并给出占位提示，后面联网取目录不阻塞用户感知
  document.getElementById('sftp-list').innerHTML = '<div class="sftp-empty">正在连接远端…</div>';
  document.getElementById('sftp-modal').classList.remove('hidden');
  const sftpBtn = document.getElementById('btn-sftp');
  if (sftpBtn) sftpBtn.classList.add('active');
  updateSftpSelUI();
  let start = '.';
  try {
    // 优先打开该 SSH 会话当前的目录，接口异常 / 超时不拖住面板
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2500);
    try {
      const res = await fetch(`/api/ssh/${conn.id}/cwd`, { signal: ctrl.signal });
      if (res.ok) {
        const d = await res.json();
        if (d && d.cwd) start = d.cwd;
      }
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {}
  try {
    await loadSftp(start);
  } finally {
    sftpOpening = false;
    setSftpBusy(false);
  }
}

function closeSftpModal() {
  document.getElementById('sftp-modal').classList.add('hidden');
  const btn = document.getElementById('btn-sftp');
  if (btn) btn.classList.remove('active');
}

async function loadSftp(p) {
  if (!sftpConn) return;
  const list = document.getElementById('sftp-list');
  list.innerHTML = '<div class="sftp-empty loading">正在读取目录…</div>';
  try {
    const res = await fetch(`/api/sftp/${sftpConn.id}/list?path=${encodeURIComponent(p)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || res.statusText);
    sftpCurrent = data.path;
    document.getElementById('sftp-path').value = data.path;
    renderSftpEntries(data.entries || []);
  } catch (e) {
    list.innerHTML = `<div class="sftp-empty">${escapeHTML(e.message)}</div>`;
  }
}

function renderSftpEntries(entries) {
  const list = document.getElementById('sftp-list');
  sftpEntries = entries;
  sftpSelected.clear();
  updateSftpSelUI();
  if (!entries.length) {
    list.innerHTML = '<div class="sftp-empty">空目录</div>';
    return;
  }
  list.innerHTML = `
    <div class="sftp-row sftp-head">
      <input type="checkbox" id="sftp-check-all" title="全选当前目录">
      <span></span>
      <span class="meta">名称</span>
      <span class="meta">大小</span>
      <span class="meta">修改时间</span>
      <span></span>
    </div>` + entries.map((e) => `
    <div class="sftp-row" data-path="${escapeHTML(e.path)}">
      <input type="checkbox" class="sftp-check" title="选择" data-path="${escapeHTML(e.path)}" data-dir="${e.dir}">
      <span>${e.dir ? '📁' : '📄'}</span>
      <span class="name ${e.dir ? 'dir' : ''}" data-path="${escapeHTML(e.path)}" data-dir="${e.dir}" data-name="${escapeHTML(e.name)}">${escapeHTML(e.name)}</span>
      <span class="meta">${e.dir ? '-' : formatSize(e.size)}</span>
      <span class="meta">${(e.mod_time || '').replace('T', ' ').slice(0, 19)}</span>
      <span>${e.dir ? '' : `<a href="/api/sftp/${sftpConn.id}/download?path=${encodeURIComponent(e.path)}" download>下载</a>`}<button data-del="${escapeHTML(e.path)}" data-dir="${e.dir}" title="删除">✕</button></span>
    </div>`).join('');

  list.querySelectorAll('.name').forEach((el) => {
    el.addEventListener('click', () => {
      if (el.dataset.dir === 'true') loadSftp(el.dataset.path);
      else downloadSftp(el.dataset.path);
    });
  });
  list.querySelectorAll('.name[data-dir="false"]').forEach((el) => {
    bindDragOut(el, `/api/sftp/${sftpConn.id}/download?path=${encodeURIComponent(el.dataset.path)}`, el.dataset.name);
  });
  list.querySelectorAll('[data-del]').forEach((el) => {
    el.addEventListener('click', () =>
      removeSftpItems([{ path: el.dataset.del, dir: el.dataset.dir === 'true' }], true));
  });
  list.querySelectorAll('.sftp-check').forEach((el) => {
    el.addEventListener('change', () => {
      const p = el.dataset.path;
      if (el.checked) sftpSelected.set(p, el.dataset.dir === 'true');
      else sftpSelected.delete(p);
      const row = el.closest('.sftp-row');
      if (row) row.classList.toggle('selected', el.checked);
      syncSftpCheckAll();
      updateSftpSelUI();
    });
  });
  const all = document.getElementById('sftp-check-all');
  if (all) {
    all.addEventListener('change', () => {
      list.querySelectorAll('.sftp-check').forEach((el) => {
        if (el.checked === all.checked) return;
        el.checked = all.checked;
        const p = el.dataset.path;
        if (el.checked) sftpSelected.set(p, el.dataset.dir === 'true');
        else sftpSelected.delete(p);
        const row = el.closest('.sftp-row');
        if (row) row.classList.toggle('selected', el.checked);
      });
      syncSftpCheckAll();
      updateSftpSelUI();
    });
  }
}

// 表头全选框跟随当前选择状态
function syncSftpCheckAll() {
  const all = document.getElementById('sftp-check-all');
  if (!all) return;
  const boxes = Array.from(document.querySelectorAll('#sftp-list .sftp-check'));
  const on = boxes.filter((b) => b.checked).length;
  all.checked = boxes.length > 0 && on === boxes.length;
  all.indeterminate = on > 0 && on < boxes.length;
}

function updateSftpSelUI() {
  const btn = document.getElementById('sftp-del-btn');
  if (!btn) return;
  btn.textContent = `删除选中 (${sftpSelected.size})`;
  btn.classList.toggle('hidden', sftpSelected.size === 0);
}

// 删除成功后只摘掉对应行，不重绘整表，避免闪烁与滚动位置丢失
function dropSftpRows(paths) {
  const list = document.getElementById('sftp-list');
  paths.forEach((p) => {
    const row = Array.from(list.querySelectorAll('.sftp-row:not(.sftp-head)'))
      .find((r) => r.dataset.path === p);
    if (row) row.remove();
    sftpSelected.delete(p);
    sftpEntries = sftpEntries.filter((e) => e.path !== p);
  });
  if (!list.querySelectorAll('.sftp-row:not(.sftp-head)').length) {
    list.innerHTML = '<div class="sftp-empty">空目录</div>';
  }
  syncSftpCheckAll();
  updateSftpSelUI();
}

// 批量/单项删除；失败项仅标红，不影响已成功的项
async function removeSftpItems(items, needConfirm) {
  if (!sftpConn || !items.length) return;
  if (needConfirm) {
    const tip = items.length > 1 ? `确定删除选中的 ${items.length} 项（目录将递归删除）？` : `确定删除 ${items[0].path}${items[0].dir ? '（目录）' : ''}？`;
    if (!confirm(tip + (items.length > 1 ? `\n${items.map((i) => i.path).join('\n')}` : ''))) return;
  }
  const list = document.getElementById('sftp-list');
  const rowsOf = (p) => Array.from(list.querySelectorAll('.sftp-row')).find((r) => r.dataset.path === p);
  const rows = items.map((i) => rowsOf(i.path)).filter(Boolean);
  rows.forEach((r) => {
    r.classList.remove('failed');
    r.classList.add('removing');
  });
  try {
    const res = await fetch(`/api/sftp/${sftpConn.id}/remove`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths: items }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok && !(d.failed && d.failed.length)) {
      rows.forEach((r) => r.classList.remove('removing'));
      alert('删除失败：' + (d.error || res.statusText));
      return;
    }
    dropSftpRows(d.removed || []);
    (d.failed || []).forEach((f) => {
      const row = rowsOf(f.path);
      if (!row) return;
      row.classList.remove('removing');
      row.classList.add('failed');
      const name = row.querySelector('.name');
      if (name) name.title = `删除失败：${f.error}`;
    });
    if ((d.failed || []).length) {
      alert(`${d.failed.length} 项删除失败，已在列表中标红（鼠标悬停文件名可看原因）`);
    }
  } catch (e) {
    rows.forEach((r) => r.classList.remove('removing'));
    alert('删除失败：' + e.message);
  }
}

function downloadSftp(p) {
  const a = document.createElement('a');
  a.href = `/api/sftp/${sftpConn.id}/download?path=${encodeURIComponent(p)}`;
  a.download = '';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function uploadSftpFile() {
  if (!sftpConn) return;
  const input = document.createElement('input');
  input.type = 'file';
  input.onchange = async () => {
    const f = input.files && input.files[0];
    if (!f) return;
    const fd = new FormData();
    fd.append('file', f);
    fd.append('path', sftpCurrent || '/');
    try {
      const res = await fetch(`/api/sftp/${sftpConn.id}/upload`, { method: 'POST', body: fd });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        alert('上传失败：' + (d.error || res.statusText));
      }
    } catch (e) {
      alert('上传失败：' + e.message);
    }
    loadSftp(sftpCurrent);
  };
  input.click();
}

async function mkdirSftp() {
  if (!sftpConn) return;
  const name = prompt('新目录名称');
  if (!name) return;
  const p = `${sftpCurrent.replace(/\/+$/, '')}/${name}`;
  const res = await fetch(`/api/sftp/${sftpConn.id}/mkdir`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: p }),
  });
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    alert('创建失败：' + (d.error || res.statusText));
  }
  loadSftp(sftpCurrent);
}

function formatSize(n) {
  if (!n && n !== 0) return '-';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

// ====== RDP 共享盘（guacd drive-path 落地目录）======
let driveCurrent = '';

function openDriveModal(conn) {
  document.getElementById('drive-title').textContent = `共享盘 - ${conn.name}`;
  document.getElementById('drive-modal').classList.remove('hidden');
  loadDrive('');
}

function closeDriveModal() {
  document.getElementById('drive-modal').classList.add('hidden');
}

async function loadDrive(p) {
  const list = document.getElementById('drive-list');
  list.innerHTML = '<div class="sftp-empty loading">正在读取目录…</div>';
  try {
    const res = await fetch(`/api/rdp-drive/list?path=${encodeURIComponent(p || '')}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || res.statusText);
    driveCurrent = (data.path || '/').replace(/^\/+/, '');
    document.getElementById('drive-path').value = data.path || '/';
    renderDriveEntries(data.entries || []);
  } catch (e) {
    list.innerHTML = `<div class="sftp-empty">${escapeHTML(e.message)}</div>`;
  }
}

function renderDriveEntries(entries) {
  const list = document.getElementById('drive-list');
  if (!entries.length) {
    list.innerHTML = '<div class="sftp-empty">共享盘中暂无文件</div>';
    return;
  }
  list.innerHTML = entries.map((e) => `
    <div class="sftp-row">
      <span>${e.dir ? '📁' : '📄'}</span>
      <span class="name ${e.dir ? 'dir' : ''}" data-path="${escapeHTML(e.path)}" data-dir="${e.dir}" data-name="${escapeHTML(e.name)}">${escapeHTML(e.name)}</span>
      <span class="meta">${e.dir ? '-' : formatSize(e.size)}</span>
      <span class="meta">${(e.mod_time || '').replace('T', ' ').slice(0, 19)}</span>
      <span>${e.dir ? '' : `<a href="/api/rdp-drive/download?path=${encodeURIComponent(e.path)}" download>下载</a>`}</span>
    </div>`).join('');

  list.querySelectorAll('.name').forEach((el) => {
    el.addEventListener('click', () => {
      if (el.dataset.dir === 'true') loadDrive(el.dataset.path);
    });
  });
  list.querySelectorAll('.name[data-dir="false"]').forEach((el) => {
    bindDragOut(el, `/api/rdp-drive/download?path=${encodeURIComponent(el.dataset.path)}`, el.dataset.name);
  });
}

// 触发浏览器保存 Blob（RDP 共享盘下载）
function saveBlob(blob, filename) {
  const base = (filename || 'download').split(/[\\/]/).pop() || 'download';
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = base;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// ====== 拖出下载 & 同步到本地目录 ======
let syncBusy = false;
let syncCancelled = false;
let syncAbort = null;

function supportsDirectoryPicker() {
  return typeof window.showDirectoryPicker === 'function';
}

// 文件行支持拖出：拖到 Finder / 资源管理器即落成文件（Chrome / Edge）
function bindDragOut(el, url, name) {
  el.setAttribute('draggable', 'true');
  el.classList.add('drag-out');
  el.title = '拖到桌面或本地文件夹即可下载';
  el.addEventListener('dragstart', (e) => {
    const safe = String(name || 'download').replace(/[\\/:*?"<>|\r\n]/g, '_');
    const abs = new URL(url, location.href).href;
    e.dataTransfer.setData('DownloadURL', `application/octet-stream:${safe}:${abs}`);
    e.dataTransfer.effectAllowed = 'copy';
  });
}

function sftpSource(connId) {
  return {
    list: (p) => fetchJSON(`/api/sftp/${connId}/list?path=${encodeURIComponent(p || '.')}`),
    fileUrl: (p) => `/api/sftp/${connId}/download?path=${encodeURIComponent(p)}`,
  };
}

function driveSource() {
  return {
    list: (p) => fetchJSON(`/api/rdp-drive/list?path=${encodeURIComponent(p || '')}`),
    fileUrl: (p) => `/api/rdp-drive/download?path=${encodeURIComponent(p)}`,
  };
}

async function fetchJSON(url) {
  const res = await fetch(url);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

function closeUploadPanel() {
  document.getElementById('upload-panel').classList.add('hidden');
  // 同步任务进行中关闭浮层即视为取消
  if (syncBusy) {
    syncCancelled = true;
    if (syncAbort) syncAbort.abort();
  }
}

// 递归收集远端目录下的文件与子目录（返回的文件顺序与目录顺序都是父在前）
async function collectRemoteTree(source, remotePath, relBase, files, dirs) {
  if (syncCancelled) return;
  const data = await source.list(remotePath);
  for (const e of data.entries || []) {
    const rel = relBase ? `${relBase}/${e.name}` : e.name;
    if (e.dir) {
      dirs.push(rel);
      await collectRemoteTree(source, e.path, rel, files, dirs);
    } else {
      files.push({ path: e.path, rel, size: e.size || 0 });
    }
  }
}

async function dirHandleAt(root, rel, create) {
  let h = root;
  for (const part of String(rel || '').split('/').filter(Boolean)) {
    h = await h.getDirectoryHandle(part, { create });
  }
  return h;
}

async function fileHandleAt(root, rel) {
  const parts = String(rel).split('/').filter(Boolean);
  const name = parts.pop();
  const dir = await dirHandleAt(root, parts.join('/'), true);
  return dir.getFileHandle(name, { create: true });
}

function localRootName(p) {
  const name = String(p || '')
    .replace(/[\\/]+$/, '')
    .split('/')
    .filter((s) => s && s !== '.' && s !== '..')
    .pop();
  return (name || 'remote-files').replace(/[\\/:*?"<>|\r\n]/g, '_');
}

// syncToLocal 把远端目录递归写入用户选择的本地文件夹（File System Access API）
async function syncToLocal(source, remotePath) {
  if (!supportsDirectoryPicker()) {
    alert('当前浏览器不支持「同步到本地目录」，请使用 Chrome 或 Edge（需 HTTPS 或 localhost 访问）。');
    return;
  }
  if (syncBusy || uploading) {
    alert('已有任务进行中，请稍候');
    return;
  }
  let dest;
  try {
    dest = await window.showDirectoryPicker({ mode: 'readwrite', id: 'rcm-sync' });
  } catch (e) {
    return; // 用户取消选择
  }

  const ui = uploadPanel();
  ui.panel.classList.remove('hidden');
  ui.errors.innerHTML = '';
  ui.fill.style.width = '0%';
  ui.title.textContent = '同步到本地';
  ui.status.textContent = '正在读取远端目录…';
  syncBusy = true;
  syncCancelled = false;
  syncAbort = new AbortController();
  let doneCount = 0;

  try {
    const files = [];
    const dirs = [];
    await collectRemoteTree(source, remotePath, '', files, dirs);
    if (syncCancelled) return;

    const rootName = localRootName(remotePath);
    const root = await dest.getDirectoryHandle(rootName, { create: true });
    ui.title.textContent = `同步 ${rootName} 到本地`;

    for (const d of dirs) {
      if (syncCancelled) return;
      await dirHandleAt(root, d, true);
    }

    const totalBytes = files.reduce((n, f) => n + (f.size || 0), 0);
    let doneBytes = 0;
    const failed = [];

    for (let i = 0; i < files.length; i++) {
      if (syncCancelled) break;
      const f = files[i];
      ui.status.textContent = `同步中 ${i + 1}/${files.length}：${f.rel}`;
      try {
        const res = await fetch(source.fileUrl(f.path), { signal: syncAbort.signal });
        if (!res.ok) {
          const d = await res.json().catch(() => ({}));
          throw new Error(d.error || res.statusText);
        }
        const fh = await fileHandleAt(root, f.rel);
        const w = await fh.createWritable();
        if (res.body) {
          await res.body.pipeTo(w);
        } else {
          await w.write(await res.blob());
          await w.close();
        }
      } catch (err) {
        if (syncCancelled) break;
        failed.push(`${f.rel}：${err.message}`);
        ui.errors.innerHTML = failed.map((m) => `<div>${escapeHTML(m)}</div>`).join('');
      }
      doneCount++;
      doneBytes += f.size || 0;
      const pct = totalBytes
        ? (doneBytes / totalBytes) * 100
        : ((i + 1) / files.length) * 100;
      ui.fill.style.width = `${Math.min(100, Math.round(pct))}%`;
    }

    if (syncCancelled) {
      ui.status.textContent = `已取消，完成 ${doneCount}/${files.length} 个文件`;
      return;
    }
    ui.fill.style.width = '100%';
    if (!files.length) {
      ui.status.textContent = `远端目录为空，已创建本地文件夹「${rootName}」`;
    } else {
      ui.status.textContent = failed.length
        ? `完成 ${doneCount - failed.length}/${files.length} 个文件，失败 ${failed.length} 个`
        : `已同步 ${files.length} 个文件到本地「${rootName}」`;
    }
    if (!failed.length) {
      setTimeout(() => {
        if (!uploading && !syncBusy) ui.panel.classList.add('hidden');
      }, 5000);
    }
  } catch (err) {
    ui.status.textContent = '同步失败：' + err.message;
  } finally {
    syncBusy = false;
    syncAbort = null;
  }
}

// ====== SSH 端口转发 ======
let tunnelConn = null;

function openTunnelModal(conn) {
  tunnelConn = conn;
  document.getElementById('tunnel-title').textContent = `端口转发 - ${conn.name}`;
  document.getElementById('tunnel-modal').classList.remove('hidden');
  loadTunnels();
}

function closeTunnelModal() {
  document.getElementById('tunnel-modal').classList.add('hidden');
}

async function loadTunnels() {
  const box = document.getElementById('tunnel-list');
  box.innerHTML = '<div class="hint">加载中…</div>';
  try {
    const res = await fetch('/api/tunnels');
    const data = await res.json();
    const list = data.tunnels || [];
    if (!list.length) {
      box.innerHTML = '<div class="hint">暂无隧道</div>';
      return;
    }
    box.innerHTML = list.map((t) => {
      const mode = t.mode === 'remote' ? '反向' : '正向';
      const from = t.mode === 'remote'
        ? `<code>${escapeHTML(t.connection_name)}:${t.listen_port}</code>`
        : `<code>localhost:${t.listen_port}</code>`;
      const to = t.mode === 'remote'
        ? `本机 <code>${escapeHTML(t.target_host)}:${t.target_port}</code>`
        : `<code>${escapeHTML(t.target_host)}:${t.target_port}</code>`;
      return `
      <div class="tunnel-item">
        <span><em class="tunnel-tag">${mode}</em> ${from} → ${to}</span>
        <button data-tunnel="${escapeHTML(t.id)}" title="删除">✕</button>
      </div>`;
    }).join('');
    box.querySelectorAll('[data-tunnel]').forEach((el) => {
      el.addEventListener('click', () => deleteTunnel(el.dataset.tunnel));
    });
  } catch (e) {
    box.innerHTML = `<div class="hint">加载失败：${escapeHTML(e.message)}</div>`;
  }
}

function tunnelMode() {
  const el = document.querySelector('input[name="tunnel_mode"]:checked');
  return el ? el.value : 'local';
}

function toggleTunnelMode() {
  const remote = tunnelMode() === 'remote';
  document.getElementById('tunnel-local-fields').classList.toggle('hidden', remote);
  document.getElementById('tunnel-remote-fields').classList.toggle('hidden', !remote);
}

async function createTunnel(e) {
  e.preventDefault();
  if (!tunnelConn) return;
  const form = e.target;
  const mode = tunnelMode();
  let body = { connection_id: tunnelConn.id, mode };
  if (mode === 'remote') {
    const listenPort = parseInt(form.listen_port.value);
    const localPort = parseInt(form.local_port.value);
    if (!listenPort || !localPort) {
      alert('反向转发需要填写「远端监听端口」和「本机服务端口」');
      return;
    }
    body.listen_port = listenPort;
    body.listen_host = form.listen_host.value.trim() || '127.0.0.1';
    body.local_host = form.local_host.value.trim() || '127.0.0.1';
    body.local_port = localPort;
  } else {
    const targetPort = parseInt(form.remote_port.value);
    if (!targetPort) {
      alert('正向转发需要填写「远端目标端口」（例如 MySQL 就是 3306）');
      return;
    }
    body.remote_host = form.remote_host.value.trim() || '127.0.0.1';
    body.remote_port = targetPort;
  }
  const res = await fetch('/api/tunnels', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) {
    alert('创建失败：' + (data.error || res.statusText));
    return;
  }
  if (mode === 'remote') {
    form.listen_port.value = '';
    form.local_port.value = '';
  } else {
    form.remote_port.value = '';
  }
  loadTunnels();
}

async function deleteTunnel(id) {
  if (!confirm('关闭该隧道？')) return;
  await fetch(`/api/tunnels/${id}`, { method: 'DELETE' });
  loadTunnels();
}

// ====== 粘贴 / 拖拽上传（仅 SSH 会话）======
let uploading = false;

function hasFileDrag(e) {
  const dt = e.dataTransfer;
  if (!dt || !dt.types) return false;
  return Array.from(dt.types).includes('Files');
}

function uploadPanel() {
  return {
    panel: document.getElementById('upload-panel'),
    title: document.getElementById('upload-title'),
    fill: document.getElementById('upload-bar-fill'),
    status: document.getElementById('upload-status'),
    errors: document.getElementById('upload-errors'),
  };
}

function showUploadUnsupported() {
  const ui = uploadPanel();
  ui.panel.classList.remove('hidden');
  ui.title.textContent = '不支持上传';
  ui.fill.style.width = '0%';
  ui.status.textContent = '仅 SSH 会话支持拖拽 / 粘贴上传文件';
  ui.errors.innerHTML = '';
}

function onDragOver(e) {
  if (!hasFileDrag(e)) return;
  const sess = activeSession();
  if (!sess || sess.conn.type !== 'ssh') return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  document.getElementById('session-viewer').classList.add('drop-active');
  document.getElementById('drop-hint').classList.remove('hidden');
}

function onDragLeave(e) {
  const viewer = document.getElementById('session-viewer');
  if (e.relatedTarget && viewer.contains(e.relatedTarget)) return;
  dragEnd();
}

function dragEnd() {
  document.getElementById('session-viewer').classList.remove('drop-active');
  document.getElementById('drop-hint').classList.add('hidden');
}

async function onDrop(e) {
  if (!hasFileDrag(e)) return;
  e.preventDefault();
  dragEnd();
  const sess = activeSession();
  if (!sess) return;
  if (sess.conn.type !== 'ssh') {
    showUploadUnsupported();
    return;
  }
  const items = await collectDropItems(e.dataTransfer);
  if (items.length) uploadItemsToSession(sess, items);
}

// collectDropItems 优先用 webkitGetAsEntry 递归读取文件夹（必须在事件同步阶段取 entry）
async function collectDropItems(dt) {
  const out = [];
  const entries = [];
  if (dt.items) {
    for (const it of Array.from(dt.items)) {
      if (it.kind !== 'file') continue;
      entries.push(it.webkitGetAsEntry ? it.webkitGetAsEntry() : null);
    }
  }
  if (entries.some(Boolean)) {
    for (const entry of entries) {
      if (entry) await walkEntry(entry, '', out);
    }
  }
  if (!out.length) {
    for (const f of Array.from(dt.files || [])) out.push({ file: f, rel: f.name });
  }
  return out;
}

async function walkEntry(entry, base, out) {
  if (entry.isFile) {
    const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
    out.push({ file, rel: base ? `${base}/${file.name}` : file.name });
    return;
  }
  if (!entry.isDirectory) return;
  const prefix = base ? `${base}/${entry.name}` : entry.name;
  const reader = entry.createReader();
  // readEntries 每次最多返回一批，需要循环读到空
  while (true) {
    const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    if (!batch.length) break;
    for (const child of batch) await walkEntry(child, prefix, out);
  }
}

// resolveUploadDir 目标目录：文件面板当前目录优先，否则登录后的 home
async function resolveUploadDir(conn) {
  if (sftpConn && sftpConn.id === conn.id && sftpCurrent) return sftpCurrent;
  const res = await fetch(`/api/sftp/${conn.id}/list?path=.`);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data.path;
}

async function uploadItemsToSession(sess, items) {
  const ui = uploadPanel();
  ui.panel.classList.remove('hidden');
  ui.errors.innerHTML = '';
  ui.fill.style.width = '0%';
  ui.title.textContent = '上传文件';

  if (uploading) {
    ui.status.textContent = '已有上传任务进行中，请稍候';
    return;
  }
  uploading = true;

  let dir = '';
  try {
    dir = await resolveUploadDir(sess.conn);
  } catch (err) {
    ui.status.textContent = '无法确定目标目录：' + err.message;
    uploading = false;
    return;
  }
  ui.title.textContent = `上传到 ${dir}`;
  ui.status.textContent = '准备中…';

  const total = items.length;
  const failed = [];
  let done = 0;

  for (const it of items) {
    ui.status.textContent = `上传中 ${done + 1}/${total}：${it.rel}`;
    try {
      const fd = new FormData();
      fd.append('file', it.file, it.file.name);
      fd.append('rel', it.rel);
      fd.append('path', dir);
      const res = await fetch(`/api/sftp/${sess.conn.id}/upload`, { method: 'POST', body: fd });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error || res.statusText);
      }
    } catch (err) {
      failed.push(`${it.rel}：${err.message}`);
    }
    done++;
    ui.fill.style.width = `${Math.round((done / total) * 100)}%`;
    if (failed.length) {
      ui.errors.innerHTML = failed.map((m) => `<div>${escapeHTML(m)}</div>`).join('');
    }
  }

  ui.status.textContent = failed.length
    ? `完成 ${total - failed.length}/${total}，失败 ${failed.length} 个`
    : `完成 ${total}/${total} 个文件`;
  uploading = false;

  // 文件面板正开着就刷新到目标目录，便于确认结果
  if (sftpConn && sftpConn.id === sess.conn.id) {
    sftpCurrent = dir;
    loadSftp(dir);
  }
  if (!failed.length) {
    setTimeout(() => {
      if (!uploading && !syncBusy) ui.panel.classList.add('hidden');
    }, 5000);
  }
}

// ====== Web Netcat（网络监听 / 反弹 shell / 特征应答） ======
let ncListeners = [];
let ncSelectedId = null;
let ncTab = 'sessions';
let ncSessionsCache = [];
let ncEventsCache = [];
let ncTimer = null;
let ncPayloadFiles = [];
let ncTerm = null;

document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('btn-netcat').addEventListener('click', openNetcatModal);
  document.getElementById('nc-new-btn').addEventListener('click', () => openListenerForm());
  document.getElementById('nc-payload-btn').addEventListener('click', openPayloadModal);
  document.getElementById('nc-form').addEventListener('submit', saveListenerForm);

  // 多会话窗口：自动弹窗开关 + 平铺
  const auto = document.getElementById('nc-auto-open');
  if (auto) {
    auto.checked = ncAutoOpen;
    auto.addEventListener('change', () => {
      ncAutoOpen = auto.checked;
      try { localStorage.setItem('rcm.ncAutoOpen', ncAutoOpen ? '1' : '0'); } catch (e) {}
      if (!ncAutoOpen) { try { ncSeen = new Set(); ncBaselineDone = false; } catch (e) {} }
    });
  }
  const tile = document.getElementById('nc-tile-btn');
  if (tile) tile.addEventListener('click', tileNcWindows);

  // 有小窗口时右下角出现一条窗口工具栏
  const bar = document.getElementById('nc-win-bar');
  if (bar) {
    bar.querySelector('[data-act="tile"]').addEventListener('click', tileNcWindows);
    bar.querySelector('[data-act="cascade"]').addEventListener('click', cascadeNcWindows);
    bar.querySelector('[data-act="closeall"]').addEventListener('click', () => {
      if (ncWindows.size && confirm(I18N.lang === 'en' ? 'Close all windows? Sessions stay alive.' : '关闭全部窗口？会话仍然保留。')) closeAllNcWindows();
    });
  }

  // 窗口尺寸变化后全部重新适配
  window.addEventListener('resize', () => {
    allTermWindows().forEach((w) => { try { w.fit.fit(); } catch (e) {} });
  });
});

function openNetcatFor(id) {
  clearCardFilter();
  openNetcatModal(id);
}

function openNetcatModal(id) {
  // 顶栏按钮会把 click 事件传进来，只有字符串才当作监听 ID
  if (typeof id === 'string') ncSelectedId = id;
  document.getElementById('netcat-modal').classList.remove('hidden');
  loadNcListeners(true);
  if (ncTimer) clearInterval(ncTimer);
  // 每 2.5s 刷新一次状态/会话数，弹窗关闭即停
  ncTimer = setInterval(() => {
    if (document.getElementById('netcat-modal').classList.contains('hidden')) return;
    loadNcListeners(false);
  }, 2500);
}

function closeNetcatModal() {
  document.getElementById('netcat-modal').classList.add('hidden');
  if (ncTimer) { clearInterval(ncTimer); ncTimer = null; }
}

async function loadNcListeners(pickFirst) {
  try {
    const res = await fetch('/api/netcat/listeners');
    const data = await res.json();
    ncListeners = data.listeners || [];
    if (!ncSelectedId || !ncListeners.some((l) => l.id === ncSelectedId)) {
      ncSelectedId = ncListeners.length ? ncListeners[0].id : null;
    }
    renderNcList();
    if (pickFirst || ncSelectedId) await loadNcDetail();
  } catch (e) {
    document.getElementById('nc-list').innerHTML =
      `<div class="nc-empty">加载失败：${escapeHtml(e.message)}</div>`;
  }
}

function ncSelected() {
  return ncListeners.find((l) => l.id === ncSelectedId) || null;
}

function renderNcList() {
  const box = document.getElementById('nc-list');
  if (!ncListeners.length) {
    box.innerHTML = '<div class="nc-empty">还没有监听<br>点右上「新建监听」</div>';
    return;
  }
  box.innerHTML = ncListeners.map((l) => `
    <div class="nc-item ${l.running ? 'running' : ''} ${l.id === ncSelectedId ? 'selected' : ''}" data-id="${l.id}">
      <div class="nc-item-title"><span class="dot"></span>${escapeHtml(l.name)}</div>
      <div class="nc-item-meta">
        <span><code>${escapeHtml(l.bind)}:${l.port}</code> · ${l.mode}</span>
        <span class="nc-item-sessions">${l.active}/${l.sessions}</span>
      </div>
    </div>`).join('');
  box.querySelectorAll('.nc-item').forEach((el) => {
    el.addEventListener('click', () => selectNcListener(el.dataset.id));
  });
}

function selectNcListener(id) {
  ncSelectedId = id;
  ncTab = 'sessions';
  renderNcList();
  loadNcDetail();
}

async function loadNcDetail() {
  const l = ncSelected();
  if (!l) {
    document.getElementById('nc-detail').innerHTML = '<div class="nc-empty">左侧选一个监听查看会话与事件</div>';
    return;
  }
  try {
    const [sres, eres] = await Promise.all([
      fetch(`/api/netcat/listeners/${l.id}/sessions?limit=40`),
      fetch(`/api/netcat/listeners/${l.id}/events?limit=120`),
    ]);
    ncSessionsCache = (await sres.json()).sessions || [];
    ncEventsCache = (await eres.json()).events || [];
  } catch (e) {
    ncSessionsCache = [];
    ncEventsCache = [];
  }
  renderNcDetail();
}

function ncModeLabel(mode) {
  return {
    shell: 'shell 终端', raw: '特征应答', redis: 'Redis Rogue',
    ldap: 'LDAP/JNDI', rmi: 'RMI', http: 'HTTP CodeBase',
  }[mode] || mode;
}

function renderNcDetail() {
  const l = ncSelected();
  const box = document.getElementById('nc-detail');
  if (!l) { box.innerHTML = '<div class="nc-empty">左侧选一个监听</div>'; return; }
  const addr = l.running ? (l.address || `${l.bind}:${l.port}`) : `${l.bind}:${l.port}（未启动）`;
  box.innerHTML = `
    <div class="nc-detail-head">
      <div>
        <div class="nc-title">${escapeHtml(l.name)} <span class="hint">${ncModeLabel(l.mode)}</span></div>
        <div class="nc-sub"><code>${escapeHtml(addr)}</code>${l.started_at ? ' · 启动于 ' + escapeHtml(l.started_at) : ''}</div>
      </div>
      <div class="nc-actions">
        <button data-act="toggle">${l.running ? '停止' : '启动'}</button>
        <button data-act="edit">编辑</button>
        <button data-act="delete" class="danger">删除</button>
      </div>
    </div>
    <div class="nc-stats">
      <span>会话 <b>${l.sessions}</b>（活跃 <b>${l.active}</b>）</span>
      <span>收 <b>${formatSize(l.total_in || 0)}</b> · 发 <b>${formatSize(l.total_out || 0)}</b></span>
      <span>规则命中 <b>${l.rule_hits || 0}</b></span>
      <span>规则数 <b>${(l.rules || []).length}</b></span>
    </div>
    ${l.error ? `<div class="nc-err">${escapeHtml(l.error)}</div>` : ''}
    <div class="nc-tabs">
      <button class="nc-tab ${ncTab === 'sessions' ? 'active' : ''}" data-tab="sessions">会话</button>
      <button class="nc-tab ${ncTab === 'rules' ? 'active' : ''}" data-tab="rules">规则</button>
      <button class="nc-tab ${ncTab === 'events' ? 'active' : ''}" data-tab="events">事件</button>
    </div>
    <div class="nc-pane" id="nc-pane"></div>`;
  box.querySelector('[data-act="toggle"]').addEventListener('click', () => toggleListener(l));
  box.querySelector('[data-act="edit"]').addEventListener('click', () => openListenerForm(l.id));
  box.querySelector('[data-act="delete"]').addEventListener('click', () => deleteListener(l.id));
  box.querySelectorAll('.nc-tab').forEach((b) => {
    b.addEventListener('click', () => { ncTab = b.dataset.tab; renderNcDetail(); });
  });
  renderNcPane();
}

function renderNcPane() {
  const pane = document.getElementById('nc-pane');
  if (!pane) return;
  if (ncTab === 'rules') {
    const rules = (ncSelected().rules || []);
    pane.innerHTML = rules.length ? rules.map((r) => `
      <div class="nc-rule-chip">
        <div>
          <div class="name">${escapeHtml(r.name || r.id.slice(0, 8))}
            ${r.enabled ? '' : '<span class="hint">（已停用）</span>'}</div>
          <div class="p">${r.match_type} <code>${escapeHtml(r.pattern)}</code>
            → ${r.payload_type}${r.payload_file ? '<code>' + escapeHtml(r.payload_file) + '</code>' : ''}
            ${r.wrap === 'bulk' ? '（bulk 包装）' : ''}${r.close_after ? ' · 发送后断开' : ''}</div>
        </div>
        <div class="hint">${r.send_times ? '最多 ' + r.send_times + ' 次' : '不限次数'}</div>
      </div>`).join('') : '<div class="nc-empty">还没有规则，点「编辑」添加：例如特征 <code>exp.so</code> → 推送 payload 文件 exp.so</div>';
    return;
  }
  if (ncTab === 'events') {
    pane.innerHTML = ncEventsCache.length ? ncEventsCache.map((e) => `
      <div class="nc-event ${e.type}">
        <span class="t">${escapeHtml(e.time)}</span>
        <span class="ty">${escapeHtml(e.type)}</span>
        <span class="rm">${escapeHtml(e.remote || '')}</span>
        <span class="dt">${escapeHtml(e.detail || '')}</span>
      </div>`).join('') : '<div class="nc-empty">暂无事件</div>';
    return;
  }
  pane.innerHTML = ncSessionsCache.length ? ncSessionsCache.map((s) => `
    <div class="nc-sess-item ${s.closed ? 'closed' : ''}">
      <div class="nc-sess-main">
        <div class="nc-sess-name">${escapeHtml(s.remote)}
          ${s.closed ? '<span class="hint">已结束</span>' : '<span class="attached">在线</span>'}
          ${s.attached ? '<span class="hint">· 终端已挂载</span>' : ''}</div>
        <div class="nc-sess-meta">${escapeHtml(s.started_at)} · 收 ${formatSize(s.bytes_in)} / 发 ${formatSize(s.bytes_out)}${s.auto_cmds ? ' · 自动命令 ' + s.auto_cmds + ' 条' : ''}</div>
      </div>
      <button data-term="${s.id}">终端</button>
      ${s.closed ? '' : `<button data-kill="${s.id}" class="danger">断开</button>`}
    </div>`).join('') : '<div class="nc-empty">这个监听还没有连接进来</div>';
  pane.querySelectorAll('[data-term]').forEach((b) => {
    b.addEventListener('click', () => openNcTerminal(b.dataset.term));
  });
  pane.querySelectorAll('[data-kill]').forEach((b) => {
    b.addEventListener('click', () => killNcSession(b.dataset.kill));
  });
}

async function toggleListener(l) {
  const act = l.running ? 'stop' : 'start';
  const res = await fetch(`/api/netcat/listeners/${l.id}/${act}`, { method: 'POST' });
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    alert('操作失败：' + (d.error || res.statusText));
  }
  loadNcListeners(false);
  loadConnections();
}

async function deleteListener(id) {
  if (!confirm('删除该监听？正在接入的会话会被断开。')) return;
  await fetch(`/api/netcat/listeners/${id}`, { method: 'DELETE' });
  if (ncSelectedId === id) ncSelectedId = null;
  loadNcListeners(true);
  loadConnections();
}

async function killNcSession(id) {
  if (!confirm('断开这个会话？')) return;
  await fetch(`/api/netcat/sessions/${id}`, { method: 'DELETE' });
  loadNcDetail();
}

// ---------- 监听配置表单 ----------

async function loadNcPayloadOptions() {
  try {
    const res = await fetch('/api/netcat/payloads');
    ncPayloadFiles = (await res.json()).payloads || [];
  } catch (e) { ncPayloadFiles = []; }
  return ncPayloadFiles;
}

function fillPayloadSelect(sel, cur) {
  if (!sel) return;
  sel.innerHTML = '<option value="">-- 不发送 --</option>' +
    ncPayloadFiles.map((p) => `<option value="${escapeHtml(p.name)}">${escapeHtml(p.name)}（${formatSize(p.size)}）</option>`).join('');
  if (cur) sel.value = cur;
}

function openListenerForm(id) {
  const l = id ? ncListeners.find((x) => x.id === id) : null;
  const form = document.getElementById('nc-form');
  form.reset();
  document.getElementById('nc-form-title').textContent = l ? `编辑监听 - ${l.name}` : '新建监听';
  form.elements.id.value = l ? l.id : '';
  document.getElementById('nc-rules').innerHTML = '';
  document.getElementById('nc-form-modal').classList.remove('hidden');

  loadNcPayloadOptions().then(() => {
    fillPayloadSelect(document.getElementById('nc-payload-file'), l ? l.payload_file : '');
    if (!l) return;
    form.elements.name.value = l.name || '';
    form.elements.bind.value = l.bind || '0.0.0.0';
    form.elements.port.value = l.port || '';
    form.elements.mode.value = l.mode || 'shell';
    form.elements.max_conns.value = l.max_conns || 64;
    form.elements.initial_delay_ms.value = l.initial_delay_ms || 0;
    form.elements.auto_start.checked = !!l.auto_start;
    form.elements.banner.value = l.banner || '';
    form.elements.java_class_name.value = l.java_class_name || '';
    form.elements.java_factory.value = l.java_factory || '';
    form.elements.java_code_base.value = l.java_code_base || '';
    form.elements.jndi_ref_address.value = l.jndi_ref_address || '';
    form.elements.java_serialized_payload.value = l.java_serialized_payload || '';
    form.elements.ldap_referral.value = l.ldap_referral || '';
    form.elements.http_status.value = l.http_status || 200;
    form.elements.http_content_type.value = l.http_content_type || '';
    form.elements.http_body.value = l.http_body || '';
    form.elements.serve_payload_dir.checked = !!l.serve_payload_dir;
    form.elements.payload.value = l.payload || '';
    document.getElementById('nc-auto-cmds').value = formatNcAutoCmds(l.auto_cmds || []);
    (l.rules || []).forEach((r) => addNcRule(r));
    onNcModeChange();
  });
  onNcModeChange();
}

function closeListenerForm() {
  document.getElementById('nc-form-modal').classList.add('hidden');
}

function onNcModeChange() {
  const mode = document.getElementById('nc-mode').value;
  document.querySelectorAll('#nc-form .nc-mode-ldap').forEach((el) => el.classList.toggle('hidden', mode !== 'ldap'));
  document.querySelectorAll('#nc-form .nc-mode-http').forEach((el) => el.classList.toggle('hidden', mode !== 'http'));
  document.querySelectorAll('#nc-form .nc-mode-rmi').forEach((el) => el.classList.toggle('hidden', mode !== 'rmi'));
  document.getElementById('nc-autocmd-section').classList.toggle('hidden', mode !== 'shell');
  // 默认 payload 文件只对 rmi/http/redis 有意义
  document.getElementById('nc-payload-file-row').classList.toggle('hidden', !['rmi', 'http', 'redis', 'raw'].includes(mode));
}

function ncRuleRowHTML(r) {
  r = r || {};
  const ptype = r.payload_type || 'text';
  const opts = (sel, val) => sel.map((o) => `<option value="${o}" ${o === val ? 'selected' : ''}>${o}</option>`).join('');
  return `
  <div class="nc-rule" data-rule-id="${r.id || ''}">
    <div class="nc-rule-top">
      <input type="text" class="r-name" placeholder="规则名称（可选）" value="${escapeHtml(r.name || '')}">
      <label class="nc-rule-flag"><input type="checkbox" class="r-enabled" ${r.enabled === false ? '' : 'checked'}>启用</label>
      <button type="button" class="nc-rule-del" onclick="this.closest('.nc-rule').remove()" title="删除规则">✕</button>
    </div>
    <div class="nc-rule-grid">
      <label>匹配方式<select class="r-match">
        ${opts(['contains', 'prefix', 'suffix', 'regex', 'hex'], r.match_type || 'contains')}
      </select></label>
      <label>特征/正则<input type="text" class="r-pattern" placeholder="exp.so / ldap:// / \\x00\\x01" value="${escapeHtml(r.pattern || '')}"></label>
      <label>匹配窗口(字节)<input type="number" class="r-window" min="0" placeholder="4096" value="${r.window || ''}"></label>
    </div>
    <div class="nc-rule-grid">
      <label>载荷类型<select class="r-ptype" onchange="onNcRuleTypeChange(this)">
        ${opts(['text', 'base64', 'file'], ptype)}
      </select></label>
      <label class="r-file-wrap ${ptype === 'file' ? '' : 'hidden'}">Payload 文件<select class="r-pfile"></select></label>
      <label>发送包装<select class="r-wrap">
        ${['', 'bulk'].map((v) => `<option value="${v}" ${v === (r.wrap || '') ? 'selected' : ''}>${v === 'bulk' ? 'redis bulk（$len…）' : '原样发送'}</option>`).join('')}
      </select></label>
    </div>
    <label class="wide r-payload-wrap ${ptype === 'file' ? 'hidden' : ''}">载荷内容（text 或 base64）
      <textarea class="r-payload" rows="2" spellcheck="false">${escapeHtml(r.payload || '')}</textarea>
    </label>
    <div class="nc-rule-grid">
      <label>每连接最多命中<input type="number" class="r-times" min="0" value="${r.send_times || 0}" placeholder="0=不限"></label>
      <label>延迟发送(ms)<input type="number" class="r-delay" min="0" value="${r.delay_ms || 0}"></label>
      <label class="nc-rule-flag"><input type="checkbox" class="r-icase" ${r.ignore_case ? 'checked' : ''}>忽略大小写</label>
      <label class="nc-rule-flag"><input type="checkbox" class="r-close" ${r.close_after ? 'checked' : ''}>发送后断连</label>
    </div>
  </div>`;
}

function addNcRule(rule, root) {
  const box = root || document.getElementById('nc-rules');
  if (!box) return null;
  const div = document.createElement('div');
  div.innerHTML = ncRuleRowHTML(rule);
  const row = div.firstElementChild;
  box.appendChild(row);
  const sel = row.querySelector('.r-pfile');
  fillPayloadSelect(sel, rule && rule.payload_file);
  return row;
}

function onNcRuleTypeChange(sel) {
  const row = sel.closest('.nc-rule');
  const isFile = sel.value === 'file';
  row.querySelector('.r-file-wrap').classList.toggle('hidden', !isFile);
  row.querySelector('.r-payload-wrap').classList.toggle('hidden', isFile);
}

function formatNcAutoCmds(cmds) {
  return (cmds || []).map((c) => {
    let line = c.cmd || '';
    if (c.delay_ms) line += ` | ${c.delay_ms}`;
    if (c.wait_for) line += ` @ ${c.wait_for}`;
    return line;
  }).join('\n');
}

function parseNcAutoCmds(text) {
  return (text || '').split('\n').map((l) => l.trim()).filter(Boolean).map((line) => {
    let cmd = line, delay = 0, wait = '';
    const at = line.indexOf('@');
    if (at > 0) { wait = line.slice(at + 1).trim(); cmd = line.slice(0, at).trim(); }
    const bar = cmd.lastIndexOf('|');
    if (bar > 0) {
      const t = cmd.slice(bar + 1).trim();
      if (/^\d+$/.test(t)) { delay = parseInt(t, 10); cmd = cmd.slice(0, bar).trim(); }
    }
    return { cmd, delay_ms: delay, wait_for: wait };
  }).filter((c) => c.cmd);
}

function collectNcRules(root) {
  const box = root || document.getElementById('nc-rules');
  if (!box) return [];
  return Array.from(box.querySelectorAll('.nc-rule')).map((row) => ({
    id: row.dataset.ruleId || '',
    name: row.querySelector('.r-name').value.trim(),
    enabled: row.querySelector('.r-enabled').checked,
    match_type: row.querySelector('.r-match').value,
    pattern: row.querySelector('.r-pattern').value,
    ignore_case: row.querySelector('.r-icase').checked,
    window: parseInt(row.querySelector('.r-window').value, 10) || 0,
    payload_type: row.querySelector('.r-ptype').value,
    payload: row.querySelector('.r-payload').value,
    payload_file: row.querySelector('.r-pfile').value,
    wrap: row.querySelector('.r-wrap').value,
    send_times: parseInt(row.querySelector('.r-times').value, 10) || 0,
    delay_ms: parseInt(row.querySelector('.r-delay').value, 10) || 0,
    close_after: row.querySelector('.r-close').checked,
  }));
}

async function saveListenerForm(e) {
  e.preventDefault();
  const f = e.target;
  const body = {
    id: f.elements.id.value,
    name: f.elements.name.value.trim(),
    bind: f.elements.bind.value.trim() || '0.0.0.0',
    port: parseInt(f.elements.port.value, 10),
    mode: f.elements.mode.value,
    max_conns: parseInt(f.elements.max_conns.value, 10) || 64,
    initial_delay_ms: parseInt(f.elements.initial_delay_ms.value, 10) || 0,
    auto_start: f.elements.auto_start.checked,
    banner: f.elements.banner.value,
    payload_file: f.elements.payload_file.value,
    auto_cmds: parseNcAutoCmds(document.getElementById('nc-auto-cmds').value),
    rules: collectNcRules(),
    java_class_name: f.elements.java_class_name.value.trim(),
    java_factory: f.elements.java_factory.value.trim(),
    java_code_base: f.elements.java_code_base.value.trim(),
    jndi_ref_address: f.elements.jndi_ref_address.value.trim(),
    java_serialized_payload: f.elements.java_serialized_payload.value.trim(),
    ldap_referral: f.elements.ldap_referral.value.trim(),
    http_status: parseInt(f.elements.http_status.value, 10) || 200,
    http_content_type: f.elements.http_content_type.value.trim(),
    http_body: f.elements.http_body.value,
    serve_payload_dir: f.elements.serve_payload_dir.checked,
    payload: f.elements.payload.value.trim(),
  };
  const isEdit = !!body.id;
  const url = isEdit ? `/api/netcat/listeners/${body.id}` : '/api/netcat/listeners';
  const res = await fetch(url, {
    method: isEdit ? 'PUT' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { alert('保存失败：' + (data.error || res.statusText)); return; }
  closeListenerForm();
  if (data.listener && data.listener.id) ncSelectedId = data.listener.id;
  loadNcListeners(true);
  loadConnections();
}

// ---------- Payload 文件管理 ----------

async function openPayloadModal() {
  document.getElementById('nc-payload-modal').classList.remove('hidden');
  await loadPayloadList();
}

function closePayloadModal() {
  document.getElementById('nc-payload-modal').classList.add('hidden');
}

async function loadPayloadList() {
  const box = document.getElementById('nc-payload-list');
  box.innerHTML = '<div class="hint">加载中…</div>';
  try {
    const res = await fetch('/api/netcat/payloads');
    const data = await res.json();
    const list = data.payloads || [];
    if (!list.length) {
      box.innerHTML = '<div class="hint">还没有 payload 文件，选文件后点「上传」</div>';
      return;
    }
    box.innerHTML = list.map((p) => `
      <div class="tunnel-item">
        <span><code>${escapeHtml(p.name)}</code> · ${formatSize(p.size)} · ${escapeHtml(p.modified)}</span>
        <button data-del="${escapeHtml(p.name)}" title="删除">✕</button>
      </div>`).join('');
    box.querySelectorAll('[data-del]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (!confirm(`删除 ${b.dataset.del}？`)) return;
        await fetch(`/api/netcat/payloads/${encodeURIComponent(b.dataset.del)}`, { method: 'DELETE' });
        loadPayloadList();
      });
    });
  } catch (e) {
    box.innerHTML = `<div class="hint">加载失败：${escapeHtml(e.message)}</div>`;
  }
}

async function uploadNcPayload() {
  const input = document.getElementById('nc-payload-input');
  const file = input.files && input.files[0];
  if (!file) { alert('请先选择文件'); return; }
  const fd = new FormData();
  fd.append('file', file, file.name);
  const res = await fetch('/api/netcat/payloads', { method: 'POST', body: fd });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { alert('上传失败：' + (data.error || res.statusText)); return; }
  input.value = '';
  loadPayloadList();
  loadNcPayloadOptions();
}

// =====================================================================
// Web Netcat 多会话窗口
// 每个反弹连接一个独立的浮动窗口：可拖动、可缩放、可同时开多个。
// 新连接进来时自动弹窗（可在监听面板里关掉）。
// =====================================================================

const ncWindows = new Map(); // sessionId -> { el, term, fit, ws, ended }
let ncZ = 4100;
let ncWinSeq = 0;
let ncAutoOpen = true;
let ncSeen = new Set();
let ncBaselineDone = false;

try { ncAutoOpen = localStorage.getItem('rcm.ncAutoOpen') !== '0'; } catch (e) {}

function ncWinCount() { return ncWindows.size; }

function ncCascadePos() {
  const n = ncWinSeq++ % 8;
  const baseX = 120 + n * 34;
  const baseY = 80 + n * 30;
  return { x: baseX, y: baseY };
}

function openNcTerminal(sessionId, opts) {
  opts = opts || {};
  // 记入已见集合：手动打开后又关掉窗口，不能让轮询把它再弹出来
  ncSeen.add(sessionId);
  if (ncWindows.has(sessionId)) {
    const w = ncWindows.get(sessionId);
    w.el.style.zIndex = ++ncZ;
    if (!w.ended) w.term.focus();
    return w;
  }
  const s = (opts.sess) || ncSessionsCache.find((x) => x.id === sessionId) || null;
  const label = s ? `${s.listener_name || 'nc'} · ${s.remote}` : `会话 ${sessionId.slice(0, 8)}`;
  const sub = s ? s.started_at : '';

  const pos = ncCascadePos();
  const el = document.createElement('div');
  el.className = 'nc-win';
  // 小屏（笔记本/平板）上别让窗口超出可视区
  const w = Math.max(380, Math.min(760, window.innerWidth - 60));
  const h = Math.max(260, Math.min(480, window.innerHeight - 140));
  const x = Math.max(8, Math.min(pos.x, window.innerWidth - w - 8));
  const y = Math.max(8, Math.min(pos.y, window.innerHeight - h - 8));
  el.style.left = x + 'px';
  el.style.top = y + 'px';
  el.style.width = w + 'px';
  el.style.height = h + 'px';
  el.style.zIndex = ++ncZ;
  el.innerHTML = `
    <div class="nc-win-head">
      <span class="nc-win-dot"></span>
      <span class="nc-win-title" title="${escapeHtml(label)}">${escapeHtml(label)}</span>
      <span class="nc-win-sub">${escapeHtml(sub)}</span>
      <span class="nc-win-btns">
        <button data-act="max" title="${t('nc.win.max')}">□</button>
        <button data-act="kill" class="danger">${t('nc.win.kill')}</button>
        <button data-act="close" title="${t('nc.win.close')}">✕</button>
      </span>
    </div>
    <div class="nc-win-body"></div>
    <div class="nc-win-input">
      <input class="nc-win-cmd" placeholder="${t('nc.win.cmd')}" spellcheck="false" autocomplete="off">
      <button class="btn-primary" data-act="send">${t('nc.win.send')}</button>
    </div>`;
  document.getElementById('nc-windows').appendChild(el);

  const body = el.querySelector('.nc-win-body');
  const term = new Terminal({
    cursorBlink: true,
    fontSize: 13.5,
    fontFamily: 'Menlo, Monaco, "Cascadia Code", "Courier New", monospace',
    theme: { background: '#000000', foreground: '#e6e6e6' },
    scrollback: 8000,
    convertEol: false,
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  if (window.CanvasAddon && CanvasAddon.CanvasAddon) {
    try { term.loadAddon(new CanvasAddon.CanvasAddon()); } catch (e) {}
  }
  term.open(body);
  try { fit.fit(); } catch (e) {}

  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/ws/netcat/${sessionId}`);
  ws.binaryType = 'arraybuffer';

  const win = { el, term, fit, ws, ended: false, id: sessionId };
  ncWindows.set(sessionId, win);
  attachCleanBtn(el.querySelector('.nc-win-btns'), () => {
    const w = ncWindows.get(sessionId);
    return w && w.ws && w.ws.readyState === WebSocket.OPEN ? { ws: w.ws } : null;
  }, { mode: 'head' });

  // 只有「新会话」才给焦点，避免批量回连时抢焦点
  ws.onopen = () => {
    try { fit.fit(); } catch (e) {}
    if (opts.focus !== false) term.focus();
  };
  ws.onmessage = (ev) => {
    if (typeof ev.data === 'string') term.write(ev.data);
    else term.write(new Uint8Array(ev.data));
  };
  ws.onclose = () => {
    win.ended = true;
    el.classList.add('ended');
    term.write(`\r\n\x1b[31m[${I18N.phrase('会话已结束')}]\x1b[0m\r\n`);
  };
  ws.onerror = () => term.write('\r\n\x1b[31m[connection error]\x1b[0m\r\n');
  term.onData((d) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(d);
  });

  // --- 拖动 ---
  const head = el.querySelector('.nc-win-head');
  head.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    el.style.zIndex = ++ncZ;
    const rect = el.getBoundingClientRect();
    const dx = e.clientX - rect.left;
    const dy = e.clientY - rect.top;
    const onMove = (ev) => {
      const x = Math.max(0, Math.min(window.innerWidth - 220, ev.clientX - dx));
      const y = Math.max(0, Math.min(window.innerHeight - 90, ev.clientY - dy));
      el.style.left = x + 'px';
      el.style.top = y + 'px';
    };
    const onUp = () => {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
    };
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
  });

  // --- 缩放后重新 fit ---
  if (window.ResizeObserver) {
    const ro = new ResizeObserver(() => {
      try { fit.fit(); } catch (e) {}
    });
    ro.observe(el);
    win.ro = ro;
  }

  // --- 按钮 ---
  el.querySelector('[data-act="close"]').addEventListener('click', () => closeNcWindow(sessionId));
  el.querySelector('[data-act="kill"]').addEventListener('click', () => killNcTerminal(sessionId));
  el.querySelector('[data-act="max"]').addEventListener('click', () => toggleMaxNcWindow(sessionId));
  head.addEventListener('dblclick', (e) => {
    if (e.target.closest('button')) return;
    toggleMaxNcWindow(sessionId);
  });
  const cmdInput = el.querySelector('.nc-win-cmd');
  const send = async () => {
    const cmd = cmdInput.value;
    if (!cmd) return;
    cmdInput.value = '';
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(cmd + '\n');
      term.focus();
      return;
    }
    await fetch(`/api/netcat/sessions/${sessionId}/exec`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cmd }),
    });
  };
  el.querySelector('[data-act="send"]').addEventListener('click', send);
  cmdInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); send(); }
  });
  el.addEventListener('pointerdown', () => { el.style.zIndex = ++ncZ; });

  setTimeout(() => { try { fit.fit(); } catch (e) {} }, 80);
  updateNcWinBar();
  return win;
}

function closeNcWindow(sessionId) {
  const w = ncWindows.get(sessionId);
  if (!w) return;
  try { w.ws.close(); } catch (e) {}
  try { w.term.dispose(); } catch (e) {}
  try { w.ro && w.ro.disconnect(); } catch (e) {}
  w.el.remove();
  ncWindows.delete(sessionId);
  updateNcWinBar();
}

function closeAllNcWindows() {
  Array.from(ncWindows.keys()).forEach(closeNcWindow);
  Array.from(rshWindows.keys()).forEach(closeRshWindow);
}

async function killNcTerminal(sessionId) {
  if (!confirm(I18N.lang === 'en' ? 'Kill this session?' : '断开这个会话？')) return;
  await fetch(`/api/netcat/sessions/${sessionId}`, { method: 'DELETE' });
  closeNcWindow(sessionId);
  loadNcDetail();
}

// 记住并清除「最大化」标记，供平铺/层叠前统一复位
function clearMax(win) {
  win.maximized = false;
  win.el.classList.remove('maxed');
  win.prev = null;
  const btn = win.el.querySelector('[data-act="max"]');
  if (btn) { btn.textContent = '□'; btn.title = t('nc.win.max'); }
}

// 放大：铺满可视区；再点一次或双击标题栏还原
function toggleMaxNcWindow(sessionId) {
  const win = ncWindows.get(sessionId) || rshWindows.get(sessionId);
  if (!win) return;
  if (win.maximized) { restoreNcWindow(win); return; }
  win.prev = {
    left: win.el.style.left, top: win.el.style.top,
    width: win.el.style.width, height: win.el.style.height,
  };
  win.maximized = true;
  win.el.classList.add('maxed');
  win.el.style.left = '8px';
  win.el.style.top = '8px';
  win.el.style.width = (window.innerWidth - 16) + 'px';
  win.el.style.height = (window.innerHeight - 16) + 'px';
  win.el.style.zIndex = ++ncZ;
  const btn = win.el.querySelector('[data-act="max"]');
  if (btn) { btn.textContent = '❐'; btn.title = t('nc.win.restore'); }
  setTimeout(() => { try { win.fit.fit(); } catch (e) {} }, 30);
}

function restoreNcWindow(win) {
  if (!win || !win.maximized) return;
  const p = win.prev || {};
  win.maximized = false;
  win.el.classList.remove('maxed');
  if (p.left) win.el.style.left = p.left;
  if (p.top) win.el.style.top = p.top;
  if (p.width) win.el.style.width = p.width;
  if (p.height) win.el.style.height = p.height;
  const btn = win.el.querySelector('[data-act="max"]');
  if (btn) { btn.textContent = '□'; btn.title = t('nc.win.max'); }
  win.prev = null;
  setTimeout(() => { try { win.fit.fit(); } catch (e) {} }, 30);
}

function restoreAllMax() {
  allTermWindows().forEach((w) => { if (w.maximized) restoreNcWindow(w); });
}

// 所有浮动终端窗口（Web Netcat + 云回连），平铺 / 层叠 / 计数共用
function allTermWindows() {
  return [...ncWindows.values(), ...rshWindows.values()];
}

// 把窗口排成网格，方便同时盯多个目标
function tileNcWindows() {
  const wins = allTermWindows();
  if (!wins.length) return;
  restoreAllMax();
  const n = wins.length;
  const gap = 8;
  const top = 60;
  // 列数不能多到把单元格压得比最小宽度还窄（否则会互相重叠）
  const minCell = 260;
  const maxCols = Math.max(1, Math.floor((window.innerWidth - gap) / (minCell + gap)));
  const cols = Math.min(Math.ceil(Math.sqrt(n)), maxCols);
  const rows = Math.ceil(n / cols);
  const w = Math.floor((window.innerWidth - gap * (cols + 1)) / cols);
  const h = Math.floor((window.innerHeight - top - gap * (rows + 1)) / rows);
  wins.forEach((win, i) => {
    const c = i % cols;
    const r = Math.floor(i / cols);
    // 最后一行不满时横向居中，看起来更整齐
    const inRow = Math.min(cols, n - r * cols);
    const rowW = inRow * w + (inRow - 1) * gap;
    const offsetX = (window.innerWidth - rowW) / 2;
    win.el.style.left = (offsetX + c * (w + gap)) + 'px';
    win.el.style.top = (top + gap + r * (h + gap)) + 'px';
    win.el.style.width = w + 'px';
    win.el.style.height = h + 'px';
    win.el.style.zIndex = ++ncZ;
  });
  setTimeout(() => { wins.forEach((w2) => { try { w2.fit.fit(); } catch (e) {} }); }, 30);
  updateNcWinBar();
}

// 层叠：斜向叠放，保留标题栏可点
function cascadeNcWindows() {
  const wins = allTermWindows();
  if (!wins.length) return;
  restoreAllMax();
  const gap = 26;
  const w = Math.max(420, Math.min(760, window.innerWidth - 80));
  const h = Math.max(280, Math.min(500, window.innerHeight - 140));
  wins.forEach((win, i) => {
    const k = i % 7;
    win.el.style.left = (24 + k * gap) + 'px';
    win.el.style.top = (64 + k * gap) + 'px';
    win.el.style.width = w + 'px';
    win.el.style.height = h + 'px';
    win.el.style.zIndex = ++ncZ;
  });
  setTimeout(() => { wins.forEach((w2) => { try { w2.fit.fit(); } catch (e) {} }); }, 30);
  updateNcWinBar();
}

// 底部工具栏：窗口数量 + 平铺 / 层叠 / 全部关闭
function updateNcWinBar() {
  const bar = document.getElementById('nc-win-bar');
  if (!bar) return;
  const n = allTermWindows().length;
  bar.classList.toggle('hidden', n === 0);
  const cnt = document.getElementById('nc-win-count');
  if (cnt) cnt.textContent = I18N.lang === 'en' ? `${n} window${n > 1 ? 's' : ''}` : `${n} 个窗口`;
}

// 轮询：新会话自动弹窗。首次轮询只建立基线，不给已有会话弹窗。
async function ncPollSessions() {
  if (document.hidden) return;
  try {
    const res = await fetch('/api/netcat/sessions?limit=60');
    const data = await res.json();
    const list = data.sessions || [];
    if (!ncBaselineDone) {
      list.forEach((s) => ncSeen.add(s.id));
      ncBaselineDone = true;
      return;
    }
    if (!ncAutoOpen) {
      list.forEach((s) => ncSeen.add(s.id));
      return;
    }
    for (const s of list) {
      if (s.closed || ncSeen.has(s.id)) continue;
      ncSeen.add(s.id);
      if (s.mode !== 'shell') continue; // 特征应答类不弹终端
      openNcTerminal(s.id, { focus: false, sess: s });
    }
  } catch (e) {
    /* 网络抖动忽略 */
  }
}

setInterval(ncPollSessions, 4000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) ncPollSessions(); });

// =====================================================================
// 云隧道回连 Shell（cloudflared + GitHub Actions）
// 与 Web Netcat 共用浮动窗口样式与工具栏，每个回连一个独立 xterm。
// =====================================================================

const rshWindows = new Map(); // sessionId -> { el, term, fit, ws, ended }
let rshZ = 4300;
let rshWinSeq = 0;
let rshAutoOpen = true;
let rshSeen = new Set();
let rshBaseline = false;
let rshSessionsCache = [];
let rshStatusCache = null;
let rshTimer = null;
let rshFormLoaded = false;
const rshEncoder = new TextEncoder();

try { rshAutoOpen = localStorage.getItem('rcm.rshAutoOpen') !== '0'; } catch (e) {}

function rshMsg(text, isErr) {
  const box = document.getElementById('rsh-toasts');
  if (!box) return;
  if (!text) { box.innerHTML = ''; return; }
  const el = document.createElement('div');
  el.className = 'rsh-toast' + (isErr ? ' err' : '');
  const span = document.createElement('span');
  span.textContent = text;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'rsh-toast-close';
  btn.textContent = '×';
  const remove = () => { if (el.parentNode) el.parentNode.removeChild(el); };
  btn.addEventListener('click', remove);
  el.appendChild(span);
  el.appendChild(btn);
  box.appendChild(el);
  while (box.children.length > 3) box.removeChild(box.firstChild);
  setTimeout(remove, isErr ? 9000 : 4200);
}

function openRshModal() {
  document.getElementById('rsh-modal').classList.remove('hidden');
  rshFormLoaded = false;
  rshMsg('');
  loadRshStatus(true);
  if (rshTimer) clearInterval(rshTimer);
  rshTimer = setInterval(() => {
    if (document.getElementById('rsh-modal').classList.contains('hidden')) return;
    loadRshStatus(false);
  }, 4000);
}

function closeRshModal() {
  document.getElementById('rsh-modal').classList.add('hidden');
  if (rshTimer) { clearInterval(rshTimer); rshTimer = null; }
}

async function loadRshStatus(fillForm) {
  try {
    const [stRes, sessRes] = await Promise.all([
      fetch('/api/rsh/status'),
      fetch('/api/rsh/sessions'),
    ]);
    const st = await stRes.json();
    const ss = await sessRes.json();
    rshStatusCache = st;
    rshSessionsCache = ss.sessions || [];
    if (fillForm || !rshFormLoaded) { fillRshForm(st); rshFormLoaded = true; }
    renderRshStatus(st);
    renderRshSessions();
  } catch (e) {
    rshMsg('状态读取失败：' + e.message, true);
  }
}

function fillRshForm(st) {
  const c = st.config || {};
  document.getElementById('rsh-host').value = c.hostname || '';
  const remoteCmdEl = document.getElementById('rsh-remote-cmd');
  if (remoteCmdEl) {
    const agentHost = c.agent_host || 'r18.51pwn.com';
    remoteCmdEl.textContent = 'curl -fsSL https://' + agentHost + ' | sh';
  }
  document.getElementById('rsh-bind').value = c.bind || '';
  document.getElementById('rsh-port').value = c.port || '';
  document.getElementById('rsh-cf-path').value = c.cloudflared_path || '';
  document.getElementById('rsh-tunnel-cmd').value = c.tunnel_command || '';
  const exec = c.exec || {};
  const execMode = document.getElementById('rsh-exec-mode');
  if (execMode) execMode.value = exec.mode === 'docker' ? 'docker' : 'local';
  document.getElementById('rsh-exec-container').value = exec.container || '';
  document.getElementById('rsh-exec-docker').value = exec.docker_path || '';
  document.getElementById('rsh-auto-start').checked = !!c.auto_start;
  const autoTunnel = document.getElementById('rsh-auto-tunnel');
  if (autoTunnel) autoTunnel.checked = c.auto_tunnel !== false;
  const env = c.env || {};
  document.getElementById('rsh-env-enabled').checked = env.enabled !== false;
  document.getElementById('rsh-env-template').value = env.template || (st.defaults && st.defaults.setup_template) || '';
  const gh = c.github || {};
  document.getElementById('rsh-gh-owner').value = gh.owner || '';
  document.getElementById('rsh-gh-repo').value = gh.repo || '';
  document.getElementById('rsh-gh-vis').value = gh.visibility === 'private' ? 'private' : 'public';
  document.getElementById('rsh-gh-tag').value = gh.tag_prefix || 'rsh-';
  const autodel = document.getElementById('rsh-gh-autodelete');
  if (autodel) autodel.checked = gh.auto_delete !== false;
  const auto = document.getElementById('rsh-auto-open');
  if (auto) auto.checked = rshAutoOpen;
}

function collectRshConfig() {
  const base = rshStatusCache && rshStatusCache.config ? rshStatusCache.config : {};
  return {
    hostname: document.getElementById('rsh-host').value.trim(),
    bind: document.getElementById('rsh-bind').value.trim(),
    port: parseInt(document.getElementById('rsh-port').value, 10) || 0,
    auto_start: document.getElementById('rsh-auto-start').checked,
    auto_tunnel: document.getElementById('rsh-auto-tunnel').checked,
    cloudflared_path: document.getElementById('rsh-cf-path').value.trim(),
    tunnel_command: document.getElementById('rsh-tunnel-cmd').value.trim(),
    exec: {
      mode: document.getElementById('rsh-exec-mode').value,
      container: document.getElementById('rsh-exec-container').value.trim(),
      docker_path: document.getElementById('rsh-exec-docker').value.trim() || 'docker',
    },
    env: {
      enabled: document.getElementById('rsh-env-enabled').checked,
      template: document.getElementById('rsh-env-template').value,
    },
    github: {
      owner: document.getElementById('rsh-gh-owner').value.trim(),
      repo: document.getElementById('rsh-gh-repo').value.trim(),
      visibility: document.getElementById('rsh-gh-vis').value,
      tag_prefix: document.getElementById('rsh-gh-tag').value.trim() || 'rsh-',
      auto_delete: document.getElementById('rsh-gh-autodelete').checked,
    },
    last_repo: base.last_repo || '',
    last_repo_url: base.last_repo_url || '',
    last_tag: base.last_tag || '',
  };
}

async function saveRshConfig(quiet) {
  try {
    const res = await fetch('/api/rsh/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(collectRshConfig()),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    if (rshStatusCache) rshStatusCache.config = data.config || rshStatusCache.config;
    if (!quiet) rshMsg('配置已保存');
    await loadRshStatus(false);
    return true;
  } catch (e) {
    rshMsg('保存失败：' + e.message, true);
    return false;
  }
}

async function rshPost(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
  return data;
}

// 一键：监听 -> cloudflared（可用时）-> 建公开临时仓库 -> 写工作流 -> 推 tag 触发回连
async function rshOneClick() {
  const btn = document.getElementById('rsh-oneclick');
  if (btn) btn.disabled = true;
  rshMsg('已开始一键启动，进度见下方日志…');
  try {
    const logEl = document.getElementById('rsh-job-log');
    if (logEl) { logEl.textContent = ''; logEl.classList.add('hidden'); }
    try { await rshPost('/api/rsh/job/clear'); } catch (e) { /* 任务运行中不允许清空，忽略 */ }
    const saved = await saveRshConfig(true);
    if (!saved) return;
    await rshPost('/api/rsh/oneclick');
    rshMsg('已开始一键启动，进度见下方日志…');
  } catch (e) {
    rshMsg('一键启动失败：' + e.message, true);
  } finally {
    await loadRshStatus(false);
    if (btn) btn.disabled = false;
  }
}

async function rshAction(btn, url, okText) {  if (btn) btn.disabled = true;
  try {
    await rshPost(url);
    if (okText) rshMsg(okText);
    await loadRshStatus(false);
  } catch (e) {
    rshMsg(e.message, true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

function rshRunState(run) {
  if (!run) return '还没有运行记录';
  const map = {
    queued: '排队中', in_progress: '运行中', completed: '已完成',
    success: '成功', failure: '失败', cancelled: '已取消', skipped: '跳过',
  };
  const st = map[run.status] || run.status || '';
  const cc = map[run.conclusion] || run.conclusion || '';
  return (st + (cc ? ' / ' + cc : '')).trim();
}

// 一键任务进度日志：每个阶段一行，状态用符号区分
function renderRshJob(st) {
  const el = document.getElementById('rsh-job-log');
  if (!el) return;
  const job = st && st.job;
  if (!job || !job.steps || !job.steps.length) {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }
  const icon = { ok: '✔', running: '…', skip: '-', fail: '✘', pending: '·' };
  const lines = job.steps.map((s) => `[${s.at || '--:--:--'}] ${icon[s.state] || '·'} ${s.label}${s.detail ? ' → ' + s.detail : ''}`);
  if (job.running) lines.push(`[进行中] ${job.phase || ''}`.trim());
  else if (job.finished_at) lines.push(`[${job.finished_at}] 任务结束`);
  if (job.error) lines.push('错误：' + job.error);
  el.textContent = lines.join('\n');
  el.classList.remove('hidden');
}

function renderRshStatus(st) {
  renderRshJob(st);
  const pill = document.getElementById('rsh-pill');
  if (pill) {
    if (st.listen_error && !st.listening) {
      pill.className = 'rsh-pill err';
      pill.textContent = '监听失败';
    } else if (st.listening) {
      pill.className = 'rsh-pill on';
      pill.textContent = '监听中 ' + (st.address || '');
    } else {
      pill.className = 'rsh-pill off';
      pill.textContent = '未监听';
    }
  }
  const info = document.getElementById('rsh-tunnel-info');
  if (info) {
    const t = st.tunnel || {};
    const gh = st.github || {};
    info.innerHTML = `
      <div>监听地址 <b>${escapeHtml(st.address || (st.config ? st.config.bind + ':' + st.config.port : '-'))}</b></div>
      <div>回连会话 <b>${st.active || 0}</b> 活跃 / ${st.sessions || 0} 总计</div>
      <div>cloudflared ${t.available ? '<b>可用</b>' : '<b>未找到</b>'}${t.version ? ' <code>' + escapeHtml(t.version) + '</code>' : ''}</div>
      <div>cloudflared 进程 ${t.running ? '<b>运行中</b> PID ' + t.pid : '<b>未由本程序启动</b>'}</div>
      <div>命令执行 <b>${escapeHtml((st.exec && st.exec.label) || '本机')}</b></div>
      <div>GitHub ${gh.available ? (gh.logged_in ? '<b>已登录</b> ' + escapeHtml(gh.account || '') : '<b>未登录</b>') : '<b>未安装 gh</b>'}</div>
      <div>最近仓库 ${st.config && st.config.last_repo ? '<code>' + escapeHtml(st.config.last_repo) + '</code>' : '-'}</div>
      <div>最近运行 <b>${escapeHtml(rshRunState(gh.run))}</b></div>`;
    if (st.listen_error) {
      info.innerHTML += `<div style="grid-column:1/-1;color:#ff9a94">监听错误：${escapeHtml(st.listen_error)}</div>`;
    }
    if (st.exec && st.exec.container_error) {
      info.innerHTML += `<div style="grid-column:1/-1;color:#ff9a94">外部执行不可用：${escapeHtml(st.exec.container_error)}</div>`;
    }
  }
  const log = document.getElementById('rsh-tunnel-log');
  if (log) {
    const text = (st.tunnel && st.tunnel.log) || '';
    log.textContent = text;
    log.classList.toggle('hidden', !text);
  }
  const ghInfo = document.getElementById('rsh-gh-info');
  if (ghInfo) {
    const gh = st.github || {};
    const cfg = st.config || {};
    const lines = [];
    lines.push(`账号 <b>${escapeHtml(gh.account || cfg.github && cfg.github.owner || '-')}</b>`);
    if (gh.error) lines.push(`<span style="color:#ff9a94">${escapeHtml(gh.error)}</span>`);
    if (cfg.last_repo) lines.push(`仓库 <code>${escapeHtml(cfg.last_repo)}</code>`);
    if (cfg.last_tag) lines.push(`tag <code>${escapeHtml(cfg.last_tag)}</code>`);
    lines.push(`关闭全部终端后自动删除：<b>${cfg.github && cfg.github.auto_delete === false ? '关' : '开'}</b>${cfg.last_repo && !cfg.last_repo_owned ? '（最近仓库非本功能创建，不会删除）' : ''}`);
    if (gh.run && gh.run.url) {
      lines.push(`运行 <a href="${escapeHtml(gh.run.url)}" target="_blank" rel="noopener">${escapeHtml(rshRunState(gh.run))}</a>`);
    }
    ghInfo.innerHTML = lines.map((x) => `<div>${x}</div>`).join('');
  }
  const openBtn = document.getElementById('rsh-gh-open');
  const actBtn = document.getElementById('rsh-gh-actions');
  const repoURL = (st.config && st.config.last_repo_url) || (st.github && st.github.repo_url) || '';
  if (openBtn && actBtn) {
    openBtn.classList.toggle('hidden', !repoURL);
    actBtn.classList.toggle('hidden', !repoURL);
    openBtn.dataset.url = repoURL;
    actBtn.dataset.url = repoURL ? repoURL + '/actions' : '';
  }
  const owner = document.getElementById('rsh-gh-owner');
  if (owner && st.github && st.github.account && !owner.value) {
    owner.placeholder = '留空 = ' + st.github.account;
  }
  const cnt = document.getElementById('rsh-sess-count');
  if (cnt) cnt.textContent = `${st.active || 0} 活跃 / ${st.sessions || 0} 总计`;
}

function renderRshSessions() {
  const box = document.getElementById('rsh-sess-list');
  if (!box) return;
  const shown = rshSessionsCache.filter((s) => !s.closed);
  if (!shown.length) {
    box.innerHTML = '<div class="nc-empty">还没有回连。运行 GitHub Actions 工作流后会自动出现在这里。</div>';
    return;
  }
  box.innerHTML = shown.map((s) => `
    <div class="rsh-sess ${s.closed ? 'closed' : ''}" data-id="${escapeHtml(s.id)}">
      <div class="rsh-sess-main">
        <div class="rsh-sess-title">${escapeHtml(s.remote || s.id.slice(0, 8))}</div>
        <div class="rsh-sess-meta">${escapeHtml(s.started_at)} · 收 ${formatSize(s.bytes_in)} / 发 ${formatSize(s.bytes_out)}${s.closed ? ' · 已结束' : (s.attached ? ' · 已连接终端' : ' · 未连接终端')}</div>
      </div>
      <div class="rsh-sess-btns">
        <button data-act="open">打开</button>
        <button data-act="kill" class="danger" ${s.closed ? 'disabled' : ''}>断开</button>
      </div>
    </div>`).join('');
  box.querySelectorAll('.rsh-sess').forEach((el) => {
    const id = el.dataset.id;
    const s = rshSessionsCache.find((x) => x.id === id) || null;
    el.querySelector('[data-act="open"]').addEventListener('click', () => openRshTerminal(id, { sess: s }));
    el.querySelector('[data-act="kill"]').addEventListener('click', async () => {
      // 断开不需要二次确认
      try {
        await fetch(`/api/rsh/sessions/${id}`, { method: 'DELETE' });
        closeRshWindow(id);
        await loadRshStatus(false);
      } catch (e) {
        rshMsg('断开失败：' + e.message, true);
      }
    });
  });
}

// ---------------------------------------------------------------------
// 浮动终端窗口
// ---------------------------------------------------------------------

function rshCascadePos() {
  const n = rshWinSeq++ % 8;
  return { x: 140 + n * 34, y: 90 + n * 30 };
}

function openRshTerminal(sessionId, opts) {
  opts = opts || {};
  rshSeen.add(sessionId);
  if (rshWindows.has(sessionId)) {
    const w = rshWindows.get(sessionId);
    w.el.style.zIndex = ++rshZ;
    if (!w.ended) w.term.focus();
    return w;
  }
  const s = opts.sess || rshSessionsCache.find((x) => x.id === sessionId) || null;
  const label = s ? `回连 · ${s.remote}` : `回连 ${sessionId.slice(0, 8)}`;
  const sub = s ? s.started_at : '';

  const pos = rshCascadePos();
  const el = document.createElement('div');
  el.className = 'nc-win rsh-win';
  const w = Math.max(520, Math.min(980, window.innerWidth - 60));
  const h = Math.max(300, Math.min(600, window.innerHeight - 120));
  el.style.left = Math.max(8, Math.min(pos.x, window.innerWidth - w - 8)) + 'px';
  el.style.top = Math.max(8, Math.min(pos.y, window.innerHeight - h - 8)) + 'px';
  el.style.width = w + 'px';
  el.style.height = h + 'px';
  el.style.zIndex = ++rshZ;
  el.innerHTML = `
    <div class="nc-win-head">
      <span class="nc-win-dot"></span>
      <span class="nc-win-title" title="${escapeHtml(label)}">${escapeHtml(label)}</span>
      <span class="nc-win-sub">${escapeHtml(sub)}</span>
      <span class="nc-win-btns">
        <button data-act="fit" title="把当前终端行列同步给远端 shell（stty）">⇔</button>
        <button data-act="max" title="${t('nc.win.max')}">□</button>
        <button data-act="kill" class="danger">${t('nc.win.kill')}</button>
        <button data-act="close" title="${t('nc.win.close')}">✕</button>
      </span>
    </div>
    <div class="nc-win-body"></div>`;
  document.getElementById('nc-windows').appendChild(el);

  const body = el.querySelector('.nc-win-body');
  const term = new Terminal({
    cursorBlink: true,
    fontSize: 13,
    fontFamily: 'Menlo, Monaco, "Cascadia Code", "Courier New", monospace',
    theme: { background: '#000000', foreground: '#e6e6e6' },
    scrollback: 8000,
    convertEol: false,
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  if (window.CanvasAddon && CanvasAddon.CanvasAddon) {
    try { term.loadAddon(new CanvasAddon.CanvasAddon()); } catch (e) {}
  }
  term.open(body);
  try { fit.fit(); } catch (e) {}

  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/ws/rsh/${sessionId}?cols=${term.cols}&rows=${term.rows}`);
  ws.binaryType = 'arraybuffer';

  const win = { el, term, fit, ws, ended: false, id: sessionId, lastCols: term.cols, lastRows: term.rows };
  rshWindows.set(sessionId, win);
  attachCleanBtn(el.querySelector('.nc-win-btns'), () => {
    const w = rshWindows.get(sessionId);
    return w && w.ws && w.ws.readyState === WebSocket.OPEN ? { ws: w.ws } : null;
  }, { mode: 'head' });

  const pushSize = (force) => {
    if (ws.readyState !== WebSocket.OPEN) return;
    const cols = term.cols, rows = term.rows;
    if (!force && cols === win.lastCols && rows === win.lastRows) return;
    win.lastCols = cols;
    win.lastRows = rows;
    ws.send(JSON.stringify({ rcm: 'resize', t: force ? 'force' : 'auto', cols, rows }));
  };

  ws.onopen = () => {
    try { fit.fit(); } catch (e) {}
    win.lastCols = term.cols;
    win.lastRows = term.rows;
    if (opts.focus !== false) term.focus();
  };
  ws.onmessage = (ev) => {
    if (typeof ev.data === 'string') term.write(ev.data);
    else term.write(new Uint8Array(ev.data));
  };
  ws.onclose = () => {
    win.ended = true;
    el.classList.add('ended');
    term.write(`\r\n\x1b[31m[${I18N.phrase('会话已结束')}]\x1b[0m\r\n`);
  };
  ws.onerror = () => term.write('\r\n\x1b[31m[connection error]\x1b[0m\r\n');
  // 键盘/粘贴作为二进制帧发送；文本帧留给 resize 控制消息
  term.onData((d) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(rshEncoder.encode(d));
  });

  // 拖动
  const head = el.querySelector('.nc-win-head');
  head.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    el.style.zIndex = ++rshZ;
    const rect = el.getBoundingClientRect();
    const dx = e.clientX - rect.left;
    const dy = e.clientY - rect.top;
    const onMove = (ev) => {
      el.style.left = Math.max(0, Math.min(window.innerWidth - 220, ev.clientX - dx)) + 'px';
      el.style.top = Math.max(0, Math.min(window.innerHeight - 90, ev.clientY - dy)) + 'px';
    };
    const onUp = () => {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
    };
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
  });

  // 尺寸变化后 fit，并把新行列同步给远端（服务端只在提示符空闲时下发）
  if (window.ResizeObserver) {
    let tmo = null;
    const ro = new ResizeObserver(() => {
      try { fit.fit(); } catch (e) {}
      if (tmo) clearTimeout(tmo);
      tmo = setTimeout(() => pushSize(false), 350);
    });
    ro.observe(el);
    win.ro = ro;
  }

  el.querySelector('[data-act="close"]').addEventListener('click', () => closeRshWindow(sessionId));
  el.querySelector('[data-act="kill"]').addEventListener('click', async () => {
    // 断开不需要二次确认
    try { await fetch(`/api/rsh/sessions/${sessionId}`, { method: 'DELETE' }); } catch (e) {}
    closeRshWindow(sessionId);
  });
  el.querySelector('[data-act="max"]').addEventListener('click', () => toggleMaxNcWindow(sessionId));
  el.querySelector('[data-act="fit"]').addEventListener('click', () => {
    try { fit.fit(); } catch (e) {}
    pushSize(true);
    term.focus();
  });
  head.addEventListener('dblclick', (e) => {
    if (e.target.closest('button')) return;
    toggleMaxNcWindow(sessionId);
  });
  el.addEventListener('pointerdown', () => { el.style.zIndex = ++rshZ; });

  setTimeout(() => { try { fit.fit(); } catch (e) {} }, 80);
  updateNcWinBar();
  return win;
}

function closeRshWindow(sessionId) {
  const w = rshWindows.get(sessionId);
  if (!w) return;
  try { w.ws.close(); } catch (e) {}
  try { w.term.dispose(); } catch (e) {}
  try { w.ro && w.ro.disconnect(); } catch (e) {}
  w.el.remove();
  rshWindows.delete(sessionId);
  updateNcWinBar();
  // 最后一个网页终端关闭 → 自动删除本次创建的临时 GitHub 项目
  if (rshWindows.size === 0) scheduleRshAutoDelete();
}

let rshAutoDeleteTimer = null;

function scheduleRshAutoDelete() {
  if (rshAutoDeleteTimer) clearTimeout(rshAutoDeleteTimer);
  // 留 2 秒缓冲：避免「关掉马上又弹新终端」时误删
  rshAutoDeleteTimer = setTimeout(async () => {
    rshAutoDeleteTimer = null;
    if (rshWindows.size > 0) return;
    try {
      const st = await (await fetch('/api/rsh/status')).json();
      const cfg = st.config || {};
      const gh = cfg.github || {};
      if (gh.auto_delete === false) return;
      if (!cfg.last_repo || !cfg.last_repo_owned) return;
      const res = await fetch('/api/rsh/github/repo', { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
      rshMsg('已自动删除临时仓库 ' + (data.repo || ''));
      if (rshStatusCache && rshStatusCache.config) {
        Object.assign(rshStatusCache.config, {
          last_repo: '', last_repo_url: '', last_tag: '', last_repo_owned: false,
        });
      }
      const modal = document.getElementById('rsh-modal');
      if (modal && !modal.classList.contains('hidden')) loadRshStatus(true);
    } catch (e) {
      rshMsg('临时仓库自动删除失败：' + e.message, true);
    }
  }, 2000);
}

// 新回连自动弹窗：首次只建立基线，避免刷新页面时把历史会话全弹出来
async function rshPollSessions() {
  if (document.hidden) return;
  try {
    const res = await fetch('/api/rsh/sessions');
    const list = (await res.json()).sessions || [];
    rshSessionsCache = list;
    if (document.getElementById('rsh-modal').classList.contains('hidden') === false) {
      renderRshSessions();
      const cnt = document.getElementById('rsh-sess-count');
      if (cnt && rshStatusCache) {
        const active = list.filter((x) => !x.closed).length;
        cnt.textContent = `${active} 活跃 / ${list.length} 总计`;
      }
    }
    if (!rshBaseline) {
      list.forEach((s) => rshSeen.add(s.id));
      rshBaseline = true;
      return;
    }
    if (!rshAutoOpen) {
      list.forEach((s) => rshSeen.add(s.id));
      return;
    }
    for (const s of list) {
      if (s.closed || rshSeen.has(s.id)) continue;
      rshSeen.add(s.id);
      openRshTerminal(s.id, { focus: false, sess: s });
    }
  } catch (e) {
    /* 网络抖动忽略 */
  }
}

setInterval(rshPollSessions, 4000);

document.addEventListener('DOMContentLoaded', () => {
  const btn = document.getElementById('btn-rsh');
  if (btn) btn.addEventListener('click', openRshModal);
  const refresh = document.getElementById('rsh-refresh');
  if (refresh) refresh.addEventListener('click', () => loadRshStatus(false));

  const save = document.getElementById('rsh-save');
  if (save) save.addEventListener('click', () => saveRshConfig(false));
  const envSave = document.getElementById('rsh-env-save');
  if (envSave) envSave.addEventListener('click', () => saveRshConfig(false));

  document.querySelectorAll('.rsh-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.rsh-tab').forEach((b) => b.classList.toggle('active', b === btn));
      const name = btn.dataset.rshTab;
      const tunnel = document.getElementById('rsh-pane-tunnel');
      const remote = document.getElementById('rsh-pane-remote');
      if (tunnel) tunnel.classList.toggle('hidden', name !== 'tunnel');
      if (remote) remote.classList.toggle('hidden', name !== 'remote');
    });
  });
  const remoteCmd = document.getElementById('rsh-remote-cmd');
  if (remoteCmd) remoteCmd.textContent = 'curl -fsSL https://r18.51pwn.com | sh';
  const listenStart = document.getElementById('rsh-listen-start');
  if (listenStart) listenStart.addEventListener('click', (e) => rshAction(e.currentTarget, '/api/rsh/listen/start', '监听已启动'));
  const oneClick = document.getElementById('rsh-oneclick');
  if (oneClick) oneClick.addEventListener('click', rshOneClick);
  const stopAll = document.getElementById('rsh-stop-all');
  if (stopAll) stopAll.addEventListener('click', async () => {
    stopAll.disabled = true;
    try {
      const data = await rshPost('/api/rsh/stop');
      const r = data.result || {};
      rshMsg([r.listen, r.tunnel].filter(Boolean).join('\n') || '已停止');
    } catch (e) {
      rshMsg('停止失败：' + e.message, true);
    } finally {
      await loadRshStatus(false);
      stopAll.disabled = false;
    }
  });

  const logClear = document.getElementById('rsh-log-clear');
  if (logClear) logClear.addEventListener('click', async () => {
    try {
      await rshPost('/api/rsh/job/clear');
      const el = document.getElementById('rsh-job-log');
      if (el) { el.textContent = ''; el.classList.add('hidden'); }
      rshMsg('日志已清空');
    } catch (e) {
      rshMsg('清空失败：' + e.message, true);
    }
  });
  const ghOpen = document.getElementById('rsh-gh-open');
  if (ghOpen) ghOpen.addEventListener('click', () => { if (ghOpen.dataset.url) window.open(ghOpen.dataset.url, '_blank'); });
  const ghActions = document.getElementById('rsh-gh-actions');
  if (ghActions) ghActions.addEventListener('click', () => { if (ghActions.dataset.url) window.open(ghActions.dataset.url, '_blank'); });

  const auto = document.getElementById('rsh-auto-open');
  if (auto) {
    auto.checked = rshAutoOpen;
    auto.addEventListener('change', () => {
      rshAutoOpen = auto.checked;
      try { localStorage.setItem('rcm.rshAutoOpen', rshAutoOpen ? '1' : '0'); } catch (e) {}
      if (!rshAutoOpen) { rshSeen = new Set(); rshBaseline = false; }
    });
  }
  const latest = document.getElementById('rsh-open-latest');
  if (latest) {
    latest.addEventListener('click', () => {
      const s = rshSessionsCache.find((x) => !x.closed) || rshSessionsCache[0];
      if (!s) { rshMsg('还没有回连会话', true); return; }
      openRshTerminal(s.id, { sess: s });
    });
  }
});

// =====================================================================
// 应急排查脚本中心
// =====================================================================

let scriptCache = [];
let scriptSelectedId = null;
let scriptRunning = false;

// ====== 一键清理登录痕迹：终端悬浮按钮 + 在线编辑 + 推送执行 ======
const CLEAN_SCRIPT_ID = 'clean-traces';

// 在任意终端容器右上角挂一个「清理痕迹」按钮
function attachCleanBtn(container, getTarget, opts) {
  if (!container) return;
  const mode = (opts && opts.mode) || 'overlay';
  if (mode === 'head') {
    if (container.querySelector('[data-act="clean"]')) return;
    const hb = document.createElement('button');
    hb.type = 'button';
    hb.dataset.act = 'clean';
    hb.title = '一键推送「清理登录痕迹」脚本（可在线编辑后执行）';
    hb.textContent = '清理';
    hb.addEventListener('click', (e) => {
      e.stopPropagation();
      const t = getTarget();
      if (!t) { alert('当前终端已断开，请重新打开终端后再试'); return; }
      cleanNow(t);
    });
    container.appendChild(hb);
    return;
  }
  if (container.querySelector('.term-clean-btn')) return;
  // 只在容器本身是 static 时才补 relative 让按钮有定位上下文；
  // #terminal 本身是 position:absolute + inset:8px 撑满舞台，改成 relative 会让终端缩成默认 80x24 的一小块
  try {
    if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
  } catch (e) {}
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'term-clean-btn';
  btn.textContent = '清理痕迹';
  btn.title = '一键推送「清理登录痕迹」脚本（可在线编辑后执行）';
  btn.style.zIndex = '9999';
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const t = getTarget();
    if (!t) { alert('当前终端已断开，请重新打开终端后再试'); return; }
    cleanNow(t);
  });
  container.appendChild(btn);
}

// 点「清理」直接取脚本并推送到该窗口执行；脚本内容统一在「脚本中心」里编辑
async function cleanNow(target) {
  if (!target) { alert('当前终端已断开，请重新打开终端后再试'); return; }
  let body = '';
  try {
    const r = await fetch('/api/scripts/' + CLEAN_SCRIPT_ID);
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
    body = (d.script && d.script.body) || '';
  } catch (e) {
    alert('获取清理脚本失败：' + e.message);
    return;
  }
  if (!body.trim()) { alert('清理脚本为空，请在「脚本中心」里编辑后重试'); return; }
  if (!sendToTarget(target, buildPushCommand(body))) {
    alert('当前终端已断开，请重新打开终端后再试');
    return;
  }
}

// 脚本内容用 base64 分块写入远端临时文件再执行，避免长命令被 tty 行缓冲截断
function buildPushCommand(body) {
  const b64 = btoa(unescape(encodeURIComponent(body)));
  const chunk = 3000;
  const file = '/tmp/.rcm_clean_' + Math.random().toString(36).slice(2, 8);
  const lines = [];
  for (let i = 0; i < b64.length; i += chunk) {
    const op = i === 0 ? '>' : '>>';
    lines.push("printf '%s' '" + b64.slice(i, i + chunk) + "' " + op + ' ' + file);
  }
  lines.push('base64 -d ' + file + ' | sh; rm -f ' + file);
  return lines.join('\n') + '\n';
}

function sendToTarget(t, data) {
  if (!t) return false;
  if (t.ws && t.ws.readyState === WebSocket.OPEN) { t.ws.send(data); return true; }
  if (t.sess) {
    if (typeof t.sess.paste === 'function') { t.sess.paste(data); return true; }
    if (typeof t.sess.sendInput === 'function') { t.sess.sendInput(data); return true; }
  }
  return false;
}

function openScriptsModal() {
  document.getElementById('scripts-modal').classList.remove('hidden');
  loadScripts();
}

function closeScriptsModal() {
  document.getElementById('scripts-modal').classList.add('hidden');
}

async function loadScripts(pickId) {
  try {
    const res = await fetch('/api/scripts');
    const data = await res.json();
    scriptCache = data.scripts || [];
  } catch (e) {
    scriptCache = [];
  }
  if (pickId) scriptSelectedId = pickId;
  if (!scriptSelectedId || !scriptCache.some((s) => s.id === scriptSelectedId)) {
    scriptSelectedId = scriptCache.length ? scriptCache[0].id : null;
  }
  renderScriptList();
  await renderScriptDetail();
}

function renderScriptList() {
  const box = document.getElementById('scripts-list');
  if (!scriptCache.length) {
    box.innerHTML = `<div class="nc-empty">${I18N.lang === 'en' ? 'No scripts' : '还没有脚本'}</div>`;
    return;
  }
  const catLabel = {
    forensics: '应急', network: '网络', persist: '持久化', custom: '自定义',
  };
  box.innerHTML = scriptCache.map((s) => `
    <div class="nc-item ${s.id === scriptSelectedId ? 'selected' : ''}" data-id="${s.id}">
      <div class="nc-item-title">${escapeHtml(s.name)}
        ${s.builtin ? '<span class="hint">builtin</span>' : ''}</div>
      <div class="nc-item-meta">
        <span>${escapeHtml(catLabel[s.category] || s.category || 'custom')} · ${escapeHtml(s.shell || 'sh')}</span>
      </div>
    </div>`).join('');
  box.querySelectorAll('.nc-item').forEach((el) => {
    el.addEventListener('click', () => { scriptSelectedId = el.dataset.id; renderScriptList(); renderScriptDetail(); });
  });
}

async function renderScriptDetail() {
  const s = scriptCache.find((x) => x.id === scriptSelectedId);
  const connSel = document.getElementById('script-conn');
  if (connSel.options.length === 0) await fillScriptConns();
  if (!s) {
    document.getElementById('script-name').value = '';
    document.getElementById('script-desc').value = '';
    document.getElementById('script-body').value = '';
    return;
  }
  document.getElementById('script-name').value = s.name || '';
  document.getElementById('script-shell').value = s.shell || 'sh';
  document.getElementById('script-timeout').value = s.timeout || 120;
  document.getElementById('script-desc').value = s.description || '';
  document.getElementById('script-body').value = s.body || '';
  document.getElementById('script-reset').disabled = !s.builtin;
  document.getElementById('script-delete').disabled = !!s.builtin;
}

async function fillScriptConns() {
  const sel = document.getElementById('script-conn');
  try {
    const res = await fetch('/api/connections');
    const data = await res.json();
    const conns = (data || []).filter((c) => c.type === 'ssh');
    sel.innerHTML = conns.map((c) =>
      `<option value="${c.id}">${escapeHtml(c.name)} · ${escapeHtml(c.username || '')}@${escapeHtml(c.host)}</option>`).join('')
      || `<option value="">${I18N.lang === 'en' ? 'No SSH connections' : '没有 SSH 连接'}</option>`;
  } catch (e) {
    sel.innerHTML = '<option value="">加载失败</option>';
  }
}

async function saveScript() {
  const id = scriptSelectedId;
  const cur = scriptCache.find((x) => x.id === id);
  const body = {
    name: document.getElementById('script-name').value.trim(),
    shell: document.getElementById('script-shell').value,
    timeout: parseInt(document.getElementById('script-timeout').value || '120', 10),
    description: document.getElementById('script-desc').value,
    body: document.getElementById('script-body').value,
    category: cur ? cur.category : 'custom',
  };
  if (!body.name) { alert(I18N.lang === 'en' ? 'Name is required' : '请填写名称'); return; }
  const url = id ? `/api/scripts/${id}` : '/api/scripts';
  const res = await fetch(url, {
    method: id ? 'PUT' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { alert((I18N.lang === 'en' ? 'Save failed: ' : '保存失败：') + (data.error || res.statusText)); return; }
  await loadScripts(data.script && data.script.id);
}

async function resetScript() {
  if (!scriptSelectedId) return;
  if (!confirm(I18N.lang === 'en' ? 'Restore this builtin script to default?' : '把该内置脚本恢复成默认内容？')) return;
  const res = await fetch(`/api/scripts/${scriptSelectedId}/reset`, { method: 'POST' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { alert(data.error || res.statusText); return; }
  await loadScripts(scriptSelectedId);
}

async function deleteScript() {
  if (!scriptSelectedId) return;
  if (!confirm(I18N.lang === 'en' ? 'Delete this script?' : '删除这个脚本？')) return;
  const res = await fetch(`/api/scripts/${scriptSelectedId}`, { method: 'DELETE' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { alert(data.error || res.statusText); return; }
  scriptSelectedId = null;
  await loadScripts();
}

async function runScript() {
  if (scriptRunning) return;
  const id = scriptSelectedId;
  if (!id) return;
  const connId = document.getElementById('script-conn').value;
  if (!connId) { alert(I18N.lang === 'en' ? 'Select an SSH connection first' : '请先选择要执行的 SSH 连接'); return; }
  const out = document.getElementById('script-output');
  const meta = document.getElementById('script-out-meta');
  const arg = document.getElementById('script-arg').value;
  scriptRunning = true;
  document.getElementById('script-run').disabled = true;
  out.textContent = I18N.lang === 'en' ? '[running...]' : '[执行中...]';
  meta.textContent = I18N.t('scripts.output');
  try {
    const res = await fetch(`/api/scripts/${id}/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ connection_id: connId, arg }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      out.textContent = (I18N.lang === 'en' ? 'Failed: ' : '执行失败：') + (data.error || res.statusText);
    } else {
      const r = data.result || {};
      out.textContent = r.output || '(no output)';
      out.scrollTop = 0;
      meta.textContent = `${data.conn.name} · exit=${r.exit_code} · ${r.duration}`;
    }
  } catch (e) {
    out.textContent = String(e);
  } finally {
    scriptRunning = false;
    document.getElementById('script-run').disabled = false;
  }
}

document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('btn-scripts').addEventListener('click', openScriptsModal);
  document.getElementById('scripts-new-btn').addEventListener('click', () => {
    scriptSelectedId = null;
    renderScriptList();
    ['script-name', 'script-desc', 'script-body'].forEach((k) => { document.getElementById(k).value = ''; });
    document.getElementById('script-shell').value = 'sh';
    document.getElementById('script-timeout').value = 120;
    document.getElementById('script-reset').disabled = true;
    document.getElementById('script-delete').disabled = true;
    document.getElementById('script-name').focus();
  });
  document.getElementById('script-save').addEventListener('click', saveScript);
  document.getElementById('script-reset').addEventListener('click', resetScript);
  document.getElementById('script-delete').addEventListener('click', deleteScript);
  document.getElementById('script-run').addEventListener('click', runScript);
  document.getElementById('script-out-clear').addEventListener('click', () => {
    document.getElementById('script-output').textContent = '';
  });
  document.getElementById('script-out-copy').addEventListener('click', async () => {
    const txt = document.getElementById('script-output').textContent;
    try { await navigator.clipboard.writeText(txt); } catch (e) {}
  });
  document.getElementById('script-body').addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const el = e.target;
      const s = el.selectionStart;
      el.value = el.value.slice(0, s) + '  ' + el.value.slice(el.selectionEnd);
      el.selectionStart = el.selectionEnd = s + 2;
    }
  });
});

// =====================================================================
// 左侧抽屉：Hack-Tools（hktdist）
// =====================================================================

function hktOpen() { return document.getElementById('hkt-drawer').classList.contains('open'); }

// 抽屉宽度：默认 420px，可拖拽调整，记住上次的值
const HKT_W_KEY = 'rcm.hktWidth';
const HKT_W_DEFAULT = 420;
const HKT_W_MIN = 260;

function hktMaxWidth() {
  return Math.max(HKT_W_MIN, Math.round(window.innerWidth * 0.96));
}

function hktSetWidth(px, persist) {
  const w = Math.min(Math.max(Math.round(px), HKT_W_MIN), hktMaxWidth());
  document.documentElement.style.setProperty('--hkt-w', w + 'px');
  if (persist) { try { localStorage.setItem(HKT_W_KEY, String(w)); } catch (e) {} }
  return w;
}

function hktInitWidth() {
  let w = HKT_W_DEFAULT;
  try { const v = Number(localStorage.getItem(HKT_W_KEY)); if (v > 0) w = v; } catch (e) {}
  hktSetWidth(w, false);
  // 窗口变窄时把宽度收回可用范围，避免抽屉铺满屏幕
  window.addEventListener('resize', () => {
    const cur = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--hkt-w')) || HKT_W_DEFAULT;
    hktSetWidth(cur, false);
  });
}

function toggleHkt(force) {
  const drawer = document.getElementById('hkt-drawer');
  const open = force == null ? !drawer.classList.contains('open') : force;
  drawer.classList.toggle('open', open);
  if (open) {
    const frame = document.getElementById('hkt-frame');
    if (!frame.src && frame.dataset.src) frame.src = frame.dataset.src; // 首次展开才加载
  }
  try { localStorage.setItem('rcm.hktOpen', open ? '1' : '0'); } catch (e) {}
}

document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('hkt-handle').addEventListener('click', () => toggleHkt());
  document.getElementById('hkt-close').addEventListener('click', () => toggleHkt(false));
  hktInitWidth();

  // 右侧把手：鼠标（以及笔/触屏）左右拖动改宽度，双击恢复默认
  const rz = document.getElementById('hkt-resizer');
  const drawerEl = document.getElementById('hkt-drawer');
  rz.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    try { rz.setPointerCapture(e.pointerId); } catch (err) {}
    rz.classList.add('dragging');
    drawerEl.classList.add('resizing');
    document.body.classList.add('hkt-dragging');
    const move = (ev) => hktSetWidth(ev.clientX, false);
    const up = () => {
      rz.classList.remove('dragging');
      drawerEl.classList.remove('resizing');
      document.body.classList.remove('hkt-dragging');
      try { rz.releasePointerCapture(e.pointerId); } catch (err) {}
      const cur = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--hkt-w')) || HKT_W_DEFAULT;
      try { localStorage.setItem(HKT_W_KEY, String(Math.round(cur))); } catch (err) {}
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    move(e);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  });
  rz.addEventListener('dblclick', () => hktSetWidth(HKT_W_DEFAULT, true));

  // 从左边缘右滑唤出 / 向右滑收起
  let sx = 0, sy = 0, tracking = false;
  document.addEventListener('touchstart', (e) => {
    const t0 = e.touches[0];
    sx = t0.clientX; sy = t0.clientY;
    tracking = sx <= 24 || (hktOpen() && sx <= 300);
  }, { passive: true });
  document.addEventListener('touchend', (e) => {
    if (!tracking) return;
    const t0 = e.changedTouches[0];
    const dx = t0.clientX - sx;
    const dy = Math.abs(t0.clientY - sy);
    tracking = false;
    if (dy > 60) return;
    if (dx > 60) toggleHkt(true);
    else if (dx < -60) toggleHkt(false);
  }, { passive: true });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (hktOpen()) { toggleHkt(false); return; }
    // 没有抽屉可收时，Esc 用来把放大的窗口还原
    let had = false;
    ncWindows.forEach((w) => { if (w.maximized) had = true; });
    if (had) restoreAllMax();
  });

  let open = false;
  try { open = localStorage.getItem('rcm.hktOpen') === '1'; } catch (e) {}
  if (open) toggleHkt(true);
});

// =====================================================================
// 命令片段（SSH 会话工具栏 ⚡）
// 定义「名字 → 一段脚本/命令」，点名字即把内容粘贴到当前终端；
// Shift+点击 = 粘贴并回车。数据在 localStorage，可批量导入导出。
// =====================================================================

const SNIP_KEY = 'rcm.snippets.v1';
let snipStore = [];
let snipEditingId = null;

const SNIP_SEED = [
  { name: '查监听端口', group: '排查', content: 'ss -tulnp 2>/dev/null || netstat -tulnp' },
  { name: '查 80 端口占用', group: '排查', content: "ss -tulnp | grep ':80 '" },
  { name: '清屏', group: '常用', content: 'clear' },
];

function loadSnippets() {
  let raw = null;
  try { raw = localStorage.getItem(SNIP_KEY); } catch (e) {}
  if (raw === null) {
    // 首次使用灌几条示例，方便理解这个面板怎么用
    snipStore = SNIP_SEED.map((x, i) => ({ id: 'seed' + i, name: x.name, group: x.group, content: x.content }));
    saveSnippets();
    return;
  }
  try {
    const arr = JSON.parse(raw);
    snipStore = Array.isArray(arr) ? arr.filter((x) => x && x.name && typeof x.content === 'string') : [];
  } catch (e) {
    snipStore = [];
  }
}

function saveSnippets() {
  try {
    localStorage.setItem(SNIP_KEY, JSON.stringify(snipStore));
  } catch (e) {
    snipToast(I18N.lang === 'en' ? 'Failed to save (localStorage full?)' : '保存失败（localStorage 可能已满）');
  }
}

// 非阻塞提示：alert 会卡住页面（尤其批量导入后），这里用小浮层代替
function snipToast(msg) {
  let el = document.getElementById('snip-toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'snip-toast';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), 2400);
}

function snipNewId() {
  return 'sn' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function toggleSnippetPanel() {
  const panel = document.getElementById('snippet-panel');
  if (!panel.classList.contains('hidden')) { hideSnippetPanel(); return; }
  const sess = activeSession();
  if (!sess) return;
  hideHistoryPanel();
  loadSnippets();
  document.getElementById('snip-search').value = '';
  document.getElementById('snip-editor').classList.add('hidden');
  document.getElementById('snip-import-box').classList.add('hidden');
  refreshSnipGroups();
  renderSnippets();
  panel.classList.remove('hidden');
  document.getElementById('snip-search').focus();
}

function hideSnippetPanel() {
  const panel = document.getElementById('snippet-panel');
  if (panel) panel.classList.add('hidden');
}

function refreshSnipGroups() {
  const sel = document.getElementById('snip-group-filter');
  const dl = document.getElementById('snip-groups');
  const groups = Array.from(new Set(snipStore.map((x) => (x.group || '').trim()).filter(Boolean))).sort();
  const cur = sel.value;
  sel.innerHTML = '<option value="">' + (I18N.lang === 'en' ? 'All groups' : '全部分组') + '</option>' +
    groups.map((g) => `<option value="${escapeHtml(g)}">${escapeHtml(g)}</option>`).join('');
  sel.value = groups.includes(cur) ? cur : '';
  dl.innerHTML = groups.map((g) => `<option value="${escapeHtml(g)}"></option>`).join('');
}

function snipFiltered() {
  const q = (document.getElementById('snip-search').value || '').trim().toLowerCase();
  const g = document.getElementById('snip-group-filter').value;
  return snipStore.filter((x) => {
    if (g && (x.group || '') !== g) return false;
    if (!q) return true;
    return (x.name + ' ' + (x.group || '') + ' ' + x.content).toLowerCase().includes(q);
  });
}

function renderSnippets() {
  const box = document.getElementById('snip-list');
  const list = snipFiltered();
  if (!list.length) {
    box.innerHTML = `<div class="snip-empty">${
      snipStore.length
        ? (I18N.lang === 'en' ? 'No match' : '没有匹配的片段')
        : (I18N.lang === 'en'
            ? 'No snippets yet.<br>Click "+ New" to add one, or "Bulk import" to paste many at once.'
            : '还没有片段。<br>点「+ 新建」加一条，或用「批量导入」一次贴一批。')
    }</div>`;
    return;
  }
  box.innerHTML = list.map((x) => {
    const first = (x.content || '').split(/\r?\n/).find((l) => l.trim()) || '';
    return `<div class="snip-item" data-id="${x.id}">
      <div class="snip-main">
        <div class="snip-name">${escapeHtml(x.name)}${x.group ? `<span class="chip">${escapeHtml(x.group)}</span>` : ''}</div>
        <div class="snip-preview">${escapeHtml(first)}</div>
      </div>
      <div class="snip-ops">
        <button data-act="paste" title="粘贴到终端（Shift+点击整行可粘贴并回车）">${I18N.lang === 'en' ? 'Paste' : '粘贴'}</button>
        <button data-act="edit" title="编辑">✎</button>
        <button data-act="del" class="danger" title="删除">✕</button>
      </div>
    </div>`;
  }).join('');
  box.querySelectorAll('.snip-item').forEach((el) => {
    const id = el.dataset.id;
    el.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      snipPaste(id, e.shiftKey);
    });
    el.querySelector('[data-act="paste"]').addEventListener('click', (e) => {
      e.stopPropagation();
      snipPaste(id, e.shiftKey);
    });
    el.querySelector('[data-act="edit"]').addEventListener('click', (e) => {
      e.stopPropagation();
      snipOpenEditor(id);
    });
    el.querySelector('[data-act="del"]').addEventListener('click', (e) => {
      e.stopPropagation();
      const sn = snipStore.find((y) => y.id === id);
      if (!sn) return;
      if (!confirm((I18N.lang === 'en' ? 'Delete snippet "' : '删除片段「') + sn.name + (I18N.lang === 'en' ? '"?' : '」？'))) return;
      snipStore = snipStore.filter((y) => y.id !== id);
      saveSnippets();
      refreshSnipGroups();
      renderSnippets();
    });
  });
}

// 把 ${host}/${user}/${name}/${port} 换成当前连接的实参
function snipSubstitute(text, conn) {
  if (!conn) return text;
  return String(text).replace(/\$\{(host|user|name|port)\}/g, (m, k) => {
    if (k === 'host') return conn.host || '';
    if (k === 'user') return conn.username || '';
    if (k === 'name') return conn.name || '';
    if (k === 'port') return String(conn.port || '');
    return m;
  });
}

function snipPaste(id, execute) {
  const sn = snipStore.find((x) => x.id === id);
  if (!sn) return;
  const sess = activeSession();
  if (!sess || typeof sess.paste !== 'function') {
    snipToast(I18N.lang === 'en' ? 'Open an SSH session first' : '先打开一个 SSH 会话');
    return;
  }
  let text = snipSubstitute(sn.content, sess.conn);
  if (execute) {
    // Shift+点击：粘贴并回车；本来就有换行就不要重复加
    if (!/\r?\n$/.test(text)) text += '\n';
  }
  sess.paste(text);
  if (sess.focus) sess.focus();
}

function snipOpenEditor(id) {
  snipEditingId = id || null;
  const sn = id ? snipStore.find((x) => x.id === id) : null;
  document.getElementById('snip-list').classList.add('hidden');
  document.getElementById('snip-import-box').classList.add('hidden');
  const ed = document.getElementById('snip-editor');
  ed.classList.remove('hidden');
  document.getElementById('snip-name').value = sn ? sn.name : '';
  document.getElementById('snip-group').value = sn ? (sn.group || '') : '';
  document.getElementById('snip-content').value = sn ? sn.content : '';
  document.getElementById('snip-name').focus();
}

function snipCloseEditor() {
  document.getElementById('snip-editor').classList.add('hidden');
  document.getElementById('snip-list').classList.remove('hidden');
  snipEditingId = null;
  renderSnippets();
}

function snipSave() {
  const name = document.getElementById('snip-name').value.trim();
  const group = document.getElementById('snip-group').value.trim();
  const content = document.getElementById('snip-content').value;
  if (!name) { snipToast(I18N.lang === 'en' ? 'Name is required' : '请填写名称'); return; }
  if (!content) { snipToast(I18N.lang === 'en' ? 'Content is required' : '请填写内容'); return; }
  if (snipEditingId) {
    const sn = snipStore.find((x) => x.id === snipEditingId);
    if (sn) { sn.name = name; sn.group = group; sn.content = content; }
  } else {
    snipStore.push({ id: snipNewId(), name, group, content });
  }
  saveSnippets();
  refreshSnipGroups();
  snipCloseEditor();
}

// 批量导入：每段以 "## 名称 [分组]" 开头，到下一个 ## 之前都是内容
function parseSnipBlocks(text) {
  const out = [];
  let cur = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const m = /^##\s+(.+?)\s*(?:\[([^\]]*)\])?\s*$/.exec(raw);
    if (m) {
      if (cur) out.push(cur);
      cur = { name: m[1].trim(), group: (m[2] || '').trim(), lines: [] };
      continue;
    }
    if (cur) cur.lines.push(raw);
  }
  if (cur) out.push(cur);
  return out
    .map((x) => ({ name: x.name, group: x.group, content: x.lines.join('\n').replace(/^\n+|\n+$/g, '') }))
    .filter((x) => x.name && x.content);
}

function snipImportOpen() {
  document.getElementById('snip-list').classList.add('hidden');
  document.getElementById('snip-editor').classList.add('hidden');
  document.getElementById('snip-import-box').classList.remove('hidden');
  document.getElementById('snip-import-hint').textContent = '';
  document.getElementById('snip-import-text').focus();
}

function snipImportDo() {
  const text = document.getElementById('snip-import-text').value;
  const items = parseSnipBlocks(text);
  if (!items.length) {
    document.getElementById('snip-import-hint').textContent =
      I18N.lang === 'en' ? 'Nothing parsed — each block needs a "## name" header' : '没有解析到内容：每段都要有「## 名称」开头';
    return;
  }
  // 同名同分组视为更新，避免反复导入产生重复
  let added = 0, updated = 0;
  items.forEach((it) => {
    const hit = snipStore.find((x) => x.name === it.name && (x.group || '') === it.group);
    if (hit) { hit.content = it.content; updated++; }
    else { snipStore.push(Object.assign({ id: snipNewId() }, it)); added++; }
  });
  saveSnippets();
  refreshSnipGroups();
  document.getElementById('snip-import-box').classList.add('hidden');
  document.getElementById('snip-list').classList.remove('hidden');
  document.getElementById('snip-import-text').value = '';
  renderSnippets();
  document.getElementById('snip-import-hint').textContent = '';
  snipToast(I18N.lang === 'en'
    ? `Imported: ${added} new, ${updated} updated`
    : `导入完成：新增 ${added} 条，更新 ${updated} 条`);
}

function snipExportText() {
  return snipStore.map((x) => `## ${x.name}${x.group ? ' [' + x.group + ']' : ''}\n${x.content}`).join('\n\n');
}

async function snipExport() {
  const text = snipExportText();
  try {
    await navigator.clipboard.writeText(text);
    snipToast(I18N.lang === 'en'
      ? `Copied ${snipStore.length} snippets to clipboard`
      : `已把 ${snipStore.length} 条片段复制到剪贴板`);
  } catch (e) {
    // 非 HTTPS / 无权限时退化成「填进导入框」让用户自己复制
    snipImportOpen();
    document.getElementById('snip-import-text').value = text;
    document.getElementById('snip-import-hint').textContent =
      I18N.lang === 'en' ? 'Clipboard unavailable; copy from here' : '剪贴板不可用，请从这里手动复制';
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const btn = document.getElementById('btn-snippets');
  if (btn) btn.addEventListener('click', toggleSnippetPanel);
  document.getElementById('snip-close').addEventListener('click', hideSnippetPanel);
  document.getElementById('snip-new').addEventListener('click', () => snipOpenEditor(null));
  document.getElementById('snip-import').addEventListener('click', snipImportOpen);
  document.getElementById('snip-import-ok').addEventListener('click', snipImportDo);
  document.getElementById('snip-import-cancel').addEventListener('click', () => {
    document.getElementById('snip-import-box').classList.add('hidden');
    document.getElementById('snip-list').classList.remove('hidden');
  });
  document.getElementById('snip-export').addEventListener('click', snipExport);
  document.getElementById('snip-save').addEventListener('click', snipSave);
  document.getElementById('snip-cancel').addEventListener('click', snipCloseEditor);
  document.getElementById('snip-search').addEventListener('input', renderSnippets);
  document.getElementById('snip-group-filter').addEventListener('change', renderSnippets);
  document.getElementById('snip-content').addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const el = e.target;
      const s = el.selectionStart;
      el.value = el.value.slice(0, s) + '  ' + el.value.slice(el.selectionEnd);
      el.selectionStart = el.selectionEnd = s + 2;
    }
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); snipSave(); }
  });
  document.getElementById('snip-name').addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); snipSave(); }
  });
});

// 鼠标跟随光影：更新页面环境光坐标（--px/--py）与卡片聚光/描边坐标（--mx/--my）
(function initPointerGlow() {
  const root = document.documentElement;
  let raf = 0;
  let pending = null;
  document.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    pending = e;
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const ev = pending;
      pending = null;
      if (!ev) return;
      root.style.setProperty('--px', ev.clientX + 'px');
      root.style.setProperty('--py', ev.clientY + 'px');
      const card = ev.target instanceof Element ? ev.target.closest('.card') : null;
      if (card) {
        const r = card.getBoundingClientRect();
        card.style.setProperty('--mx', (ev.clientX - r.left) + 'px');
        card.style.setProperty('--my', (ev.clientY - r.top) + 'px');
      }
    });
  }, { passive: true });
})();
