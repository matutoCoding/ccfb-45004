/**
 * RQD 与岩性编录。
 * RQD（岩体质量指标）= 长度≥10 cm 的完整岩芯段累计长度 / 该回次(或分段)总长 × 100%。
 * 这里按"钻进回次"（默认 3 m，与箱长一致）统计，并区分缺芯段（不计入完整段）。
 */
import { Strip } from '../core/strip';
import { rowStats } from '../core/strip';

export interface RqdInterval {
  top: number;
  bottom: number;
  /** 0..100 */
  rqd: number;
  /** 完整段总长（m） */
  intact: number;
  /** 缺芯/破碎长度（m） */
  broken: number;
  /** 用于分段的岩芯长度（m） */
  coreLength: number;
}

export interface RqdOptions {
  /** 回次长度 m */
  runLength: number;
  /** 完整段最小长度 m（标准为 0.1） */
  minPiece: number;
  /** 判定破碎的亮度阈值 */
  gapLum: number;
  /** 判定破碎的"浅色占比"阈值 */
  gapFrac: number;
}

export const DEFAULT_RQD: RqdOptions = { runLength: 3, minPiece: 0.1, gapLum: 0.72, gapFrac: 0.12 };

/**
 * 由条带序列计算 RQD。
 * 方法：对每条条带逐行判定"完整 / 破碎"，在行级别累计连续完整段，
 * 把 ≥ minPiece 的完整段计入 intact。
 */
export function computeRqd(strips: Strip[], opts: RqdOptions = DEFAULT_RQD): RqdInterval[] {
  if (strips.length === 0) return [];
  const sorted = [...strips].sort((a, b) => a.depthStart - b.depthStart);
  const dFrom = sorted[0].depthStart;
  const dTo = sorted[sorted.length - 1].depthEnd;
  const runs: RqdInterval[] = [];

  for (let top = dFrom; top < dTo - 1e-6; top += opts.runLength) {
    const bottom = Math.min(dTo, top + opts.runLength);
    let intact = 0;
    let broken = 0;
    let curRun = 0;
    let coreLen = 0;

    for (const s of sorted) {
      const a = Math.max(top, s.depthStart);
      const b = Math.min(bottom, s.depthEnd);
      if (b <= a) continue;
      coreLen += b - a;
      const st = rowStats(s);
      const y0 = Math.max(0, Math.floor((a - s.depthStart) / s.mPerPixel));
      const y1 = Math.min(s.height, Math.ceil((b - s.depthStart) / s.mPerPixel));
      // 每行对应的深度步长
      const step = s.mPerPixel;
      for (let y = y0; y < y1; y++) {
        const isBroken = st.lum[y] > opts.gapLum && st.gap[y] > opts.gapFrac;
        if (isBroken) {
          // 结算当前完整段
          if (curRun >= opts.minPiece) intact += curRun;
          curRun = 0;
          broken += step;
        } else {
          curRun += step;
        }
      }
      // 条带末尾也要结算（防止跨回次误判）—— 但同一回次内条带首尾相接是连续的，
      // 仅当条带本身是"断开"的岩芯（不同箱格）时结算
      if (curRun >= opts.minPiece) intact += curRun;
      curRun = 0;
    }
    const rqd = coreLen > 0 ? Math.min(100, (intact / coreLen) * 100) : 0;
    runs.push({ top: +top.toFixed(3), bottom: +bottom.toFixed(3), rqd: +rqd.toFixed(1), intact: +intact.toFixed(3), broken: +broken.toFixed(3), coreLength: +coreLen.toFixed(3) });
  }
  return runs;
}

/** RQD 分级（Deere） */
export function rqdLabel(v: number): { text: string; color: string } {
  if (v >= 90) return { text: '极好', color: '#5f9e5a' };
  if (v >= 75) return { text: '好', color: '#8ab86a' };
  if (v >= 50) return { text: '中等', color: '#d9b04e' };
  if (v >= 25) return { text: '差', color: '#d98a4e' };
  return { text: '极差', color: '#d9695e' };
}

/** 按岩性分段计算 RQD（用于柱状图） */
export function rqdByLitho(strips: Strip[], segments: { top: number; bottom: number }[]): RqdInterval[] {
  const out: RqdInterval[] = [];
  for (const seg of segments) {
    const sub = strips.filter((s) => s.depthEnd > seg.top && s.depthStart < seg.bottom);
    const r = computeRqd(sub, { ...DEFAULT_RQD, runLength: seg.bottom - seg.top });
    out.push(
      r.length
        ? r[0]
        : { top: seg.top, bottom: seg.bottom, rqd: 0, intact: 0, broken: 0, coreLength: 0 },
    );
  }
  return out;
}
