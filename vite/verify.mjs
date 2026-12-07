import fs from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const fromHere = rel => fileURLToPath(new URL(rel, import.meta.url));
for (const app of ['remote', 'host']) {
  const localShare = fromHere(app + '/node_modules/repro-shared');
  await fs.mkdir(localShare, { recursive: true });
  for (const file of ['package.json', 'index.js']) {
    await fs.copyFile(fromHere('fixtures/' + app + '-shared/' + file), localShare + '/' + file);
  }
  const build = spawnSync(process.execPath, [fromHere('node_modules/vite/bin/vite.js'), 'build'], {
    cwd: fromHere(app + '/'), encoding: 'utf8',
  });
  if (build.status !== 0) throw new Error(build.stderr || build.stdout || String(build.error));
}
if (process.argv.includes('--build-only')) process.exit(0);
const probe = spawnSync(process.execPath, [fromHere('probe.mjs')], {stdio: 'inherit'});
if (probe.error) throw probe.error;
process.exitCode = probe.status ?? 1;
