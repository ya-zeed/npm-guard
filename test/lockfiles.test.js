import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLockfile } from '../src/lockfiles/index.js';

const pkg = { name: 'app', dependencies: { a: '^1.0.0' }, devDependencies: { d: '^1.0.0' } };
/** Every manager must describe the same project the same way: a -> b, and d -> b (dev only for d). */
function check(graph, { specs = true } = {}) {
  const by = Object.fromEntries([...graph.nodes.values()].map((n) => [n.name, n]));
  assert.deepEqual(Object.keys(by).sort(), ['a', 'b', 'd']);
  assert.equal(by.b.version, '2.0.0');
  assert.equal(graph.nodes.get(by.a.deps[0].to), by.b);
  if (specs) assert.equal(by.a.deps[0].spec, '^2.0.0');
  assert.deepEqual([by.a.prod, by.b.prod, by.d.prod], [true, true, false]);
  const root = graph.roots.find((r) => r.path === '.');
  assert.equal(root.name, 'app');
  assert.deepEqual(root.deps.map((d) => [d.name, d.kind]).sort(), [['a', 'prod'], ['d', 'dev']]);
}

test('npm v3', () => check(parseLockfile('package-lock.json', JSON.stringify({ lockfileVersion: 3, packages: {
  '': pkg, 'node_modules/a': { version: '1.0.0', dependencies: { b: '^2.0.0' } }, 'node_modules/b': { version: '2.0.0' }, 'node_modules/d': { version: '1.0.0', dev: true, dependencies: { b: '^2.0.0' } } } }), pkg)));

test('npm v1', () => check(parseLockfile('package-lock.json', JSON.stringify({ lockfileVersion: 1, dependencies: {
  a: { version: '1.0.0', requires: { b: '^2.0.0' } }, b: { version: '2.0.0' }, d: { version: '1.0.0', requires: { b: '^2.0.0' } } } }), pkg)));

test('npm picks the nearest nested copy and follows workspaces', () => {
  const g = parseLockfile('package-lock.json', JSON.stringify({ lockfileVersion: 3, packages: {
    '': { name: 'app', workspaces: ['packages/*'], dependencies: { a: '1' } }, 'packages/web': { name: 'web', dependencies: { b: '1' } },
    'node_modules/web': { resolved: 'packages/web', link: true }, 'node_modules/a': { version: '1.0.0', dependencies: { b: '2' } },
    'node_modules/a/node_modules/b': { version: '2.0.0' }, 'node_modules/b': { version: '1.0.0' } } }), { name: 'app' });
  assert.equal(g.nodes.get(g.nodes.get('node_modules/a').deps[0].to).version, '2.0.0');
  assert.equal(g.nodes.get(g.roots.find((r) => r.name === 'web').deps[0].to).version, '1.0.0');
});

test('yarn classic', () => check(parseLockfile('yarn.lock', `# yarn lockfile v1


a@^1.0.0:
  version "1.0.0"
  dependencies:
    b "^2.0.0"

"b@^2.0.0", b@~2.0.0:
  version "2.0.0"

d@^1.0.0:
  version "1.0.0"
  dependencies:
    b "^2.0.0"
`, pkg)));

test('yarn berry', () => check(parseLockfile('yarn.lock', `__metadata:
  version: 8

"a@npm:^1.0.0":
  version: 1.0.0
  resolution: "a@npm:1.0.0"
  dependencies:
    b: "npm:^2.0.0"

"b@npm:^2.0.0, b@npm:~2.0.0":
  version: 2.0.0
  resolution: "b@npm:2.0.0"

"d@npm:^1.0.0":
  version: 1.0.0
  resolution: "d@npm:1.0.0"
  dependencies:
    b: "npm:^2.0.0"

"app@workspace:.":
  version: 0.0.0-use.local
  resolution: "app@workspace:."
  dependencies:
    a: "npm:^1.0.0"
    d: "npm:^1.0.0"
`, pkg)));

test('pnpm v9', () => check(parseLockfile('pnpm-lock.yaml', `lockfileVersion: '9.0'
importers:
  .:
    dependencies:
      a: { specifier: ^1.0.0, version: 1.0.0(b@2.0.0) }
    devDependencies:
      d: { specifier: ^1.0.0, version: 1.0.0 }
packages:
  a@1.0.0: { resolution: { integrity: x } }
  b@2.0.0: { resolution: { integrity: x } }
  d@1.0.0: { resolution: { integrity: x } }
snapshots:
  a@1.0.0(b@2.0.0): { dependencies: { b: 2.0.0 } }
  b@2.0.0: {}
  d@1.0.0: { dependencies: { b: 2.0.0 } }
`, pkg), { specs: false }));

test('pnpm v5', () => check(parseLockfile('pnpm-lock.yaml', `lockfileVersion: 5.4
specifiers: { a: ^1.0.0, d: ^1.0.0 }
dependencies: { a: 1.0.0_b@2.0.0 }
devDependencies: { d: 1.0.0 }
packages:
  /a/1.0.0_b@2.0.0: { dependencies: { b: 2.0.0 } }
  /b/2.0.0: {}
  /d/1.0.0: { dependencies: { b: 2.0.0 } }
`, pkg), { specs: false }));

test('bun', () => check(parseLockfile('bun.lock', `{
  "lockfileVersion": 1,
  "workspaces": { "": { "name": "app", "dependencies": { "a": "^1.0.0", }, "devDependencies": { "d": "^1.0.0", }, }, },
  "packages": {
    "a": ["a@1.0.0", "", { "dependencies": { "b": "^2.0.0" } }, "sha512-x"],
    "b": ["b@2.0.0", "", {}, "sha512-x"],
    "d": ["d@1.0.0", "", { "dependencies": { "b": "^2.0.0" } }, "sha512-x"],
  }
}`, pkg)));

test('private, git and local packages are never treated as public', () => {
  const g = parseLockfile('package-lock.json', JSON.stringify({ lockfileVersion: 3, packages: { '': {},
    'node_modules/pub': { version: '1.0.0', resolved: 'https://registry.npmjs.org/pub/-/pub-1.0.0.tgz' },
    'node_modules/@corp/x': { version: '1.0.0', resolved: 'https://npm.corp.example/x.tgz' },
    'node_modules/g': { version: '1.0.0', resolved: 'git+ssh://git@github.com/o/r.git#abc' } } }), {});
  assert.deepEqual([...g.nodes.values()].map((n) => n.source), ['registry', 'private', 'git']);
});
