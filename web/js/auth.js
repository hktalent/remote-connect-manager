// 多帐号登录层：初始化管理员 / 登录 / 退出 / 管理员帐号管理
// 加载顺序在 app.js 之前，所以这里先包一层 fetch，任何接口返回 401 都会弹出登录框。
(function () {
  'use strict';

  const state = {
    user: null,
    setupRequired: false,
    mode: 'login', // login | setup
    started: false,
    onStart: null,
  };

  function $(id) { return document.getElementById(id); }

  function t(key, fallback) {
    if (window.I18N && typeof window.I18N.t === 'function') {
      const v = window.I18N.t(key);
      if (v && v !== key) return v;
    }
    return fallback;
  }

  async function api(path, opts) {
    opts = opts || {};
    opts.headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    if (opts.body && typeof opts.body !== 'string') opts.body = JSON.stringify(opts.body);
    const res = await fetch(path, opts);
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok) {
      const msg = (data && data.error) || ('HTTP ' + res.status);
      const err = new Error(msg);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  // ---------------- fetch 401 拦截 ----------------
  const rawFetch = window.fetch.bind(window);
  window.fetch = async function (...args) {
    const res = await rawFetch(...args);
    if (res.status === 401) {
      const url = typeof args[0] === 'string' ? args[0] : ((args[0] && args[0].url) || '');
      if (url.indexOf('/api/auth/') === -1) RCMAuth.onUnauthorized();
    }
    return res;
  };

  // ---------------- 登录层 ----------------
  function showOverlay(mode) {
    state.mode = mode;
    const overlay = $('auth-overlay');
    if (!overlay) return;
    overlay.classList.remove('hidden');
    const isSetup = mode === 'setup';
    $('auth-title').textContent = isSetup
      ? t('auth.setupTitle', '初始化管理员帐号')
      : t('auth.loginTitle', '登录');
    $('auth-desc').textContent = isSetup
      ? t('auth.setupDesc', '第一次使用：创建管理员帐号。旧版本的所有连接、密钥、脚本、截图会自动迁移到该帐号。')
      : t('auth.loginDesc', '请输入帐号密码。普通帐号由管理员创建。');
    $('auth-confirm-row').classList.toggle('hidden', !isSetup);
    $('auth-submit').textContent = isSetup
      ? t('auth.submitSetup', '创建并登录')
      : t('auth.submitLogin', '登录');
    $('auth-error').classList.add('hidden');
    $('auth-password').value = '';
    $('auth-confirm').value = '';
    setTimeout(() => { const el = $('auth-username'); if (el) el.focus(); }, 50);
  }

  function hideOverlay() {
    const overlay = $('auth-overlay');
    if (overlay) overlay.classList.add('hidden');
  }

  function showAuthError(msg) {
    const box = $('auth-error');
    if (!box) return;
    box.textContent = msg;
    box.classList.remove('hidden');
  }

  async function submitAuth(e) {
    if (e) e.preventDefault();
    const username = ($('auth-username').value || '').trim();
    const password = $('auth-password').value || '';
    if (!username || !password) {
      showAuthError(t('auth.needBoth', '请填写用户名和密码'));
      return;
    }
    if (state.mode === 'setup') {
      const confirm = $('auth-confirm').value || '';
      if (password !== confirm) {
        showAuthError(t('auth.pwdMismatch', '两次输入的密码不一致'));
        return;
      }
    }
    const btn = $('auth-submit');
    btn.disabled = true;
    try {
      const path = state.mode === 'setup' ? '/api/auth/setup' : '/api/auth/login';
      const data = await api(path, { method: 'POST', body: { username, password } });
      state.user = data.user;
      state.setupRequired = false;
      hideOverlay();
      renderChip();
      enterApp();
    } catch (err) {
      showAuthError(err.message || String(err));
    } finally {
      btn.disabled = false;
    }
  }

  // ---------------- 顶栏 ----------------
  function renderChip() {
    const chip = $('user-chip');
    const usersBtn = $('btn-users');
    const logoutBtn = $('btn-logout');
    if (chip) {
      const u = state.user;
      chip.textContent = u
        ? (u.role === 'admin' ? t('users.admin', '管理员') : t('users.user', '普通帐号'))
        : '';
      chip.title = u ? ('工作区：' + (u.workspace_id || u.id)) : '';
      chip.classList.toggle('hidden', !u);
    }
    if (usersBtn) usersBtn.classList.toggle('hidden', !(state.user && state.user.role === 'admin'));
    if (logoutBtn) logoutBtn.classList.toggle('hidden', !state.user);
    const nameEl = $('user-name');
    if (nameEl) nameEl.textContent = state.user ? state.user.username : '';
  }

  function enterApp() {
    if (state.started) return;
    state.started = true;
    if (state.onStart) state.onStart();
  }

  async function logout() {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch (e) { /* 忽略 */ }
    // 直接刷新，确保所有内存状态（会话、终端、弹窗）都清干净
    window.location.reload();
  }

  function onUnauthorized() {
    const overlay = $('auth-overlay');
    // 已经停在登录 / 初始化界面时不要切模式，否则初始化表单会被顶掉
    if (overlay && !overlay.classList.contains('hidden')) return;
    state.user = null;
    renderChip();
    showOverlay(state.setupRequired ? 'setup' : 'login');
    showAuthError(t('auth.expired', '登录状态已失效，请重新登录'));
  }

  // ---------------- 管理员：帐号管理 ----------------
  async function openUsersModal() {
    $('users-modal').classList.remove('hidden');
    await loadUsers();
  }

  function closeUsersModal() {
    $('users-modal').classList.add('hidden');
  }

  async function loadUsers() {
    const box = $('users-list');
    if (!box) return;
    box.innerHTML = '<p class="hint">' + t('auth.loading', '加载中…') + '</p>';
    try {
      const data = await api('/api/users');
      renderUsers(data.users || []);
    } catch (err) {
      box.innerHTML = '<p class="hint">' + (err.message || '加载失败') + '</p>';
    }
  }

  function renderUsers(users) {
    const box = $('users-list');
    if (!box) return;
    if (!users.length) {
      box.innerHTML = '<p class="hint">还没有帐号</p>';
      return;
    }
    box.innerHTML = '';
    users.forEach((u) => {
      const row = document.createElement('div');
      row.className = 'user-row';
      const shareLabel = u.workspace === 'shared'
        ? t('users.sharedOn', '共享工作区')
        : t('users.private', '独立工作区');
      row.innerHTML =
        '<div class="user-main">' +
          '<span class="user-name">' + escapeHtml(u.username) + '</span>' +
          '<span class="user-tag">' + (u.role === 'admin' ? t('users.admin', '管理员') : t('users.user', '普通帐号')) + '</span>' +
          '<span class="user-tag">' + escapeHtml(shareLabel) + '</span>' +
          (u.enabled ? '' : '<span class="user-tag danger">' + t('users.disabled', '已停用') + '</span>') +
        '</div>' +
        '<div class="user-actions"></div>';
      const actions = row.querySelector('.user-actions');

      const toggle = document.createElement('button');
      toggle.className = 'btn-secondary';
      toggle.textContent = u.enabled ? t('users.disable', '停用') : t('users.enable', '启用');
      toggle.disabled = !!u.self;
      toggle.addEventListener('click', async () => {
        try {
          await api('/api/users/' + encodeURIComponent(u.id), { method: 'PUT', body: { enabled: !u.enabled } });
          await loadUsers();
        } catch (err) { alert(err.message); }
      });
      actions.appendChild(toggle);

      const reset = document.createElement('button');
      reset.className = 'btn-secondary';
      reset.textContent = t('users.resetPwd', '重置密码');
      reset.addEventListener('click', async () => {
        const pwd = window.prompt(t('users.newPwd', '输入新密码（至少 6 位）'));
        if (!pwd) return;
        try {
          await api('/api/users/' + encodeURIComponent(u.id), { method: 'PUT', body: { password: pwd } });
          alert(t('users.saved', '已保存'));
        } catch (err) { alert(err.message); }
      });
      actions.appendChild(reset);

      const share = document.createElement('button');
      share.className = 'btn-secondary';
      share.textContent = u.workspace === 'shared'
        ? t('users.unshare', '改为独立工作区')
        : t('users.share', '共享我的工作区');
      share.disabled = !!u.self;
      share.addEventListener('click', async () => {
        try {
          await api('/api/users/' + encodeURIComponent(u.id), {
            method: 'PUT',
            body: { share: u.workspace !== 'shared' },
          });
          await loadUsers();
        } catch (err) { alert(err.message); }
      });
      actions.appendChild(share);

      const del = document.createElement('button');
      del.className = 'btn-secondary danger';
      del.textContent = t('users.delete', '删除');
      del.disabled = !!u.self;
      del.addEventListener('click', async () => {
        if (!window.confirm(t('users.confirmDelete', '确定删除该帐号？其数据文件会保留在磁盘上。'))) return;
        try {
          await api('/api/users/' + encodeURIComponent(u.id), { method: 'DELETE' });
          await loadUsers();
        } catch (err) { alert(err.message); }
      });
      actions.appendChild(del);

      box.appendChild(row);
    });
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  async function createUser(e) {
    e.preventDefault();
    const form = e.target;
    const body = {
      username: (form.username.value || '').trim(),
      password: form.password.value || '',
      role: form.role.value,
      share: !!form.share.checked,
    };
    try {
      await api('/api/users', { method: 'POST', body });
      form.reset();
      await loadUsers();
    } catch (err) {
      alert(err.message);
    }
  }

  // ---------------- 启动 ----------------
  async function boot(onStart) {
    state.onStart = onStart;
    let st = null;
    try {
      const res = await rawFetch('/api/auth/status');
      st = await res.json();
    } catch (e) {
      st = null;
    }
    if (!st) {
      // 接口异常时不把用户挡在外面，交给后续请求的 401 兜底
      enterApp();
      return;
    }
    state.setupRequired = !!st.setup_required;
    state.user = st.user || null;
    renderChip();
    if (st.authenticated) {
      enterApp();
      return;
    }
    showOverlay(state.setupRequired ? 'setup' : 'login');
  }

  document.addEventListener('DOMContentLoaded', () => {
    const form = $('auth-form');
    if (form) form.addEventListener('submit', submitAuth);
    const logoutBtn = $('btn-logout');
    if (logoutBtn) logoutBtn.addEventListener('click', logout);
    const usersBtn = $('btn-users');
    if (usersBtn) usersBtn.addEventListener('click', openUsersModal);
    const createForm = $('user-create-form');
    if (createForm) createForm.addEventListener('submit', createUser);
    renderChip();
  });

  window.RCMAuth = {
    boot,
    logout,
    onUnauthorized,
    get user() { return state.user; },
    get isAdmin() { return !!(state.user && state.user.role === 'admin'); },
    openUsersModal,
    closeUsersModal,
  };
})();
