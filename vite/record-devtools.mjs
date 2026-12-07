import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { chromium } from '@playwright/test';

const api = 'http://127.0.0.1:9222';
const rspack = JSON.parse(await fs.readFile(process.env.RSPACK_LIVE_FILE,'utf8'));
const browser = await chromium.connectOverCDP(api);
const c = browser.contexts()[0];
const target = c.pages()[0];
const client = await c.newCDPSession(target);
const health = 'http://127.0.0.1:4173/?case=healthy';
const fault = 'http://127.0.0.1:4173/?case=provider-503';
await target.goto(health);
const listing = await fetch(api+'/json/list').then(x=>x.json());
const details = listing.find(x=>x.url === health);
assert.ok(details);
const dev = await c.newPage();
await dev.setViewportSize({width:1280,height:720});
await dev.goto(details.devtoolsFrontendUrl, {waitUntil:'commit',timeout:45000});
await dev.getByRole('tab',{name:'Console',exact:true}).click({timeout:60000});
const address = dev.getByRole('textbox',{name:'Address bar',exact:true});
const filter = dev.getByRole('combobox',{name:'Filter',exact:true});
// Move DevTools' real resize divider to make the stack readable in the video.
await dev.mouse.move(980,380);
await dev.mouse.down();
await dev.mouse.move(470,380,{steps:20});
await dev.mouse.up();
await client.send('Emulation.setDeviceMetricsOverride',{width:480,height:630,deviceScaleFactor:1,mobile:false});
const zoom = () => client.send('Emulation.setPageScaleFactor',{pageScaleFactor:2.1});
await zoom();
assert.equal(await target.locator('#app').textContent(),'remote-v2.0.0');
const video = spawn('ffmpeg',['-nostdin','-v','error','-y','-f','image2pipe','-framerate','12','-vcodec','mjpeg','-i','pipe:0',
  '-c:v','libx264','-preset','veryfast','-crf','20','-pix_fmt','yuv420p','-movflags','+faststart',process.env.MP4],
  {stdio:['pipe','ignore','inherit']});
const done = once(video,'exit');
let recording = true;
const capture = async () => {
  while (recording) {
    const started = Date.now();
    const jpeg = await dev.screenshot({type:'jpeg',quality:81,timeout:10000});
    if (!video.stdin.write(jpeg)) await once(video.stdin,'drain');
    await wait(Math.max(0,83-(Date.now()-started)));
  }
};
const frames = capture();
async function go(url) {
  await address.click();
  await address.fill(url);
  await address.press('Enter');
}
const logs = [];
target.on('console', m=>logs.push([m.type(),m.text().split('\n')[0]]));
try {
  await wait(3400);
  await go(fault);
  await target.locator('#app').filter({hasText:'host-v1.0.0'}).waitFor();
  await zoom();
  await dev.getByRole('log',{name:/Failed to bridge external shared module/}).waitFor();
  console.log('Vite: browser rendered host-v1.0.0 and native Console shows bridge error');
  await wait(1900);
  await filter.click();
  await filter.pressSequentially('Failed to bridge external shared module',{delay:30});
  await dev.getByRole('log',{name:/Failed to bridge external shared module/}).waitFor();
  await wait(6900);
  await dev.screenshot({path:process.env.CAP+'/actual-vite-console.png'});
  await filter.fill('');
  await go(rspack.healthy.host);
  await target.getByText('remote 2.0.0',{exact:true}).waitFor();
  await zoom();
  await wait(4200);
  await go(rspack['provider-503'].host);
  await target.getByText('not rendered',{exact:true}).waitFor();
  await zoom();
  await dev.getByText(/HOST_BOOTSTRAP_REJECTED/).first().waitFor();
  console.log('Rspack: browser did not render and native Console shows bootstrap rejection');
  await wait(7200);
  await dev.screenshot({path:process.env.CAP+'/actual-rspack-console.png'});
  assert.equal(logs.filter(([level,msg])=>level==='error'&&msg.includes('Failed to bridge external shared module')).length,1);
  assert.ok(logs.some(([,msg])=>msg.includes('HOST_BOOTSTRAP_REJECTED')));
} finally {
  recording = false;
  await frames;
  video.stdin.end();
  const [code] = await done;
  await browser.close();
  assert.equal(code,0);
}
