import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const args = new Set(process.argv.slice(2));
for (const arg of args) assert.ok(arg === '--expect-error' || arg === '--live', 'Unknown option: ' + arg);
const expectedRetained = args.has('--expect-error') ? 'error' : 'warning';
const here = path => fileURLToPath(new URL(path, import.meta.url));
const build = spawnSync(process.execPath, [here('./verify.mjs'), '--build-only'], { stdio: 'inherit' });
if (build.error) throw build.error;
assert.equal(build.status, 0, 'Vite build must succeed');

const generated = await readFile(here('./host/dist/remoteEntry.js'), 'utf8');
function section(start, end) {
  const a = generated.indexOf(start);
  const b = generated.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, 'Cannot find generated bridge section: ' + start);
  return generated.slice(a, b);
}

// Extract executable statements from the installed plugin's unmodified Vite build.
// Explicit fixture bindings supply cache/selection state. No copied diagnostic.
const loader = section('const __mfLoadPinnedRuntimeShare =', 'const bridgedProviders =');
const bridge = section('const __mfBridgeExternalSharedProvider =', 'for (const batch of __mfMaterializedShareBatches)');
const script = `
const mfName = 'host';
const pkg = 'repro-shared';
const __mfModuleCache = { share: Object.create(null) };
const descriptor = 'default:repro-shared';
const fallback = Object.freeze({ marker: 'host-v1.0.0' });
const state = new URL(location.href).searchParams.get('case') || 'retained';
if (state !== 'empty') __mfModuleCache.share[descriptor] = fallback;
const owner = state === 'empty' ? undefined : mfName;
let loadAttempts = 0;
const usedShare = { from: mfName, version: '1.0.0', shareConfig: { singleton: true, requiredVersion: false } };
const provider = { from: 'remote', get: () => import('/unavailable-provider.mjs') };
const versionMap = { '2.0.0': provider };
const shared = { [pkg]: versionMap };
const federationInstances = [];
const scopeRoot = {};

const bridgedProviders = new Set();
const __mfGetSharedCacheDescriptor = () => descriptor;
const __mfReadSharedCache = (share, key) => share[key];
const __mfReadSharedCacheOwner = () => owner;
const __mfSelectExternalSharedProvider = () => provider;
const __mfFindSharedProviderEntry = () => ({ version: '2.0.0', registered: true });
const __mfMatchesSharedProvider = (a, b) => a?.from === b?.from;
const __mfResolveExternalSharedProvider = () => ({ provider });
const __mfWriteSharedCache = () => { throw new Error('Unexpected shared cache write'); };
const __mfPinSharedProvider = () => ({
  provider,
  release(success) {
    if (success !== false) throw new Error('Provider load should have rejected');
  },
});
const __mfLoadRuntimeShare = async () => {
  loadAttempts++;
  await provider.get();
  throw new Error('Provider request unexpectedly succeeded');
};
${loader}
${bridge}
await __mfBridgeExternalSharedProvider(pkg, usedShare, versionMap, {}, undefined);
const value = __mfModuleCache.share[descriptor];
if (loadAttempts !== 1 || (state === 'empty' ? value !== undefined : value !== fallback)) {
  throw new Error('Fixture invariant violated');
}
document.querySelector('#local-share').textContent = value?.marker ?? 'no local fallback';
document.querySelector('#local-share').dataset.done = 'true';
`;

const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://127.0.0.1').pathname;
  res.setHeader('Cache-Control', 'no-store');
  if (path === '/unavailable-provider.mjs') return res.writeHead(503, { 'Content-Type': 'text/javascript' }).end('Unavailable');
  if (path === '/bridge-case.mjs') return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(script);
  if (path === '/favicon.ico') return res.writeHead(204).end();
  if (path !== '/') return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(
    '<!doctype html><meta charset="utf-8"><title>Vite bridge regression harness</title>' +
    '<p>Controlled cache fixture (not a complete host bootstrap)</p>' +
    '<output id="local-share">pending</output><script type="module" src="/bridge-case.mjs"></script>'
  );
});
await new Promise((ok, fail) => {
  server.once('error', fail);
  server.listen(0, '127.0.0.1', ok);
});
const url = 'http://127.0.0.1:' + server.address().port;
if (args.has('--live')) {
  console.log('Retained: ' + url + '/?case=retained');
  console.log('No fallback: ' + url + '/?case=empty');
} else {
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
    console.log(JSON.stringify({ kind: 'controlled-generated-bridge', chromium: browser.version(),
      expectedRetained, variant: process.env.REPRO_CASE || 'local' }));
    for (const [scenario, expected, marker] of [
      ['retained', expectedRetained, 'host-v1.0.0'],
      ['empty', 'error', 'no local fallback'],
    ]) {
      const page = await browser.newPage();
      const bridgeLogs = [];
      const pageErrors = [];
      page.on('console', m => {
        if (m.text().includes('[Module Federation] Shared "repro-shared": provider from') ||
            m.text().includes('[Module Federation] Failed to bridge external shared module "repro-shared"')) {
          bridgeLogs.push({ level: m.type(), message: m.text().split('\n')[0] });
        }
      });
      page.on('pageerror', e => pageErrors.push(e.message));
      const output = page.locator('#local-share[data-done="true"]');
      const [response] = await Promise.all([
        page.waitForResponse(r => r.url() === url + '/unavailable-provider.mjs', { timeout: 5000 }),
        (async () => {
          await page.goto(url + '/?case=' + scenario);
          await output.waitFor({ timeout: 5000 });
        })(),
      ]).catch(error => {
        throw new Error(JSON.stringify({ scenario, bridgeLogs, pageErrors }), { cause: error });
      });
      const value = await output.textContent();
      const providerStatus = response.status();
      assert.equal(providerStatus, 503);
      assert.equal(value, marker);
      assert.deepEqual(pageErrors, []);
      assert.deepEqual(bridgeLogs.map(x => x.level), [expected]);
      assert.match(bridgeLogs[0].message, expected === 'warning' ? /keeping the local fallback/ : /Failed to bridge external/);
      console.log(JSON.stringify({ scenario, localShare: value, providerStatus, bridgeLogs, pageErrors }));
      await page.close();
    }
  } finally {
    try { await browser?.close(); } finally { await new Promise(ok => server.close(ok)); }
  }
}
