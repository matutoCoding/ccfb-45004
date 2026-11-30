import { describe, it, expect } from 'vitest';
import { generateBoreholeTruth, TEST_SPECS } from '../src/gen/truth';
import { fitSine } from '../src/core/sineFit';
import { attitudeFromSine, frameAtDepth, compareAttitude, rotateSineToFrame } from '../src/core/orientation';
import { CORE_RADIUS_MM, ANALYSIS_PPM } from '../src/core/config';

const ppm = ANALYSIS_PPM;
const outW = Math.round(1000 * ppm);
const outH = Math.round(Math.PI * 63.5 * ppm);
const circPx = 2 * Math.PI * CORE_RADIUS_MM * ppm;

describe('truth -> strip sine -> attitude (full loop)', () => {
  const truth = generateBoreholeTruth(TEST_SPECS[0]);
  const sample = truth.fractures.filter((f) => f.cellIndex < 24 && !f.degenerate);

  it('recovers every fracture attitude (with roll offset correction)', () => {
    let maxDip = 0;
    let maxDir = 0;
    for (const f of sample) {
      const frame = frameAtDepth(truth.stations, f.depth);
      const s = f.photoSine;
      const pts = [];
      for (let i = 0; i < 160; i++) {
        const theta = (i / 159) * Math.PI * 2;
        const dmm = s.c + s.A * Math.cos(theta) + s.B * Math.sin(theta);
        const xpx = (dmm / 1000) * outW;
        if (xpx <= 0 || xpx >= outW) continue;
        pts.push({ x: (theta / (Math.PI * 2)) * outH, y: xpx });
      }
      if (pts.length < 6) continue;
      const fit = fitSine(pts, circPx);
      const rot = rotateSineToFrame(fit.a, fit.b, f.cellRollOffsetDeg);
      const est = attitudeFromSine(rot.a, rot.b, frame, CORE_RADIUS_MM, ppm);
      const err = compareAttitude(est, f.attitude);
      maxDip = Math.max(maxDip, err.dipErr);
      maxDir = Math.max(maxDir, err.dipDirErr);
    }
    expect(sample.length).toBeGreaterThan(5);
    expect(maxDip).toBeLessThan(1.0);
    expect(maxDir).toBeLessThan(1.0);
  });

  it('without roll correction, offset cells are wrong (guards the convention)', () => {
    const f = sample.find((x) => Math.abs(x.cellRollOffsetDeg) > 45 && x.attitude.dip < 60);
    if (!f) return;
    const frame = frameAtDepth(truth.stations, f.depth);
    const s = f.photoSine;
    const pts = [];
    for (let i = 0; i < 160; i++) {
      const theta = (i / 159) * Math.PI * 2;
      const dmm = s.c + s.A * Math.cos(theta) + s.B * Math.sin(theta);
      const xpx = (dmm / 1000) * outW;
      if (xpx <= 0 || xpx >= outW) continue;
      pts.push({ x: (theta / (Math.PI * 2)) * outH, y: xpx });
    }
    const fit = fitSine(pts, circPx);
    const wrong = attitudeFromSine(fit.a, fit.b, frame, CORE_RADIUS_MM, ppm);
    expect(compareAttitude(wrong, f.attitude).dipDirErr).toBeGreaterThan(20);
  });
});
