/**
 * 合成岩芯箱照片渲染器。
 * 可在主线程 (CanvasRenderingContext2D) 或 Worker (OffscreenCanvasRenderingContext2D) 中运行。
 *
 * 版面 (mm): 见 config.LAYOUT。每个"格"是 1 m 岩芯展开面:
 *   photo x = 沿孔轴 (深度), photo y = 圆周 (360° 展开, 周长 ≈ 199.5 mm)
 * 格内深色边框 4 mm, 行列间留 24 mm 间隙, 页眉含文字+机读码, 底部有深度刻度尺。
 */

import {
  LAYOUT,
  LAYOUT_W_MM,
  LAYOUT_H_MM,
  LAYOUT_CORE_TOP_MM,
  CORE_CIRC_MM,
  CORE_RADIUS_MM,
  LAYOUT_CORE_BOTTOM_MM,
  FRAME_BORDER_MM,
  CALIB_CARD,
} from '../core/config';
import type { TruthBox, TruthCell, BoreholeTruth, TruthFracture } from './truth';
import { mulberry32 } from './truth';

export type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface RenderOptions {
  /** px / mm */
  ppm: number;
  /** 随机抖动种子 (jpg 噪声等) */
  seed?: number;
  /** 是否绘制机读码 */
  codes?: boolean;
}

export const TAG_CELL_MM = 5;
export const TAG_COLS = 12;
export const TAG_ROWS = 2;

/** 机读码 24 bit: [borehole 2][boxNo 6][startDepth(dm) 10][checksum 6] */
export function encodeTag(boreholeNo: number, boxNo: number, startDepth: number): number[] {
  const bits: number[] = [];
  const push = (v: number, n: number) => {
    for (let i = n - 1; i >= 0; i--) bits.push((v >> i) & 1);
  };
  push(boreholeNo & 0b11, 2);
  push(boxNo & 0b111111, 6);
  push(Math.round(startDepth * 10) & 0b1111111111, 10);
  let sum = 0;
  for (const b of bits) sum = (sum * 2 + b) % 64;
  push(sum & 0b111111, 6);
  return bits;
}

export function decodeTag(bits: number[], boreholeNo = 0): { boreholeNo: number; boxNo: number; startDepth: number; ok: boolean } {
  if (bits.length < 24) return { boreholeNo: 0, boxNo: 0, startDepth: 0, ok: false };
  const read = (off: number, n: number) => {
    let v = 0;
    for (let i = 0; i < n; i++) v = (v << 1) | (bits[off + i] ? 1 : 0);
    return v;
  };
  const bhn = read(0, 2);
  const boxNo = read(2, 6);
  const sd = read(8, 10);
  let sum = 0;
  for (let i = 0; i < 18; i++) sum = (sum * 2 + (bits[i] ? 1 : 0)) % 64;
  const chk = read(18, 6);
  return {
    boreholeNo: boreholeNo || bhn,
    boxNo,
    startDepth: sd / 10,
    ok: chk === sum && boxNo > 0,
  };
}

// ---------- 噪声 ----------

function makeValueNoise(w: number, h: number, cells: number, seed: number): Float32Array {
  const rnd = mulberry32(seed);
  const gw = Math.max(2, cells);
  const gh = Math.max(2, Math.round((cells * h) / w));
  const grid = new Float32Array(gw * gh);
  for (let i = 0; i < grid.length; i++) grid[i] = rnd();
  // 预计算每列/每行的插值系数与索引, 避免内层取模
  const xIdx0 = new Int32Array(w);
  const xIdx1 = new Int32Array(w);
  const xF = new Float32Array(w);
  const smooth = (t: number) => t * t * (3 - 2 * t);
  for (let x = 0; x < w; x++) {
    const gx = (x / w) * gw;
    const x0 = Math.floor(gx) % gw;
    xIdx0[x] = x0;
    xIdx1[x] = (x0 + 1) % gw;
    xF[x] = smooth(gx - Math.floor(gx));
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const gy = (y / h) * gh;
    const y0 = Math.floor(gy) % gh;
    const y1 = (y0 + 1) % gh;
    const fy = smooth(gy - Math.floor(gy));
    const row0 = y0 * gw;
    const row1 = y1 * gw;
    const base = y * w;
    for (let x = 0; x < w; x++) {
      const fx = xF[x];
      const a = grid[row0 + xIdx0[x]];
      const b = grid[row0 + xIdx1[x]];
      const c = grid[row1 + xIdx0[x]];
      const d = grid[row1 + xIdx1[x]];
      out[base + x] = (a + (b - a) * fx) + ((c + (d - c) * fx) - (a + (b - a) * fx)) * fy;
    }
  }
  return out;
}

function clamp8(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

type LithoStyle = { base: [number, number, number]; speck: number; speckCol: [number, number, number]; band: number; bandCol: [number, number, number]; rock: string };

const LITHO_STYLE: Record<string, LithoStyle> = {
  'γ': { base: [176, 154, 136], speck: 0.16, speckCol: [44, 40, 36], band: 0.06, bandCol: [210, 196, 180], rock: 'granite' },
  'γδ': { base: [158, 146, 132], speck: 0.13, speckCol: [50, 48, 44], band: 0.05, bandCol: [196, 186, 172], rock: 'granite' },
  Sch: { base: [96, 116, 104], speck: 0.08, speckCol: [34, 44, 36], band: 0.34, bandCol: [74, 96, 82], rock: 'schist' },
  Phy: { base: [126, 114, 92], speck: 0.07, speckCol: [42, 38, 30], band: 0.4, bandCol: [96, 86, 68], rock: 'schist' },
  Sk: { base: [148, 132, 92], speck: 0.18, speckCol: [64, 48, 24], band: 0.12, bandCol: [176, 158, 108], rock: 'skarn' },
  Qv: { base: [206, 202, 190], speck: 0.05, speckCol: [120, 118, 112], band: 0.03, bandCol: [232, 230, 224], rock: 'quartz' },
  Br: { base: [124, 104, 88], speck: 0.24, speckCol: [40, 32, 26], band: 0.1, bandCol: [158, 138, 116], rock: 'breccia' },
  Dk: { base: [126, 130, 126], speck: 0.19, speckCol: [36, 40, 40], band: 0.07, bandCol: [166, 170, 166], rock: 'granite' },
};

function makeSurface(w: number, h: number): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(Math.max(1, w), Math.max(1, h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  return c;
}

const rockCache = new Map<string, OffscreenCanvas | HTMLCanvasElement>();

/**
 * 在 rect 中绘制岩石纹理。
 * 用固定 256×64 的纹理块 (缓存在 style+seed), 平铺缩放绘制 —— 
 * 比逐像素生成目标尺寸快 10× 以上, 且颗粒感通过缩放保留。
 */
function paintRock(ctx: Ctx2D, x: number, y: number, w: number, h: number, style: LithoStyle, seed: number) {
  // 生成一块覆盖目标区域、且不与自身明显重复的纹理 (上限 512×256 控制成本)
  const TW = Math.min(512, Math.max(128, Math.round(w * 0.6)));
  const TH = Math.min(256, Math.max(48, Math.round(h * 0.5)));
  const key = `rock:${style.rock}:${TW}x${TH}:${seed}`;
  let tex = rockCache.get(key);
  if (!tex) {
    tex = getRockField(TW, TH, style, seed);
    rockCache.set(key, tex);
  }
  // 拉伸铺满 (平滑缩放, 颗粒感保留; 比平铺 drawImage 更快)
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(tex, x, y, w, h);
  ctx.restore();
}


function getRockField(w: number, h: number, style: (typeof LITHO_STYLE)[string], seed: number) {
  const key = `${style.rock}|${w}x${h}|${seed}|${style.base.join(',')}`;
  const hit = rockCache.get(key);
  if (hit) return hit;
  const canvas = makeSurface(w, h);
  const c = canvas.getContext('2d') as Ctx2D;
  const img = c.createImageData(w, h);
  const d = img.data;
  // 各向异性噪声: 沿轴向 (x) 变化较慢, 沿圆周 (y) 变化较快
  const n1 = makeValueNoise(w, h, 4, seed);
  const n2 = makeValueNoise(w, h, 40, seed + 7);
  const rnd = mulberry32(seed + 31);
  const speck = style.speck;
  const rockAmp = style.rock === 'granite' ? 18 : style.rock === 'breccia' ? 30 : style.rock === 'schist' ? 22 : 14;
  for (let yy = 0; yy < h; yy++) {
    for (let xx = 0; xx < w; xx++) {
      const i = yy * w + xx;
      // 大尺度明暗 (岩芯的不均匀) —— 柔和缓慢
      const lf = (n1[i] - 0.5) * rockAmp * 0.85 + (n2[i] - 0.5) * rockAmp * 0.45;
      let r = style.base[0] + lf;
      let g = style.base[1] + lf;
      let b = style.base[2] + lf * 0.92;
      // 晶体颗粒: 每个像素独立的高频抖动 (岩石的"颗粒感")
      const grain = (rnd() - 0.5) * (rockAmp * 1.5 + 26);
      r += grain;
      g += grain * 0.97;
      b += grain * 0.92;
      // 独立通道微抖 -> 色彩颗粒 (彩色噪点, 更像照片)
      r += (rnd() - 0.5) * 9;
      g += (rnd() - 0.5) * 9;
      b += (rnd() - 0.5) * 9;
      // 暗色矿物 (稀疏, 亚像素大小)
      if (rnd() < speck * 0.055) {
        const t = 0.4 + rnd() * 0.35;
        const v = 40 + rnd() * 26;
        r = r * (1 - t) + v * t;
        g = g * (1 - t) + (v - 2) * t;
        b = b * (1 - t) + (v - 5) * t;
      }
      // 长石/石英亮斑
      if ((style.rock === 'granite' || style.rock === 'skarn') && rnd() < 0.006) {
        const t = 0.55 + rnd() * 0.35;
        r = r * (1 - t) + 234 * t;
        g = g * (1 - t) + 229 * t;
        b = b * (1 - t) + 216 * t;
      }
      // 色彩微扰
      const hue = (n1[i] - 0.5) * 10;
      r += hue;
      g += hue * 0.3;
      b -= hue * 0.45;
      // 湿芯压暗
      const wet = 1 - 0.07 * Math.max(0, n2[i] - 0.5) * 2;
      d[i * 4] = clamp8(r * wet);
      d[i * 4 + 1] = clamp8(g * wet);
      d[i * 4 + 2] = clamp8(b * wet);
      d[i * 4 + 3] = 255;
    }
  }
  c.putImageData(img, 0, 0);
  rockCache.set(key, canvas);
  if (rockCache.size > 40) {
    const first = rockCache.keys().next().value as string;
    rockCache.delete(first);
  }
  return canvas;
}

// ---------- 裂隙绘制 ----------

interface SineMM {
  A: number;
  B: number;
  c: number;
}

/**
 * 在格内绘制一条与圆周展开面相交的平面迹线。
 * photo x = 深度 mm, photo y = 圆周 mm。
 * 对 y (θ) 采样, x = c + A cosθ + B sinθ。
 */
function drawTrace(
  ctx: Ctx2D,
  cellX: number,
  cellY: number,
  cellW: number,
  cellH: number,
  sine: SineMM,
  style: { width: number; color: string; alpha: number; roughness: number; halo?: string; haloW?: number },
  seed: number,
) {
  const circMm = CORE_CIRC_MM;
  const sx = (mm: number) => cellX + (mm / 1000) * cellW;
  const sy = (mm: number) => cellY + (mm / circMm) * cellH;
  // 生成锯齿路径
  const build = (offsetMm: number, jitter: number) => {
    const pts: [number, number][] = [];
    const N = 260;
    const rnd = mulberry32(seed);
    let wob = 0;
    for (let i = 0; i <= N; i++) {
      const t = (i / N) * Math.PI * 2;
      const depth = sine.c + sine.A * Math.cos(t) + sine.B * Math.sin(t) + offsetMm;
      wob += (rnd() - 0.5) * jitter * 0.35;
      wob *= 0.82;
      pts.push([sx(depth + wob), sy((t / (Math.PI * 2)) * circMm)]);
    }
    return pts;
  };
  const stroke = (pts: [number, number][], width: number, color: string, alpha: number) => {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1, width);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.stroke();
    ctx.restore();
  };
  if (style.halo) {
    stroke(build(0.6, style.roughness * 2.2), (style.haloW ?? 5) , style.halo, 0.5);
  }
  // 阴影 (立体感)
  stroke(build(style.width * 0.55, style.roughness), style.width * 1.4, 'rgba(0,0,0,0.55)', 0.5);
  stroke(build(0, style.roughness), style.width, style.color, style.alpha);
  // 张开缝隙高光
  stroke(build(-style.width * 0.25, style.roughness * 0.6), Math.max(0.6, style.width * 0.28), 'rgba(255,255,255,0.32)', 0.45);
}

// ---------- 单个格 ----------

function drawCellContent(ctx: Ctx2D, box: TruthBox, cell: TruthCell, truth: BoreholeTruth, x: number, y: number, w: number, h: number, ppm: number) {
  const rnd = mulberry32(truth.id.length * 977 + cell.globalIndex * 131 + box.boxNo);

  // 背景 (箱底/泡沫衬垫)
  ctx.save();
  ctx.fillStyle = '#2f3134';
  ctx.fillRect(x, y, w, h);
  ctx.restore();

  const style = LITHO_STYLE[cell.lithoCode] ?? LITHO_STYLE['γ'];

  // 岩芯圆柱表面 —— 未破碎连续段按段绘制, 缺芯/破碎分别处理
  const segments: { a: number; b: number; kind: 'solid' | 'rubble' | 'gap' }[] = [];
  const gap = cell.gap;
  const rub = cell.rubble;
  if (gap) {
    const [ga, gb] = gap;
    if (ga > 0.005) segments.push({ a: 0, b: Math.min(1, ga), kind: 'solid' });
    segments.push({ a: ga, b: Math.min(1, gb), kind: 'gap' });
    if (gb < 0.995) segments.push({ a: gb, b: 1, kind: 'solid' });
  } else {
    segments.push({ a: 0, b: 1, kind: 'solid' });
  }

  const px = (mm: number) => x + (mm / 1000) * w;

  for (const seg of segments) {
    const x0 = px(seg.a * 1000);
    const x1 = px(seg.b * 1000);
    if (x1 <= x0) continue;
    if (seg.kind === 'gap') {
      drawGap(ctx, x0, y, x1 - x0, h, px, ppm, rnd);
      continue;
    }
    // 底纹理 (像素级)
    paintRock(ctx, x0, y, x1 - x0, h, style, seedForCell(cell) + Math.round(seg.a * 7919));
    // 岩石结构
    const segDepthMm = cell.topDepth * 1000 + seg.a * 1000;
    drawStructure(ctx, style, x0, y, x1 - x0, h, px, segDepthMm, rnd, ppm);

    if (seg.kind === 'solid' && rub) {
      // 破碎段: 叠加在 solid 上的破碎区域由 rub 段单独绘制
    }
  }

  // 破碎段
  if (rub) {
    const [ra, rb] = rub;
    if (rb > ra) {
      drawRubble(ctx, px(ra * 1000), y, px(rb * 1000) - px(ra * 1000), h, ppm, rnd, style);
    }
  }

  // 圆柱明暗: 上下边缘 (圆周方向) 略暗, 模拟圆筒
  const g = ctx.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, 'rgba(0,0,0,0.30)');
  g.addColorStop(0.12, 'rgba(0,0,0,0.0)');
  g.addColorStop(0.88, 'rgba(0,0,0,0.0)');
  g.addColorStop(1, 'rgba(0,0,0,0.30)');
  ctx.save();
  ctx.globalCompositeOperation = 'multiply';
  ctx.fillStyle = g;
  ctx.fillRect(x, y, w, h);
  ctx.restore();

  // 轴向湿痕 / 擦痕
  ctx.save();
  ctx.globalAlpha = 0.07;
  for (let i = 0; i < 12; i++) {
    const yy = y + rnd() * h;
    ctx.strokeStyle = rnd() > 0.5 ? '#000' : '#fff';
    ctx.lineWidth = 1 + rnd() * 2.5;
    ctx.beginPath();
    ctx.moveTo(x + rnd() * w * 0.3, yy);
    ctx.lineTo(x + w - rnd() * w * 0.3, yy + (rnd() - 0.5) * 4);
    ctx.stroke();
  }
  ctx.restore();

  // 裂隙
  const fracs = truth.fractures.filter((f) => f.cellIndex === cell.globalIndex);
  for (const f of fracs) drawFracture(ctx, x, y, w, h, f, ppm);

  // 定向参考线 (青色, 物理方位 = 格内 rollOffset 处)
  drawReferenceLine(ctx, x, y, w, h, cell.rollOffsetDeg, ppm);
}

function seedForCell(cell: TruthCell): number {
  let h = 2166136261;
  const s = `${cell.globalIndex}:${cell.lithoCode}`;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) % 100000;
}

function drawStructure(
  ctx: Ctx2D,
  style: (typeof LITHO_STYLE)[string],
  x: number,
  y: number,
  w: number,
  h: number,
  px: (mm: number) => number,
  depthMm: number,
  rnd: () => number,
  ppm: number,
) {
  ctx.save();
  if (style.rock === 'schist' || style.rock === 'phyllite') {
    // 片理条带 (细长, 沿轴向少量起伏)
    const bands = 26;
    for (let i = 0; i < bands; i++) {
      const yy = y + (i / bands) * h + rnd() * 3;
      ctx.globalAlpha = style.band * (0.5 + rnd() * 0.8);
      ctx.strokeStyle = `rgb(${style.bandCol[0]},${style.bandCol[1]},${style.bandCol[2]})`;
      ctx.lineWidth = 0.6 + rnd() * 2.2;
      ctx.beginPath();
      const amp = 1 + rnd() * 3;
      const ph = rnd() * 6.28;
      for (let k = 0; k <= 20; k++) {
        const xx = x + (k / 20) * w;
        const yb = yy + Math.sin((k / 20) * 5 + ph) * amp;
        if (k === 0) ctx.moveTo(xx, yb);
        else ctx.lineTo(xx, yb);
      }
      ctx.stroke();
    }
  } else if (style.rock === 'breccia') {
    // 角砾: 不规则多边形
    const n = Math.round((w / ppm) * 0.35);
    for (let i = 0; i < n; i++) {
      const cx = x + rnd() * w;
      const cy = y + rnd() * h;
      const r = (2 + rnd() * 7) * ppm * 0.5;
      ctx.globalAlpha = 0.55;
      ctx.fillStyle = rnd() > 0.5 ? `rgb(${style.bandCol[0]},${style.bandCol[1]},${style.bandCol[2]})` : `rgb(${style.speckCol[0] + 30},${style.speckCol[1] + 26},${style.speckCol[2] + 22})`;
      ctx.beginPath();
      const sides = 4 + Math.floor(rnd() * 3);
      for (let s = 0; s < sides; s++) {
        const a = (s / sides) * Math.PI * 2 + rnd() * 0.6;
        const rr = r * (0.6 + rnd() * 0.7);
        const vx = cx + Math.cos(a) * rr;
        const vy = cy + Math.sin(a) * rr * 0.7;
        if (s === 0) ctx.moveTo(vx, vy);
        else ctx.lineTo(vx, vy);
      }
      ctx.closePath();
      ctx.fill();
      ctx.globalAlpha = 0.35;
      ctx.strokeStyle = '#241f1a';
      ctx.lineWidth = Math.max(0.6, ppm * 0.3);
      ctx.stroke();
    }
  } else if (style.rock === 'skarn') {
    // 斑块状矿物
    for (let i = 0; i < Math.round((w / ppm) * 0.5); i++) {
      const cx = x + rnd() * w;
      const cy = y + rnd() * h;
      const r = (1 + rnd() * 4) * ppm;
      const grd = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      const pick = rnd();
      const col = pick < 0.4 ? '90,72,40' : pick < 0.7 ? '170,150,96' : '60,76,58';
      grd.addColorStop(0, `rgba(${col},0.5)`);
      grd.addColorStop(1, `rgba(${col},0)`);
      ctx.fillStyle = grd;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  // 石英/方解石细脉 (随机小正弦)
  if (style.rock !== 'quartz') {
    const nv = Math.round(w / (80 * ppm) + rnd());
    for (let i = 0; i < nv; i++) {
      const centerMm = rnd() * 1000;
      const A = (2 + rnd() * 9) * ppm * (1000 / (w / ppm));
      const B = (2 + rnd() * 9) * ppm * (1000 / (w / ppm));
      const wid = Math.max(0.8, (0.4 + rnd() * 1.6) * ppm);
      ctx.save();
      ctx.globalAlpha = 0.5;
      ctx.strokeStyle = '#e8e6de';
      ctx.lineWidth = wid;
      ctx.beginPath();
      const aMm = A * (w / ppm / 1000);
      const bMm = B * (w / ppm / 1000);
      for (let k = 0; k <= 60; k++) {
        const t = (k / 60) * Math.PI * 2;
        const xxMm = centerMm + aMm * Math.cos(t) + bMm * Math.sin(t);
        const xxp = px(xxMm);
        const yyp = y + (t / (Math.PI * 2)) * h;
        if (k === 0) ctx.moveTo(xxp, yyp);
        else ctx.lineTo(xxp, yyp);
      }
      ctx.stroke();
      ctx.restore();
    }
  }
  ctx.restore();
  void depthMm;
}

function drawFracture(ctx: Ctx2D, x: number, y: number, w: number, h: number, f: TruthFracture, ppm: number) {
  const sine: SineMM = { A: f.photoSine.A, B: f.photoSine.B, c: f.photoSine.c };
  const seed = Math.round(f.depth * 1000);
  const styleKind = f.kind;
  const widthMm = f.apertureMm;
  if (styleKind === 'broken') {
    drawTrace(ctx, x, y, w, h, sine, { width: widthMm * ppm, color: 'rgba(22,18,15,0.85)', alpha: 0.85, roughness: 2.2, halo: 'rgba(120,86,44,0.35)', haloW: 9 * ppm }, seed);
    // 分支裂隙
    for (let i = 0; i < 3; i++) {
      const rnd = mulberry32(seed + i);
      const sine2: SineMM = { A: sine.A * (0.6 + rnd() * 0.5), B: sine.B * (0.6 + rnd() * 0.5), c: sine.c + (rnd() - 0.5) * 120 };
      drawTrace(ctx, x, y, w, h, sine2, { width: 0.6 * ppm, color: 'rgba(30,26,22,0.6)', alpha: 0.6, roughness: 3.2, halo: 'rgba(110,84,50,0.2)', haloW: 5 * ppm }, seed + 100 + i);
    }
  } else if (styleKind === 'bedding') {
    drawTrace(ctx, x, y, w, h, sine, { width: Math.max(1, widthMm * ppm * 0.8), color: 'rgba(64,56,48,0.55)', alpha: 0.6, roughness: 1.1, halo: 'rgba(150,130,100,0.18)', haloW: 6 * ppm }, seed);
  } else {
    drawTrace(ctx, x, y, w, h, sine, { width: Math.max(1.2, widthMm * ppm), color: 'rgba(26,22,20,0.9)', alpha: 0.9, roughness: 1.6, halo: 'rgba(140,96,50,0.28)', haloW: 7 * ppm }, seed);
  }
}

function drawReferenceLine(ctx: Ctx2D, x: number, y: number, w: number, h: number, rollDeg: number, ppm: number) {
  // 物理参照母线位于 rollOffset 处 (照片 y)
  const yy = y + (rollDeg / 360) * h;
  ctx.save();
  ctx.globalAlpha = 0.9;
  ctx.strokeStyle = '#22d3ee';
  ctx.lineWidth = Math.max(1.5, 1.6 * ppm);
  ctx.beginPath();
  ctx.moveTo(x, yy);
  ctx.lineTo(x + w, yy);
  ctx.stroke();
  // 刻度小箭头
  ctx.globalAlpha = 0.8;
  ctx.lineWidth = Math.max(1, 0.9 * ppm);
  for (let xx = x + 8 * ppm; xx < x + w; xx += 40 * ppm) {
    ctx.beginPath();
    ctx.moveTo(xx, yy - 3 * ppm);
    ctx.lineTo(xx, yy + 3 * ppm);
    ctx.stroke();
  }
  ctx.restore();
}

function drawGap(ctx: Ctx2D, x: number, y: number, w: number, h: number, px: (mm: number) => number, ppm: number, rnd: () => number) {
  // 箱底衬垫
  ctx.save();
  ctx.fillStyle = '#3a3d40';
  ctx.fillRect(x, y, w, h);
  ctx.globalAlpha = 0.5;
  for (let i = 0; i < 40; i++) {
    ctx.fillStyle = rnd() > 0.5 ? '#33363a' : '#45484c';
    ctx.fillRect(x + rnd() * w, y + rnd() * h, 6 * ppm, 2 * ppm);
  }
  ctx.restore();
  // 两端断口
  ctx.save();
  ctx.fillStyle = 'rgba(12,10,8,0.55)';
  ctx.beginPath();
  ctx.moveTo(x, y);
  for (let i = 0; i <= 10; i++) {
    ctx.lineTo(x + (rnd() * 4) * ppm, y + (i / 10) * h);
  }
  ctx.lineTo(x, y + h);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(x + w, y);
  for (let i = 0; i <= 10; i++) {
    ctx.lineTo(x + w - rnd() * 4 * ppm, y + (i / 10) * h);
  }
  ctx.lineTo(x + w, y + h);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  void px;
}

function drawRubble(ctx: Ctx2D, x: number, y: number, w: number, h: number, ppm: number, rnd: () => number, style: (typeof LITHO_STYLE)[string]) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  // 破碎: 深色基质 + 碎块
  ctx.globalAlpha = 0.55;
  ctx.fillStyle = 'rgb(52,45,38)';
  ctx.fillRect(x, y, w, h);
  ctx.globalAlpha = 1;
  const n = Math.max(6, Math.round((w / ppm) * 0.5));
  for (let i = 0; i < n; i++) {
    const cx = x + rnd() * w;
    const cy = y + rnd() * h;
    const r = (1.5 + rnd() * 6) * ppm;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rnd() * Math.PI);
    ctx.globalAlpha = 0.55 + rnd() * 0.35;
    ctx.fillStyle = `rgb(${style.base[0] - 10},${style.base[1] - 10},${style.base[2] - 10})`;
    ctx.beginPath();
    ctx.moveTo(-r, -r * 0.5);
    ctx.lineTo(r * 0.8, -r * 0.7);
    ctx.lineTo(r * 0.9, r * 0.6);
    ctx.lineTo(-r * 0.7, r * 0.8);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(10,8,6,0.7)';
    ctx.lineWidth = Math.max(0.7, 0.5 * ppm);
    ctx.stroke();
    ctx.restore();
  }
  // 泥质擦痕
  ctx.globalAlpha = 0.25;
  for (let i = 0; i < 10; i++) {
    ctx.fillStyle = '#8d7a5f';
    ctx.beginPath();
    ctx.ellipse(x + rnd() * w, y + rnd() * h, (2 + rnd() * 6) * ppm, (1 + rnd() * 2) * ppm, rnd() * 3, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

// ---------- 整箱 ----------

export interface BoxPhotoResult {
  canvas: OffscreenCanvas | HTMLCanvasElement;
  width: number;
  height: number;
}

/**
 * 渲染整箱照片: 6 格 + 页眉 + 刻度尺 + 角点标 + 色卡 + 透视/光照/色偏。
 */
export function renderBoxPhoto(
  truth: BoreholeTruth,
  box: TruthBox,
  opts: RenderOptions,
  makeCanvas: (w: number, h: number) => OffscreenCanvas | HTMLCanvasElement,
): BoxPhotoResult {
  const ppm = opts.ppm;
  const W = Math.round(LAYOUT_W_MM * ppm);
  const H = Math.round(LAYOUT_H_MM * ppm);
  const canvas = makeCanvas(W, H);
  const ctx = canvas.getContext('2d') as Ctx2D;
  const rnd = mulberry32(box.boxNo * 7919 + truth.stations.length * 13 + (opts.seed ?? 0));

  // 纸张/台面
  ctx.fillStyle = '#d9d5cc';
  ctx.fillRect(0, 0, W, H);
  // 纸张纹理
  ctx.save();
  ctx.globalAlpha = 0.06;
  for (let i = 0; i < 2600; i++) {
    ctx.fillStyle = rnd() > 0.5 ? '#ffffff' : '#8f8b82';
    const s = 1 + rnd() * 3;
    ctx.fillRect(rnd() * W, rnd() * H, s, s);
  }
  ctx.restore();

  const mm = (v: number) => v * ppm;

  // 页眉文字
  const hx = mm(LAYOUT.margin);
  const hy = mm(LAYOUT.margin * 0.35);
  ctx.fillStyle = '#22262a';
  ctx.font = `600 ${mm(13)}px "Microsoft YaHei", "Noto Sans SC", sans-serif`;
  ctx.textBaseline = 'top';
  ctx.fillText(`${truth.name}  岩芯箱  ${String(box.boxNo).padStart(2, '0')}`, hx, hy + mm(2));
  ctx.font = `500 ${mm(7)}px "Microsoft YaHei", sans-serif`;
  ctx.fillStyle = '#4a4f55';
  ctx.fillText(
    `起深 ${box.startDepth.toFixed(1)} m  ·  ${truth.depth.toFixed(1)} m 终孔  ·  岩芯直径 63.5 mm  ·  比例尺 1:1 打印`,
    hx,
    hy + mm(17),
  );
  ctx.font = `400 ${mm(5.2)}px "Consolas", monospace`;
  ctx.fillStyle = '#6b7178';
  ctx.fillText(`BOX ${String(box.boxNo).padStart(3, '0')}/${String(truth.boxes.length).padStart(3, '0')}   SEQ ${box.startDepth.toFixed(1)}-${(box.startDepth + 6).toFixed(1)}`, hx, hy + mm(26));

  // 每格列上方的机读码 (含箱号+起始深度)
  for (let c = 0; c < LAYOUT.cols; c++) {
    const cx = mm(LAYOUT.margin + c * (LAYOUT.cellLenMm + LAYOUT.gutter));
    drawTag(ctx, cx, mm(LAYOUT.headerH - 22), box.boxNo, box.startDepth, truth, ppm);
  }

  // 格
  for (const cell of box.cells) {
    const gx = LAYOUT.margin + cell.col * (LAYOUT.cellLenMm + LAYOUT.gutter);
    const gy = LAYOUT_CORE_TOP_MM + cell.row * (LAYOUT.cellWidthMm + LAYOUT.gutter);
    const x = mm(gx);
    const y = mm(gy);
    const w = mm(LAYOUT.cellLenMm);
    const h = mm(LAYOUT.cellWidthMm);
    // 框线
    ctx.save();
    ctx.fillStyle = '#2a2c2f';
    ctx.fillRect(x - mm(FRAME_BORDER_MM), y - mm(FRAME_BORDER_MM), w + mm(FRAME_BORDER_MM * 2), h + mm(FRAME_BORDER_MM * 2));
    ctx.restore();
    drawCellContent(ctx, box, cell, truth, x, y, w, h, ppm);
    // 格里侧边深度标注 (每格顶端)
    ctx.save();
    ctx.fillStyle = 'rgba(255,255,255,0.72)';
    ctx.font = `500 ${mm(4.6)}px "Consolas", monospace`;
    ctx.fillText(`${(cell.topDepth).toFixed(1)}`, x + mm(3), y + mm(2.4));
    ctx.restore();
  }

  // 底部深度刻度尺 (沿整行)
  const rulerY = mm(LAYOUT_CORE_BOTTOM_MM + LAYOUT.rulerGap);
  ctx.save();
  ctx.fillStyle = '#e9e5db';
  ctx.fillRect(mm(LAYOUT.margin), rulerY, mm(LAYOUT.cols * LAYOUT.cellLenMm + (LAYOUT.cols - 1) * LAYOUT.gutter), mm(LAYOUT.rulerH));
  ctx.strokeStyle = '#22262a';
  ctx.fillStyle = '#22262a';
  ctx.lineWidth = Math.max(1, mm(0.4));
  ctx.font = `500 ${mm(5.5)}px "Consolas", monospace`;
  ctx.textBaseline = 'alphabetic';
  for (let c = 0; c < LAYOUT.cols; c++) {
    const cx0 = LAYOUT.margin + c * (LAYOUT.cellLenMm + LAYOUT.gutter);
    for (let d = 0; d <= 1000; d += 50) {
      const xx = mm(cx0 + d);
      const major = d % 250 === 0;
      const len = major ? mm(9) : mm(5);
      ctx.beginPath();
      ctx.moveTo(xx, rulerY);
      ctx.lineTo(xx, rulerY + len);
      ctx.stroke();
      if (major) {
        const label = (box.startDepth + c * 1 + d / 1000).toFixed(2);
        ctx.save();
        ctx.translate(xx + mm(1.4), rulerY + mm(10.5));
        ctx.rotate(-Math.PI / 2);
        ctx.fillText(label, 0, 0);
        ctx.restore();
      }
    }
  }
  ctx.restore();

  // 色卡
  ctx.save();
  ctx.fillStyle = '#f2f0ea';
  const cw = CALIB_CARD.patchW * CALIB_CARD.colors.length + CALIB_CARD.gap * (CALIB_CARD.colors.length - 1);
  ctx.fillRect(mm(CALIB_CARD.x - 5), mm(CALIB_CARD.y - 3), mm(cw + 10), mm(CALIB_CARD.patchH + 8));
  CALIB_CARD.colors.forEach((col, i) => {
    ctx.fillStyle = col;
    ctx.fillRect(mm(CALIB_CARD.x + i * (CALIB_CARD.patchW + CALIB_CARD.gap)), mm(CALIB_CARD.y), mm(CALIB_CARD.patchW), mm(CALIB_CARD.patchH));
  });
  ctx.restore();

  // 四角定位标 (L 形黑块, 25mm)
  drawFiducials(ctx, W, H, ppm);

  // --- 光学: 反光 / 暗角 / 色偏 / 曝光 ---
  applyLighting(ctx, W, H, box, ppm);

  // --- 透视/旋转扰动 ---
  const warped = warpCanvas(canvas, box.warp, makeCanvas, ppm);
  return warped;
}

function drawTag(ctx: Ctx2D, x: number, y: number, boxNo: number, startDepth: number, truth: BoreholeTruth, ppm: number) {
  const bhNo = Number(truth.id.slice(-2)) || 1;
  const bits = encodeTag(bhNo, boxNo, startDepth);
  const mm = (v: number) => v * ppm;
  const cell = TAG_CELL_MM;
  const pad = 2;
  const wTot = TAG_COLS * cell + pad * 2;
  const hTot = TAG_ROWS * cell + pad * 2;
  const ox = x + mm(TAG_COLS === 12 ? 276 : 276); // 靠列右端
  const oy = y;
  ctx.save();
  ctx.fillStyle = '#1a1c1e';
  ctx.fillRect(ox, oy, mm(wTot), mm(hTot));
  for (let r = 0; r < TAG_ROWS; r++) {
    for (let c = 0; c < TAG_COLS; c++) {
      const i = r * TAG_COLS + c;
      const on = bits[i] ?? 0;
      ctx.fillStyle = on ? '#0d0e0f' : '#f2f0ea';
      ctx.fillRect(ox + mm(pad + c * cell + 0.6), oy + mm(pad + r * cell + 0.6), mm(cell - 1.2), mm(cell - 1.2));
    }
  }
  ctx.restore();
}

function drawFiducials(ctx: Ctx2D, W: number, H: number, ppm: number) {
  const L = 26 * ppm;
  const t = 7 * ppm;
  const m = 9 * ppm;
  ctx.save();
  ctx.fillStyle = '#101112';
  const corners = [
    [m, m, 1, 1],
    [W - m, m, -1, 1],
    [W - m, H - m, -1, -1],
    [m, H - m, 1, -1],
  ] as const;
  for (const [cx, cy, sx, sy] of corners) {
    ctx.fillRect(sx > 0 ? cx : cx - L, sy > 0 ? cy : cy - t, L, t);
    ctx.fillRect(sx > 0 ? cx : cx - t, sy > 0 ? cy : cy - L, t, L);
  }
  ctx.restore();
}

function applyLighting(ctx: Ctx2D, W: number, H: number, box: TruthBox, ppm: number) {
  const L = box.lighting;
  // 曝光
  if (Math.abs(L.exposure - 1) > 0.005) {
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = `rgb(${clamp8(255 * L.exposure)},${clamp8(255 * L.exposure)},${clamp8(255 * L.exposure)})`;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }
  // 色偏 (白平衡)
  ctx.save();
  ctx.globalCompositeOperation = 'multiply';
  ctx.fillStyle = `rgb(${clamp8(255 * (1 + L.warmth))},${clamp8(255)},${clamp8(255 * (1 - L.warmth * 0.8))})`;
  ctx.fillRect(0, 0, W, H);
  ctx.restore();

  // 暗角
  const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.15, W / 2, H / 2, Math.max(W, H) * 0.72);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, `rgba(0,0,0,${L.vignette})`);
  ctx.save();
  ctx.globalCompositeOperation = 'multiply';
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  ctx.restore();

  // 反光 (镜面高光): 屏幕 (soft-light) + 一层白色泛光
  if (L.glare) {
    const { u, v, rx, ry, strength } = L.glare;
    const cx = u * W;
    const cy = v * H;
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    const g2 = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(rx * W, ry * H) * 1.4);
    g2.addColorStop(0, `rgba(255,252,244,${strength})`);
    g2.addColorStop(0.45, `rgba(255,250,238,${strength * 0.45})`);
    g2.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g2;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx * W * 1.4, ry * H * 1.4, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    // 高光拖尾
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha = strength * 0.25;
    ctx.fillStyle = '#fffaf0';
    ctx.beginPath();
    ctx.ellipse(cx + rx * W * 0.4, cy + ry * H * 0.2, rx * W * 0.5, ry * H * 0.28, 0.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  void ppm;
}

function warpCanvas(canvas: OffscreenCanvas | HTMLCanvasElement, warp: TruthBox['warp'], makeCanvas: (w: number, h: number) => OffscreenCanvas | HTMLCanvasElement, ppm: number) {
  const W = canvas.width;
  const H = canvas.height;
  const out = makeCanvas(W, H);
  const ctx = out.getContext('2d') as Ctx2D;
  ctx.fillStyle = '#bdb9b0';
  ctx.fillRect(0, 0, W, H);
  // 以中心为基准的轻微旋转 + 透视 (用仿射+偏斜近似)
  ctx.save();
  ctx.translate(W / 2, H / 2);
  ctx.rotate((warp.rotateDeg * Math.PI) / 180);
  const p = warp.perspective * 6;
  ctx.transform(1, 0, p * 0.35, 1, 0, 0);
  ctx.translate(-W / 2, -H / 2);
  ctx.drawImage(canvas as CanvasImageSource, 0, 0);
  ctx.restore();
  void ppm;
  return { canvas: out, width: W, height: H };
}

/** 渲染并编码为 JPEG */
export async function renderBoxJpeg(
  truth: BoreholeTruth,
  box: TruthBox,
  opts: RenderOptions,
  makeCanvas: (w: number, h: number) => OffscreenCanvas | HTMLCanvasElement,
  quality = 0.9,
): Promise<{ blob: Blob; width: number; height: number; renderMs: number }> {
  const t0 = now();
  const { canvas, width, height } = renderBoxPhoto(truth, box, opts, makeCanvas);
  const blob = await toBlob(canvas, quality);
  return { blob, width, height, renderMs: now() - t0 };
}

export function toBlob(canvas: OffscreenCanvas | HTMLCanvasElement, quality: number): Promise<Blob> {
  if ('convertToBlob' in canvas && typeof canvas.convertToBlob === 'function') {
    return canvas.convertToBlob({ type: 'image/jpeg', quality });
  }
  return new Promise((resolve, reject) => {
    (canvas as HTMLCanvasElement).toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/jpeg', quality);
  });
}

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

export { CORE_RADIUS_MM };
