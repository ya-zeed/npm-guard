/** Ready-to-paste commands for each package manager. */
const SAFE = /^(@[a-z0-9~_][\w.~-]*\/)?[a-z0-9~_][\w.~-]*$/i;
const VERSION = /^\d+\.\d+\.\d+[\w.+-]*$/;
export const isSafeName = (n) => typeof n === 'string' && n.length < 215 && SAFE.test(n);
export const isSafeVersion = (v) => typeof v === 'string' && VERSION.test(v);

/** Move direct dependencies to exact targets, keeping their section and range style. */
export function updateCommands(manager, items) {
  const groups = new Map();
  for (const it of items.filter((x) => isSafeName(x.name) && isSafeName(x.pkg) && isSafeVersion(x.target))) {
    for (const w of it.workspaces) {
      if (w.path !== '.' && !isSafeName(w.name)) continue;
      const key = [w.path, manager === 'npm' ? '' : w.kind, w.exact].join('|');
      (groups.get(key) || groups.set(key, { w, items: [] }).get(key)).items.push(it);
    }
  }
  return [...groups.values()].map(({ w, items: list }) => {
    const at = (prefix) => list.map((i) => (i.pkg !== i.name ? `${i.name}@npm:${i.pkg}@${prefix}${i.target}` : `${i.name}@${prefix}${i.target}`))
      .map((s) => (/[\^]/.test(s) ? `"${s}"` : s)).join(' ');
    const root = w.path === '.';
    const flag = { dev: '-D ', optional: '-O ', peer: '--save-peer ' }[w.kind] || '';
    switch (manager) {
      case 'pnpm': return `pnpm ${root ? '' : `--filter ${w.name} `}add ${flag}${w.exact ? '-E ' : ''}${at('')}`;
      case 'yarn': return `yarn ${root ? '' : `workspace ${w.name} `}upgrade ${at(w.exact ? '' : '^')}`;
      case 'yarn-berry': return `yarn ${root ? '' : `workspace ${w.name} `}up ${at(w.exact ? '' : '^')}`;
      case 'bun': return `${root ? '' : `cd ${w.path} && `}bun add ${w.kind === 'dev' ? '-d ' : w.kind === 'optional' ? '--optional ' : w.kind === 'peer' ? '--peer ' : ''}${w.exact ? '-E ' : ''}${at('')}`;
      default: return `npm install ${w.exact ? '-E ' : ''}${at('')}${root ? '' : ` -w ${w.path}`}`;
    }
  });
}

/** Take a direct dependency out of every workspace that lists it. */
export function removeCommands(manager, name, workspaces) {
  if (!isSafeName(name)) return [];
  return [...new Set(workspaces.filter((w) => w.path === '.' || isSafeName(w.name)).map((w) => {
    const root = w.path === '.';
    switch (manager) {
      case 'pnpm': return `pnpm ${root ? '' : `--filter ${w.name} `}remove ${name}`;
      case 'yarn': case 'yarn-berry': return `yarn ${root ? '' : `workspace ${w.name} `}remove ${name}`;
      case 'bun': return `${root ? '' : `cd ${w.path} && `}bun remove ${name}`;
      default: return `npm uninstall ${name}${root ? '' : ` -w ${w.path}`}`;
    }
  }))];
}

/** Re-resolve nested packages inside the ranges that are already allowed. */
export function refreshCommands(manager, names, directs) {
  const list = names.filter(isSafeName);
  if (!list.length) return [];
  // yarn 1 cannot target a nested package; upgrading the direct dependency re-resolves what is below it.
  const parents = [...new Set(directs)].filter(isSafeName);
  switch (manager) {
    case 'pnpm': return [`pnpm update -r --depth Infinity --no-save ${list.join(' ')}`];
    case 'yarn-berry': return [`yarn up -R ${list.join(' ')}`];
    case 'yarn': return [`yarn upgrade ${parents.join(' ')}`];
    case 'bun': return [`bun update ${list.join(' ')}`];
    default: return [`npm update ${list.join(' ')}`];
  }
}

/** Force a nested package to a safe version when its parents do not allow one. */
export function overrideSnippet(manager, pins) {
  const map = Object.fromEntries(pins.map((p) => [p.key, `^${p.target}`]));
  const json = (v) => JSON.stringify(v, null, 2);
  if (manager === 'pnpm') return { file: 'pnpm-workspace.yaml', code: `overrides:\n${Object.entries(map).map(([k, v]) => `  "${k}": "${v}"`).join('\n')}` };
  if (manager.startsWith('yarn')) return { file: 'package.json', code: json({ resolutions: map }) };
  return { file: 'package.json', code: json({ overrides: map }) };
}
