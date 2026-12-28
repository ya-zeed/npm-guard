/**
 * Talks to the opencode server on this computer (`opencode serve`) straight from the page: opencode accepts
 * pages on localhost by default, so there is nothing to configure and nothing for Docker to reach.
 */
const store = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch { /* private window */ } return v; };
/** Made once and kept in this browser, so that the command to copy already carries a password the page knows. */
const own = () => store('opencode-own') || store('opencode-own', [...crypto.getRandomValues(new Uint8Array(12))].map((x) => x.toString(16).padStart(2, '0')).join(''));
export const settings = {
  get port() { return store('opencode-port') || '4096'; }, set port(v) { store('opencode-port', v); },
  get password() { return store('opencode-password') || own(); }, set password(v) { store('opencode-password', v); },
  get model() { return store('opencode-model') || ''; }, set model(v) { store('opencode-model', v); },
};
/** opencode 2 always has a password; both generations read it from this variable. */
export const startCommand = () => (/win/i.test(navigator.userAgentData?.platform || navigator.platform) ? `$env:OPENCODE_SERVER_PASSWORD='${own()}'; opencode serve` : `OPENCODE_SERVER_PASSWORD=${own()} opencode serve`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (code, detail) => Object.assign(new Error(code), { code, detail });

let generation = 1; // opencode 1 and 2 have different APIs; health() finds out which one answers

export async function call(method, path, { dir, body, query = {}, timeout = 30_000 } = {}) {
  const url = new URL(`http://localhost:${settings.port}${path}`);
  if (dir) url.searchParams.set(generation === 2 ? 'location[directory]' : 'directory', dir);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  const headers = { authorization: `Basic ${btoa(`opencode:${settings.password}`)}` };
  if (body) headers['content-type'] = 'application/json';
  let res, text;
  try {
    res = await fetch(url, { method, headers, body: body && JSON.stringify(body), signal: timeout ? AbortSignal.timeout(timeout) : undefined });
    text = await res.text();
  } catch (e) { throw fail('opencode-off', e.message); }
  if (res.status === 401) throw fail('opencode-password');
  let data = null;
  // Unknown addresses are answered with a web page, which must not pass for an answer.
  try { data = text ? JSON.parse(text) : null; } catch { throw fail('opencode-version', `${method} ${path}`); }
  if (!res.ok) throw fail('opencode-error', data?.data?.message || data?.message || data?.name || text.slice(0, 300) || `HTTP ${res.status}`);
  return data;
}
/** A long wait should survive a hiccup of the server or a sleeping laptop. */
async function patient(...args) {
  for (let i = 0; ; i++) { try { return await call(...args); } catch (e) { if (e.code !== 'opencode-off' || i >= 20) throw e; await wait(1500); } }
}

export async function health() {
  try { return await hello(); } catch (e) {
    // A pasted password is gone once opencode restarts; the one in our own command may fit again.
    if (e.code !== 'opencode-password' || !store('opencode-password')) throw e;
    settings.password = '';
    return hello();
  }
}
async function hello() {
  try { return await version(); } catch (e) {
    if (e.code !== 'opencode-off') throw e;
    // opencode 1 refuses a wrong password in a way the browser reports as nobody there. Knock without looking.
    const there = await fetch(`http://localhost:${settings.port}/global/health`, { mode: 'no-cors', signal: AbortSignal.timeout(3000) }).then(() => true, () => false);
    throw there ? fail('opencode-password') : e;
  }
}
async function version() {
  const v1 = await call('GET', '/global/health', { timeout: 4000 }).catch((e) => { if (['opencode-version', 'opencode-error'].includes(e.code)) return null; throw e; });
  if (v1?.version) { generation = 1; return { version: v1.version }; }
  const v2 = await call('GET', '/api/info', { timeout: 4000 });
  if (!v2?.version) throw fail('opencode-version', `localhost:${settings.port}`);
  generation = 2;
  return { version: v2.version };
}
const v2 = () => generation === 2;

/** opencode has to see the same folder as we do, under the path it has on this computer. */
export async function sees(dir) {
  try {
    const list = v2() ? (await call('GET', '/api/fs/list', { dir })).data.map((f) => f.path) : (await call('GET', '/file', { dir, query: { path: '.' } })).map((f) => f.name);
    return list.includes('package.json');
  } catch (e) { if (e.code === 'opencode-error') return false; throw e; }
}
const sorted = (groups) => groups.filter((g) => g.models.length).map((g) => ({ ...g, models: g.models.sort((a, b) => a.name.localeCompare(b.name)) }));
export async function models(dir) {
  if (!v2()) {
    const [config, all] = await Promise.all([call('GET', '/config', { dir }), call('GET', '/config/providers', { dir })]);
    return { current: config.model || '', groups: sorted(all.providers.map((p) => ({ name: p.name || p.id, models: Object.entries(p.models || {}).map(([id, m]) => ({ id: `${p.id}/${id}`, name: String(m.name || id) })) }))) };
  }
  // Providers load after the first question about a folder, so an empty list is asked for again.
  let list = [];
  for (let i = 0; i < 8 && !list.length; i++) {
    if (i) await wait(700);
    list = (await call('GET', '/api/model', { dir })).data.filter((m) => m.enabled && m.status !== 'deprecated' && (m.type || 'chat') === 'chat' && m.capabilities?.tools !== false);
  }
  const { data: main } = await call('GET', '/api/model/default', { dir });
  return { current: main ? `${main.providerID}/${main.id}` : '', groups: sorted([...Map.groupBy(list, (m) => m.providerID)].map(([name, ms]) => ({ name, models: ms.map((m) => ({ id: `${m.providerID}/${m.id}`, name: String(m.name || m.id) })) }))) };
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

/* The second generation calls the terminal "shell", and has tools for other machines and schedules: only the plain ones are let in. */
const RULES_2 = [
  ['*', '*', 'deny'], ...['read', 'edit', 'grep', 'glob', 'webfetch', 'websearch', 'skill', 'todowrite'].map((t) => [t, '*', 'allow']),
  ...RULES.slice(1).map((r) => [r.permission === 'bash' ? 'shell' : r.permission, r.pattern, r.action]),
].map(([action, resource, effect]) => ({ action, resource, effect }));

const ref = (model) => { const i = (model || '').indexOf('/'); return i > 0 ? { providerID: model.slice(0, i), id: model.slice(i + 1) } : null; };
export async function openSession(dir, title, model) {
  if (!v2()) return (await patient('POST', '/session', { dir, body: { title, permission: RULES } })).id;
  return (await patient('POST', '/api/session', { body: { title, location: { directory: dir }, permissions: RULES_2, ...(ref(model) && { model: ref(model) }) } })).data.id;
}
export const stopSession = (dir, id) => (v2() ? call('POST', `/api/session/${id}/interrupt`) : call('POST', `/session/${id}/abort`, { dir })).catch(() => {});
const messages = (dir, id, limit = 8) => patient('GET', `/session/${id}/message`, { dir, query: { limit } });

/** What opencode wants permission for: [{ id, session, text }]. */
export async function asks(dir) {
  const line = (kind, list) => (['bash', 'shell'].includes(kind) ? list.join('\n') : `${kind}: ${list.join(', ')}`);
  if (v2()) return (await patient('GET', '/api/permission/request', { dir })).data.map((a) => ({ id: a.id, session: a.sessionID, text: line(a.action, a.resources) }));
  return (await patient('GET', '/permission', { dir })).map((a) => ({ id: a.id, session: a.sessionID, text: a.metadata?.command || line(a.permission, a.patterns) }));
}
export function answer(dir, ask, reply) {
  const message = reply === 'reject' ? { message: 'The owner said no to this. Do it another way, or leave it out.' } : {};
  return v2() ? call('POST', `/api/session/${ask.session}/permission/${ask.id}/reply`, { body: { decision: reply, ...message } }) : call('POST', `/permission/${ask.id}/reply`, { dir, body: { reply, ...message } });
}

// eslint-disable-next-line no-control-regex
const plain = (text) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/^.*\r(?!\n)/gm, '').trimEnd();
/** Run a command on this computer. */
export const shell = (dir, session, command, opts) => (v2() ? shell2(dir, command, opts) : shell1(dir, session, command, opts));

async function shell2(dir, command, { stopped, limit = 15 * 60_000 }) {
  const { data } = await patient('POST', '/api/shell', { dir, body: { command, timeout: limit } });
  const at = `/api/shell/${data.id}`;
  for (;;) {
    await wait(700);
    const now = (await patient('GET', at, { dir })).data;
    if (now.status !== 'running') {
      const { size } = (await patient('GET', `${at}/output`, { dir, query: { limit: 1 } })).data;
      const out = (await patient('GET', `${at}/output`, { dir, query: { cursor: Math.max(0, size - 12_000) } })).data.output;
      return { ok: now.status === 'exited' && now.exit === 0, timeout: now.status === 'timeout', output: plain(out) };
    }
    if (stopped()) { await call('DELETE', at, { dir }).catch(() => {}); throw fail('stopped'); }
  }
}

const DONE = 'npm-guard-ok';
/** The first generation does not report exit codes, so success is made to print a mark. */
async function shell1(dir, session, command, { stopped, limit = 15 * 60_000 }) {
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
      const output = plain(raw);
      return { ok: output.endsWith(DONE), output: output.replace(new RegExp(`\\s*${DONE}$`), '').slice(-12_000) };
    }
    if (refused && !mine && Date.now() - start > 8000) throw refused;
    if (stopped()) { await stopSession(dir, session); throw fail('stopped'); }
    if (Date.now() - start > limit) { await stopSession(dir, session); return { ok: false, timeout: true, output: '' }; }
  }
}

/** Hand the model a job and wait until it is done. `seen` receives what it is doing, `asked` its open questions. */
export const work = (dir, session, text, opts) => (v2() ? work2 : work1)(dir, session, text, opts);

async function work1(dir, session, text, { model, stopped, seen, asked, limit = 40 * 60_000 }) {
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
    seen(fresh.flatMap((m) => m.parts).filter((p) => p.type === 'tool' && p.state.status !== 'pending').map((p) => ({ id: p.id, tool: p.tool, input: p.state.input || {}, title: p.state.title })), state?.type === 'retry' ? state.message : null);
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

async function work2(dir, session, text, { stopped, seen, asked, limit = 40 * 60_000 }) {
  const list = async (n) => (await patient('GET', `/api/session/${session}/message`, { query: { order: 'desc', limit: n } })).data.reverse();
  const before = new Set((await list(100)).map((m) => m.id));
  await patient('POST', `/api/session/${session}/prompt`, { body: { text } });
  const start = Date.now();
  let quiet = 0;
  for (;;) {
    await wait(1000);
    const [active, open, all] = [(await patient('GET', '/api/session/active')).data, await asks(dir), await list(50)];
    const fresh = all.filter((m) => !before.has(m.id));
    const said = fresh.filter((m) => m.type === 'assistant');
    const retry = said.at(-1)?.retry;
    seen(said.flatMap((m) => m.content).filter((c) => c.type === 'tool' && c.state.status !== 'streaming').map((c) => ({ id: c.id, tool: c.name, input: c.state.input || {} })), active[session] && retry ? retry.error?.message || retry.message || '' : null);
    asked(open);
    const end = fresh.findLast((m) => m.type === 'idle');
    quiet = active[session] ? 0 : quiet + 1;
    if (end && quiet) {
      const wrong = end.error || said.at(-1)?.error;
      if (end.outcome === 'failed') throw fail('model-error', wrong?.message || 'failed');
      return (said.at(-1)?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n').trim();
    }
    if (quiet >= 15) throw fail('model-error', 'no answer');
    if (stopped()) { await stopSession(dir, session); throw fail('stopped'); }
    if (Date.now() - start > limit) { await stopSession(dir, session); throw fail('too-long'); }
  }
}
