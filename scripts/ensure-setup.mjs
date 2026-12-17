/**
 * Runs before `npm start` and `npm run dev`: installs the locked dependencies and Chromium on the
 * first run, and again whenever a lockfile changes.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const stamp = new URL('node_modules/.folio-setup', root);
const packages = ['', 'server/', 'client/'];

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 12)) {
  console.error(`Folio needs Node.js 22.12 or later. This is ${process.versions.node}.`);
  process.exit(1);
}

const hash = createHash('sha256').update(process.version);
for (const path of packages) hash.update(readFileSync(new URL(`${path}package-lock.json`, root)));
const wanted = hash.digest('hex');

const installed = packages.every((path) => existsSync(new URL(`${path}node_modules`, root)))
  && existsSync(stamp) && readFileSync(stamp, 'utf8') === wanted;

if (!installed) {
  console.log('Installing dependencies and Chromium. This happens once and can take a few minutes.');
  const { status } = spawnSync('npm run setup', { cwd: fileURLToPath(root), stdio: 'inherit', shell: true });
  if (status !== 0) {
    console.error('Setup failed. Check the output above, then run the command again.');
    process.exit(status ?? 1);
  }
  writeFileSync(stamp, wanted);
}
