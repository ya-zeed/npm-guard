import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import semver from 'semver';
import { config } from './config.js';

export const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

/** Run `fn` over `items` with bounded concurrency, keeping order. */
export async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }));
  return out;
}

export class HttpError extends Error {
  constructor(status, url) { super(`HTTP ${status} from ${new URL(url).host}`); this.status = status; }
}

/** fetch with a timeout and retries on network errors, 429 and 5xx. */
export async function http(url, { retries = 2, timeout = 60_000, ...opts } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { ...opts, signal: AbortSignal.timeout(timeout) });
      if (res.ok) return res;
      await res.body?.cancel();
      throw new HttpError(res.status, url);
    } catch (e) {
      const retryable = !(e instanceof HttpError) || e.status === 429 || e.status >= 500;
      if (!retryable || attempt >= retries) {
        if (e instanceof HttpError) throw e;
        throw new Error(`${new URL(url).host}: ${e.cause?.code || e.cause?.message || e.message}`);
      }
      await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
    }
  }
}

const cacheFile = (ns, key) => path.join(config.dataDir, 'cache', ns, `${sha(key)}.json`);

/**
 * Disk cache. When a refresh fails, a stale copy is better than nothing for metadata.
 * Vulnerability lookups must never go through here: stale security data would look like a pass.
 */
export async function cached(ns, key, produce, hours = config.cacheHours) {
  const file = cacheFile(ns, key);
  let old;
  try {
    old = JSON.parse(await fs.readFile(file, 'utf8'));
    if (Date.now() - old.at < hours * 3600_000) return old.value;
  } catch { /* no usable cache entry */ }
  let value;
  try {
    value = await produce();
  } catch (e) {
    if (old) return old.value;
    throw e;
  }
  await writeJson(file, { at: Date.now(), value }).catch(() => {});
  return value;
}

export async function writeJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(value));
  await fs.rename(tmp, file);
}

export const inRange = (v, range) => {
  try { return semver.satisfies(v, range, { includePrerelease: true, loose: true }); } catch { return false; }
};

/** Same major, treating 0.x minors as majors the way ^ does. */
export const compatible = (from, to) => semver.satisfies(to, `^${from}`, { includePrerelease: true });

export function diffType(from, to) {
  if (!semver.valid(from) || !semver.valid(to) || !semver.gt(to, from)) return 'none';
  if (!compatible(from, to)) return 'major';
  return semver.minor(from) === semver.minor(to) && semver.major(from) === semver.major(to) ? 'patch' : 'minor';
}

export const SEVERITIES = ['critical', 'high', 'moderate', 'low'];
export const WEIGHT = { critical: 1e6, high: 1e4, moderate: 100, low: 1 };
