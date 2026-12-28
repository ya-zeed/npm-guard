import test from 'node:test';
import assert from 'node:assert/strict';
import { AdvisoryDb, rangeOf } from '../src/advisories.js';
import { FixFinder } from '../src/fixes.js';
import { highlights, splitChangelog } from '../src/changelog.js';
import { importsIn } from '../src/usage.js';
import { isSafeName, removeCommands, updateCommands } from '../src/commands.js';
import { safeManifest } from '../src/npm-runner.js';

const pack = (name, versions, latest) => [name, { name, latest: latest || Object.keys(versions).at(-1), versions, time: {} }];
function finder(range = '<1.1.0', parents = { '1.0.0': { deps: { bad: '^1.0.0' } } }) {
  const packs = new Map([pack('bad', { '1.0.0': {}, '1.1.0': {} }), pack('top', parents)]);
  const db = new AdvisoryDb();
  db.add('bad', { id: 'GHSA-1', severity: 'high', range });
  return new FixFinder(packs, db, new Set(['bad', 'top']));
}
const installed = new Map([['bad|GHSA-1', 'high']]);

test('a fix inside the allowed range only needs a lockfile refresh', () => {
  const { steps, remains } = finder().plan('top', '1.0.0', installed, 0);
  assert.deepEqual(steps.map((s) => s.kind), ['refresh']);
  assert.deepEqual(remains, []);
});
test('a pinned vulnerable dependency needs a newer parent, and the closest major wins', () => {
  const f = finder('<1.1.0', { '1.0.0': { deps: { bad: '1.0.0' } }, '1.2.0': { deps: { bad: '1.0.0' } }, '2.0.0': { deps: { bad: '1.1.0' } }, '3.0.0': { deps: {} } });
  const { steps } = f.plan('top', '1.0.0', installed, 0);
  assert.deepEqual(steps.map((s) => [s.kind, s.target]), [['major', '2.0.0']]);
});
test('no fixed release means nothing is promised', () => {
  const { steps, remains } = finder('>=0').plan('top', '1.0.0', installed, 0);
  assert.deepEqual([steps, remains], [[], ['bad|GHSA-1']]);
});
test('dependency cycles end', () => {
  const f = finder('<1.1.0', { '1.0.0': { deps: { bad: '^1.0.0', top: '^1.0.0' } } });
  assert.equal(f.residual('top', '1.0.0').size, 0);
});
test('OSV ranges', () => {
  assert.equal(rangeOf({ events: [{ introduced: '0' }, { fixed: '1.2.0' }, { introduced: '2.0.0' }] }), '>=0.0.0-0 <1.2.0 || >=2.0.0');
  const db = new AdvisoryDb();
  db.add('x', { id: 'MAL-1', versions: ['6.6.6'] });
  assert.equal(db.match('x', '6.6.6').length, 1);
  assert.equal(db.match('x', '1.0.0').length, 0);
});
test('changelog styles', () => {
  assert.deepEqual(splitChangelog('# Changelog\n## [2.0.0](u) (2024-01-01)\n### Upgrade from 1.0.0\n- x\n## 1.5.0\n- y').map((s) => s.version), ['2.0.0', '1.5.0']);
  assert.deepEqual(splitChangelog('4.18.2 / 2022-10-08\n====\n\n  * Fix it\n\n4.18.1 / 2022-04-29\n====\n').map((s) => [s.version, s.body]), [['4.18.2', '* Fix it'], ['4.18.1', '']]);
  const h = highlights([{ version: '2.0.0', body: '### Breaking changes\n- renamed the option\n### Features\n- a new thing\n- drop support for Node 12' }]);
  assert.equal(h.breaking.length, 2);
  assert.equal(h.added.length, 1);
});
test('imports', () => {
  const names = importsIn(`import a, { b as c } from 'pkg-a';\nconst { x } = require("@s/pkg/sub");\nimport 'side';\nawait import('dyn');\nimport './local';\nimport fs from 'node:fs';\nimport y from '@/alias';`).map((i) => i.pkg).sort();
  assert.deepEqual(names, ['@s/pkg', 'dyn', 'pkg-a', 'side']);
});
test('names that could smuggle shell syntax or flags never reach a command', () => {
  for (const bad of ['a;rm -rf /', '$(x)', '--registry=evil', '-g', 'a b', '../x', '@a/b/c']) assert.equal(isSafeName(bad), false, bad);
  assert.deepEqual(updateCommands('npm', [{ name: 'x;id', pkg: 'x;id', target: '1.0.0', workspaces: [{ path: '.', kind: 'prod' }] }]), []);
  assert.deepEqual(updateCommands('npm', [{ name: 'ok', pkg: 'ok', target: '1.0.0; id', workspaces: [{ path: '.', kind: 'prod' }] }]), []);
});
test('trial runs drop scripts and anything outside the registry', () => {
  const { manifest, dropped } = safeManifest({ name: 'x', scripts: { postinstall: 'evil' }, dependencies: { ok: '^1', git: 'git+https://h/x.git', gh: 'user/repo', f: 'file:../x', url: 'https://h/x.tgz', al: 'npm:other@^2' } });
  assert.equal(manifest.scripts, undefined);
  assert.deepEqual(manifest.dependencies, { ok: '^1', al: 'npm:other@^2' });
  assert.deepEqual(dropped, ['git', 'gh', 'f', 'url']);
});

test('malware gets a removal command, never an update', () => {
  const at = (path, name) => ({ path, name });
  assert.deepEqual(removeCommands('npm', 'evil', [at('.', 'root'), at('packages/a', '@x/a')]), ['npm uninstall evil', 'npm uninstall evil -w packages/a']);
  assert.deepEqual(removeCommands('pnpm', 'evil', [at('packages/a', '@x/a')]), ['pnpm --filter @x/a remove evil']);
  assert.deepEqual(removeCommands('yarn', 'evil', [at('packages/a', '@x/a')]), ['yarn workspace @x/a remove evil']);
  assert.deepEqual(removeCommands('bun', 'evil', [at('.', 'root')]), ['bun remove evil']);
  assert.deepEqual(removeCommands('npm', 'evil; rm -rf /', [at('.', 'root')]), []);
});
