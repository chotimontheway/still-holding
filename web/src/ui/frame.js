// The parts every page shares. vite.config.js writes them into the HTML files, so they need no script in the browser.
import { POSES, hand } from './hand.js';

const LINKS = [['/#calls', 'Calls'], ['/desk', 'Private desk'], ['/private', 'How private is this']];
const links = (path) => LINKS.map(([href, text]) => `<a href="${href}"${href === path ? ' aria-current="page"' : ''}>${text}</a>`).join('');

const HEAD = `<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="preload" href="/fonts/special-gothic-expanded-one-latin-400-normal.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/src/ui/tokens.css">
<link rel="stylesheet" href="/src/ui/site.css">`;

const header = (path) => `<a class="skip" href="#main">Skip to the content</a>
<header class="head wrap">
<a class="brand" href="/">Still Holding</a>
<nav aria-label="Main">${links(path)}</nav>
<a class="btn line small" href="/make"${path === '/make' ? ' aria-current="page"' : ''}>Make a call</a>
</header>`;

const footer = (path) => `<footer class="foot"><div class="wrap">
<p class="brand">Still Holding</p>
<nav aria-label="Footer">${links(path)}<a href="/make"${path === '/make' ? ' aria-current="page"' : ''}>Make a call</a><a href="https://github.com/chotimontheway/still-holding" target="_blank" rel="noopener">Source code</a></nav>
<p class="muted">A test project on BNB Smart Chain Testnet. The tokens have no value. A call proves what is locked here, not what a caller holds in other wallets.</p>
</div></footer>
<p id="live" class="sr" role="status"></p>`;

/** The picture of a link to a page that is not about one call. */
const picture = (site) => (site ? `<meta property="og:image" content="${site}/share.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="They told you to buy. Are they still holding? A closed hand holds a tied sack.">
<meta name="twitter:card" content="summary_large_image">` : '');

/**
 * Fills the marks head, header, footer, picture and hand:POSE:LABEL, written as HTML comments, in a page.
 * @param {string} [site] the address of the website, when it is known
 */
export function frame(html, path, site) {
  const parts = { picture: () => picture(site), head: () => HEAD, header: () => header(path), footer: () => footer(path), hand: (pose, label) => hand(POSES[pose], { label }) };
  return html.replace(/<!--(head|header|footer|picture|hand)(?::(\w+):(\w+))?-->/g, (_, part, ...args) => parts[part](...args));
}
