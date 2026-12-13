import path from 'node:path';
import { AUTH_DIR } from './profile';

/** Saved Google session (cookies). Gitignored - never commit it. */
export const AUTH_FILE = path.join(AUTH_DIR, 'gcp-user.json');

/** Saved GitHub session (cookies), used to start the cluster pipeline. Gitignored - never commit it. */
export const GITHUB_AUTH_FILE = path.join(__dirname, '..', '.auth', 'github-user.json');

/** Saved DigitalOcean session (cookies), used to create the API token and Spaces key. Gitignored - never commit it. */
export const DIGITALOCEAN_AUTH_FILE = path.join(AUTH_DIR, 'digitalocean-user.json');

/** Saved Azure Portal session (cookies + local storage). Gitignored - never commit it. */
export const AZURE_AUTH_FILE = path.join(AUTH_DIR, 'azure-user.json');

/** Saved AWS Console session (cookies + local storage). Gitignored - never commit it. */
export const AWS_AUTH_FILE = path.join(AUTH_DIR, 'aws-user.json');
