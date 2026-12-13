// npm run use <profile>   - make <profile> the active account profile (saved in e2e/.profile)
// npm run use             - show the active profile and the ones that exist
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.join(root, '.profile');
const clouds = ['gcp', 'digitalocean', 'azure', 'aws'];

const profiles = {};
for (const f of fs.readdirSync(root)) {
  const m = f.match(/^\.env\.([A-Za-z0-9_-]+)(?:\.(gcp|digitalocean|azure|aws))?$/);
  if (!m || m[1] === 'example' || clouds.includes(m[1])) continue;
  (profiles[m[1]] ??= new Set());
  if (m[2]) profiles[m[1]].add(m[2]);
}
const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : '';
const list = () => {
  const names = Object.keys(profiles).sort();
  if (!names.length) return '  (none yet - see e2e/PROFILES.md)';
  return names.map((n) => `  ${n === current ? '*' : ' '} ${n.padEnd(12)} clouds: ${[...profiles[n]].sort().join(', ') || '(none)'}`).join('\n');
};

const wanted = (process.argv[2] ?? '').trim();
if (!wanted) {
  console.log(`Active profile: ${current || '(none)'}\n\nProfiles:\n${list()}\n\nSwitch with: npm run use <profile>`);
  process.exit(0);
}
if (!/^[A-Za-z0-9_-]+$/.test(wanted)) {
  console.error(`"${wanted}": use only letters, digits, "-" and "_".`);
  process.exit(1);
}
if (!profiles[wanted]) {
  console.error(
    `There is no profile "${wanted}" yet. Create its settings first, for example:\n` +
      `  cp .env.example .env.${wanted} && cp .env.aws.example .env.${wanted}.aws\n\nProfiles:\n${list()}`,
  );
  process.exit(1);
}
fs.writeFileSync(file, `${wanted}\n`);
console.log(`Active profile: ${wanted}  (clouds: ${[...profiles[wanted]].sort().join(', ') || 'none yet'})`);
console.log('Every npm run gcp:/digitalocean:/azure:/aws: command now uses this profile\'s accounts.');
