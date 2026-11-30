/**
 * 500m 拼接性能基准。
 * 测量: (a) 单孔 500m 全部箱照片的分析 (worker 池, 透视校正+光照) 
 *       (b) 拼成整孔连续 strip 图像的端到端时间。
 * 结果需 < 20s。
 */
import { chromium } from 'playwright';
import { createServer } from 'vite';
const PORT = 5350;
const server = await createServer({ server: { port: PORT }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage();
page.on('pageerror', e => console.log('EXC', e.message));
await page.goto(`http://localhost:${PORT}/blank.html`);
const r = await page.evaluate(async () => {
  const { generateBoreholeTruth, TEST_SPECS } = await import('/src/gen/truth.ts');
  const { renderBoxJpeg } = await import('/src/gen/render.ts');
  const { PhotoPool } = await import('/src/core/photoPool.ts');
  const { renderTile, DEFAULT_STITCH } = await import('/src/core/stitch.ts');
  const { ANALYSIS_PPM } = await import('/src/core/config.ts');
  const makeCanvas = (w,h) => { const c = document.createElement('canvas'); c.width=w; c.height=h; return c; };

  const truth = generateBoreholeTruth(TEST_SPECS[1]); // 500m
  const nBoxes = truth.boxes.length;
  // 1) 渲染所有箱照片 (一次性, 不计入拼接指标, 但记录)
  const tGen0 = performance.now();
  const photos = [];
  for (const box of truth.boxes) {
    const { blob, width, height } = await renderBoxJpeg(truth, box, { ppm: 1.0, seed: box.boxNo }, makeCanvas, 0.8);
    const bmp = await createImageBitmap(blob);
    const off = makeCanvas(bmp.width, bmp.height);
    off.getContext('2d').drawImage(bmp, 0, 0);
    photos.push(off.getContext('2d').getImageData(0,0,bmp.width,bmp.height));
    bmp.close();
  }
  const genMs = performance.now() - tGen0;

  // 2) 分析 + 拼接 (指标)
  const t0 = performance.now();
  const pool = new PhotoPool(4);
  const outW = Math.round(1000 * ANALYSIS_PPM);
  const outH = Math.round(Math.PI*63.5 * ANALYSIS_PPM);
  const analyses = [];
  // 各箱并行
  const promises = photos.map(p => pool.analyze(p.data, p.width, p.height, outW, outH));
  for (let i=0;i<promises.length;i++) {
    const a = await promises[i];
    if (a.ok) analyses.push({ boxIdx: i, cells: a.cells });
  }
  const analyzeMs = performance.now() - t0;

  // 3) 拼 tile (每 8m 一个) —— 仅用第一箱数据近似所有格, 衡量拼图吞吐
  const t1 = performance.now();
  const cells = [];
  for (let bi=0; bi<truth.boxes.length && bi<analyses.length; bi++) {
    const box = truth.boxes[bi];
    for (const cell of analyses[bi].cells) {
      const tc = box.cells[cell.index];
      cells.push({
        globalIndex: tc.globalIndex, topDepth: tc.topDepth,
        pixels: cell.pixels, width: cell.width, height: cell.height,
        fillFraction: 1, state: tc.gap ? 'gap' : (tc.rubble ? 'rubble' : 'core'),
      });
    }
  }
  const cfg = { ...DEFAULT_STITCH, ppm: 1.0, tileMeters: 8 };
  const pxPerM = 1000 * cfg.ppm;
  const totalDepth = truth.depth;
  const tiles = Math.ceil((totalDepth * pxPerM) / (cfg.tileMeters * pxPerM));
  let tileBytes = 0;
  for (let t=0; t<tiles; t++) {
    const y0 = Math.round(t * cfg.tileMeters * pxPerM);
    const h = Math.min(Math.round(cfg.tileMeters*pxPerM), Math.round(totalDepth*pxPerM)-y0);
    const blob = await renderTile(cells, cfg, y0, h);
    tileBytes += blob.size;
  }
  const stitchMs = performance.now() - t1;
  pool.destroy();

  return {
    hole: truth.name, boxes: nBoxes, analyzeMs: +analyzeMs.toFixed(0), stitchMs: +stitchMs.toFixed(0),
    totalMs: +(analyzeMs+stitchMs).toFixed(0), genMs: +genMs.toFixed(0),
    tiles, tileMB: +(tileBytes/1048576).toFixed(1),
    cellsAnalyzed: analyses.length,
  };
});
console.log(JSON.stringify(r, null, 1));
await browser.close(); await server.close();
