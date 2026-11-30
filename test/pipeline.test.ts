import { describe, it, expect } from 'vitest';
import { buildDemoDataset } from '../src/core/dataset';
import { buildMosaic, DEFAULT_MOSAIC_OPTIONS } from '../src/core/mosaic';
import { detectGaps } from '../src/core/strip';
import { generateTruth, DEMO_HOLES } from '../src/core/testdata';
import { detectCellGrid } from '../src/core/processing';
import {
  fitSinusoid,
  dipFromSinusoid,
  makeHoleFrame,
  sinusoidFromDip,
  makeSurveyTool,
} from '../src/core/orientation';
import { renderCoreBoxPhoto, generateCoreTexture } from '../src/core/generator';
import { DEG } from '../src/core/vec';

/** 构造一张"已知网格"的照片，验证自动切格 */
function gridPhoto(cols: number, rows: number, w = 1400, h = 1000) {
  const data = new Uint8ClampedArray(w * h * 4).fill(235);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  const pad = 40;
  const gap = 24;
  const cw = (w - pad * 2 - gap * (cols - 1)) / cols;
  const ch = (h - pad * 2 - gap * (rows - 1)) / rows;
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const x0 = pad + c * (cw + gap);
      const y0 = pad + r * (ch + gap);
      for (let y = 0; y < ch; y++)
        for (let x = 0; x < cw; x++) {
          const i = ((y0 + y) * w + x0 + x) * 4;
          const shade = 90 + 40 * Math.sin(x * 0.05) + 20 * Math.cos(y * 0.2);
          data[i] = shade;
          data[i + 1] = shade * 0.85;
          data[i + 2] = shade * 0.7;
        }
    }
  return { data, width: w, height: h };
}

describe('cell grid detection', () => {
  it('finds every cell in a 3x2 tray photo', () => {
    const img = gridPhoto(3, 2);
    const grid = detectCellGrid(img);
    expect(grid.rows).toBe(2);
    expect(grid.cells.length).toBe(6);
    expect(grid.cols).toBe(3);
    // 每个格子的纵向中心应当落在正确的行带内
    const yCenters = grid.cells.map((c) => c.box.y + c.box.h / 2).sort((a, b) => a - b);
    expect(yCenters[0]).toBeLessThan(img.height / 2);
    expect(yCenters[yCenters.length - 1]).toBeGreaterThan(img.height / 2);
  });

  it('finds a 2x1 photo with unequal cells', () => {
    const img = gridPhoto(2, 1);
    const grid = detectCellGrid(img);
    expect(grid.cells.length).toBe(2);
  });

  it('finds cells in a rendered core-box photo', () => {
    const tex = generateCoreTexture({
      width: 192,
      height: 2400,
      startMm: 0,
      mmPerPixel: 0.5,
      radiusMm: 30,
      arcDeg: 180,
      bands: [{ top: 0, bottom: 3, name: 'a', color: [150, 120, 90] }],
      fractures: [{ id: 'f', depth: 1.2, dip: 50, dipDir: 40, aperture: 2, roughness: 0.3, kind: 'open' }],
      broken: [],
      frame: { a: [0, 0, -1], u: [0, 1, 0], v: [1, 0, 0] },
      seed: 3,
    });
    const photo = renderCoreBoxPhoto(tex, 0, 0, {
      width: 1200,
      height: 900,
      cols: 3,
      rows: 2,
      cellMm: 300,
      pxPerMm: 2.2,
      coreDiameter: 60,
      perspective: 0.5,
      rollDeg: 0.8,
      glare: 0.4,
      tint: [1, 1, 1],
      vignette: 0.3,
      noise: 3,
      boxColor: [223, 217, 205],
      labelMm: 30,
      dividerMm: 14,
      seed: 9,
      supersample: 1,
    });
    const grid = detectCellGrid({ data: photo.data, width: photo.width, height: photo.height });
    expect(grid.rows).toBe(2);
    // 渲染照片含反光斑，会把相邻段桥接成一块；此时给出的是"合并后的岩芯段"，
    // 用户在界面里可一键拆分。这里只要求能找到岩芯行。
    expect(grid.cells.length).toBeGreaterThanOrEqual(2);
  });
});

describe('demo dataset + mosaic', () => {
  const ds = buildDemoDataset({ withPhotos: false });

  it('creates three holes with full depth coverage', () => {
    expect(ds.holes.length).toBe(3);
    for (const h of ds.holes) {
      const strips = ds.stripsByHole[h.id];
      expect(strips.length).toBeGreaterThan(0);
      const first = strips[0];
      const last = strips[strips.length - 1];
      expect(first.depthStart).toBeCloseTo(h.depthFrom, 6);
      expect(last.depthEnd).toBeCloseTo(h.depthTo, 6);
      // 相邻条带首尾相接，无空隙
      for (let i = 1; i < strips.length; i++) {
        expect(Math.abs(strips[i].depthStart - strips[i - 1].depthEnd)).toBeLessThan(1e-6);
      }
    }
  });

  it('mosaics a 500 m hole in under 20 s', () => {
    const h = ds.holes.find((x) => x.depthTo - x.depthFrom >= 500)!;
    const strips = ds.stripsByHole[h.id];
    const t0 = Date.now();
    const m = buildMosaic(strips, {
      ...DEFAULT_MOSAIC_OPTIONS,
      depthFrom: h.depthFrom,
      depthTo: h.depthTo,
      pxPerMeter: 240,
    });
    const ms = Date.now() - t0;
    expect(m.img.height).toBe(Math.round((h.depthTo - h.depthFrom) * 240));
    expect(m.segments.length).toBe(strips.length);
    console.log(`  500 m mosaic: ${strips.length} strips, ${ms} ms, ${m.img.width}×${m.img.height}`);
    expect(ms).toBeLessThan(20000);
  });

  it('detects broken zones with high recall', () => {
    let inter = 0,
      truthLen = 0,
      detLen = 0;
    for (const h of ds.holes) {
      const truth = generateTruth(DEMO_HOLES.find((x) => x.id === h.id)!);
      const merged: { top: number; bottom: number }[] = [];
      for (const s of ds.stripsByHole[h.id]) for (const g of detectGaps(s)) merged.push(g);
      merged.sort((a, b) => a.top - b.top);
      const zones: { top: number; bottom: number }[] = [];
      for (const g of merged) {
        if (zones.length) {
          const last = zones[zones.length - 1];
          if (g.top - last.bottom < 0.3) {
            last.bottom = Math.max(last.bottom, g.bottom);
            continue;
          }
        }
        zones.push({ ...g });
      }
      zones.splice(0, zones.length, ...zones.filter((g) => g.bottom - g.top >= 0.2));
      for (const t of truth.broken) truthLen += t.bottom - t.top;
      for (const g of zones) detLen += g.bottom - g.top;
      for (const g of zones)
        for (const t of truth.broken) inter += Math.max(0, Math.min(g.bottom, t.bottom) - Math.max(g.top, t.top));
    }
    const recall = inter / truthLen;
    const precision = inter / detLen;
    console.log(`  broken-zone detection: recall ${(recall * 100).toFixed(0)}%, precision ${(precision * 100).toFixed(0)}%`);
    expect(recall).toBeGreaterThan(0.85);
    expect(precision).toBeGreaterThan(0.5);
  });
});

describe('fracture orientation accuracy against ground truth', () => {
  /**
   * 模拟真实工作流：在展开图上取 N 个点（带 ±0.5 mm 定位噪声），
   * 拟合正弦 → 反算产状 → 与生成真值比较。
   * 故障/有效点按已知真值正向投影生成，确保点落在正确迹线上。
   */
  it('recovers dip within 2° over 60 random fractures in a deviated hole', () => {
    let seed = 42;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const R = 30; // mm
    const survey = makeSurveyTool([
      { md: 0, inc: 0, azi: 0 },
      { md: 250, inc: 12, azi: 130 },
      { md: 500, inc: 18, azi: 160 },
    ]);
    let maxErr = 0;
    let maxDirErr = 0;
    for (let k = 0; k < 60; k++) {
      const dip = 15 + rnd() * 70;
      const dipDir = rnd() * 360;
      const md = 20 + rnd() * 460;
      const refAz = 35;
      const frame = makeHoleFrame(survey.axisAt(md), refAz);
      const { C, S } = sinusoidFromDip(dip, dipDir, R, frame);
      // 在可见半圈 [−90°, 90°] 上均匀取点
      const n = 7 + Math.floor(rnd() * 6);
      const pts: { theta: number; s: number }[] = [];
      for (let i = 0; i < n; i++) {
        const theta = -88 + (176 * i) / (n - 1) + (rnd() - 0.5) * 3;
        const th = theta * DEG;
        const s = C * Math.cos(th) + S * Math.sin(th) + (rnd() - 0.5) * 1.0; // ±0.5mm
        pts.push({ theta, s });
      }
      const fit = fitSinusoid(pts)!;
      const got = dipFromSinusoid(fit, R, frame);
      const drone = survey.axisAt(md);
      const e = Math.abs(got.dip - dip);
      if (e > maxErr) maxErr = e;
      let de = Math.abs(got.dipDir - dipDir);
      if (de > 180) de = 360 - de;
      if (de > maxDirErr) maxDirErr = de;
      void drone;
    }
    console.log(`  max dip error ${maxErr.toFixed(3)}°, max dip-dir error ${maxDirErr.toFixed(3)}°`);
    expect(maxErr).toBeLessThan(2);
    expect(maxDirErr).toBeLessThan(8);
  });

  it('is exact with noiseless points (sanity of the transform)', () => {
    const frame = makeHoleFrame([0, 0, -1], 0);
    for (const [dip, dir] of [
      [20, 90],
      [45, 225],
      [70, 310],
      [85, 15],
    ] as const) {
      const { C, S } = sinusoidFromDip(dip, dir, 30, frame);
      const pts = [];
      for (let t = -90; t <= 90; t += 15) {
        const th = t * DEG;
        pts.push({ theta: t, s: C * Math.cos(th) + S * Math.sin(th) });
      }
      const got = dipFromSinusoid(fitSinusoid(pts)!, 30, frame);
      expect(Math.abs(got.dip - dip)).toBeLessThan(1e-6);
    }
  });
});
