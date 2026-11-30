/**
 * 性能与精度基准（Node 端，可直接跑）：
 *   yarn bench / npm run bench
 * 等价于 test/pipeline.test.ts 的可读版本，便于手工核对。
 */
import { buildDemoDataset } from '../src/core/dataset';
import { buildMosaic, DEFAULT_MOSAIC_OPTIONS } from '../src/core/mosaic';
import { detectGaps } from '../src/core/strip';
import { generateTruth, DEMO_HOLES } from '../src/core/testdata';
import { makeHoleFrame, makeSurveyTool, sinusoidFromDip, fitSinusoid, dipFromSinusoid } from '../src/core/orientation';
import { DEG } from '../src/core/vec';

const ds = buildDemoDataset({ withPhotos: false });
console.log('\n=== 数据集 ===');
console.log(`钻孔 ${ds.holes.length} 个，条带 ${Object.values(ds.stripsByHole).reduce((a, b) => a + b.length, 0)} 条`);

console.log('\n=== 拼接性能 ===');
for (const h of ds.holes) {
  const strips = ds.stripsByHole[h.id];
  const t0 = Date.now();
  const m = buildMosaic(strips, { ...DEFAULT_MOSAIC_OPTIONS, depthFrom: h.depthFrom, depthTo: h.depthTo, pxPerMeter: 240 });
  const ms = Date.now() - t0;
  console.log(`${h.name}  ${h.depthTo - h.depthFrom} m  ${strips.length} 条带  →  ${ms} ms  (${m.img.width}×${m.img.height})`);
}

console.log('\n=== 破碎段识别 ===');
let inter = 0, tlen = 0, dlen = 0;
for (const h of ds.holes) {
  const truth = generateTruth(DEMO_HOLES.find((x) => x.id === h.id)!);
  const merged: { top: number; bottom: number }[] = [];
  for (const s of ds.stripsByHole[h.id]) merged.push(...detectGaps(s));
  merged.sort((a, b) => a.top - b.top);
  const zones: { top: number; bottom: number }[] = [];
  for (const g of merged) {
    const last = zones[zones.length - 1];
    if (last && g.top - last.bottom < 0.3) last.bottom = Math.max(last.bottom, g.bottom);
    else zones.push({ ...g });
  }
  for (const t of truth.broken) tlen += t.bottom - t.top;
  for (const g of zones) dlen += g.bottom - g.top;
  for (const g of zones) for (const t of truth.broken) inter += Math.max(0, Math.min(g.bottom, t.bottom) - Math.max(g.top, t.top));
}
console.log(`召回率 ${(inter / tlen * 100).toFixed(0)}%，精确率 ${(inter / dlen * 100).toFixed(0)}%`);

console.log('\n=== 倾角精度（500 条随机裂隙，含斜孔与取点噪声）===');
const survey = makeSurveyTool([
  { md: 0, inc: 0, azi: 0 },
  { md: 250, inc: 12, azi: 130 },
  { md: 500, inc: 18, azi: 160 },
]);
let errs: number[] = [], dirErrs: number[] = [];
for (let k = 0; k < 500; k++) {
  const dip = 15 + Math.random() * 70;
  const dipDir = Math.random() * 360;
  const md = 20 + Math.random() * 460;
  const frame = makeHoleFrame(survey.axisAt(md), 35);
  const { C, S } = sinusoidFromDip(dip, dipDir, 30, frame);
  const n = 7;
  const pts: { theta: number; s: number }[] = [];
  for (let i = 0; i < n; i++) {
    const theta = -88 + (176 * i) / (n - 1);
    const th = theta * DEG;
    pts.push({ theta, s: C * Math.cos(th) + S * Math.sin(th) + (Math.random() - 0.5) * 3.4 });
  }
  const got = dipFromSinusoid(fitSinusoid(pts)!, 30, frame);
  errs.push(Math.abs(got.dip - dip));
  let de = Math.abs(got.dipDir - dipDir);
  if (de > 180) de = 360 - de;
  dirErrs.push(de);
}
errs.sort((a, b) => a - b);
dirErrs.sort((a, b) => a - b);
const p = (a: number[], q: number) => a[Math.floor(a.length * q)];
console.log(`倾角误差  中位 ${p(errs, 0.5).toFixed(2)}°  p95 ${p(errs, 0.95).toFixed(2)}°  最大 ${errs[errs.length - 1].toFixed(2)}°`);
console.log(`倾向误差  中位 ${p(dirErrs, 0.5).toFixed(2)}°  p95 ${p(dirErrs, 0.95).toFixed(2)}°`);
const under2 = errs.filter((e) => e < 2).length / errs.length;
console.log(`倾角误差 < 2° 的比例：${(under2 * 100).toFixed(1)}%`);
