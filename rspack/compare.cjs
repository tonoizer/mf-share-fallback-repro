const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const rspack = require('@rspack/core');
const { ModuleFederationPlugin } = require('@module-federation/enhanced/rspack');
const { chromium } = require('playwright');

const provider = 'shared-probe';
const mode = process.env.RSPACK_MODE || 'production';
assert.ok(['development', 'production'].includes(mode), 'invalid RSPACK_MODE');
const versions = { host: '1.0.0', remote: '2.0.0' };
const packageVersion = (name) => require(path.join(__dirname, 'node_modules', name, 'package.json')).version;

function serve(root, route) {
  const server = http.createServer(async (req, res) => {
    const uri = new URL(req.url, 'http://localhost').pathname;
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'no-store');
    if (uri === '/favicon.ico') return res.writeHead(204).end();
    const failure = route?.(uri);
    if (failure) return res.writeHead(failure).end('Deliberate localhost outage');
    if (uri === '/') {
      res.setHeader('Content-Type', 'text/html');
      return res.end('<!doctype html><meta charset="utf-8"><div id="app">not rendered</div><script src="/main.js"></script>');
    }
    const file = path.resolve(root, '.' + decodeURIComponent(uri));
    if (!file.startsWith(root + path.sep)) return res.writeHead(404).end();
    try {
      const content = await fs.readFile(file);
      res.setHeader('Content-Type', file.endsWith('.json') ? 'application/json' : 'text/javascript');
      res.end(content);
    } catch { res.writeHead(404).end(); }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    url: 'http://127.0.0.1:' + server.address().port,
    close: () => new Promise((done) => server.close(done)),
  })));
}

async function setup(root, side) {
  const source = path.join(root, side);
  await fs.cp(path.join(__dirname, 'fixture', side), source, { recursive: true });
  const deps = path.join(source, 'node_modules', provider);
  await fs.mkdir(deps, { recursive: true });
  const inputs = [
    [path.join(source, 'package.json'), { name: side + '-fixture', version: '0.0.0', dependencies: { [provider]: versions[side] } }],
    [path.join(deps, 'package.json'), { name: provider, version: versions[side], main: 'index.js' }],
  ];
  await Promise.all(inputs.map(([file, value]) => fs.writeFile(file, JSON.stringify(value))));
  await fs.writeFile(path.join(deps, 'index.js'), 'export const marker = ' + JSON.stringify(side + ' ' + versions[side]) + ';');
  return source;
}

async function build(root, side, remoteUrl) {
  const context = await setup(root, side);
  const name = side + '_app';
  const compiler = rspack({
    context, mode, devtool: false, target: 'web',
    entry: { main: './index.js' },
    output: { path: path.join(root, side + '-dist'), publicPath: 'auto', uniqueName: name, chunkFilename: '[name].js' },
    optimization: { minimize: false, chunkIds: 'named' },
    plugins: [new ModuleFederationPlugin({
      name, filename: 'remoteEntry.js', dts: false,
      shareStrategy: 'version-first',
      shared: { [provider]: { singleton: true, requiredVersion: false, version: versions[side] } },
      ...(side === 'remote' ? { exposes: { './Probe': './exposed.js' }, manifest: true } :
        { remotes: { remote_app: 'remote_app@' + remoteUrl + '/mf-manifest.json' } }),
    })],
  });
  try {
    await new Promise((resolve, reject) => compiler.run((error, stats) => {
      if (error || stats.hasErrors()) reject(error || new Error(stats.toString({ all: false, errors: true })));
      else resolve();
    }));
  } finally { await new Promise((resolve, reject) => compiler.close((error) => error ? reject(error) : resolve())); }
}

async function captureProof(page, outcome, proofDir) {
  if (!proofDir) return;
  await fs.mkdir(proofDir, { recursive: true });
  await page.evaluate(({ outcome, mode }) => {
    // Add a display panel only after measurement; it does not change the app outcome.
    const style = document.createElement('style');
    style.textContent = `
      body { margin: 0; padding: 48px; background: #101725; color: #e8edef; font: 20px system-ui, sans-serif; }
      #app { background: #202c41; border-radius: 12px; padding: 16px 22px; font-size: 30px; font-weight: 700; }
      #app::before { content: 'Actual host output'; color: #a7b8cd; display: block; font-size: 14px; font-weight: 500; margin-bottom: 5px; }
      .proof-title { color: #fff; font-size: 43px; margin: 0 0 16px; }
      .proof-caption { color: #a7b8cd; font-size: 15px; margin: 0 0 8px; }
      .proof-section { margin: 24px 0 0; }
      .proof-section h2 { font-size: 20px; color: #8edbc6; margin: 0 0 8px; }
      .proof-line { font: 15px/1.6 ui-monospace, monospace; overflow-wrap: anywhere; }
    `;
    document.head.append(style);
    const el = (tag, text, cls) => {
      const node = document.createElement(tag);
      if (text) node.textContent = text;
      if (cls) node.className = cls;
      return node;
    };
    document.body.prepend(
      el('p', `RSPACK / MODULE FEDERATION ENHANCED · ${mode.toUpperCase()} BUILD`, 'proof-caption'),
      el('h1', {
        healthy: 'Healthy remote wins',
        'entry-503': 'Remote entry fails; local fallback renders',
        'provider-503': 'Selected provider fails; host does not render',
      }[outcome.scenario], 'proof-title'),
    );
    const section = (name, lines) => {
      const node = el('section', '', 'proof-section');
      node.append(el('h2', name));
      for (const line of lines) node.append(el('div', line, 'proof-line'));
      document.body.append(node);
    };
    section('Observed HTTP responses', outcome.responses.map(({ status, path }) => `${status}  ${path}`));
    const logs = outcome.messages.map(({ type, text }) =>
      `[${type}] ${text.replace(/http:\/\/127\.0\.0\.1:\d+/g, '<remote-origin>')}`);
    logs.push(...outcome.pageErrors.map((text) => `[pageerror] ${text}`));
    section('Observed console and page diagnostics', logs.length ? logs : ['No console warnings, errors or page errors.']);
  }, { outcome, mode });
  await page.screenshot({ path: path.join(proofDir, outcome.scenario + '.png') });
}

async function measure(browser, host, remote, scenario) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const messages = [], pageErrors = [], responses = [], requestsFailed = [];
  page.on('console', (m) => {
    if (['error', 'warning'].includes(m.type())) {
      messages.push({ type: m.type(), text: m.text(), url: m.location().url });
    }
  });
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('response', (r) => { if (r.url().startsWith(remote.url + '/')) responses.push({ path: new URL(r.url()).pathname, status: r.status() }); });
  page.on('requestfailed', (r) => { if (r.url().startsWith(remote.url + '/')) requestsFailed.push({ path: new URL(r.url()).pathname, error: r.failure()?.errorText }); });
  try {
    await page.goto(host.url);
    await page.waitForFunction(() => document.body.dataset.rendered || document.body.dataset.bootstrapError, undefined, { timeout: 10000 });
    const result = await page.evaluate(() => ({
      rendered: document.body.dataset.rendered === 'yes', marker: document.querySelector('#app').textContent,
      bootstrapError: document.body.dataset.bootstrapError || null,
    }));
    const outcome = { scenario, ...result, responses, requestsFailed, messages, pageErrors };
    await captureProof(page, outcome, process.env.PROOF_DIR);
    return outcome;
  } finally { await page.close(); }
}

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mf-rspack-share-'));
  let remote, host, browser, blocked = null, providerAssets = [];
  try {
    remote = await serve(path.join(root, 'remote-dist'), (uri) => (
      (blocked === 'entry' && uri === '/remoteEntry.js') ||
      (blocked === 'provider' && providerAssets.includes(uri)) ? 503 : null
    ));
    host = await serve(path.join(root, 'host-dist'));
    await build(root, 'remote', remote.url);
    await build(root, 'host', remote.url);
    const manifest = JSON.parse(await fs.readFile(path.join(root, 'remote-dist', 'mf-manifest.json'), 'utf8'));
    const shared = manifest.shared.find((entry) => entry.name === provider);
    providerAssets = [...new Set([...shared.assets.js.sync, ...shared.assets.js.async])]
      .filter((name) => name !== 'remoteEntry.js').map((name) => '/' + name);
    assert.ok(providerAssets.length, 'remote manifest must describe the actual provider chunks');
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined, args: ['--no-sandbox'] });
    const outcomes = [];
    for (const [scenario, route] of [['healthy', null], ['entry-503', 'entry'], ['provider-503', 'provider']]) {
      blocked = route;
      outcomes.push(await measure(browser, host, remote, scenario));
    }
    console.log(JSON.stringify({
      versions: { rspack: packageVersion('@rspack/core'), enhanced: packageVersion('@module-federation/enhanced'),
        runtimeTools: packageVersion('@module-federation/runtime-tools'),
        runtimeCore: packageVersion('@module-federation/runtime-core'), chromium: browser.version() },
      mode, providerAssets, outcomes,
    }, null, 2));
    const [healthy, entry503, provider503] = outcomes;
    const responded = (outcome, pathname, status) =>
      outcome.responses.some((r) => r.path === pathname && r.status === status);
    for (const outcome of outcomes) {
      assert.ok(responded(outcome, '/mf-manifest.json', 200), 'actual manifest must load first');
      assert.ok(outcome.messages.every((m) =>
        !/Failed to bridge external shared module|keeping the local fallback/i.test(m.text)));
    }
    assert.equal(healthy.rendered, true);
    assert.equal(healthy.marker, 'remote 2.0.0', 'healthy host must actually select remote provider');
    assert.ok(providerAssets.some((asset) => responded(healthy, asset, 200)));
    assert.equal(entry503.rendered, true);
    assert.equal(entry503.marker, 'host 1.0.0');
    assert.ok(responded(entry503, '/remoteEntry.js', 503), 'entry outage did not happen');
    assert.ok(!entry503.messages.some((m) => /HOST_BOOTSTRAP_REJECTED/.test(m.text)));
    assert.ok(responded(provider503, '/remoteEntry.js', 200));
    assert.ok(providerAssets.some((asset) => responded(provider503, asset, 503)), 'provider chunk outage did not happen');
    assert.equal(provider503.rendered, false);
    assert.match(provider503.bootstrapError, /Loading chunk/);
    assert.ok(provider503.messages.some((m) => m.type === 'error' && /HOST_BOOTSTRAP_REJECTED/.test(m.text)));
  } finally {
    await browser?.close();
    await Promise.all([host?.close(), remote?.close()]);
    await fs.rm(root, { force: true, recursive: true });
  }
}
module.exports = { build, serve, provider };
if (require.main === module) {
  main().catch((error) => { console.error(error); process.exitCode = 1; });
}
