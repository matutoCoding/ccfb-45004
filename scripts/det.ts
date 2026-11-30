import { resolve } from 'node:path';
import sharp from 'sharp';
import { writeFileSync } from 'node:fs';
import { detectCellGrid } from '../src/core/processing';
const dir = resolve(import.meta.dirname ?? '.', '..', 'tmp');
const raw = await sharp(resolve(dir,'sample-box.png')).raw().toBuffer({resolveWithObject:true});
const img = { data: new Uint8ClampedArray(raw.data), width: raw.info.width, height: raw.info.height };
console.time('detect');
const grid = detectCellGrid(img);
console.timeEnd('detect');
console.log('cols,rows', grid.cols, grid.rows, 'cells', grid.cells.length);
console.log('colLines', grid.colLines.map(v=>v.toFixed(1)).join(','));
console.log('rowLines', grid.rowLines.map(v=>v.toFixed(1)).join(','));
for (const c of grid.cells) console.log('cell', c.row, c.col, JSON.stringify(c.box), 'conf', c.confidence.toFixed(2), 'quad', !!c.quad);
// draw overlay
const out = Buffer.from(img.data);
for (const c of grid.cells) {
  const {x,y,w,h}=c.box;
  for (let t=0;t<3;t++){ for(let px=x;px<x+w;px++){for(const py of [y+t,y+h-1-t]){const i=(py*img.width+px)*4;out[i]=255;out[i+1]=0;out[i+2]=0;}}
  for(let py=y;py<y+h;py++){for(const px of [x+t,x+w-1-t]){const i=(py*img.width+px)*4;out[i]=255;out[i+1]=0;out[i+2]=0;}}}
  if (c.quad) { const q=c.quad; for(let k=0;k<4;k++){const a=q[k],b=q[(k+1)%4]; const n=Math.ceil(Math.hypot(b.x-a.x,b.y-a.y)); for(let s=0;s<n;s++){const px=Math.round(a.x+(b.x-a.x)*s/n), py=Math.round(a.y+(b.y-a.y)*s/n); if(px<0||py<0||px>=img.width||py>=img.height)continue; const i=(py*img.width+px)*4; out[i]=0;out[i+1]=255;out[i+2]=0;}}}
}
writeFileSync(resolve(dir,'detect.png'), await sharp(out,{raw:{width:img.width,height:img.height,channels:4}}).png().toBuffer());
