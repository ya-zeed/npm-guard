import test from 'node:test';
import assert from 'node:assert/strict';
import { angularSteps } from '../src/commands.js';

// The orchestrator runs in the page; give it the few globals it touches while loading.
Object.assign(globalThis, { addEventListener() {}, localStorage: { getItem: () => null, setItem() {} }, document: { documentElement: {}, dispatchEvent() {}, addEventListener() {}, getElementById: () => null } });
const { live, nextUpgrade } = await import('../public/doctor.js');

const item = (name, from, to, kind) => ({ key: `${name}@${from}`, name, from, to, kind, resolves: [], also: [] });
const group = (...items) => ({ items, commands: ['x'], guide: angularSteps('npm', items), resolves: [] });
const plan = (p) => ({ plan: { routineMinor: { groups: [] }, routineMajor: { groups: [] }, minor: { groups: [] }, major: { groups: [] }, ...p } });
const ng = (from) => group(item('@angular/core', from, '22.3.4', 'major'), item('@angular/cli', from, '22.3.2', 'major'));
const run = (wish, stages = [], more = {}) => { live.run = { wish, stages, ...more }; };

test('only what was asked for is moved', () => {
  run({ chalk: { from: '4.1.2', to: '6.0.1', kind: 'major' } });
  const r = plan({ routineMinor: { groups: [group(item('dayjs', '1.11.0', '1.11.9', 'patch'))] }, routineMajor: { groups: [ng('20.3.0'), group(item('chalk', '4.1.2', '6.0.1', 'major'))] } });
  assert.deepEqual([nextUpgrade(r).kind, nextUpgrade(r).title], ['major', 'chalk']);
});
test('Angular goes one major at a time and stops where it was told to', () => {
  run({ '@angular/core': { from: '20.3.0', to: '21.0.0', kind: 'major' } });
  assert.equal(nextUpgrade(plan({ routineMajor: { groups: [ng('20.3.0')] } })).to, '21');
  assert.equal(nextUpgrade(plan({ routineMajor: { groups: [ng('21.2.0')] } })), null);
});
test('the climb goes on when the next major has become a security update', () => {
  run({ '@angular/core': { from: '20.3.0', to: '22.3.4', kind: 'major' } }, [{ keys: ['angular:21'] }]);
  assert.equal(nextUpgrade(plan({ major: { groups: [ng('21.2.0')] } })).to, '22');
});
test('small updates go together, then one by one when that fails, and never forever', () => {
  const groups = [group(item('a', '1.0.0', '1.1.0', 'minor')), group(item('b', '1.0.0', '1.1.0', 'minor'))];
  const wish = { a: { from: '1.0.0', to: '1.1.0', kind: 'minor' }, b: { from: '1.0.0', to: '1.1.0', kind: 'minor' } };
  run(wish);
  const both = nextUpgrade(plan({ routineMinor: { groups } }));
  assert.deepEqual([both.batch, both.items.length], [true, 2]);
  run(wish, [both], { single: true });
  const one = nextUpgrade(plan({ routineMinor: { groups } }));
  assert.deepEqual(one.items.map((i) => i.name), ['a']);
  run(wish, [both, one, { keys: ['b@1.1.0'] }], { single: true });
  assert.equal(nextUpgrade(plan({ routineMinor: { groups } })), null);
});
test('the Angular command names what each family needs', () => {
  const at = (name) => ({ name, from: '20.0.0', to: '21.0.0' });
  assert.deepEqual(angularSteps('npm', ['@angular/core', '@angular/cdk'].map(at)), ['npx ng update @angular/core@21 @angular/cdk@21']);
  assert.deepEqual(angularSteps('npm', ['@angular/core', '@angular/cdk', '@angular/material'].map(at)), ['npx ng update @angular/core@21 @angular/material@21']);
});
