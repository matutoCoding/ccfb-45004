import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import sharp from 'sharp';
import { DEFAULT_PHOTO_SPEC, renderCoreBoxPhoto, generateCoreTexture } from '../src/core/generator';

const dir = resolve(import.meta.dirname ?? '.', '..', 'tmp');
const spec = { ...DEFAULT_PHOTO_SPEC, width: 1400, height: 1050, seed: 7, supersample: 2 };
const tex = generateCoreTexture({
  width: 300,
  height: 1800,
  startMm: 0,
  mmPerPixel: 1.0,
  radiusMm: 30,
  arcDeg: 180,
  bands: [
    { top: 0, bottom: 3, name: 'a', color: [148, 118, 88] },
    { top: 3, bottom: 6, name: 'b', color: [104, 92, 70] },
  ],
  fractures: [
    { id: 'f1', depth: 1.2, dip: 45, dipDir: 30, aperture: 2, roughness: 0.3, kind: 'open' },
    { id: 'f2', depth: 2.4, dip: 60, dipDir: 200, aperture: 4, roughness: 0.4, kind: 'filled' },
    { id: 'f3', depth: 1.8, dip: 25, dipDir: 120, aperture: 1.5, roughness: 0.2, kind: 'open' },
  ],
  broken: [{ top: 4.2, bottom: 4.8, severity: 0.8 }],
  frame: { a: [0, 0, -1], u: [0, 1, 0], v: [1, 0, 0] },
  seed: 3,
});

const photo = renderCoreBoxPhoto(tex, 0, 0, spec);
await sharp(Buffer.from(photo.data.buffer), { raw: { width: photo.width, height: photo.height, channels: 4 } })
  .jpeg({ quality: 88 })
  .toFile(resolve(dir, 'sample-box.jpg'));

// 也导出一张纹理
await sharp(Buffer.from(tex.data.buffer), { raw: { width: tex.width, height: tex.height, channels: 4 } })
  .png()
  .toFile(resolve(dir, 'sample-texture.png'));

const png = sharp(Buffer.from(photo.data.buffer), { raw: { width: photo.width, height: photo.height, channels: 4 } }).png();
writeFileSync(resolve(dir, 'sample-box.png'), await png.toBuffer());
console.log('wrote sample', photo.cells.length, 'cells', photo.boardW, photo.boardH);
