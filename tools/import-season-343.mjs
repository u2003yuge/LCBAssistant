#!/usr/bin/env node
import { existsSync, mkdirSync, copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { processAsset, normalizeAnimationKey } from "./process-asset-outline.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sourceRoot = resolve(root, "..", "敌人动作");
const assetsRoot = resolve(root, "assets");
const manifestPath = resolve(root, "config/assets.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const folderMap = {
  "2/“三头犬”": "c4", "2/“变形者集群”": "c6", "2/“寒灾”": "c2", "2/“邪魔的利刃”": "b1", "2/杰斯顿·威廉姆斯": "c5", "2/喷气人": "jet", "2/三侠客": "b10", "2/祖巴伊达姆，从往昔来": "zuba",
  "3/“老尖牙”": "fang", "3/“异兽”熔火蜗": "beast", "3/裹骸死士": "corpse", "3/狂躁异质裂兽": "b4", "3/洛伦茨，扰动之谬": "lorentz", "3/双子骑士": "c3", "3/无阻冲锋官": "charger", "3/震风虫": "dice", "3/最后的骑士": "knight",
  "4/“复仇者”": "c7", "4/“皇帝的利刃”，追猎者": "b3", "4/“剧团喉舌”": "b9", "4/“某种存在”": "s", "4/“木裂”埃克提尔尼尔": "a1", "4/“岁”": "a3", "4/“望”": "a4", "4/“召毁者”": "summoner", "4/拟态机械": "a8", "4/双王": "a2",
  "5/“阿米娅”，炉芯终曲": "a6", "5/“不死的黑蛇”": "black-snake", "5/“死志的凝结”": "death-will", "5/“终始”": "terminal", "5/安纳斯塔西奥，赎罪者": "b7", "5/玻利瓦尔，症结之核": "a10", "5/假想敌：铳": "a7", "5/特雷西斯，黑冠尊主": "a5", "5/伊莎玛拉，腐化之心": "b6",
  "论外/“Mechanist”，机械之心": "mechanist", "论外/猎犬proto": "proto", "论外/无垠回荡克雷松": "b5",
};

function safeKey(file) {
  const moveVariant = file.match(/-Move_([AB])-x\d+\.webm$/i);
  return moveVariant ? `move_${moveVariant[1].toLowerCase()}` : normalizeAnimationKey(file, "idle").replace(/^default$/, "default");
}
function targetUnit(folderName, fileName) {
  if (folderName === "双王") return fileName.startsWith("路加萨尔古斯") ? "a2-second" : "primary";
  if (folderName === "三侠客") {
    if (fileName.startsWith("玉双剑")) return "b10-yu";
    if (fileName.startsWith("枣大刀")) return "b10-zao";
  }
  if (folderName === "双子骑士") return fileName.startsWith("腐败骑士") ? "c3-second" : "primary";
  if (folderName === "“Mechanist”，机械之心") return fileName.startsWith("结构性原理") ? "mechanist-partner" : "primary";
  if (folderName === "“召毁者”" && fileName.startsWith("高能源石虫")) return "summon";
  return "primary";
}
function assetRecord(path, key, source) {
  const record = { path: relative(assetsRoot, path).replaceAll("\\", "/"), mime: "video/webm", sourceName: key, sourceAsset: source, outlineProcessed: true };
  if (/idle|move|loop/i.test(key)) record.loop = true;
  return record;
}
function mergeUnitAnimations(definition, unit, key, record) {
  const target = unit === "primary" ? definition.animations : ((definition.unitAnimations ||= {})[unit] ||= {});
  target[key] = record;
  // A unit-specific clip set must still satisfy the renderer's core actions.
  // Use the primary/partner idle and movement only when a source clip is not
  // supplied for that action; this avoids blank tokens during mixed packs.
  if (unit !== "primary") {
    for (const fallback of ["idle", "move", "attack"]) {
      if (!target[fallback] && definition.animations?.[fallback]) target[fallback] = { ...definition.animations[fallback], aliasOf: fallback };
    }
  }
}
async function main() {
  let processed = 0; let failed = 0;
  for (const [relativeFolder, id] of Object.entries(folderMap)) {
    const folder = join(sourceRoot, ...relativeFolder.split("/"));
    if (!existsSync(folder)) continue;
    const definition = manifest.enemies[id] ||= { displayName: id, animations: {} };
    const files = await (await import("node:fs/promises")).readdir(folder, { withFileTypes: true });
    const avatars = files.filter((entry) => entry.isFile() && entry.name.startsWith("头像") && entry.name.toLowerCase().endsWith(".png"));
    const videos = files.filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".webm"));
    const outputDir = join(assetsRoot, "enemies", id); mkdirSync(outputDir, { recursive: true });
    if (avatars.length) { delete definition.avatar; definition.avatars = []; }
    for (const avatar of avatars) {
      const suffix = avatars.length > 1 ? `-${avatars.indexOf(avatar) + 1}` : "";
      const avatarPath = join(outputDir, `avatar${suffix}.png`); copyFileSync(join(folder, avatar.name), avatarPath);
      if (!definition.avatar) definition.avatar = { path: relative(assetsRoot, avatarPath).replaceAll("\\", "/"), mime: "image/png" };
      else (definition.avatars ||= []).push({ path: relative(assetsRoot, avatarPath).replaceAll("\\", "/"), mime: "image/png" });
    }
    for (const file of videos) {
      const source = join(folder, file.name); const key = safeKey(file.name);
      const unit = targetUnit(relative(sourceRoot, folder).split("\\").at(-1), file.name);
      const unitDir = unit === "primary" ? outputDir : join(outputDir, unit.replace(/[^a-z0-9_-]/gi, "_")); mkdirSync(unitDir, { recursive: true });
      const output = join(unitDir, `${key}_outlined_343.webm`);
      try {
        await processAsset(source, output, {
          lossless: false, crf: 18, outputWidth: 640, outlineMode: "uniform-distance",
          uniformDistanceAlphaThreshold: 250, uniformDistanceMinimumComponentArea: 32, uniformDistanceRadius: 12,
          uniformDistanceTemporalOptions: { backgroundThreshold: 0, foregroundThreshold: 250, motionRadius: 2, maxMotionPixels: 8, minimumPresence: 3, cropToMaskBounds: true },
          preserveAlphaAbove: 0, partialAlphaOutlineMaximum: 250, connectedAlphaSupport: true, connectedAlphaSupportLowThreshold: 24,
          connectedAlphaSupportDistance: 2, connectedAlphaSupportConnectivity: 8, supportUnderlayAlphaMaximum: 254, cleanupDarkFringeAlpha: 24, cleanupDarkFringeLuma: 96, transparentRgbPadding: 4,
        });
        const record = assetRecord(output, key, `${relative(sourceRoot, folder).replaceAll("\\", "/")}/${file.name}`);
        mergeUnitAnimations(definition, unit, key, record);
        processed += 1;
      } catch (error) { failed += 1; console.error(`[失败] ${source}: ${error.message}`); }
    }
  }
  if (manifest.enemies.a1?.animations?.move_a) {
    manifest.enemies.a1.animations.move = { ...manifest.enemies.a1.animations.move_a, aliasOf: "move_a" };
  }
  manifest.assetRevision = "20261119-343-season-roster-outline";
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  console.log(`343 素材导入完成：${processed} 段成功，${failed} 段失败`);
  if (failed) process.exitCode = 1;
}
await main();
