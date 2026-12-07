import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const fromHere = rel => fileURLToPath(new URL(rel, import.meta.url));
const remoteManifest = JSON.parse(await fs.readFile(fromHere('remote/dist/mf-manifest.json'), 'utf8'));
const manifestShare = remoteManifest.shared.find(item => item.name === 'repro-shared');
assert.equal(manifestShare?.version, '2.0.0');
const sharePaths = new Set(manifestShare.assets.js.async.map(p => '/' + p));
assert.equal(sharePaths.size, 1, 'The fixture should have exactly one remote share chunk');
const hostManifest = JSON.parse(await fs.readFile(fromHere('host/dist/mf-manifest.json'), 'utf8'));
const hostShare = hostManifest.shared.find(item => item.name === 'repro-shared');
assert.equal(hostShare?.version, '1.0.0');
const hostSharePaths = new Set(hostShare.assets.js.async.map(p => '/' + p));
assert.equal(hostSharePaths.size, 1, 'The fixture should have exactly one local share chunk');

let failure, requests = [];
const servers = [];
try {
  for (const [app, port] of [['host', 4173], ['remote', 4174]]) {
    const dir = fromHere(app + '/dist/');
    const server = http.createServer(async (req, res) => {
      const file = new URL(req.url, 'http://127.0.0.1').pathname;
      const pathname = file === '/' ? '/index.html' : file;
      const headers = {'access-control-allow-origin': '*'};
      const resolved = path.resolve(dir, '.' + pathname);
      if (!resolved.startsWith(dir)) return res.writeHead(400, headers).end();
      if (pathname === '/favicon.ico') return res.writeHead(204, headers).end();
      const outage = app === 'remote' && (failure === 'entry' && pathname === '/remoteEntry.js'
        || (failure === 'share' || failure === 'both-shares') && sharePaths.has(pathname))
        || app === 'host' && failure === 'both-shares' && hostSharePaths.has(pathname);
      const body = outage ? null : await fs.readFile(resolved).catch(() => null);
      const status = outage ? 503 : body === null ? 404 : 200;
      requests.push({app, path: pathname, status});
      const type = pathname.endsWith('.html') ? 'text/html'
        : pathname.endsWith('.json') ? 'application/json' : 'text/javascript';
      res.writeHead(status, {...headers, 'content-type': type}).end(body);
    });
    servers.push(server);
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', resolve);
    });
  }
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM || undefined});
  try {
    console.log(JSON.stringify({chromium: browser.version(), vite: '8.2.4',
      plugin: remoteManifest.metaData.pluginVersion, case: process.env.REPRO_CASE || 'npm-release'}));
    for (failure of ['none', 'entry', 'share', 'both-shares']) {
      requests = [];
      const page = await browser.newPage({viewport: {width: 1280, height: 720}});
      const logs = [];
      page.on('console', m => logs.push([m.type(), m.text()]));
      page.on('pageerror', e => logs.push(['pageerror', e.message]));
      if (failure === 'both-shares') {
        await Promise.all([
          page.waitForEvent('pageerror', {
            predicate: error => [...hostSharePaths].some(p => error.message.includes(':4173' + p)),
            timeout: 7000,
          }),
          page.goto('http://127.0.0.1:4173/'),
        ]);
      } else {
        await page.goto('http://127.0.0.1:4173/');
      }
      if (failure !== 'both-shares') {
        await page.locator('#app').filter({hasText: /-v/}).waitFor({timeout: 7000});
      }
      const text = await page.locator('#app').textContent();
      const remote = requests.filter(r => r.app === 'remote');
      const status = (check, code) => remote.some(r => check(r.path) && r.status === code);
      const bridge = logs.filter(([, msg]) => msg.includes('Failed to bridge external shared module "repro-shared"')
        || msg.includes('Shared "repro-shared": provider from')
        || msg.includes('Shared "repro-shared": runtime share load failed; using the local fallback.'));
      const other = logs.filter(row => !bridge.includes(row));
      const hostFallbackRequests = requests.filter(r => r.app === 'host' && hostSharePaths.has(r.path));
      console.log(JSON.stringify({failure, text, bridge, other, remote, hostFallbackRequests}));
      if (failure === 'both-shares') assert.ok(!text?.includes('-v'), 'Failed local fallback must not render');
      else assert.equal(text, failure === 'none' ? 'remote-v2.0.0' : 'host-v1.0.0');
      assert.ok(status(p => p === '/mf-manifest.json', 200));
      assert.ok(status(p => p === '/remoteEntry.js', failure === 'entry' ? 503 : 200));
      if (failure === 'both-shares') {
        assert.ok(status(p => sharePaths.has(p), 503));
        assert.ok(hostFallbackRequests.some(r => r.status === 503));
        assert.deepEqual(bridge.map(([level]) => level), ['error']);
      } else if (failure === 'share') {
        assert.ok(status(p => sharePaths.has(p), 503));
        assert.deepEqual(bridge.map(([level]) => level), [process.env.EXPECT_BRIDGE || 'error']);
      } else {
        assert.equal(bridge.length, 0);
        if (failure === 'none') assert.ok(status(p => sharePaths.has(p), 200));
      }
      if (process.env.PROOF_DIR && failure !== 'both-shares') {
        const {PROOF_DIR, REPRO_CASE = 'npm-release'} = process.env;
        await fs.mkdir(PROOF_DIR, {recursive: true});
        await page.evaluate(({scenario, variant, statuses, bridge, other}) => {
          document.body.style.cssText = 'background:#111827;color:#e5e7eb;font:23px system-ui;margin:0;padding:40px';
          document.querySelector('#app').style.cssText = 'font:700 36px system-ui;color:#84e1bc;margin:16px 0';
          const title = document.createElement('h1');
          title.style.cssText = 'margin:0;color:#e5e7eb;font:700 39px system-ui';
          title.textContent = 'Vite · ' + variant + ' · ' + scenario;
          document.body.prepend(title);
          const info = document.createElement('pre');
          info.style.cssText = 'background:#202b3e;padding:22px;border-radius:12px;white-space:pre-wrap;overflow-wrap:anywhere;font:21px monospace;line-height:1.55';
          info.textContent = ['ACTUAL HTTP RESPONSES',
            ...statuses, '', 'APPLICATION BRIDGE LOG',
            ...(bridge.length ? bridge.map(([level, msg]) => level.toUpperCase() + '  ' + msg) : ['None']),
            '', 'Other errors / browser diagnostics: ' + other.length].join('\n');
          document.body.append(info);
        }, {scenario: failure === 'none' ? 'healthy' : failure === 'entry' ? 'entry 503' : 'share chunk 503',
          variant: REPRO_CASE,
          statuses: remote.filter(r => r.path === '/mf-manifest.json' || r.path === '/remoteEntry.js' || sharePaths.has(r.path))
            .map(r => r.status + '  ' + (sharePaths.has(r.path) ? 'remote shared-provider chunk' : r.path))
            .filter((msg, i, all) => all.indexOf(msg) === i),
          bridge: bridge.map(([level, msg]) => [level, msg.split('\n')[0]]), other});
        await page.screenshot({path: path.join(PROOF_DIR, REPRO_CASE + '-' + failure + '.png')});
      }
      await page.close();
    }
  } finally { await browser.close(); }
} finally { await Promise.all(servers.map(s => new Promise(resolve => s.close(resolve)))); }
