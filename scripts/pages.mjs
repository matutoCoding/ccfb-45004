import { chromium } from 'playwright';
import { createServer } from 'vite';
const PORT = 5330;
const server = await createServer({ server: { port: PORT }, logLevel: 'error' });
await server.listen();
const ctx = await chromium.launchPersistentContext('.pwprofile', {
  channel: 'chrome', viewport: { width: 1500, height: 950 },
  args: ['--use-angle=gl'],
});
const page = ctx.pages()[0] || await ctx.newPage();
const errs = [];
page.on('pageerror', e => errs.push('EXC ' + e.message));
page.on('console', m => { if (m.type()==='error' && !m.text().includes('404')) errs.push('ERR ' + m.text()); });
await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(500);
let have = await page.evaluate(() => window.__corelog?.store?.state?.boreholes?.length ?? 0);
if (!have) {
  console.log('seeding...');
  const t0 = Date.now();
  await page.evaluate(async () => { await window.__corelog.seed(); });
  console.log('seed ms', Date.now()-t0);
}
await page.evaluate(async () => { await window.__corelog.store.setCurrent('bh-zk02'); });
await page.waitForTimeout(300);
for (const [route,name,wait] of [['holes','r-holes',700],['boxes','r-boxes',2200],['core3d','r-3d',3500],['fractures','r-frac',3500],['log','r-log',1200],['stitch','r-stitch',4500]]) {
  await page.evaluate(r => { location.hash = r; }, route);
  await page.waitForTimeout(wait);
  await page.screenshot({ path: `scripts/out/${name}.png` });
  console.log('shot', name);
}
console.log('errors:', errs.slice(0,8));
await ctx.close(); await server.close();
