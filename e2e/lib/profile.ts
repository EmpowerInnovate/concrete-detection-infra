import fs from 'node:fs';
import path from 'node:path';

/**
 * Profiles let you keep several accounts side by side (e.g. empowerinnovate and maheshrajannan, or two
 * GCP projects) without them overwriting each other:
 *
 *   PROFILE=mahesh npm run gcp:credentials
 *
 * reads .env.mahesh + .env.mahesh.<cloud> instead of .env + .env.<cloud>, and keeps that profile's cloud sign-ins in .auth/mahesh/ and its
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

/** Which cloud this command is for (the npm commands set DO_ONLY / AZ_ONLY / AWS_ONLY; anything else is GCP). */
export const CLOUD: 'gcp' | 'do' | 'azure' | 'aws' =
  process.env.DO_ONLY === '1' ? 'do' : process.env.AZ_ONLY === '1' ? 'azure' : process.env.AWS_ONLY === '1' ? 'aws' : 'gcp';

const base = PROFILE ? `.env.${PROFILE}` : '.env';
/** Shared settings (GitHub, browser): .env, or .env.<profile>. */
export const ENV_FILE = path.join(root, base);
/** This cloud's settings: .env.<cloud>, or .env.<profile>.<cloud>. Read only by that cloud's commands. */
export const CLOUD_ENV_FILE = path.join(root, `${base}.${CLOUD}`);
/** Saved cloud sign-ins: .auth/ or .auth/<profile>/. */
export const AUTH_DIR = path.join(root, '.auth', PROFILE);
/** Keys and credentials: output/ or output/<profile>/. */
export const OUTPUT_DIR = path.join(root, 'output', PROFILE);

if (PROFILE && !fs.existsSync(ENV_FILE) && !fs.existsSync(CLOUD_ENV_FILE)) {
  throw new Error(
    `PROFILE=${PROFILE}: neither ${path.basename(ENV_FILE)} nor ${path.basename(CLOUD_ENV_FILE)} exists. Create them with:\n` +
      `  cp .env.example ${path.basename(ENV_FILE)} && cp .env.${CLOUD}.example ${path.basename(CLOUD_ENV_FILE)}  (then edit them)`,
  );
}
