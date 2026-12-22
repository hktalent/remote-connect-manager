// 桌面版 / 服务版的「友好升级」前端：
//   · 登录后自动查一次最新版本（后端缓存 6 小时，不刷 GitHub 限流）
//   · 有新版 → 顶栏出现 ⬆ 胶囊；桌面版可自动下载、一键替换并重启
//   · 服务端只提示版本与 docker 更新命令，不做自我替换
(function () {
  'use strict';

  const AUTO_KEY = 'rcm.updateAuto';        // 自动检查（默认开）
  const AUTODL_KEY = 'rcm.updateAutoDownload'; // 自动下载（默认开）

  let info = null;      // {version, mode}
  let status = null;    // 最近一次 /api/update 结果
  let timer = 0;
  let pollTimer = 0;
  let dl = { state: 'idle' };

  const flag = (key, dflt) => {
    try {
      const v = localStorage.getItem(key);
      return v === null ? dflt : v !== '0';
    } catch (e) { return dflt; }
  };
  const setFlag = (key, on) => {
    try { localStorage.setItem(key, on ? '1' : '0'); } catch (e) { /* 隐私模式 */ }
  };
  const tr = (k, fallback) => {
    try {
      const v = window.t && window.t(k);
      return v && v !== k ? v : fallback;
    } catch (e) { return fallback; }
  };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));

  async function init() {
    try {
      const r = await fetch('/api/version', { cache: 'no-store' });
      if (!r.ok) return;
      info = await r.json();
    } catch (e) { return; }
    if (!info || !info.version || info.version === 'dev') return; // 开发构建不提示升级
    if (flag('rcm.updateChecked') && !flag(AUTO_KEY, true)) return;
    if (flag(AUTO_KEY, true)) check(false);
  }

  async function check(force) {
    clearTimeout(timer);
    try {
      const r = await fetch('/api/update' + (force ? '?force=1' : ''), { cache: 'no-store' });
      if (!r.ok) return;
      status = await r.json();
    } catch (e) { return; }
    render();
    // 未登录 / 检查失败时别循环打接口
    timer = setTimeout(() => check(false), 6 * 3600 * 1000);
    if (status && status.has_update && status.installable &&
        flag(AUTODL_KEY, true) && status.asset) {
      startDownload(true);
    }
  }

  // ---------- 顶栏胶囊 ----------
  function render() {
    const btn = ensureButton();
    if (!btn) return;
    if (!status || (!status.has_update && dl.state === 'idle')) {
      btn.classList.add('hidden');
      return;
    }
    btn.classList.remove('hidden');
    let label = '⬆ ' + (status.latest ? 'v' + status.latest : '');
    if (dl.state === 'downloading') label = '⬇ ' + (dl.percent || 0) + '%';
    else if (dl.state === 'ready') label = tr('update.readyShort', '⟳ 重启升级');
    else if (dl.state === 'installing') label = tr('update.installingShort', '⟳ 升级中');
    else if (dl.state === 'error') label = tr('update.failedShort', '⚠ 升级失败');
    btn.textContent = label;
    btn.title = tr('update.pillTitle', '发现新版本，点击查看');
    btn.classList.toggle('is-ready', dl.state === 'ready' || dl.state === 'installing');
  }

  function ensureButton() {
    let btn = document.getElementById('btn-update');
    if (btn) return btn;
    const actions = document.querySelector('.topbar .actions');
    const anchor = document.getElementById('btn-settings');
    if (!actions || !anchor) return null;
    btn = document.createElement('button');
    btn.id = 'btn-update';
    btn.type = 'button';
    btn.className = 'btn-secondary btn-update hidden';
    btn.addEventListener('click', openModal);
    actions.insertBefore(btn, anchor);
    return btn;
  }

  // ---------- 下载 / 安装 ----------
  async function startDownload(auto) {
    if (dl.state === 'downloading' || dl.state === 'ready' || dl.state === 'installing') return;
    try {
      const r = await fetch('/api/update/download', { method: 'POST' });
      const d = await r.json();
      if (d.error) {
        dl = { state: 'error', message: d.error };
        render(); renderModal();
        return;
      }
      dl = d.download || d.state || { state: 'downloading' };
      if (d.state && !d.download) dl = { state: d.state, message: d.message };
    } catch (e) {
      dl = { state: 'error', message: e.message };
    }
    render(); renderModal();
    poll();
  }

  function poll() {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(async () => {
      if (dl.state !== 'downloading') return;
      try {
        const r = await fetch('/api/update/status', { cache: 'no-store' });
        const d = await r.json();
        dl = d.download || dl;
        status && (status.log = d.log);
      } catch (e) { /* 网络抖动继续轮询 */ }
      render(); renderModal();
      if (dl.state === 'downloading') poll();
    }, 1200);
  }

  async function applyUpdate() {
    const ok = window.confirm(tr('update.applyConfirm',
      '现在替换程序并重启？当前所有会话会中断。'));
    if (!ok) return;
    try {
      const r = await fetch('/api/update/apply', { method: 'POST' });
      const d = await r.json();
      if (!r.ok || d.error) {
        dl = { state: 'error', message: d.error || ('HTTP ' + r.status) };
        render(); renderModal();
        return;
      }
      dl = { state: 'installing', message: d.notice };
      render(); renderModal();
      // 进程会在几百毫秒内退出，页面随之断开，这里给个明确提示
      const box = document.getElementById('update-status-line');
      if (box) box.textContent = d.notice || tr('update.installing', '正在替换并重启…');
    } catch (e) {
      dl = { state: 'error', message: e.message };
      render(); renderModal();
    }
  }

  // ---------- 弹窗 ----------
  function openModal() {
    let modal = document.getElementById('update-modal');
    if (!modal) return;
    modal.classList.remove('hidden');
    renderModal();
    // 打开时顺手刷一次状态（可能是上次残留的 ready/error）
    fetch('/api/update/status', { cache: 'no-store' })
      .then((r) => r.json())
      .then((d) => {
        if (d.download && d.download.state !== 'idle') dl = d.download;
        render(); renderModal();
      })
      .catch(() => {});
  }

  function closeModal() {
    const modal = document.getElementById('update-modal');
    if (modal) modal.classList.add('hidden');
  }

  function fmtSize(n) {
    if (!n) return '';
    const mb = n / 1024 / 1024;
    return mb >= 1 ? mb.toFixed(1) + ' MB' : Math.round(n / 1024) + ' KB';
  }

  function renderModal() {
    const body = document.getElementById('update-body');
    const foot = document.getElementById('update-foot');
    const line = document.getElementById('update-status-line');
    if (!body || !foot) return;
    if (!status) {
      body.innerHTML = '<p class="hint">' + esc(tr('update.checking', '正在检查更新…')) + '</p>';
      foot.innerHTML = '';
      return;
    }
    const cur = esc(status.current || '');
    const latest = esc(status.latest || '');
    const asset = status.asset;
    // 桌面版与独立运行的服务端二进制都能自我替换；容器内只能提示升级命令
    const canInstall = !!status.installable;

    let html = '<div class="update-versions">'
      + '<span>' + esc(tr('update.current', '当前版本')) + ' <b>v' + cur + '</b></span>'
      + '<span class="update-arrow">→</span>'
      + '<span>' + esc(tr('update.latest', '最新版本')) + ' <b class="is-new">v' + latest + '</b></span>'
      + '</div>';

    if (status.error) {
      html += '<p class="hint is-error">' + esc(status.error) + '</p>';
    }
    if (!status.has_update && status.checked) {
      html += '<p class="hint">' + esc(tr('update.upToDate', '已经是最新版本。')) + '</p>';
    }
    if (asset) {
      html += '<p class="hint">' + esc(tr('update.asset', '本次升级包')) + '：<code>'
        + esc(asset.name) + '</code> ' + esc(fmtSize(asset.size)) + '</p>';
    }
    if (status.has_update && status.container) {
      html += '<p class="hint">' + esc(tr('update.containerHint',
        '当前运行在容器里，镜像无法从容器内部替换：请在宿主机执行下面的命令完成升级。')) + '</p>';
    }
    if (!asset && status.has_update) {
      html += '<p class="hint is-error">' + esc(tr('update.noAsset',
        '这次发布没有本平台的桌面安装包，可到 Releases 页面手动下载。')) + '</p>';
    }
    if (status.notes) {
      html += '<details class="update-notes" open><summary>'
        + esc(tr('update.notes', '更新说明')) + '</summary><pre>'
        + esc(status.notes.slice(0, 4000)) + '</pre></details>';
    }
    if (status.html_url) {
      html += '<p class="hint"><a href="' + esc(status.html_url) + '" target="_blank" rel="noopener noreferrer">'
        + esc(tr('update.releasePage', '打开发布页面')) + '</a></p>';
    }
    if (dl.state === 'downloading') {
      html += '<div class="update-progress"><i style="width:' + (dl.percent || 0) + '%"></i></div>';
    }
    if (dl.state === 'error' && dl.message) {
      html += '<p class="hint is-error">' + esc(dl.message) + '</p>';
    }
    body.innerHTML = html;

    let buttons = '';
    if (canInstall && status.has_update) {
      if (dl.state === 'ready') {
        buttons += '<button id="update-apply" class="btn-primary">' + esc(tr('update.restart', '立即重启并升级')) + '</button>';
      } else if (dl.state === 'installing') {
        buttons += '<button class="btn-secondary" disabled>' + esc(tr('update.installing', '正在替换并重启…')) + '</button>';
      } else if (dl.state === 'error') {
        buttons += '<button id="update-retry" class="btn-secondary">' + esc(tr('update.retry', '重试')) + '</button>';
      } else {
        buttons += '<button id="update-download" class="btn-primary">'
          + esc(dl.state === 'downloading' ? tr('update.downloading', '正在下载…') : tr('update.download', '下载升级包'))
          + '</button>';
      }
    } else if (status.has_update) {
      buttons += '<button id="update-copy" class="btn-secondary">' + esc(tr('update.copyCmd', '复制升级命令')) + '</button>';
    }
    buttons += '<a class="btn-secondary" href="' + esc(status.html_url || 'https://github.com/' + (status.repo || '')) +
      '" target="_blank" rel="noopener noreferrer">' + esc(tr('update.openRelease', '打开发布页')) + '</a>';
    foot.innerHTML = buttons;

    if (line) {
      if (dl.state === 'installing' && dl.message) line.textContent = dl.message;
      else if (dl.state === 'ready') line.textContent = tr('update.readyHint', '升级包已下载并校验完成，可以重启升级。');
      else line.textContent = '';
    }

    bindButtons();
  }

  function bindButtons() {
    const dlBtn = document.getElementById('update-download');
    if (dlBtn) dlBtn.addEventListener('click', () => startDownload(false));
    const ap = document.getElementById('update-apply');
    if (ap) ap.addEventListener('click', applyUpdate);
    const rt = document.getElementById('update-retry');
    if (rt) rt.addEventListener('click', async () => {
      await fetch('/api/update/retry', { method: 'POST' });
      dl = { state: 'idle' };
      startDownload(false);
    });
    const cp = document.getElementById('update-copy');
    if (cp) cp.addEventListener('click', async () => {
      const cmd = 'docker compose pull && docker compose up -d';
      try {
        await navigator.clipboard.writeText(cmd);
        cp.textContent = tr('update.copied', '已复制');
      } catch (e) {
        window.prompt(tr('update.copyCmd', '复制升级命令'), cmd);
      }
    });
  }

  // ---------- 设置里的开关 ----------
  function bindSettings() {
    const wrap = document.getElementById('settings-update-rows');
    if (!wrap) return;
    wrap.innerHTML = ''
      + '<label class="settings-check"><input type="checkbox" id="settings-auto-update"> '
      + '<span>' + esc(tr('update.autoCheck', '启动时自动检查新版本')) + '</span></label>'
      + '<label class="settings-check"><input type="checkbox" id="settings-auto-download"> '
      + '<span>' + esc(tr('update.autoDownload', '发现新版本后自动下载（桌面版）')) + '</span></label>';
    const a = document.getElementById('settings-auto-update');
    const b = document.getElementById('settings-auto-download');
    if (a) a.checked = flag(AUTO_KEY, true);
    if (b) b.checked = flag(AUTODL_KEY, true);
    if (a) a.addEventListener('change', () => setFlag(AUTO_KEY, a.checked));
    if (b) b.addEventListener('change', () => setFlag(AUTODL_KEY, b.checked));
  }

  document.addEventListener('DOMContentLoaded', () => {
    bindSettings();
    // 设置弹窗每次打开重新同步开关状态
    const btn = document.getElementById('btn-settings');
    if (btn) btn.addEventListener('click', () => setTimeout(bindSettings, 0));
    const close = document.getElementById('update-close');
    if (close) close.addEventListener('click', closeModal);
  });

  window.RCMUpdate = {
    init, check, openModal, closeModal,
    state: () => ({ info, status, download: dl }),
  };
})();
