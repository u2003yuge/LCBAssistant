// Refresh an existing Windows edition while preserving its roster, notice and native runtime.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");
const asar = require("@electron/asar");
const { collectAssetPaths } = require("./asset-paths.cjs");
const root = path.resolve(__dirname, "../..");
const read = file => fs.readFileSync(file, "utf8");
const writeJson = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
async function main() {
  assert.ok(process.argv[2], "Pass an extracted Windows edition directory");
  const folder = fs.realpathSync(process.argv[2]);
  const archive = path.join(folder, "resources/app.asar");
  const archived = name => asar.extractFile(archive, path.normalize(name)).toString("utf8");
  const previous = JSON.parse(archived("config/assets.json"));
  const oldHtml = archived("index.html");
  const notice = oldHtml.match(/<div class="(demo-notice|internal-build-notice)"[^>]*>[^<]+<\/div>/);
  const isDemo = notice?.[1] === "demo-notice" || oldHtml.includes('<body data-edition="demo">');
  assert.ok(notice || isDemo, "Cannot identify the edition");
  const publicDemo = process.argv.includes("--public-demo");
  assert.ok(!publicDemo || isDemo, "A public build must start from a Demo package");
  const { DEMO_HUNTER_IDS } = await import("../../hunters/demo-roster.mjs");
  const noticeStyle = notice && archived("styles.css").split(/\r?\n/).find(line => line.startsWith("." + notice[1] + " "));
  const manifest = JSON.parse(read(path.join(root, "config/assets.json")));
  const hunterIds = isDemo ? DEMO_HUNTER_IDS : Object.keys(previous.enemies);
  manifest.enemies = Object.fromEntries(hunterIds.map(id => {
    assert.ok(manifest.enemies[id], id);
    return [id, manifest.enemies[id]];
  }));
  const excludedEffects = publicDemo ? [
    "b6Tear", "b6TearGrowth", "lorentzLaser", "twinKingSlam", "suiArtillery",
    "blackSnakeFireball", "terminalWaveWake", "enemyC2",
  ] : [];
  const excludedAssets = collectAssetPaths(excludedEffects.map(key => manifest.effects[key]));
  for (const key of excludedEffects) delete manifest.effects[key];
  const assets = collectAssetPaths(manifest);
  assets.add("player-tools/mine-trigger.webm");
  assets.add("player-tools/mine-spent.webm");
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), "lcb-edition-"));
  const candidate = path.join(stage, "next.asar");
  const payload = path.join(stage, "payload");
  const copy = (name, options = {}) => fs.cpSync(path.join(root, name), path.join(payload, name), {recursive:true, ...options});
  try {
    // Extract only the dependency and release metadata trees inherited from this edition.
    for (const entry of asar.listPackage(archive)) {
      const name = entry.replace(/^[/\\]+/, "");
      if (!(name.startsWith("node_modules" + path.sep) || name === "package.json")) continue;
      const stat = asar.statFile(archive, name);
      if (stat.files) continue;
      const target = path.join(payload, name);
      fs.mkdirSync(path.dirname(target), {recursive:true});
      fs.writeFileSync(target, asar.extractFile(archive, name));
    }
    for (const name of ["app.js","styles.css","index.html","operator-asset-store.mjs","map-layer-layout.mjs","map-layer-runtime.mjs","player-countermeasures.mjs","ui","hunters","effects","commands","recognition","config","tools/process-asset-outline.mjs","tools/outline-distance.mjs"]) {
      copy(name, { filter: file => path.basename(file) !== "__pycache__" });
    }
    copy("desktop", {filter: file => !["bin","__pycache__"].includes(path.basename(file))});
    if (!publicDemo) {
      copy("README.md");
      copy("docs");
    }
    copy("assets", {filter: file => {
      const rel = path.relative(path.toNamespacedPath(path.join(root, "assets")), path.toNamespacedPath(file)).split(path.sep).join("/");
      const [collection, id] = rel.split("/");
      if (["enemies","operators"].includes(collection) && id && !id.includes(".") && !Object.hasOwn(manifest[collection], id)) return false;
      return !rel.endsWith(".webm") && !excludedAssets.has(rel);
    }});
    for (const rel of assets) if (rel.endsWith(".webm")) copy("assets/" + rel);
    writeJson(path.join(payload,"config/assets.json"),manifest);
    const publicHunterConfig = path.join(payload, "config/hunter.json");
    if (publicDemo) {
      const hunterConfig = JSON.parse(read(publicHunterConfig));
      const allowed = new Set(hunterIds);
      const retainIds = ids => ids.filter(id => allowed.has(id));
      hunterConfig.hunters = Object.fromEntries(Object.entries(hunterConfig.hunters).filter(([id]) => allowed.has(id)));
      hunterConfig.excludedHunterIds = retainIds(hunterConfig.excludedHunterIds || []);
      writeJson(publicHunterConfig, hunterConfig);
      for (const file of ["hunter-rates.json", "gacha.json"]) {
        const target = path.join(payload, "config", file);
        const rates = JSON.parse(read(target));
        rates.disabledHunterIds = retainIds(rates.disabledHunterIds || []);
        for (const [floor, ids] of Object.entries(rates.floorPools || {})) rates.floorPools[floor] = retainIds(ids);
        writeJson(target, rates);
      }
    } else if (!isDemo) {
      fs.writeFileSync(publicHunterConfig, archived("config/hunter.json"));
    }
    let html = read(path.join(root,"index.html"));
    html = html.replace(/<title>.*?<\/title>/, isDemo
      ? "<title>追猎模拟小程序 demo版</title>"
      : oldHtml.match(/<title>.*?<\/title>/)[0]);
    if (isDemo) html = html.replace("<body>", '<body data-edition="demo">');
    assert.ok(html.includes("</header>"));
    const editionNotice = publicDemo ? null : notice?.[0];
    fs.writeFileSync(path.join(payload,"index.html"),editionNotice ? html.replace("</header>","</header>\n    "+editionNotice) : html);
    if (editionNotice && noticeStyle) fs.appendFileSync(path.join(payload,"styles.css"),"\n"+noticeStyle+"\n");
    for(const rel of assets) assert.ok(fs.statSync(path.join(payload, "assets", rel)).isFile(),rel);
    await asar.createPackage(payload,candidate);
    for(const name of ["package.json","desktop/user-assets.cjs","ui/shortcuts.mjs","node_modules/webm-writer/WebMWriter.js",...[...assets].map(rel=>"assets/"+rel)]) assert.ok(asar.statFile(candidate,path.normalize(name)).size > 0,name);
    const packagedHtml = asar.extractFile(candidate,"index.html").toString();
    if (editionNotice) assert.ok(packagedHtml.includes(editionNotice));
    if (publicDemo) assert.ok(!packagedHtml.includes("demo-notice"));
    const backups=path.join(path.dirname(folder),"previous-archives");
    fs.mkdirSync(backups,{recursive:true});
    const backup=path.join(backups,path.basename(folder)+"-"+Date.now()+".asar");
    const next=archive+".updating";
    fs.copyFileSync(candidate,next,fs.constants.COPYFILE_EXCL);
    fs.renameSync(archive,backup);
    try { fs.renameSync(next,archive); } catch(error) { fs.renameSync(backup,archive); throw error; }
    if (publicDemo) fs.copyFileSync(publicHunterConfig, path.join(folder, "resources/config/hunter.json"));
    const hash=require("node:crypto").createHash("sha256");
    for await (const block of fs.createReadStream(archive)) hash.update(block);
    const note = [
      publicDemo ? "黑流树海 · 公开 Demo" : "黑流树海 · 2026-11-25",
      "F1 打开使用指引，Alt+K 设置快捷键。连接窗口后，点「立即同步」或按 Ctrl+Shift+F8 读取当前画面。",
      publicDemo ? "导入的角色动画和快捷键保存在当前用户档案。" : "识别调试入口使用 gamemode 1 开启。导入的角色动画和快捷键保存在当前用户档案。",
      "app.asar SHA256 " + hash.digest("hex"),
    ];
    fs.writeFileSync(path.join(folder,"WINDOW-SNAPSHOT-UPDATE.txt"),note.join("\n")+"\n");
    console.log(JSON.stringify({folder,hunters:Object.keys(manifest.enemies).length,assets:assets.size,bytes:fs.statSync(archive).size,backup}));
  } finally {
    asar.uncache(candidate);
    assert.equal(fs.realpathSync(path.dirname(stage)),fs.realpathSync(os.tmpdir()));
    fs.rmSync(stage,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
}
main().catch(error => { console.error(error); process.exitCode=1; });
