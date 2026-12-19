// The Still Holding hand: pure functions that return SVG text. The same drawing is used by the pages, the icon and
// the share picture. viewBox 0 0 600 760. The arm comes from the right edge, so place it flush right.
import { esc } from '../../../shared/format.js';

const FINGER_WIDTH = [66, 68, 66, 58]; // index, middle, ring, little
const ROOT = [[392, 214], [396, 280], [392, 346], [384, 406]]; // where each finger leaves the hand

// Every number can be blended, so a status change is one movement between two poses.
// fingers: [knuckle x, knuckle y, tip x, tip y], a curled tip folds back over the palm.
// thumb: [base x, base y, middle x, middle y, tip x, tip y]. sack: [x, y, angle, opacity].
const FIST = [[214, 214, 330, 214], [204, 280, 336, 280], [212, 346, 330, 346], [228, 406, 322, 406]];
export const POSES = {
  holding: { fingers: FIST, thumb: [438, 236, 376, 160, 262, 166], sack: [0, 0, 0, 1] },
  exiting: {
    fingers: [[206, 176, 96, 142], [202, 256, 88, 246], [214, 346, 320, 352], [230, 408, 316, 414]],
    thumb: [438, 236, 392, 140, 322, 82], sack: [-6, 70, 7, 1],
  },
  broken: {
    fingers: [[226, 168, 74, 112], [212, 256, 46, 240], [222, 342, 56, 366], [248, 414, 112, 470]],
    thumb: [438, 246, 372, 120, 334, 56], sack: [-40, 900, 24, 0],
  },
  kept: { fingers: FIST, thumb: [438, 250, 366, 160, 352, 44], sack: [0, 0, 0, 1] },
};

const mix = (a, b, k) => (Array.isArray(a) ? a.map((value, i) => mix(value, b[i], k)) : a + (b - a) * k);

/** The pose at `k` (0 to 1) on the way from one pose to another. */
export const between = (from, to, k) => ({
  fingers: mix(from.fingers, to.fingers, k), thumb: mix(from.thumb, to.thumb, k), sack: mix(from.sack, to.sack, k),
});

/** Colours from tokens.css. A picture outside the site passes literal colours with the same names. */
const SITE_INK = {
  skin: 'var(--hand)', skinShade: 'var(--hand-shade)', line: 'var(--hand-line)',
  cuff: 'var(--cuff)', cuffShade: 'var(--cuff-shade)',
  sack: 'var(--sack)', sackShade: 'var(--sack-shade)', sackLine: 'var(--sack-line)',
};

const n = (value) => +value.toFixed(1);

/**
 * @param {object} pose one of POSES, or a blend of two
 * @param {{label?: string, title?: string, ink?: object}} options label: the token symbol for the sack, any text, it is
 *   cut to 5 characters and escaped here. title: words for screen readers, hidden from them without it.
 */
export function hand(pose, { label = '', title = '', ink = SITE_INK } = {}) {
  const fingers = pose.fingers.map(([kx, ky, tx, ty], i) => {
    const [rx, ry] = ROOT[i], width = FINGER_WIDTH[i];
    return { rx, ry, tx, ty, width, curled: tx > kx, path: `M${rx} ${ry}L${n(kx)} ${n(ky)}L${n(tx)} ${n(ty)}` };
  });
  const fold = ({ tx, ty, width }) =>
    `<path d="M${n(tx + width * 0.5 - 8)} ${n(ty - width * 0.34)}q10 ${n(width * 0.34)} 0 ${n(width * 0.68)}" stroke="${ink.skinShade}" stroke-width="9"/>`;
  const [bx, by, mx, my, tx, ty] = pose.thumb;
  const thumb = `M${n(bx)} ${n(by)}Q${n(mx + 30)} ${n(my + 40)} ${n(mx)} ${n(my)}T${n(tx)} ${n(ty)}`;

  return `<svg viewBox="0 0 600 760" preserveAspectRatio="xMaxYMax meet" xmlns="http://www.w3.org/2000/svg" ${title ? `role="img" aria-label="${esc(title)}"` : 'aria-hidden="true"'}>
<g fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="M400 160C470 150 520 176 610 176V420C540 420 500 452 420 446C372 442 352 400 352 320C352 220 352 168 400 160Z" fill="${ink.skin}"/>
<path d="M352 330C380 400 470 410 610 356V420C540 420 500 452 420 446C372 442 352 400 352 320Z" fill="${ink.skinShade}"/>
${sack(pose.sack, label, ink)}
${fingers.map((f) => `<path d="${f.path}" stroke="${ink.line}" stroke-width="${f.width + 10}"/>`).join('')}
${fingers.map((f, i) => `<path d="${f.path}" stroke="${ink.skin}" stroke-width="${f.width}"/>${f.curled && i > 1 ? fold(f) : ''}`).join('')}
${fingers.map((f, i) => (f.curled || i === 3 ? '' : `<circle cx="${f.rx}" cy="${f.ry}" r="${f.width / 2 + 6}" fill="${ink.skin}"/>`)).join('')}
<path d="${thumb}" stroke="${ink.line}" stroke-width="82"/><path d="${thumb}" stroke="${ink.skin}" stroke-width="72"/>
<circle cx="${n(bx)}" cy="${n(by)}" r="46" fill="${ink.skin}"/><circle cx="410" cy="266" r="62" fill="${ink.skin}"/>
<path d="M528 150H620V448H528C516 448 510 438 510 428V170C510 158 516 150 528 150Z" fill="${ink.cuff}"/>
<path d="M510 344C546 352 580 344 620 326V448H528C516 448 510 438 510 428Z" fill="${ink.cuffShade}"/>
</g></svg>`;
}

function sack([x, y, angle, opacity], label, ink) {
  if (opacity <= 0.01) return '';
  const letters = [...label].slice(0, 5);
  const text = letters.length
    ? `<text x="272" y="652" text-anchor="middle" font-family="Special Gothic Expanded One, Arial Black, sans-serif" font-size="${letters.length > 4 ? 50 : 60}" fill="${ink.sackLine}">${esc(letters.join(''))}</text>`
    : '';
  return `<g opacity="${n(opacity)}" transform="translate(${n(x)} ${n(y)}) rotate(${n(angle)} 290 300)">
<path d="M246 196C214 150 206 112 222 92C238 112 246 112 256 84C270 108 282 108 292 78C306 106 318 106 332 86C340 110 352 112 366 98C372 124 354 160 330 196Z" fill="${ink.sack}"/>
<path d="M300 196C312 160 322 132 332 86C340 110 352 112 366 98C372 124 354 160 330 196Z" fill="${ink.sackShade}"/>
<path d="M250 190H330L322 440H258Z" fill="${ink.sackShade}"/>
<path d="M258 428C214 462 118 506 104 610C94 694 160 738 290 738C424 738 486 694 474 606C460 506 366 462 322 428Z" fill="${ink.sack}"/>
<path d="M322 428C366 462 460 506 474 606C486 694 424 738 290 738C262 738 238 736 216 732C330 730 408 694 404 612C400 530 340 470 306 428Z" fill="${ink.sackShade}"/>
<path d="M276 462C262 492 232 520 214 548M300 462C302 490 300 512 306 532M318 456C338 482 356 498 372 526" stroke="${ink.sackLine}" stroke-width="7"/>
${text}</g>`;
}
