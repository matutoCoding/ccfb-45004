/**
 * 检测调参样例：生成一张真实渲染的岩芯箱照片，dump 出掩膜与列剖面。
 * 用法：npx tsx scripts/detect-sample.ts [out.png]
 */
import sharp from 'sharp';
import { generateCoreTexture, renderCoreBoxPhoto, DEFAULT_PHOTO_SPEC } from '../src/core/generator';
import { detectCellGrid } from '../src/core/processing';
import { grayFrom, blurGray } from '../src/core/image';

const spec = { ...DEFAULT_PHOTO_SPEC, width: 1600, height: 1200, supersample: 1 };
const tex = generateCoreTexture({
  width: 320,
  height: 1500,
  startMm: 0,
  mmPerPixel: 2,
  radiusMm: 30,
  arcDeg: 180,
  bands: [
    { top: 0, bottom: 1.5, name: '灰岩', color: [130, 142, 144] },
    { top: 1.5, bottom: 3, name: '泥岩', color: [121, 106, 84] },
  ],
  fractures: [
    { id: 'f1', depth: 0.8, dip: 45, dipDir: 30, aperture: 2, roughness: 0.3, kind: 'open' },
    { id: 'f2', depth: 2.2, dip: 60, dipDir: 200, aperture: 3, roughness: 0.4, kind: 'filled' },
  ],
  broken: [{ top: 1.0, bottom: 1.3, severity: 0.5 }],
  frame: { a: [0, 0, -1], u: [0, 1, 0], v: [1, 0, 0] },
  seed: 7,
});
const photo = renderCoreBoxPhoto(tex, 0, 0, spec, { holeName: 'ZK1201', boxNo: 1 });
const img = { data: photo.data, width: photo.width, height: photo.height };

const t0 = Date.now();
const grid = detectCellGrid(img);
console.log('detect', Date.now() - t0, 'ms; rows', grid.rows, 'cols', grid.cols, 'cells', grid.cells.length);
for (const c of grid.cells) console.log(' cell', c.row, c.col, JSON.stringify(c.box));

// 掩膜与列剖面（第一行托盘）
const scale = Math.min(1, 1100 / Math.max(img.width, img.height));
const sw = Math.round(img.width * scale), sh = Math.round(img.height * scale);
const g = grayFrom(img);
const local = blurGray(g, sw, sh, Math.max(6, Math.round(Math.max(sw, sh) * 0.05)));
const sorted = Float32Array.from(g).sort();
const pageBg = sorted[Math.floor(sorted.length * 0.9)] || 0.9;
const rowProfile = (y0: number, y1: number) => {
  let s = '';
  for (let x = 0; x < sw; x += 6) {
    let c = 0;
    for (let y = y0; y <= y1; y += 2) {
      const i = y * sw + x;
      const lum = g[i];
      if (local[i] - lum > 0.1 && lum < pageBg * 0.94) c++;
    }
    s += (c / (Math.floor((y1 - y0) / 2) + 1)).toFixed(1).slice(0, 1);
  }
  return s;
};
console.log('mask scale', sw, sh, 'pageBg', pageBg.toFixed(3));
for (const c of grid.cells) {
  const y0 = Math.round(c.box.y * scale), y1 = Math.round((c.box.y + c.box.h) * scale);
  console.log('row', c.row, 'y', y0, y1, rowProfile(y0, y1));
}

if (process.argv[2]) {
  await sharp(Buffer.from(photo.data.buffer), { raw: { width: photo.width, height: photo.height, channels: 4 } }).png().toFile(process.argv[2]);
}
