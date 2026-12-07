
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,writeFileSync} from "node:fs";
import {setTimeout as sleep} from "node:timers/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import puppeteer from "puppeteer-core";
const [dataset,folder=process.cwd(),edition="dev"]=process.argv.slice(2);
if (!dataset) throw new Error("Usage: node tools/smoke-ember-captures.mjs <dataset> [extracted-package] [internal|demo]");
const truth=JSON.parse(readFileSync(new URL("../tests/fixtures/ember-capture-truth.json",import.meta.url),"utf8"));
const floors=Object.fromEntries(readdirSync(dataset).map(name=>[{"\u4e09":3,"\u56db":4,"\u4e94":5}[name[0]],name]));
const listener=net.createServer();await new Promise(r=>listener.listen(0,"127.0.0.1",r));const port=listener.address().port;await new Promise(r=>listener.close(r));
const profile=mkdtempSync(path.join(os.tmpdir(),"lcb-ember-smoke-"));
const args=["--user-data-dir="+profile,"--remote-debugging-port="+port,"--disable-renderer-backgrounding","--disable-background-timer-throttling","--disable-backgrounding-occluded-windows","--disable-features=CalculateNativeWinOcclusion"];
const exe=edition==="dev"?path.resolve("node_modules/electron/dist/electron.exe"):path.join(folder,"LCB Assistant "+(edition==="demo"?"Demo":"Internal")+".exe");
const child=spawn(exe,edition==="dev"?[folder,...args]:args,{windowsHide:true,stdio:"ignore"});
let browser;
let captureWindow;
try{
 for(let n=0;n<90&&!browser;n++)try{browser=await puppeteer.connect({browserURL:"http://127.0.0.1:"+port,protocolTimeout:30000});}catch{await sleep(200);}
 assert.ok(browser);
 let page;
 for(let n=0;n<90&&!page;n++){page=(await browser.pages()).find(p=>p.url().startsWith("http://127.0.0.1:"));if(!page)await sleep(200);}
 assert.ok(page);
 const errors=[];page.on("pageerror",error=>errors.push(error.message));
 const failures=[];
 await page.waitForFunction(()=>window.LCBCommand && (document.querySelector(".map-node")
   || document.querySelector("#saveSlots button:not(:disabled)")),{polling:50});
 await page.evaluate(()=>{if(document.querySelector("#saveMenu")?.open)document.querySelector("#saveSlots button:not(:disabled)")?.click();});
 await page.waitForSelector(".map-node");
 for(const expected of truth.cases){
  const {floor,file}=expected;
  await page.evaluate(async(f)=>{
   await window.LCBCommand.execute("floor "+f);
   if(f===4) await window.LCBCommand.execute("map set 4a");
   const rec=document.querySelector("#recognitionMode");rec.value="screenshot";rec.dispatchEvent(new Event("change",{bubbles:true}));
   window.result=null;window.addEventListener("lcb:recognition-updated",e=>{window.result=e.detail.snapshot;},{once:true});
  },floor);
  await (await page.$("#screenshotInput")).uploadFile(path.join(dataset,floors[floor],file));
  await page.waitForFunction(()=>document.querySelector("#screenshotInput").value==="",{polling:50,timeout:25000});
  const result=await page.evaluate(async()=>{
   const o=window.LCBRecognition.getLastObservation();
   if(!o)return {status:document.querySelector("#recognitionStatus").textContent};
   const apply=await window.LCBCommand.execute("recognition apply");
   return {mode:o.mapLayer,main:o.map.constructionId,side:o.sideMap.constructionId,count:o.sideMap.nodeCount,player:o.sideMap.player?.nearestNode?.id,
    nodes:o.sideMap.nodes?.map(n=>[n.id,n.semanticType,n.point]),top:o.sideMap.candidates.map(c=>[c.id,c.score,c.margin]),offset:o.sideMap.verticalOffset,
    status:document.querySelector("#recognitionStatus").textContent,selector:document.querySelector("#sideConstructionSelect").value,apply:apply.ok,
    mainSelection:document.querySelector("#constructionSelect").value, renderedSide:document.querySelectorAll("[data-side-node]").length};
  });
  try {
  assert.equal(result.apply,true,`${floor}/${file} synchronization: ${JSON.stringify(result)}`);
  assert.equal(result.side,expected.construction,`${floor}/${file} construction: ${JSON.stringify(result)}`);
  assert.equal(result.selector,expected.construction,`${floor}/${file} selector`);
  assert.equal(result.count,Object.keys(expected.slots).length,`${floor}/${file} node count`);
  assert.ok(["main", "ember"].includes(result.mode), JSON.stringify(result));
  if (Number.isFinite(expected.verticalOffset)) assert.equal(result.offset, expected.verticalOffset, "relative ember height");
  if(result.mode==="ember") assert.equal(result.main,null);
  if(floor===3 && file==="002.jpg") assert.equal(result.main,"3e");
  if(floor===4 && file==="005.jpg") {
    assert.equal(result.main,"4f");
    assert.equal(result.mainSelection,"4f");
    assert.equal(result.renderedSide,result.count);
  }
  for(const [id,type,point] of result.nodes){
   const [,row,column]=/r(\d)-c(\d)$/.exec(id);
   const key=`r${row}c${column}`;
   assert.equal(type,expected.slots[key],`${floor}/${file} ${key} type`);
   const [x,y]=expected.origin;
   assert.ok(Math.hypot(point.x-x-(Number(column)-1)*expected.pitch,point.y-y-(Number(row)-1)*expected.pitch)<=truth.positionTolerancePixels,`${floor}/${file} ${key} position`);
  }
  console.log(JSON.stringify({floor,file,mode:result.mode,construction:result.side,nodes:result.count}));
  } catch (error) {
    failures.push({floor,file,message:error.message,result});
  }
 }
 assert.deepEqual(errors,[]);
 if(failures.length) console.error(JSON.stringify(failures));
 assert.equal(failures.length,0);

 // Verify automatic recognition and rendering on both sides of the main-map datum.
 const offsetImage = readFileSync(path.join(dataset, floors[4], "017.jpg")).toString("base64");
 for (const shift of [0, -337]) {
   await page.evaluate(() => window.LCBCommand.execute("floor 4"));
   await page.evaluate(async (photo, shift) => {
     const image = new Image();
     image.src = "data:image/jpeg;base64," + photo;
     await image.decode();
     const canvas = document.createElement("canvas");
     canvas.width = image.width;
     canvas.height = image.height;
     const ctx = canvas.getContext("2d");
     ctx.drawImage(image, 0, 0);
     if (shift) {
       const [x, y, width, height] = [1660, 500, 550, 485];
       ctx.fillStyle = "#111516";
       ctx.fillRect(x, y, width, height);
       ctx.drawImage(image, x, y, width, height, x, y + shift, width, height);
     }
     const blob = await new Promise(resolve => canvas.toBlob(resolve));
     const transfer = new DataTransfer();
     transfer.items.add(new File([blob], "ember-offset.png", { type: "image/png" }));
     const input = document.querySelector("#screenshotInput");
     input.files = transfer.files;
     input.dispatchEvent(new Event("change", { bubbles: true }));
   }, offsetImage, shift);
   await page.waitForFunction(() => !document.querySelector("#screenshotInput").value, { timeout: 25000 });
   const result = await page.evaluate(async () => {
     const observation = window.LCBRecognition.getLastObservation();
     const applied = await window.LCBCommand.execute("recognition apply");
     const y = selector => Number(document.querySelector(selector)?.getAttribute("cy"));
     const mainTop = y('.map-nodes [data-node^="f4-r1-"] .node-hit');
     const mainNext = y('.map-nodes [data-node^="f4-r2-"] .node-hit');
     const sideTop = y('[data-side-node="S4.2-r1-c1"] .node-hit');
     return { applied: applied.ok, construction: observation?.sideMap?.constructionId,
       offset: observation?.sideMap?.verticalOffset, renderedRows: (sideTop - mainTop) / (mainNext - mainTop) };
   });
   assert.equal(result.applied, true);
   assert.equal(result.construction, "S4.2");
   assert.equal(result.offset, shift ? -1 : 1);
   assert.ok(Math.abs(result.renderedRows - (1 + result.offset)) < .01, JSON.stringify(result));
   console.log(JSON.stringify({ scenario: "ember vertical offset", shift, ...result }));
 }
 assert.deepEqual(errors, []);

 const notice = await page.$eval(edition === "demo" ? ".demo-notice" : ".internal-build-notice", el => el.textContent).catch(() => null);
 if (edition === "demo") assert.equal(notice, "没那么内部demo测试版，请勿泄露🤫🤫🤫");
 if (edition === "internal") assert.equal(notice, "比较内部测试版，请勿外传🤫🤫🤫");

 const legacy = path.resolve(dataset, "../示例/3f.png");
 await page.evaluate(async () => {
   await window.LCBCommand.execute("floor 1");
   const noHunter = await window.LCBCommand.execute("hunter spawn");
   if (noHunter.ok) throw new Error("第一层生成了追猎者");
 });
 await (await page.$("#screenshotInput")).uploadFile(legacy);
 await page.waitForFunction(() => !document.querySelector("#screenshotInput").value, { timeout: 25000 });
 assert.equal(await page.evaluate(() => window.LCBRecognition.getLastObservation()?.map?.constructionId), "3f");
 console.log(JSON.stringify({ scenario: "safe-floor and legacy screenshot", construction: "3f" }));

 if (process.env.LCB_EMBER_TEST_WINDOW === "1") {
   const photo = readFileSync(path.join(dataset, floors[4], "005.jpg")).toString("base64");
   const title = "LCB Ember QA Window " + process.pid;
   const sourceApp = path.join(profile, "fixture-source");
   mkdirSync(sourceApp);
   const fixture = path.join(sourceApp, "ember-window.html");
   const nextFrame = path.join(sourceApp, "next-frame.jpg");
   const changeFrame = path.join(sourceApp, "change-frame");
   const frameChanged = path.join(sourceApp, "frame-changed");
   writeFileSync(fixture, `<title>${title}</title><style>html{background:#000}body{margin:0}img{width:100vw;height:100vh;object-fit:contain}</style><img src="data:image/jpeg;base64,${photo}">`);
   writeFileSync(nextFrame, readFileSync(path.join(dataset, floors[3], "002.jpg")));
   writeFileSync(path.join(sourceApp, "package.json"), JSON.stringify({ name: "ember-window-fixture", main: "main.cjs" }));
   writeFileSync(path.join(sourceApp, "main.cjs"), `
     const { app, BrowserWindow } = require("electron");
     const fs = require("node:fs");
     let fixtureWindow;
     app.whenReady().then(async () => {
       fixtureWindow = new BrowserWindow({width:1280,height:720,useContentSize:true,title:${JSON.stringify(title)},
         show:false,backgroundColor:"#000",webPreferences:{backgroundThrottling:false}});
       await fixtureWindow.loadFile(${JSON.stringify(fixture)});
       fixtureWindow.show();
       const timer = setInterval(async () => {
         if (!fs.existsSync(${JSON.stringify(changeFrame)})) return;
         clearInterval(timer);
         await fixtureWindow.webContents.executeJavaScript("document.querySelector('img').src = './next-frame.jpg'; document.querySelector('img').decode()");
         fixtureWindow.webContents.invalidate();
         fs.writeFileSync(${JSON.stringify(frameChanged)}, "");
       }, 100);
     });
   `);
   captureWindow = spawn(path.resolve("node_modules/electron/dist/electron.exe"), [sourceApp, "--user-data-dir=" + path.join(profile, "capture")], { stdio: "ignore" });
   await page.evaluate(async () => {
     await window.LCBCommand.execute("floor 4");
     await window.LCBCommand.execute("map set 4a");
     const field = document.querySelector("#recognitionMode");
     field.value = "auto";
     field.dispatchEvent(new Event("change", { bubbles: true }));
     document.querySelector("#autoApplyRecognition").checked = false;
     window.captureUpdates = [];
     window.addEventListener("lcb:recognition-updated", event => {
       window.captureUpdates.push(event.detail.snapshot);
     });
   });
   let sources = [];
   for(let attempt=0;attempt<15;attempt++){
     sources=await page.evaluate(()=>window.LCBDesktop.listWindows());
     if(sources.some(source=>source.title === title)) break;
     await sleep(500);
   }
   assert.ok(sources.some(source=>source.title === title), JSON.stringify({ sourceExit: captureWindow.exitCode, sources: sources.map(source=>source.title) }));
   await page.evaluate(() => document.querySelector("#refreshWindowsButton").click());
   await page.waitForFunction((title) => [...document.querySelector("#windowSourceSelect").options].some(option => option.textContent.endsWith(title)), { timeout: 12000 }, title);
   await page.evaluate((title) => {
     const select = document.querySelector("#windowSourceSelect");
     select.value = [...select.options].find(option => option.textContent.endsWith(title)).value;
     select.dispatchEvent(new Event("change", { bubbles: true }));
     document.querySelector("#toggleMonitorButton").click();
   }, title);
   try {
     await page.waitForFunction(() => document.querySelector("#windowCaptureStatus").textContent.startsWith("窗口已连接") &&
       !document.querySelector("#recognitionDialog").open &&
       !document.querySelector("#captureLiveFrameButton").disabled, { timeout: 15000 });
     await sleep(900);
     assert.equal(await page.evaluate(() => window.captureUpdates.length), 0, "connecting alone must leave the map untouched");
     const captureButton = await page.$("#captureLiveFrameButton");
     const bounds = await captureButton.boundingBox();
     const { width, height } = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
     const right = width - bounds.x - bounds.width;
     const bottom = height - bounds.y - bounds.height;
     assert.ok(right >= 0 && right < 30 && bottom >= 0 && bottom < 30, "capture button is visible at the bottom right");
     await captureButton.click();
     await page.waitForFunction(() => window.captureUpdates.at(-1)?.constructionId === "4f"
       && window.captureUpdates.at(-1)?.sideConstructionId === "S4.1", { timeout: 25000 });
     await page.waitForFunction(() => document.querySelector("#windowCaptureStatus").textContent.includes("余烬 S4.1"));
     writeFileSync(changeFrame, "");
     for (let attempt = 0; attempt < 40; attempt++) {
       try { readFileSync(frameChanged); break; }
       catch (error) { if (attempt === 39) throw error; }
       await sleep(100);
     }
     await sleep(400);
     assert.equal(await page.evaluate(() => window.captureUpdates.length), 1, "a changed window frame must wait for a click");
     await captureButton.click();
     await page.waitForFunction(() => document.querySelector("#windowCaptureStatus").textContent.startsWith("已同步构造 3e "), { timeout: 20000 });
     assert.deepEqual(await page.evaluate(() => window.captureUpdates.map(snapshot =>
       [snapshot.constructionId, snapshot.sideConstructionId])), [["4f", "S4.1"], ["3e", "S3.3"]]);
   } catch (error) {
     const diagnostic = await page.evaluate(() => {
       const result = window.LCBRecognition.getLastObservation();
       return { status: document.querySelector("#recognitionStatus").textContent, layer: result?.mapLayer,
         main: result?.map?.constructionId, side: result?.sideMap?.constructionId, frame: result?.frame,
         top: result?.constructionCandidates?.slice(0, 2).map(({ id, score, ambiguous }) => ({ id, score, ambiguous })),
         mapPresence: result?.diagnostics?.nativeOcr?.mapPresence, warnings: result?.diagnostics?.warnings };
     });
     throw new Error(JSON.stringify(diagnostic), { cause: error });
   }
   await page.evaluate(() => document.querySelector("#toggleMonitorButton").click());
   console.log(JSON.stringify({ scenario: "persistent window connection and click-to-sync", constructions: [["4f", "S4.1"], ["3e", "S3.3"]] }));
 }

 if (process.env.LCB_EMBER_REPORT) {
   const report = [];
   await page.evaluate(() => {
     document.querySelector("#autoApplyRecognition").checked = false;
     const mode = document.querySelector("#recognitionMode");
     mode.value = "screenshot";
     mode.dispatchEvent(new Event("change", { bubbles: true }));
   });
   for (const floor of [3, 4, 5]) {
     await page.evaluate(async (floor) => {
       await window.LCBCommand.execute("floor " + floor);
     }, floor);
     const dir = path.join(dataset, floors[floor]);
     for (const file of readdirSync(dir).filter((name) => /\.(?:jpe?g|png)$/i.test(name)).sort()) {
       await (await page.$("#screenshotInput")).uploadFile(path.join(dir, file));
       await page.waitForFunction(() => !document.querySelector("#screenshotInput").value, { polling: 50, timeout: 25000 });
       const result = await page.evaluate(() => {
         const { sideMap, frame } = window.LCBRecognition.getLastObservation();
         return { construction: sideMap.constructionId, confidence: sideMap.confidence, frame,
           nodes: sideMap.nodes.map(({ id, point, semanticType, confidence }) => ({ id, point, semanticType, confidence })),
           candidates: sideMap.candidates.map(({ id, score, margin }) => ({ id, score, margin })) };
       });
       const expected = truth.cases.find((item) => item.floor === floor && item.file === file);
       report.push({ floor, file, independentlyReviewed: Boolean(expected), ...result });
     }
     writeFileSync(process.env.LCB_EMBER_REPORT, JSON.stringify(report, null, 2) + "\n");
     console.log(JSON.stringify({ scenario: "corpus replay", floor, samples: report.filter((item) => item.floor === floor).length }));
   }
 }
}finally{
 captureWindow?.kill();
 await browser?.close().catch(()=>{});
 if(child.exitCode===null)child.kill();
}
