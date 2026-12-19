// The share picture of a call. It reads the chain itself: the status in its address can be old or made up.
import { pictureOf } from './_lib/picture.js';
import { readCall } from './_lib/read.js';
import { say, shareName } from '../web/src/callview.js';

const FIELDS = ['holding', 'exiting', 'broken', 'kept', 'checking'], HOUR = 3_600;

/** Names of this hour and the last one. Every name is a drawing of its own at the edge, so there must not be endless ones. */
const isKnown = (name, now) => name === 'now' || FIELDS.some((field) => name === shareName(field, now) || name === shareName(field, now - HOUR));

export default async function handler(req, res) {
  const { id, name } = req.query;
  if (!isKnown(name, Math.floor(Date.now() / 1000))) {
    res.statusCode = 302;
    res.setHeader('Location', `/share/${encodeURIComponent(id)}/now.png`);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return res.end();
  }
  const page = await readCall(String(id));
  const now = page.now ?? Math.floor(Date.now() / 1000);
  const current = page.state === 'ok' && name === shareName(say(page, now).field, now);

  res.statusCode = page.state === 'missing' ? 404 : 200;
  res.setHeader('Content-Type', 'image/png');
  // An address that names the status and hour of now keeps its picture. Any other one is looked up again soon.
  res.setHeader('Cache-Control', page.state !== 'ok' ? 'no-store' : `public, max-age=${current ? 3600 : 60}, s-maxage=60`);
  res.end(pictureOf(page, now));
}
