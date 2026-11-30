import { resolve } from 'node:path';
import sharp from 'sharp';
import { writeFileSync } from 'node:fs';
import { grayFrom, blurGray } from '../src/core/image';
const dir = resolve(import.meta.dirname ?? '.', '..', 'tmp');
const { data, info } = await sharp(resolve(dir,'sample-box.png')).raw().toBuffer({resolveWithObject:true});
const img = { data: new Uint8ClampedArray(data), width: info.width, height: info.height };
const W=img.width,H=img.height;
const g = grayFrom(img);
const local = blurGray(g, W, H, Math.round(Math.max(W,H)*0.03));
const out = new Uint8ClampedArray(W*H*4);
let cnt=0;
for(let i=0;i<W*H;i++){
  const d=(local[i]-g[i]);
  if (d>0.085) cnt++;
  const v = Math.max(0, Math.min(255, d*900));
  out[i*4]=v; out[i*4+1]=v; out[i*4+2]=v; out[i*4+3]=255;
}
console.log('frac', cnt/(W*H));
writeFileSync(resolve(dir,'mask.png'), await sharp(out,{raw:{width:W,height:H,channels:4}}).png().toBuffer());
// also save gray
const go = new Uint8ClampedArray(W*H*4);
for(let i=0;i<W*H;i++){const v=g[i]*255;go[i*4]=go[i*4+1]=go[i*4+2]=v;go[i*4+3]=255;}
writeFileSync(resolve(dir,'gray.png'), await sharp(go,{raw:{width:W,height:H,channels:4}}).png().toBuffer());
