/**
 * 岩芯箱照片处理流水线：
 *   1. 自动切格（投影剖面 + 连通域外接矩形）
 *   2. 透视校正（单应变换）
 *   3. 反光去除 + 光照/色差拉平
 *   4. 深度标签槽定位与拼接（1D 互相关算接缝）
 */

import {
  Img,
  makeImg,
  cloneImg,
  grayFrom,
  blurGray,
  bilinearRGBA,
  connectedComponents,
  morphGray,
  clampInt,
  minAreaRect,
  findPeaks,
  boxBlurGray,
} from './image';

export interface Pt {
  x: number;
  y: number;
}
/** 四边形：左上、右上、右下、左下 */
export type Quad = [Pt, Pt, Pt, Pt];

export interface CellRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DetectedCell {
  /** 在该照片中的行列 */
  row: number;
  col: number;
  /** 槽格外框（含边框） */
  box: CellRect;
  /** 岩芯内容区（透视四边形），未能检出时为 null */
  quad: Quad | null;
  /** 置信度 0..1 */
  confidence: number;
}

export interface GridDetection {
  cells: DetectedCell[];
  rows: number;
  cols: number;
  /** 检测到的列分隔线 x 坐标 */
  colLines: number[];
  rowLines: number[];
  /** 照片整体旋转（弧度，岩芯长边相对水平） */
  rotation: number;
  imgW: number;
  imgH: number;
}

/**
 * 自动切格：先按"岩芯像"（暗 / 有饱和色）做掩膜，闭运算桥接小缝隙，
 * 取细长连通域作为一条岩芯，再按中心点聚类成行/列。
 * 这样即使箱格边框不明显、照片有旋转，也能稳定找到每一格。
 */
export function detectCellGrid(img: Img): GridDetection {
  const { width: W, height: H } = img;
  const scale = Math.min(1, 1100 / Math.max(W, H));
  const sw = Math.max(16, Math.round(W * scale));
  const sh = Math.max(16, Math.round(H * scale));
  const small = scale < 0.999 ? downsampleTo(img, sw, sh) : img;

  const g = grayFrom(small);
  const local = blurGray(g, sw, sh, Math.max(6, Math.round(Math.max(sw, sh) * 0.05)));
  const sorted = Float32Array.from(g).sort();
  const pageBg = sorted[Math.floor(sorted.length * 0.9)] || 0.9;
  const raw = new Uint8Array(sw * sh);
  for (let i = 0; i < sw * sh; i++) {
    const r = small.data[i * 4],
      gg = small.data[i * 4 + 1],
      b = small.data[i * 4 + 2];
    const mx = Math.max(r, gg, b),
      mn = Math.min(r, gg, b);
    const sat = mx > 8 ? (mx - mn) / mx : 0;
    const lum = g[i];
    const darker = local[i] - lum > 0.1;
    const colored = sat > 0.24 && lum < pageBg * 0.86;
    raw[i] = (darker || colored) && lum < pageBg * 0.94 ? 1 : 0;
  }
  const ry0 = Math.max(1, Math.round(sh * 0.004));
  const f = new Float32Array(sw * sh);
  for (let i = 0; i < sw * sh; i++) f[i] = raw[i];
  const opened = morphRect(morphRect(f, sw, sh, 0, ry0, 'erode'), sw, sh, 0, ry0, 'dilate');
  // 横向闭运算桥接缺芯断口；纵向只做很小的闭合，避免把相邻段粘连
  // 横向大闭合：跨越照片缩放后的 1~2px 隔缝（例如 2.4px 的分隔缝缩放成 1px），
  // 同时桥接缺芯断口。真正的托盘分隔（十几像素）不会被跨越。
  const rx = Math.max(2, Math.round(sw * 0.008));
  const ryc = Math.max(1, Math.round(sh * 0.002));
  const closed = morphRect(
    morphRect(morphRect(morphRect(opened, sw, sh, rx, 0, 'dilate'), sw, sh, 0, ryc, 'dilate'), sw, sh, rx, 0, 'erode'),
    sw,
    sh,
    0,
    ryc,
    'erode',
  );
  const bin = new Uint8Array(sw * sh);
  for (let i = 0; i < sw * sh; i++) bin[i] = closed[i] > 0.5 ? 1 : 0;

  // ∞∞∞ 步骤 1：找托盘行（纵向条带） ∞∞∞
  interface Band {
    x0: number;
    x1: number;
    y0: number;
    y1: number;
  }
  const rowCount = new Float32Array(sh);
  for (let y = 0; y < sh; y++) {
    let c = 0;
    for (let x = 0; x < sw; x++) c += bin[y * sw + x];
    rowCount[y] = c / sw;
  }
  const trayRows = findBandsAuto(rowCount, Math.max(2, Math.round(sh * 0.01)), 0.32);
  const rowRanges = trayRows.map((b) => [Math.max(0, b.start - 1), Math.min(sh - 1, b.end + 1)] as [number, number]);
  if (rowRanges.length === 0)
    return { cells: [], rows: 0, cols: 0, colLines: [], rowLines: [], rotation: 0, imgW: W, imgH: H };

  // ∞∞∞ 步骤 2：每行内用连通域找岩芯段（每段是物理上分开的一块岩芯） ∞∞∞
  interface Seg {
    x0: number;
    x1: number;
    y0: number;
    y1: number;
  }
  const rowsSegs: Seg[][] = [];
  for (const [y0, y1] of rowRanges) {
    const bw = sw;
    const bh = y1 - y0 + 1;
    const sub = new Uint8Array(bw * bh);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) sub[y * bw + x] = bin[(y0 + y) * sw + x];
    const { comps, labels } = connectedComponents(sub, bw, bh);
    const minArea = bw * bh * 0.012;
    const raw: Seg[] = [];
    for (const c of comps) {
      if (c.area < minArea) continue;
      const w = c.bbox.x1 - c.bbox.x0;
      const hgt = c.bbox.y1 - c.bbox.y0;
      if (w < bw * 0.03) continue;
      // 排除标签文字（细长矮小块在带底部）—— 只保留高度>=带高 45% 的
      if (hgt < bh * 0.45) continue;
      raw.push({ x0: c.bbox.x0, x1: c.bbox.x1, y0: y0 + c.bbox.y0, y1: y0 + c.bbox.y1 });
    }
    raw.sort((p, q) => p.x0 - q.x0);
    // 合并横向间隙很小的块（反光把一段切开时）
    const mergeGap = Math.max(3, Math.round(sw * 0.012));
    const merged: Seg[] = [];
    for (const r of raw) {
      const last = merged[merged.length - 1];
      if (last && r.x0 - last.x1 <= mergeGap) {
        last.x1 = Math.max(last.x1, r.x1);
        last.y0 = Math.min(last.y0, r.y0);
        last.y1 = Math.max(last.y1, r.y1);
      } else merged.push({ ...r });
    }
    rowsSegs.push(merged);
    void labels;
  }

  const inv = 1 / scale;
  const cells: DetectedCell[] = [];
  const rowLines: number[] = [];
  let cols = 0;
  rowsSegs.forEach((segs, r) => {
    cols = Math.max(cols, segs.length);
    segs.forEach((s, c) => {
      const quad = quadForBand(img, s, inv, bin, sw, sh);
      const box: CellRect = {
        x: Math.max(0, Math.round(s.x0 * inv) - 2),
        y: Math.max(0, Math.round(s.y0 * inv) - 2),
        w: Math.round((s.x1 - s.x0) * inv) + 4,
        h: Math.round((s.y1 - s.y0) * inv) + 4,
      };
      cells.push({ row: r, col: c, box, quad, confidence: quad ? 0.9 : 0.4 });
    });
    rowLines.push(Math.round(rowRanges[r][0] * inv), Math.round(rowRanges[r][1] * inv));
  });

  return {
    cells,
    rows: rowsSegs.length,
    cols,
    colLines: [],
    rowLines: dedupeSorted(rowLines),
    rotation: 0,
    imgW: W,
    imgH: H,
  };
}

/** 一维剖面找"有内容"的连续带 */
function findBands1D(prof: Float32Array, threshold: number, minGap: number): { start: number; end: number }[] {
  const bands: { start: number; end: number }[] = [];
  let start = -1;
  let gap = 0;
  const push = (end: number) => {
    if (start >= 0) bands.push({ start, end });
    start = -1;
    gap = 0;
  };
  for (let i = 0; i < prof.length; i++) {
    if (prof[i] >= threshold) {
      if (start < 0) start = i;
      gap = 0;
    } else if (start >= 0) {
      gap++;
      if (gap >= minGap) push(i - gap);
    }
  }
  if (start >= 0) push(prof.length - 1 - gap);

  // 合并过窄的带（多为木纹/阴影残余），并吸收紧邻的"亚阈值但略高于背景"的肩部
  const out: { start: number; end: number }[] = [];
  for (const b of bands) {
    const w = b.end - b.start + 1;
    if (w < minGap) continue;
    const last = out[out.length - 1];
    if (last && b.start - last.end <= minGap) {
      last.end = b.end;
      continue;
    }
    out.push({ ...b });
  }
  return out;
}

/** 用比例阈值切分：先平滑，再以 (min+max)/2·k 为阈值 */
function findBandsAuto(prof: Float32Array, minGap: number, k = 0.35): { start: number; end: number }[] {
  const n = prof.length;
  const sm = new Float32Array(n);
  const r = Math.max(1, Math.round(n * 0.004));
  for (let i = 0; i < n; i++) {
    let s = 0,
      c = 0;
    for (let j = Math.max(0, i - r); j <= Math.min(n - 1, i + r); j++) {
      s += prof[j];
      c++;
    }
    sm[i] = s / c;
  }
  let mn = Infinity,
    mx = -Infinity;
  for (let i = 0; i < n; i++) {
    mn = Math.min(mn, sm[i]);
    mx = Math.max(mx, sm[i]);
  }
  const thr = mn + (mx - mn) * k;
  return findBands1D(sm, thr, minGap);
}

function median(a: number[]): number {
  if (a.length === 0) return 0;
  const s = a.slice().sort((x, y) => x - y);
  return s[s.length >> 1];
}

/** 对条带上下边界做稳健直线拟合，得到抗噪的四角 */
function quadForBand(
  img: Img,
  b: { x0: number; x1: number; y0: number; y1: number },
  inv: number,
  bin: Uint8Array,
  sw: number,
  sh: number,
): Quad | null {
  const xs: number[] = [];
  const top: number[] = [];
  const bot: number[] = [];
  for (let x = b.x0; x <= b.x1; x++) {
    let y0 = -1,
      y1 = -1;
    for (let y = b.y0; y <= b.y1; y++) {
      if (bin[y * sw + x]) {
        if (y0 < 0) y0 = y;
        y1 = y;
      }
    }
    if (y0 >= 0 && y1 - y0 > 1) {
      xs.push(x);
      top.push(y0);
      bot.push(y1);
    }
  }
  if (xs.length < 8) return null;
  const fitLine = (ys: number[]): { m: number; c: number } => {
    let idx = xs.map((_, i) => i);
    let m = 0,
      c = 0;
    for (let pass = 0; pass < 2; pass++) {
      let sx = 0,
        sy = 0,
        sxx = 0,
        sxy = 0;
      for (const i of idx) {
        const x = xs[i],
          y = ys[i];
        sx += x;
        sy += y;
        sxx += x * x;
        sxy += x * y;
      }
      const n = idx.length;
      const den = n * sxx - sx * sx;
      if (Math.abs(den) < 1e-9) return { m: 0, c: sy / n };
      m = (n * sxy - sx * sy) / den;
      c = (sy - m * sx) / n;
      if (pass === 0) {
        const res = idx.map((i) => Math.abs(ys[i] - (m * xs[i] + c))).sort((a, b) => a - b);
        const thr = res[Math.floor(res.length * 0.85)] + 0.5;
        const nidx = idx.filter((i) => Math.abs(ys[i] - (m * xs[i] + c)) <= thr);
        if (nidx.length < 6) break;
        idx = nidx;
      }
    }
    return { m, c };
  };
  const t = fitLine(top);
  const bm = fitLine(bot);
  const x0 = xs[0],
    x1 = xs[xs.length - 1];
  const cx = (x0 + x1) / 2;
  const cy = (t.m * cx + t.c + bm.m * cx + bm.c) / 2;
  const k = 0.985;
  const pts: Pt[] = [
    { x: x0, y: t.m * x0 + t.c },
    { x: x1, y: t.m * x1 + t.c },
    { x: x1, y: bm.m * x1 + bm.c },
    { x: x0, y: bm.m * x0 + bm.c },
  ];
  return pts.map((p) => ({
    x: Math.max(0, Math.min(img.width - 1, (cx + (p.x - cx) * k) * inv)),
    y: Math.max(0, Math.min(img.height - 1, (cy + (p.y - cy) * k) * inv)),
  })) as Quad;
}

function normalizeAngle(angle: number, w: number, h: number): number {
  let a = angle;
  if (h > w) a += Math.PI / 2;
  while (a > Math.PI / 2) a -= Math.PI;
  while (a <= -Math.PI / 2) a += Math.PI;
  return a;
}

function dedupeSorted(vals: number[], tol = 6): number[] {
  const s = vals.slice().sort((a, b) => a - b);
  const out: number[] = [];
  for (const v of s) if (out.length === 0 || v - out[out.length - 1] > tol) out.push(v);
  return out;
}

/** 形态学（可分离矩形结构元） */
function morphRect(src: Float32Array, w: number, h: number, rx: number, ry: number, op: 'erode' | 'dilate'): Float32Array {
  const pick = op === 'erode' ? Math.min : Math.max;
  let cur = src;
  if (rx > 0) {
    const tmp = new Float32Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let v = cur[y * w + x];
        for (let k = -rx; k <= rx; k++) v = pick(v, cur[y * w + clampInt(x + k, 0, w - 1)]);
        tmp[y * w + x] = v;
      }
    cur = tmp;
  }
  if (ry > 0) {
    const tmp = new Float32Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let v = cur[y * w + x];
        for (let k = -ry; k <= ry; k++) v = pick(v, cur[clampInt(y + k, 0, h - 1) * w + x]);
        tmp[y * w + x] = v;
      }
    cur = tmp;
  }
  return cur;
}

/** 由粗尺度连通域回到全分辨率，求岩芯条带四角 */
function fullResQuad(img: Img, b: { x0: number; y0: number; x1: number; y1: number; angle: number }, inv: number, labels: Int32Array, sw: number, sh: number): Quad | null {
  const pad = 0.04;
  // 在粗尺度上取该域边界点，再做最小外接矩形
  const pts: Pt[] = [];
  for (let y = b.y0; y < b.y1; y++) {
    for (let x = b.x0; x < b.x1; x++) {
      if (labels[y * sw + x] === 0) continue;
      // 只需外轮廓点
      let edge = false;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx,
          ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= sw || ny >= sh || labels[ny * sw + nx] === 0) {
          edge = true;
          break;
        }
      }
      if (edge) pts.push({ x, y });
    }
  }
  if (pts.length < 6) return null;
  const rect = minAreaRect(pts);
  if (!rect) return null;
  const { cx, cy } = rect;
  let { w: rcw, h: rch, angle } = rect;
  if (rch > rcw) {
    const t = rcw;
    rcw = rch;
    rch = t;
    angle += Math.PI / 2;
  }
  const c = Math.cos(-angle),
    s = Math.sin(-angle);
  const corners: Pt[] = [
    { x: -rcw / 2, y: -rch / 2 },
    { x: rcw / 2, y: -rch / 2 },
    { x: rcw / 2, y: rch / 2 },
    { x: -rcw / 2, y: rch / 2 },
  ].map((p) => {
    const k = 1 - pad;
    const px = p.x * k,
      py = p.y * k;
    return { x: px * Math.cos(angle) - py * Math.sin(angle) + cx, y: px * Math.sin(angle) + py * Math.cos(angle) + cy };
  });
  return corners.map((p) => ({ x: Math.max(0, Math.min(img.width - 1, p.x * inv)), y: Math.max(0, Math.min(img.height - 1, p.y * inv)) })) as Quad;
}

function downsampleTo(img: Img, w: number, h: number): Img {
  const out = makeImg(w, h);
  const sx = img.width / w,
    sy = img.height / h;
  const tmp = [0, 0, 0, 0];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      bilinearRGBA(img, (x + 0.5) * sx - 0.5, (y + 0.5) * sy - 0.5, tmp);
      const i = (y * w + x) * 4;
      out.data[i] = tmp[0];
      out.data[i + 1] = tmp[1];
      out.data[i + 2] = tmp[2];
      out.data[i + 3] = 255;
    }
  return out;
}

/** 找"低值谷"作为分隔线：先平滑，再取低于阈值的连续段中心 */
function valleyLines(prof: Float32Array, minGap: number): number[] {
  const n = prof.length;
  const sm = new Float32Array(n);
  const r = Math.max(1, Math.round(n * 0.004));
  for (let i = 0; i < n; i++) {
    let s = 0,
      c = 0;
    for (let k = -r; k <= r; k++) {
      const j = i + k;
      if (j >= 0 && j < n) {
        s += prof[j];
        c++;
      }
    }
    sm[i] = s / c;
  }
  let mx = 0;
  for (let i = 0; i < n; i++) mx = Math.max(mx, sm[i]);
  const thr = mx * 0.55;
  const lines: number[] = [0];
  let runStart = -1;
  for (let i = 0; i < n; i++) {
    const isValley = sm[i] < thr;
    if (isValley && runStart < 0) runStart = i;
    else if (!isValley && runStart >= 0) {
      const center = (runStart + i - 1) / 2;
      if (center - lines[lines.length - 1] >= minGap) lines.push(center);
      runStart = -1;
    }
  }
  if (n - 1 - lines[lines.length - 1] >= minGap) lines.push(n - 1);
  else lines[lines.length - 1] = n - 1;
  return lines;
}

function toSource(lines: number[], smallN: number, fullN: number): number[] {
  const s = fullN / smallN;
  return lines.map((v) => Math.max(0, Math.min(fullN, v * s)));
}

/**
 * 在单格内找岩芯内容区：岩芯呈深色/彩色条带，箱底为浅色。
 * 返回最小外接矩形四角（按 左上/右上/右下/左下 顺序）。
 */
export function findCellQuad(img: Img, box: CellRect): { quad: Quad | null; confidence: number } {
  const pad = Math.round(Math.min(box.w, box.h) * 0.02);
  const x0 = clampInt(box.x + pad, 0, img.width - 1);
  const y0 = clampInt(box.y + pad, 0, img.height - 1);
  const x1 = clampInt(box.x + box.w - pad, x0 + 2, img.width);
  const y1 = clampInt(box.y + box.h - pad, y0 + 2, img.height);
  const w = x1 - x0,
    h = y1 - y0;
  if (w < 8 || h < 8) return { quad: null, confidence: 0 };

  const sub: Img = { data: new Uint8ClampedArray(w * h * 4), width: w, height: h };
  for (let y = 0; y < h; y++) {
    const src = ((y0 + y) * img.width + x0) * 4;
    sub.data.set(img.data.subarray(src, src + w * 4), y * w * 4);
  }
  const g = grayFrom(sub);
  const mask = new Uint8Array(w * h);
  // 局部自适应阈值：以中位数为参照，弱于中位数 12% 或明显带色者视为岩芯
  const sorted = Float32Array.from(g).sort();
  const median = sorted[sorted.length >> 1];
  const satThreshold = 0.18;
  for (let i = 0; i < w * h; i++) {
    const r = sub.data[i * 4],
      gg = sub.data[i * 4 + 1],
      b = sub.data[i * 4 + 2];
    const mx = Math.max(r, gg, b),
      mn = Math.min(r, gg, b);
    const sat = mx > 8 ? (mx - mn) / mx : 0;
    mask[i] = g[i] < median * 0.9 || sat > satThreshold ? 1 : 0;
  }
  // 开运算去掉噪点，再闭运算连成整体
  const mag = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) mag[i] = mask[i];
  const opened = morphGray(morphGray(mag, w, h, 1, 'erode'), w, h, 1, 'dilate');
  const closed = morphGray(morphGray(opened, w, h, 2, 'dilate'), w, h, 2, 'erode');
  const bin = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) bin[i] = closed[i] > 0.5 ? 1 : 0;

  const { comps } = connectedComponents(bin, w, h);
  if (comps.length === 0) return { quad: null, confidence: 0 };
  let best = comps[0];
  for (const c of comps) if (c.area > best.area) best = c;
  const fill = best.area / (best.bbox.x1 - best.bbox.x0) / (best.bbox.y1 - best.bbox.y0);
  if (best.area < w * h * 0.12) return { quad: null, confidence: 0 };

  // 提取该域边界点，做最小外接旋转矩形，再对齐"长边水平"
  const { labels } = connectedComponents(bin, w, h);
  const pts: Pt[] = [];
  const step = Math.max(1, Math.round(Math.hypot(w, h) / 120));
  for (let y = 0; y < h; y += step)
    for (let x = 0; x < w; x += step) {
      if (labels[y * w + x] !== best.id) continue;
      let edge = false;
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        const nx = x + dx,
          ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h || labels[ny * w + nx] !== best.id) {
          edge = true;
          break;
        }
      }
      if (edge) pts.push({ x, y });
    }
  if (pts.length < 8) {
    // 退化为轴对齐矩形
    const b = best.bbox;
    const quad = toFullQuad(
      [
        { x: b.x0, y: b.y0 },
        { x: b.x1, y: b.y0 },
        { x: b.x1, y: b.y1 },
        { x: b.x0, y: b.y1 },
      ],
      x0,
      y0,
    );
    return { quad, confidence: 0.4 * fill };
  }
  const rect = minAreaRect(pts);
  if (!rect) return { quad: null, confidence: 0 };
  // 用凸包极值点细化四角
  const quad = refineQuad(pts, rect);
  const full = toFullQuad(quad, x0, y0);
  const conf = Math.min(1, 0.45 + 0.45 * fill + Math.min(0.1, pts.length / 4000));
  return { quad: full, confidence: conf };
}

function toFullQuad(q: Pt[], ox: number, oy: number): Quad {
  return q.map((p) => ({ x: p.x + ox, y: p.y + oy })) as Quad;
}

function refineQuad(pts: Pt[], rect: { cx: number; cy: number; w: number; h: number; angle: number }): Quad {
  let { w, h, angle } = rect;
  // 让长边保持水平（岩芯槽总是长边朝 x）
  if (h > w) {
    const t = w;
    w = h;
    h = t;
    angle += Math.PI / 2;
  }
  // 旋转到矩形坐标系，取极值点
  const c = Math.cos(-angle),
    s = Math.sin(-angle);
  const rx = pts.map((p) => ({ x: (p.x - rect.cx) * c - (p.y - rect.cy) * s, y: (p.x - rect.cx) * s + (p.y - rect.cy) * c }));
  const score = (p: { x: number; y: number }) => p.x + p.y;
  const score2 = (p: { x: number; y: number }) => p.x - p.y;
  let tl = rx[0],
    tr = rx[0],
    br = rx[0],
    bl = rx[0];
  for (const p of rx) {
    if (score(p) < score(tl)) tl = p;
    if (score2(p) > score2(tr)) tr = p;
    if (score(p) > score(br)) br = p;
    if (score2(p) < score2(bl)) bl = p;
  }
  // 轻微内缩，避免带进箱体边缘
  const inset = 0.01;
  const shrink = (p: { x: number; y: number }) => ({
    x: p.x * (1 - inset * 2) + (w / 2) * inset * 2 * Math.sign(p.x - 0),
    y: p.y,
  });
  const back = (p: { x: number; y: number }) => {
    const cc = Math.cos(angle),
      ss = Math.sin(angle);
    return { x: p.x * cc - p.y * ss + rect.cx, y: p.x * ss + p.y * cc + rect.cy };
  };
  return [tl, tr, br, bl].map((p) => back(shrink(p))) as Quad;
}

/** 计算把输出矩形 (0,0)-(w,h) 映射到源四边形 quad 的单应矩阵（行优先 9 元素） */
export function homographyToQuad(quad: Quad, w: number, h: number): number[] | null {
  const dst: Pt[] = [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h },
  ];
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = dst[i];
    const { x: X, y: Y } = quad[i];
    A.push([x, y, 1, 0, 0, 0, -x * X, -y * X]);
    b.push(X);
    A.push([0, 0, 0, x, y, 1, -x * Y, -y * Y]);
    b.push(Y);
  }
  const sol = solveLinear(A, b);
  if (!sol) return null;
  return [sol[0], sol[1], sol[2], sol[3], sol[4], sol[5], sol[6], sol[7], 1];
}

function solveLinear(A: number[][], b: number[]): number[] | null {
  const n = A.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-12) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    const d = M[c][c];
    for (let k = c; k <= n; k++) M[c][k] /= d;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c];
      if (Math.abs(f) < 1e-15) continue;
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row) => row[n]);
}

/** 按单应矩阵把四边形重采样为 outW×outH 的矩形 */
export function warpQuad(img: Img, quad: Quad, outW: number, outH: number): Img {
  const H = homographyToQuad(quad, outW, outH);
  const out = makeImg(outW, outH);
  if (!H) return out;
  const tmp = [0, 0, 0, 0];
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const d = H[6] * x + H[7] * y + H[8];
      const u = (H[0] * x + H[1] * y + H[2]) / d;
      const v = (H[3] * x + H[4] * y + H[5]) / d;
      bilinearRGBA(img, u, v, tmp);
      const i = (y * outW + x) * 4;
      out.data[i] = tmp[0];
      out.data[i + 1] = tmp[1];
      out.data[i + 2] = tmp[2];
      out.data[i + 3] = 255;
    }
  }
  return out;
}

export interface FlattenOptions {
  /** 去除镜面反光 */
  deglare: boolean;
  /** 低频光照补偿半径（相对图像宽度比例） */
  shadingSigma?: number;
  /** 白平衡 */
  whiteBalance?: boolean;
  /** 色差拉平：以参考图为目标做通道均值匹配 */
  colorRef?: [number, number, number, number];
};

/** 反光去除：高亮低饱和像素按邻域均值回填 */
export function removeGlare(img: Img, strength = 1): Img {
  const { width: w, height: h } = img;
  const out = cloneImg(img);
  const g = grayFrom(img);
  const sat = new Float32Array(w * h);
  let meanL = 0;
  for (let i = 0; i < w * h; i++) {
    const r = img.data[i * 4],
      gg = img.data[i * 4 + 1],
      b = img.data[i * 4 + 2];
    const mx = Math.max(r, gg, b),
      mn = Math.min(r, gg, b);
    sat[i] = mx > 8 ? (mx - mn) / mx : 0;
    meanL += g[i];
  }
  meanL /= w * h;
  const glare = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) glare[i] = g[i] > Math.min(0.97, meanL + 0.3) && sat[i] < 0.16 ? 1 : 0;
  // 用中值滤波结果填补
  const med = medianFilterRGB(img, 2);
  for (let i = 0; i < w * h; i++) {
    if (!glare[i]) continue;
    const k = i * 4;
    for (let c = 0; c < 3; c++) {
      const v = med[k + c];
      out.data[k + c] = img.data[k + c] * (1 - strength) + v * strength;
    }
  }
  return out;
}

/** 3x3-ish 中值（用 5x5 采样近似，性能可控） */
function medianFilterRGB(img: Img, r: number): Uint8ClampedArray {
  const { width: w, height: h } = img;
  const out = new Uint8ClampedArray(img.data);
  const bufR: number[] = [],
    bufG: number[] = [],
    bufB: number[] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      bufR.length = bufG.length = bufB.length = 0;
      for (let dy = -r; dy <= r; dy++) {
        const yy = clampInt(y + dy, 0, h - 1);
        for (let dx = -r; dx <= r; dx++) {
          const xx = clampInt(x + dx, 0, w - 1);
          const k = (yy * w + xx) * 4;
          bufR.push(img.data[k]);
          bufG.push(img.data[k + 1]);
          bufB.push(img.data[k + 2]);
        }
      }
      bufR.sort((a, b) => a - b);
      bufG.sort((a, b) => a - b);
      bufB.sort((a, b) => a - b);
      const m = bufR.length >> 1;
      const o = (y * w + x) * 4;
      out[o] = bufR[m];
      out[o + 1] = bufG[m];
      out[o + 2] = bufB[m];
    }
  }
  return out;
}

/**
 * 光照拉平：估计每个通道的低频分量（大半径模糊），用其归一化。
 * 消除箱内阴影、镜头暗角。
 */
export function flattenIllumination(img: Img, sigmaRatio = 0.12): Img {
  const { width: w, height: h } = img;
  const out = cloneImg(img);
  const sigma = Math.max(8, Math.max(w, h) * sigmaRatio);
  for (let c = 0; c < 3; c++) {
    const ch = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) ch[i] = img.data[i * 4 + c] / 255;
    const low = blurGray(ch, w, h, sigma);
    for (let i = 0; i < w * h; i++) {
      const l = Math.max(0.08, low[i]);
      const target = 0.55;
      const gain = target / l;
      out.data[i * 4 + c] = clamp255(ch[i] * gain * 255);
    }
  }
  return out;
}

/** 白平衡（灰度世界 + 高光参考） */
export function whiteBalance(img: Img): Img {
  const { width: w, height: h } = img;
  const out = cloneImg(img);
  let sr = 0,
    sg = 0,
    sb = 0;
  const n = w * h;
  for (let i = 0; i < n; i++) {
    sr += img.data[i * 4];
    sg += img.data[i * 4 + 1];
    sb += img.data[i * 4 + 2];
  }
  sr /= n;
  sg /= n;
  sb /= n;
  if (sr < 1 || sg < 1 || sb < 1) return out;
  const avg = (sr + sg + sb) / 3;
  const kr = avg / sr,
    kg = avg / sg,
    kb = avg / sb;
  // 限制增益范围，避免过度校正
  const cl = (k: number) => Math.min(1.6, Math.max(0.62, k));
  const [rr, gg, bb] = [cl(kr), cl(kg), cl(kb)];
  for (let i = 0; i < n; i++) {
    out.data[i * 4] = clamp255(img.data[i * 4] * rr);
    out.data[i * 4 + 1] = clamp255(img.data[i * 4 + 1] * gg);
    out.data[i * 4 + 2] = clamp255(img.data[i * 4 + 2] * bb);
  }
  return out;
}

/** 把图像通道均值/对比度拉齐到参考（消除箱间色差） */
export function matchToReference(img: Img, ref: { mean: [number, number, number]; std: [number, number, number] }): Img {
  const out = cloneImg(img);
  const n = img.width * img.height;
  const mean = [0, 0, 0],
    std = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    let s = 0,
      s2 = 0;
    for (let i = 0; i < n; i++) {
      const v = img.data[i * 4 + c];
      s += v;
      s2 += v * v;
    }
    mean[c] = s / n;
    std[c] = Math.sqrt(Math.max(1e-6, s2 / n - mean[c] * mean[c]));
  }
  for (let i = 0; i < n; i++)
    for (let c = 0; c < 3; c++) {
      const target = ((img.data[i * 4 + c] - mean[c]) / std[c]) * ref.std[c] + ref.mean[c];
      out.data[i * 4 + c] = clamp255(target);
    }
  return out;
}

export function imageStats(img: Img): { mean: [number, number, number]; std: [number, number, number] } {
  const n = img.width * img.height;
  const mean = [0, 0, 0],
    std = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    let s = 0,
      s2 = 0;
    for (let i = 0; i < n; i++) {
      const v = img.data[i * 4 + c];
      s += v;
      s2 += v * v;
    }
    mean[c] = s / n;
    std[c] = Math.sqrt(Math.max(1e-6, s2 / n - mean[c] * mean[c]));
  }
  return { mean: mean as [number, number, number], std: std as [number, number, number] };
}

/** 自动对比度拉伸（1%~99% 分位） */
export function autoContrast(img: Img): Img {
  const out = cloneImg(img);
  const g = grayFrom(img);
  const sorted = Float32Array.from(g).sort();
  const lo = sorted[Math.floor(sorted.length * 0.01)];
  const hi = sorted[Math.floor(sorted.length * 0.99)];
  const span = Math.max(1e-3, hi - lo);
  for (let i = 0; i < out.data.length; i += 4) {
    for (let c = 0; c < 3; c++) out.data[i + c] = clamp255(((img.data[i + c] / 255 - lo) / span) * 255);
  }
  return out;
}

function clamp255(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

export interface StripQuality {
  /** 平均亮度 */
  brightness: number;
  /** 对比度（亮度标准差） */
  contrast: number;
  /** 模糊度（拉普拉斯响应均值，越低越虚） */
  sharpness: number;
  /** 反光占比 */
  glareFraction: number;
}

export function stripQuality(img: Img): StripQuality {
  const g = grayFrom(img);
  const { width: w, height: h } = img;
  let mean = 0;
  for (let i = 0; i < g.length; i++) mean += g[i];
  mean /= g.length;
  let v = 0;
  for (let i = 0; i < g.length; i++) v += (g[i] - mean) ** 2;
  const contrast = Math.sqrt(v / g.length);
  let lap = 0;
  let cnt = 0;
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      lap += Math.abs(4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w]);
      cnt++;
    }
  let glare = 0;
  for (let i = 0; i < g.length; i++) if (g[i] > 0.93) glare++;
  return {
    brightness: mean,
    contrast,
    sharpness: cnt ? lap / cnt : 0,
    glareFraction: glare / g.length,
  };
}

/**
 * 一维接缝搜索：把上段末行与下段首行做归一化互相关，返回最优重叠行数。
 * 用于拼接时消除接缝处的错位。
 */
export function findSeam(a: Img, b: Img, maxOverlap: number): { overlap: number; score: number } {
  const w = Math.min(a.width, b.width);
  const maxOv = Math.min(maxOverlap, a.height, b.height);
  if (maxOv < 2) return { overlap: 0, score: 0 };
  const ga = grayFrom(a),
    gb = grayFrom(b);
  const rowOf = (g: Float32Array, img: Img, y: number) => {
    const out = new Float32Array(w);
    for (let x = 0; x < w; x++) {
      const sx = Math.round((x + 0.5) * (img.width / w) - 0.5);
      out[x] = g[y * img.width + clampInt(sx, 0, img.width - 1)];
    }
    return out;
  };
  let best = { overlap: 0, score: -Infinity };
  for (let ov = 2; ov <= maxOv; ov++) {
    // a 的末 ov 行 与 b 的前 ov 行 做相关（取逐行差）
    let err = 0;
    for (let k = 0; k < ov; k++) {
      const ra = rowOf(ga, a, a.height - ov + k);
      const rb = rowOf(gb, b, k);
      for (let x = 0; x < w; x++) err += (ra[x] - rb[x]) ** 2;
    }
    const score = -err / (ov * w) + 0.002 * ov; // 轻微偏好更大重叠
    if (score > best.score) best = { overlap: ov, score };
  }
  return best;
}

/** 把若干等宽条带纵向拼接成一张图 */
export function vconcat(strips: Img[], gapPx = 0, gapColor: [number, number, number] = [245, 245, 245]): Img {
  if (strips.length === 0) return makeImg(1, 1);
  const w = Math.max(...strips.map((s) => s.width));
  const h = strips.reduce((a, s) => a + s.height, 0) + gapPx * (strips.length - 1);
  const out = makeImg(w, h);
  let yOff = 0;
  for (const s of strips) {
    for (let y = 0; y < s.height; y++) {
      out.data.set(s.data.subarray(y * s.width * 4, (y + 1) * s.width * 4), ((yOff + y) * w) * 4);
    }
    yOff += s.height;
    if (gapPx > 0 && yOff < h) {
      for (let y = 0; y < gapPx; y++)
        for (let x = 0; x < w; x++) {
          const i = (yOff + y) * w * 4 + x * 4;
          out.data[i] = gapColor[0];
          out.data[i + 1] = gapColor[1];
          out.data[i + 2] = gapColor[2];
          out.data[i + 3] = 255;
        }
      yOff += gapPx;
    }
  }
  return out;
}

/** 把条带按目标高度重采样（保持宽度） */
export function resizeHeight(img: Img, h: number): Img {
  if (img.height === h) return img;
  const tmp = [0, 0, 0, 0];
  const out = makeImg(img.width, h);
  const sy = img.height / h;
  for (let y = 0; y < h; y++) {
    const srcY = (y + 0.5) * sy - 0.5;
    for (let x = 0; x < img.width; x++) {
      bilinearRGBA(img, x, srcY, tmp);
      const i = (y * img.width + x) * 4;
      out.data[i] = tmp[0];
      out.data[i + 1] = tmp[1];
      out.data[i + 2] = tmp[2];
      out.data[i + 3] = 255;
    }
  }
  return out;
}

/** 完整单格处理（供 Worker 调用） */
export function processCell(img: Img, quad: Quad | null, outW: number, outH: number, opts: FlattenOptions = { deglare: true }): Img {
  let rect: Img;
  if (quad) rect = warpQuad(img, quad, outW, outH);
  else {
    const pad = 0;
    rect = warpQuad(
      img,
      [
        { x: pad, y: pad },
        { x: img.width - 1 - pad, y: pad },
        { x: img.width - 1 - pad, y: img.height - 1 - pad },
        { x: pad, y: img.height - 1 - pad },
      ],
      outW,
      outH,
    );
  }
  let out = rect;
  if (opts.deglare) out = removeGlare(out, 0.85);
  if (opts.whiteBalance !== false) out = whiteBalance(out);
  out = flattenIllumination(out, opts.shadingSigma ?? 0.12);
  if (opts.colorRef) {
    const ref = { mean: [opts.colorRef[0], opts.colorRef[1], opts.colorRef[2]] as [number, number, number], std: [opts.colorRef[3], opts.colorRef[3], opts.colorRef[3]] as [number, number, number] };
    out = matchToReference(out, ref);
  }
  return out;
}
