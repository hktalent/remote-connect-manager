/*!
 * 工具箱浮动图层（toolbox.js）
 * ---------------------------------------------------------------------------
 * 把 /tools 下的离线工具（CyberChef / JWT / Payload Playground / Decoder++ 流水线）
 * 装进可拖动、八向缩放、可最小化、可像 hktdist 抽屉那样左/右停靠的浮动窗口。
 *
 * - 任意界面可唤出：会话全屏时把图层搬进 document.fullscreenElement，快捷键 Ctrl/⌘+Shift+K
 * - 几何（位置/尺寸/停靠/最大化）存 localStorage['rcm.tw.geo']，最小化状态存 ['rcm.tw.min']
 * - iframe 首次打开才加载，避免一次性拉 80MB 的 CyberChef
 */
(function () {
  'use strict';
  if (window.Toolbox) return;

  var LS_GEO = 'rcm.tw.geo';
  var LS_MIN = 'rcm.tw.min';
  var LS_DOCK_W = 'rcm.tw.dockWidth';
  var LS_LAST = 'rcm.tw.last';

  var TOOLS = {
    cyberchef: {
      id: 'cyberchef',
      label: 'CyberChef',
      icon: '🧪',
      desc: '编码/解码/加密/压缩 一站式数据厨房',
      url: '/tools/cyberchef/index.html',
      w: 1120, h: 740,
    },
    jwt: {
      id: 'jwt',
      label: 'JWT 解码',
      icon: '🔑',
      desc: '解 header/payload、校验 HS/RS/ES 签名、签发与 alg=none 改造',
      url: '/tools/jwt/index.html',
      w: 1000, h: 700,
    },
    payload: {
      id: 'payload',
      label: 'Payload Playground',
      icon: '🎯',
      desc: 'XSS/SQLi/SSTI/SSRF… 24 类安全测试载荷生成器',
      url: '/tools/payload/index.html',
      w: 1060, h: 720,
    },
    decoder: {
      id: 'decoder',
      label: 'Decoder++ 流水线',
      icon: '🧬',
      desc: '编解码链、智能解码、哈希与压缩',
      url: '/tools/decoder/index.html',
      w: 1100, h: 700,
    },
  };
  var ORDER = ['cyberchef', 'jwt', 'payload', 'decoder'];

  var layer = null;
  var minbar = null;
  var palette = null;
  var geo = readJSON(LS_GEO, {});
  var minimized = readJSON(LS_MIN, {});
  var wins = {};          // id -> {el, body, iframe, loaded, focused}
  var zTop = 9000;
  var dockW = parseInt(localStorage.getItem(LS_DOCK_W) || '0', 10) || 0;
  var activeId = null;

  function readJSON(key, dflt) {
    try {
      var raw = localStorage.getItem(key);
      if (!raw) return dflt;
      var v = JSON.parse(raw);
      return v && typeof v === 'object' ? v : dflt;
    } catch (e) { return dflt; }
  }
  function saveJSON(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {}
  }
  function $(sel, root) { return (root || document).querySelector(sel); }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function vw() { return document.fullscreenElement ? document.fullscreenElement.clientWidth : window.innerWidth; }
  function vh() { return document.fullscreenElement ? document.fullscreenElement.clientHeight : window.innerHeight; }
  function topOffset() {
    if (document.fullscreenElement) return 0;
    var tb = document.querySelector('.topbar');
    return tb ? tb.getBoundingClientRect().height : 56;
  }

  // ------------------------------------------------------------------ 图层容器
  function ensureLayer() {
    if (layer && document.body.contains(layer)) return layer;
    layer = document.getElementById('tw-layer');
    if (!layer) {
      layer = el('div', 'tw-layer');
      layer.id = 'tw-layer';
      (document.body || document.documentElement).appendChild(layer);
    }
    minbar = $('#tw-minbar', layer);
    if (!minbar) {
      minbar = el('div', 'tw-minbar');
      minbar.id = 'tw-minbar';
      minbar.classList.add('hidden');
      layer.appendChild(minbar);
    }
    return layer;
  }

  // 会话全屏时把图层搬进全屏元素，否则「任意界面」做不到
  function syncFullscreenHost() {
    ensureLayer();
    var host = document.fullscreenElement || document.body;
    if (layer.parentElement !== host) host.appendChild(layer);
    // 停靠窗口在容器变化后需要重算高度
    Object.keys(wins).forEach(function (id) { applyGeometry(id); });
  }
  document.addEventListener('fullscreenchange', syncFullscreenHost);
  document.addEventListener('webkitfullscreenchange', syncFullscreenHost);

  // ------------------------------------------------------------------ 窗口
  function defaultGeo(id) {
    var t = TOOLS[id];
    var maxW = Math.max(360, vw() - 40);
    var maxH = Math.max(260, vh() - topOffset() - 40);
    var w = Math.min(t.w, maxW);
    var h = Math.min(t.h, maxH);
    var cascade = Object.keys(wins).length * 28;
    return {
      mode: 'free',
      x: Math.max(20, Math.round((vw() - w) / 2) + cascade),
      y: Math.max(topOffset() + 16, Math.round((vh() - h) / 3) + cascade * 0.4),
      w: w, h: h,
    };
  }

  function getGeo(id) {
    if (!geo[id]) geo[id] = defaultGeo(id);
    return geo[id];
  }

  function createWin(id) {
    var t = TOOLS[id];
    var win = el('div', 'tw-win');
    win.dataset.tool = id;
    win.setAttribute('role', 'dialog');
    win.setAttribute('aria-label', t.label);

    var head = el('div', 'tw-head');
    var ico = el('span', 'tw-ico', t.icon);
    var title = el('span', 'tw-title', t.label);
    var spacer = el('span', 'tw-spacer');
    var btns = el('div', 'tw-btns');
    var acts = [
      ['dock', '⇤', '停靠左侧 / 取消停靠'],
      ['max', '⛶', '最大化 / 还原'],
      ['min', '—', '最小化 (Esc)'],
      ['close', '✕', '关闭'],
    ];
    acts.forEach(function (a) {
      var b = el('button', 'tw-btn', a[1]);
      b.dataset.act = a[0];
      b.title = a[2];
      b.setAttribute('aria-label', a[2]);
      b.onclick = function (ev) {
        ev.stopPropagation();
        if (a[0] === 'close') close(id);
        else if (a[0] === 'min') minimize(id);
        else if (a[0] === 'max') toggleMax(id);
        else toggleDock(id);
      };
      btns.appendChild(b);
    });
    head.appendChild(ico);
    head.appendChild(title);
    head.appendChild(spacer);
    head.appendChild(btns);

    var body = el('div', 'tw-body');
    var iframe = document.createElement('iframe');
    iframe.className = 'tw-frame';
    iframe.title = t.label;
    iframe.setAttribute('allow', 'clipboard-write; clipboard-read');
    iframe.setAttribute('referrerpolicy', 'no-referrer');
    body.appendChild(iframe);

    win.appendChild(head);
    win.appendChild(body);

    // 八向缩放手柄
    ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].forEach(function (d) {
      var h = el('div', 'tw-rz tw-rz-' + d);
      h.dataset.dir = d;
      win.appendChild(h);
      h.addEventListener('pointerdown', function (ev) { startResize(ev, id, d); });
    });

    head.addEventListener('pointerdown', function (ev) {
      if (ev.target.closest('.tw-btn')) return;
      startDrag(ev, id);
    });
    head.addEventListener('dblclick', function (ev) {
      if (ev.target.closest('.tw-btn')) return;
      toggleMax(id);
    });
    win.addEventListener('pointerdown', function () { focus(id); }, true);

    ensureLayer().insertBefore(win, minbar);
    wins[id] = { el: win, body: body, iframe: iframe, loaded: false, focused: false };
    applyGeometry(id);
    focus(id);
    return wins[id];
  }

  function applyGeometry(id) {
    var w = wins[id];
    if (!w) return;
    var g = getGeo(id);
    var win = w.el;
    win.classList.remove('dock-left', 'dock-right', 'is-max', 'is-min');
    win.style.left = '';
    win.style.top = '';
    win.style.width = '';
    win.style.height = '';
    win.style.right = '';
    win.style.bottom = '';

    if (minimized[id]) {
      win.classList.add('is-min');
      win.style.display = 'none';
      renderMinbar();
      return;
    }
    win.style.display = '';

    if (g.mode === 'max') {
      win.classList.add('is-max');
      win.style.left = '0px';
      win.style.top = topOffset() + 'px';
      win.style.width = vw() + 'px';
      win.style.height = Math.max(200, vh() - topOffset()) + 'px';
      return;
    }
    if (g.mode === 'left' || g.mode === 'right') {
      var dw = dockWidth();
      win.classList.add(g.mode === 'left' ? 'dock-left' : 'dock-right');
      win.style.top = topOffset() + 'px';
      win.style.height = Math.max(220, vh() - topOffset()) + 'px';
      win.style.width = dw + 'px';
      if (g.mode === 'left') win.style.left = '0px';
      else win.style.right = '0px';
      return;
    }
    // free
    var width = Math.min(g.w || 900, Math.max(320, vw() - 20));
    var height = Math.min(g.h || 600, Math.max(200, vh() - topOffset() - 10));
    var x = Math.min(Math.max(0, g.x || 0), Math.max(0, vw() - width));
    var y = Math.min(Math.max(topOffset(), g.y || topOffset() + 16), Math.max(topOffset(), vh() - height));
    win.style.left = x + 'px';
    win.style.top = y + 'px';
    win.style.width = width + 'px';
    win.style.height = height + 'px';
    g.x = x; g.y = y; g.w = width; g.h = height;
  }

  function dockWidth() {
    if (!dockW) dockW = Math.min(Math.round(vw() * 0.46), 760);
    return Math.max(280, Math.min(dockW, vw() - 80));
  }

  function showWin(id) {
    var w = wins[id];
    if (!w) w = createWin(id);
    ensureLayer();
    minimized[id] = false;
    saveJSON(LS_MIN, minimized);
    applyGeometry(id);
    if (!w.loaded) {
      w.iframe.src = TOOLS[id].url;
      w.loaded = true;
    }
    focus(id);
    renderMinbar();
    updateToolbarDot();
  }

  function updateToolbarDot() {
    var btn = document.getElementById('btn-toolbox');
    if (!btn) return;
    var any = Object.keys(wins).some(function (id) { return !minimized[id]; }) ||
      Object.keys(minimized).some(function (id) { return minimized[id] && TOOLS[id]; });
    btn.classList.toggle('has-open', !!any);
  }

  function focus(id) {
    var w = wins[id];
    if (!w) return;
    Object.keys(wins).forEach(function (k) { wins[k].el.classList.toggle('is-focus', k === id); });
    activeId = id;
    w.el.style.zIndex = String(++zTop);
    try { localStorage.setItem(LS_LAST, id); } catch (e) {}
  }

  function open(id) {
    if (!TOOLS[id]) return;
    showWin(id);
    hidePalette();
  }

  function close(id) {
    var w = wins[id];
    if (!w) return;
    if (w.el.parentNode) w.el.parentNode.removeChild(w.el);
    minimized[id] = false;
    saveJSON(LS_MIN, minimized);
    delete wins[id];
    renderMinbar();
    updateToolbarDot();
    if (activeId === id) activeId = null;
  }

  function minimize(id) {
    var w = wins[id];
    if (!w) return;
    minimized[id] = true;
    saveJSON(LS_MIN, minimized);
    applyGeometry(id);
    renderMinbar();
    updateToolbarDot();
  }

  function restore(id) {
    if (!wins[id]) { createWin(id); }
    minimized[id] = false;
    showWin(id);
  }

  function toggleMax(id) {
    var g = getGeo(id);
    g.mode = g.mode === 'max' ? 'free' : 'max';
    saveJSON(LS_GEO, geo);
    applyGeometry(id);
  }

  function toggleDock(id) {
    var g = getGeo(id);
    if (g.mode === 'free' || g.mode === 'max') g.mode = 'left';
    else if (g.mode === 'left') g.mode = 'right';
    else g.mode = 'free';
    saveJSON(LS_GEO, geo);
    applyGeometry(id);
  }

  // ------------------------------------------------------------------ 拖动 / 缩放
  function startDrag(ev, id) {
    if (ev.button !== 0 && ev.pointerType === 'mouse') return;
    var w = wins[id];
    var g = getGeo(id);
    if (g.mode !== 'free') return;
    ev.preventDefault();
    var rect = w.el.getBoundingClientRect();
    var startX = ev.clientX, startY = ev.clientY;
    var ox = rect.left, oy = rect.top;
    w.el.classList.add('is-dragging');
    w.iframe.style.pointerEvents = 'none';
    focus(id);
    function move(e) {
      var nx = ox + (e.clientX - startX);
      var ny = oy + (e.clientY - startY);
      var maxX = vw() - rect.width;
      var maxY = vh() - rect.height;
      nx = Math.min(Math.max(-rect.width * 0.5, nx), maxX);
      ny = Math.min(Math.max(topOffset() - 4, ny), maxY);
      w.el.style.left = nx + 'px';
      w.el.style.top = ny + 'px';
      g.x = nx; g.y = ny;
    }
    function up() {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      w.el.classList.remove('is-dragging');
      w.iframe.style.pointerEvents = '';
      saveJSON(LS_GEO, geo);
    }
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
  }

  function startResize(ev, id, dir) {
    ev.preventDefault();
    ev.stopPropagation();
    var w = wins[id];
    var g = getGeo(id);
    var rect = w.el.getBoundingClientRect();
    var startX = ev.clientX, startY = ev.clientY;
    var minW = 300, minH = 180;

    // 停靠态只允许左右拖宽度（像 hktdist 抽屉）
    if (g.mode === 'left' || g.mode === 'right') {
      w.iframe.style.pointerEvents = 'none';
      w.el.classList.add('is-resizing');
      applyGeometry(id);
      var startW = rect.width;
      var sign = g.mode === 'left' ? 1 : -1;
      function moveDock(e) {
        var dw = startW + sign * (e.clientX - startX);
        dw = Math.max(280, Math.min(vw() - 80, dw));
        dockW = dw;
        w.el.style.width = dw + 'px';
      }
      function upDock() {
        document.removeEventListener('pointermove', moveDock);
        document.removeEventListener('pointerup', upDock);
        w.el.classList.remove('is-resizing');
        w.iframe.style.pointerEvents = '';
        try { localStorage.setItem(LS_DOCK_W, String(Math.round(dockW))); } catch (e) {}
      }
      document.addEventListener('pointermove', moveDock);
      document.addEventListener('pointerup', upDock);
      return;
    }
    if (g.mode === 'max') return;

    var start = { x: rect.left, y: rect.top, w: rect.width, h: rect.height };
    w.el.classList.add('is-resizing');
    w.iframe.style.pointerEvents = 'none';
    function move(e) {
      var dx = e.clientX - startX;
      var dy = e.clientY - startY;
      var nx = start.x, ny = start.y, nw = start.w, nh = start.h;
      if (dir.indexOf('e') >= 0) nw = start.w + dx;
      if (dir.indexOf('s') >= 0) nh = start.h + dy;
      if (dir.indexOf('w') >= 0) { nw = start.w - dx; nx = start.x + dx; }
      if (dir.indexOf('n') >= 0) { nh = start.h - dy; ny = start.y + dy; }
      if (nw < minW) { if (dir.indexOf('w') >= 0) nx -= (minW - nw); nw = minW; }
      if (nh < minH) { if (dir.indexOf('n') >= 0) ny -= (minH - nh); nh = minH; }
      if (nx < 0) { nw += nx; nx = 0; }
      if (ny < topOffset()) { nh += ny - topOffset(); ny = topOffset(); }
      if (nx + nw > vw()) nw = vw() - nx;
      if (ny + nh > vh()) nh = vh() - ny;
      w.el.style.left = nx + 'px';
      w.el.style.top = ny + 'px';
      w.el.style.width = nw + 'px';
      w.el.style.height = nh + 'px';
      g.x = nx; g.y = ny; g.w = nw; g.h = nh;
    }
    function up() {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      w.el.classList.remove('is-resizing');
      w.iframe.style.pointerEvents = '';
      saveJSON(LS_GEO, geo);
    }
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
  }

  // ------------------------------------------------------------------ 最小化条
  function renderMinbar() {
    ensureLayer();
    if (!minbar) return;
    var ids = Object.keys(minimized).filter(function (id) { return minimized[id] && TOOLS[id]; });
    minbar.innerHTML = '';
    if (!ids.length) { minbar.classList.add('hidden'); return; }
    minbar.classList.remove('hidden');
    ids.forEach(function (id) {
      var chip = el('button', 'tw-chip');
      chip.innerHTML = '<span class="tw-chip-ico">' + TOOLS[id].icon + '</span>' + TOOLS[id].label;
      chip.title = '还原 ' + TOOLS[id].label;
      chip.onclick = function () { restore(id); };
      minbar.appendChild(chip);
    });
  }

  // ------------------------------------------------------------------ 工具选择面板
  function ensurePalette() {
    ensureLayer();
    if (palette && layer.contains(palette)) return palette;
    palette = $('#tw-palette', layer);
    if (palette) return palette;
    palette = el('div', 'tw-palette hidden');
    palette.id = 'tw-palette';
    var hd = el('div', 'tw-palette-hd');
    hd.appendChild(el('b', null, '🧰 工具箱'));
    var sp = el('span', 'tw-spacer');
    hd.appendChild(sp);
    var closeBtn = el('button', 'tw-btn', '✕');
    closeBtn.title = '关闭 (Esc)';
    closeBtn.onclick = hidePalette;
    hd.appendChild(closeBtn);
    palette.appendChild(hd);
    var grid = el('div', 'tw-palette-grid');
    ORDER.forEach(function (id) {
      var t = TOOLS[id];
      var card = el('button', 'tw-card');
      card.innerHTML = '<span class="tw-card-ico">' + t.icon + '</span>' +
        '<span class="tw-card-txt"><b>' + t.label + '</b><i>' + t.desc + '</i></span>';
      card.onclick = function () { open(id); };
      grid.appendChild(card);
    });
    palette.appendChild(grid);
    var ft = el('div', 'tw-palette-ft', '快捷键 Ctrl/⌘+Shift+K · 窗口可拖动、八向缩放、Esc 最小化');
    palette.appendChild(ft);
    layer.appendChild(palette);
    // 点空白处关闭
    document.addEventListener('pointerdown', function (e) {
      if (!palette || palette.classList.contains('hidden')) return;
      if (palette.contains(e.target)) return;
      if (e.target.closest && e.target.closest('#btn-toolbox')) return;
      hidePalette();
    }, true);
    return palette;
  }

  function showPalette() {
    ensurePalette();
    palette.classList.remove('hidden');
    var top = topOffset() + 8;
    palette.style.top = top + 'px';
    palette.style.right = '16px';
    palette.style.left = 'auto';
    // 小屏时居中铺满
    if (vw() < 720) {
      palette.style.left = '8px';
      palette.style.right = '8px';
      palette.style.top = top + 'px';
    }
    var firstBtn = palette.querySelector('.tw-card');
    if (firstBtn) firstBtn.focus();
  }
  function hidePalette() {
    if (palette) palette.classList.add('hidden');
  }
  function togglePalette() {
    ensurePalette();
    if (palette.classList.contains('hidden')) showPalette();
    else hidePalette();
  }

  // ------------------------------------------------------------------ 快捷键 / 全局
  document.addEventListener('keydown', function (e) {
    var key = (e.key || '').toLowerCase();
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && key === 'k') {
      e.preventDefault();
      togglePalette();
      return;
    }
    if (key === 'escape') {
      if (palette && !palette.classList.contains('hidden')) { hidePalette(); return; }
      // 只在焦点位于某个工具窗口内时最小化，避免抢终端的 Esc
      var host = document.activeElement;
      if (!host) return;
      var win = host.closest ? host.closest('.tw-win') : null;
      if (win && win.dataset.tool) {
        e.preventDefault();
        minimize(win.dataset.tool);
      }
    }
  }, true);

  // 顶栏按钮
  function bindTopbar() {
    var btn = document.getElementById('btn-toolbox');
    if (!btn || btn.dataset.bound) return;
    btn.dataset.bound = '1';
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      togglePalette();
    });
  }

  function init() {
    ensureLayer();
    syncFullscreenHost();
    bindTopbar();
    renderMinbar();
    updateToolbarDot();
    // 恢复上次打开（最小化）的窗口：只恢复最小化条，不自动弹窗
    Object.keys(minimized).forEach(function (id) {
      if (minimized[id] && TOOLS[id]) renderMinbar();
    });
    var params = new URLSearchParams(location.search || '');
    var want = params.get('tool');
    if (want && TOOLS[want]) open(want);
  }

  window.addEventListener('resize', function () {
    Object.keys(wins).forEach(function (id) { applyGeometry(id); });
  });

  window.Toolbox = {
    tools: TOOLS,
    open: open,
    close: close,
    minimize: minimize,
    restore: restore,
    toggle: function (id) {
      if (wins[id] && !minimized[id]) close(id);
      else open(id);
    },
    palette: togglePalette,
    list: function () { return Object.keys(wins); },
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
