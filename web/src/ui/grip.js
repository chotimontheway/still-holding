// Moves a hand on the page from one pose to another.
import { POSES, between, hand } from './hand.js';

const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const easeOut = (t) => 1 - (1 - t) ** 3;
const running = new WeakMap(); // the newest movement of each element

/**
 * @param {HTMLElement} el holds the drawing, and its pose in data-pose so that the next move starts there
 * @param {keyof typeof POSES} to
 * @param {{label?: string, title?: string, jump?: boolean}} options jump: no movement, for the first drawing
 * @returns {Promise<void>} when the hand is still. Reduced motion and a hidden tab go to the end at once.
 */
export function setHand(el, to, { label, title, jump = false } = {}) {
  const from = el.dataset.pose || to, token = {};
  el.dataset.pose = to;
  running.set(el, token);
  const draw = (k) => { el.innerHTML = hand(between(POSES[from], POSES[to], k), { label, title }); };
  if (jump || from === to || reduced.matches || document.hidden) {
    draw(1);
    return Promise.resolve();
  }
  const start = performance.now();
  return new Promise((done) => {
    requestAnimationFrame(function step(now) {
      if (running.get(el) !== token) return done();
      const k = Math.min(1, Math.max(0, (now - start) / 700));
      draw(easeOut(k));
      if (k < 1) requestAnimationFrame(step); else done();
    });
  });
}
