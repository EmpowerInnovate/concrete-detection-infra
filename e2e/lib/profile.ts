import fs from 'node:fs';
import path from 'node:path';

/**
 * Profiles let you keep several accounts side by side (e.g. empowerinnovate and maheshrajannan, or two
 * GCP projects) without them overwriting each other:
 *
 *   PROFILE=mahesh npm run main-sa
 *
 * reads .env.mahesh instead of .env, and keeps that profile's cloud sign-ins in .auth/mahesh/ and its
 * keys and credentials in output/mahesh/. Without PROFILE everything works as before (.env, .auth/, output/).
 * The GitHub session is shared by all profiles (same repo and pipeline).
 *
 * PROFILE must be set in the shell (or in front of the command), not inside the .env file.
 */
export const PROFILE = (process.env.PROFILE ?? '').trim();
if (PROFILE && !/^[A-Za-z0-9_-]+$/.test(PROFILE)) {
  throw new Error(`PROFILE="${PROFILE}" - use only letters, digits, "-" and "_".`);
}

const root = path.join(__dirname, '..');

/** Settings file: .env, or .env.<profile>. */
export const ENV_FILE = path.join(root, PROFILE ? `.env.${PROFILE}` : '.env');
/** Saved cloud sign-ins: .auth/ or .auth/<profile>/. */
export const AUTH_DIR = path.join(root, '.auth', PROFILE);
/** Keys and credentials: output/ or output/<profile>/. */
export const OUTPUT_DIR = path.join(root, 'output', PROFILE);

if (PROFILE && !fs.existsSync(ENV_FILE)) {
  throw new Error(`PROFILE=${PROFILE}: ${ENV_FILE} not found. Create it with: cp .env.example .env.${PROFILE}  (then edit it)`);
}
