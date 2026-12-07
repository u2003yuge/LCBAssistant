// Run once to import through the actual renderer and IPC, then reopen the same profile.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const assert = require("node:assert/strict");
const root = path.resolve(__dirname,"../..");
if (!process.versions.electron) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(),"lcb-import-qa-"));
  const project = path.resolve(process.argv[2] || root);
  const file = path.join(profile,"林间桌面-夜色-Relax-x1.webm");
  fs.copyFileSync(path.join(root,"outputs/field-guide-qa/林间测试-夜色-Relax-x1.webm"),file);
  try {
    for (const phase of ["import","restart"]) {
      const child = spawnSync(require("electron"),[__filename,profile,project,phase,file],{stdio:"inherit",windowsHide:true,timeout:90000});
      assert.equal(child.status,0,phase+" "+(child.error || ""));
    }
  } finally { fs.rmSync(profile,{recursive:true,force:true}); }
} else {
  const { app, BrowserWindow, dialog } = require("electron");
  const [profile,project,phase,file] = process.argv.slice(2);
  app.setPath("userData",profile);
  if (project.endsWith(".asar")) process.env.FFMPEG_PATH=path.join(path.dirname(project),"ffmpeg.exe");
  dialog.showOpenDialog = async () => ({canceled:false,filePaths:[file]});
  const basePath=path.join(project,"config/assets.json");
  const original=fs.readFileSync(basePath);
  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  async function check(){
    let win;
    for(let i=0;i<300;i++){
      win=BrowserWindow.getAllWindows()[0];
      if(win && await win.webContents.executeJavaScript("Boolean(window.LCBCommand)").catch(()=>false))break;
      await sleep(100);
    }
    assert.ok(win);
    const run=code=>win.webContents.executeJavaScript(code,true);
    if(phase==="import"){
      await run("document.querySelector('#importOperatorAssetsMenu').click(); document.querySelector('#chooseAssetFilesButton').click()");
      for(let i=0;i<100 && !await run("document.querySelector('#assetProcessFiles').textContent.includes('1')");i++)await sleep(50);
      await run("document.querySelector('#processAssetButton').click()");
      let status="";
      for(let i=0;i<650;i++){
        status=await run("document.querySelector('#assetProcessStatus').textContent");
        if(/失败|导入完成/.test(status))break;
        await sleep(100);
      }
      assert.match(status,/新增 1/,status);
      assert.equal((await run("window.LCBCommand.execute('bind set guide F2')")).ok,true);
      const id=await run("Object.keys(window.LCB_ASSET_MANIFEST.operators).find(k=>k.includes('林间桌面'))");
      const media=await run("window.LCB_ASSET_MANIFEST.operators["+JSON.stringify(id)+"].animations.relax.path");
      const failure=await run("(async()=>{const files=await LCBDesktop.chooseAssetFiles();try{await LCBDesktop.processAssets({mode:'import',collection:'operators',files:[...files,...files]});return ''}catch(e){return e.message}})()");
      assert.match(failure,/重复/);
      const replacement=await run("(async()=>{const files=await LCBDesktop.chooseAssetFiles();return LCBDesktop.processAssets({mode:'import',collection:'operators',files,radius:6})})()");
      assert.equal(replacement.replaced,1);
      assert.notEqual(media,await run("(async()=>(await (await fetch('/config/assets.json')).json()).operators["+JSON.stringify(id)+"].animations.relax.path)()"));
    }
    assert.match((await run("LCBCommand.execute('bind list')")).message,/guide.*F2/);
    const pixels=await run("(async()=>{const manifest=await (await fetch('/config/assets.json')).json();const id=Object.keys(manifest.operators).find(k=>k.includes('林间桌面'));const url='/assets/'+manifest.operators[id].animations.relax.path;const v=document.createElement('video');v.muted=true;await new Promise((r,j)=>{v.onloadeddata=r;v.onerror=j;v.src=url});await new Promise(r=>{v.onseeked=r;v.currentTime=.2});const c=document.createElement('canvas');c.width=c.height=80;const ctx=c.getContext('2d');ctx.drawImage(v,0,0);return [2,22,40].map(x=>[...ctx.getImageData(x,40,1,1).data]);})()");
    assert.ok(pixels[0][3]<8 && pixels[1].every(x=>x>210) && pixels[2][0]>200 && pixels[2][1]<50,JSON.stringify(pixels));
    assert.deepEqual(original,fs.readFileSync(basePath));
    console.log("PASS",phase,path.basename(project),JSON.stringify(pixels));app.exit(0);
  }
  require(path.join(project,"desktop/main.cjs"));
  app.whenReady().then(check).catch(e=>{console.error(e);app.exit(1);});
}
