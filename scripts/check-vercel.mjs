// Runs before the build on Vercel. Without its API the site would go online half empty, so then it is not built at all.
import config from '../vercel.json' with { type: 'json' };

const { VITE_API_URL, API_URL } = process.env;
const csp = config.headers[0].headers.find(({ key }) => key === 'Content-Security-Policy').value;
const missing = [
  !API_URL && 'Set API_URL, the address of our server for the functions in api/.',
  !VITE_API_URL && 'Set VITE_API_URL, the same address for the pages.',
  ...[API_URL, VITE_API_URL].map((url) => url && URL.parse(url)?.origin !== url && `Write ${url} like https://api.example.com, with nothing after the name.`),
  VITE_API_URL && !csp.split(/[ ;]+/).includes(VITE_API_URL) && `Add ${VITE_API_URL} to connect-src in vercel.json.`,
].filter(Boolean);
if (missing.length) {
  console.error([...new Set(missing)].join('\n'));
  process.exit(1);
}
