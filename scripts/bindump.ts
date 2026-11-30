import { resolve } from 'node:path';
import sharp from 'sharp';
import { writeFileSync } from 'node:fs';
import { grayFrom, blurGray, connectedComponents } from '../src/core/image';
const dir = resolve(import.meta.dirname ?? '.', '..', 'tmp');
const { data, info } = await sharp(resolve(dir,'sample-box.png')).raw().toBuffer({resolveWithObject:true});
const W=info.width,H=info.height;
const img={data:new Uint8ClampedArray(data),width:W,height:H};
const scale = Math.min(1, 1100/Math.max(W,H));
const sw=Math.round(W*scale), sh=Math.round(H*scale);
const g0 = grayFrom(img);
// simple area downsample for dump
const g=new Float32Array(sw*sh);
for(let y=0;y<sh;y++)for(let x=0;x<sw;x++){const sx=Math.floor(x/scale),sy=Math.floor(y/scale);g[y*sw+x]=g0[Math.min(H-1,sy)*W+Math.min(W-1,sx)];}
const local=blurGray(g,sw,sh,Math.max(6,Math.round(Math.max(sw,sh)*0.05)));
const sorted=Float32Array.from(g).sort(); const pageBg=sorted[Math.floor(sorted.length*0.9)]||0.9;
const raw=new Uint8Array(sw*sh);
for(let i=0;i<sw*sh;i++){
  const sx=Math.floor((i%sw)/scale), sy=Math.floor(Math.floor(i/sw)/scale);
  const j=(Math.min(H-1,sy)*W+Math.min(W-1,sx))*4;
  const r=img.data[j],gg=img.data[j+1],b=img.data[j+2];
  const mx=Math.max(r,gg,b),mn=Math.min(r,gg,b);
  const sat=mx>8?(mx-mn)/mx:0; const lum=g[i];
  raw[i]=((local[i]-lum>0.1)||(sat>0.24&&lum<pageBg*0.86))&&lum<pageBg*0.94?1:0;
}
const out=new Uint8ClampedArray(sw*sh*4);
for(let i=0;i<sw*sh;i++){const v=raw[i]?255:0;out[i*4]=v;out[i*4+1]=v;out[i*4+2]=v;out[i*4+3]=255;}
writeFileSync(resolve(dir,'bin.png'), await sharp(out,{raw:{width:sw,height:sh,channels:4}}).png().toBuffer());
// column profile of mask in the first row band y=80..95
for(let y=70;y<=100;y+=6){let s='';for(let x=0;x<sw;x+=map(1)) s+=(raw[y*sw+x]?'#':'.');console.log(y, s);}
function map(n:number){return 8;}
