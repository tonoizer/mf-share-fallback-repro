const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { build, serve, provider } = require('./compare.cjs');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mf-rspack-live-'));
  const servers = [];
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await Promise.all(servers.map((server) => server.close()));
    await fs.rm(root, { force: true, recursive: true });
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);

  try {
    const urls = {};
    for (const scenario of ['healthy', 'entry-503', 'provider-503']) {
      const fixture = path.join(root, scenario);
      let providerAssets = [];
      const remote = await serve(path.join(fixture, 'remote-dist'), (uri) => (
        (scenario === 'entry-503' && uri === '/remoteEntry.js') ||
        (scenario === 'provider-503' && providerAssets.includes(uri)) ? 503 : null
      ));
      servers.push(remote);
      const host = await serve(path.join(fixture, 'host-dist'));
      servers.push(host);
      await build(fixture, 'remote', remote.url);
      await build(fixture, 'host', remote.url);
      const manifestFile = path.join(fixture, 'remote-dist', 'mf-manifest.json');
      const manifest = JSON.parse(await fs.readFile(manifestFile, 'utf8'));
      const shared = manifest.shared.find((entry) => entry.name === provider);
      providerAssets = [...new Set([...shared.assets.js.sync, ...shared.assets.js.async])]
        .filter((name) => name !== 'remoteEntry.js').map((name) => '/' + name);
      assert.ok(providerAssets.length, 'actual remote provider chunks were not found');
      urls[scenario] = { host: host.url, remote: remote.url, providerAssets };
    }
    const output = JSON.stringify(urls, null, 2);
    if (process.env.LIVE_READY_FILE) {
      const file = path.resolve(process.env.LIVE_READY_FILE);
      const stage = file + '.tmp-' + process.pid;
      await fs.writeFile(stage, output + '\n', { flag: 'wx' });
      await fs.rename(stage, file);
    }
    console.log(output);
    console.log('Ready. Open each host URL with native DevTools. Ctrl+C to stop.');
    // The local HTTP servers keep the process alive. No overlay or browser integration.
  } catch (error) {
    await stop();
    throw error;
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
