/**
 * 合成测试数据生成器。
 *
 * 生成"岩芯箱照片"：带相机透视、箱内阴影、反光、色差、噪声与木纹底。
 * 岩芯纹理由真实圆柱面展开而来：裂隙按真实三维平面与圆柱面求交，
 * 因此照片上裂隙迹线的正弦参数与真值严格一致，可作为产状精度基准。
 *
 * 几何约定（与 src/core/orientation.ts 完全一致）
 *   孔轴向下 a，参考线 u，副法向 v：
 *       P(θ, s) = P0 + s·a + R·(cosθ·u + sinθ·v)
 *   平面（倾向 α、倾角 δ）法向向下 n，交线满足  s(θ) = c0 + C·cosθ + S·sinθ
 *   条带只展示可见半圆 θ ∈ [−arc/2, +arc/2]（默认 180°），
 *   在这半圈上正弦仍可唯一确定（cos 偶、sin 奇、常数项）。
 */

import { DEG, Vec3 } from './vec';
import { sinusoidFromDip } from './orientation';

export type RGB = [number, number, number];

export interface BandSpec {
  top: number; // m
  bottom: number; // m
  name: string;
  color: RGB;
}

export interface FractureTruth {
  id: string;
  /** 正弦均值处深度 m */
  depth: number;
  dip: number;
  dipDir: number;
  /** 缝宽 mm */
  aperture: number;
  roughness: number;
  kind: 'open' | 'filled' | 'healed';
  /** 该裂隙的迹线是否被破碎段打断 */
  partial?: boolean;
}

export interface BrokenZoneTruth {
  top: number;
  bottom: number;
  severity: number; // 0..1
}

export interface HoleTruth {
  id: string;
  name: string;
  x: number;
  y: number;
  elevation: number;
  diameter: number; // mm
  refAzimuth: number; // 度
  depthFrom: number;
  depthTo: number;
  bands: BandSpec[];
  fractures: FractureTruth[];
  broken: BrokenZoneTruth[];
  /** 每箱覆盖深度 m */
  boxMeters: number;
  /** 每箱格数：cols × rows，深度按"行优先"排布 */
  cols: number;
  rows: number;
  /** 测量覆盖的半圈角度 */
  arcDeg: number;
}

export interface AxisFrame {
  a: Vec3;
  u: Vec3;
  v: Vec3;
}

export function fract(v: number): number {
  return v - Math.floor(v);
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeValueNoise(seed: number, gridSize: number) {
  const rnd = mulberry32(seed);
  const g = new Float32Array(gridSize * gridSize);
  for (let i = 0; i < g.length; i++) g[i] = rnd();
  const at = (x: number, y: number) => g[(((y % gridSize) + gridSize) % gridSize) * gridSize + (((x % gridSize) + gridSize) % gridSize)];
  const get = (x: number, y: number) => {
    const x0 = Math.floor(x),
      y0 = Math.floor(y);
    const tx = x - x0,
      ty = y - y0;
    const sx = tx * tx * (3 - 2 * tx),
      sy = ty * ty * (3 - 2 * ty);
    const a = at(x0, y0),
      b = at(x0 + 1, y0),
      c = at(x0, y0 + 1),
      d = at(x0 + 1, y0 + 1);
    return a * (1 - sx) * (1 - sy) + b * sx * (1 - sy) + c * (1 - sx) * sy + d * sx * sy;
  };
  const fbm = (x: number, y: number, octaves = 3) => {
    let v = 0,
      amp = 0.5,
      f = 1;
    for (let o = 0; o < octaves; o++) {
      v += amp * get(x * f, y * f);
      amp *= 0.5;
      f *= 2;
    }
    return v;
  };
  return { get, fbm };
}

export interface TextureSpec {
  width: number;
  height: number;
  /** 纹理顶部对应的沿轴深度 mm */
  startMm: number;
  /** 纵向 1 像素对应多少 mm */
  mmPerPixel: number;
  radiusMm: number;
  arcDeg: number;
  bands: BandSpec[];
  fractures: FractureTruth[];
  broken: BrokenZoneTruth[];
  frame: AxisFrame;
  seed: number;
}

export interface CoreTexture {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  /** 纵向每像素对应的沿轴毫米数 */
  mmPerPixel: number;
  /** 纹理顶部对应的沿轴深度 mm */
  startMm: number;
}

const clamp255 = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);

/**
 * 生成展开纹理：横轴 = 圆周角 θ（线性映射到 [−arc/2, arc/2]），
 * 纵轴 = 沿孔轴深度（向下增大）。
 */
export function generateCoreTexture(spec: TextureSpec): CoreTexture {
  const { width: W, height: H, mmPerPixel, startMm, radiusMm, arcDeg } = spec;
  const data = new Uint8ClampedArray(W * H * 4);
  const grain = makeValueNoise(spec.seed ^ 0x1234, 128);
  const blotch = makeValueNoise(spec.seed ^ 0x5678, 64);
  const fine = makeValueNoise(spec.seed ^ 0x9abc, 256);
  const arc = arcDeg * DEG;

  // 噪声场预计算：以 1/3 分辨率求值再双线性采样，视觉等价但快一个量级
  const nw = Math.max(8, Math.ceil(W / 3));
  const nh = Math.max(8, Math.ceil(H / 3));
  const precompute = (fn: (x: number, y: number) => number) => {
    const a = new Float32Array(nw * nh);
    for (let j = 0; j < nh; j++) for (let i = 0; i < nw; i++) a[j * nw + i] = fn(i * 3, j * 3);
    return a;
  };
  // 关键：噪声按"绝对深度"取样（而非纹理内的行号），保证相邻箱在接缝处连续
  const absMm = (j: number) => startMm + j * 3 * mmPerPixel;
  const g1f = precompute((x, j) => grain.fbm(x * 0.09, absMm(j) * 0.09, 3));
  const g2f = precompute((x, j) => blotch.get(x * 0.02, absMm(j) * 0.02));
  const g3f = precompute((x, j) => fine.get(x * 0.9, absMm(j) * 0.9));
  const sampleField = (a: Float32Array, x: number, y: number) => {
    const fx = x / 3,
      fy = y / 3;
    const i0 = Math.min(nw - 1, Math.floor(fx)),
      j0 = Math.min(nh - 1, Math.floor(fy));
    const i1 = Math.min(nw - 1, i0 + 1),
      j1 = Math.min(nh - 1, j0 + 1);
    const tx = fx - i0,
      ty = fy - j0;
    const a00 = a[j0 * nw + i0],
      a10 = a[j0 * nw + i1],
      a01 = a[j1 * nw + i0],
      a11 = a[j1 * nw + i1];
    return (a00 * (1 - tx) + a10 * tx) * (1 - ty) + (a01 * (1 - tx) + a11 * tx) * ty;
  };

  const sinList = spec.fractures.map((f) => {
    const { C, S } = sinusoidFromDip(f.dip, f.dipDir, radiusMm, spec.frame);
    const amp = Math.hypot(C, S);
    return { f, C, S, baseMm: f.depth * 1000, lo: f.depth * 1000 - amp - 12, hi: f.depth * 1000 + amp + 12 };
  });
  // 按迹线的深度范围排序，逐行用滑动窗口取候选，避免每像素遍历全部裂隙
  sinList.sort((a, b) => a.lo - b.lo);
  const sinLo = sinList.map((s) => s.lo);

  const bandAt = (mm: number): BandSpec => {
    const m = mm / 1000;
    for (const b of spec.bands) if (m >= b.top && m < b.bottom) return b;
    if (m < spec.bands[0].top) return spec.bands[0];
    return spec.bands[spec.bands.length - 1];
  };

  let winStart = 0;
  let winEnd = 0;
  for (let y = 0; y < H; y++) {
    const mmAbs = startMm + y * mmPerPixel;
    // 滑动窗口：由于 sinList 按 lo 排序，lo <= mmAbs 的是"已开始"的前缀；
    // 其中 hi < mmAbs 的已经结束，用另一个游标丢弃。
    while (winStart < sinList.length && sinList[winStart].lo <= mmAbs) winStart++;
    // 注意：先推进结束游标再取区间；两个游标各自单调，顺序无关
    while (winEnd < winStart && sinList[winEnd].hi < mmAbs) winEnd++;

    const band = bandAt(mmAbs);
    const arcStep = W > 1 ? arc / (W - 1) : 0;
    for (let x = 0; x < W; x++) {
      const th = -arc / 2 + x * arcStep;
      const cosTh = Math.cos(th);
      const sinTh = Math.sin(th);
      const g1 = sampleField(g1f, x, y);
      const g2 = sampleField(g2f, x, y);
      const g3 = sampleField(g3f, x, y);
      let r = band.color[0] * (0.78 + 0.38 * g1) * (0.86 + 0.28 * g2);
      let g = band.color[1] * (0.78 + 0.38 * g1) * (0.86 + 0.28 * g2);
      let b = band.color[2] * (0.78 + 0.38 * g1) * (0.86 + 0.28 * g2);

      // 颗粒斑点
      if (g3 > 0.93) {
        const s = (g3 - 0.93) * 6;
        r += 55 * s;
        g += 55 * s;
        b += 55 * s;
      } else if (g3 < 0.07) {
        r *= 0.8;
        g *= 0.8;
        b *= 0.8;
      }

      // 缓倾层理细纹（视觉上的"沉积纹层"）
      const bed = Math.sin((y * 0.55 + cosTh * 18 + sinTh * 7) * 0.22);
      const bedK = 1 + 0.05 * bed;
      r *= bedK;
      g *= bedK;
      b *= bedK;

      // 裂隙迹线：缝宽按真实几何 —— 平面穿越圆柱时，缝的法向厚度为 T，
      // 在展开面上沿轴方向的表观宽度为 T / cos(线-轴夹角)（视倾角越大越宽）。
      for (let ai = winEnd; ai < winStart; ai++) {
        const { f, C, S, baseMm } = sinList[ai];
        const traceMm = baseMm + C * cosTh + S * sinTh;
        // 迹线斜率 ds/dθ（mm/rad），用于计算局部加宽
        const slope = -C * sinTh + S * cosTh;
        const tilt = Math.abs(slope) / radiusMm; // tan(与圆周切向的夹角)
        const widen = Math.min(6, 1 / Math.max(0.18, Math.cos(Math.atan(tilt))));
        const rough = (g3 - 0.5) * 2 * f.roughness * 1.6;
        const d = mmAbs - traceMm - rough; // 有符号距离（mm）
        const halfAp = Math.max(1.1, (f.aperture / 2) * widen);
        // 蚀变晕（宽 3~9 mm，明显区别于母岩，真实岩芯上非常显眼）
        const haloW = halfAp * 3.4 + 3.5;
        if (Math.abs(d) < haloW) {
          const halo = 1 - Math.abs(d) / haloW;
          const a = 0.55 * halo;
          r = r * (1 - a) + 196 * a;
          g = g * (1 - a) + 178 * a;
          b = b * (1 - a) + 150 * a;
        }
        if (Math.abs(d) < halfAp) {
          const core = 1 - Math.pow(Math.abs(d) / halfAp, 0.6);
          if (f.kind === 'open') {
            // 张开的暗缝（含阴影），中心极暗
            const k = 0.94 * core;
            r = r * (1 - k) + 10 * k;
            g = g * (1 - k) + 9 * k;
            b = b * (1 - k) + 10 * k;
            if (Math.abs(d) < halfAp * 0.35) {
              r += 26;
              g += 26;
              b += 28;
            }
          } else if (f.kind === 'filled') {
            r = r * (1 - core) + 236 * core;
            g = g * (1 - core) + 232 * core;
            b = b * (1 - core) + 214 * core;
          } else {
            const k = 0.62 * core;
            r = r * (1 - k) + 72 * k;
            g = g * (1 - k) + 68 * k;
            b = b * (1 - k) + 64 * k;
          }
        }
      }

      // 破碎段：蔓延的暗色裂隙网络（高频噪声），真实破碎岩芯的标志
      for (const bz of spec.broken) {
        const topMm = bz.top * 1000,
          botMm = bz.bottom * 1000;
        if (mmAbs < topMm || mmAbs > botMm) continue;
        const rel = Math.abs(mmAbs - (topMm + botMm) / 2) / ((botMm - topMm) / 2);
        const wgt = bz.severity * (1 - 0.45 * Math.min(1, rel));
        const block = g2;
        const dark = 0.62 + 0.38 * block;
        r *= 1 - wgt * (1 - dark) * 0.9;
        g *= 1 - wgt * (1 - dark) * 0.9;
        b *= 1 - wgt * (1 - dark) * 0.9;
        // 碎块裂隙网：明亮的方解石/岩粉充填脉（真实破碎岩芯最显眼的特征），
        // 用高频哈希噪声生成相互连通的脉网，宽度随破碎程度增加。
        const hash = fract(Math.sin(x * 12.9898 + y * 78.233 + bz.top * 3.7) * 43758.5453);
        const n2 = fract(Math.sin(x * 47.13 + y * 21.77 + bz.top) * 1274.1);
        const net = Math.min(Math.abs(hash * 2 - 1), Math.abs(n2 * 2 - 1) * 0.7);
        const veinW = 0.16 * wgt + 0.04;
        if (net < veinW) {
          const k = 0.85;
          r = r * (1 - k) + 224 * k;
          g = g * (1 - k) + 216 * k;
          b = b * (1 - k) + 196 * k;
        } else if (net < veinW * 2.4) {
          // 脉旁蚀变
          const a = 0.35 * (1 - (net - veinW) / (veinW * 1.4));
          r = r * (1 - a) + 150 * a;
          g = g * (1 - a) + 140 * a;
          b = b * (1 - a) + 118 * a;
        }
        // 缺芯（空洞露出箱底）—— 低频成片；破碎越重、越靠段中心，空缺越多
        const gapField = blotch.get(x * 0.006 + 37, (mmAbs - topMm) * 0.06 + 11);
        const core = 1 - Math.min(1, rel);
        const gapProb = 0.04 + 0.22 * bz.severity * core;
        if (gapField < gapProb) {
          r = 234;
          g = 230;
          b = 222;
        }
      }

      const i = (y * W + x) * 4;
      data[i] = clamp255(r);
      data[i + 1] = clamp255(g);
      data[i + 2] = clamp255(b);
      data[i + 3] = 255;
    }
  }
  return { data, width: W, height: H, mmPerPixel, startMm };
}

// ---------------------------------------------------------------------------
// 岩芯箱照片合成
// ---------------------------------------------------------------------------

export interface PhotoSpec {
  width: number;
  height: number;
  cols: number;
  rows: number;
  cellMm: number;
  pxPerMm: number;
  coreDiameter: number;
  perspective: number;
  rollDeg: number;
  glare: number;
  tint: RGB;
  vignette: number;
  noise: number;
  boxColor: RGB;
  labelMm: number;
  dividerMm: number;
  seed: number;
  supersample: number;
}

export const DEFAULT_PHOTO_SPEC: Omit<PhotoSpec, 'width' | 'height'> = {
  cols: 3,
  rows: 2,
  cellMm: 300,
  pxPerMm: 2.4,
  coreDiameter: 60,
  perspective: 0.6,
  rollDeg: 0.9,
  glare: 0.5,
  tint: [1.02, 1.0, 0.97],
  vignette: 0.3,
  noise: 4,
  boxColor: [223, 217, 205],
  labelMm: 34,
  dividerMm: 16,
  seed: 12345,
  supersample: 2,
};

export interface CellMeta {  row: number;
  col: number;
  /** 岩芯内容区（板面坐标，整像素） */
  box: { x: number; y: number; w: number; h: number };
  /** 该格起始深度（沿轴 mm） */
  startMm: number;
}

export interface PhotoResult {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  cells: CellMeta[];
  /** 箱板画布尺寸（源坐标） */
  boardW: number;
  boardH: number;
  /** 相机单应矩阵：板面 → 照片 */
  camera: number[];
}

export function boardMetrics(spec: PhotoSpec) {
  const cellW = Math.round(spec.cellMm * spec.pxPerMm);
  const coreH = Math.round(spec.coreDiameter * spec.pxPerMm);
  const labelH = Math.round(spec.labelMm * spec.pxPerMm);
  const div = Math.round(spec.dividerMm * spec.pxPerMm);
  const boardW = spec.cols * cellW + (spec.cols + 1) * div;
  const boardH = spec.rows * (coreH + labelH) + (spec.rows + 1) * div;
  return { cellW, coreH, labelH, div, boardW, boardH };
}

function project(H: number[], x: number, y: number): [number, number] {
  const d = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / d, (H[3] * x + H[4] * y + H[5]) / d];
}

export function buildCameraTransform(
  canvasW: number,
  canvasH: number,
  photoW: number,
  photoH: number,
  perspective: number,
  rollDeg: number,
): number[] {
  const scale = Math.min(photoW / canvasW, photoH / canvasH) * 0.93;
  const r = rollDeg * DEG;
  const cs = Math.cos(r),
    sn = Math.sin(r);
  const cx = photoW / 2,
    cy = photoH / 2;
  const ox = canvasW / 2,
    oy = canvasH / 2;
  // 源点 (x,y) → 以画布中心为原点、旋转、缩放、平移到照片中心
  const H = [
    cs * scale,
    -sn * scale,
    cx - (cs * ox - sn * oy) * scale,
    sn * scale,
    cs * scale,
    cy - (sn * ox + cs * oy) * scale,
    0,
    0,
    1,
  ];
  // 俯拍透视：越靠上（y 小）越远，略缩小
  H[6] = perspective * 4e-5 * scale;
  H[7] = -perspective * 9e-5 * scale;
  return H;
}

function invert3(H: number[]): number[] {
  const [a, b, c, d, e, f, g, h, i] = H;
  const A = e * i - f * h,
    B = -(d * i - f * g),
    C = d * h - e * g;
  const det = a * A + b * B + c * C;
  const id = 1 / det;
  return [
    A * id,
    -(b * i - c * h) * id,
    (b * f - c * e) * id,
    B * id,
    (a * i - c * g) * id,
    -(a * f - c * d) * id,
    C * id,
    -(a * h - b * g) * id,
    (a * e - b * d) * id,
  ];
}

/**
 * 生成一张岩芯箱照片。
 * @param texture 覆盖该箱深度范围的展开纹理（横向=θ，纵向=沿轴 mm，1px=pxPerMm）
 * @param textureStartMm 纹理顶部对应的沿轴深度（mm）
 * @param firstCellMm 本箱第一格的起始深度（mm）
 */
export function renderCoreBoxPhoto(
  texture: CoreTexture,
  textureStartMm: number,
  firstCellMm: number,
  spec: PhotoSpec,
  extraLabel?: { holeName: string; boxNo: number },
): PhotoResult {
  const { cellW, coreH, labelH, div, boardW, boardH } = boardMetrics(spec);
  const rnd = mulberry32(spec.seed);
  const board = new Uint8ClampedArray(boardW * boardH * 4);

  // 木箱底色
  const wood = makeValueNoise(spec.seed ^ 0x777, 128);
  for (let y = 0; y < boardH; y++) {
    for (let x = 0; x < boardW; x++) {
      const grain = wood.fbm(x * 0.02, y * 0.9, 3);
      const shade = 0.8 + 0.34 * grain;
      const i = (y * boardW + x) * 4;
      board[i] = clamp255(spec.boxColor[0] * shade);
      board[i + 1] = clamp255(spec.boxColor[1] * shade);
      board[i + 2] = clamp255(spec.boxColor[2] * shade);
      board[i + 3] = 255;
    }
  }

  const cells: CellMeta[] = [];

  for (let r = 0; r < spec.rows; r++) {
    for (let c = 0; c < spec.cols; c++) {
      const cellX = div + c * (cellW + div);
      const cellY = div + r * (coreH + labelH + div);
      const startMm = firstCellMm + (r * spec.cols + c) * spec.cellMm;

      // 岩芯内容：横向 = 沿轴深度，纵向 = 圆柱可见半圈的投影 p = R·sinθ。
      // 这是真实的圆柱透视投影（接近正射俯拍）：靠近剪影处被强烈压缩。
      for (let py = 0; py < coreH; py++) {
        const p = (py / (coreH - 1)) * 2 - 1; // -1..1（投影位置 / R）
        const theta = Math.asin(Math.max(-1, Math.min(1, p))); // -90°..90°
        const shade = 0.72 + 0.28 * Math.cos(theta); // 边缘背光
        const tx = Math.round(((theta + Math.PI / 2) / Math.PI) * (texture.width - 1));
        for (let px = 0; px < cellW; px++) {
          const depthMm = startMm + (px / (cellW - 1)) * spec.cellMm;
          const ty = Math.round((depthMm - texture.startMm) / texture.mmPerPixel);
          const bi = ((cellY + py) * boardW + (cellX + px)) * 4;
          if (ty < 0 || ty >= texture.height) {
            board[bi] = 238;
            board[bi + 1] = 234;
            board[bi + 2] = 228;
            continue;
          }
          const ti = (ty * texture.width + tx) * 4;
          const segTint = 0.97 + (0.06 * (((r * spec.cols + c) * 37) % 11)) / 11;
          board[bi] = clamp255(texture.data[ti] * shade * segTint);
          board[bi + 1] = clamp255(texture.data[ti + 1] * shade * segTint);
          board[bi + 2] = clamp255(texture.data[ti + 2] * shade * segTint);
        }
      }
      // 岩芯两端断面阴影
      // 岩芯上下边缘（沿圆周方向）略暗，端面不画硬边（真实岩芯端面与相邻段贴合）
      for (let py = 0; py < coreH; py++) {
        const v = py / (coreH - 1);
        const edge = 1 - 0.35 * Math.pow(Math.min(v, 1 - v) * 2, 6);
        if (edge < 0.999) {
          for (let px = 0; px < cellW; px++) {
            const bi = ((cellY + py) * boardW + (cellX + px)) * 4;
            board[bi] *= edge;
            board[bi + 1] *= edge;
            board[bi + 2] *= edge;
          }
        }
      }

      // 标签条（浅色）+ 深度文字
      const labelY = cellY + coreH;
      for (let y = labelY; y < labelY + labelH; y++)
        for (let x = cellX; x < cellX + cellW; x++) {
          const bi = (y * boardW + x) * 4;
          const g = 232 + Math.round(rnd() * 6);
          board[bi] = g;
          board[bi + 1] = g - 1;
          board[bi + 2] = g - 6;
        }
      const textScale = Math.max(1, Math.round((labelH / 26) * 10) / 10);
      drawText(board, boardW, boardH, cellX + 6, labelY + Math.round(labelH * 0.18), `${(startMm / 1000).toFixed(1)}m`, textScale);

      cells.push({ row: r, col: c, box: { x: cellX, y: cellY, w: cellW, h: coreH }, startMm });
    }
    // 行首箱号
  }

  // 箱号标签
  if (extraLabel && labelH > 10) {
    const labelY = div + spec.rows * (coreH + labelH + div) - labelH;
    drawText(board, boardW, boardH, div + 4, labelY + Math.round(labelH * 0.2), `${extraLabel.holeName} #${extraLabel.boxNo}`, Math.max(1, labelH / 34));
  }

  // 相机：反投影采样
  const H = buildCameraTransform(boardW, boardH, spec.width, spec.height, spec.perspective, spec.rollDeg);
  const Hinv = invert3(H);
  const out = new Uint8ClampedArray(spec.width * spec.height * 4);
  const noise = mulberry32(spec.seed ^ 0xabc);
  const glares = Array.from({ length: 3 }, () => ({
    x: spec.width * (0.12 + 0.76 * noise()),
    y: spec.height * (0.12 + 0.76 * noise()),
    r: Math.min(spec.width, spec.height) * (0.05 + 0.09 * noise()),
    s: 0.55 + 0.45 * noise(),
  }));

  const acc = [0, 0, 0];
  const sampleBoard = (x: number, y: number, o: number[]) => {
    if (x < 0 || y < 0 || x > boardW - 1 || y > boardH - 1) {
      o[0] = 249;
      o[1] = 248;
      o[2] = 245;
      return;
    }
    const x0 = Math.floor(x),
      y0 = Math.floor(y);
    const x1 = Math.min(x0 + 1, boardW - 1),
      y1 = Math.min(y0 + 1, boardH - 1);
    const fx = x - x0,
      fy = y - y0;
    const i00 = (y0 * boardW + x0) * 4,
      i10 = (y0 * boardW + x1) * 4,
      i01 = (y1 * boardW + x0) * 4,
      i11 = (y1 * boardW + x1) * 4;
    const w00 = (1 - fx) * (1 - fy),
      w10 = fx * (1 - fy),
      w01 = (1 - fx) * fy,
      w11 = fx * fy;
    for (let c = 0; c < 3; c++) o[c] = board[i00 + c] * w00 + board[i10 + c] * w10 + board[i01 + c] * w01 + board[i11 + c] * w11;
  };

  const SS = spec.supersample;
  for (let py = 0; py < spec.height; py++) {
    for (let px = 0; px < spec.width; px++) {
      let r = 0,
        g = 0,
        b = 0;
      for (let sy = 0; sy < SS; sy++)
        for (let sx = 0; sx < SS; sx++) {
          const dx = px + (sx + 0.5) / SS,
            dy = py + (sy + 0.5) / SS;
          const d = Hinv[6] * dx + Hinv[7] * dy + Hinv[8];
          sampleBoard((Hinv[0] * dx + Hinv[1] * dy + Hinv[2]) / d, (Hinv[3] * dx + Hinv[4] * dy + Hinv[5]) / d, acc);
          r += acc[0];
          g += acc[1];
          b += acc[2];
        }
      const k = 1 / (SS * SS);
      r *= k;
      g *= k;
      b *= k;
      for (const gl of glares) {
        const dd = (px - gl.x) ** 2 + (py - gl.y) ** 2;
        const rr = gl.r * 2.2;
        if (dd < rr * rr) {
          const f = Math.exp(-dd / (2 * (gl.r * 0.55) ** 2)) * spec.glare * gl.s;
          r = r * (1 - f) + 253 * f;
          g = g * (1 - f) + 253 * f;
          b = b * (1 - f) + 251 * f;
        }
      }
      const vx = (px / spec.width - 0.5) * 2,
        vy = (py / spec.height - 0.5) * 2;
      const vig = 1 - spec.vignette * 0.45 * (vx * vx + vy * vy);
      r = r * vig * spec.tint[0];
      g = g * vig * spec.tint[1];
      b = b * vig * spec.tint[2];
      const n = (noise() - 0.5) * spec.noise;
      const i = (py * spec.width + px) * 4;
      out[i] = clamp255(r + n);
      out[i + 1] = clamp255(g + n);
      out[i + 2] = clamp255(b + n);
      out[i + 3] = 255;
    }
  }

  return { data: out, width: spec.width, height: spec.height, cells, boardW, boardH, camera: H };
}

// ---------------------------------------------------------------------------
// 5x7 点阵字体
// ---------------------------------------------------------------------------
const FONT5x7: Record<string, string[]> = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  '3': ['11111', '00010', '00100', '00010', '00001', '10001', '01110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  m: ['00000', '00000', '11011', '10101', '10101', '10101', '10101'],
  '#': ['01010', '01010', '11111', '01010', '11111', '01010', '01010'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  '1-': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
};

export function drawText(
  img: Uint8ClampedArray,
  w: number,
  h: number,
  x: number,
  y: number,
  text: string,
  scale: number,
  color: [number, number, number] = [38, 38, 44],
): void {
  const step = Math.max(1, scale);
  let cx = x;
  for (const ch of text) {
    const glyph = FONT5x7[ch] ?? FONT5x7[' '];
    for (let gy = 0; gy < 7; gy++)
      for (let gx = 0; gx < 5; gx++) {
        if (glyph[gy][gx] !== '1') continue;
        const px0 = Math.round(cx + gx * step);
        const py0 = Math.round(y + gy * step);
        for (let yy = 0; yy < step; yy++)
          for (let xx = 0; xx < step; xx++) {
            const px = px0 + xx,
              py = py0 + yy;
            if (px < 0 || py < 0 || px >= w || py >= h) continue;
            const i = (py * w + px) * 4;
            img[i] = color[0];
            img[i + 1] = color[1];
            img[i + 2] = color[2];
            img[i + 3] = 255;
          }
      }
    cx += 6 * step;
  }
}

export { project };
