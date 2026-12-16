/**
 * static/motion.js - Lightweight Native-Scroll Motion Helpers
 *
 * Feedback 90ms press, 120ms color, 150ms menu, 190ms drawer entry, 140ms exit.
 * Easing: cubic-bezier(0.2, 0.8, 0.2, 1), fade + 3px translate, zero bounce.
 * Cancels running animations on reversal. Strictly obeys prefers-reduced-motion
 * and degrades cleanly in Node MockDocument (checks Element.animate).
 */

const EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
const activeAnims = new WeakMap();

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

function play(el, keyframes, options) {
  if (!el || typeof el.animate !== 'function') return;
  try {
    const prev = activeAnims.get(el);
    if (prev && typeof prev.cancel === 'function') prev.cancel();
    const anim = el.animate(keyframes, { fill: 'none', ...options });
    if (anim) activeAnims.set(el, anim);
  } catch {
    /* ignore partial DOM shims */
  }
}

/** No-op: native OS scrolling is always used. */
export function attachSmoothScroll() {
  return null;
}

/** No-op: native OS scrolling needs no manual resize sync. */
export function refreshSmoothScroll() {}

/** Scrolls a container cleanly to the bottom using native scrollTop. */
export function scrollContainerToBottom(el) {
  if (!el) return;
  el.scrollTop = el.scrollHeight;
}

/** Subtle route enter transition (150ms, 3px fade). Never used on polling. */
export function animatePageEnter(root) {
  if (!root || !hasDom() || reducedMotion()) return;
  play(
    root,
    [
      { opacity: 0, transform: 'translateY(3px)' },
      { opacity: 1, transform: 'translateY(0)' },
    ],
    { duration: 150, easing: EASE },
  );
}

/** Subtle new-message transition (150ms, 3px fade). Never used for historic loads. */
export function animateMessage(el) {
  if (!el || !hasDom() || reducedMotion()) return;
  play(
    el,
    [
      { opacity: 0, transform: 'translateY(3px)' },
      { opacity: 1, transform: 'translateY(0)' },
    ],
    { duration: 150, easing: EASE },
  );
}

/** Modal / Command Palette / Drawer open transition (<= 190ms). */
export function animateModalOpen(backdrop, card) {
  if (!hasDom() || reducedMotion()) return;
  if (backdrop) {
    play(backdrop, [{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: EASE });
  }
  if (card) {
    const isDrawer = Boolean(card.classList?.contains?.('drawer-panel'));
    play(
      card,
      isDrawer
        ? [
            { opacity: 0, transform: 'translateX(12px)' },
            { opacity: 1, transform: 'translateX(0)' },
          ]
        : [
            { opacity: 0, transform: 'translateY(3px)' },
            { opacity: 1, transform: 'translateY(0)' },
          ],
      { duration: isDrawer ? 190 : 150, easing: EASE },
    );
  }
}

/** Popover / menu open transition (150ms, 3px from trigger edge). */
export function animatePopoverOpen(el) {
  if (!el || !hasDom() || reducedMotion()) return;
  play(
    el,
    [
      { opacity: 0, transform: 'translateY(-3px)' },
      { opacity: 1, transform: 'translateY(0)' },
    ],
    { duration: 150, easing: EASE },
  );
}

/** Restrained tactile confirmation press (90ms, zero bounce). */
export function animatePulse(el) {
  if (!el || !hasDom() || reducedMotion()) return;
  play(el, [{ transform: 'scale(0.985)' }, { transform: 'scale(1)' }], { duration: 90, easing: EASE });
}

/** Initialize motion (no-op for native scroll; retained for boot lifecycle). */
export function initMotion() {}
