/** Finds where the project's own code imports each package. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { SKIP_DIRS } from './projects.js';
import { pool } from './util.js';

const CODE = /\.(m|c)?(j|t)sx?$|\.(vue|svelte|astro|mdx)$/;
const STYLES = /\.(s?css|sass|less)$/;
const CONFIG = /^(\.[\w-]+rc(\.\w+)?|[\w.-]+\.config\.\w+|tsconfig.*\.json|\.babelrc|angular\.json|nest-cli\.json|app\.json)$/;
const MAX_FILES = 20_000;
const MAX_SIZE = 1_000_000;

const SPEC = String.raw`(['"\`])([^'"\`\n]+)`;
const PATTERNS = [
  new RegExp(String.raw`(?:^|[\s;}])(?:import|export)\s+(?:type\s+)?([\w$*{}\s,]+?)\s*from\s*${SPEC}`, 'g'),
  new RegExp(String.raw`(?:(?:const|let|var)\s+([\w$\s,:{}]+?)\s*=\s*(?:await\s+)?)?(?<![\w$.])(?:require|import)\s*\(\s*${SPEC}`, 'g'),
  new RegExp(String.raw`(?:^|[\s;])()import\s*${SPEC}`, 'g'),
];
const STYLE = /()@(?:import|use|plugin|forward)\s+(?:url\()?(['"])~?([^'"\n]+)/g;

export const packageOf = (spec) => {
  if (/^([./#]|node:|https?:|@\/|~\/)/.test(spec)) return null;
  return /^(@[^/]+\/[^/]+|[^/]+)/.exec(spec)?.[1] || null;
};

const namesOf = (clause) => (clause || '').replace(/\/\*.*?\*\//gs, '').split(/[{},]/)
  .map((s) => s.trim().replace(/^type\s+/, '').split(/\s+as\s+|:/)[0].trim())
  .filter((s) => /^[\w$]+$/.test(s));

export function importsIn(text, style = false) {
  const out = [];
  for (const re of style ? [STYLE] : PATTERNS) {
    for (const m of text.matchAll(re)) {
      const pkg = packageOf(m[3]);
      if (pkg) out.push({ pkg, index: m.index + m[0].length, names: namesOf(m[1]) });
    }
  }
  return out;
}

export async function scanUsage(dir, projectPkgs, directNames) {
  const files = [];
  const walk = async (d, top) => {
    const entries = await fs.readdir(d, { withFileTypes: true }).catch(() => []);
    const names = entries.map((e) => e.name);
    // A nested folder with its own lockfile is another project.
    if (!top && names.includes('package.json') && names.some((n) => /^(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$/.test(n))) return;
    for (const e of entries) {
      if (files.length >= MAX_FILES) return;
      if (e.isDirectory() && !SKIP_DIRS.has(e.name)) await walk(path.join(d, e.name), false);
      else if (e.isFile() && (CODE.test(e.name) || STYLES.test(e.name) || CONFIG.test(e.name))) files.push(path.join(d, e.name));
    }
  };
  await walk(dir, true);

  const usage = new Map([...directNames].map((n) => [n, { files: [], names: new Set(), configs: new Set(), scripts: [] }]));
  await pool(files, 32, async (file) => {
    const stat = await fs.stat(file).catch(() => null);
    if (!stat || stat.size > MAX_SIZE) return;
    const text = await fs.readFile(file, 'utf8').catch(() => '');
    const rel = path.relative(dir, file).split(path.sep).join('/');
    const seen = new Set();
    for (const imp of importsIn(text, STYLES.test(file))) {
      const u = usage.get(imp.pkg);
      if (!u) continue;
      imp.names.forEach((n) => u.names.add(n));
      if (seen.has(imp.pkg)) continue;
      seen.add(imp.pkg);
      u.files.push({ file: rel, line: text.slice(0, imp.index).split('\n').length });
    }
    if (CONFIG.test(path.basename(file))) {
      for (const [name, u] of usage) if (!seen.has(name) && new RegExp(`['"]${escape(name)}(/[^'"]*)?['"]`).test(text)) u.configs.add(rel);
    }
  });
  for (const pkg of projectPkgs) {
    for (const [script, cmd] of Object.entries(pkg.scripts || {})) {
      for (const [name, u] of usage) {
        if (new RegExp(`(^|[\\s/&|;])${escape(name.replace(/^@[^/]+\//, ''))}($|[\\s@&|;])`).test(String(cmd))) u.scripts.push(script);
      }
    }
  }
  return {
    truncated: files.length >= MAX_FILES, scanned: files.length,
    byName: new Map([...usage].map(([n, u]) => [n, {
      count: u.files.length, files: u.files.sort((a, b) => a.file.localeCompare(b.file)).slice(0, 60),
      names: [...u.names].slice(0, 40), configs: [...u.configs].slice(0, 10), scripts: [...new Set(u.scripts)],
    }])),
  };
}
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
