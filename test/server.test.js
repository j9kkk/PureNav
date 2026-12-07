'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

// Isolate test data dir before loading server.js
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'purenav-test-'));
process.env.PURE_DATA_DIR = tmpDir;
process.env.ADMIN_PASSWORD = 'test-password-123';

const {
  server,
  sanitizeState,
  normalizeBookmarkUrl,
  convertPureNavV1Payload,
  hashPassword,
  verifyPassword,
} = require('../server.js');

test('password hashing supports PureNav scrypt$ format', () => {
  const hash = hashPassword('MySecretPass!');
  assert.ok(hash.startsWith('scrypt$32768$8$1$'));
  assert.equal(verifyPassword('MySecretPass!', hash), true);
  assert.equal(verifyPassword('WrongPass', hash), false);
});

test('URL normalization strips protocol, www, trailing slash, hash and utm params', () => {
  assert.equal(
    normalizeBookmarkUrl('https://www.GitHub.com/j9kkk/PureNav/?utm_source=x&tab=code#readme'),
    'github.com/j9kkk/PureNav?tab=code',
  );
  assert.equal(
    normalizeBookmarkUrl('http://github.com/j9kkk/PureNav?tab=code'),
    'github.com/j9kkk/PureNav?tab=code',
  );
});

test('sanitizeState enforces strict <= 2-level categories without cycles', () => {
  const clean = sanitizeState({
    categories: [
      { id: 'p1', name: '开发', parentId: null },
      { id: 's1', name: '前端', parentId: 'p1' },
      { id: 's3', name: '三级会被拉平', parentId: 's1' },
      { id: 'self', name: '自环', parentId: 'self' },
    ],
    bookmarks: [
      { id: 'b1', categoryId: 's1', title: 'MDN', url: 'https://developer.mozilla.org' },
      { id: 'bad', categoryId: 's1', title: 'XSS', url: 'javascript:alert(1)' },
    ],
  });
  const byId = new Map(clean.categories.map((c) => [c.id, c]));
  assert.equal(byId.get('p1').parentId, null);
  assert.equal(byId.get('s1').parentId, 'p1');
  assert.equal(byId.get('s3').parentId, 'p1');
  assert.equal(byId.get('self').parentId, null);
  assert.equal(clean.bookmarks.length, 1);
});

test('convertPureNavV1Payload seamlessly migrates purenav/v1 groups, parent_id, path names and items', () => {
  const migrated = convertPureNavV1Payload({
    groups: [
      { id: 'g1', name: 'AI 工具', parent_id: null, sort_order: 1024, enabled: 1 },
      { id: 'g2', name: '对话模型', parent_id: 'g1', sort_order: 2048, enabled: 1 },
      { id: 'g3', name: '设计 / 图标库', parent_id: null, sort_order: 3072, enabled: 1 },
    ],
    items: [
      { id: 'i1', group_id: 'g2', title: 'Claude', url: 'https://claude.ai', description: 'AI', pinned: 1, icon_type: 'auto', enabled: 1 },
      { id: 'i2', group_id: 'g3', title: 'Lucide', url: 'https://lucide.dev', pinned: 0, icon_type: 'asset', icon_asset_id: 'a1', enabled: 1 },
    ],
    assets: [{ id: 'a1', storage_key: 'a1.png' }],
    settingsRows: [{ key: 'site.identity', value: JSON.stringify({ title: '我的导航' }) }],
  });

  assert.equal(migrated.settings.siteTitle, '我的导航');
  assert.equal(migrated.bookmarks.length, 2);
  assert.equal(migrated.bookmarks.find((b) => b.title === 'Claude').pinned, true);
  assert.equal(migrated.bookmarks.find((b) => b.title === 'Lucide').icon, '/uploads/a1.png');
  assert.ok(migrated.categories.some((c) => c.name === '对话模型' && c.parentId === 'g1'));
  assert.ok(migrated.categories.some((c) => c.name === '图标库' && c.parentId !== null));
});

test('HTTP endpoints: /health, auth, /api/inspect-url duplicate detection, /api/import purenav/v1', async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200);
    const hj = await health.json();
    assert.equal(hj.status, 'ok');

    // Login
    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'test-password-123' }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];

    // Inspect duplicate URL (GitHub is in DEFAULT_DATA)
    const insp = await fetch(`${base}/api/inspect-url`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ url: 'http://www.github.com/?utm_source=test' }),
    });
    assert.equal(insp.status, 200);
    const ij = await insp.json();
    assert.equal(ij.duplicateKind, 'exact');
    assert.equal(ij.duplicate.title, 'GitHub');

    // Import purenav/v1 JSON
    const imp = await fetch(`${base}/api/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        mode: 'merge',
        format: 'purenav/v1',
        groups: [{ id: 'lg1', name: '旧版分组', parent_id: null, sort_order: 1024 }],
        items: [{ id: 'li1', group_id: 'lg1', title: 'Rust', url: 'https://www.rust-lang.org', pinned: 0 }],
      }),
    });
    assert.equal(imp.status, 200);
    const impj = await imp.json();
    assert.equal(impj.addedBookmarks, 1);
    assert.ok(impj.data.bookmarks.some((b) => b.title === 'Rust'));

    // Duplicate index must invalidate immediately after import
    const inspRust = await fetch(`${base}/api/inspect-url`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ url: 'https://rust-lang.org/' }),
    });
    assert.equal(inspRust.status, 200);
    const rustJ = await inspRust.json();
    assert.equal(rustJ.duplicateKind, 'exact');
    assert.equal(rustJ.duplicate.title, 'Rust');

    // Compression (br/gzip) and ETag 304 revalidation on / and /api/bootstrap
    const rawGet = (urlPath, headers = {}) => new Promise((resolve, reject) => {
      const req = http.get(`${base}${urlPath}`, { headers }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      });
      req.on('error', reject);
    });

    const htmlBr = await rawGet('/', { 'Accept-Encoding': 'br, gzip' });
    assert.equal(htmlBr.status, 200);
    assert.equal(htmlBr.headers['content-encoding'], 'br');
    assert.ok(htmlBr.headers.etag);
    const htmlPlain = zlib.brotliDecompressSync(htmlBr.body).toString('utf8');
    assert.ok(htmlPlain.includes('__pnEarlyBootstrap'));

    const html304 = await rawGet('/', { 'Accept-Encoding': 'br, gzip', 'If-None-Match': htmlBr.headers.etag });
    assert.equal(html304.status, 304);
    assert.equal(html304.body.length, 0);

    const bootGuest = await rawGet('/api/bootstrap', { 'Accept-Encoding': 'gzip' });
    assert.equal(bootGuest.status, 200);
    assert.equal(bootGuest.headers['content-encoding'], 'gzip');
    assert.ok(bootGuest.headers.etag);
    const bootGuestJson = JSON.parse(zlib.gunzipSync(bootGuest.body).toString('utf8'));
    assert.equal(bootGuestJson.authenticated, false);

    const bootGuest304 = await rawGet('/api/bootstrap', { 'Accept-Encoding': 'gzip', 'If-None-Match': bootGuest.headers.etag });
    assert.equal(bootGuest304.status, 304);

    // Authenticated bootstrap must produce a different ETag and must not reuse guest 304
    const bootAuthed = await rawGet('/api/bootstrap', {
      'Accept-Encoding': 'gzip',
      Cookie: cookie,
      'If-None-Match': bootGuest.headers.etag,
    });
    assert.equal(bootAuthed.status, 200);
    assert.notEqual(bootAuthed.headers.etag, bootGuest.headers.etag);
    const bootAuthedJson = JSON.parse(zlib.gunzipSync(bootAuthed.body).toString('utf8'));
    assert.equal(bootAuthedJson.authenticated, true);

    // Mutating state invalidates bootstrap ETag
    const putRes = await fetch(`${base}/api/state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        ...bootAuthedJson.data,
        settings: { ...bootAuthedJson.data.settings, siteTitle: 'PureNav Perf' },
      }),
    });
    assert.equal(putRes.status, 200);
    const bootAfterMut = await rawGet('/api/bootstrap', {
      'Accept-Encoding': 'gzip',
      Cookie: cookie,
      'If-None-Match': bootAuthed.headers.etag,
    });
    assert.equal(bootAfterMut.status, 200);
    assert.notEqual(bootAfterMut.headers.etag, bootAuthed.headers.etag);
    const bootAfterMutJson = JSON.parse(zlib.gunzipSync(bootAfterMut.body).toString('utf8'));
    assert.equal(bootAfterMutJson.data.settings.siteTitle, 'PureNav Perf');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
