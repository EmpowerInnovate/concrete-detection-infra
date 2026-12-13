import fs from 'node:fs';
import path from 'node:path';

/**
 * Account profiles: one profile = one set of cloud accounts (GCP project, DigitalOcean team, Azure
 * subscription, AWS account). Each profile has its own files, so two people's accounts never mix:
 *
 *   .env.<profile>              shared settings (GitHub repo, browser)
 *   .env.<profile>.<cloud>      that cloud's settings (gcp | digitalocean | azure | aws)
 *   .auth/<profile>/            that profile's cloud sign-ins
 *   output/<profile>/           that profile's keys, secrets and saved credentials
 *
 * Choose the active profile once:  npm run use piyush   (saved in e2e/.profile, gitignored)
 * or for one command only:         PROFILE=mahesh npm run aws:all
 *
 * Every command REQUIRES a profile and prints it first, so a run can never silently use the wrong
 * account. The GitHub sign-in (.auth/github-user.json) is shared: all profiles start the same pipeline.
 */
const root = path.join(__dirname, '..');
export const PROFILE_FILE = path.join(root, '.profile');

function activeProfile(): { name: string; from: string } {
  const fromEnv = (process.env.PROFILE ?? '').trim();
  if (fromEnv) return { name: fromEnv, from: 'PROFILE=' };
  const fromFile = fs.existsSync(PROFILE_FILE) ? fs.readFileSync(PROFILE_FILE, 'utf8').trim() : '';
  return { name: fromFile, from: fromFile ? 'e2e/.profile' : '' };
}

const active = activeProfile();
export const PROFILE = active.name;
/** Where the profile came from: "PROFILE=" (the command) or "e2e/.profile" (npm run use). */
export const PROFILE_SOURCE = active.from;

if (PROFILE && !/^[A-Za-z0-9_-]+$/.test(PROFILE)) {
  throw new Error(`Profile "${PROFILE}" - use only letters, digits, "-" and "_".`);
}

/** Profiles that have settings files: .env.<name> or .env.<name>.<cloud>. */
export function knownProfiles(): string[] {
  const names = new Set<string>();
  for (const f of fs.readdirSync(root)) {
    const m = f.match(/^\.env\.([A-Za-z0-9_-]+)(?:\.(gcp|digitalocean|azure|aws))?$/);
    if (m && m[1] !== 'example' && !['gcp', 'digitalocean', 'azure', 'aws'].includes(m[1])) names.add(m[1]);
  }
  return [...names].sort();
}

/** Which cloud this command is for (the npm commands set DIGITALOCEAN_ONLY / AZURE_ONLY / AWS_ONLY; anything else is GCP). */
export const CLOUD: 'gcp' | 'digitalocean' | 'azure' | 'aws' =
  process.env.DIGITALOCEAN_ONLY === '1' ? 'digitalocean' : process.env.AZURE_ONLY === '1' ? 'azure' : process.env.AWS_ONLY === '1' ? 'aws' : 'gcp';

if (!PROFILE) {
  const known = knownProfiles();
  throw new Error(
    'No account profile chosen, so this run would not know which account to use.\n' +
      (known.length ? `  Your profiles: ${known.join(', ')}\n  Choose one:    npm run use ${known[0]}\n` : '  Create one first - see e2e/PROFILES.md\n') +
      '  Or for one command only: PROFILE=<name> npm run ...',
  );
}

const base = `.env.${PROFILE}`;
/** Shared settings (GitHub, browser): .env.<profile>. */
export const ENV_FILE = path.join(root, base);
/** This cloud's settings: .env.<profile>.<cloud>. Read only by that cloud's commands. */
export const CLOUD_ENV_FILE = path.join(root, `${base}.${CLOUD}`);
/** Saved cloud sign-ins: .auth/<profile>/. */
export const AUTH_DIR = path.join(root, '.auth', PROFILE);
/** Keys and credentials: output/<profile>/. */
export const OUTPUT_DIR = path.join(root, 'output', PROFILE);

if (!fs.existsSync(CLOUD_ENV_FILE)) {
  throw new Error(
    `Profile "${PROFILE}" has no ${CLOUD.toUpperCase()} settings yet (${path.basename(CLOUD_ENV_FILE)} is missing). Create it with:\n` +
      `  cp .env.${CLOUD}.example ${path.basename(CLOUD_ENV_FILE)}` +
      (fs.existsSync(ENV_FILE) ? '' : ` && cp .env.example ${path.basename(ENV_FILE)}`) +
      '   (then edit it - see e2e/PROFILES.md)',
  );
}
