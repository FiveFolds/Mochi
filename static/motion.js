/**
 * Mochi Motion Engine — GSAP + Lenis integration.
 *
 * Self-hosted under /static/vendor/ (CSP-compliant, zero CDN).
 * Gracefully no-ops in headless DOM shims or when prefers-reduced-motion is enabled.
 */

const lenisInstances = new Map();
let tickerWired = false;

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

function getGsap() {
  return hasDom() && window.gsap ? window.gsap : null;
}

function getLenisCtor() {
  return hasDom() && typeof window.Lenis === 'function' ? window.Lenis : null;
}

function wireTicker() {
  if (tickerWired) return;
  const gsap = getGsap();
  if (!gsap || !gsap.ticker) return;
  tickerWired = true;
  gsap.ticker.add((time) => {
    const ms = time * 1000;
    for (const inst of lenisInstances.values()) {
      try {
        inst.raf(ms);
      } catch {
        /* ignore */
      }
    }
  });
  if (typeof gsap.ticker.lagSmoothing === 'function') {
    gsap.ticker.lagSmoothing(0);
  }
}

export function attachSmoothScroll(el) {
  if (!el || reducedMotion()) return null;
  const Lenis = getLenisCtor();
  if (!Lenis) return null;
  if (lenisInstances.has(el)) {
    try {
      lenisInstances.get(el).resize();
    } catch {
      /* ignore */
    }
    return lenisInstances.get(el);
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
    wireTicker();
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
  const gsap = getGsap();
  if (!gsap || reducedMotion()) return;
  const login = document.getElementById('loginScreen');
  if (login && !login.hidden) {
    const card = login.querySelector('.login-card, .login-wrap');
    if (card) {
      gsap.fromTo(
        card,
        { opacity: 0, y: 18, scale: 0.97 },
        { opacity: 1, y: 0, scale: 1, duration: 0.42, ease: 'power3.out', clearProps: 'transform,opacity' },
      );
    }
    return;
  }

  const sidebar = document.getElementById('sidebar');
  const topbar = document.querySelector('#mainPanel .topbar');
  const composer = document.querySelector('.composer-shell');
  const navItems = document.querySelectorAll('#sidebar .nav-item, #sidebar .session-item');

  if (sidebar) {
    gsap.fromTo(
      sidebar,
      { opacity: 0, x: -12 },
      { opacity: 1, x: 0, duration: 0.36, ease: 'power3.out', clearProps: 'transform,opacity' },
    );
  }
  if (topbar) {
    gsap.fromTo(
      topbar,
      { opacity: 0, y: -8 },
      { opacity: 1, y: 0, duration: 0.32, ease: 'power3.out', clearProps: 'transform,opacity' },
    );
  }
  if (composer) {
    gsap.fromTo(
      composer,
      { opacity: 0, y: 12 },
      { opacity: 1, y: 0, duration: 0.36, delay: 0.05, ease: 'power3.out', clearProps: 'transform,opacity' },
    );
  }
  if (navItems.length) {
    gsap.fromTo(
      Array.from(navItems).slice(0, 14),
      { opacity: 0, x: -6 },
      { opacity: 1, x: 0, duration: 0.26, stagger: 0.018, delay: 0.04, ease: 'power2.out', clearProps: 'transform,opacity' },
    );
  }
}

export function animatePageEnter(root) {
  if (!root) return;
  refreshSmoothScroll();
  const gsap = getGsap();
  if (!gsap || reducedMotion()) return;

  const header = root.querySelector('.dp-header');
  const targets = Array.from(
    root.querySelectorAll('.dp-metric-tile, .dp-card, .dp-divided-row, .dp-empty-box, .dp-table tbody tr, .dp-console'),
  ).slice(0, 24);

  if (header) {
    gsap.fromTo(
      header,
      { opacity: 0, y: -6 },
      { opacity: 1, y: 0, duration: 0.24, ease: 'power2.out', clearProps: 'transform,opacity' },
    );
  }
  if (targets.length) {
    gsap.fromTo(
      targets,
      { opacity: 0, y: 10 },
      {
        opacity: 1,
        y: 0,
        duration: 0.32,
        stagger: 0.025,
        ease: 'power3.out',
        clearProps: 'transform,opacity',
      },
    );
  }
}

export function animateMessage(el) {
  if (!el) return;
  const gsap = getGsap();
  if (!gsap || reducedMotion()) return;
  gsap.fromTo(
    el,
    { opacity: 0, y: 10, scale: 0.99 },
    { opacity: 1, y: 0, scale: 1, duration: 0.28, ease: 'power3.out', clearProps: 'transform,opacity' },
  );
  refreshSmoothScroll();
}

export function animateModalOpen(backdrop, card) {
  const gsap = getGsap();
  if (!gsap || reducedMotion()) return;
  if (backdrop) {
    gsap.fromTo(backdrop, { opacity: 0 }, { opacity: 1, duration: 0.18, ease: 'power2.out', clearProps: 'opacity' });
  }
  if (card) {
    gsap.fromTo(
      card,
      { opacity: 0, y: 12, scale: 0.96 },
      { opacity: 1, y: 0, scale: 1, duration: 0.26, ease: 'power3.out', clearProps: 'transform,opacity' },
    );
  }
}

export function animatePopoverOpen(el) {
  if (!el) return;
  const gsap = getGsap();
  if (!gsap || reducedMotion()) return;
  gsap.fromTo(
    el,
    { opacity: 0, y: -6, scale: 0.97 },
    { opacity: 1, y: 0, scale: 1, duration: 0.2, ease: 'power3.out', clearProps: 'transform,opacity' },
  );
}

export function animatePulse(el) {
  if (!el) return;
  const gsap = getGsap();
  if (!gsap || reducedMotion()) return;
  gsap.fromTo(
    el,
    { scale: 0.95 },
    { scale: 1, duration: 0.28, ease: 'back.out(2.2)', clearProps: 'transform' },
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
