'use strict';
// In-memory imageHost for tests. Never reads ~/.config/blogkit/r2.env and makes no network calls.
// Pipeline tests must inject this (or a fake S3 adapter): the real default uploads to R2.
function memoryImageHost() {
  const objects = new Map(), calls = [];
  const at = () => new Date().toISOString();
  return {
    provider: 'cloudflare-r2', bucket: 'test-images', publicBase: 'https://img.example.test', objects, calls,
    async head({ key }) { calls.push({ method: 'HEAD', key }); return objects.has(key) ? { bytes: objects.get(key).length } : null; },
    async host({ key, body }) {
      calls.push({ method: 'HOST', key });
      const skipped = objects.get(key)?.length === body.length;
      if (!skipped) objects.set(key, Buffer.from(body));
      return { skipped_existing: skipped, ...(skipped ? {} : { uploaded_at: at() }), verified_at: at() };
    },
    async verify({ key }) { calls.push({ method: 'VERIFY', key }); if (!objects.has(key)) throw new Error('missing object'); return { verified_at: at() }; },
  };
}
module.exports = { memoryImageHost };
