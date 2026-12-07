// Regenerate clipped captures using the source skeleton, with a fixed orthographic camera for each clip.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import puppeteer from "puppeteer-core";
const root = path.resolve("outputs/hunter-clip-audit");
const models = JSON.parse(fs.readFileSync(path.join(root,"upstream/models.json")));
const manifest = JSON.parse(fs.readFileSync("config/assets.json"));
const records = new Map();
function collect(value, slot = "") {
  if (!value || typeof value !== "object") return;
  if (value.mime === "video/webm" && value.path) {
    const entries = records.get(value.path) || [];
    entries.push({slot,record:value}); records.set(value.path,entries);
  } else for (const [key,child] of Object.entries(value)) collect(child,key);
}
collect(manifest.enemies);
const launch = {executablePath:process.env.LCB_BROWSER_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",headless:true,
  args:["--enable-unsafe-swiftshader","--disable-background-timer-throttling"]};
const browser = await puppeteer.launch(launch);
fs.mkdirSync(path.join(root,"renders"),{recursive:true});
try {
  for (const [id,config] of Object.entries(models)) {
    if (process.argv.length>2 && !process.argv.slice(2).includes(id)) continue;
    const page = await browser.newPage();
    try {
      await page.goto("http://127.0.0.1:4173/outputs/hunter-clip-audit/upstream/models.json");
      await page.addScriptTag({url:"/outputs/hunter-clip-audit/upstream/spine-webgl.js"});
      const actions = await page.evaluate(async ({id,config})=>{
        const canvas = document.createElement("canvas");canvas.width=canvas.height=384;
        const gl = canvas.getContext("webgl",{alpha:true,premultipliedAlpha:true,preserveDrawingBuffer:true,antialias:true});
        const scene = new spine.webgl.SceneRenderer(canvas,gl);
        const mgr = new spine.webgl.AssetManager(gl,"/outputs/hunter-clip-audit/upstream/"+id+"/");
        await Promise.all([new Promise((ok,fail)=>mgr.loadBinary("model.skel",ok,fail)),new Promise((ok,fail)=>mgr.loadTextureAtlas("model.atlas",ok,fail))]);
        const bytes=mgr.get("model.skel");
        const loader=new spine.AtlasAttachmentLoader(mgr.get("model.atlas"));
        const data=bytes[0]===123 ? new spine.SkeletonJson(loader).readSkeletonData(JSON.parse(new TextDecoder().decode(bytes))) : new spine.SkeletonBinary(loader).readSkeletonData(bytes);
        const skel=new spine.Skeleton(data);
        if(config.skin && data.findSkin(config.skin)) skel.setSkinByName(config.skin);
        let anim,frames,fps=30,camera;
        function pose(i) {
          skel.setToSetupPose();
          anim.apply(skel,0,i/fps,false,[],1,spine.MixBlend.replace,spine.MixDirection.mixIn);
          skel.updateWorldTransform();
        }
        window.prepare=(name,origin)=>{
          anim=data.findAnimation(name); frames=Math.max(1,Math.ceil(anim.duration*fps));
          let left=Infinity,right=-Infinity,bottom=Infinity,top=-Infinity;
          const off=new spine.Vector2(),size=new spine.Vector2();
          for(let i=0;i<frames;i++) {
            pose(i);skel.getBounds(off,size,[]);
            if(!Number.isFinite(off.x+off.y+size.x+size.y) || size.x<=0 || size.y<=0)continue;
            left=Math.min(left,off.x);right=Math.max(right,off.x+size.x);bottom=Math.min(bottom,off.y);top=Math.max(top,off.y+size.y);
          }
          if (left===Infinity) return null;
          if (origin) {
            left=Math.min(left,origin.x); right=Math.max(right,origin.x);
            bottom=Math.min(bottom,origin.y); top=Math.max(top,origin.y);
          }
          const span=Math.max(right-left,top-bottom)*1.08;
          camera={x:(left+right)/2,y:(bottom+top)/2,span};
          scene.camera.setViewport(span,span);scene.camera.position.set(camera.x,camera.y,0);
          return {camera,frames,fps};
        };
        window.framePNG=(start,end)=>{
          const png=[];
          for(let i=start;i<end;i++){
            pose(i);gl.viewport(0,0,canvas.width,canvas.height);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);
            scene.begin();scene.drawSkeleton(skel,false);scene.end();
            png.push(canvas.toDataURL("image/png").split(",")[1]);
          }
          return png;
        };
        return data.animations.map(a=>a.name);
      },{id,config});
      const pathModels=JSON.parse(fs.readFileSync(path.join(root,"upstream/path-models.json")));
      const paths=Object.keys(pathModels).filter(p=>pathModels[p]===id);
      const inventory={};
      for(const p of paths) {
        const names=records.get(p).flatMap(({slot,record})=>[
          record.sourceAsset?.match(/-战斗-(.+?)-x\d+\.webm$/i)?.[1],record.sourceName,slot
        ]).filter(Boolean);
        const action=names.map(n=>actions.find(a=>a.toLowerCase()===n.toLowerCase())).find(Boolean);
        inventory[p]=action || null;
      }
      const out=path.join(root,"renders",id);fs.mkdirSync(out,{recursive:true});
      fs.writeFileSync(path.join(out,"inventory.json"),JSON.stringify({actions,inventory},null,2));
      for(const action of new Set(Object.values(inventory).filter(Boolean))){
        const stem=action.toLowerCase().replace(/[^a-z0-9_-]/g,"_");
        const destination=path.join(out,stem);
        let origin=null;
        const metaPath=destination+".json";
        const planPath=path.join(root,"calibration.json");
        const row=fs.existsSync(planPath) ? Object.values(JSON.parse(fs.readFileSync(planPath))).find(v=>v.model===id&&v.action===action) : null;
        if(fs.existsSync(metaPath)){
          const previous=JSON.parse(fs.readFileSync(metaPath));
          if(row && [row.anchor.x,row.anchor.y].some(n=>n<0 || n>384) && !previous.paddedForOrigin){
            origin={x:previous.camera.x+(row.anchor.x/384-.5)*previous.camera.span,y:previous.camera.y+(.5-row.anchor.y/384)*previous.camera.span};
          } else if(previous.outline==="coverage-v1" && (!row || Math.abs(previous.spriteScale-row.scale)<.001))continue;
          if(!origin && previous.paddedForOrigin)origin=previous.paddedForOrigin;
        }
        const data=await page.evaluate((action,origin)=>window.prepare(action,origin),action,origin);
        if(data){
          data.spriteScale=row?.scale??.84;
          if(origin===true && row) throw Error("旧版原点元数据需要迁移");
          if(origin)data.paddedForOrigin=origin;
        }
        if(!data)continue;
        const python=process.env.LCB_CV_PYTHON || "desktop/bin/.build/venv/Scripts/python.exe";
        const encoder=spawn(python,["-X","utf8","tools/qa/encode-hunter-frames.py",destination,JSON.stringify(data)],{stdio:["pipe","ignore","inherit"],windowsHide:true});
        const done=once(encoder,"close");
        for(let i=0;i<data.frames;i+=8) {
          const pngs=await page.evaluate((i,n)=>window.framePNG(i,n),i,Math.min(i+8,data.frames));
          for(const png of pngs) if(!encoder.stdin.write(png+"\n"))await once(encoder.stdin,"drain");
        }
        encoder.stdin.end();
        const [code]=await done;if(code!==0)throw Error("编码失败 "+id+"/"+action);
      }
      console.log(id,paths.length,"clips",Object.values(inventory).filter(Boolean).length,"mapped");
    } finally { await page.close(); }
  }
} finally { await browser.close(); }
