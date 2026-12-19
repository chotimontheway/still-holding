// The call page. It reads the chain on every visit, so it is right without JavaScript and without our server.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { esc } from '../shared/format.js';
import { details, say, shareName, stage } from '../web/src/callview.js';
import { readCall } from './_lib/read.js';
import { siteOf } from './_lib/site.js';

const CODE = { ok: 200, missing: 404, unknown: 503 };
/** The field colours of tokens.css, light and dark, for the bar of the browser around the page. */
const THEME = {
  holding: ['#0b5a43', '#10805f'], exiting: ['#ffb020', '#f5a91d'], broken: ['#ff5443', '#f4503f'],
  kept: ['#ffc2d3', '#f7b4c7'], checking: ['#d3dfda', '#3b574d'],
};

let built;
const template = (req) => req.template?.() ?? (built ??= readFile(join(process.cwd(), 'web/dist/call.html'), 'utf8'));

export default async function handler(req, res) {
  const page = { ...await readCall(String(req.query.id)), site: siteOf(req) };
  const html = await template(req);

  res.statusCode = CODE[page.state];
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  // Five seconds at the edge carry a busy link. Longer would show an old status as a new one.
  res.setHeader('Cache-Control', page.state === 'ok' ? 'public, max-age=0, must-revalidate, s-maxage=5' : 'no-store');
  try {
    res.end(write(html, page));
  } catch (error) {
    // Nothing from our server may hide what the chain says.
    console.error(error);
    const call = page.call && { ...page.call, valueUsd: null };
    res.end(write(html, { ...page, call, timeline: null, range: null, valueUsd: null, tokenCreatedAt: null }));
  }
}

function write(html, page) {
  const now = page.now ?? Math.floor(Date.now() / 1000);
  return fill(html, {
    head: head(page, now), stage: stage(page, now), details: details(page, now),
    data: `<script type="application/json" id="page">${JSON.stringify(page).replaceAll('<', '\\u003c')}</script>`,
  }).replace('data-status="checking"', `data-status="${say(page, now).field}"`);
}

/** Puts each part between its two comments in the template: <!--call:NAME--> and <!--/call:NAME-->. */
function fill(html, parts) {
  for (const [name, part] of Object.entries(parts)) {
    const start = html.indexOf(`<!--call:${name}-->`), end = html.indexOf(`<!--/call:${name}-->`);
    if (start < 0 || end < 0) throw new Error(`call.html has no place for ${name}`);
    html = html.slice(0, start) + part + html.slice(end);
  }
  return html;
}

function head(page, now) {
  const d = say(page, now), [light, dark] = THEME[d.field];
  const url = page.call && `${page.site}/c/${page.call.id}`;
  const meta = (key, name, value) => `<meta ${key}="${name}" content="${esc(value)}">`;
  return [
    `<title>${esc(d.title)}</title>`,
    meta('name', 'description', d.summary),
    `<meta name="theme-color" content="${light}" media="(prefers-color-scheme: light)">`,
    `<meta name="theme-color" content="${dark}" media="(prefers-color-scheme: dark)">`,
    meta('property', 'og:site_name', 'Still Holding'),
    meta('property', 'og:title', d.title),
    meta('property', 'og:description', d.summary),
    ...(url ? [
      `<link rel="canonical" href="${esc(url)}">`,
      meta('property', 'og:url', url),
      meta('property', 'og:image', `${page.site}/share/${page.call.id}/${shareName(d.field, now)}.png`),
      meta('property', 'og:image:width', '1200'),
      meta('property', 'og:image:height', '630'),
      meta('property', 'og:image:alt', d.alt),
      meta('name', 'twitter:card', 'summary_large_image'),
    ] : []),
  ].join('\n');
}
