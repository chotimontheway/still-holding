// The 1200x630 picture of a call for link previews, drawn with the same hand as the site.
import { join } from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import { esc, utc } from '../../shared/format.js';
import { say } from '../../web/src/callview.js';
import { POSES, hand } from '../../web/src/ui/hand.js';

const DARK = { on: '#10231c', cuff: '#10231c', cuffShade: '#07130f' };
const FIELD = {
  holding: { bg: '#0b5a43', on: '#ffffff', cuff: '#073b2c', cuffShade: '#052c21', size: 124 },
  exiting: { ...DARK, bg: '#ffb020', size: 94 },
  broken: { ...DARK, bg: '#ff5443', size: 124 },
  kept: { on: '#10231c', bg: '#ffc2d3', cuff: '#0b5a43', cuffShade: '#07422f', size: 112 },
  checking: { ...DARK, bg: '#d3dfda', sackShade: '#b5c6bf', size: 84 },
};
const INK = { skin: '#ff9ebb', skinShade: '#ec7198', line: '#7a1c3e', sack: '#ffffff', sackShade: '#dbe4e0', sackLine: '#10231c' };
const LOCKED = new Set(['holding', 'exiting', 'kept']); // only here the minimum is or was proven
const DISPLAY = 'font-family="Special Gothic Expanded One"', TEXT = 'font-family="Special Gothic"';

const fonts = ['SpecialGothicExpandedOne-Regular.ttf', 'SpecialGothic.ttf'].map((file) => join(process.cwd(), 'api/_lib/fonts', file));

/** Our two fonts are Latin only. A token with another script is named by its address instead of empty boxes. */
const readable = (symbol) => /^[\x20-\u024f]+$/.test(symbol);

function pictureSvg(page, nowSec) {
  const d = say(page, nowSec), { size, bg, on, ...ink } = FIELD[d.field];
  const columns = [64, 64 + Math.max(350, (d.facts[0]?.value.length ?? 0) * 22 + 44)]; // about 22px a letter at 36px
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630"><rect width="1200" height="630" fill="${bg}"/>
${place(d.pose)}${hand(POSES[d.pose], { label: readable(d.label) ? d.label : '', ink: { ...INK, ...ink } })}</svg>
<g fill="${on}">${headline(page)}
${d.lines.map((line, i) => `<text x="60" y="${132 + size * (0.78 + i * 0.94)}" ${DISPLAY} font-size="${size}" letter-spacing="${-0.02 * size}">${line}</text>`).join('')}
${d.facts.map(({ label, value }, i) => `<text x="${columns[i]}" y="442" ${TEXT} font-size="28">${esc(label)}</text><text x="${columns[i]}" y="490" ${DISPLAY} font-size="36">${esc(value)}</text>`).join('')}
${LOCKED.has(d.field) && readable(d.minimum) && d.minimum.length < 60 ? `<text x="64" y="528" ${TEXT} font-size="24">${esc(d.minimum)}</text>` : ''}
<text x="64" y="590" ${TEXT} font-size="24">Still Holding. ${page.checkedAt ? `As of ${utc(page.checkedAt, nowSec)}. ` : ''}Open for live status.</text></g></svg>`;
}

/** A slipping sack hangs lower, so that picture shows a little more. The symbol must stay readable when X trims the edges. */
const place = (pose) => (pose === 'exiting'
  ? '<svg x="762" y="40" width="438" height="599" viewBox="0 0 600 820">'
  : '<svg x="695" y="44" width="505" height="640" viewBox="0 0 600 760">');

/** Who called what. Full addresses need a smaller size, two of them need two lines. */
function headline({ call }) {
  if (!call) return '';
  const who = call.x ? `@${call.x.handle}` : call.caller;
  const token = readable(call.token.symbol) ? `$${call.token.symbol}` : call.token.address;
  const line = (text, y, size) => `<text x="64" y="${y}" ${TEXT} font-size="${size}">${esc(text)}</text>`;
  const text = `${who} on ${token}`;
  if (text.length <= 34) return line(text, 86, 34);
  if (text.length <= 64) return line(text, 86, 26);
  return line(who, 62, 24) + line(`on ${token}`, 96, 24);
}

export const pictureOf = (page, nowSec) => new Resvg(pictureSvg(page, nowSec), {
  font: { fontFiles: fonts, loadSystemFonts: false, defaultFontFamily: 'Special Gothic' },
}).render().asPng();
