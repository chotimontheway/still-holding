// The whole site on http://127.0.0.1:5190 with the headers and rewrites of vercel.json. `npm run server` gives it /v1.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer as createVite } from 'vite';

const ROOT = join(import.meta.dirname, '..');
const PORT = Number(process.env.PORT ?? 5190);
process.env.API_URL ??= 'http://127.0.0.1:8850'; // read by the functions in api/ too

const config = JSON.parse(await readFile(join(ROOT, 'vercel.json'), 'utf8'));
const pattern = (source) => new RegExp(`^${source.replace(/\./g, '\\.').replace(/\(\\\.\*\)/g, '(.*)').replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`);
const headers = config.headers.map((rule) => ({ ...rule, match: pattern(rule.source) }));
const rewrites = config.rewrites.map((rule) => ({ ...rule, match: pattern(rule.source) }));

const http = createServer(async (req, res) => {
  const { pathname, search } = new URL(req.url, 'http://localhost');
  // Vite serves the source files that a build puts into /assets, so they get the headers of /assets, but no caching.
  const isSource = /^\/(@|src\/|node_modules\/)/.test(pathname);
  for (const rule of headers) {
    if (!rule.match.test(isSource ? '/assets/x' : pathname)) continue;
    for (const { key, value } of rule.headers) if (key !== 'Cache-Control') res.setHeader(key, value);
  }

  const rewrite = rewrites.find((rule) => rule.match.test(pathname));
  if (rewrite) {
    const parts = rewrite.match.exec(pathname).groups;
    const to = rewrite.destination.replace(/=:(\w+)/g, (_, name) => `=${parts[name]}`);
    if (to.startsWith('/api/')) return run(new URL(to.replace('?', `${search || '?'}&`), 'http://localhost'), req, res); // the last `id` counts
    req.url = to + search;
  }
  vite.middlewares(req, res);
});

const vite = await createVite({
  root: join(ROOT, 'web'),
  server: {
    middlewareMode: true,
    hmr: { server: http },
    proxy: { '/v1': process.env.API_URL },
    // Only what the pages import. The project folder also holds .env and the server's database.
    fs: { allow: ['web', 'shared', 'deployments', 'node_modules'].map((folder) => join(ROOT, folder)) },
  },
});

/** Runs a Vercel function. `req.query` is there as on Vercel, `req.template` gives call.html as Vite serves it. */
async function run(url, req, res) {
  try {
    const { default: handler } = await vite.ssrLoadModule(join(ROOT, `${url.pathname}.js`));
    req.query = Object.fromEntries(url.searchParams);
    req.template = async () => vite.transformIndexHtml('/call.html', await readFile(join(ROOT, 'web/call.html'), 'utf8'));
    await handler(req, res);
  } catch (error) {
    vite.ssrFixStacktrace(error);
    console.error(error);
    res.statusCode = 500;
    res.end('The function failed, see the terminal.');
  }
}

http.listen(PORT, '127.0.0.1', () => console.log(`Still Holding on http://127.0.0.1:${PORT}`));
