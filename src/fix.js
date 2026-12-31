/** The file side of a repair run: its record, its save points, and the commands that prove the project works. */
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';
import { INSTALL, assertWritable, likeBefore, parse, readOwn, writeAll } from './apply.js';
import * as points from './snapshot.js';
import { writeJson } from './util.js';

const fail = (status, code, detail) => Object.assign(new Error(code), { status, code, detail });
const runFile = (id) => path.join(config.dataDir, 'fix', id, 'run.json');
export const readRun = (id) => fs.readFile(runFile(id), 'utf8').then(JSON.parse).catch(() => null);

/**
 * Commands that show whether the project still works, taken from its own scripts. Only ones that end by
 * themselves: a dev server or a watching test runner would hang forever.
 */
export function checksOf(project, manager) {
  const s = project.pkg.scripts || {};
  const run = { pnpm: 'pnpm run', yarn: 'yarn run', 'yarn-berry': 'yarn run', bun: 'bun run' }[manager] || 'npm run';
  const args = (script, extra) => `${run} ${script}${extra ? `${run === 'npm run' ? ' --' : ''} ${extra}` : ''}`;
  const out = [];
  const typed = ['typecheck', 'type-check', 'check-types', 'types', 'tsc'].find((k) => s[k] && !/--watch|\s-w\b/.test(s[k]));
  if (typed) out.push({ name: 'types', command: args(typed) });
  if (s.build && !/--watch|\s-w\b/.test(s.build)) out.push({ name: 'build', command: args('build') });
  const t = s.test || '';
  if (t && !/no test specified/.test(t)) {
    if (/\bng test\b/.test(t)) out.push({ name: 'test', command: args('test', '--watch=false --browsers=ChromeHeadless') });
    else if (/react-scripts test/.test(t)) out.push({ name: 'test', command: args('test', '--watchAll=false') });
    else if (/\bvitest\b/.test(t) && !/vitest run|--run/.test(t)) out.push({ name: 'test', command: args('test', '--run') });
    else if (/\b(jest|mocha|ava|tap|vitest|jasmine|uvu|tape)\b|node (--\S+ )*--test/.test(t) && !/--watch|\s-w\b/.test(t)) out.push({ name: 'test', command: args('test') });
  }
  // Nothing of its own: the root of a monorepo can still build its packages, and TypeScript can check itself.
  if (!out.length && !typed && project.workspaces.some((w) => w.pkg.scripts?.build) && run === 'npm run') out.push({ name: 'build', command: 'npm run build --workspaces --if-present' });
  if (!out.length && project.hasTsconfig) out.push({ name: 'types', command: 'npx tsc --noEmit' });
  return out;
}

const exists = (f) => fs.access(f).then(() => true, () => false);

export async function startRun(project, { model, lang, manager = 'npm' }) {
  await assertWritable(project, ['package.json']);
  await points.canSave(project);
  await points.forget(project.id); // the last run can no longer be undone from here on
  const saved = await points.save(project, 'start');
  const has = (f) => exists(path.join(project.dir, f));
  const run = {
    id: crypto.randomUUID(), at: new Date().toISOString(), status: 'running', model: typeof model === 'string' ? model.slice(0, 300) : '', lang: lang === 'en' ? 'en' : 'ar',
    install: INSTALL[manager] || INSTALL.npm, installed: await has('node_modules'), skipped: saved.skipped.slice(0, 20),
    checks: checksOf({ ...project, hasTsconfig: await has('tsconfig.json') && await has('node_modules/typescript') }, manager), stages: [], before: null, after: null,
  };
  await writeJson(runFile(project.id), run);
  return run;
}
/** The page keeps the story of the run; which run it is and when it began are not up to the page. */
export async function saveRun(id, run) {
  const old = await readRun(id);
  if (!old || !run || run.id !== old.id) throw fail(409, 'run-replaced');
  await writeJson(runFile(id), { ...run, at: old.at });
  return { ok: true };
}
const pointName = (p) => { if (!/^(start|end|s\d{1,4})$/.test(p)) throw fail(400, 'bad-save-point'); return p; };
let counter = Date.now() % 9000;
export async function savePoint(project) {
  const point = `s${(counter = (counter + 1) % 9999)}`;
  await points.save(project, point);
  return { point };
}
export const restorePoint = async (project, point) => ({ changes: await points.restore(project, pointName(point), 'before-restore') });
export async function finishRun(project) {
  await points.save(project, 'end');
  return { ok: true };
}
export const diffOf = (project) => points.differences(project, 'start');

/** Back to how the project was before the run, unless something was edited after it ended. */
export async function undoRun(project, force) {
  const edited = await points.changedSince(project, 'end').catch(() => []);
  if (edited.length && !force) throw fail(409, 'edited-since', edited.slice(0, 8).map((c) => c.file).join(', '));
  return { changes: await points.restore(project, 'start', 'undone') };
}

/** Write the plan's forced versions into package.json. pnpm keeps them in its workspace file. */
export async function override(project, snippet, names) {
  if (!snippet) throw fail(422, 'nothing-to-override');
  // Keys are a name, or name@version when two installed versions need different ones.
  const pick = (map) => Object.fromEntries(Object.entries(map).filter(([k]) => !names || names.includes(k.replace(/(?!^)@.*$/, ''))));
  const file = snippet.file;
  if (file !== 'package.json') {
    const YAML = (await import('yaml')).default;
    const old = await readOwn(project, file).catch((e) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
    if (old === null) { await fs.writeFile(path.join(project.dir, file), YAML.stringify({ overrides: pick(YAML.parse(snippet.code).overrides) }), { flag: 'wx' }); return { ok: true }; }
    const doc = YAML.parseDocument(old);
    for (const [k, v] of Object.entries(pick(YAML.parse(snippet.code).overrides))) doc.setIn(['overrides', k], v);
    await writeAll(project, [{ file, before: old, after: String(doc) }]);
    return { ok: true };
  }
  const before = await readOwn(project, file);
  const pkg = parse(before);
  for (const [section, map] of Object.entries(JSON.parse(snippet.code))) pkg[section] = { ...pkg[section], ...pick(map) };
  await writeAll(project, [{ file, before, after: likeBefore(before, pkg) }]);
  return { ok: true };
}
