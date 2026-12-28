import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'npm-guard-apply-'));
process.env.PROJECTS_ROOT = path.join(tmp, 'projects');
process.env.DATA_DIR = path.join(tmp, 'data');
const { editJson, newSpec, undoApplied } = await import('../src/apply.js');
const { sha, writeJson } = await import('../src/util.js');
test.after(() => fs.rm(tmp, { recursive: true, force: true }));

test('a new range keeps the style of the old one', () => {
  const cases = [['1.0.0', '2.0.0'], ['^1.0.0', '^2.0.0'], ['~1.0.0', '~2.0.0'], ['npm:other@^1.0.0', 'npm:other@^2.0.0'], ['npm:@a/b@1.0.0', 'npm:@a/b@2.0.0'], ['*', '*'], ['>=1', '>=1'], ['1.x', '^2.0.0'], ['workspace:*', null], ['catalog:', null]];
  for (const [old, want] of cases) assert.equal(newSpec(old, '2.0.0'), want, old);
  assert.equal(newSpec('^1.0.0', '2.0.0', true), '^1.0.0 || ^2.0.0');
  assert.equal(newSpec('>=1', '2.0.0', true), '>=1');
});
test('only the version changes, everything else in the file stays as it was', () => {
  const text = '\uFEFF{\r\n\t"name": "a",\r\n\t"files": ["x", "lodash"],\r\n\t"scripts": { "lodash": "1.0.0" },\r\n\t"dependencies": {\r\n\t\t"lodash" : "^1.0.0", "a\\"b": "1"\r\n\t},\r\n\t"nested": { "dependencies": { "lodash": "^1.0.0" } }\r\n}\r\n';
  assert.equal(editJson(text, [[['dependencies', 'lodash'], '^2.0.0']]), text.replace('"lodash" : "^1.0.0"', '"lodash" : "^2.0.0"'));
});
test('undo restores the files, but not over later edits unless told to', async () => {
  const dir = path.join(tmp, 'projects', 'app');
  await fs.mkdir(dir, { recursive: true });
  await fs.mkdir(path.join(tmp, 'data', 'b'), { recursive: true });
  await fs.writeFile(path.join(tmp, 'data', 'b', 'package.json'), 'old');
  await fs.writeFile(path.join(dir, 'package.json'), 'edited');
  await writeJson(path.join(tmp, 'data', 'applied', 'x.json'), [{ backup: 'b', next: ['npm install'], files: [{ file: 'package.json', hash: sha('new') }] }]);
  await assert.rejects(undoApplied({ id: 'x', dir }), { code: 'edited-since' });
  assert.equal(await fs.readFile(path.join(dir, 'package.json'), 'utf8'), 'edited');
  await undoApplied({ id: 'x', dir }, true);
  assert.equal(await fs.readFile(path.join(dir, 'package.json'), 'utf8'), 'old');
  assert.equal(await fs.readFile(path.join(tmp, 'data', 'b', 'undone', 'package.json'), 'utf8'), 'edited');
  await assert.rejects(undoApplied({ id: 'x', dir }), { code: 'nothing-to-undo' });
});
test('a linked file is never written through', async () => {
  const dir = path.join(tmp, 'projects', 'linked');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(tmp, 'outside.json'), 'outside');
  await fs.symlink(path.join(tmp, 'outside.json'), path.join(dir, 'package.json'));
  await writeJson(path.join(tmp, 'data', 'applied', 'y.json'), [{ backup: 'b', next: ['npm install'], files: [{ file: 'package.json', hash: sha('outside') }] }]);
  await assert.rejects(undoApplied({ id: 'y', dir }, true), { code: 'not-a-plain-file' });
  assert.equal(await fs.readFile(path.join(tmp, 'outside.json'), 'utf8'), 'outside');
});
