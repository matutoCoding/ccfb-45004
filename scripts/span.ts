import { resolve } from 'node:path';
import sharp from 'sharp';
import { grayFrom, blurGray } from '../src/core/image';
const dir = resolve(import.meta.dirname ?? '.', '..', 'tmp');
const { data, info } = await sharp(resolve(dir,'sample-box.png')).raw().toBuffer({resolveWithObject:true});
const W=info.width,H=info.height;
const img={data:new Uint8ClampedArray(data),width:W,height:H};
const scale = Math.min(1, 1100/Math.max(W,H));
const sw=Math.round(W*scale), sh=Math.round(H*scale);
const g0=grayFrom(img); const g=new Float32Array(sw*sh);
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
console.log('sw,sh',sw,sh,'pageBg',pageBg.toFixed(3));
for(const y of [310,320,330,340,440,450,460]){
  const row=[]; let run=-1;
  for(let x=0;x<sw;x++){ if(raw[y*sw+x]&&run<0) run=x; if(!raw[y*sw+x]&&run>=0){ if(x-run>5) row.push([run,x]); run=-1;} }
  if(run>=0) row.push([run,sw]);
  console.log(y, JSON.stringify(row));
}
