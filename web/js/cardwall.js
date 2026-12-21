// 长按 Ctrl：把连接卡片铺成一圈会慢慢自转的 3D 卡片墙。
// 卡片本身还是原来那些 DOM 节点，所以点击进连接、⚙ 编辑、✕ 删除全部照旧；
// 只是换个容器、加一层环形布局。Esc / 右上角 ✕ / 再长按一次 Ctrl 退出。
(function () {
  'use strict';

  const LONG_PRESS_MS = 650;
  const DEFAULT_SPEED = 4.5;    // 度/秒，慢速自转（80 秒一圈）
  const SPEED_KEY = 'rcm.wallSpeed';
  const CARD_W = 320;
  let speed = readSpeed();

  let active = false;
  let overlay = null;
  let stage = null;
  let ring = null;
  let raf = 0;
  let angle = 0;
  let lastTs = 0;
  let radius = 520;
  let radiusScale = 1;
  let paused = false;
  let drag = null;
  let movedPx = 0;
  let slots = [];
  let order = [];
  let holdTimer = 0;

  const reduced = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function readSpeed() {
    try {
      const v = parseFloat(localStorage.getItem(SPEED_KEY));
      if (Number.isFinite(v) && v >= 0) return Math.min(30, v);
    } catch (e) { /* 隐私模式 */ }
    return DEFAULT_SPEED;
  }

  function setSpeed(v) {
    const n = Math.min(30, Math.max(0, Number(v)));
    speed = Number.isFinite(n) ? n : DEFAULT_SPEED;
  }

  const tr = (key, fallback) => {
    try {
      const v = window.t && window.t(key);
      return v && v !== key ? v : fallback;   // I18N.t 缺键时返回键名本身
    } catch (e) { return fallback; }
  };

  // ---------- 长按 Ctrl 手势 ----------
  function onKeyDown(e) {
    if (e.key === 'Control' && !e.repeat) {
      if (blockedForGesture()) return;
      clearTimeout(holdTimer);
      holdTimer = setTimeout(() => { holdTimer = 0; toggle(); }, LONG_PRESS_MS);
      return;
    }
    // 长按期间按了别的键（比如 Ctrl+C），说明不是要用这个手势
    if (holdTimer) { clearTimeout(holdTimer); holdTimer = 0; }
  }

  function onKeyUp(e) {
    if (e.key === 'Control' && holdTimer) {
      clearTimeout(holdTimer);
      holdTimer = 0;
    }
  }

  // 终端里按着 Ctrl 打 readline 快捷键很常见，有会话或弹窗时不抢这个手势
  function blockedForGesture() {
    if (document.querySelector('.modal:not(.hidden)')) return true;
    const viewer = document.getElementById('session-viewer');
    if (viewer && !viewer.classList.contains('hidden')) return true;
    const auth = document.getElementById('auth-overlay');
    if (auth && !auth.classList.contains('hidden')) return true;
    return false;
  }

  // ---------- 进出 ----------
  function toggle() {
    if (active) exit();
    else enter();
  }

  function collectCards() {
    const grid = document.getElementById('card-grid');
    if (!grid) return [];
    return Array.from(grid.children).filter((el) => el.classList && el.classList.contains('card'));
  }

  function enter() {
    if (active) return;
    const cards = collectCards().filter((c) => !c.classList.contains('card-filtered-out'));
    if (!cards.length) return;
    if (window.RCMShots && window.RCMShots.stopAll) window.RCMShots.stopAll();

    overlay = document.createElement('div');
    overlay.className = 'card-wall';
    overlay.id = 'card-wall';
    const title = tr('wall.title', '3D 卡片墙');
    const tip = tr('wall.tip', '拖动旋转 · 滚轮缩放 · 悬停暂停 · 点击进入 · Esc 退出');
    const closeLabel = tr('wall.close', '退出卡片墙（Esc）');
    overlay.innerHTML = `
      <div class="wall-hud">
        <span class="wall-hud-title">${title}</span>
        <span class="wall-hud-tip">${tip}</span>
        <button class="wall-close" type="button" title="${closeLabel}" aria-label="${closeLabel}">✕</button>
      </div>
      <div class="wall-stage"><div class="wall-ring"></div></div>`;
    document.body.appendChild(overlay);
    stage = overlay.querySelector('.wall-stage');
    ring = overlay.querySelector('.wall-ring');

    order = cards.slice();
    slots = [];
    const n = cards.length;
    layout();

    cards.forEach((card, i) => {
      const slot = document.createElement('div');
      slot.className = 'wall-slot';
      slot.dataset.idx = String(i);
      slot.dataset.baseAngle = String((360 / n) * i);
      slot.style.transform = `rotateY(${(360 / n) * i}deg) translateZ(${radius}px)`;
      slot.appendChild(card);           // 移动节点，事件监听器原样保留
      ring.appendChild(slot);
      slots.push(slot);
    });

    overlay.querySelector('.wall-close').addEventListener('click', (e) => {
      e.stopPropagation();
      exit();
    });
    bindInteractions();
    document.body.classList.add('card-wall-on');
    active = true;
    angle = 0;
    lastTs = 0;
    paused = false;
    loop(0);
  }

  function layout() {
    const n = Math.max(order.length || collectCards().length, 1);
    const stepRad = (2 * Math.PI) / n;
    const fit = n > 2 ? (CARD_W / 2) / Math.tan(Math.PI / n) + 90 : 480;
    radius = Math.max(470, fit);
    if (ring && slots.length) {
      const step = 360 / slots.length;
      slots.forEach((s, i) => {
        s.style.transform = `rotateY(${step * i}deg) translateZ(${radius * radiusScale}px)`;
      });
    }
  }

  function exit() {
    if (!active) return;
    active = false;
    cancelAnimationFrame(raf);
    raf = 0;
    document.body.classList.remove('card-wall-on');
    const grid = document.getElementById('card-grid');
    if (grid) {
      order.forEach((card) => {
        card.style.transform = '';
        grid.appendChild(card);
      });
    }
    if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
    overlay = stage = ring = null;
    slots = [];
    order = [];
    drag = null;
    paused = false;
    // 回到网格后重启幻灯
    try { window.dispatchEvent(new CustomEvent('rcm:cards-shown')); } catch (e) { /* ignore */ }
  }

  function loop(ts) {
    if (!active) return;
    if (!lastTs) lastTs = ts;
    const dt = Math.min(0.05, (ts - lastTs) / 1000);
    lastTs = ts;
    if (!paused && !drag && !reduced() && speed > 0) angle += speed * dt;
    if (ring) {
      ring.style.transform = `rotateX(-4deg) rotateY(${angle}deg)`;
      updateFacing();
    }
    raf = requestAnimationFrame(loop);
  }

  // 只让面向观众的那半圈可见，背面卡片隐藏（否则会看到反字）
  function updateFacing() {
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      const base = parseFloat(slot.dataset.baseAngle || '0');
      let a = (base + angle) % 360;
      if (a > 180) a -= 360;
      if (a < -180) a += 360;
      const back = Math.abs(a) > 90;
      if (slot.classList.contains('is-back') !== back) slot.classList.toggle('is-back', back);
    }
  }

  function bindInteractions() {
    // 悬停暂停：想点某张卡时它就不转了
    ring.addEventListener('pointerover', (e) => {
      if (e.target.closest('.card')) paused = true;
    });
    ring.addEventListener('pointerout', (e) => {
      if (e.target.closest('.card') && !e.relatedTarget?.closest?.('.card')) paused = false;
    });

    // 拖动旋转；位移超过阈值就把这次点击吞掉
    stage.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (e.target.closest('.icon-btn, .wall-close')) return;
      drag = { x: e.clientX, angle };
      movedPx = 0;
      try { stage.setPointerCapture?.(e.pointerId); } catch (err) { /* 合成事件没有真实 pointerId */ }
    });
    stage.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x;
      movedPx = Math.max(movedPx, Math.abs(dx));
      angle = drag.angle - dx * 0.28;
    });
    const endDrag = () => {
      if (!drag) return;
      drag = null;
      // 拖完继续自转，但别立刻把刚挪到的卡转走
      paused = true;
      setTimeout(() => { paused = false; }, 1200);
    };
    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', endDrag);
    stage.addEventListener('click', (e) => {
      if (movedPx > 8) { e.preventDefault(); e.stopPropagation(); movedPx = 0; return; }
      movedPx = 0;
      // 点卡片就是要进连接：退出墙，让会话界面干净地全屏打开
      if (e.target.closest('.card') && !e.target.closest('.icon-btn')) {
        setTimeout(exit, 0);
      }
    }, true);

    stage.addEventListener('wheel', (e) => {
      e.preventDefault();
      radiusScale = Math.min(1.9, Math.max(0.55, radiusScale + (e.deltaY > 0 ? -0.06 : 0.06)));
      layout();
    }, { passive: false });

    overlay.addEventListener('click', (e) => {
      // 点空白处不退出，避免误触；只认 ✕ / Esc
      e.stopPropagation();
    });
  }

  function onDocKey(e) {
    if (!active) return;
    if (e.key === 'Escape') { e.preventDefault(); exit(); return; }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      paused = true;
      angle += e.key === 'ArrowLeft' ? -12 : 12;
      setTimeout(() => { paused = false; }, 1200);
    }
  }

  function onResize() {
    if (!active) return;
    layout();
  }

  document.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('keyup', onKeyUp, true);
  document.addEventListener('keydown', onDocKey);
  window.addEventListener('resize', onResize);
  // 重新渲染卡片 / 打开会话前退出，避免节点被搬走
  window.addEventListener('rcm:cards-before-render', () => { if (active) exit(); });

  window.RCMWall = {
    enter, exit, toggle,
    isActive: () => active,
    speed: () => speed,
    setSpeed,
  };
})();
