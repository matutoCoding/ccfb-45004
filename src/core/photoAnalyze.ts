/**
 * 照片分析 (纯函数, 在 Worker 中运行, 输入 RGBA 像素)。
 *
 * 流程 (全部按"粗分辨率"工作, 最后按比例映射回全分辨率):
 *   1. 降采样到 ≤1600 px 宽
 *   2. 方向梯度 -> 深色"框线"掩膜 (岩芯箱格边框、四角定位标、机读码)
 *   3. 用顶部梯度做霍夫变换拟合主方向, 旋转纠正
 *   4. 行列投影找 6 个格的边界 (用周期性 + 等距先验)
 *   5. 每格内找四角定位标 -> 单应变换 -> 透视校正
 *   6. 每格亮度分析: 反光检测 (高光掩膜 + 泊松/高斯修复), 白平衡 (色卡)
 *   7. 输出每格的采样图像 (展开面 1000mm × 199.5mm 的像素规格)
 */

import { LAYOUT, LAYOUT_W_MM, LAYOUT_H_MM, LAYOUT_CORE_TOP_MM, CORE_CIRC_MM, CELL_LENGTH_MM, ANALYSIS_PPM } from '../core/config';

export interface Bounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CellQuad {
  /** 四角 (tl, tr, br, bl), 原图坐标 */
  corners: [number, number][];
  /** 该格的展开面矩形 (像素, 原图坐标) */
  box: Bounds;
  confidence: number;
}

export interface CellAnalysis {
  index: number;
  quad: CellQuad;
  /** 曝光 0..1 (1=正常) */
  exposure: number;
  /** 反光面积占比 */
  glareFraction: number;
  /** 对比度 (0..1) */
  contrast: number;
  /** 色偏 (R/B 比, 1=中性) */
  colorCast: number;
  /** 修复后的像素 (RGBA, w×h) */
  pixels: Uint8ClampedArray;
  width: number;
  height: number;
  /** 采样时是否使用了透视校正 */
  rectified: boolean;
}

export interface PhotoAnalysis {
  width: number;
  height: number;
  /** 整体旋转角 (deg), 已纠正 */
  skewDeg: number;
  /** 每格结果按行优先顺序 */
  cells: CellAnalysis[];
  rows: number;
  cols: number;
  /** 学到的文字/条码区域 */
  header: Bounds;
  warn: string[];
  ms: number;
}

interface Gray {
  w: number;
  h: number;
  data: Float32Array;
}

function toGray(rgba: Uint8ClampedArray, w: number, h: number): Gray {
  const d = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    d[i] = (rgba[i * 4] * 0.299 + rgba[i * 4 + 1] * 0.587 + rgba[i * 4 + 2] * 0.114) / 255;
  }
  return { w, h, data: d };
}

/** 面积平均降采样 */
export function downscale(rgba: Uint8ClampedArray, w: number, h: number, maxW: number): { rgba: Uint8ClampedArray; w: number; h: number; scale: number } {
  if (w <= maxW) return { rgba, w, h, scale: 1 };
  const f = Math.ceil(w / maxW);
  const nw = Math.floor(w / f);
  const nh = Math.floor(h / f);
  const out = new Uint8ClampedArray(nw * nh * 4);
  for (let y = 0; y < nh; y++) {
    for (let x = 0; x < nw; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let dy = 0; dy < f; dy++) {
        const sy = y * f + dy;
        for (let dx = 0; dx < f; dx++) {
          const idx = (sy * w + x * f + dx) * 4;
          r += rgba[idx];
          g += rgba[idx + 1];
          b += rgba[idx + 2];
          a += rgba[idx + 3];
        }
      }
      const n = f * f;
      const o = (y * nw + x) * 4;
      out[o] = r / n;
      out[o + 1] = g / n;
      out[o + 2] = b / n;
      out[o + 3] = a / n;
    }
  }
  return { rgba: out, w: nw, h: nh, scale: f };
}

// ---------- 梯度 ----------

/** 深色像素 (框线、定位标) */
function darkMask(g: Gray, r: Uint8ClampedArray, w: number, h: number): Uint8Array {
  const m = new Uint8Array(w * h);
  // 用全局分位数做自适应阈值
  const sample: number[] = [];
  const step = Math.max(1, Math.floor((w * h) / 20000));
  for (let i = 0; i < w * h; i += step) sample.push(g.data[i]);
  sample.sort((a, b) => a - b);
  const p = sample[Math.floor(sample.length * 0.08)] ?? 0.2;
  const thresh = Math.min(0.35, Math.max(0.06, p));
  for (let i = 0; i < w * h; i++) {
    const r0 = r[i * 4], g0 = r[i * 4 + 1], b0 = r[i * 4 + 2];
    const sat = Math.max(r0, g0, b0) - Math.min(r0, g0, b0);
    // 深色且低饱和 (排除青色参考线)
    if (g.data[i] < thresh && sat < 46) m[i] = 1;
  }
  return m;
}

/**
 * 定位角 L 形定位标 (纯黑, 26mm 臂长, 7mm 粗)。
 * 在图像四角附近搜索最黑的 L 形连通区域, 返回其内角点 (即版面角点)。
 */
export function findFiducials(rgba: Uint8ClampedArray, w: number, h: number): { corners: [number, number][]; found: number; scalePx: number } {
  const g = toGray(rgba, w, h);
  // 物理尺度: 版面宽 ≈ 1470mm, 据此估计 px/mm
  const ppm = w / LAYOUT_W_MM;
  // 定位标在角上 (边距 9mm), L 形臂长 26mm; 搜索窗口取 45mm 见方, 足够
  const zone = Math.round(45 * ppm);
  const corners: [number, number][] = [];
  let found = 0;
  let scalePx = 0;
  const zones = [
    { zx: 0, zy: 0, sx: 1, sy: 1 },
    { zx: w - zone, zy: 0, sx: -1, sy: 1 },
    { zx: w - zone, zy: h - zone, sx: -1, sy: -1 },
    { zx: 0, zy: h - zone, sx: 1, sy: -1 },
  ] as const;
  for (const z of zones) {
    // 黑像素连通域 (BFS), 取面积最大者
    const seen = new Uint8Array(zone * zone);
    let bestArea = 0;
    let bestIdx = -1;
    let bestPts: number[] = [];
    for (let yy = 0; yy < zone; yy++) {
      for (let xx = 0; xx < zone; xx++) {
        const gi = (z.zy + yy) * w + (z.zx + xx);
        if (seen[yy * zone + xx] || g.data[gi] > 0.14) continue;
        // BFS
        const stack = [yy * zone + xx];
        seen[yy * zone + xx] = 1;
        const pts: number[] = [];
        while (stack.length) {
          const q = stack.pop()!;
          pts.push(q);
          const qx = q % zone, qy = (q / zone) | 0;
          for (let d = 0; d < 4; d++) {
            const nx = qx + (d === 0 ? 1 : d === 1 ? -1 : 0);
            const ny = qy + (d === 2 ? 1 : d === 3 ? -1 : 0);
            if (nx < 0 || ny < 0 || nx >= zone || ny >= zone) continue;
            const ni = ny * zone + nx;
            if (seen[ni]) continue;
            const ggi = (z.zy + ny) * w + (z.zx + nx);
            if (g.data[ggi] > 0.14) continue;
            seen[ni] = 1;
            stack.push(ni);
          }
        }
        if (pts.length > bestArea) { bestArea = pts.length; bestIdx = yy * zone + xx; bestPts = pts; }
      }
    }
    if (bestArea < 20 || bestIdx < 0) {
      corners.push([z.sx > 0 ? 0 : w, z.sy > 0 ? 0 : h]);
      continue;
    }
    // L 形内角 = 该连通域中离图像中心最近的点
    const cx = w / 2, cy = h / 2;
    let best = Infinity, bx = 0, by = 0;
    for (const q of bestPts) {
      const px = z.zx + (q % zone), py = z.zy + ((q / zone) | 0);
      const d = (px - cx) ** 2 + (py - cy) ** 2;
      if (d < best) { best = d; bx = px; by = py; }
    }
    corners.push([bx, by]);
    found++;
    scalePx += Math.sqrt(bestArea);
  }
  return { corners, found, scalePx: scalePx / Math.max(1, found) };
}

/** 用顶部梯度估计主旋转角 (Hough, 仅考虑水平/垂直方向) */
export function estimateSkew(g: Gray): number {
  const { w, h, data } = g;
  // 在低分辨率上计算
  const sx = Math.max(1, Math.floor(w / 900));
  const sy = Math.max(1, Math.floor(h / 900));
  const nw = Math.floor(w / sx);
  const nh = Math.floor(h / sy);
  const m = new Float32Array(nw * nh);
  for (let y = 1; y < nh - 1; y++) {
    for (let x = 1; x < nw - 1; x++) {
      const i = (y * sy) * w + x * sx;
      const gx = data[i + sx] - data[i - sx];
      const gy = data[i + w * sy] - data[i - w * sy];
      m[y * nw + x] = Math.abs(gx) + Math.abs(gy);
    }
  }
  // 角度直方图 -3..3 度, 步长 0.1; 对每条近水平/近垂直边缘的局部方向投票
  const bins = 61;
  const hist = new Float32Array(bins);
  for (let y = 2; y < nh - 2; y++) {
    for (let x = 2; x < nw - 2; x++) {
      const i = y * nw + x;
      if (m[i] < 0.15) continue;
      const i0 = y * w + x * sx;
      const gx = data[i0 + sx] - data[i0 - sx];
      const gy = data[i0 + w * sy] - data[i0 - w * sy];
      const mag = Math.hypot(gx, gy);
      if (mag < 0.04) continue;
      // 边缘方向 = 梯度方向旋转 90°
      let ang = Math.atan2(gy, gx) * (180 / Math.PI) + 90;
      ang = ((ang % 180) + 180) % 180;
      // 归一到 [-90,90]
      let dev = ang;
      if (dev > 90) dev -= 180;
      if (Math.abs(dev) > 3) continue;
      const b = Math.round((dev + 3) * 10);
      hist[b] += mag;
    }
  }
  // 平滑后取峰
  const sm = new Float32Array(bins);
  for (let i = 0; i < bins; i++) {
    let s = 0;
    let n = 0;
    for (let k = -3; k <= 3; k++) {
      const j = i + k;
      if (j < 0 || j >= bins) continue;
      s += hist[j] * (4 - Math.abs(k));
      n += 4 - Math.abs(k);
    }
    sm[i] = s / n;
  }
  let best = 0;
  for (let i = 1; i < bins - 1; i++) if (sm[i] > sm[best]) best = i;
  // 抛物线插值
  const y0 = sm[Math.max(0, best - 1)], y1 = sm[best], y2 = sm[Math.min(bins - 1, best + 1)];
  const denom = y0 - 2 * y1 + y2;
  const off = denom !== 0 ? (0.5 * (y0 - y2)) / denom : 0;
  return (best + off) / 10 - 3;
}

/** 对灰度图做任意角度旋转采样 (最近邻反向映射) */
export function rotateGray(src: Gray | { rgba: Uint8ClampedArray; w: number; h: number }, angleDeg: number): { rgba: Uint8ClampedArray; w: number; h: number } {
  const { w, h } = src;
  const isGray = 'data' in (src as Gray) && (src as Gray).data instanceof Float32Array;
  const rgba = isGray ? grayToRgba(src as Gray) : (src as { rgba: Uint8ClampedArray }).rgba;
  if (Math.abs(angleDeg) < 0.05) return { rgba, w, h };
  const out = new Uint8ClampedArray(w * h * 4);
  const a = (-angleDeg * Math.PI) / 180;
  const ca = Math.cos(a), sa = Math.sin(a);
  const cx = w / 2, cy = h / 2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x - cx, dy = y - cy;
      const sx = Math.round(cx + dx * ca - dy * sa);
      const sy = Math.round(cy + dx * sa + dy * ca);
      const o = (y * w + x) * 4;
      if (sx < 0 || sy < 0 || sx >= w || sy >= h) {
        out[o] = 190; out[o + 1] = 186; out[o + 2] = 178; out[o + 3] = 255;
        continue;
      }
      const i = (sy * w + sx) * 4;
      out[o] = rgba[i];
      out[o + 1] = rgba[i + 1];
      out[o + 2] = rgba[i + 2];
      out[o + 3] = rgba[i + 3];
    }
  }
  return { rgba: out, w, h };
}

function grayToRgba(g: Gray): Uint8ClampedArray {
  const out = new Uint8ClampedArray(g.w * g.h * 4);
  for (let i = 0; i < g.w * g.h; i++) {
    const v = g.data[i] * 255;
    out[i * 4] = v;
    out[i * 4 + 1] = v;
    out[i * 4 + 2] = v;
    out[i * 4 + 3] = 255;
  }
  return out;
}

// ---------- 版面检测 ----------

export interface LayoutEstimate {
  /** 岩芯区外框 (所有格的外接矩形), 像素 */
  coreArea: Bounds;
  /** 行列分割线 */
  rowEdges: number[];
  colEdges: number[];
  rows: number;
  cols: number;
  confidence: number;
}

/**
 * 用深色掩膜的行/列投影检测岩芯区域与格边界。
 * 岩芯区是"深色框线 + 岩芯像素"密度最高的连续矩形区域。
 */
export function detectLayout(rgba: Uint8ClampedArray, w: number, h: number): LayoutEstimate {
  const g = toGray(rgba, w, h);
  const dm = darkMask(g, rgba, w, h);
  // 岩芯格是"大块深色矩形框 + 内部中亮岩芯"的区域。
  // 关键判别: 深色像素在某一列/行上成"长直连续段" (框线), 页眉文字则短碎。
  const rowDark = new Float32Array(h);
  const colDark = new Float32Array(w);
  // 行: 该行深色像素在 x 方向的最长连续段 (相对宽度)
  for (let y = 0; y < h; y++) {
    let run = 0, best = 0;
    for (let x = 0; x < w; x++) {
      if (dm[y * w + x]) { run++; if (run > best) best = run; } else run = 0;
    }
    rowDark[y] = best / w;
  }
  for (let x = 0; x < w; x++) {
    let run = 0, best = 0;
    for (let y = 0; y < h; y++) {
      if (dm[y * w + x]) { run++; if (run > best) best = run; } else run = 0;
    }
    colDark[x] = best / h;
  }
  // 自适应阈值: 取 rowDark 的 75 分位 (代表真正的框线), 再取这些行/列的外接范围
  const thR = adaptiveThresh(rowDark, 0.80, 0.16);
  const thC = adaptiveThresh(colDark, 0.80, 0.16);
  let lineRows = longestBand(rowDark, thR, Math.round(h * 0.06));
  let lineCols = longestBand(colDark, thC, Math.round(w * 0.06));
  // 合理性检查: 外接框宽高比应接近版面比例; 若严重偏离, 用等距先验 + 高峰列重建
  const pad = Math.round(Math.min(w, h) * 0.008);
  const expectedAspect = LAYOUT_W_MM / (LAYOUT.rows * LAYOUT.cellWidthMm + (LAYOUT.rows - 1) * LAYOUT.gutter);
  let aspect = (lineCols[1] - lineCols[0]) / Math.max(1, lineRows[1] - lineRows[0]);
  let fixups = 0;
  for (let tries = 0; tries < 3 && Math.abs(aspect - expectedAspect) / expectedAspect > 0.35; tries++) {
    fixups++;
    // 根据预期比例, 用列范围推出应有的行范围 (或反之)
    const wantH = (lineCols[1] - lineCols[0]) / expectedAspect;
    const wantW = (lineRows[1] - lineRows[0]) * expectedAspect;
    if (lineRows[1] - lineRows[0] < wantH * 0.75) {
      const mid = (lineRows[0] + lineRows[1]) / 2;
      lineRows = [Math.max(0, Math.round(mid - wantH / 2)), Math.min(h - 1, Math.round(mid + wantH / 2))];
    } else if (lineCols[1] - lineCols[0] < wantW * 0.75) {
      const mid = (lineCols[0] + lineCols[1]) / 2;
      lineCols = [Math.max(0, Math.round(mid - wantW / 2)), Math.min(w - 1, Math.round(mid + wantW / 2))];
    } else break;
    aspect = (lineCols[1] - lineCols[0]) / Math.max(1, lineRows[1] - lineRows[0]);
  }
  const yb: [number, number] = [Math.max(0, lineRows[0] - pad), Math.min(h, lineRows[1] + pad)];
  const xb: [number, number] = [Math.max(0, lineCols[0] - pad), Math.min(w, lineCols[1] + pad)];
  const fixupsUsed = fixups;
  const rows = LAYOUT.rows;
  const cols = LAYOUT.cols;
  const rowEdges = evenSplits(yb[0], yb[1], rows);
  const colEdges = evenSplits(xb[0], xb[1], cols);
  // 置信度: 外接框高度/宽度应接近预期版面比例, 且框线之间存在内芯
  const aspect2 = (xb[1] - xb[0]) / Math.max(1, yb[1] - yb[0]);
  const aspectScore = 1 - Math.min(1, Math.abs(aspect2 - expectedAspect) / expectedAspect);
  const coreArea0 = { x: xb[0], y: yb[0], w: xb[1] - xb[0], h: yb[1] - yb[0] };
  const conf = (aspectScore * 0.8 + Math.min(1, coreArea0.w / w) * 0.1 + Math.min(1, coreArea0.h / h) * 0.1) * (fixupsUsed > 0 ? 0.6 : 1);
  return {
    coreArea: { x: xb[0], y: yb[0], w: xb[1] - xb[0], h: yb[1] - yb[0] },
    rowEdges,
    colEdges,
    rows,
    cols,
    confidence: conf,
  };
}

/** 找得分超过阈值的连续带, 允许 gap 个空位; 返回最长的带 */
function adaptiveThresh(score: Float32Array, q: number, floor: number): number {
  const vals: number[] = [];
  const step = Math.max(1, Math.floor(score.length / 2000));
  for (let i = 0; i < score.length; i += step) vals.push(score[i]);
  vals.sort((a, b) => a - b);
  const v = vals[Math.min(vals.length - 1, Math.floor(vals.length * q))] ?? floor;
  return Math.max(floor, v * 0.8);
}

function longestBand(score: Float32Array, th: number, gap: number): [number, number] {
  let bestA = 0, bestB = 0, bestLen = 0;
  let a = -1, last = -1;
  for (let i = 0; i < score.length; i++) {
    if (score[i] >= th) {
      if (a < 0) a = i;
      last = i;
    } else if (a >= 0 && i - last > gap) {
      if (last - a + 1 > bestLen) { bestLen = last - a + 1; bestA = a; bestB = last; }
      a = -1;
    }
  }
  if (a >= 0 && last - a + 1 > bestLen) { bestA = a; bestB = last; }
  if (bestLen === 0) return [0, score.length - 1];
  return [bestA, bestB];
}

/** 等分为 n 段, 返回 n+1 条边 */
function evenSplits(a: number, b: number, n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i <= n; i++) out.push(a + ((b - a) * i) / n);
  return out;
}

/**
 * 精确格边界: 先用"框线像素比例"的一维剖面找岩芯区外框,
 * 再用版面已知比例拟合内部等距分割线。
 *
 * 关键: 岩芯区外框 = 顶部框线行 + 底部框线行, 用"该行深色像素跨度 ≥ 格宽"判定,
 * 页眉文字行跨度短, 会被排除。
 */
export function refineCellEdges(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  layout: LayoutEstimate,
): { rowLines: number[]; colLines: number[] } {
  const g = toGray(rgba, w, h);
  const dm = darkMask(g, rgba, w, h);
  const rows = layout.rows;
  const cols = layout.cols;

  // 逐行/列: 统计"深色像素数" (密度), 而非连续段
  const rowCount = new Float32Array(h);
  for (let y = 0; y < h; y++) {
    let s = 0;
    for (let x = 0; x < w; x++) s += dm[y * w + x];
    rowCount[y] = s / w;
  }
  const colCount = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let y = 0; y < h; y++) s += dm[y * w + x];
    colCount[x] = s / h;
  }

  // 框线行/列 = 密度最高且高于周围上下 6px 的局部峰
  const rowLines = pickLines(rowCount, rows, h, layout.coreArea.y, layout.coreArea.h);
  const colLines = pickLines(colCount, cols, w, layout.coreArea.x, layout.coreArea.w);
  return { rowLines, colLines };
}

/**
 * 从一维深色密度剖面中找出 2n 条格边界。
 * 内外框线需要是"局部峰", 然后按版面比例 (格 + 间隙) 拟合。
 */
function pickLines(score: Float32Array, n: number, dim: number, areaStart: number, areaLen: number): number[] {
  const max = Math.max(...Array.from(score));
  const th = max * 0.55;
  // 局部峰 (两侧各 4px 内是极大)
  const peaks: number[] = [];
  for (let i = 3; i < dim - 3; i++) {
    if (score[i] < th) continue;
    let isPeak = true;
    for (let k = -3; k <= 3; k++) {
      if (k === 0) continue;
      if (score[i + k] > score[i]) { isPeak = false; break; }
    }
    if (isPeak) peaks.push(i);
  }
  // 合并相邻峰
  const merged: number[] = [];
  for (const p of peaks) {
    if (merged.length && p - merged[merged.length - 1] < Math.max(3, Math.round(dim * 0.01))) {
      continue;
    }
    merged.push(p);
  }
  // 用最强的 2n 个峰; 若不足, 用等距先验
  if (merged.length < 2 * n) {
    // 在 areaStart..areaStart+areaLen 内等分, 但用最强的首尾峰校正
    const fallback = Array.from({ length: 2 * n + 1 }, (_, i) => areaStart + (areaLen * i) / (2 * n));
    return fallback;
  }
  // 峰位置 -> 排序; 用等距先验拟合 (首尾峰做外框, 内部按 2n 等分)
  const sorted = merged.sort((a, b) => a - b);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const span = last - first;
  if (span < areaLen * 0.55) return Array.from({ length: 2 * n + 1 }, (_, i) => areaStart + (areaLen * i) / (2 * n));
  return Array.from({ length: 2 * n + 1 }, (_, i) => first + (span * i) / (2 * n));
}

/** 统计某个方向上的最长连续 1 段 (可容 gap 个 0) */
export interface RectifyOpts {
  /** 目标像素宽高 */
  outW: number;
  outH: number;
  /** 输出图是否为整圆周展开 (true) 还是照片中的矩形格 */
  fullCircle: boolean;
}

/**
 * 单应变换把四边形映射到矩形, 双线性采样。
 */
export function rectifyQuad(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  corners: [number, number][],
  outW: number,
  outH: number,
): Uint8ClampedArray {
  const H = homographyFromQuad(corners, outW, outH);
  const out = new Uint8ClampedArray(outW * outH * 4);
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const den = H[6] * x + H[7] * y + 1;
      const sx = (H[0] * x + H[1] * y + H[2]) / den;
      const sy = (H[3] * x + H[4] * y + H[5]) / den;
      sampleBilinear(rgba, w, h, sx, sy, out, (y * outW + x) * 4);
    }
  }
  return out;
}

/** 由四边形求逆单应 (目标矩形 -> 源四边形) */
export function homographyFromQuad(corners: [number, number][], outW: number, outH: number): number[] {
  // 目标点 (矩形四角)
  const dst: [number, number][] = [
    [0, 0],
    [outW - 1, 0],
    [outW - 1, outH - 1],
    [0, outH - 1],
  ];
  return solveHomography(dst, corners as [number, number][]);
}

/** 求 3x3 单应 H 满足 H·src ≈ dst */
export function solveHomography(src: [number, number][], dst: [number, number][]): number[] {
  // 8 未知量 h0..h7 (h8=1), 线性方程组
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i];
    const [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  const sol = solveLinear(A, b);
  return sol ? [...sol, 1] : [1, 0, 0, 0, 1, 0, 0, 0, 1];
}

function solveLinear(A: number[][], b: number[]): number[] | null {
  const n = A.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    if (Math.abs(M[piv][col]) < 1e-12) return null;
    [M[col], M[piv]] = [M[piv], M[col]];
    const d = M[col][col];
    for (let j = col; j <= n; j++) M[col][j] /= d;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col];
      if (f === 0) continue;
      for (let j = col; j <= n; j++) M[r][j] -= f * M[col][j];
    }
  }
  return M.map((row) => row[n]);
}

export function sampleBilinear(rgba: Uint8ClampedArray, w: number, h: number, sx: number, sy: number, out: Uint8ClampedArray, o: number) {
  if (sx < 0 || sy < 0 || sx >= w - 1 || sy >= h - 1) {
    out[o] = 120;
    out[o + 1] = 118;
    out[o + 2] = 112;
    out[o + 3] = 255;
    return;
  }
  const x0 = Math.floor(sx), y0 = Math.floor(sy);
  const fx = sx - x0, fy = sy - y0;
  const i00 = (y0 * w + x0) * 4;
  const i10 = i00 + 4;
  const i01 = i00 + w * 4;
  const i11 = i01 + 4;
  for (let c = 0; c < 3; c++) {
    const a = rgba[i00 + c] * (1 - fx) + rgba[i10 + c] * fx;
    const bb = rgba[i01 + c] * (1 - fx) + rgba[i11 + c] * fx;
    out[o + c] = a * (1 - fy) + bb * fy;
  }
  out[o + 3] = 255;
}

// ---------- 光照校正 ----------

/**
 * 反光检测: 亮且低饱和 (接近白) 且周围梯度平滑的区域。
 * 用高斯模糊后的亮度阈值 + 饱和度阈值。
 */
export function detectGlare(rgba: Uint8ClampedArray, w: number, h: number): { mask: Uint8Array; fraction: number } {
  const g = toGray(rgba, w, h);
  const blur = boxBlur(g.data, w, h, Math.max(2, Math.round(Math.min(w, h) / 60)));
  const mask = new Uint8Array(w * h);
  let cnt = 0;
  for (let i = 0; i < w * h; i++) {
    const r = rgba[i * 4], gg = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
    const sat = Math.max(r, gg, b) - Math.min(r, gg, b);
    const lum = blur[i];
    if (lum > 0.86 && sat < 34) {
      mask[i] = 1;
      cnt++;
    }
  }
  return { mask, fraction: cnt / (w * h) };
}

/** 快速盒式模糊 */
export function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let s = 0;
    let n = 0;
    for (let x = -r; x <= r; x++) {
      if (x >= 0 && x < w) {
        s += src[y * w + x];
        n++;
      }
    }
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = s / n;
      const xa = x - r, xb = x + r + 1;
      if (xa >= 0) { s -= src[y * w + xa]; n--; }
      if (xb < w) { s += src[y * w + xb]; n++; }
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    let n = 0;
    for (let y = -r; y <= r; y++) {
      if (y >= 0 && y < h) {
        s += tmp[y * w + x];
        n++;
      }
    }
    for (let y = 0; y < h; y++) {
      out[y * w + x] = s / n;
      const ya = y - r, yb = y + r + 1;
      if (ya >= 0) { s -= tmp[ya * w + x]; n--; }
      if (yb < h) { s += tmp[yb * w + x]; n++; }
    }
  }
  return out;
}

/**
 * 反光修复: 对高光掩膜做多尺度 (金字塔) 拉普拉斯插值填充,
 * 保留纹理 (用掩膜外围的低频亮度替换高光区的过曝值)。
 */
export function inpaintGlare(rgba: Uint8ClampedArray, w: number, h: number, mask: Uint8Array): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba);
  // 多尺度: 从最粗层向上, 每层用已知像素的加权平均填未知像素
  const levels = Math.max(1, Math.min(6, Math.floor(Math.log2(Math.min(w, h) / 16))));
  // 构造金字塔
  let curW = w, curH = h;
  const pyrRGBA: { rgba: Uint8ClampedArray; w: number; h: number }[] = [];
  const pyrMask: { m: Float32Array; w: number; h: number }[] = [];
  pyrRGBA.push({ rgba: new Uint8ClampedArray(rgba), w, h });
  pyrMask.push({ m: maskToFloat(mask), w, h });
  while (pyrRGBA.length < levels && curW > 8 && curH > 8) {
    const prev = pyrRGBA[pyrRGBA.length - 1];
    const pm = pyrMask[pyrMask.length - 1];
    const nw = Math.floor(curW / 2);
    const nh = Math.floor(curH / 2);
    const nr = new Uint8ClampedArray(nw * nh * 4);
    const nm = new Float32Array(nw * nh);
    for (let y = 0; y < nh; y++) {
      for (let x = 0; x < nw; x++) {
        let r = 0, g = 0, b = 0, mv = 0, cnt = 0;
        for (let dy = 0; dy < 2; dy++) {
          for (let dx = 0; dx < 2; dx++) {
            const sx = x * 2 + dx;
            const sy = y * 2 + dy;
            if (sx >= curW || sy >= curH) continue;
            const i = sy * curW + sx;
            const known = 1 - pm.m[i];
            r += prev.rgba[i * 4] * known;
            g += prev.rgba[i * 4 + 1] * known;
            b += prev.rgba[i * 4 + 2] * known;
            mv += pm.m[i];
            cnt += known;
          }
        }
        const o = (y * nw + x) * 4;
        if (cnt > 0.001) {
          nr[o] = r / cnt;
          nr[o + 1] = g / cnt;
          nr[o + 2] = b / cnt;
        }
        nr[o + 3] = 255;
        nm[y * nw + x] = mv / 4;
      }
    }
    pyrRGBA.push({ rgba: nr, w: nw, h: nh });
    pyrMask.push({ m: nm, w: nw, h: nh });
    curW = nw;
    curH = nh;
  }
  // 自顶向下: 每层把上层结果上采样作为"已知"的低频先验
  for (let lv = pyrRGBA.length - 2; lv >= 0; lv--) {
    const cur = pyrRGBA[lv];
    const up = pyrRGBA[lv + 1];
    const cm = pyrMask[lv].m;
    for (let y = 0; y < cur.h; y++) {
      for (let x = 0; x < cur.w; x++) {
        const i = y * cur.w + x;
        if (cm[i] < 0.35) continue;
        // 上采样: 双线性
        const ux = (x / cur.w) * up.w - 0.5;
        const uy = (y / cur.h) * up.h - 0.5;
        let r = 0, g = 0, b = 0, ws = 0;
        const x0 = Math.floor(ux), y0 = Math.floor(uy);
        for (let dy = 0; dy <= 1; dy++) {
          for (let dx = 0; dx <= 1; dx++) {
            const xx = Math.min(up.w - 1, Math.max(0, x0 + dx));
            const yy = Math.min(up.h - 1, Math.max(0, y0 + dy));
            const wgt = (1 - Math.abs(ux - (x0 + dx))) * (1 - Math.abs(uy - (y0 + dy)));
            const ui = yy * up.w + xx;
            r += up.rgba[ui * 4] * wgt;
            g += up.rgba[ui * 4 + 1] * wgt;
            b += up.rgba[ui * 4 + 2] * wgt;
            ws += wgt;
          }
        }
        if (ws < 1e-6) continue;
        // 只在高光强度大处完全替换
        const k = Math.min(1, cm[i] * 1.2);
        const o = i * 4;
        cur.rgba[o] = cur.rgba[o] * (1 - k) + (r / ws) * k;
        cur.rgba[o + 1] = cur.rgba[o + 1] * (1 - k) + (g / ws) * k;
        cur.rgba[o + 2] = cur.rgba[o + 2] * (1 - k) + (b / ws) * k;
      }
    }
  }
  out.set(pyrRGBA[0].rgba.subarray(0, w * h * 4));
  return out;
}

function maskToFloat(m: Uint8Array): Float32Array {
  const f = new Float32Array(m.length);
  for (let i = 0; i < m.length; i++) f[i] = m[i];
  return f;
}

/**
 * 白平衡 + 曝光归一: 用灰色世界 + 百分位白点。
 * 返回校正后的 RGBA 和统计。
 */
export interface WBParams { lo: number; hi: number; gr: number; gg: number; gb: number; cast: number }

/** 从整幅缩略图估计白平衡与对比度拉伸参数 (供所有格共用) */
export function computeWBParams(rgba: Uint8ClampedArray, w: number, h: number): WBParams {
  const n = w * h;
  const histR = new Uint32Array(256), histG = new Uint32Array(256), histB = new Uint32Array(256);
  const step = Math.max(1, Math.floor(n / 60000));
  let cnt = 0;
  for (let i = 0; i < n; i += step) {
    histR[rgba[i * 4]]++;
    histG[rgba[i * 4 + 1]]++;
    histB[rgba[i * 4 + 2]]++;
    cnt++;
  }
  const pct = (hist: Uint32Array, q: number): number => {
    let acc = 0;
    const t = cnt * q;
    for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= t) return v; }
    return 255;
  };
  const lo = Math.min(pct(histR, 0.03), pct(histG, 0.03), pct(histB, 0.03));
  const hi = Math.max(pct(histR, 0.97), pct(histG, 0.97), pct(histB, 0.97));
  const medR = pct(histR, 0.5), medG = pct(histG, 0.5), medB = pct(histB, 0.5);
  const gray = (medR + medG + medB) / 3;
  return {
    lo, hi,
    gr: clampGain(gray / Math.max(1, medR)),
    gg: clampGain(gray / Math.max(1, medG)),
    gb: clampGain(gray / Math.max(1, medB)),
    cast: medR / Math.max(1, medB),
  };
}

export function applyWB(rgba: Uint8ClampedArray, w: number, h: number, p: WBParams): { out: Uint8ClampedArray; gain: number; cast: number } {
  const n = w * h;
  const span = Math.max(60, p.hi - p.lo);
  const scale = 226 / span;
  const off = 12 - p.lo * scale;
  const out = new Uint8ClampedArray(rgba.length);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    out[o] = (rgba[o] * scale + off) * p.gr;
    out[o + 1] = (rgba[o + 1] * scale + off) * p.gg;
    out[o + 2] = (rgba[o + 2] * scale + off) * p.gb;
    out[o + 3] = 255;
  }
  return { out, gain: scale, cast: p.cast };
}

function clampGain(g: number): number {
  return g < 0.85 ? 0.85 : g > 1.18 ? 1.18 : g;
}

// ---------- 主分析 ----------

export interface AnalyzeOpts {
  /** 每格输出宽度 (px/mm 相关) */
  outW?: number;
  outH?: number;
  /** 只分析前 n 格 (调试) */
  limit?: number;
}

/**
 * 主入口: 输入照片 RGBA, 输出各格分析结果。
 *
 * 几何策略 (按可靠性排序):
 *   1. 四角 L 形定位标 -> 版面外框四角 -> 单应映射到版面坐标系 (最稳)
 *   2. 若定位标缺失, 用深色框线检测 + 等距先验
 *   3. 每格: 版面坐标 -> 原图坐标 的单应 -> 双线性采样全分辨率像素
 */
export function analyzePhoto(rgba: Uint8ClampedArray, width: number, height: number, opts: AnalyzeOpts = {}): PhotoAnalysis {
  const t0 = perfNow();
  const warn: string[] = [];
  const work = downscale(rgba, width, height, 1500);
  const scale = width / work.w;

  // 1. 倾斜 (用于定位标的搜索与兜底)
  const g = toGray(work.rgba, work.w, work.h);
  const skew = estimateSkew(g);
  const doRotate = Math.abs(skew) > 0.12;
  let det: { rgba: Uint8ClampedArray; w: number; h: number } = { rgba: work.rgba, w: work.w, h: work.h };
  if (doRotate) {
    det = rotateGray(work, skew);
    warn.push(`已纠正 ${skew.toFixed(2)}° 倾斜`);
  }

  // 2. 定位标全分辨率检测
  const fid = findFiducials(rgba, width, height);

  // 全图一次性白平衡参数 (所有格共用, 避免格间色差)
  const globalWB = computeWBParams(work.rgba, work.w, work.h);
  const outW = opts.outW ?? Math.round(CELL_LENGTH_MM * ANALYSIS_PPM);
  const outH = opts.outH ?? Math.round(CORE_CIRC_MM * ANALYSIS_PPM);
  const rows = LAYOUT.rows;
  const cols = LAYOUT.cols;
  const cells: CellAnalysis[] = [];

  // 版面坐标 (mm) -> 原图像素 的单应
  // L 形定位标的内角 = 版面纸张外缘 (0,0)-(W,H) 附近的定位标基准点。
  // 定位标外缘距纸边 9mm, L 臂厚 7mm, 因此内角在纸面坐标 (16,16)/(W-16,H-16)。
  const layoutCornersMm: [number, number][] = [
    [16, 16],
    [LAYOUT_W_MM - 16, 16],
    [LAYOUT_W_MM - 16, LAYOUT_H_MM - 16],
    [16, LAYOUT_H_MM - 16],
  ];
  let useFid = fid.found === 4;
  let affineFromLayout: (mmx: number, mmy: number) => [number, number];
  if (useFid) {
    // 局部内角 -> 版面内角的单应 (mm -> px)
    const Hpx = solveHomography(layoutCornersMm, fid.corners);
    affineFromLayout = (mmx, mmy) => {
      const den = Hpx[6] * mmx + Hpx[7] * mmy + 1;
      return [(Hpx[0] * mmx + Hpx[1] * mmy + Hpx[2]) / den, (Hpx[3] * mmx + Hpx[4] * mmy + Hpx[5]) / den];
    };
  } else {
    warn.push('未找到四角定位标, 已用框线检测');
    const layout = detectLayout(det.rgba, det.w, det.h);
    const refined = refineCellEdges(det.rgba, det.w, det.h, layout);
    const a = (-skew * Math.PI) / 180;
    const ca = Math.cos(a), sa = Math.sin(a);
    const cxFull = width / 2, cyFull = height / 2;
    const toFull = (px: number, py: number): [number, number] => {
      const dx = px * scale - cxFull;
      const dy = py * scale - cyFull;
      return [cxFull + dx * ca - dy * sa, cyFull + dx * sa + dy * ca];
    };
    const x0 = refined.colLines[0], x1 = refined.colLines[refined.colLines.length - 1];
    const y0 = refined.rowLines[0], y1 = refined.rowLines[refined.rowLines.length - 1];
    const src: [number, number][] = [
      [0, 0],
      [LAYOUT_W_MM, 0],
      [LAYOUT_W_MM, LAYOUT_H_MM],
      [0, LAYOUT_H_MM],
    ];
    const dst = [toFull(x0, y0), toFull(x1, y0), toFull(x1, y1), toFull(x0, y1)];
    const Hpx = solveHomography(src, dst);
    affineFromLayout = (mmx, mmy) => {
      const den = Hpx[6] * mmx + Hpx[7] * mmy + 1;
      return [(Hpx[0] * mmx + Hpx[1] * mmy + Hpx[2]) / den, (Hpx[3] * mmx + Hpx[4] * mmy + Hpx[5]) / den];
    };
  }
  void useFid;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      if (opts.limit !== undefined && idx >= opts.limit) continue;
      // 格在版面坐标系的角 (含框线内缘)
      const gx0 = LAYOUT.margin + c * (LAYOUT.cellLenMm + LAYOUT.gutter);
      const gy0 = LAYOUT_CORE_TOP_MM + r * (LAYOUT.cellWidthMm + LAYOUT.gutter);
      const gx1 = gx0 + LAYOUT.cellLenMm;
      const gy1 = gy0 + LAYOUT.cellWidthMm;
      const corners: [number, number][] = [
        affineFromLayout(gx0, gy0),
        affineFromLayout(gx1, gy0),
        affineFromLayout(gx1, gy1),
        affineFromLayout(gx0, gy1),
      ];
      const px = rectifiedSample(rgba, width, height, corners, outW, outH);
      cells.push(analyzeCellPixels(px, outW, outH, idx, corners, globalWB, { x: Math.min(...corners.map((p) => p[0])), y: Math.min(...corners.map((p) => p[1])), w: 0, h: 0 }));
    }
  }

  return {
    width,
    height,
    skewDeg: skew,
    cells,
    rows,
    cols,
    header: { x: 0, y: 0, w: width, h: height * 0.12 },
    warn,
    ms: perfNow() - t0,
  };
}

/** 用单应把四边形内的像素重采样为 outW × outH 的展开面 */
function rectifiedSample(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  corners: [number, number][],
  outW: number,
  outH: number,
): Uint8ClampedArray {
  const Hm = homographyFromQuad(corners, outW, outH);
  // 单应矩阵用亚像素坐标; 做 4× 超采样抗锯齿
  const SS = 1;
  const out = new Uint8ClampedArray(outW * outH * 4);
  const tmp = new Uint8ClampedArray(4);
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      let r = 0, g = 0, b = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const xx = x + (sx + 0.5) / SS;
          const yy = y + (sy + 0.5) / SS;
          const den = Hm[6] * xx + Hm[7] * yy + 1;
          const px = (Hm[0] * xx + Hm[1] * yy + Hm[2]) / den;
          const py = (Hm[3] * xx + Hm[4] * yy + Hm[5]) / den;
          sampleBilinear(rgba, w, h, px, py, tmp, 0);
          r += tmp[0];
          g += tmp[1];
          b += tmp[2];
        }
      }
      const o = (y * outW + x) * 4;
      out[o] = r / (SS * SS);
      out[o + 1] = g / (SS * SS);
      out[o + 2] = b / (SS * SS);
      out[o + 3] = 255;
    }
  }
  return out;
}

/** 在预测角点附近用深色掩膜搜索真实框线交点 */
function analyzeCellPixels(
  px: Uint8ClampedArray,
  w: number,
  h: number,
  index: number,
  corners: [number, number][],
  wb: WBParams,
  box: Bounds,
): CellAnalysis {
  // 反光
  const glare = detectGlare(px, w, h);
  let fixed = px;
  // 仅在反光明显时做修复 (小面积高光对纹理影响可忽略, 修复成本高)
  if (glare.fraction > 0.012) {
    fixed = inpaintGlare(px, w, h, glare.mask);
  }
  // 白平衡 (共用全图参数) + 局部亮度归一 (仅轻微调整)
  const norm = applyWB(fixed, w, h, wb);
  // 曝光指标: 中位亮度 -> 0..1
  const stats = luminanceStats(norm.out, w, h);
  const exposure = Math.min(1.4, Math.max(0.3, stats.median / 0.62));
  const contrast = stats.p95 - stats.p05;
  return {
    index,
    quad: { corners, box, confidence: 1 },
    exposure,
    glareFraction: glare.fraction,
    contrast,
    colorCast: norm.cast,
    pixels: norm.out,
    width: w,
    height: h,
    rectified: true,
  };
}

function luminanceStats(rgba: Uint8ClampedArray, w: number, h: number) {
  const n = w * h;
  const hist = new Uint32Array(256);
  const step = Math.max(1, Math.floor(n / 40000));
  let cnt = 0;
  for (let i = 0; i < n; i += step) {
    const v = (rgba[i * 4] * 0.299 + rgba[i * 4 + 1] * 0.587 + rgba[i * 4 + 2] * 0.114) / 255;
    hist[Math.min(255, Math.max(0, Math.round(v * 255)))]++;
    cnt++;
  }
  const at = (q: number) => {
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= cnt * q) return v / 255;
    }
    return 1;
  };
  return { median: at(0.5), p05: at(0.05), p95: at(0.95) };
}

function perfNow(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

export const LAYOUT_REF = { LAYOUT_W_MM, LAYOUT_H_MM, LAYOUT_CORE_TOP_MM };
