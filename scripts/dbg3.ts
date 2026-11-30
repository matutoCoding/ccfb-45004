import { resolve } from 'node:path';
import sharp from 'sharp';
import { grayFrom, blurGray, connectedComponents } from '../src/core/image';
const dir = resolve(import.meta.dirname ?? '.', '..', 'tmp');
const { data, info } = await sharp(resolve(dir,'sample-box.png')).raw().toBuffer({resolveWithObject:true});
const W=info.width,H=info.height;
const img={data:new Uint8ClampedArray(data),width:W,height:H};
const scale = Math.min(1, 1100/Math.max(W,H));
const sw=Math.round(W*scale), sh=Math.round(H*scale);
const g=grayFrom(img); // note: det downsamples first; approximate check at full res
const local=blurGray(g,W,H,Math.max(6,Math.round(Math.max(W,H)*0.05)));
const sorted=Float32Array.from(g).sort(); const pageBg=sorted[Math.floor(sorted.length*0.9)]||0.9;
console.log('pageBg',pageBg);
for(const [x,y] of [[100,420],[600,420],[1000,420],[100,600],[600,600]] as const){
  const i=y*W+x;
  console.log(x,y,'lum',g[i].toFixed(3),'local',local[i].toFixed(3),'diff',(local[i]-g[i]).toFixed(3));
}
