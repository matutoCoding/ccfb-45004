/**
 * 条带（strip）：一格岩芯经校正/拉平后的位图。
 *
 * 约定：
 *   - 横向 = 圆周角 θ，默认覆盖 180°（照片中可见半圈）
 *   - 纵向 = 沿孔轴深度，向下增大
 *   - 存为灰度 + 色调索引？不 —— 存 RGBA，便于合成与三维贴图
 *
 * 存储时压缩为 JPEG/PNG Blob；内存中为这个结构。
 */
import { Img } from './image';

export interface Strip {
  cellId: string;
  /** 该条带顶部对应的沿轴深度 m */
  depthStart: number;
  /** 底部深度 m */
  depthEnd: number;
  /** 可见角范围（度） */
  arcDeg: number;
  /** 角度零点（相对基准线的偏移，度） */
  arcOffset: number;
  data: Uint8ClampedArray;
  width: number;
  height: number;
  /** 每像素对应的深度（m） */
  mPerPixel: number;
}

export function stripToImg(s: Strip): Img {
  return { data: s.data, width: s.width, height: s.height };
}

/** 从条带裁剪出 [depthFrom, depthTo] 的行范围 */
export function sliceStrip(s: Strip, depthFrom: number, depthTo: number): { y0: number; y1: number } {
  const y0 = Math.max(0, Math.floor((depthFrom - s.depthStart) / s.mPerPixel));
  const y1 = Math.min(s.height, Math.ceil((depthTo - s.depthStart) / s.mPerPixel));
  return { y0, y1: Math.max(y0 + 1, y1) };
}

/**
 * 一维角向展开：把条带在 [−arc/2, arc/2] 上的可见半圈拉伸成整圆周 [0,360)。
 * 供三维圆柱贴图使用（缺失的背面用边缘对称填充，近似"另一侧岩芯"）。
 */
export function unwrapToFullCircle(s: Strip): Strip {
  const W = s.width;
  const outW = W * 2;
  const out = new Uint8ClampedArray(outW * s.height * 4);
  for (let y = 0; y < s.height; y++) {
    for (let x = 0; x < outW; x++) {
      const t = x / (outW - 1); // 0..1 对应 0..360°
      // 前后两半都用可见半圈映射（对称镜像），保证接缝连续
      const half = t < 0.5 ? t * 2 : (1 - t) * 2;
      const sx = Math.round(half * (W - 1));
      const si = (y * W + sx) * 4;
      const di = (y * outW + x) * 4;
      out[di] = s.data[si];
      out[di + 1] = s.data[si + 1];
      out[di + 2] = s.data[si + 2];
      out[di + 3] = 255;
    }
  }
  return { ...s, data: out, width: outW, arcDeg: 360 };
}

/** 条带质量与缺芯检测：逐行统计暗像素占比、纹理能量 */
export interface RowStats {
  /** 每行平均亮度 0..1 */
  lum: Float32Array;
  /** 每行纹理能量（梯度） */
  energy: Float32Array;
  /** 每行"缺芯/空洞"比例：接近箱底浅色的像素占比 */
  gap: Float32Array;
}

export function rowStats(s: Strip): RowStats {
  const { width: w, height: h } = s;
  const lum = new Float32Array(h);
  const energy = new Float32Array(h);
  const gap = new Float32Array(h);
  for (let y = 0; y < h; y++) {
    let l = 0,
      e = 0,
      gp = 0;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const g = (0.2126 * s.data[i] + 0.7152 * s.data[i + 1] + 0.0722 * s.data[i + 2]) / 255;
      l += g;
      const i2 = (y * w + Math.max(0, x - 1)) * 4;
      const g2 = (0.2126 * s.data[i2] + 0.7152 * s.data[i2 + 1] + 0.0722 * s.data[i2 + 2]) / 255;
      e += Math.abs(g - g2);
      if (g > 0.86) gp++;
    }
    lum[y] = l / w;
    energy[y] = e / w;
    gap[y] = gp / w;
  }
  return { lum, energy, gap };
}

/**
 * 缺芯 / 破碎带识别：亮度高且纹理能量低的连续行。
 * 返回深度区间列表（单位 m）。
 */
export function detectGaps(s: Strip, opts = { lumThr: 0.72, gapFrac: 0.12, minMeters: 0.08, mergeMeters: 0.25 }): { top: number; bottom: number }[] {
  const st = rowStats(s);
  const h = s.height;
  const flag = new Uint8Array(h);
  for (let y = 0; y < h; y++) {
    // 缺芯：整行大部分是浅色箱底。反光虽亮但只占局部，用比例区分。
    flag[y] = st.lum[y] > opts.lumThr && st.gap[y] > opts.gapFrac ? 1 : 0;
  }
  // 平滑：3 行窗口多数表决
  const sm = new Uint8Array(h);
  for (let y = 0; y < h; y++) {
    let c = 0,
      n = 0;
    for (let k = -1; k <= 1; k++) {
      const j = y + k;
      if (j < 0 || j >= h) continue;
      c += flag[j];
      n++;
    }
    sm[y] = c * 2 > n ? 1 : 0;
  }
  // 合并间隔很小的两段
  const mergePx = Math.max(1, Math.round(opts.mergeMeters / s.mPerPixel));
  const raw: { a: number; b: number }[] = [];
  let start = -1;
  for (let y = 0; y <= h; y++) {
    const on = y < h && sm[y] === 1;
    if (on && start < 0) start = y;
    if (!on && start >= 0) {
      if (raw.length && start - raw[raw.length - 1].b <= mergePx) raw[raw.length - 1].b = y;
      else raw.push({ a: start, b: y });
      start = -1;
    }
  }
  return raw
    .map((r) => ({ top: s.depthStart + r.a * s.mPerPixel, bottom: s.depthStart + r.b * s.mPerPixel }))
    .filter((g) => g.bottom - g.top >= opts.minMeters);
}

/** 把条带缩放到目标尺寸（用于展示/拼接统一分辨率） */
export function resizeStrip(s: Strip, w: number, h: number): Strip {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const sy = (y + 0.5) * (s.height / h) - 0.5;
    const y0 = Math.max(0, Math.floor(sy));
    const y1 = Math.min(s.height - 1, y0 + 1);
    const fy = Math.min(1, Math.max(0, sy - y0));
    for (let x = 0; x < w; x++) {
      const sx = (x + 0.5) * (s.width / w) - 0.5;
      const x0 = Math.max(0, Math.floor(sx));
      const x1 = Math.min(s.width - 1, x0 + 1);
      const fx = Math.min(1, Math.max(0, sx - x0));
      for (let c = 0; c < 3; c++) {
        const a = s.data[(y0 * s.width + x0) * 4 + c];
        const b = s.data[(y0 * s.width + x1) * 4 + c];
        const d = s.data[(y1 * s.width + x0) * 4 + c];
        const e = s.data[(y1 * s.width + x1) * 4 + c];
        out[(y * w + x) * 4 + c] = (a * (1 - fx) + b * fx) * (1 - fy) + (d * (1 - fx) + e * fx) * fy;
      }
      out[(y * w + x) * 4 + 3] = 255;
    }
  }
  return { ...s, data: out, width: w, height: h, mPerPixel: (s.depthEnd - s.depthStart) / h };
}
