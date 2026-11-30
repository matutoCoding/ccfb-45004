/**
 * 纯 TS 图像处理工具。所有函数都基于 { data: RGBA, width, height } 的字节缓冲，
 * 既可在 Web Worker 中运行，也可在 Node 测试中运行。
 */

export interface Img {
  data: Uint8ClampedArray; // RGBA
  width: number;
  height: number;
}

export function makeImg(width: number, height: number, fill: [number, number, number, number] = [0, 0, 0, 255]): Img {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = fill[0];
    data[i * 4 + 1] = fill[1];
    data[i * 4 + 2] = fill[2];
    data[i * 4 + 3] = fill[3];
  }
  return { data, width, height };
}

export function cloneImg(img: Img): Img {
  return { data: new Uint8ClampedArray(img.data), width: img.width, height: img.height };
}

export function grayFrom(img: Img): Float32Array {
  const n = img.width * img.height;
  const g = new Float32Array(n);
  const d = img.data;
  for (let i = 0; i < n; i++) {
    // Rec.709 亮度
    g[i] = (0.2126 * d[i * 4] + 0.7152 * d[i * 4 + 1] + 0.0722 * d[i * 4 + 2]) / 255;
  }
  return g;
}

export function saturationAt(img: Img, x: number, y: number): number {
  const i = (y * img.width + x) * 4;
  const r = img.data[i],
    g = img.data[i + 1],
    b = img.data[i + 2];
  const mx = Math.max(r, g, b),
    mn = Math.min(r, g, b);
  return mx === 0 ? 0 : (mx - mn) / mx;
}

/** 可分离盒式模糊（灰度） */
export function boxBlurGray(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  const r = Math.max(0, Math.round(radius));
  if (r === 0) return src.slice();
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const win = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    let sum = 0;
    for (let x = -r; x <= r; x++) sum += src[y * w + clampInt(x, 0, w - 1)];
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = sum / win;
      const xadd = clampInt(x + r + 1, 0, w - 1);
      const xsub = clampInt(x - r, 0, w - 1);
      sum += src[y * w + xadd] - src[y * w + xsub];
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = -r; y <= r; y++) sum += tmp[clampInt(y, 0, h - 1) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum / win;
      const yadd = clampInt(y + r + 1, 0, h - 1);
      const ysub = clampInt(y - r, 0, h - 1);
      sum += tmp[yadd * w + x] - tmp[ysub * w + x];
    }
  }
  return out;
}

/** 高斯近似（三次盒式） */
export function blurGray(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  const r = Math.max(1, Math.round(sigma * 1.2));
  let cur = boxBlurGray(src, w, h, r);
  cur = boxBlurGray(cur, w, h, r);
  return boxBlurGray(cur, w, h, r);
}

export function clampInt(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x | 0;
}

export function bilinearGray(g: Float32Array, w: number, h: number, x: number, y: number): number {
  if (x < 0 || y < 0 || x > w - 1 || y > h - 1) return 0;
  const x0 = x | 0,
    y0 = y | 0;
  const x1 = Math.min(x0 + 1, w - 1),
    y1 = Math.min(y0 + 1, h - 1);
  const fx = x - x0,
    fy = y - y0;
  return (
    g[y0 * w + x0] * (1 - fx) * (1 - fy) +
    g[y0 * w + x1] * fx * (1 - fy) +
    g[y1 * w + x0] * (1 - fx) * fy +
    g[y1 * w + x1] * fx * fy
  );
}

/** 双线性采样 RGBA，返回 [r,g,b,a] */
export function bilinearRGBA(img: Img, x: number, y: number, out: number[]): void {
  const w = img.width,
    h = img.height;
  const x0 = Math.floor(x),
    y0 = Math.floor(y);
  if (x0 < 0 || y0 < 0 || x0 >= w - 1 || y0 >= h - 1) {
    out[0] = out[1] = out[2] = 0;
    out[3] = 0;
    return;
  }
  const fx = x - x0,
    fy = y - y0;
  const i00 = (y0 * w + x0) * 4,
    i10 = (y0 * w + x0 + 1) * 4,
    i01 = ((y0 + 1) * w + x0) * 4,
    i11 = ((y0 + 1) * w + x0 + 1) * 4;
  const d = img.data;
  for (let c = 0; c < 4; c++) {
    const v00 = d[i00 + c],
      v10 = d[i10 + c],
      v01 = d[i01 + c],
      v11 = d[i11 + c];
    out[c] = v00 * (1 - fx) * (1 - fy) + v10 * fx * (1 - fy) + v01 * (1 - fx) * fy + v11 * fx * fy;
  }
}

/** 最近邻采样 */
export function nearestRGBA(img: Img, x: number, y: number, out: number[]): void {
  const xi = Math.round(x),
    yi = Math.round(y);
  if (xi < 0 || yi < 0 || xi >= img.width || yi >= img.height) {
    out[0] = out[1] = out[2] = 0;
    out[3] = 0;
    return;
  }
  const i = (yi * img.width + xi) * 4;
  out[0] = img.data[i];
  out[1] = img.data[i + 1];
  out[2] = img.data[i + 2];
  out[3] = img.data[i + 3];
}

export interface BBox {
  x0: number;
  y0: number;
  x1: number; // 不含
  y1: number; // 不含
}

/** 连通域标记（4 邻域），返回标签图（0=背景）与各域统计 */
export function connectedComponents(
  mask: Uint8Array,
  w: number,
  h: number,
): { labels: Int32Array; comps: { id: number; area: number; bbox: BBox }[] } {
  const labels = new Int32Array(w * h);
  const comps: { id: number; area: number; bbox: BBox }[] = [];
  let next = 0;
  const stack = new Int32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    if (!mask[i] || labels[i]) continue;
    next++;
    let sp = 0;
    stack[sp++] = i;
    labels[i] = next;
    let area = 0;
    let x0 = w,
      y0 = h,
      x1 = 0,
      y1 = 0;
    while (sp > 0) {
      const p = stack[--sp];
      const px = p % w,
        py = (p / w) | 0;
      area++;
      if (px < x0) x0 = px;
      if (px > x1) x1 = px;
      if (py < y0) y0 = py;
      if (py > y1) y1 = py;
      if (px > 0) {
        const q = p - 1;
        if (mask[q] && !labels[q]) {
          labels[q] = next;
          stack[sp++] = q;
        }
      }
      if (px < w - 1) {
        const q = p + 1;
        if (mask[q] && !labels[q]) {
          labels[q] = next;
          stack[sp++] = q;
        }
      }
      if (py > 0) {
        const q = p - w;
        if (mask[q] && !labels[q]) {
          labels[q] = next;
          stack[sp++] = q;
        }
      }
      if (py < h - 1) {
        const q = p + w;
        if (mask[q] && !labels[q]) {
          labels[q] = next;
          stack[sp++] = q;
        }
      }
    }
    comps.push({ id: next, area, bbox: { x0, y0, x1: x1 + 1, y1: y1 + 1 } });
  }
  return { labels, comps };
}

/** 灰度形态学腐蚀/膨胀（方形结构元） */
export function morphGray(src: Float32Array, w: number, h: number, r: number, op: 'erode' | 'dilate'): Float32Array {
  // 分离式：先行后列
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const pick = op === 'erode' ? Math.min : Math.max;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = src[y * w + x];
      for (let k = -r; k <= r; k++) v = pick(v, src[y * w + clampInt(x + k, 0, w - 1)]);
      tmp[y * w + x] = v;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = tmp[y * w + x];
      for (let k = -r; k <= r; k++) v = pick(v, tmp[clampInt(y + k, 0, h - 1) * w + x]);
      out[y * w + x] = v;
    }
  }
  return out;
}

/** 双线性缩放 RGBA */
export function resizeImg(img: Img, w: number, h: number): Img {
  const out = makeImg(w, h);
  const tmp = [0, 0, 0, 0];
  const sx = img.width / w,
    sy = img.height / h;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      bilinearRGBA(img, (x + 0.5) * sx - 0.5, (y + 0.5) * sy - 0.5, tmp);
      const i = (y * w + x) * 4;
      out.data[i] = tmp[0];
      out.data[i + 1] = tmp[1];
      out.data[i + 2] = tmp[2];
      out.data[i + 3] = 255;
    }
  }
  return out;
}

/** 降采样（面积平均），用于金字塔 */
export function downsample2(img: Img): Img {
  const w = Math.max(1, img.width >> 1);
  const h = Math.max(1, img.height >> 1);
  const out = makeImg(w, h);
  const d = img.data,
    o = out.data;
  for (let y = 0; y < h; y++) {
    const y0 = y * 2,
      y1 = Math.min(y0 + 1, img.height - 1);
    for (let x = 0; x < w; x++) {
      const x0 = x * 2,
        x1 = Math.min(x0 + 1, img.width - 1);
      for (let c = 0; c < 3; c++) {
        o[(y * w + x) * 4 + c] =
          (d[(y0 * img.width + x0) * 4 + c] +
            d[(y0 * img.width + x1) * 4 + c] +
            d[(y1 * img.width + x0) * 4 + c] +
            d[(y1 * img.width + x1) * 4 + c]) /
          4;
      }
      o[(y * w + x) * 4 + 3] = 255;
    }
  }
  return out;
}

/** 连通域的最小外接旋转矩形（凸包 + 旋转卡壳简化版） */
export function minAreaRect(points: { x: number; y: number }[]): { cx: number; cy: number; w: number; h: number; angle: number } | null {
  if (points.length < 3) return null;
  const hull = convexHull(points);
  if (hull.length < 3) return null;
  let best: { cx: number; cy: number; w: number; h: number; angle: number; area: number } | null = null;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i],
      b = hull[(i + 1) % hull.length];
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    const c = Math.cos(-ang),
      s = Math.sin(-ang);
    let minx = Infinity,
      maxx = -Infinity,
      miny = Infinity,
      maxy = -Infinity;
    for (const p of hull) {
      const x = p.x * c - p.y * s;
      const y = p.x * s + p.y * c;
      if (x < minx) minx = x;
      if (x > maxx) maxx = x;
      if (y < miny) miny = y;
      if (y > maxy) maxy = y;
    }
    const w = maxx - minx,
      h = maxy - miny;
    const area = w * h;
    if (!best || area < best.area) {
      // 旋转回原坐标
      const cc = Math.cos(ang),
        ss = Math.sin(ang);
      const mx = (minx + maxx) / 2,
        my = (miny + maxy) / 2;
      best = { cx: mx * cc - my * ss, cy: mx * ss + my * cc, w, h, angle: ang, area };
    }
  }
  if (!best) return null;
  return { cx: best.cx, cy: best.cy, w: best.w, h: best.h, angle: best.angle };
}

export function convexHull(points: { x: number; y: number }[]): { x: number; y: number }[] {
  const pts = points.slice().sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
  if (pts.length < 3) return pts;
  const cross = (o: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: typeof pts = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: typeof pts = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/** 1D 平滑后找峰（返回峰位置与强度） */
export function findPeaks(profile: Float32Array, minDist: number, minVal: number): { index: number; value: number }[] {
  const smooth = new Float32Array(profile.length);
  const r = 2;
  for (let i = 0; i < profile.length; i++) {
    let s = 0,
      c = 0;
    for (let k = -r; k <= r; k++) {
      const j = i + k;
      if (j >= 0 && j < profile.length) {
        s += profile[j];
        c++;
      }
    }
    smooth[i] = s / c;
  }
  const peaks: { index: number; value: number }[] = [];
  for (let i = 1; i < smooth.length - 1; i++) {
    if (smooth[i] >= smooth[i - 1] && smooth[i] > smooth[i + 1] && smooth[i] >= minVal) {
      if (peaks.length === 0 || i - peaks[peaks.length - 1].index >= minDist) peaks.push({ index: i, value: smooth[i] });
    }
  }
  return peaks;
}
