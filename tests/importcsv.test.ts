import { describe, it, expect } from 'vitest';
import { parseSurveyCsv, parseBoxCsv } from '../src/core/importcsv';

describe('CSV 导入', () => {
  it('parses English header survey CSV', () => {
    const r = parseSurveyCsv('depth,dip,azimuth,topAzimuth\n0,88,205,25\n30,86.5,206,26', 'b');
    expect(r.rows.length).toBe(2);
    expect(r.rows[0].depth).toBe(0);
    expect(r.rows[1].dip).toBeCloseTo(86.5);
    expect(r.rows[0].topAzimuth).toBe(25);
  });
  it('parses Chinese header survey CSV', () => {
    const r = parseSurveyCsv('深度,倾角,方位\n10,70,90\n20,65,95', 'b');
    expect(r.rows.length).toBe(2);
    expect(r.rows[0].azimuth).toBe(90);
    expect(r.rows[0].topAzimuth).toBe(270); // 默认 azimuth+180
  });
  it('reports missing columns', () => {
    const r = parseSurveyCsv('a,b\n1,2', 'b');
    expect(r.errors.length).toBeGreaterThan(0);
    expect(r.rows.length).toBe(0);
  });
  it('parses box list CSV', () => {
    const r = parseBoxCsv('boxNo,startDepth\n1,0\n2,6\n3,12');
    expect(r.length).toBe(3);
    expect(r[1].startDepth).toBe(6);
  });
});
