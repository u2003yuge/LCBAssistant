import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
const file = process.argv[2];
const ff = spawn('ffmpeg',['-hide_banner','-loglevel','error','-i',file,'-f','rawvideo','-pix_fmt','rgba','pipe:1']);
const chunks=[]; for await (const c of ff.stdout) chunks.push(c); await new Promise(r=>ff.on('close',r));
const b=Buffer.concat(chunks), w=1000,h=1000, size=w*h*4, frames=Math.floor(b.length/size);
for(let f=0;f<frames;f++){
 const seen=new Uint8Array(w*h), comps=[]; const alpha=(p)=>b[f*size+p*4+3];
 for(let p=0;p<w*h;p++){if(seen[p]||alpha(p)===0)continue;let q=[p],n=0,minX=w,minY=h,maxX=0,maxY=0;seen[p]=1;
  for(let i=0;i<q.length;i++){let x=q[i]%w,y=(q[i]/w)|0;n++;minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y);
   for(const [dx,dy] of [[1,0],[-1,0],[0,1],[0,-1]]){let nx=x+dx,ny=y+dy;if(nx<0||nx>=w||ny<0||ny>=h)continue;let np=ny*w+nx;if(!seen[np]&&alpha(np)>0){seen[np]=1;q.push(np)}}}
  comps.push({n,minX,minY,maxX,maxY});
 }
 comps.sort((a,b)=>b.n-a.n); const small=comps.filter(c=>c.n<1000); if(comps.length>1||small.length) console.log(JSON.stringify({frame:f,components:comps.slice(0,8)}));
}
