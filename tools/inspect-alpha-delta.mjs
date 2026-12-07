import { spawn } from 'node:child_process';
const [source, output] = process.argv.slice(2); const w=1000,h=1000,px=w*h, bytes=px*4;
async function decode(file){const p=spawn('ffmpeg',['-hide_banner','-loglevel','error','-i',file,'-f','rawvideo','-pix_fmt','rgba','pipe:1']);const a=[];for await(const c of p.stdout)a.push(c);return Buffer.concat(a)}
const [a,b]=await Promise.all([decode(source),decode(output)]); const frames=Math.min(a.length,b.length)/bytes|0;
for(let f=0;f<frames;f+=10){const seen=new Uint8Array(px), stack=new Uint32Array(px), comps=[];let count=0;
 for(let p=0;p<px;p++){if(seen[p]||a[f*bytes+p*4+3]!==0||b[f*bytes+p*4+3]===0)continue;let top=0,n=0,minX=w,minY=h,maxX=0,maxY=0;stack[top++]=p;seen[p]=1;
  while(top){const q=stack[--top],x=q%w,y=q/w|0;n++;minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y);for(const [dx,dy] of [[1,0],[-1,0],[0,1],[0,-1]]){const nx=x+dx,ny=y+dy;if(nx<0||nx>=w||ny<0||ny>=h)continue;const np=ny*w+nx;if(!seen[np]&&a[f*bytes+np*4+3]===0&&b[f*bytes+np*4+3]>0){seen[np]=1;stack[top++]=np}}}
  if(n>8)comps.push({n,minX,minY,maxX,maxY});
 }
 comps.sort((x,y)=>y.n-x.n); if(comps.length)console.log(JSON.stringify({frame:f,components:comps.slice(0,10)}));
}
