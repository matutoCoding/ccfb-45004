import { describe, it, expect } from 'vitest';
import {
  dipFromSinusoid,
  sinusoidFromDip,
  fitSinusoid,
  makeHoleFrame,
  normalFromDip,
  dipFromNormal,
  makeSurveyTool,
} from '../src/core/orientation';
import { DEG } from '../src/core/vec';
import { surveyTrajectory } from '../src/core/trajectory';

const R = 30; // mm 半径

function roundTrip(dip: number, dipDir: number, axisDown: [number, number, number], refAz: number) {
  const frame = makeHoleFrame(axisDown, refAz);
  const { C, S } = sinusoidFromDip(dip, dipDir, R, frame);
  const fit = { c0: 0, C, S, amp: Math.hypot(C, S), phase: 0, rms: 0, n: 3 };
  return dipFromSinusoid(fit, R, frame);
}

describe('orientation math', () => {
  it('normal round trip', () => {
    for (const dip of [5, 30, 60, 89]) {
      for (const dd of [0, 45, 135, 270, 359]) {
        const n = normalFromDip(dip, dd);
        const [x, y, z] = [0, 0, -1]; // unused
        const back = dipFromNormal(n);
        expect(Math.abs(back.dip - dip)).toBeLessThan(1e-9);
        let d = Math.abs(back.dipDir - dd);
        d = Math.min(d, 360 - d);
        expect(d).toBeLessThan(1e-9);
      }
    }
  });

  it('vertical hole round trip', () => {
    for (const dip of [10, 25, 40, 55, 70, 85]) {
      for (const dd of [0, 90, 180, 270, 33, 211]) {
        const back = roundTrip(dip, dd, [0, 0, -1], 0);
        expect(Math.abs(back.dip - dip)).toBeLessThan(1e-8);
        let d = Math.abs(back.dipDir - dd);
        d = Math.min(d, 360 - d);
        expect(d).toBeLessThan(1e-8);
      }
    }
  });

  it('inclined hole round trip (north-deviated)', () => {
    const inc = 20 * DEG;
    const axis: [number, number, number] = [0, Math.sin(inc), -Math.cos(inc)];
    // 注：dip=70/dipDir=0 与该孔轴恰好平行，迹线不存在，属合理拒算
    for (const dip of [15, 45, 60, 88]) {
      for (const dd of [0, 60, 180, 300]) {
        const back = roundTrip(dip, dd, axis, 0);
        expect(Math.abs(back.dip - dip)).toBeLessThan(1e-7);
      }
    }
    expect(() => roundTrip(70, 0, axis, 0)).toThrow();
  });

  it('inclined hole round trip (NE-deviated, rotates reference)', () => {
    const inc = 35 * DEG;
    const azi = 55 * DEG;
    const axis: [number, number, number] = [
      Math.sin(inc) * Math.sin(azi),
      Math.sin(inc) * Math.cos(azi),
      -Math.cos(inc),
    ];
    for (const refAz of [0, 120, 300]) {
      for (const dip of [20, 50, 75]) {
        for (const dd of [10, 100, 200, 350]) {
          const back = roundTrip(dip, dd, axis, refAz);
          expect(Math.abs(back.dip - dip)).toBeLessThan(1e-7);
        }
      }
    }
  });

  it('sinusoid amplitude equals R*tan(apparent) for vertical hole', () => {
    const frame = makeHoleFrame([0, 0, -1], 0);
    for (const dip of [10, 30, 45, 60, 80]) {
      const { amp } = sinusoidFromDip(dip, 37, R, frame);
      // amplitude/R = tan(dip) for vertical hole, any dip direction
      expect(Math.abs(Math.atan2(amp, R) / DEG - dip)).toBeLessThan(1e-6);
    }
  });

  it('fits a sinusoid through sampled points', () => {
    const frame = makeHoleFrame([0, 0, -1], 0);
    const { C, S } = sinusoidFromDip(45, 30, R, frame);
    const pts = [];
    for (let t = 0; t < 360; t += 15) {
      const th = t * DEG;
      pts.push({ theta: t, s: 1200 + C * Math.cos(th) + S * Math.sin(th) + (Math.sin(t) > 0 ? 0.3 : -0.3) });
    }
    const fit = fitSinusoid(pts)!;
    expect(fit).not.toBeNull();
    const dip = dipFromSinusoid(fit, R, frame);
    // 含 ±0.3mm 采样噪声时的拟合精度
    expect(Math.abs(dip.dip - 45)).toBeLessThan(0.2);
  });

  it('survey axis is unit and deviates correctly', () => {
    const tool = makeSurveyTool([
      { md: 0, inc: 0, azi: 0 },
      { md: 500, inc: 20, azi: 45 },
    ]);
    const a = tool.axisAt(500);
    expect(Math.hypot(...a)).toBeCloseTo(1, 9);
    expect(Math.abs(-a[2] - Math.cos(20 * DEG))).toBeLessThan(1e-6);
    const s = tool.stationAt(250);
    expect(s.inc).toBeCloseTo(10, 6);
    expect(s.azi).toBeCloseTo(22.5, 6);
    // wrap-around azimuth interpolation
    const t2 = makeSurveyTool([
      { md: 0, inc: 5, azi: 350 },
      { md: 100, inc: 5, azi: 10 },
    ]);
    expect(t2.stationAt(50).azi).toBeCloseTo(0, 6);
  });
});

describe('trajectory (min curvature)', () => {
  it('TVD increases with depth and matches inclination', () => {
    const t = surveyTrajectory(
      [
        { md: 0, inc: 0, azi: 0 },
        { md: 150, inc: 6.2, azi: 62 },
      ],
      5,
    );
    const end = t[t.length - 1];
    expect(end.tvd).toBeGreaterThan(0);
    expect(end.tvd).toBeLessThanOrEqual(150);
    expect(Math.abs(end.tvd - 150 * Math.cos((3.1 * Math.PI) / 180))).toBeLessThan(0.5);
    expect(end.displacement).toBeGreaterThan(0);
  });
  it('vertical hole has TVD == MD and zero displacement', () => {
    const t = surveyTrajectory(
      [
        { md: 0, inc: 0, azi: 0 },
        { md: 100, inc: 0, azi: 0 },
      ],
      10,
    );
    expect(t[t.length - 1].tvd).toBeCloseTo(100, 3);
    expect(t[t.length - 1].displacement).toBeCloseTo(0, 5);
  });
});
