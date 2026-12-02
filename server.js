'use strict';
/**
 * Demo server: serves the static result viewer that `npm run sample` built
 * (examples/sample-run/). It reads files only, writes nothing and makes no outbound request.
 *   HOST (default 127.0.0.1), PORT (default 3000)
 */
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const SITE = path.join(__dirname, 'examples', 'sample-run');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png',
  // Step outputs are shown as text, never rendered: a .md or .json from a model stays inert.
  '.md': 'text/plain; charset=utf-8', '.json': 'text/plain; charset=utf-8',
};
const HEADERS = {
  'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

/** URL path → file inside root, or null. Decoding happens once, before the containment check. */
function resolveFile(root, urlPath) {
  let decoded;
  try { decoded = decodeURIComponent(urlPath); } catch { return null; }
  if (decoded.includes('\0')) return null;
  const target = path.resolve(root, `.${path.posix.normalize(`/${decoded}`)}`);
  if (target !== root && !target.startsWith(root + path.sep)) return null;
  let stat;
  try { stat = fs.statSync(target); } catch { return null; }
  if (stat.isDirectory()) return resolveFile(root, path.posix.join(urlPath, 'index.html'));
  return stat.isFile() && TYPES[path.extname(target)] ? target : null;
}

function createServer({ root = SITE } = {}) {
  const base = path.resolve(root);
  return http.createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...HEADERS, Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }
    const urlPath = new URL(req.url, 'http://localhost').pathname;
    const file = resolveFile(base, urlPath);
    if (!file) {
      res.writeHead(404, { ...HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(fs.existsSync(path.join(base, 'index.html')) ? 'Not Found' : 'Not Found — run `npm run sample` first');
      return;
    }
    res.writeHead(200, { ...HEADERS, 'Content-Type': TYPES[path.extname(file)], 'Content-Length': fs.statSync(file).size, 'Cache-Control': 'no-cache' });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(file).pipe(res);
  });
}

if (require.main === module) {
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT) || 3000;
  createServer().listen(port, host, () => console.log(`blogkit 데모: http://${host}:${port}`));
}

module.exports = { createServer, resolveFile };
