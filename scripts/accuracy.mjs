/**
 * 端到端产状精度评估 (真值对照)。
 *
 * 路径: 生成器真值(产状) -> 照片正弦系数 -> 展开图坐标控制点
 *       -> fitSine -> rotateSineToFrame(滚拍) -> attitudeFromSine(测斜校正) -> 与真值比对
 *
 * 这是核心指标: 倾角误差 < 2° 的硬要求由它验证。
 */
import { chromium } from 'playwright';
import { createServer } from 'vite';

const PORT = 5321;
const server = await createServer({ server: { port: PORT }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage();
page.on('pageerror', (e) => console.log('EXC', e.message));
await page.goto(`http://localhost:${PORT}/blank.html`);

const result = await page.evaluate(async () => {
  const { generateBoreholeTruth, TEST_SPECS } = await import('/src/gen/truth.ts');
  const { fitSine } = await import('/src/core/sineFit.ts');
  const { attitudeFromSine, frameAtDepth, rotateSineToFrame, compareAttitude } = await import('/src/core/orientation.ts');
  const { CORE_RADIUS_MM, CORE_CIRC_MM } = await import('/src/core/config.ts');
  const PPM = 1.0;
  const outW = Math.round(1000 * PPM);
  const outH = Math.round(CORE_CIRC_MM * PPM);
  const circPx = CORE_CIRC_MM * PPM;

  const summary = [];
  for (const spec of TEST_SPECS) {
    const truth = generateBoreholeTruth(spec);
    let n = 0, maxDip = 0, sumDip = 0, maxDir = 0, within2 = 0, within1 = 0;
    for (const f of truth.fractures) {
      if (f.degenerate) continue;
      const frame = frameAtDepth(truth.stations, f.depth);
      // 由照片正弦生成整条迹线的控制点 (模拟用户在展开图上取点)
      // 展开图: x=圆周(0..outH), y=深度(0..outW 的格内坐标) —— 我们直接在整孔连续空间
      const s = f.photoSine;
      const pts = [];
      const N = 24;
      for (let i = 0; i < N; i++) {
        const theta = (i / (N - 1)) * Math.PI * 2;
        const dmm = s.c + s.A * Math.cos(theta) + s.B * Math.sin(theta);
        // 深度 (mm) 在图片中映射: 该格内 c 从 0..1000; 整孔用 depth_m 表示更稳
        const depthFromCellTop = dmm;
        if (depthFromCellTop < 5 || depthFromCellTop > 995) continue;
        pts.push({ x: (theta / (Math.PI * 2)) * circPx, y: depthFromCellTop * PPM });
      }
      if (pts.length < 6) continue;
      const fit = fitSine(pts, circPx);
      const rot = rotateSineToFrame(fit.a, fit.b, f.cellRollOffsetDeg);
      const est = attitudeFromSine(rot.a, rot.b, frame, CORE_RADIUS_MM, PPM);
      const err = compareAttitude(est, f.attitude);
      n++;
      maxDip = Math.max(maxDip, err.dipErr);
      sumDip += err.dipErr;
      maxDir = Math.max(maxDir, err.dipDirErr);
      if (err.dipErr < 2) within2++;
      if (err.dipErr < 1) within1++;
    }
    summary.push({
      hole: truth.name,
      fractures: n,
      maxDipErr: +maxDip.toFixed(3),
      meanDipErr: +(sumDip / Math.max(1, n)).toFixed(3),
      maxDipDirErr: +maxDir.toFixed(2),
      within1deg: `${within1}/${n}`,
      within2deg: `${within2}/${n}`,
    });
  }
  return summary;
});

console.log(JSON.stringify(result, null, 1));
await browser.close();
await server.close();
