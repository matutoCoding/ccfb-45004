import { chromium } from 'playwright';
import { createServer } from 'vite';
const PORT = 5330;
const server = await createServer({ server: { port: PORT }, logLevel: 'error' });
await server.listen();
const ctx = await chromium.launchPersistentContext('.pwprofile', {
  channel: 'chrome', viewport: { width: 1500, height: 950 },
});
const page = ctx.pages()[0] || await ctx.newPage();
const errs = [];
page.on('pageerror', e => errs.push('EXC ' + e.message));
page.on('console', m => { if (m.type()==='error' && !m.text().includes('404')) errs.push('ERR ' + m.text()); });
await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(700);
const holes = await page.evaluate(() => window.__corelog?.store?.state?.boreholes?.length ?? 0);
console.log('holes', holes);
await page.evaluate(async () => { await window.__corelog.store.setCurrent('bh-zk02'); });
await page.waitForTimeout(300);
const which = process.argv.slice(2);
for (const [route,name,wait] of [['stitch','t-stitch',5000],['fractures','t-frac',4000],['core3d','t-3d',4000],['boxes','t-boxes',2000],['log','t-log',1200]]) {
  if (which.length && !which.includes(name)) continue;
  await page.evaluate(r => { location.hash = r; }, route);
  await page.waitForTimeout(wait);
  await page.screenshot({ path: `scripts/out/${name}.png` });
  console.log('shot', name);
}
console.log('errors:', errs.slice(0,6));
await ctx.close(); await server.close();
