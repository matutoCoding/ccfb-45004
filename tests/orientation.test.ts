import { describe, it, expect } from 'vitest';
import {
  attitudeToNormal,
  normalToAttitude,
  makeFrame,
  frameAtDepth,
  worldToLocal,
  localToWorld,
  sineFromLocalNormal,
  attitudeFromSine,
  apparentDip,
  compareAttitude,
  holeVector,
  acutePlaneAngle,
  type Attitude,
  type SurveyStation,
} from '../src/core/orientation';
import { CORE_RADIUS_MM } from '../src/core/config';
import { fitSine, type Pt } from '../src/core/sineFit';
import { DEG, angleDiffDeg } from '../src/core/math';

describe('attitude <-> normal', () => {
  const cases: Attitude[] = [
    { dip: 0, dipDir: 0 },
    { dip: 45, dipDir: 90 },
    { dip: 67, dipDir: 213 },
    { dip: 89.9, dipDir: 359 },
    { dip: 30, dipDir: 180 },
  ];
  for (const c of cases) {
    it(`roundtrip dip=${c.dip} dir=${c.dipDir}`, () => {
      const back = normalToAttitude(attitudeToNormal(c));
      expect(Math.abs(back.dip - c.dip)).toBeLessThan(1e-9);
      if (c.dip > 1e-6) expect(angleDiffDeg(back.dipDir, c.dipDir)).toBeLessThan(1e-6);
    });
  }
  it('normal sign flip does not change attitude', () => {
    const n = attitudeToNormal({ dip: 55, dipDir: 137 });
    const a = normalToAttitude(n);
    const b = normalToAttitude([-n[0], -n[1], -n[2]]);
    expect(a.dip).toBeCloseTo(b.dip, 12);
    expect(angleDiffDeg(a.dipDir, b.dipDir)).toBeLessThan(1e-9);
  });
});

describe('core frame', () => {
  it('vertical hole: frame is orthonormal', () => {
    const f = makeFrame([0, 0, -1], 30);
    const d = (x: readonly number[], y: readonly number[]) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
    expect(Math.abs(d(f.u, f.v))).toBeLessThan(1e-9);
    expect(Math.abs(d(f.u, f.w))).toBeLessThan(1e-9);
    expect(Math.abs(d(f.v, f.w))).toBeLessThan(1e-9);
  });
  it('inclined hole 65/-... frame orthonormal', () => {
    const f = makeFrame(holeVector(65, 120), 300);
    const d = (x: readonly number[], y: readonly number[]) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
    expect(Math.abs(d(f.u, f.v))).toBeLessThan(1e-9);
    expect(Math.abs(d(f.u, f.v))).toBeLessThan(1e-9);
    expect(Math.abs(d(f.v, f.w))).toBeLessThan(1e-9);
    expect(Math.hypot(...f.v)).toBeCloseTo(1, 9);
    // v 的水平投影应指向 topAzimuth
    const az = ((Math.atan2(f.v[0], f.v[1]) / DEG) + 360) % 360;
    expect(Math.abs(az - 300)).toBeLessThan(1e-6);
  });
  it('worldToLocal/localToWorld roundtrip', () => {
    const f = makeFrame(holeVector(72, 118), 20);
    const n = attitudeToNormal({ dip: 61, dipDir: 240 });
    const back = localToWorld(worldToLocal(n, f), f);
    expect(acutePlaneAngle(back, n)).toBeLessThan(1e-9);
  });
});

describe('sine fit -> attitude (circle exactness)', () => {
  // 在无噪声下, 由产状生成正弦点再拟合回去, 应几乎精确恢复
  function synthPoints(att: Attitude, frameAxisDip: number, frameAxisAz: number, topAz: number, ppm: number, xSpanDeg = 360) {
    const f = makeFrame(holeVector(frameAxisDip, frameAxisAz), topAz);
    const nl = worldToLocal(attitudeToNormal(att), f);
    const { a, b } = sineFromLocalNormal(nl, ppm, CORE_RADIUS_MM);
    const circPx = 2 * Math.PI * CORE_RADIUS_MM * ppm;
    const pts: Pt[] = [];
    const n = 14;
    for (let i = 0; i < n; i++) {
      const frac = i / (n - 1);
      const x = (frac * xSpanDeg / 360) * circPx + 40;
      const t = (x / circPx) * Math.PI * 2;
      pts.push({ x, y: 500 + a * Math.cos(t) + b * Math.sin(t) });
    }
    return { pts, f, circPx };
  }

  const truths: Attitude[] = [
    { dip: 70, dipDir: 45 },
    { dip: 35, dipDir: 200 },
    { dip: 82, dipDir: 310 },
    { dip: 15, dipDir: 120 },
  ];
  for (const truth of truths) {
    it(`recovers dip ${truth.dip}/${truth.dipDir} (vertical hole)`, () => {
      const { pts, f, circPx } = synthPoints(truth, 90, 0, 0, 1.35);
      const fit = fitSine(pts, circPx);
      const est = attitudeFromSine(fit.a, fit.b, f, CORE_RADIUS_MM, 1.35);
      const err = compareAttitude(est, truth);
      expect(err.dipErr).toBeLessThan(0.05);
      expect(err.dipDirErr).toBeLessThan(0.2);
    });
  }
  it('recovers attitude in inclined hole with arbitrary top azimuth', () => {
    const truth = { dip: 58, dipDir: 233 };
    const { pts, f, circPx } = synthPoints(truth, 66, 122, 17, 1.35);
    const fit = fitSine(pts, circPx);
    const est = attitudeFromSine(fit.a, fit.b, f, CORE_RADIUS_MM, 1.35);
    const err = compareAttitude(est, truth);
    expect(err.dipErr).toBeLessThan(0.05);
    expect(err.dipDirErr).toBeLessThan(0.3);
  });
  it('noise robustness: 1.2px noise still within 1 degree', () => {
    const truth = { dip: 64, dipDir: 95 };
    const { pts, f, circPx } = synthPoints(truth, 90, 0, 0, 1.35);
    let seed = 1;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648 - 0.5;
    };
    const noisy = pts.map((p) => ({ x: p.x, y: p.y + rnd() * 2.4 }));
    const fit = fitSine(noisy, circPx);
    const est = attitudeFromSine(fit.a, fit.b, f, CORE_RADIUS_MM, 1.35);
    expect(compareAttitude(est, truth).dipErr).toBeLessThan(1.0);
  });
  it('span < 90 deg flagged as low quality', () => {
    const truth = { dip: 60, dipDir: 60 };
    const { pts, f, circPx } = synthPoints(truth, 90, 0, 0, 1.35, 70);
    const fit = fitSine(pts, circPx);
    expect(fit.spanDeg).toBeLessThan(90);
    expect(fit.quality).toBeLessThan(0.6);
    // 但精确数据下仍应拟合正确
    const est = attitudeFromSine(fit.a, fit.b, f, CORE_RADIUS_MM, 1.35);
    expect(compareAttitude(est, truth).dipErr).toBeLessThan(0.2);
  });
});

describe('survey interpolation', () => {
  const stations: SurveyStation[] = [
    { depth: 0, dip: 80, azimuth: 100, topAzimuth: 280 },
    { depth: 50, dip: 70, azimuth: 110, topAzimuth: 290 },
    { depth: 100, dip: 60, azimuth: 120, topAzimuth: 300 },
  ];
  it('interpolates linearly between stations', () => {
    const f = frameAtDepth(stations, 25);
    expect(f.holeDip).toBeCloseTo(75, 3);
    expect(f.holeAzimuth).toBeCloseTo(105, 2);
    expect(f.topAzimuth).toBeCloseTo(285, 2);
  });
  it('clamps outside range', () => {
    expect(frameAtDepth(stations, -3).holeDip).toBeCloseTo(80, 6);
    expect(frameAtDepth(stations, 200).holeDip).toBeCloseTo(60, 6);
  });
});

describe('apparent dip', () => {
  it('true dip direction gives true dip', () => {
    const att = { dip: 40, dipDir: 70 };
    expect(apparentDip(att, 70)).toBeCloseTo(40, 4);
  });
  it('perpendicular to dip direction gives 0', () => {
    const att = { dip: 40, dipDir: 70 };
    expect(apparentDip(att, 160)).toBeCloseTo(0, 3);
  });
});
