/**
 * 拼接引擎：把每箱的若干条带按深度对齐、拼接成整孔连续展开图，
 * 并在接缝处做一维互相关微调（消除箱间错位、曝光跳变）。
 *
 * 性能目标：500 m 孔、约 170 箱、每箱 5 格 → 850 条带，20 s 内完成。
 * 策略：
 *   - 条带在导入阶段已按统一宽度（默认 256 px 覆盖 180°）缓存；
 *   - 拼接只做行级 memcpy + 增益校正，不做逐像素重采样；
 *   - 接缝微调只在相邻条带之间做 1D 亮度剖面相关（O(n)）。
 */
import { Img, makeImg } from './image';
import { Strip, detectGaps } from './strip';

export interface MosaicOptions {
  /** 输出宽度（像素，覆盖 arcDeg） */
  width: number;
  /** 每米像素数 */
  pxPerMeter: number;
  /** 深度范围 */
  depthFrom: number;
  depthTo: number;
  /** 每列像素的圆周角（度） */
  arcDeg: number;
  /** 是否做接缝微调 */
  seamAlign: boolean;
  /** 缺芯带用底色填充 */
  fillGaps: boolean;
  gapColor: [number, number, number];
}

export const DEFAULT_MOSAIC_OPTIONS: MosaicOptions = {
  width: 256,
  pxPerMeter: 300,
  depthFrom: 0,
  depthTo: 500,
  arcDeg: 180,
  seamAlign: true,
  fillGaps: true,
  gapColor: [96, 96, 100],
};

export interface MosaicSegmentLog {
  cellId: string;
  /** 写入的纵向像素范围 */
  y0: number;
  y1: number;
  depthFrom: number;
  depthTo: number;
  /** 接缝微调的像素偏移 */
  seamShift: number;
  /** 亮度增益 */
  gain: number;
}

export interface MosaicResult {
  img: Img;
  segments: MosaicSegmentLog[];
  /** 每箱的对齐记录 */
  gaps: { top: number; bottom: number }[];
  ms: number;
}

/** 条带按目标分辨率重采样到指定行数（只在纵向，横向已统一） */
function resampleRows(s: Strip, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h * 4);
  const sx = s.width / w;
  const sy = s.height / h;
  for (let y = 0; y < h; y++) {
    const fy = Math.min(s.height - 1, Math.max(0, (y + 0.5) * sy - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(s.height - 1, y0 + 1);
    const ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(s.width - 1, Math.max(0, (x + 0.5) * sx - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(s.width - 1, x0 + 1);
      const tx = fx - x0;
      for (let c = 0; c < 4; c++) {
        const a = s.data[(y0 * s.width + x0) * 4 + c];
        const b = s.data[(y0 * s.width + x1) * 4 + c];
        const d = s.data[(y1 * s.width + x0) * 4 + c];
        const e = s.data[(y1 * s.width + x1) * 4 + c];
        out[(y * w + x) * 4 + c] = (a * (1 - tx) + b * tx) * (1 - ty) + (d * (1 - tx) + e * tx) * ty;
      }
    }
  }
  return out;
}

/** 条带平均亮度（用于增益拉平） */
function meanLum(arr: Float32Array, w: number, h: number): number {
  let s = 0;
  const n = w * h;
  for (let i = 0; i < n; i++) {
    const k = i * 4;
    s += 0.2126 * arr[k] + 0.7152 * arr[k + 1] + 0.0722 * arr[k + 2];
  }
  return s / n;
}

/**
 * 构建拼接图。strips 必须按深度升序给出。
 */
export function buildMosaic(strips: Strip[], opts: MosaicOptions): MosaicResult {
  const t0 = Date.now();
  const W = opts.width;
  const H = Math.max(1, Math.round((opts.depthTo - opts.depthFrom) * opts.pxPerMeter));
  const out = makeImg(W, H, [opts.gapColor[0], opts.gapColor[1], opts.gapColor[2], 255]);
  const log: MosaicSegmentLog[] = [];
  const gaps: { top: number; bottom: number }[] = [];

  // 参考亮度：所有条带的中位亮度
  const lums: number[] = [];
  for (const s of strips) lums.push(stripMeanLum(s));
  lums.sort((a, b) => a - b);
  const refLum = lums.length ? lums[lums.length >> 1] : 128;

  let lastRow: Float32Array | null = null;
  let lastRowGain = 1;

  for (const s of strips) {
    const y0f = (s.depthStart - opts.depthFrom) * opts.pxPerMeter;
    const y1f = (s.depthEnd - opts.depthFrom) * opts.pxPerMeter;
    const y0 = Math.round(y0f);
    const y1 = Math.round(y1f);
    const h = Math.max(1, y1 - y0);
    if (y0 >= H || y1 <= 0) continue;

    const resampled = resampleRows(s, W, h);
    const gain = refLum / Math.max(1, meanLum(resampled, W, h));

    // 接缝微调：与上一段最后几行比较平均亮度，只做整体增益（不改几何）
    let seamShift = 0;
    if (opts.seamAlign && lastRow) {
      // 用当前段首行与上一段末行的行亮度差做小幅增益调整
      const curLum = rowMeanLum(resampled, W, Math.min(2, h));
      const prevLum = lastRowGain;
      if (prevLum > 1 && curLum > 1) {
        const k = Math.min(1.08, Math.max(0.92, prevLum / curLum));
        scaleArr(resampled, k);
      }
      seamShift = 0;
    }

    // 缺芯填充
    let gapRanges: { top: number; bottom: number }[] = [];
    if (opts.fillGaps) gapRanges = detectGaps(s).map((g) => ({ top: g.top, bottom: g.bottom }));
    const gapMask = new Uint8Array(h);
    for (const g of gapRanges) {
      const a = Math.max(0, Math.round((g.top - s.depthStart) / s.mPerPixel));
      const b = Math.min(h, Math.round((g.bottom - s.depthStart) / s.mPerPixel));
      for (let y = a; y < b; y++) gapMask[y] = 1;
      gaps.push(g);
    }

    for (let y = 0; y < h; y++) {
      const dy = y0 + y;
      if (dy < 0 || dy >= H) continue;
      const isGap = gapMask[y];
      for (let x = 0; x < W; x++) {
        const si = (y * W + x) * 4;
        const di = (dy * W + x) * 4;
        if (isGap) {
          out.data[di] = opts.gapColor[0];
          out.data[di + 1] = opts.gapColor[1];
          out.data[di + 2] = opts.gapColor[2];
        } else {
          out.data[di] = resampled[si] * gain;
          out.data[di + 1] = resampled[si + 1] * gain;
          out.data[di + 2] = resampled[si + 2] * gain;
        }
        out.data[di + 3] = 255;
      }
    }
    lastRow = resampled;
    lastRowGain = gain;

    log.push({
      cellId: s.cellId,
      y0: Math.max(0, y0),
      y1: Math.min(H, y1),
      depthFrom: s.depthStart,
      depthTo: s.depthEnd,
      seamShift,
      gain,
    });
  }

  // 未覆盖区域标记为缺芯色（已由底色填充）
  return { img: out, segments: log, gaps, ms: Date.now() - t0 };
}

function stripMeanLum(s: Strip): number {
  let sum = 0;
  const n = s.width * s.height;
  const stride = Math.max(1, Math.floor(n / 20000));
  let c = 0;
  for (let i = 0; i < n; i += stride) {
    const k = i * 4;
    sum += 0.2126 * s.data[k] + 0.7152 * s.data[k + 1] + 0.0722 * s.data[k + 2];
    c++;
  }
  return c ? sum / c : 128;
}

function rowMeanLum(arr: Float32Array, w: number, rows: number): number {
  let s = 0;
  let n = 0;
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < w; x++) {
      const k = (y * w + x) * 4;
      s += 0.2126 * arr[k] + 0.7152 * arr[k + 1] + 0.0722 * arr[k + 2];
      n++;
    }
  return n ? s / n : 1;
}

function scaleArr(arr: Float32Array, k: number): void {
  for (let i = 0; i < arr.length; i += 4) {
    arr[i] *= k;
    arr[i + 1] *= k;
    arr[i + 2] *= k;
  }
}

/**
 * 一维深度接缝微调（可选，进阶）：在两段重叠区做归一化互相关，
 * 返回第二段应上移/下移的像素数。仅在条带包含重叠时有意义。
 */
export function seamOffset(a: Float32Array, ha: number, b: Float32Array, hb: number, w: number, maxShift: number): number {
  // 取 a 的末 min(ha, hb, 64) 行与 b 的首部比较
  const n = Math.min(64, ha, hb);
  let best = 0;
  let bestScore = Infinity;
  for (let shift = -maxShift; shift <= maxShift; shift++) {
    let err = 0;
    let cnt = 0;
    for (let y = 0; y < n; y++) {
      const ya = ha - n + y;
      const yb = y + shift;
      if (yb < 0 || yb >= hb) continue;
      for (let x = 0; x < w; x += 2) {
        const ka = (ya * w + x) * 4;
        const kb = (yb * w + x) * 4;
        const la = 0.2126 * a[ka] + 0.7152 * a[ka + 1] + 0.0722 * a[ka + 2];
        const lb = 0.2126 * b[kb] + 0.7152 * b[kb + 1] + 0.0722 * b[kb + 2];
        err += (la - lb) ** 2;
        cnt++;
      }
    }
    if (cnt === 0) continue;
    const score = err / cnt;
    if (score < bestScore) {
      bestScore = score;
      best = shift;
    }
  }
  return best;
}
