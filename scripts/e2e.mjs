import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { mkdirSync } from 'node:fs';

const OUT = 'tmp/shots';
mkdirSync(OUT, { recursive: true });

const server = spawn(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['vite', 'preview', '--port', '4180', '--strictPort'], { shell: true, stdio: 'pipe' });
server.stdout.on('data', d => process.stdout.write('[vite] ' + d));
await sleep(2500);

const exe = process.env.LOCALAPPDATA + '/ms-playwright/chromium-1194/chrome-win/chrome.exe';
const browser = await chromium.launch({ executablePath: exe, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));

await page.goto('http://127.0.0.1:4180/', { waitUntil: 'load' });
// 等待初始化（首次会生成演示数据）
await page.waitForSelector('.rail', { timeout: 90000 });
await sleep(1500);
await page.screenshot({ path: `${OUT}/01-holes.png`, fullPage: false });
console.log('OK holes page');

async function nav(label) {
  await page.click(`.nav-item:has-text("${label}")`);
  await sleep(1200);
}

await nav('岩芯箱照片');
await page.waitForSelector('canvas', { timeout: 60000 });
await sleep(4000);
await page.screenshot({ path: `${OUT}/02-boxes.png` });
console.log('OK boxes page');

await nav('深度拼接');
await page.click('.page-head button.btn.primary');
await sleep(4000);
await page.screenshot({ path: `${OUT}/03-mosaic.png` });
console.log('OK mosaic page');

await nav('三维岩芯');
await sleep(500);
// 选择第二个深度段（select 在页面头部工具栏）
const depthSel = page.locator('.page-head select');
const vals = await depthSel.locator('option').evaluateAll((els) => els.map((e) => e.value));
await depthSel.selectOption(vals[2] ?? vals[1] ?? vals[0]);
await sleep(2000);
await page.click('.page-head button.btn.primary');
await sleep(3000);
await page.screenshot({ path: `${OUT}/04-core.png` });
console.log('OK core page');

await nav('裂隙编录');
await sleep(4000);
await page.screenshot({ path: `${OUT}/05-fractures.png` });
console.log('OK fractures page');

await nav('测斜与产状');
await sleep(1000);
await page.screenshot({ path: `${OUT}/06-survey.png` });
console.log('OK survey page');

await nav('柱状图');
await sleep(8000);
await page.screenshot({ path: `${OUT}/07-log.png` });
console.log('OK log page');

console.log('CONSOLE ERRORS:', JSON.stringify(errors.slice(0, 12), null, 1));
await browser.close();
server.kill();
process.exit(0);
