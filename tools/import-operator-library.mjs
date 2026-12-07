#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeAnimationKey, processAsset } from "./process-asset-outline.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sourceRoot = resolve(process.argv[2] || "D:/mrfz/干员动作");
const assetsRoot = resolve(root, "assets");
const manifestPath = resolve(root, "config/assets.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const validAnimations = new Set(["default", "idle", "interact", "move", "relax", "sit", "sleep", "special"]);
const jobs = [];

if (!existsSync(sourceRoot)) throw new Error(`找不到动画目录：${sourceRoot}`);

for (const folder of readdirSync(sourceRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
  const splitAt = folder.name.indexOf("-");
  if (splitAt <= 0 || splitAt === folder.name.length - 1) throw new Error(`角色文件夹必须使用“角色-皮肤”命名：${folder.name}`);
  const characterName = folder.name.slice(0, splitAt).trim();
  const skinName = folder.name.slice(splitAt + 1).trim().replace(/[-_]+/g, "-");
  const id = `${characterName}_${skinName}`.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}_-]+/gu, "_").replace(/^[_-]+|[_-]+$/g, "").slice(0, 64);
  for (const entry of readdirSync(join(sourceRoot, folder.name), { withFileTypes: true }).filter((item) => item.isFile() && extname(item.name).toLowerCase() === ".webm")) {
    const animation = normalizeAnimationKey(entry.name);
    if (!validAnimations.has(animation)) throw new Error(`无法从文件名识别动画类型：${entry.name}`);
    jobs.push({ source: join(sourceRoot, folder.name, entry.name), characterName, skinName, id, animation });
  }
}

if (!jobs.length) throw new Error(`动画目录中没有可导入的 WebM 文件：${sourceRoot}`);
const keys = new Set();
for (const job of jobs) {
  const key = `${job.id}:${job.animation}`;
  if (keys.has(key)) throw new Error(`同一角色皮肤中存在重复动画槽：${key}`);
  keys.add(key);
}

console.log(`准备导入 ${jobs.length} 段动画，角色皮肤 ${new Set(jobs.map((job) => job.id)).size} 套。`);
for (let index = 0; index < jobs.length; index += 1) {
  const job = jobs[index];
  const outputRelative = `operators/${job.id}/${job.animation}_outlined_310.webm`;
  const output = resolve(assetsRoot, outputRelative);
  mkdirSync(dirname(output), { recursive: true });
  console.log(`[${index + 1}/${jobs.length}] ${job.characterName} · ${job.skinName} / ${job.animation}`);
  await processAsset(job.source, output, {
    lossless: false,
    crf: 18,
    outputWidth: 640,
    outlineMode: "uniform-distance",
    uniformDistanceAlphaThreshold: 250,
    uniformDistanceMinimumComponentArea: 32,
    uniformDistanceRadius: 12,
    uniformDistanceTemporalOptions: {
      backgroundThreshold: 0,
      foregroundThreshold: 250,
      motionRadius: 2,
      maxMotionPixels: 8,
      minimumPresence: 3,
      cropToMaskBounds: true,
    },
    preserveAlphaAbove: 0,
    partialAlphaOutlineMaximum: 250,
    connectedAlphaSupport: true,
    connectedAlphaSupportLowThreshold: 24,
    connectedAlphaSupportDistance: 2,
    connectedAlphaSupportConnectivity: 8,
    supportUnderlayAlphaMaximum: 254,
    cleanupDarkFringeAlpha: 24,
    cleanupDarkFringeLuma: 96,
    transparentRgbPadding: 4,
  });

  const definition = manifest.operators[job.id] ||= {
    displayName: `${job.characterName} · ${job.skinName}`,
    characterName: job.characterName,
    skinName: job.skinName,
    animations: {},
  };
  definition.displayName = `${job.characterName} · ${job.skinName}`;
  definition.characterName = job.characterName;
  definition.skinName = job.skinName;
  definition.animations ||= {};
  definition.animations[job.animation] = {
    path: outputRelative,
    mime: "video/webm",
    outlineProcessed: true,
    ...(["relax", "sit", "sleep"].includes(job.animation) ? { loop: true } : {}),
  };
}

manifest.assetRevision = "20261107-310-operator-library-outline-12px";
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
console.log(`已导入 ${jobs.length} 段动画并更新 ${relative(root, manifestPath).split(sep).join("/")}`);
