import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const here = path.dirname(fileURLToPath(import.meta.url));
const build = spawnSync(process.execPath, [path.join(here, 'verify.mjs'), '--build-only'], {stdio:'inherit'});
if (build.status !== 0) process.exit(build.status ?? 1);
const manifest = JSON.parse(await fs.readFile(path.join(here, 'remote/dist/mf-manifest.json'), 'utf8'));
const provider = new Set(manifest.shared.find(x => x.name === 'repro-shared').assets.js.async.map(p => '/' + p));

let mode = 'healthy';
for (const [app, port] of [['host', 4173], ['remote', 4174]]) {
  const dist = path.resolve(here, app, 'dist') + path.sep;
  http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const reqPath = url.pathname === '/' ? '/index.html' : url.pathname;
    const file = path.resolve(dist, '.' + reqPath);
    const headers = {'access-control-allow-origin': '*', 'cache-control': 'no-store'};
    if (!file.startsWith(dist)) return res.writeHead(400, headers).end();
    if (app === 'host' && reqPath === '/index.html') {
      mode = ['healthy', 'entry-503', 'provider-503'].includes(url.searchParams.get('case'))
        ? url.searchParams.get('case') : 'healthy';
    }
    if (reqPath === '/favicon.ico') return res.writeHead(204, headers).end();
    const fault = app === 'remote' && (mode === 'provider-503' && provider.has(reqPath)
      || mode === 'entry-503' && reqPath === '/remoteEntry.js');
    const body = fault ? 'Fixture: service unavailable' : await fs.readFile(file).catch(() => null);
    const code = fault ? 503 : body === null ? 404 : 200;
    console.log(`${code} ${app} ${reqPath}`);
    const type = reqPath.endsWith('.html') ? 'text/html' : reqPath.endsWith('.json') ? 'application/json' : 'text/javascript';
    res.writeHead(code, {...headers, 'content-type': type}).end(body);
  }).listen(port, '127.0.0.1', () => console.log(`Listening on 127.0.0.1:${port}`));
}
