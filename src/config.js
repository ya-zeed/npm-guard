import path from 'node:path';

const int = (v, d) => (Number.isFinite(parseInt(v, 10)) ? parseInt(v, 10) : d);

// A relative path (PROJECTS_DIR=..) says nothing about the real location.
const hostDir = (v) => { const p = (v || '').replace(/\\/g, '/'); return /^([a-z]:)?\//i.test(p) ? p : ''; };

export const config = {
  port: int(process.env.PORT, 7070),
  host: process.env.HOST || '0.0.0.0',
  projectsDir: path.resolve(process.env.PROJECTS_ROOT || '/projects'),
  // Where that folder is on the user's own computer, so the page can show and accept real paths.
  hostRoot: hostDir(process.env.PROJECTS_HOST ?? process.env.PROJECTS_ROOT),
  hostHome: hostDir(process.env.HOST_HOME ?? process.env.HOME),
  dataDir: path.resolve(process.env.DATA_DIR || '/data'),
  maxDepth: int(process.env.SCAN_DEPTH, 5),
  // Versions younger than this are not recommended: hijacked releases are usually pulled within days.
  minReleaseAgeDays: int(process.env.MIN_RELEASE_AGE_DAYS, 3),
  cacheHours: int(process.env.CACHE_HOURS, 6),
  githubToken: process.env.GITHUB_TOKEN || '',
  registry: 'https://registry.npmjs.org',
  osvApi: 'https://api.osv.dev/v1',
  osvBucket: 'https://osv-vulnerabilities.storage.googleapis.com/npm',
};
