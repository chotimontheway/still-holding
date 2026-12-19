// Small helpers for pages in the browser.
import { ADDR } from '../../../shared/addresses.js';

/** The first match, as in CSS. */
export const $ = (selector, root = document) => root.querySelector(selector);

/** The name under which something about calls is stored. Call numbers start again with every new vault. */
export const keyOf = (name) => `${name}:${ADDR.vault}`;

/** Moves the keyboard and the screen reader to a heading, after the part under it was replaced. */
export function focusOn(heading) {
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}

/** Tells screen readers about a change. For events, never for each tick of a countdown. */
export function announce(text) {
  $('#live').textContent = text;
}

/** Puts the visitor's own local time in the tooltip of every <time> inside `root`. */
export function localTimes(root = document) {
  const local = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  for (const el of root.querySelectorAll('time[datetime]')) el.title = `${local.format(new Date(el.dateTime))} your time`;
}

/** Makes every copy button of the page work, also the ones added later. Call it once. */
export function listenForCopy() {
  document.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-copy]');
    if (!button || button.dataset.busy) return;
    const before = button.innerHTML;
    button.dataset.busy = 'true';
    try {
      await navigator.clipboard.writeText(button.dataset.copy);
      button.textContent = 'Copied';
    } catch {
      button.textContent = 'Select the text to copy it';
    }
    announce(button.textContent);
    setTimeout(() => { button.innerHTML = before; delete button.dataset.busy; }, 1800);
  });
}

/** Runs `paint(nowSec)` now and as each second starts, not while the tab is hidden. Returns a function that stops it. */
export function everySecond(paint) {
  let timer;
  const tick = () => {
    clearTimeout(timer);
    timer = setTimeout(tick, 1005 - (Date.now() % 1000));
    if (!document.hidden) paint(Math.floor(Date.now() / 1000));
  };
  tick();
  document.addEventListener('visibilitychange', tick);
  return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', tick); };
}
