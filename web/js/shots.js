// 卡片缩略图的「历史截图幻灯」：每张卡片显示该连接最近一次的画面，
// 隔一会儿用随机的 CSS 过渡切到更早的一张，循环播放。
// 历史张数由工作区设置 screenshot_keep 决定（0 = 不保留截图，卡片退回图标）。
(function () {
  'use strict';

  const EFFECTS = [
    'fx-fade', 'fx-slide-l', 'fx-slide-r', 'fx-slide-u', 'fx-slide-d',
    'fx-zoom-in', 'fx-zoom-out', 'fx-flip-y', 'fx-flip-x',
    'fx-wipe', 'fx-iris', 'fx-blur', 'fx-spin', 'fx-glitch',
  ];
  const MIN_TICK = 6000;
  const TICK_JITTER = 4500;

  const lists = new Map();     // connId -> [url 从新到旧]
  const timers = new Map();    // connId -> interval
  let keep = 30;
  let loadSeq = 0;

  function api(path, opts) {
    return fetch(path, Object.assign({ cache: 'no-store' }, opts || {}));
  }

  async function loadAll() {
    const seq = ++loadSeq;
    try {
      const r = await api('/api/screenshots');
      if (r.status === 401 || !r.ok) return;
      const d = await r.json();
      if (seq !== loadSeq) return;      // 期间又有新的加载请求，丢弃旧结果
      keep = Number.isFinite(d.keep) ? d.keep : keep;
      lists.clear();
      Object.keys(d.items || {}).forEach((id) => lists.set(id, d.items[id].slice()));
    } catch (e) { /* 接口不可用时保持现状 */ }
  }

  function urlsFor(connId, fallback) {
    const l = lists.get(connId);
    if (l && l.length) return l.slice();
    if (fallback) return [stripQuery(fallback)];
    return [];
  }

  function stripQuery(u) {
    if (!u) return '';
    const i = u.indexOf('?');
    return i < 0 ? u : u.slice(0, i);
  }

  function imgUrl(u) {
    // 截图文件名已带纳秒时间戳，无需再加缓存破坏参数
    return `url('${stripQuery(u)}')`;
  }

  function stopTimer(connId) {
    const t = timers.get(connId);
    if (t) { clearTimeout(t); timers.delete(connId); }
  }

  function stopAll() {
    timers.forEach((t) => clearTimeout(t));
    timers.clear();
  }

  function pickEffect(prev) {
    let e = EFFECTS[Math.floor(Math.random() * EFFECTS.length)];
    if (e === prev) e = EFFECTS[(EFFECTS.indexOf(e) + 1 + Math.floor(Math.random() * 3)) % EFFECTS.length];
    return e;
  }

  function makeLayer() {
    const d = document.createElement('div');
    d.className = 'card-slide';
    return d;
  }

  // 把卡片缩略图接上幻灯：两个图层交替，随机过渡
  function attach(card, connId, fallbackUrl) {
    if (!card) return;
    const bg = card.querySelector('.card-bg');
    if (!bg) return;
    stopTimer(connId);

    const urls = urlsFor(connId, fallbackUrl);
    if (!urls.length) {
      // 没有历史截图：保持图标态
      card.classList.add('no-screenshot');
      bg.querySelectorAll('.card-slide').forEach((n) => n.remove());
      bg.style.backgroundImage = '';
      if (!bg.dataset.typeIcon) {
        const badge = card.querySelector('.card-type-badge');
        const t = badge ? badge.textContent.trim().toLowerCase() : '';
        bg.dataset.typeIcon = t === 'vnc' ? '🖱' : t === 'rdp' ? '🪟' : t === 'netcat' ? '🛰' : '🖥';
      }
      bg.dataset.conn = connId;
      return;
    }

    card.classList.remove('no-screenshot');
    bg.style.backgroundImage = '';
    bg.dataset.conn = connId;
    bg.querySelectorAll('.card-slide').forEach((n) => n.remove());

    const base = makeLayer();
    const top = makeLayer();
    base.style.backgroundImage = imgUrl(urls[0]);
    base.classList.add('is-base');
    top.classList.add('is-hidden');
    bg.appendChild(base);
    bg.appendChild(top);

    if (urls.length < 2 || keep === 0) return;

    let idx = 0;
    let prevEffect = '';
    const schedule = (delay) => {
      timers.set(connId, setTimeout(tick, delay));
    };
    const tick = () => {
      if (document.hidden) { schedule(MIN_TICK); return; }
      idx = (idx + 1) % urls.length;
      prevEffect = pickEffect(prevEffect);
      top.style.backgroundImage = imgUrl(urls[idx]);
      top.className = 'card-slide ' + prevEffect;
      const done = () => {
        top.removeEventListener('animationend', done);
        base.style.backgroundImage = imgUrl(urls[idx]);
        top.className = 'card-slide is-hidden';
        top.style.backgroundImage = '';
        schedule(MIN_TICK + Math.random() * TICK_JITTER);
      };
      top.addEventListener('animationend', done);
      // 动画被浏览器丢弃（例如标签页在后台）时的兜底
      setTimeout(() => {
        if (top.classList.contains('is-hidden')) return;
        done();
      }, 2600);
    };
    // 每张卡片起始时间错开，避免整墙同时闪
    schedule(MIN_TICK * 0.5 + Math.random() * TICK_JITTER);
  }

  // 新截图落盘后：插到列表头，并让该卡片立刻显示这张
  function onNewShot(connId, url) {
    if (!url) return;
    const l = lists.get(connId) || [];
    const clean = stripQuery(url);
    l.unshift(clean);
    if (keep > 0 && l.length > keep) l.length = keep;
    if (keep === 0) l.length = 0;
    lists.set(connId, l);
    const card = document.querySelector(`.card[data-id="${CSS.escape(connId)}"]`);
    if (card) attach(card, connId, clean);
  }

  // 设置里把保留张数改成 0：所有卡片退回图标态
  function dropAll() {
    stopAll();
    lists.clear();
    document.querySelectorAll('#card-grid .card .card-bg').forEach((bg) => {
      bg.querySelectorAll('.card-slide').forEach((n) => n.remove());
      bg.style.backgroundImage = '';
      const card = bg.closest('.card');
      if (card) card.classList.add('no-screenshot');
    });
  }

  function getKeep() { return keep; }
  function setKeep(n) { keep = Number.isFinite(n) ? n : keep; }
  function urlsOf(connId) { return (lists.get(connId) || []).slice(); }

  window.RCMShots = {
    loadAll, attach, onNewShot, dropAll, stopAll, stopTimer,
    getKeep, setKeep, urlsOf,
  };
})();
