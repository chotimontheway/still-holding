/** The address this website was opened with. Vercel and the dev server both send the host. */
export function siteOf(req) {
  const host = req.headers['x-forwarded-host'] ?? req.headers.host;
  return `${req.headers['x-forwarded-proto'] ?? 'http'}://${host}`;
}
