import { describe, it, expect } from 'vitest';
import { fitSine } from '../src/core/sineFit';
import { attitudeFromSine, makeFrame, holeVector, worldToLocal, sineFromLocalNormal, attitudeToNormal, compareAttitude } from '../src/core/orientation';
import { CORE_RADIUS_MM } from '../src/core/config';

const PPM = 1.25;
const CIRC = 2 * Math.PI * CORE_RADIUS_MM * PPM;

describe('robust sine fitting', () => {
  it('rejects outliers (occluded half of trace)', () => {
    const truth = { dip: 55, dipDir: 130 };
    const f = makeFrame(holeVector(90, 0), 0);
    const nl = worldToLocal(attitudeToNormal(truth), f);
    const { a, b } = sineFromLocalNormal(nl, PPM, CORE_RADIUS_MM);
    const pts = [];
    for (let i = 0; i < 16; i++) {
      const x = (i / 16) * CIRC + 10;
      const t = (x / CIRC) * Math.PI * 2;
      pts.push({ x, y: a * Math.cos(t) + b * Math.sin(t) + 400 });
    }
    // 4 个明显的离群点
    pts[3].y += 120; pts[7].y -= 90; pts[11].y += 140;
    const fit = fitSine(pts, CIRC);
    const est = attitudeFromSine(fit.a, fit.b, f, CORE_RADIUS_MM, PPM);
    expect(compareAttitude(est, truth).dipErr).toBeLessThan(1.5);
    expect(fit.pointsUsed).toBeLessThan(fit.pointsTotal);
  });
});
