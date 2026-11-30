import { resolve } from 'node:path';
import sharp from 'sharp';
const dir = resolve(import.meta.dirname ?? '.', '..', 'tmp');
const { data, info } = await sharp(resolve(dir,'sample-box.png')).raw().toBuffer({resolveWithObject:true});
const W=info.width,H=info.height;
const lum=(x:number,y:number)=>{const i=(y*W+x)*4;return (0.2126*data[i]+0.7152*data[i+1]+0.0722*data[i+2])/255;};
const sat=(x:number,y:number)=>{const i=(y*W+x)*4;const mx=Math.max(data[i],data[i+1],data[i+2]),mn=Math.min(data[i],data[i+1],data[i+2]);return mx>8?(mx-mn)/mx:0;};
// print row profile of mean luminance and saturation
for (let y=0;y<H;y+=10){
  let s=0,t=0; for(let x=0;x<W;x+=5){s+=lum(x,y);t+=sat(x,y);} 
  console.log(y, (s/(W/5)).toFixed(3), (t/(W/5)).toFixed(3));
}
