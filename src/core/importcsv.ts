/** CSV 导入: 测斜与裂隙。支持中英文表头。 */

import { putValues } from './db';
import type { SurveyRecord } from './types';

export interface ParsedSurvey {
  rows: SurveyRecord[];
  errors: string[];
}

/** 解析测斜 CSV: depth,dip,azimuth[,topAzimuth] */
export function parseSurveyCsv(text: string, boreholeId: string): ParsedSurvey {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('#'));
  if (!lines.length) return { rows: [], errors: ['文件为空'] };
  // 跳过表头
  let start = 0;
  const header = lines[0].toLowerCase();
  if (/depth|深度|dip|倾角/.test(header)) start = 1;
  const rows: SurveyRecord[] = [];
  const errors: string[] = [];
  const cols = lines[0].split(/[,\t;]/).map((c) => c.trim().toLowerCase());
  const find = (...names: string[]) => {
    for (const n of names) {
      const i = cols.indexOf(n);
      if (i >= 0) return i;
    }
    return -1;
  };
  const iDepth = find('depth', '深度', 'md');
  const iDip = find('dip', '倾角', 'inclination', 'incl');
  const iAz = find('azimuth', '方位', '方位角', 'azi');
  const iTop = find('topazimuth', 'top', '参照方位', '母线方位');
  if (iDepth < 0 || iDip < 0 || iAz < 0) {
    return { rows: [], errors: ['缺少必需列: 深度/倾角/方位 (depth, dip, azimuth)'] };
  }
  for (let i = start; i < lines.length; i++) {
    const parts = lines[i].split(/[,\t;]/).map((c) => c.trim());
    const depth = Number(parts[iDepth]);
    const dip = Number(parts[iDip]);
    const azimuth = Number(parts[iAz]);
    if (!Number.isFinite(depth) || !Number.isFinite(dip) || !Number.isFinite(azimuth)) {
      errors.push(`第 ${i + 1} 行无法解析`);
      continue;
    }
    rows.push({
      id: `${boreholeId}-S${Date.now()}-${i}`,
      boreholeId,
      depth,
      dip,
      azimuth: ((azimuth % 360) + 360) % 360,
      topAzimuth: iTop >= 0 && Number.isFinite(Number(parts[iTop])) ? ((Number(parts[iTop]) % 360) + 360) % 360 : ((azimuth + 180) % 360),
    });
  }
  rows.sort((a, b) => a.depth - b.depth);
  return { rows, errors };
}

/** 解析岩芯箱清单 CSV (可选): boxNo,startDepth[,length] */
export function parseBoxCsv(text: string): { boxNo: number; startDepth: number; length: number }[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('#'));
  const out: { boxNo: number; startDepth: number; length: number }[] = [];
  let start = 0;
  if (/box|箱|depth|深度/i.test(lines[0] ?? '')) start = 1;
  for (let i = start; i < lines.length; i++) {
    const [a, b, c] = lines[i].split(/[,\t;]/).map((s) => s.trim());
    const boxNo = Number(a);
    const startDepth = Number(b);
    if (Number.isFinite(boxNo) && Number.isFinite(startDepth)) {
      out.push({ boxNo, startDepth, length: Number.isFinite(Number(c)) ? Number(c) : 6 });
    }
  }
  return out;
}

export async function saveSurvey(rows: SurveyRecord[]) {
  await putValues('survey', rows);
}
