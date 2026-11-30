import { resolve } from 'node:path';
import sharp from 'sharp';
import { detectCellGrid } from '../src/core/processing';
const dir = resolve(import.meta.dirname ?? '.', '..', 'tmp');
const { data, info } = await sharp(resolve(dir,'sample-box.png')).raw().toBuffer({resolveWithObject:true});
const img={data:new Uint8ClampedArray(data),width:info.width,height:info.height};
(globalThis as any).__DETECT_DEBUG = true;
const g = detectCellGrid(img);
console.log(JSON.stringify({cols:g.cols,rows:g.rows,cells:g.cells.map(c=>({r:c.row,c:c.col,box:c.box}))},null,1));
