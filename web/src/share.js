// The Share button. Phones use their own share menu, other devices get the picture, the link and X.
import { postOnX, say, shareName, shareUrl } from './callview.js';
import { openSheet } from './sheet.js';
import { copyButton } from './ui/parts.js';
import { esc } from '../../shared/format.js';

/** @param {() => {page: object, now: number}} current what the page shows at this moment */
export function startShare(current) {
  document.addEventListener('click', (event) => {
    if (!event.target.closest('[data-share]')) return;
    event.preventDefault(); // without script the button is a plain link to X
    const { page, now } = current(), d = say(page, now), url = shareUrl(page, now);
    if (navigator.share && matchMedia('(pointer: coarse)').matches) {
      navigator.share({ title: d.title, text: d.title, url }).catch(() => { /* closed without sharing */ });
      return;
    }
    openSheet({
      title: 'Share this call',
      html: `<img class="preview" src="/share/${page.call.id}/${shareName(d.field, now)}.png" width="1200" height="630" alt="${esc(d.alt)}">
<p class="note">The picture shows the status of now, with the time on it. The link always opens the live status.</p>
<p class="link-line"><span class="any">${esc(url)}</span> ${copyButton(url, 'the link')}</p>
<div class="actions"><a class="btn" href="${esc(postOnX(page, now))}" target="_blank" rel="noopener">Post on X</a><button type="button" class="btn line" data-close>Close</button></div>`,
    });
  });
}
