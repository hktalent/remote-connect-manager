/*
 * 网络拓扑：把一个 SSH 连接的实时连接情况画成 SVG 拓扑图。
 *
 *   - 节点 = IP（本机 / 内网 / 外网三种底色）
 *   - 连线 = 一次或多次通信，线上标「服务名:端口」，多条合并标注 ×N
 *   - 每个服务家族有自己的图标与配色（web / db / cache / remote / mail …）
 *   - 力导向布局（斥力 + 弹簧 + 向心），节点可拖动，背景可平移，滚轮缩放
 *
 * 数据来自 GET /api/ssh/:id/netgraph，后端已经把远端 ss/netstat 的输出
 * 归并成 nodes/edges，这里只负责布局与绘制，不再解析文本。
 */
(function () {
  'use strict';

  // 服务家族 → 颜色 + 图标 id（图标是 <defs> 里的 <symbol>）
  // 中英双语：语言切换后重建文案（面板是动态生成的，不依赖 i18n.js 的静态扫描）
  const isEn = () => !!(window.I18N && window.I18N.lang === 'en');
  const T = (zh, en) => (isEn() ? en : zh);

  // 端口没有已知服务名时后端会回 port-N，展示成 tcp/N 更直观
  function svcLabel(service, port, proto) {
    if (service && !/^port-\d+$/.test(service)) return `${service}:${port}`;
    return `${(proto || 'tcp').toLowerCase()}/${port}`;
  }

  const FAMILY = {
    web:   { color: '#4f8cff', name: '网页',   en: 'Web',     icon: 'web' },
    db:    { color: '#ff9f43', name: '数据库', en: 'Database', icon: 'db' },
    cache: { color: '#ff7ac6', name: '缓存',   en: 'Cache',   icon: 'cache' },
    remote:{ color: '#3ecf7f', name: '远程',   en: 'Remote',  icon: 'remote' },
    mail:  { color: '#b18cff', name: '邮件',   en: 'Mail',    icon: 'mail' },
    net:   { color: '#43d9d9', name: '基础网络', en: 'Network', icon: 'net' },
    file:  { color: '#9fadc2', name: '文件',   en: 'File',    icon: 'file' },
    dir:   { color: '#d9c04f', name: '目录',   en: 'Directory', icon: 'dir' },
    mq:    { color: '#ff6b6b', name: '消息队列', en: 'Message queue', icon: 'mq' },
    cloud: { color: '#6fd0ff', name: '容器编排', en: 'Containers', icon: 'cloud' },
    proxy: { color: '#8f9bb3', name: '代理',   en: 'Proxy',   icon: 'proxy' },
    api:   { color: '#ffd166', name: '接口',   en: 'API',     icon: 'api' },
    other: { color: '#7c8aa3', name: '其他',   en: 'Other',   icon: 'other' },
  };

  const KIND_COLOR = { local: '#3ecf7f', lan: '#5b8def', wan: '#ffab4a' };

  const SVG_NS = 'http://www.w3.org/2000/svg';

  let panel = null;      // 面板根节点
  let svg = null;
  let layers = null;     // { pan, edges, nodes }
  let state = null;      // 当前图数据 + 布局状态
  let activeFamily = null;
  let abortCtl = null;

  // ===== 小工具 =====
  function el(tag, attrs, parent) {
    const n = document.createElementNS(SVG_NS, tag);
    if (attrs) for (const k in attrs) n.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(n);
    return n;
  }
  function div(cls, parent) {
    const n = document.createElement('div');
    if (cls) n.className = cls;
    if (parent) parent.appendChild(n);
    return n;
  }
  function textWidth(s, size) {
    // 中文按 1em，ASCII 按 0.62em 估宽，够表格/标签排版用
    let w = 0;
    for (const ch of String(s)) w += /[\u4e00-\u9fa5（）]/.test(ch) ? size : size * 0.62;
    return w;
  }

  // ===== 工具栏图标 =====
  function defsInto(s) {
    const defs = el('defs', {}, s);

    // 箭头：每个家族一个颜色
    for (const key in FAMILY) {
      const c = FAMILY[key].color;
      const m = el('marker', {
        id: 'ng-arrow-' + key, viewBox: '0 0 10 10',
        refX: 9, refY: 5, markerWidth: 7, markerHeight: 7,
        markerUnits: 'userSpaceOnUse', orient: 'auto',
      }, defs);
      el('path', { d: 'M0,1 L9,5 L0,9 z', fill: c, opacity: .9 }, m);
    }

    // 服务图标（16×16 线性图标）
    const icons = {
      web: 'M8 1.6a6.4 6.4 0 1 0 0 12.8A6.4 6.4 0 0 0 8 1.6zM1.8 8h12.4M8 1.6c1.9 1.7 3 4 3 6.4s-1.1 4.7-3 6.4C6.1 12.7 5 10.4 5 8s1.1-4.7 3-6.4z',
      db: 'M8 2c2.8 0 5 .7 5 1.6S10.8 5.2 8 5.2 3 4.5 3 3.6 5.2 2 8 2zM3 3.6v8.8C3 13.3 5.2 14 8 14s5-.7 5-1.6V3.6M3 8c0 .9 2.2 1.6 5 1.6S13 8.9 13 8',
      cache: 'M8 2 3 5l5 3 5-3-5-3zM3 8l5 3 5-3M3 11l5 3 5-3',
      remote: 'M2 3.5h12v7H2zM5.5 13h5M8 10.5V13M4.5 6l1.4 1.4L4.5 8.8M7.5 9h2.6',
      mail: 'M2 4h12v8H2zM2 4l6 4.6L14 4',
      net: 'M8 2.2v3M8 10.8v3M2.2 8h3M10.8 8h3M8 5.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6',
      file: 'M2.5 3.2h4l1.3 1.6h5.7v7.4h-11z',
      dir: 'M2.5 2.8h11v3.4h-11zM2.5 6.2h11v7h-11zM4.4 3.9h1.6M4.4 8.4h5.2M4.4 10.6h3.4',
      mq: 'M2.4 4.4h7.2v7.2H2.4zM6.2 2.6h7.4v7.2M5.2 8l3.6 0M7.4 6.6 9 8l-1.6 1.4',
      cloud: 'M4.6 12.2h7.1a2.6 2.6 0 0 0 .2-5.2 3.6 3.6 0 0 0-6.9-.9 2.4 2.4 0 0 0-.4 6.1z',
      proxy: 'M2.6 5.4h7.6M8.2 3.6 10.2 5.4 8.2 7.2M13.4 10.6H5.8M7.8 8.8 5.8 10.6l2 1.8',
      api: 'M6 2.6C4 3 3.4 4.6 3.4 8s.6 5 2.6 5.4M10 2.6c2 .4 2.6 2 2.6 5.4s-.6 5-2.6 5.4',
      other: 'M8 6.6a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8',
    };
    for (const k in icons) {
      const sym = el('symbol', { id: 'ng-ico-' + k, viewBox: '0 0 16 16' }, defs);
      el('path', {
        d: icons[k], fill: 'none', stroke: 'currentColor',
        'stroke-width': 1.25, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
      }, sym);
    }
  }

  // ===== 面板 =====
  function buildPanel() {
    const host = document.getElementById('session-viewer');
    if (!host) return null;

    panel = document.createElement('div');
    panel.id = 'netgraph-panel';
    panel.className = 'netgraph-panel hidden';

    const head = div('ng-head', panel);
    const title = document.createElement('span');
    title.className = 'ng-title';
    title.dataset.i18n = 'ng.title';
    title.textContent = '网络拓扑';
    head.appendChild(title);

    const sub = document.createElement('span');
    sub.className = 'ng-sub';
    sub.id = 'ng-sub';
    head.appendChild(sub);

    const stats = document.createElement('span');
    stats.className = 'ng-stats';
    stats.id = 'ng-stats';
    head.appendChild(stats);

    const mkBtn = (id, label, titleText) => {
      const b = document.createElement('button');
      b.id = id;
      b.className = 'ng-btn';
      b.textContent = label;
      if (titleText) {
        b.title = titleText;
        b.dataset.i18nTitle = titleText;
      }
      head.appendChild(b);
      return b;
    };
    const bRelayout = mkBtn('ng-relayout', '⟲', '重新布局');
    const bFit = mkBtn('ng-fit', '⤢', '适应窗口');
    const bRefresh = mkBtn('ng-refresh', '↻', '重新采集');
    const bClose = mkBtn('ng-close', '✕', '关闭');

    // 图例条：放在标题栏下方独立一行，避免压住画布里的节点
    const legend = div('ng-legend', panel);
    legend.id = 'ng-legend';

    const body = div('ng-body', panel);
    const loading = div('ng-loading', body);
    loading.id = 'ng-loading';
    loading.textContent = T('正在采集远端连接…', 'Collecting remote sockets…');

    svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('id', 'ng-svg');
    svg.classList.add('hidden');
    body.appendChild(svg);
    defsInto(svg);
    layers = {
      pan: el('g', { id: 'ng-pan' }, svg),
    };
    layers.edges = el('g', { id: 'ng-edges' }, layers.pan);
    layers.nodes = el('g', { id: 'ng-nodes' }, layers.pan);
    // 标签单独一层，画在节点之上：既不会被节点盖住，也不会挡住节点点击
    layers.labels = el('g', { id: 'ng-labels' }, layers.pan);

    const hint = div('ng-hint', body);
    hint.textContent = '拖动节点 = 手动调整 · 拖背景 = 平移 · 滚轮 = 缩放 · 双击节点 = 聚焦';
    hint.dataset.i18n = 'ng.hint';

    const tip = div('ng-tip hidden', body);
    tip.id = 'ng-tip';

    host.appendChild(panel);

    bRelayout.addEventListener('click', () => { if (state) { relayout(); draw(); } });
    bFit.addEventListener('click', fitView);
    bRefresh.addEventListener('click', () => refresh());
    bClose.addEventListener('click', close);

    bindViewport();
    bindPanelDrag(head);
    // 面板是动态插入的，构建完补一次翻译，否则标题等静态文案会停在建面板时的语言
    if (window.I18N && typeof window.I18N.apply === 'function') window.I18N.apply(panel);
    // 语言切换后重建面板文案
    document.addEventListener('i18n:changed', () => {
      if (!isOpen()) return;
      const hint = document.getElementById('ng-hint');
      if (hint) hint.textContent = T('拖动节点 = 手动调整 · 拖背景 = 平移 · 滚轮 = 缩放 · 双击节点 = 聚焦',
        'Drag a node to move it · drag the background to pan · wheel to zoom · double-click to focus');
      if (state && state.nodes.length) { renderLegend(); paintFilter(); }
      const loading = document.getElementById('ng-loading');
      if (loading && !loading.classList.contains('hidden')) {
        loading.textContent = T('正在采集远端连接…', 'Collecting remote sockets…');
      }
    });
    window.addEventListener('resize', () => {
      if (!isOpen() || !state || !state.nodes.length) return;
      fitView();
    });
    return panel;
  }

  // 面板可拖动（拖标题栏），位置限制在视口内
  function bindPanelDrag(handle) {
    let dragging = false;
    let start = null;
    handle.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      dragging = true;
      const r = panel.getBoundingClientRect();
      start = { x: e.clientX - r.left, y: e.clientY - r.top, w: r.width, h: r.height };
      handle.setPointerCapture(e.pointerId);
    });
    handle.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const left = Math.min(window.innerWidth - 120, Math.max(0, e.clientX - start.x));
      const top = Math.min(window.innerHeight - 60, Math.max(44, e.clientY - start.y));
      panel.style.left = left + 'px';
      panel.style.top = top + 'px';
      panel.style.right = 'auto';
    });
    const up = (e) => {
      if (!dragging) return;
      dragging = false;
      try { handle.releasePointerCapture(e.pointerId); } catch (err) {}
    };
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  }

  // ===== 视图交互（平移 / 缩放） =====
  const view = { x: 0, y: 0, k: 1 };
  function applyTransform() {
    if (layers) layers.pan.setAttribute('transform', `translate(${view.x} ${view.y}) scale(${view.k})`);
  }

  function bindViewport() {
    if (!svg) return;
    let panning = false;
    let start = null;

    svg.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = svg.getBoundingClientRect();
      const mx = e.clientX - r.left, my = e.clientY - r.top;
      const factor = Math.exp(-e.deltaY * 0.0016);
      const k = Math.min(3.2, Math.max(0.35, view.k * factor));
      // 以鼠标位置为锚点缩放
      view.x = mx - (mx - view.x) * (k / view.k);
      view.y = my - (my - view.y) * (k / view.k);
      view.k = k;
      applyTransform();
    }, { passive: false });

    svg.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.ng-node')) return;
      panning = true;
      start = { x: e.clientX - view.x, y: e.clientY - view.y };
      svg.setPointerCapture(e.pointerId);
      svg.classList.add('ng-panning');
    });
    svg.addEventListener('pointermove', (e) => {
      if (!panning) return;
      view.x = e.clientX - start.x;
      view.y = e.clientY - start.y;
      applyTransform();
    });
    const endPan = (e) => {
      if (!panning) return;
      panning = false;
      svg.classList.remove('ng-panning');
      try { svg.releasePointerCapture(e.pointerId); } catch (err) {}
    };
    svg.addEventListener('pointerup', endPan);
    svg.addEventListener('pointercancel', endPan);
  }

  // ===== 布局：力导向（Fruchterman-Reingold + 温度冷却） =====
  function relayout() {
    if (!state) return;
    const cx = state.width / 2, cy = state.height / 2;
    const n = Math.max(1, state.nodes.length);
    const k = 0.6 * Math.sqrt(Math.max(60000, state.width * state.height * 0.42) / n);
    const R = Math.min(state.width, state.height) * 0.3;
    // 本机节点竖着摞在中间（多网卡是同机），对端按角度撒在圆周上：起点接近终态，迭代更少
    const locals = state.nodes.filter((x) => x.kind === 'local');
    const peers = state.nodes.filter((x) => x.kind !== 'local');
    locals.forEach((x, i) => {
      x.x = cx;
      x.y = cy + (i - (locals.length - 1) / 2) * Math.min(96, x.h + 34);
      x.fixed = false;
    });
    peers.forEach((x, i) => {
      // 角度加一点固定偏移，避免小图（1~2 个对端）时所有节点排成一条直线
      const a = (i / Math.max(1, peers.length)) * Math.PI * 2 - Math.PI / 2 + 0.62;
      const rr = R * (0.8 + 0.4 * ((i % 3) / 3));
      x.x = cx + Math.cos(a) * rr * 1.15;
      x.y = cy + Math.sin(a) * rr;
      x.fixed = false;
    });
    simulate(560);
    separateEdges(180);
    resolveOverlaps(220);
    spreadFans(240);
    separateEdges(100);
    resolveOverlaps(120);
    spreadFans(120);
    avoidNodes();
    placeLabels();
  }

  function simulate(iters) {
    const nodes = state.nodes, edges = state.edges, ties = state.ties || [];
    const cx = state.width / 2, cy = state.height / 2;
    const n = Math.max(1, nodes.length);
    const k = 0.6 * Math.sqrt(Math.max(60000, state.width * state.height * 0.42) / n);
    let temp = k * 0.55;

    for (let it = 0; it < iters; it++) {
      for (const nd of nodes) { nd.dx = 0; nd.dy = 0; }

      // 斥力：k²/d（与距离成反比，远距离也能推开）
      for (let i = 0; i < nodes.length; i++) {
        const a = nodes[i];
        for (let j = i + 1; j < nodes.length; j++) {
          const b = nodes[j];
          let dx = a.x - b.x, dy = a.y - b.y;
          let d = Math.hypot(dx, dy);
          if (d < 1) { dx = (Math.random() - .5) * 2; dy = (Math.random() - .5) * 2; d = 1; }
          const f = (k * k) / d;
          a.dx += dx / d * f; a.dy += dy / d * f;
          b.dx -= dx / d * f; b.dy -= dy / d * f;
        }
      }

      // 引力：d²/k（经典 FR）
      for (const e of edges) {
        const a = e.a, b = e.b;
        if (!a || !b || a === b) continue;
        const dx = b.x - a.x, dy = b.y - a.y;
        const d = Math.max(1, Math.hypot(dx, dy));
        const f = (d * d) / k;
        a.dx += dx / d * f; a.dy += dy / d * f;
        b.dx -= dx / d * f; b.dy -= dy / d * f;
      }

      // 同机虚连：短弹簧，把同一台机器的多个 IP 收拢成一簇
      for (const t of ties) {
        const dx = t.b.x - t.a.x, dy = t.b.y - t.a.y;
        const d = Math.max(1, Math.hypot(dx, dy));
        if (d <= 92) continue;
        const f = (d - 92) * 1.15;
        t.a.dx += dx / d * f; t.a.dy += dy / d * f;
        t.b.dx -= dx / d * f; t.b.dy -= dy / d * f;
      }

      // 向心 + 位移（受温度限制）
      for (const nd of nodes) {
        if (nd.fixed) { nd.dx = nd.dy = 0; continue; }
        nd.dx += (cx - nd.x) * 0.16;
        nd.dy += (cy - nd.y) * 0.16;
        const len = Math.hypot(nd.dx, nd.dy);
        if (len > 0) {
          const step = Math.min(len, temp);
          nd.x += nd.dx / len * step;
          nd.y += nd.dy / len * step;
        }
        nd.x = Math.max(70, Math.min(state.width - 70, nd.x));
        nd.y = Math.max(50, Math.min(state.height - 46, nd.y));
      }
      temp *= 0.955;
      if (temp < 0.6) temp = 0.6;
    }
  }

  // 扇出展开：一个节点连了很多对端时，把对端在角度上摊开，
  // 否则所有连线挤成一束，标签再聪明也没地方贴
  function spreadFans(iters) {
    const nbr = new Map();
    for (const e of state.edges) {
      if (!e.a || !e.b || e.a === e.b) continue;
      if (!nbr.has(e.a)) nbr.set(e.a, []);
      if (!nbr.has(e.b)) nbr.set(e.b, []);
      nbr.get(e.a).push(e.b);
      nbr.get(e.b).push(e.a);
    }
    for (let it = 0; it < iters; it++) {
      let moved = false;
      for (const [h, list] of nbr) {
        if (list.length < 3) continue;
        for (let i = 0; i < list.length; i++) {
          for (let j = i + 1; j < list.length; j++) {
            const p = list[i], q = list[j];
            if (p === q) continue;
            const ux = p.x - h.x, uy = p.y - h.y;
            const vx = q.x - h.x, vy = q.y - h.y;
            const up = Math.hypot(ux, uy) || 1, vp = Math.hypot(vx, vy) || 1;
            const dot = Math.max(-1, Math.min(1, (ux * vx + uy * vy) / (up * vp)));
            const ang = Math.acos(dot);
            const r = (up + vp) / 2;
            // 两个对端在圆周上需要拉开的最小角度（够放下两个标签）
            const needAng = ((p.w + q.w) / 2 + 58) / Math.max(120, r);
            if (ang >= needAng) continue;
            moved = true;
            const cross = ux * vy - uy * vx;          // >0：q 在 p 的逆时针侧
            const sign = cross >= 0 ? 1 : -1;
            const step = ((needAng - ang) / 2) * r;
            // p 往一侧转、q 往另一侧转，中间的夹角变大
            if (!p.fixed) { p.x += (-uy / up) * step * -sign; p.y += (ux / up) * step * -sign; }
            if (!q.fixed) { q.x += (-vy / vp) * step * sign; q.y += (vx / vp) * step * sign; }
          }
        }
      }
      if (!moved) break;
    }
  }

  // 连线不穿过无关节点：某条线正好压住第三个节点时，加大曲率把它绕开
  function avoidNodes() {
    for (const e of state.edges) {
      if (!e.a || !e.b || e.a === e.b) continue;
      const others = state.nodes.filter((n) => n !== e.a && n !== e.b);
      const clear = () => {
        const g = curveOf(e);
        for (let t = 0.12; t <= 0.88; t += 0.04) {
          const pt = curvePointAt(g, t);
          for (const n of others) {
            const rr = Math.max(n.w, 0) / 2 + 30;
            if (Math.hypot(pt.x - n.x, pt.y - n.y) < Math.hypot(n.w / 2, n.h / 2) + 22) return false;
          }
        }
        return true;
      };
      if (clear()) continue;
      const base = e.bend || 0;
      const dir = base >= 0 ? 1 : -1;
      for (const mag of [0.35, 0.55, 0.75, 0.95, 1.15, 1.35]) {
        e.bend = dir * mag;
        if (clear()) break;
      }
    }
  }

  // 有连线的两个节点之间保持足够距离，否则「服务:端口」标签没地方放
  function separateEdges(iters) {
    // 节点上挂的连线越多，越需要更长的边来容纳「服务:端口」标签
    const deg = new Map();
    for (const e of state.edges) {
      if (!e.a || !e.b || e.a === e.b) continue;
      deg.set(e.a, (deg.get(e.a) || 0) + 1);
      deg.set(e.b, (deg.get(e.b) || 0) + 1);
    }
    const minLen = (a, b) => {
      const fan = Math.max(deg.get(a) || 1, deg.get(b) || 1);
      return Math.max(170, (a.w + b.w) / 2 + 120 + Math.min(120, 14 * (fan - 1)));
    };
    for (let it = 0; it < iters; it++) {
      let moved = false;
      for (const e of state.edges) {
        const a = e.a, b = e.b;
        if (!a || !b || a === b) continue;
        const dx = b.x - a.x, dy = b.y - a.y;
        let d = Math.hypot(dx, dy);
        const need = minLen(a, b);
        if (d >= need) continue;
        moved = true;
        let ux, uy;
        if (d < 1) { const ang = Math.random() * Math.PI * 2; ux = Math.cos(ang); uy = Math.sin(ang); d = 1; }
        else { ux = dx / d; uy = dy / d; }
        const push = (need - d) / 2;
        if (!a.fixed) { a.x -= ux * push; a.y -= uy * push; }
        if (!b.fixed) { b.x += ux * push; b.y += uy * push; }
      }
      if (!moved) break;
    }
  }

  // 矩形互斥：保证节点框之间留白，不叠在一起
  function resolveOverlaps(iters) {
    const nodes = state.nodes;
    const pad = 26;
    for (let it = 0; it < iters; it++) {
      let moved = false;
      for (let i = 0; i < nodes.length; i++) {
        const a = nodes[i];
        for (let j = i + 1; j < nodes.length; j++) {
          const b = nodes[j];
          const dx = b.x - a.x, dy = b.y - a.y;
          const ox = (a.w + b.w) / 2 + pad - Math.abs(dx);
          const oy = (a.h + b.h) / 2 + pad - Math.abs(dy);
          if (ox > 0 && oy > 0) {
            moved = true;
            if (ox < oy) {
              const s = (dx >= 0 ? 1 : -1) * ox / 2;
              if (!a.fixed) a.x -= s;
              if (!b.fixed) b.x += s;
            } else {
              const s = (dy >= 0 ? 1 : -1) * oy / 2;
              if (!a.fixed) a.y -= s;
              if (!b.fixed) b.y += s;
            }
          }
        }
      }
      if (!moved) break;
    }
  }

  // 连线标签：先偏离连线，再与节点框、其它标签互斥，避免压住节点或互相叠字
  // 曲线上取点与切线角度（t∈[0,1]）
  function curvePointAt(g, t) {
    const mt = 1 - t;
    return {
      x: mt * mt * g.x1 + 2 * mt * t * g.cx + t * t * g.x2,
      y: mt * mt * g.y1 + 2 * mt * t * g.cy + t * t * g.y2,
      // B'(t) = 2(1-t)(C-P1) + 2t(P2-C)
      dx: 2 * mt * (g.cx - g.x1) + 2 * t * (g.x2 - g.cx),
      dy: 2 * mt * (g.cy - g.y1) + 2 * t * (g.y2 - g.cy),
    };
  }

  // 标签跟随线条方向：贴着曲线放，文字旋转到切线方向（超过 ±90° 就翻转，保证不倒着看）
  function placeLabels() {
    const placed = [];
    const nodes = state.nodes.map((n) => ({ x: n.x, y: n.y, hw: n.w / 2 + 16, hh: n.h / 2 + 12 }));
    // 长线优先挑位置，短线只剩边角可选
    const order = state.edges.slice().sort((a, b) => Math.hypot(b.b.x - b.a.x, b.b.y - b.a.y) - Math.hypot(a.b.x - a.a.x, a.b.y - a.a.y));

    // 同一个节点发出的多条线：按角度排序，把标签沿半径方向错开（仍贴在各自线上）
    const fan = new Map();      // node -> [edge...]
    for (const e of state.edges) {
      if (!e.a || !e.b || e.a === e.b) continue;
      for (const n of [e.a, e.b]) {
        if (!fan.has(n)) fan.set(n, []);
        fan.get(n).push(e);
      }
    }
    const targetT = new Map();
    for (const [n, list] of fan) {
      if (list.length < 2) continue;
      const sorted = list.slice().sort((x, y) => {
        const ox = x.a === n ? x.b : x.a, oy = y.a === n ? y.b : y.a;
        return Math.atan2(ox.y - n.y, ox.x - n.x) - Math.atan2(oy.y - n.y, oy.x - n.x);
      });
      sorted.forEach((e, i) => {
        // 度数高的一端说了算，保证扇出的那一侧错开最明显
        const prev = targetT.get(e);
        if (!prev || list.length >= prev.n) {
          targetT.set(e, { n: list.length, t: 0.36 + 0.28 * (i / (sorted.length - 1)) });
        }
      });
    }

    for (const e of order) {
      // 宽度留出图标 + 计数徽标的余量，宁可比实际略宽，避让才靠谱
      const tw = textWidth(e.label, 10.5);
      e.lw = tw + (e.count > 1 ? 54 : 34);      // 避让用的宽度（含安全余量）
      e.drawW = tw + (e.count > 1 ? 44 : 24);   // 实际画出来的宽度（贴合内容）
      e.lh = 17;
      const g = curveOf(e);
      // 标签中心不能离端点太近，否则标签头会戳进节点方框里
      const edgeLen = Math.max(1, Math.hypot(e.b.x - e.a.x, e.b.y - e.a.y));
      const minT = Math.min(0.5, (e.drawW / 2 + e.a.w / 2 + 14) / edgeLen);
      const maxT = Math.max(0.5, 1 - (e.drawW / 2 + e.b.w / 2 + 14) / edgeLen);
      const t0 = Math.min(maxT, Math.max(minT, (targetT.get(e) || { t: 0.5 }).t));
      // 以扇出目标位置为中心前后试位：标签始终贴在自己的线上，只沿线条滑动
      const cands = [t0];
      for (const d of [0.06, 0.12, 0.18, 0.24, 0.3]) {
        cands.push(t0 - d, t0 + d);
      }
      let best = null;

      for (const t of cands) {
        if (t < Math.max(0.1, minT) || t > Math.min(0.9, maxT)) continue;
        const pt = curvePointAt(g, t);
        let ang = Math.atan2(pt.dy, pt.dx);
        if (ang > Math.PI / 2) ang -= Math.PI;
        else if (ang < -Math.PI / 2) ang += Math.PI;

        const ca = Math.abs(Math.cos(ang)), sa = Math.abs(Math.sin(ang));
        const hw = (e.lw * ca + e.lh * sa) / 2 + 3;
        const hh = (e.lw * sa + e.lh * ca) / 2 + 3;
        const box = { x: pt.x, y: pt.y, hw, hh };

        let score = Math.abs(t - t0) * 0.8;   // 越靠近目标位置越自然
        for (const n of nodes) {
          if (Math.abs(box.x - n.x) < box.hw + n.hw && Math.abs(box.y - n.y) < box.hh + n.hh) score += 12;
        }
        for (const o of placed) {
          if (Math.abs(box.x - o.x) < box.hw + o.hw && Math.abs(box.y - o.y) < box.hh + o.hh) score += 8;
        }
        if (!best || score < best.score) best = { t, ang, box, score };
        if (score < Math.abs(t - t0) * 0.8 + 0.01) break;  // 零碰撞就取最靠目标位置的
      }

      // 贴线仍是首选；万一某一小段横跨别的节点，允许沿法线微移半个标签高度，
      // 视觉上依然贴在线上，但不会压住节点
      if (best.score > Math.abs(best.t - t0) * 0.8 + 0.5) {
        for (const off of [8, -8, 14, -14]) {
          const pt = curvePointAt(g, best.t);
          const len = Math.hypot(pt.dx, pt.dy) || 1;
          const nx = -pt.dy / len, ny = pt.dx / len;
          const box = {
            x: pt.x + nx * off,
            y: pt.y + ny * off,
            hw: best.box.hw, hh: best.box.hh,
          };
          let score = Math.abs(off) * 0.02;
          for (const n of nodes) {
            if (Math.abs(box.x - n.x) < box.hw + n.hw && Math.abs(box.y - n.y) < box.hh + n.hh) score += 12;
          }
          for (const o of placed) {
            if (Math.abs(box.x - o.x) < box.hw + o.hw && Math.abs(box.y - o.y) < box.hh + o.hh) score += 8;
          }
          if (score < best.score) { best.score = score; best.box = box; }
          if (score <= Math.abs(off) * 0.02 + 0.01) break;
        }
      }

      // 同一对节点的第 2 条起，把标签沿法线往自己曲线外侧挪 7px：
      // 仍在线上（不到半个胶囊高），但两个胶囊不会在中间打架
      let ox = best.box.x, oy = best.box.y;
      if (e.pairIdx) {
        const pt = curvePointAt(g, best.t);
        const len = Math.hypot(pt.dx, pt.dy) || 1;
        const side = (e.bend || 0) >= 0 ? 1 : -1;
        ox += (-pt.dy / len) * 9 * side;
        oy += (pt.dx / len) * 9 * side;
      }

      e.lx = ox;
      e.ly = oy;
      e.langle = best.ang * 180 / Math.PI;
      e.lwBox = best.box.hw * 2;
      e.lhBox = best.box.hh * 2;
      placed.push(best.box);
    }
  }

  // 连线几何：二次贝塞尔，同一对节点间多条线用不同曲率分开
  function curveOf(e) {
    const a = e.a, b = e.b;
    const dx = b.x - a.x, dy = b.y - a.y;
    const dist = Math.max(1, Math.hypot(dx, dy));
    const bend = (e.bend || 0) * Math.min(110, dist * 0.3);
    const nx = -dy / dist, ny = dx / dist;
    return {
      x1: a.x, y1: a.y, x2: b.x, y2: b.y,
      cx: (a.x + b.x) / 2 + nx * bend,
      cy: (a.y + b.y) / 2 + ny * bend,
    };
  }

  // ===== 绘制 =====
  function draw() {
    if (!state) return;
    layers.edges.textContent = '';
    layers.nodes.textContent = '';
    if (layers.labels) layers.labels.textContent = '';

    // 同机虚连（仅视觉，无箭头、不参与图例/统计）
    for (const t of state.ties || []) {
      el('path', {
        d: `M${t.a.x},${t.a.y} L${t.b.x},${t.b.y}`,
        stroke: '#3ecf7f', 'stroke-opacity': .17, 'stroke-width': 1.1,
        'stroke-dasharray': '3 6', fill: 'none', class: 'ng-tie',
      }, layers.edges);
    }

    for (const e of state.edges) {
      const fam = FAMILY[e.family] || FAMILY.other;
      const g = curveOf(e);
      const grp = el('g', { class: 'ng-edge', 'data-fam': e.family }, layers.edges);

      const path = el('path', {
        d: `M${g.x1},${g.y1} Q${g.cx},${g.cy} ${g.x2},${g.y2}`,
        fill: 'none', stroke: fam.color, 'stroke-width': Math.min(3.2, 1.3 + Math.log2(1 + e.count) * 0.7),
        'stroke-opacity': .55, 'marker-end': `url(#ng-arrow-${FAMILY[e.family] ? e.family : 'other'})`,
      }, grp);
      // 细线加一条透明宽线，方便鼠标悬停
      el('path', {
        d: path.getAttribute('d'), fill: 'none', stroke: 'transparent', 'stroke-width': 14,
        class: 'ng-hit',
      }, grp);

      const lg = el('g', {
        class: 'ng-elabel',
        transform: `translate(${e.lx} ${e.ly}) rotate(${(e.langle || 0).toFixed(2)})`,
      }, layers.labels || grp);
      const dw = e.drawW || e.lw;
      el('rect', {
        x: -dw / 2, y: -e.lh / 2, width: dw, height: e.lh, rx: 8.5,
        fill: '#0d1119', stroke: fam.color, 'stroke-opacity': .45,
      }, lg);
      const use = el('use', {
        href: '#ng-ico-' + fam.icon, x: -dw / 2 + 5, y: -5, width: 10, height: 10,
      }, lg);
      use.setAttribute('style', `color:${fam.color}`);
      const t = el('text', {
        x: -dw / 2 + 18, y: 3.6, 'font-size': 10.5, fill: '#cfd9ea', class: 'ng-elabel-text',
      }, lg);
      t.textContent = e.label;
      if (e.count > 1) {
        const badge = el('text', {
          x: dw / 2 - 6, y: 3.6, 'font-size': 9.5, fill: fam.color,
          'text-anchor': 'end', 'font-weight': 600,
        }, lg);
        badge.textContent = '×' + e.count;
      }

      lg.addEventListener('pointerenter', (ev) => showTip(ev, edgeTip(e)));
      lg.addEventListener('pointermove', (ev) => moveTip(ev));
      lg.addEventListener('pointerleave', hideTip);

      e.g = grp;
      grp.addEventListener('pointerenter', (ev) => showTip(ev, edgeTip(e)));
      grp.addEventListener('pointermove', (ev) => moveTip(ev));
      grp.addEventListener('pointerleave', hideTip);
      grp.addEventListener('click', (ev) => {
        ev.stopPropagation();
        activeFamily = activeFamily === e.family ? null : e.family;
        paintFilter();
        renderLegend();
      });
    }

    for (const n of state.nodes) {
      const famColor = KIND_COLOR[n.kind] || KIND_COLOR.lan;
      const grp = el('g', { class: 'ng-node is-' + n.kind, transform: `translate(${n.x} ${n.y})` }, layers.nodes);
      el('rect', {
        x: -n.w / 2, y: -n.h / 2, width: n.w, height: n.h, rx: 9,
        fill: '#111722', stroke: famColor, 'stroke-opacity': n.kind === 'local' ? .85 : .4,
        'stroke-width': n.kind === 'local' ? 1.6 : 1.1,
      }, grp);
      el('circle', { cx: -n.w / 2 + 9, cy: 0, r: 3, fill: famColor }, grp);
      const t = el('text', {
        x: -n.w / 2 + 17, y: 4, 'font-size': 12, fill: '#e6eefc', class: 'ng-ip',
      }, grp);
      t.textContent = n.ip;

      if (n.badgeW) {
        const x0 = n.w / 2 - n.badgeW - 4;
        el('line', {
          x1: x0 - 3, y1: -n.h / 2 + 6, x2: x0 - 3, y2: n.h / 2 - 6,
          stroke: famColor, 'stroke-opacity': .28, 'stroke-width': 1,
        }, grp);
        const bt = el('text', {
          x: x0 + n.badgeW / 2, y: 3.4, 'font-size': 9.5, fill: '#9fb2cf',
          'text-anchor': 'middle', class: 'ng-badge',
        }, grp);
        bt.textContent = '◉' + n.listens.length;
      }

      grp.addEventListener('pointerenter', (ev) => showTip(ev, nodeTip(n)));
      grp.addEventListener('pointermove', (ev) => moveTip(ev));
      grp.addEventListener('pointerleave', hideTip);
      grp.addEventListener('pointerdown', (ev) => startDrag(ev, n, grp));
      grp.addEventListener('dblclick', (ev) => { ev.stopPropagation(); focusNode(n); });
    }

    paintFilter();
    renderLegend();
  }

  function paintFilter() {
    if (!state) return;
    for (const e of state.edges) {
      if (!e.g) continue;
      const dim = activeFamily && e.family !== activeFamily;
      e.g.style.opacity = dim ? 0.12 : 1;
      e.g.style.pointerEvents = dim ? 'none' : 'auto';
    }
  }

  // ===== 节点拖动 =====
  function startDrag(ev, node, grp) {
    ev.stopPropagation();
    node.fixed = true;
    const r = svg.getBoundingClientRect();
    const toLocal = (e) => ({
      x: (e.clientX - r.left - view.x) / view.k,
      y: (e.clientY - r.top - view.y) / view.k,
    });
    const p0 = toLocal(ev);
    const off = { x: node.x - p0.x, y: node.y - p0.y };
    grp.classList.add('dragging');
    grp.setPointerCapture(ev.pointerId);

    const move = (e) => {
      const p = toLocal(e);
      node.x = p.x + off.x;
      node.y = p.y + off.y;
      // 拖动时局部小跑几步，让邻居跟着动，但不整图乱跳
      simulate(3);
      resolveOverlaps(6);
      grp.setAttribute('transform', `translate(${node.x} ${node.y})`);
      updateEdgeGeometry();
    };
    const up = (e) => {
      grp.classList.remove('dragging');
      try { grp.releasePointerCapture(e.pointerId); } catch (err) {}
      grp.removeEventListener('pointermove', move);
      grp.removeEventListener('pointerup', up);
      grp.removeEventListener('pointercancel', up);
      node.fixed = false;
      simulate(60);
      resolveOverlaps(40);
      placeLabels();
      draw();
    };
    grp.addEventListener('pointermove', move);
    grp.addEventListener('pointerup', up);
    grp.addEventListener('pointercancel', up);
  }

  function updateEdgeGeometry() {
    for (const e of state.edges) {
      if (!e.g) continue;
      const g = curveOf(e);
      const paths = e.g.querySelectorAll('path');
      const d = `M${g.x1},${g.y1} Q${g.cx},${g.cy} ${g.x2},${g.y2}`;
      paths[0].setAttribute('d', d);
      if (paths[1]) paths[1].setAttribute('d', d);
      const lg = e.g.querySelector('.ng-elabel');
      if (lg) lg.setAttribute('transform', `translate(${e.lx} ${e.ly})`);
    }
    for (const n of state.nodes) {
      const g = layers.nodes.querySelector(`.ng-node[data-ip="${cssEsc(n.ip)}"]`);
      if (g) g.setAttribute('transform', `translate(${n.x} ${n.y})`);
    }
  }

  function cssEsc(s) {
    return String(s).replace(/["\\]/g, '\\$&');
  }

  function focusNode(n) {
    if (!svg) return;
    const r = svg.getBoundingClientRect();
    const k = Math.min(2.2, view.k * 1.6);
    view.k = k;
    view.x = r.width / 2 - n.x * k;
    view.y = r.height / 2 - n.y * k;
    applyTransform();
  }

  // ===== 提示气泡 =====
  function nodeTip(n) {
    const kind = n.kind === 'local' ? T('本机', 'this host') : n.kind === 'lan' ? T('内网', 'LAN') : T('外网', 'WAN');
    const rows = [`<b>${n.ip}</b> · ${kind}`];
    if (n.listens && n.listens.length) {
      const shown = n.listens.slice(0, 8).map((l) => `${svcLabel(l.service, l.port, l.proto)}/${l.proto}`);
      const more = n.listens.length > shown.length
        ? T(` … 共 ${n.listens.length} 个`, ` … ${n.listens.length} total`)
        : '';
      rows.push(T('监听：', 'Listening: ') + shown.join(isEn() ? ', ' : '、') + more);
    }
    if (n.degree) rows.push(T(`连接端点：${n.degree}`, `Peers: ${n.degree}`));
    return rows.join('<br>');
  }
  function edgeTip(e) {
    const dir = e.state ? ` · ${e.state}` : '';
    return `<b>${svcLabel(e.service, e.port, e.proto)}</b> (${e.proto}${dir})<br>${e.source} → ${e.target}` +
      (e.count > 1 ? T(`<br>合并 ${e.count} 条连接`, `<br>${e.count} connections merged`) : '');
  }
  function showTip(ev, html) {
    const tip = document.getElementById('ng-tip');
    if (!tip) return;
    tip.innerHTML = html;
    tip.classList.remove('hidden');
    moveTip(ev);
  }
  function moveTip(ev) {
    const tip = document.getElementById('ng-tip');
    if (!tip || tip.classList.contains('hidden') || !panel) return;
    const r = panel.getBoundingClientRect();
    let x = ev.clientX - r.left + 14;
    let y = ev.clientY - r.top + 16;
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    if (x + tw > r.width - 8) x = r.width - tw - 8;
    if (y + th > r.height - 8) y = r.height - th - 8;
    tip.style.left = x + 'px';
    tip.style.top = y + 'px';
  }
  function hideTip() {
    const tip = document.getElementById('ng-tip');
    if (tip) tip.classList.add('hidden');
  }

  // ===== 图例 =====
  function renderLegend() {
    const box = document.getElementById('ng-legend');
    if (!box || !state) return;
    box.textContent = '';
    const used = new Map();
    for (const e of state.edges) used.set(e.family, (used.get(e.family) || 0) + 1);
    const order = Object.keys(FAMILY).filter((f) => used.has(f));
    for (const f of order) {
      const fam = FAMILY[f];
      const chip = document.createElement('button');
      chip.className = 'ng-chip' + (activeFamily === f ? ' on' : '');
      chip.innerHTML = `<svg viewBox="0 0 16 16" width="11" height="11" style="color:${fam.color}">` +
        `<use href="#ng-ico-${fam.icon}" x="0" y="0" width="16" height="16"></use></svg><span>${isEn() ? fam.en : fam.name}</span>` +
        `<i>${used.get(f)}</i>`;
      chip.addEventListener('click', () => {
        activeFamily = activeFamily === f ? null : f;
        paintFilter();
        renderLegend();
      });
      box.appendChild(chip);
    }
  }

  // ===== 数据装载 =====
  function prepare(g) {
    const width = Math.max(320, svg.clientWidth || 640);
    const height = Math.max(240, svg.clientHeight || 420);
    const nodes = (g.nodes || []).map((n) => {
      const label = n.ip;
      const listens = n.listens || [];
      const badgeW = listens.length ? 12 + String(listens.length).length * 6.6 : 0;
      return {
        ip: n.ip, kind: n.kind || 'lan', degree: n.degree || 0, listens,
        w: textWidth(label, 12) + 32 + (badgeW ? badgeW + 8 : 0), h: 26, badgeW,
        x: 0, y: 0, dx: 0, dy: 0, fixed: false,
      };
    });
    const byIP = new Map(nodes.map((n) => [n.ip, n]));

    // 同一对节点之间多条线时，靠曲率把它们分开
    // 同一对节点之间多条线时，靠曲率把它们分开
    const pairCount = new Map();
    const edges = [];
    for (const e of g.edges || []) {
      const a = byIP.get(e.source), b = byIP.get(e.target);
      if (!a || !b) continue;
      const key = [e.source, e.target].sort().join('|');
      const idx = pairCount.get(key) || 0;
      pairCount.set(key, idx + 1);
      const bends = [0, 0.75, -0.75, 1.15, -1.15, 1.5, -1.5];
      edges.push({
        ...e, a, b,
        bend: bends[idx % bends.length],
        pairIdx: idx,
        label: svcLabel(e.service, e.port, e.proto),
        ideal: 150 + (a.w + b.w) / 2 * 0.45 + Math.min(60, idx * 12),
      });
    }
    // 同一台机器有多个 IP（多网卡）时，用一条虚线把它们连起来，避免看成两台独立主机
    const locals = nodes.filter((x) => x.kind === 'local');
    const ties = [];
    for (let i = 0; i + 1 < locals.length; i++) ties.push({ a: locals[i], b: locals[i + 1] });

    state = { nodes, edges, ties, host: g.host || '', stats: g.stats || {}, note: g.note || '', width, height };
    view.k = 1; view.x = 0; view.y = 0;
  }

  function render() {
    if (!state) return;
    const sub = document.getElementById('ng-sub');
    const stats = document.getElementById('ng-stats');
    if (sub) sub.textContent = state.host || '';
    if (stats) {
      const s = state.stats;
      const bits = [T(`${state.nodes.length} 节点`, `${state.nodes.length} nodes`),
        T(`${state.edges.length} 连线`, `${state.edges.length} links`)];
      if (s.established) bits.push(T(`${s.established} 条已建立`, `${s.established} established`));
      if (s.listens) bits.push(T(`${s.listens} 个监听`, `${s.listens} listening`));
      stats.textContent = bits.join(' · ');
    }
    const loading = document.getElementById('ng-loading');
    if (loading) loading.classList.add('hidden');
    svg.classList.remove('hidden');

    if (!state.nodes.length) {
      showEmpty(state.note || T('远端没有可展示的连接', 'No connections to show'));
      return;
    }
    altClear();
    relayout();
    draw();
    fitView();
    if (state.note) showEmpty(state.note, true);
  }

  let emptyBox = null;
  function altClear() {
    if (emptyBox) { emptyBox.remove(); emptyBox = null; }
  }
  function showEmpty(msg, asNote) {
    altClear();
    if (!asNote) { svg.classList.add('hidden'); }
    emptyBox = document.createElement('div');
    emptyBox.className = 'ng-empty' + (asNote ? ' is-note' : '');
    emptyBox.textContent = msg;
    panel.querySelector('.ng-body').appendChild(emptyBox);
  }

  function fitView() {
    if (!state || !state.nodes.length || !svg) return;
    const r = svg.getBoundingClientRect();
    if (!r.width || !r.height) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of state.nodes) {
      minX = Math.min(minX, n.x - n.w / 2); maxX = Math.max(maxX, n.x + n.w / 2);
      minY = Math.min(minY, n.y - n.h / 2); maxY = Math.max(maxY, n.y + n.h / 2);
    }
    for (const e of state.edges) {
      if (!e.lwBox) continue;
      minX = Math.min(minX, e.lx - e.lwBox / 2); maxX = Math.max(maxX, e.lx + e.lwBox / 2);
      minY = Math.min(minY, e.ly - e.lhBox / 2); maxY = Math.max(maxY, e.ly + e.lhBox / 2);
    }
    const pad = 40;
    const k = Math.min(1.35, Math.max(0.4, Math.min((r.width - pad * 2) / (maxX - minX || 1), (r.height - pad * 2) / (maxY - minY || 1))));
    view.k = k;
    view.x = r.width / 2 - ((minX + maxX) / 2) * k;
    view.y = r.height / 2 - ((minY + maxY) / 2) * k;
    applyTransform();
  }

  // ===== 对外接口 =====
  async function refresh() {
    if (!state || !state.connId) return;
    await load(state.connId, state.name);
  }

  async function load(connId, name) {
    if (!panel) buildPanel();
    if (!panel) return;
    const loading = document.getElementById('ng-loading');
    const stats = document.getElementById('ng-stats');
    if (loading) { loading.classList.remove('hidden'); loading.textContent = T('正在采集远端连接…', 'Collecting remote sockets…'); }
    svg.classList.add('hidden');
    altClear();

    if (abortCtl) abortCtl.abort();
    abortCtl = new AbortController();
    try {
      const res = await fetch(`/api/ssh/${connId}/netgraph`, { signal: abortCtl.signal });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
      prepare(data);
      state.connId = connId;
      state.name = name || '';
      render();
      if (state.stats && state.stats.sockets === 0 && !state.nodes.length) {
        showEmpty(data.note || '远端没有可展示的连接');
      }
    } catch (e) {
      if (e.name === 'AbortError') return;
      if (loading) {
        loading.classList.remove('hidden');
        loading.textContent = '采集失败：' + (e.message || e);
      }
      if (stats) stats.textContent = '';
      svg.classList.add('hidden');
    }
  }

  function open(connId, name) {
    if (!panel) buildPanel();
    if (!panel) return;
    panel.classList.remove('hidden');
    panel.style.left = '';
    panel.style.top = '';
    panel.style.right = '';
    if (!svg.clientWidth) {
      // 首次打开时面板还没布局完成，等一帧再取尺寸
      requestAnimationFrame(() => { if (state) { state.width = svg.clientWidth || 640; state.height = svg.clientHeight || 420; } });
    }
    load(connId, name);
  }

  function close() {
    if (abortCtl) { abortCtl.abort(); abortCtl = null; }
    if (panel) panel.classList.add('hidden');
    hideTip();
  }

  function isOpen() {
    return !!(panel && !panel.classList.contains('hidden'));
  }

  window.RCMNetgraph = { open, close, isOpen, refresh };
})();
