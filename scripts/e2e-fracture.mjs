import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { mkdirSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

const OUT = 'tmp/e2e'; mkdirSync(OUT, { recursive: true });
const server = spawn('npx.cmd', ['vite','preview','--port','4182','--strictPort'], { shell: true, stdio: 'pipe' });
await sleep(2500);
const exe = process.env.LOCALAPPDATA + '/ms-playwright/chromium-1194/chrome-win/chrome.exe';
const browser = await chromium.launch({ executablePath: exe, args: ['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 }, acceptDownloads: true });
const page = await ctx.newPage();
const errors = [];
page.on('console', m => { if (m.type()==='error') errors.push(m.text()); });
page.on('pageerror', e => errors.push('PAGEERROR: '+e.message));
await page.goto('http://127.0.0.1:4182/', { waitUntil:'load' });
await page.waitForSelector('.rail', { timeout: 120000 });
await sleep(1200);

// ---- 裂隙取点 ----
await page.click('.nav-item:has-text("裂隙编录")');
await page.waitForSelector('.page-body canvas', { timeout: 60000 });
await sleep(6000);

// 用与页面完全一致的映射：gutter=56, drawW=(W-56-8)*zoom, pxPerM = (img.h/(d1-d0))*zoom
// 页面 img.h = 7200 (12m @600), zoom=1 → pxPerM=600；viewDepth=0
const box = await page.locator('.page-body canvas').boundingBox();
const gutter = 56;
const drawW = box.width - gutter - 8;
const pxPerM = 600;
const viewH = box.height;
const fitZoom = Math.max(0.05, Math.min(1.6, viewH / 7200));
const effPxPerM = 600 * fitZoom;
console.log('fitZoom', fitZoom.toFixed(3), 'effPxPerM', effPxPerM.toFixed(1));
// 目标正弦：中心 4.0 m，振幅 0.5 m（对应 dip≈16°），相位 90°
const c0 = 4.0, amp = 0.5, phase = 90*Math.PI/180;
const pts = [];
for (let i=0;i<7;i++){
  const theta = 15 + i*25;              // 15..165°
  const depth = c0 + amp*Math.cos(theta*Math.PI/180 - phase + Math.PI); // 用 cos(θ-φ)
  pts.push({theta, depth});
}
for (const p of pts){
  const x = box.x + gutter + (p.theta/180)*drawW;
  const y = box.y + p.depth*effPxPerM;
  await page.mouse.click(x, y);
  await sleep(100);
}
await sleep(600);
const dipRendered = await page.locator('.kpi .v').first().innerText();
const dirRendered = await page.locator('.kpi .v').nth(1).innerText();
const rms = await page.locator('text=拟合 RMS').locator('..').locator('.mono').innerText().catch(()=>'?');
console.log('FIT dip:', dipRendered.replace(/\s+/g,' '), 'dir:', dirRendered.replace(/\s+/g,' '), 'rms:', rms);
await page.screenshot({ path: `${OUT}/fracture-fit2.png` });

const saveBtn = page.locator('button:has-text("保存裂隙")');
if (await saveBtn.isEnabled()) { await saveBtn.click(); await sleep(900); console.log('SAVED'); }
else console.log('save disabled (no fit)');

// ---- PDF 导出 ----
await page.click('.nav-item:has-text("柱状图")');
await sleep(9000);
const dlP = page.waitForEvent('download', { timeout: 90000 });
await page.click('.page-head button.btn.primary');
const dl = await dlP;
const dest = resolve(OUT, dl.suggestedFilename());
await dl.saveAs(dest);
console.log('PDF:', dest.split(/[\/]/).pop(), statSync(dest).size, 'bytes');

console.log('ERRORS:', JSON.stringify(errors.filter(e=>!e.includes('404')).slice(0,6)));
await browser.close(); server.kill(); process.exit(0);
