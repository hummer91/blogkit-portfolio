'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../../server');

function fixtureSite(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'blogkit-site-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'site/articles/1/06.review'), { recursive: true });
  fs.writeFileSync(path.join(root, 'site/index.html'), '<p>가상의 데이터로 만든 데모</p>');
  fs.writeFileSync(path.join(root, 'site/articles/1/06.review/qa.md'), '<script>alert(1)</script>');
  fs.writeFileSync(path.join(root, 'secret.txt'), 'outside the site');
  fs.writeFileSync(path.join(root, 'site/notes.txt'), 'not an allowed type');
  return path.join(root, 'site');
}

async function start(t, root) {
  const server = createServer({ root });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address();
  // Raw paths: no client-side normalisation of ../ or %2e%2e.
  return (rawPath, method = 'GET') => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: rawPath, method }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('serves the viewer at / with the demo notice and a strict CSP', async (t) => {
  const get = await start(t, fixtureSite(t));
  const res = await get('/');
  assert.equal(res.status, 200);
  assert.match(res.body, /가상의 데이터로 만든 데모/);
  assert.match(res.headers['content-security-policy'], /default-src 'none'/);
  assert.doesNotMatch(res.headers['content-security-policy'], /script-src/);
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
});

test('step outputs are served as plain text, never as HTML', async (t) => {
  const get = await start(t, fixtureSite(t));
  const res = await get('/articles/1/06.review/qa.md');
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'text/plain; charset=utf-8');
});

test('paths that leave the site or have no allowed type are 404', async (t) => {
  const get = await start(t, fixtureSite(t));
  for (const rawPath of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/articles/1/../../../secret.txt', '/notes.txt', '/%00', '/%E0%A4%A']) {
    assert.equal((await get(rawPath)).status, 404, rawPath);
  }
});

test('only GET and HEAD are accepted', async (t) => {
  const get = await start(t, fixtureSite(t));
  assert.equal((await get('/', 'POST')).status, 405);
  const head = await get('/', 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(head.body, '');
});

test('the committed sample viewer exists and carries the demo notice', () => {
  const index = fs.readFileSync(path.join(__dirname, '../../examples/sample-run/index.html'), 'utf8');
  assert.match(index, /가상의 데이터로 만든 데모/);
  assert.doesNotMatch(index, /<script/i);
});
