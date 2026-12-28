import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'npm-guard-test-'));
process.env.PROJECTS_ROOT = path.join(tmp, 'projects');
process.env.DATA_DIR = path.join(tmp, 'data');
const write = async (f, v) => { const p = path.join(tmp, 'projects', f); await fs.mkdir(path.dirname(p), { recursive: true }); await fs.writeFile(p, typeof v === 'string' ? v : JSON.stringify(v)); };
await write('one/package.json', { name: 'one' });
await write('one/node_modules/dep/package.json', { name: 'dep' });
await write('mono/package.json', { name: 'mono', workspaces: ['packages/*'] });
await write('mono/packages/web/package.json', { name: 'web' });
await write('broken/package.json', '{ nope');
await fs.writeFile(path.join(tmp, 'secret.txt'), 'secret');
await fs.symlink(tmp, path.join(tmp, 'projects', 'link'));

const { server } = await import('../src/server.js');
let port;
before(() => new Promise((r) => server.listen(0, '127.0.0.1', () => { port = server.address().port; r(); })));
after(async () => { server.close(); await fs.rm(tmp, { recursive: true, force: true }); });

const call = (p, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const req = http.request({ port, host: '127.0.0.1', path: p, method, headers: { host: `localhost:${port}`, ...headers } }, (res) => {
    let s = '';
    res.on('data', (c) => { s += c; }).on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: s }));
  });
  req.on('error', reject);
  req.end(body);
});

test('finds projects, keeps workspaces with their root, skips node_modules and symlinks', async () => {
  const { projects } = JSON.parse((await call('/api/projects')).body);
  assert.deepEqual(projects.map((p) => p.path), ['broken', 'mono', 'one']);
  assert.equal(projects[0].error, 'bad-package-json');
  assert.equal(projects[1].workspaces, 1);
});
test('serves the page with a strict content policy', async () => {
  const r = await call('/');
  assert.equal(r.status, 200);
  assert.match(r.headers['content-security-policy'], /default-src 'self'/);
});
test('does not serve files outside the public folder', async () => {
  for (const p of ['/../package.json', '/..%2fpackage.json', '/%2e%2e/src/server.js', '/..%2f..%2fsecret.txt']) assert.equal((await call(p)).status, 404, p);
});
test('rejects other sites and rebinding hosts', async () => {
  const id = JSON.parse((await call('/api/projects')).body).projects[2].id;
  assert.equal((await call('/api/projects', { headers: { host: 'evil.example' } })).status, 403);
  assert.equal((await call('/api/projects', { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await call(`/api/projects/${id}/scan`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' })).status, 415);
});
test('unknown ids are 404, not a path', async () => {
  assert.equal((await call('/api/projects/aaaaaaaaaaaa/report')).status, 404);
  assert.equal((await call('/api/projects/..%2f..%2fetc/report')).status, 404);
});
