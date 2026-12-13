// npm run rename-to-full-names - one-time update of YOUR local files to the full-name convention:
//   .env.<profile>.do            -> .env.<profile>.digitalocean
//   DO_* / AZ_* / SA_* settings  -> DIGITALOCEAN_* / AZURE_* / GCP_SERVICE_ACCOUNT_* (and other GCP settings -> GCP_*)
//   .auth/<profile>/do-user.json -> .auth/<profile>/digitalocean-user.json
//   output/<profile>/do-credentials.json -> output/<profile>/digitalocean-credentials.json
//   CLUSTER_WORKFLOW_FILE          -> removed (each cloud has its own pipeline: deploy-<cloud>-cluster.yaml)
// Only setting NAMES are changed, never their values. Nothing is overwritten: if a new name already
// exists, the old one is left as it is and reported. Safe to run more than once.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const log = (s) => console.log(`  ${s}`);

export const RENAMED_SETTINGS = {
  SA_ID: 'GCP_SERVICE_ACCOUNT_ID',
  SA_DISPLAY_NAME: 'GCP_SERVICE_ACCOUNT_DISPLAY_NAME',
  SA_DESCRIPTION: 'GCP_SERVICE_ACCOUNT_DESCRIPTION',
  SA_KEY_FILE: 'GCP_SERVICE_ACCOUNT_KEY_FILE',
  CREATE_BACKEND_BUCKET: 'GCP_CREATE_BACKEND_BUCKET',
  VERIFY_WITH_GCLOUD: 'GCP_VERIFY_WITH_GCLOUD',
  PAGE_LOAD_TIMEOUT_SEC: 'GCP_PAGE_LOAD_TIMEOUT_SEC',
  DELETE_OLD_KEYS: 'GCP_DELETE_OLD_KEYS',
  NEW_KEY: 'GCP_NEW_KEY',
  CLEANUP: 'GCP_CLEANUP',
  CLUSTER_NAME: 'GCP_CLUSTER_NAME',
  AZ_SP_NAME: 'AZURE_SERVICE_PRINCIPAL_NAME',
};
const newName = (k) =>
  RENAMED_SETTINGS[k] ?? (k.startsWith('DO_') ? `DIGITALOCEAN_${k.slice(3)}` : k.startsWith('AZ_') ? `AZURE_${k.slice(3)}` : undefined);

function moveFile(from, to) {
  if (!fs.existsSync(from)) return;
  if (fs.existsSync(to)) return log(`kept ${path.relative(root, from)} - ${path.relative(root, to)} already exists (check, then delete the old one)`);
  fs.renameSync(from, to);
  log(`renamed ${path.relative(root, from)} -> ${path.relative(root, to)}`);
}

console.log('1. Settings files');
for (const f of fs.readdirSync(root)) {
  const m = f.match(/^\.env\.([A-Za-z0-9_-]+)\.do$/);
  if (m) moveFile(path.join(root, f), path.join(root, `.env.${m[1]}.digitalocean`));
}
for (const f of fs.readdirSync(root)) {
  if (!f.startsWith('.env.') || f.endsWith('.example')) continue;
  const file = path.join(root, f);
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const present = new Set(lines.map((l) => l.match(/^\s*([A-Z][A-Z0-9_]*)\s*=/)?.[1]).filter(Boolean));
  let changed = 0;
  // One pipeline per cloud now: drop the old single-pipeline setting and its comment.
  const kept = lines.filter((l, i) => {
    if (/^\s*CLUSTER_WORKFLOW_FILE\s*=/.test(l)) { changed++; return false; }
    if (/^# Pipeline that creates\/deletes the clusters/.test(l) && /^\s*CLUSTER_WORKFLOW_FILE\s*=/.test(lines[i + 1] ?? '')) return false;
    return true;
  });
  const out = kept.map((l) => {
    const m = l.match(/^(\s*)([A-Z][A-Z0-9_]*)(\s*=.*)$/);
    const to = m && newName(m[2]);
    if (!to) return l;
    if (present.has(to)) {
      log(`${f}: ${m[2]} not renamed - ${to} is already set (remove the old line)`);
      return l;
    }
    changed++;
    return `${m[1]}${to}${m[3]}`;
  });
  if (changed) {
    fs.writeFileSync(file, out.join('\n'));
    log(`${f}: renamed ${changed} setting(s)`);
  }
}

console.log('2. Saved sign-ins and credentials');
for (const dir of ['.auth', 'output']) {
  const base = path.join(root, dir);
  if (!fs.existsSync(base)) continue;
  for (const p of fs.readdirSync(base, { withFileTypes: true })) {
    if (!p.isDirectory()) continue;
    moveFile(path.join(base, p.name, 'do-user.json'), path.join(base, p.name, 'digitalocean-user.json'));
    moveFile(path.join(base, p.name, 'do-credentials.json'), path.join(base, p.name, 'digitalocean-credentials.json'));
  }
}
console.log('Done. Check with: npm run use');
