import test from 'node:test';
import assert from 'node:assert/strict';
import { Aligner } from '../src/align.js';
import { AdvisoryDb } from '../src/advisories.js';
import { FixFinder } from '../src/fixes.js';
import { angularSteps, updateCommands } from '../src/commands.js';

const root = [{ path: '.', kind: 'dependencies', exact: true }];
/** installed: { name: version }, releases: { name: { version: { peer, deps } } } */
function aligner(installed, releases) {
  const packs = new Map(Object.entries(releases).map(([name, versions]) => [name, { name, latest: Object.keys(versions).at(-1), versions, time: {} }]));
  const packages = Object.entries(installed).map(([name, version]) => ({ key: name, name, pkg: name, installed: version, source: 'registry', workspaces: root }));
  return new Aligner({ packages, packs, finder: new FixFinder(packs, new AdvisoryDb(), new Set()) });
}
const goal = (key, ...options) => ({ key, options });
const lockstep = (peer) => ({ '18.2.13': { peer: { [peer]: '18.2.13' } }, '20.3.36': { peer: { [peer]: '20.3.36' } } });
const family = {
  '@angular/core': { '18.2.13': {}, '20.3.36': {} },
  '@angular/common': lockstep('@angular/core'),
  '@angular/platform-browser': lockstep('@angular/common'),
  '@angular/router': lockstep('@angular/common'),
};
const at18 = Object.fromEntries(Object.keys(family).map((n) => [n, '18.2.13']));

test('packages in lockstep all move, also the ones without a vulnerability', () => {
  const a = aligner(at18, family);
  const { state, blocked } = a.reach(a.start, [goal('@angular/common', '20.3.36')]);
  assert.deepEqual(blocked, []);
  assert.deepEqual(new Set(state.values()), new Set(['20.3.36']));
  assert.equal(a.groups(a.start, state).length, 1);
});
test('unrelated updates stay separate', () => {
  const a = aligner({ ...at18, lodash: '3.0.0' }, { ...family, lodash: { '3.0.0': {}, '4.0.0': {} } });
  const { state } = a.reach(a.start, [goal('@angular/core', '20.3.36'), goal('lodash', '4.0.0')]);
  assert.deepEqual(a.groups(a.start, state).map((g) => g.length).sort(), [1, 4]);
});
test('a package that accepts only the old version is raised to the closest release that fits', () => {
  const a = aligner({ react: '17.0.0', ui: '1.0.0' }, { react: { '17.0.0': {}, '18.0.0': {} }, ui: { '1.0.0': { peer: { react: '^17' } }, '2.0.0': { peer: { react: '^17 || ^18' } }, '3.0.0': { peer: { react: '^18' } } } });
  assert.equal(a.reach(a.start, [goal('react', '18.0.0')]).state.get('ui'), '2.0.0');
});
test('an update nobody can follow is reported with its blocker, and the rest goes on', () => {
  const a = aligner({ react: '17.0.0', stuck: '1.0.0', other: '1.0.0' }, { react: { '17.0.0': {}, '18.0.0': {} }, stuck: { '1.0.0': { peer: { react: '^17' } } }, other: { '1.0.0': {}, '2.0.0': {} } });
  const { state, blocked } = a.reach(a.start, [goal('react', '18.0.0'), goal('other', '2.0.0')]);
  assert.equal(state.get('react'), '17.0.0');
  assert.equal(state.get('other'), '2.0.0');
  assert.deepEqual(blocked.map((b) => [b.key, b.by.name, b.by.range]), [['react', 'stuck', '^17']]);
});
test('a mismatch the project already has does not block updates', () => {
  const a = aligner({ react: '18.0.0', old: '1.0.0' }, { react: { '18.0.0': {}, '19.0.0': {} }, old: { '1.0.0': { peer: { react: '^17' } } } });
  assert.deepEqual(a.reach(a.start, [goal('react', '19.0.0')]).blocked, []);
});
test('plugins hidden inside a shared config count as well', () => {
  const a = aligner({ eslint: '8.0.0', config: '1.0.0', parser: '1.0.0' }, {
    eslint: { '8.0.0': {}, '9.0.0': {}, '10.0.0': {} }, parser: { '1.0.0': { peer: { eslint: '^8' } }, '2.0.0': { peer: { eslint: '>=9' } } },
    config: { '1.0.0': { deps: { plugin: '^1.0.0' } } }, plugin: { '1.0.0': { peer: { eslint: '^8 || ^9' } } },
  });
  assert.equal(a.reach(a.start, [goal('parser', '2.0.0')]).state.get('eslint'), '9.0.0');
});
test('a linked group is one npm command, and Angular moves one major at a time', () => {
  const items = ['@angular/core', '@angular/cli'].map((name) => ({ name, pkg: name, from: '18.2.13', to: '20.3.36', target: '20.3.36', workspaces: root }));
  assert.deepEqual(updateCommands('npm', items, { linked: true }), ['npm install --force -E @angular/core@20.3.36 @angular/cli@20.3.36']);
  assert.deepEqual(angularSteps('npm', items), ['npx ng update @angular/core@19 @angular/cli@19', 'npx ng update @angular/core@20 @angular/cli@20']);
});
