/**
 * Talks to the opencode server on this computer (`opencode serve`) straight from the page: opencode accepts
 * pages on localhost by default, so there is nothing to configure and nothing for Docker to reach.
 */
const store = (k, v, box = localStorage) => { try { if (v === undefined) return box.getItem(k); if (v) box.setItem(k, v); else box.removeItem(k); } catch { /* private window */ } return v; };
export const settings = {
  get port() { return store('opencode-port') || '4096'; }, set port(v) { store('opencode-port', v); },
  get password() { return store('opencode-password', undefined, sessionStorage) || ''; }, set password(v) { store('opencode-password', v, sessionStorage); },
  get model() { return store('opencode-model') || ''; }, set model(v) { store('opencode-model', v); },
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (code, detail) => Object.assign(new Error(code), { code, detail });

export async function call(method, path, { dir, body, query = {}, timeout = 30_000 } = {}) {
  const url = new URL(`http://localhost:${settings.port}${path}`);
  if (dir) url.searchParams.set('directory', dir);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  const headers = {};
  if (body) headers['content-type'] = 'application/json';
  if (settings.password) headers.authorization = `Basic ${btoa(`opencode:${settings.password}`)}`;
  let res;
  try { res = await fetch(url, { method, headers, body: body && JSON.stringify(body), signal: timeout ? AbortSignal.timeout(timeout) : undefined }); } catch (e) { throw fail('opencode-off', e.message); }
  if (res.status === 401) throw fail('opencode-password');
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) throw fail('opencode-error', data?.data?.message || data?.message || data?.name || text.slice(0, 300) || `HTTP ${res.status}`);
  return data;
}
/** A long wait should survive a hiccup of the server or a sleeping laptop. */
async function patient(...args) {
  for (let i = 0; ; i++) { try { return await call(...args); } catch (e) { if (e.code !== 'opencode-off' || i >= 20) throw e; await wait(1500); } }
}

export const health = () => call('GET', '/global/health', { timeout: 4000 });
/** opencode has to see the same folder as we do, under the path it has on this computer. */
export const sees = (dir) => call('GET', '/file', { dir, query: { path: '.' } }).then((l) => Array.isArray(l) && l.some((f) => f.name === 'package.json'), (e) => { if (e.code === 'opencode-off') throw e; return false; });
export async function models(dir) {
  const [config, all] = await Promise.all([call('GET', '/config', { dir }), call('GET', '/config/providers', { dir })]);
  return { current: config.model || '', groups: all.providers.map((p) => ({ name: p.name, models: Object.values(p.models).map((m) => ({ id: `${p.id}/${m.id}`, name: m.name || m.id })).sort((a, b) => a.name.localeCompare(b.name)) })).filter((g) => g.models.length) };
}

/* What it may do without asking. The last matching rule wins. Anything not listed is asked on the page. */
const RULES = [
  ['*', '*', 'allow'],
  ['external_directory', '*', 'deny'], ['question', '*', 'deny'], ['doom_loop', '*', 'deny'], ['plan_enter', '*', 'deny'],
  ['read', '*.env', 'deny'], ['read', '*.env.*', 'deny'], ['read', '*.env.example', 'allow'],
  ['edit', '*.env', 'deny'], ['edit', '*.env.*', 'deny'], ['edit', '.git/*', 'deny'],
  ['bash', '*', 'ask'],
  ...['ls *', 'ls', 'pwd', 'cd *', 'cat *', 'head *', 'tail *', 'grep *', 'rg *', 'wc *', 'sort *', 'echo *', 'mkdir *', 'true', 'node -v', 'node --version', 'node --check *',
    'npm run *', 'npm test*', 'npm install*', 'npm i *', 'npm ci*', 'npm ls*', 'npm view *', 'npm explain *', 'npm why *', 'npm uninstall *', 'npm update*', 'npm outdated*', 'npm audit*', 'npm -v',
    'pnpm *', 'yarn *', 'bun *', 'npx tsc*', 'npx ng *', 'npx eslint*', 'npx jest*', 'npx vitest*', 'npx prettier*', 'npx vite build*', 'npx next build*', 'npx next lint*',
    'git status*', 'git diff*', 'git log*', 'git show*'].map((p) => ['bash', p, 'allow']),
  ...['*.env*', '*publish*', 'sudo *', 'git push*', 'git commit*', 'git reset*', 'git checkout*', 'git clean*', 'git stash*', 'rm -rf /*', 'rm -rf ~*', '* login*', '*npm token*', '* dlx *'].map((p) => ['bash', p, 'deny']),
].map(([permission, pattern, action]) => ({ permission, pattern, action }));

export const openSession = (dir, title) => patient('POST', '/session', { dir, body: { title, permission: RULES } }).then((s) => s.id);
export const stopSession = (dir, id) => call('POST', `/session/${id}/abort`, { dir }).catch(() => {});
const messages = (dir, id, limit = 8) => patient('GET', `/session/${id}/message`, { dir, query: { limit } });
export const asks = (dir) => patient('GET', '/permission', { dir });
export const answer = (dir, id, reply) => call('POST', `/permission/${id}/reply`, { dir, body: { reply, ...(reply === 'reject' && { message: 'The owner said no to this. Do it another way, or leave it out.' }) } });

const DONE = 'npm-guard-ok';
/** Run a command on this computer. opencode does not report exit codes, so success is made to print a mark. */
export async function shell(dir, session, command, { stopped, limit = 15 * 60_000 }) {
  const before = new Set((await messages(dir, session)).map((m) => m.info.id));
  let refused = null;
  // The answer only comes when the command ends, longer than some browsers wait, so progress is read separately.
  call('POST', `/session/${session}/shell`, { dir, body: { agent: 'build', command: `${command} && echo ${DONE}` }, timeout: 0 }).catch((e) => { refused = e; });
  const start = Date.now();
  for (;;) {
    await wait(700);
    const mine = (await messages(dir, session)).filter((m) => !before.has(m.info.id)).flatMap((m) => m.parts).find((p) => p.type === 'tool');
    if (mine && ['completed', 'error'].includes(mine.state.status)) {
      const raw = mine.state.output || mine.state.metadata?.output || mine.state.error || '';
      // eslint-disable-next-line no-control-regex
      const output = raw.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/^.*\r(?!\n)/gm, '').trimEnd();
      return { ok: output.endsWith(DONE), output: output.replace(new RegExp(`\\s*${DONE}$`), '').slice(-12_000) };
    }
    if (refused && !mine && Date.now() - start > 8000) throw refused;
    if (stopped()) { await stopSession(dir, session); throw fail('stopped'); }
    if (Date.now() - start > limit) { await stopSession(dir, session); return { ok: false, timeout: true, output: '' }; }
  }
}

/** Hand the model a job and wait until it is done. `seen` receives what it is doing, `asked` its open questions. */
export async function work(dir, session, text, { model, stopped, seen, asked, limit = 40 * 60_000 }) {
  const before = new Set((await messages(dir, session, 200)).map((m) => m.info.id));
  const slash = (model || '').indexOf('/');
  await patient('POST', `/session/${session}/prompt_async`, { dir, body: { parts: [{ type: 'text', text }], ...(slash > 0 && { model: { providerID: model.slice(0, slash), modelID: model.slice(slash + 1) } }) } });
  const start = Date.now();
  let quiet = 0;
  for (;;) {
    await wait(1000);
    const [status, open, all] = [await patient('GET', '/session/status', { dir }), await asks(dir), await messages(dir, session, 30)];
    const fresh = all.filter((m) => !before.has(m.info.id) && m.info.role === 'assistant');
    const state = status[session];
    seen(fresh.flatMap((m) => m.parts), state?.type === 'retry' ? state.message : null);
    asked(open);
    const last = fresh.at(-1);
    if (last?.info.error && last.info.error.name !== 'MessageAbortedError' && !state) throw fail('model-error', last.info.error.data?.message || last.info.error.name);
    // Between two steps the session is idle for a moment, so it has to stay idle.
    quiet = !state || state.type === 'idle' ? quiet + 1 : 0;
    if (quiet >= 2 && last?.info.time?.completed) return last.parts.filter((p) => p.type === 'text' && !p.synthetic).map((p) => p.text).join('\n').trim();
    if (quiet >= 15) throw fail('model-error', 'no answer');
    if (stopped()) { await stopSession(dir, session); throw fail('stopped'); }
    if (Date.now() - start > limit) { await stopSession(dir, session); throw fail('too-long'); }
  }
}
