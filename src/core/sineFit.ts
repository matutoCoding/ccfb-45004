/**
 * 展开图正弦曲线拟合。
 *
 * 模型 (像素坐标):  y = a·cosθ + b·sinθ + c,  θ = x / (R·ppm)
 *   x: 沿圆周方向的像素坐标 (0..W, 周期性)
 *   y: 沿孔轴方向的像素坐标
 *   R: 岩芯半径 mm, ppm: 拼接图 px/mm
 *
 * 采用稳健 (Huber 重加权) 最小二乘 + 离群点剔除。
 * 局部法线 ∝ (-a, -b, R·ppm)  —— 见 orientation.ts。
 */

export interface Pt {
  x: number;
  y: number;
}

export interface SineFit {
  a: number;
  b: number;
  c: number;
  rms: number;
  pointsUsed: number;
  pointsTotal: number;
  /** 振幅 (px) */
  amplitude: number;
  /** 相位 (deg) */
  phaseDeg: number;
  /** 点覆盖的圆周角跨度 (deg), 小于 120° 时拟合不稳定 */
  spanDeg: number;
  /** 条件质量 0..1, 受跨度与残差影响 */
  quality: number;
  /** 是否退化: 迹线近乎平行孔轴 */
  degenerate: boolean;
  /** 参与拟合的点 (剔除离群后) */
  used: Pt[];
  residuals: number[];
}

function theta(x: number, circPx: number): number {
  return (x / circPx) * Math.PI * 2;
}

/** 解 3x3 线性方程组 (高斯消元, 带主元) */
function solve3(m: number[][], v: number[]): [number, number, number] | null {
  const M = m.map((row, i) => [...row, v[i]]);
  for (let col = 0; col < 3; col++) {
    let piv = col;
    for (let r = col + 1; r < 3; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    if (Math.abs(M[piv][col]) < 1e-12) return null;
    [M[col], M[piv]] = [M[piv], M[col]];
    const d = M[col][col];
    for (let j = col; j < 4; j++) M[col][j] /= d;
    for (let r = 0; r < 3; r++) {
      if (r === col) continue;
      const f = M[r][col];
      if (f === 0) continue;
      for (let j = col; j < 4; j++) M[r][j] -= f * M[col][j];
    }
  }
  return [M[0][3], M[1][3], M[2][3]];
}

function weightedFit(points: Pt[], weights: number[], circPx: number) {
  let scc = 0, sss = 0, scs = 0, sc = 0, ss = 0, sw = 0;
  let syc = 0, sys = 0, sy = 0;
  for (let i = 0; i < points.length; i++) {
    const w = weights[i];
    if (w === 0) continue;
    const t = theta(points[i].x, circPx);
    const co = Math.cos(t);
    const si = Math.sin(t);
    const y = points[i].y;
    scc += w * co * co;
    sss += w * si * si;
    scs += w * co * si;
    sc += w * co;
    ss += w * si;
    sw += w;
    syc += w * y * co;
    sys += w * y * si;
    sy += w * y;
  }
  const sol = solve3(
    [
      [scc, scs, sc],
      [scs, sss, ss],
      [sc, ss, sw],
    ],
    [syc, sys, sy],
  );
  return sol;
}

/**
 * 拟合正弦。至少 3 点, 建议 4 点以上且圆周跨度 > 90°。
 * @param circPx 一个整圆周对应的像素宽度 = 2πR·ppm
 */
export function fitSine(points: Pt[], circPx: number, opts: { maxIter?: number; rejectSigma?: number } = {}): SineFit {
  const total = points.length;
  const empty: SineFit = {
    a: 0, b: 0, c: 0, rms: 0, pointsUsed: 0, pointsTotal: total,
    amplitude: 0, phaseDeg: 0, spanDeg: 0, quality: 0, degenerate: true, used: [], residuals: [],
  };
  if (total < 3 || circPx <= 0) return empty;

  const iter = opts.maxIter ?? 6;
  const kSigma = opts.rejectSigma ?? 2.2;
  let w = new Array(total).fill(1);
  let sol = weightedFit(points, w, circPx);
  if (!sol) return empty;

  let residuals = new Array(total).fill(0);
  for (let it = 0; it < iter; it++) {
    // 残差
    residuals = points.map((p) => {
      const t = theta(p.x, circPx);
      return p.y - (sol![0] * Math.cos(t) + sol![1] * Math.sin(t) + sol![2]);
    });
    const active = residuals.filter((_, i) => w[i] > 0);
    const med = median(active.map(Math.abs));
    const mad = median(active.map((r) => Math.abs(Math.abs(r) - med))) * 1.4826;
    const sigma = Math.max(0.6, mad); // px; 至少 0.6 px 以免过度剔除
    w = residuals.map((r) => {
      const z = Math.abs(r) / sigma;
      if (z > kSigma * 2) return 0;
      // Huber
      return z <= kSigma ? 1 : kSigma / z;
    });
    if (w.filter((x) => x > 0).length < 3) {
      w = new Array(total).fill(1);
      break;
    }
    const next = weightedFit(points, w, circPx);
    if (!next) break;
    const delta = Math.abs(next[0] - sol[0]) + Math.abs(next[1] - sol[1]) + Math.abs(next[2] - sol[2]);
    sol = next;
    if (delta < 1e-4) break;
  }

  const [a, b, c] = sol;
  residuals = points.map((p) => {
    const t = theta(p.x, circPx);
    return p.y - (a * Math.cos(t) + b * Math.sin(t) + c);
  });
  const used = points.filter((_, i) => w[i] > 0);
  const usedRes = residuals.filter((_, i) => w[i] > 0);
  const rms = Math.sqrt(usedRes.reduce((s, r) => s + r * r, 0) / Math.max(1, usedRes.length));

  // 圆周跨度: 将 θ 排序后找最大空隙
  const thetas = used.map((p) => ((theta(p.x, circPx) * 180) / Math.PI) % 360).sort((x, y) => x - y);
  let spanDeg = 0;
  if (thetas.length >= 2) {
    let maxGap = 0;
    for (let i = 1; i < thetas.length; i++) maxGap = Math.max(maxGap, thetas[i] - thetas[i - 1]);
    maxGap = Math.max(maxGap, thetas[0] + 360 - thetas[thetas.length - 1]);
    spanDeg = 360 - maxGap;
  }

  const amplitude = Math.hypot(a, b);
  const phaseDeg = ((Math.atan2(-b, -a) * 180) / Math.PI + 360) % 360;
  // 若振幅远大于圆周像素, 说明近似平行孔轴
  const degenerate = amplitude > circPx * 2.2;
  // 质量评分: 圆周覆盖是最关键因素 (正弦 3 参数需要 ≥ 半圈才稳定),
  // 残差与点数作为次要修正。覆盖不足 120° 时质量迅速下降。
  const spanScore = Math.min(1, Math.max(0, (spanDeg - 60) / 180));
  const residScore = 1 / (1 + (rms / Math.max(1.5, circPx * 0.006)) ** 2);
  const countScore = Math.min(1, Math.max(0, (used.length - 3) / 5));
  const quality = Math.max(0, Math.min(1, spanScore * 0.65 + residScore * 0.2 + countScore * 0.15)) * (degenerate ? 0.15 : 1);

  return { a, b, c, rms, pointsUsed: used.length, pointsTotal: total, amplitude, phaseDeg, spanDeg, quality, degenerate, used, residuals: usedRes };
}

function median(a: number[]): number {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** 生成正弦多边形采样 (用于绘制) */
export function sampleSine(f: { a: number; b: number; c: number }, circPx: number, n = 240): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const x = (i / n) * circPx;
    const t = theta(x, circPx);
    out.push({ x, y: f.a * Math.cos(t) + f.b * Math.sin(t) + f.c });
  }
  return out;
}

/** 两点式初始化 (点击 2 点时的粗估; 需人工提供振幅) */
export function sineFromApexAndPoint(apex: Pt, p: Pt, circPx: number) {
  const tA = theta(apex.x, circPx);
  const tP = theta(p.x, circPx);
  // y = c + A cos(t - t0); 以 apex 为最低点 t0
  const A = (apex.y - p.y) / (1 - Math.cos(tP - tA) || 1e-9);
  return { a: A * Math.cos(tA), b: A * Math.sin(tA), c: apex.y - A };
}
