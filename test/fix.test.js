import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'npm-guard-fix-'));
process.env.PROJECTS_ROOT = path.join(tmp, 'projects');
process.env.DATA_DIR = path.join(tmp, 'data');
const points = await import('../src/snapshot.js');
const { checksOf, override } = await import('../src/fix.js');
test.after(() => fs.rm(tmp, { recursive: true, force: true }));

async function project(id, files) {
  const dir = path.join(tmp, 'projects', id);
  for (const [f, text] of Object.entries(files)) { await fs.mkdir(path.dirname(path.join(dir, f)), { recursive: true }); await fs.writeFile(path.join(dir, f), text); }
  return { id, dir, workspaces: [], pkg: {} };
}
const read = (p, f) => fs.readFile(path.join(p.dir, f), 'utf8');

test('a save point brings back changed, deleted and new files, and leaves secrets and installed packages alone', async () => {
  const p = await project('a', { 'src/x.js': 'one', 'src/build/y.js': 'two', '.env': 'KEY=1', 'node_modules/m/i.js': 'm' });
  await points.save(p, 'start');
  await fs.writeFile(path.join(p.dir, 'src/x.js'), 'changed');
  await fs.rm(path.join(p.dir, 'src/build'), { recursive: true });
  await fs.writeFile(path.join(p.dir, 'src/new.js'), 'new');
  await fs.writeFile(path.join(p.dir, '.env'), 'KEY=2');
  assert.deepEqual((await points.changedSince(p, 'start')).map((c) => `${c.kind} ${c.file}`), ['removed src/build/y.js', 'added src/new.js', 'changed src/x.js']);
  await points.restore(p, 'start', 'undone');
  assert.equal(await read(p, 'src/x.js'), 'one');
  assert.equal(await read(p, 'src/build/y.js'), 'two');
  await assert.rejects(read(p, 'src/new.js'));
  assert.equal(await read(p, '.env'), 'KEY=2');
  // What was there before going back is kept too.
  await points.restore(p, 'undone', 'again');
  assert.equal(await read(p, 'src/x.js'), 'changed');
  assert.ok(!Object.keys((await points.load('a', 'start')).files).some((f) => /env|node_modules/.test(f)));
});
test('going back never writes through a folder that became a link', async () => {
  const p = await project('b', { 'src/x.js': 'one' });
  await points.save(p, 'start');
  await fs.rm(path.join(p.dir, 'src'), { recursive: true });
  await fs.mkdir(path.join(tmp, 'outside'));
  await fs.symlink(path.join(tmp, 'outside'), path.join(p.dir, 'src'));
  await assert.rejects(points.restore(p, 'start', 'undone'), { code: 'not-a-plain-file' });
  assert.deepEqual(await fs.readdir(path.join(tmp, 'outside')), []);
});
test('line differences', () => {
  const text = Array.from({ length: 30 }, (_, i) => `l${i}`);
  const next = [...text]; next[4] = 'X'; next.splice(20, 1); next.push('end');
  const hunks = points.lineDiff(text.join('\n'), next.join('\n'));
  assert.deepEqual(hunks.map((k) => k.at), [2, 18, 27]);
  assert.deepEqual(hunks.flatMap((k) => k.lines).filter((l) => l[0] !== ' '), [['-', 'l4'], ['+', 'X'], ['-', 'l20'], ['+', 'end']]);
  assert.deepEqual(points.lineDiff('a\nb', 'a\nb'), []);
});
test('only commands that end by themselves are used as checks', () => {
  const of = (scripts, manager = 'npm', more = {}) => checksOf({ pkg: { scripts }, workspaces: [], ...more }, manager).map((c) => c.command);
  assert.deepEqual(of({ build: 'ng build', test: 'ng test' }), ['npm run build', 'npm run test -- --watch=false --browsers=ChromeHeadless']);
  assert.deepEqual(of({ build: 'tsc -w', test: 'jest --watch', dev: 'vite' }), []);
  assert.deepEqual(of({ typecheck: 'tsc', test: 'vitest' }, 'pnpm'), ['pnpm run typecheck', 'pnpm run test --run']);
  assert.deepEqual(of({ test: 'echo "Error: no test specified" && exit 1' }), []);
  assert.deepEqual(of({}, 'npm', { hasTsconfig: true }), ['npx tsc --noEmit']);
});
test('forced versions join the ones already there, all or by name', async () => {
  const p = await project('c', { 'package.json': '{\n    "name": "c",\n    "overrides": { "a": "1" }\n}\n', 'pnpm-workspace.yaml': '# mine\npackages:\n  - x\n' });
  await override(p, { file: 'package.json', code: JSON.stringify({ overrides: { b: '^2.0.0', '@s/c@1.0.0': '^3.0.0', d: '^4.0.0' } }) }, ['b', '@s/c']);
  assert.deepEqual(JSON.parse(await read(p, 'package.json')).overrides, { a: '1', b: '^2.0.0', '@s/c@1.0.0': '^3.0.0' });
  assert.match(await read(p, 'package.json'), /^ {4}"name"/m);
  await override(p, { file: 'pnpm-workspace.yaml', code: 'overrides:\n  "b": "^2.0.0"' });
  assert.match(await read(p, 'pnpm-workspace.yaml'), /# mine[\s\S]*- x[\s\S]*overrides:\n {2}b: \^2\.0\.0/);
});
test('a file that could not be saved is never deleted on the way back', async () => {
  const p = await project('d', { 'a.js': 'a', 'big.bin': 'x'.repeat(5_000_001) });
  assert.deepEqual((await points.save(p, 'start')).skipped, ['big.bin']);
  await fs.writeFile(path.join(p.dir, 'big.bin'), 'small now');
  await fs.writeFile(path.join(p.dir, 'a.js'), 'changed');
  assert.deepEqual((await points.restore(p, 'start', 'undone')).map((c) => c.file), ['a.js']);
  assert.equal(await read(p, 'big.bin'), 'small now');
});
