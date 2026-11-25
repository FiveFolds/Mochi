/**
 * Mochi Motion Engine — Web Animations API (WAAPI) + Lenis integration.
 *
 * Self-hosted Lenis under /static/vendor/ (CSP-compliant, zero CDN).
 * Gracefully no-ops in headless DOM shims or when prefers-reduced-motion is enabled.
 */

const EASE_OUT_CUBIC = 'cubic-bezier(0.215, 0.61, 0.355, 1)';
const EASE_OUT_QUAD = 'cubic-bezier(0.25, 0.46, 0.45, 0.94)';
const EASE_OUT_BACK = 'cubic-bezier(0.34, 1.56, 0.64, 1)';

const lenisInstances = new Map();
let rafId = null;
let rafStartedAt = 0;

function hasDom() {
  return typeof window !== 'undefined' && typeof document !== 'undefined' && Boolean(document.documentElement);
}

function reducedMotion() {
  if (!hasDom() || typeof window.matchMedia !== 'function') return true;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function getLenisCtor() {
  return hasDom() && typeof window.Lenis === 'function' ? window.Lenis : null;
}

function play(el, keyframes, options) {
  if (!el || typeof el.animate !== 'function') return;
  try {
    el.animate(keyframes, { fill: 'none', ...options });
  } catch {
    /* ignore partial DOM shims */
  }
}

function clockMs(frameTime) {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return typeof frameTime === 'number' ? frameTime : performance.now();
  }
  return Date.now();
}

function stopRafLoop() {
  if (rafId === null) return;
  if (hasDom() && typeof window.cancelAnimationFrame === 'function') {
    window.cancelAnimationFrame(rafId);
  }
  rafId = null;
}

function tick(frameTime) {
  rafId = null;
  if (!lenisInstances.size) return;
  const elapsed = clockMs(frameTime) - rafStartedAt;
  const ms = elapsed > 0 ? elapsed : 0;
  for (const inst of lenisInstances.values()) {
    try {
      inst.raf(ms);
    } catch {
      /* ignore */
    }
  }
  if (lenisInstances.size > 0 && hasDom() && typeof window.requestAnimationFrame === 'function') {
    rafId = window.requestAnimationFrame(tick);
  }
}

function startRafLoop() {
  if (rafId !== null || !lenisInstances.size) return;
  if (!hasDom() || typeof window.requestAnimationFrame !== 'function') return;
  rafStartedAt = clockMs();
  rafId = window.requestAnimationFrame(tick);
}

export function attachSmoothScroll(el) {
  if (!el || reducedMotion()) return null;
  const Lenis = getLenisCtor();
  if (!Lenis) return null;
  if (lenisInstances.has(el)) {
    const existing = lenisInstances.get(el);
    try {
      existing.resize();
    } catch {
      /* ignore */
    }
    startRafLoop();
    return existing;
  }
  try {
    const inst = new Lenis({
      wrapper: el,
      content: el,
      lerp: 0.12,
      duration: 0.9,
      smoothWheel: true,
      wheelMultiplier: 1,
      touchMultiplier: 1.5,
      autoRaf: false,
    });
    lenisInstances.set(el, inst);
    startRafLoop();
    return inst;
  } catch {
    return null;
  }
}

export function refreshSmoothScroll() {
  for (const [el, inst] of lenisInstances.entries()) {
    if (!el.isConnected) {
      try {
        inst.destroy();
      } catch {
        /* ignore */
      }
      lenisInstances.delete(el);
      continue;
    }
    try {
      inst.resize();
    } catch {
      /* ignore */
    }
  }
  if (lenisInstances.size === 0) {
    stopRafLoop();
  }
}

export function scrollContainerToBottom(el) {
  if (!el) return;
  const inst = lenisInstances.get(el);
  if (inst && typeof inst.scrollTo === 'function') {
    try {
      inst.resize();
      inst.scrollTo(el.scrollHeight, { immediate: false, duration: 0.45 });
      return;
    } catch {
      /* fallback */
    }
  }
  el.scrollTop = el.scrollHeight;
}

export function animateShellEntrance() {
  if (!hasDom() || reducedMotion()) return;
  const login = document.getElementById('loginScreen');
  if (login && !login.hidden) {
    const card = login.querySelector('.login-card, .login-wrap');
    if (card) {
      play(
        card,
        [
          { opacity: 0, transform: 'translateY(18px) scale(0.97)' },
          { opacity: 1, transform: 'translateY(0) scale(1)' },
        ],
        { duration: 420, easing: EASE_OUT_CUBIC },
      );
    }
    return;
  }

  const sidebar = document.getElementById('sidebar');
  const topbar = document.querySelector('#mainPanel .topbar');
  const composer = document.querySelector('.composer-shell');
  const navItems = document.querySelectorAll('#sidebar .nav-item, #sidebar .session-item');

  if (sidebar) {
    play(
      sidebar,
      [
        { opacity: 0, transform: 'translateX(-12px)' },
        { opacity: 1, transform: 'translateX(0)' },
      ],
      { duration: 360, easing: EASE_OUT_CUBIC },
    );
  }
  if (topbar) {
    play(
      topbar,
      [
        { opacity: 0, transform: 'translateY(-8px)' },
        { opacity: 1, transform: 'translateY(0)' },
      ],
      { duration: 320, easing: EASE_OUT_CUBIC },
    );
  }
  if (composer) {
    play(
      composer,
      [
        { opacity: 0, transform: 'translateY(12px)' },
        { opacity: 1, transform: 'translateY(0)' },
      ],
      { duration: 360, delay: 50, easing: EASE_OUT_CUBIC },
    );
  }
  if (navItems.length) {
    Array.from(navItems).slice(0, 14).forEach((el, index) => {
      play(
        el,
        [
          { opacity: 0, transform: 'translateX(-6px)' },
          { opacity: 1, transform: 'translateX(0)' },
        ],
        { duration: 260, delay: 40 + index * 18, easing: EASE_OUT_QUAD },
      );
    });
  }
}

export function animatePageEnter(root) {
  if (!root) return;
  refreshSmoothScroll();
  if (!hasDom() || reducedMotion()) return;

  const header = root.querySelector('.dp-header');
  const targets = Array.from(
    root.querySelectorAll('.dp-metric-tile, .dp-card, .dp-divided-row, .dp-empty-box, .dp-table tbody tr, .dp-console'),
  ).slice(0, 24);

  if (header) {
    play(
      header,
      [
        { opacity: 0, transform: 'translateY(-6px)' },
        { opacity: 1, transform: 'translateY(0)' },
      ],
      { duration: 240, easing: EASE_OUT_QUAD },
    );
  }
  if (targets.length) {
    targets.forEach((el, index) => {
      play(
        el,
        [
          { opacity: 0, transform: 'translateY(10px)' },
          { opacity: 1, transform: 'translateY(0)' },
        ],
        { duration: 320, delay: index * 25, easing: EASE_OUT_CUBIC },
      );
    });
  }
}

export function animateMessage(el) {
  if (!el || !hasDom() || reducedMotion()) return;
  play(
    el,
    [
      { opacity: 0, transform: 'translateY(10px) scale(0.99)' },
      { opacity: 1, transform: 'translateY(0) scale(1)' },
    ],
    { duration: 280, easing: EASE_OUT_CUBIC },
  );
  refreshSmoothScroll();
}

export function animateModalOpen(backdrop, card) {
  if (!hasDom() || reducedMotion()) return;
  if (backdrop) {
    play(
      backdrop,
      [{ opacity: 0 }, { opacity: 1 }],
      { duration: 180, easing: EASE_OUT_QUAD },
    );
  }
  if (card) {
    play(
      card,
      [
        { opacity: 0, transform: 'translateY(12px) scale(0.96)' },
        { opacity: 1, transform: 'translateY(0) scale(1)' },
      ],
      { duration: 260, easing: EASE_OUT_CUBIC },
    );
  }
}

export function animatePopoverOpen(el) {
  if (!el || !hasDom() || reducedMotion()) return;
  play(
    el,
    [
      { opacity: 0, transform: 'translateY(-6px) scale(0.97)' },
      { opacity: 1, transform: 'translateY(0) scale(1)' },
    ],
    { duration: 200, easing: EASE_OUT_CUBIC },
  );
}

export function animatePulse(el) {
  if (!el || !hasDom() || reducedMotion()) return;
  play(
    el,
    [{ transform: 'scale(0.95)' }, { transform: 'scale(1)' }],
    { duration: 280, easing: EASE_OUT_BACK },
  );
}

export function initMotion() {
  if (!hasDom()) return;
  const dashPage = document.getElementById('dashPage');
  const messages = document.getElementById('messages');
  if (dashPage) attachSmoothScroll(dashPage);
  if (messages) attachSmoothScroll(messages);
  animateShellEntrance();
}
