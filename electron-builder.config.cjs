const fs = require("node:fs");
const path = require("node:path");
const packageConfig = require("./package.json");
const root = __dirname;
const assetManifest = JSON.parse(fs.readFileSync(path.join(root, "config/assets.json"), "utf8"));
const animationFiles = new Set();

function collectAnimationFiles(value) {
  if (Array.isArray(value)) {
    for (const item of value) collectAnimationFiles(item);
    return;
  }
  if (!value || typeof value !== "object") return;

  for (const [key, item] of Object.entries(value)) {
    if (key === "path" && typeof item === "string" && item.toLowerCase().endsWith(".webm")) {
      addAnimationFile(item);
    } else if (item && typeof item === "object") {
      collectAnimationFiles(item);
    }
  }
}

function addAnimationFile(value) {
  const relativePath = value.replaceAll("\\", "/").replace(/^\/+/, "");
  const absolutePath = path.join(root, "assets", relativePath);
  if (!absolutePath.startsWith(`${path.join(root, "assets")}${path.sep}`) || !fs.existsSync(absolutePath)) {
    throw new Error(`Configured animation is missing or outside assets: ${value}`);
  }
  animationFiles.add(`assets/${relativePath}`);
}

collectAnimationFiles(assetManifest);
addAnimationFile("player-tools/mine-trigger.webm");
addAnimationFile("player-tools/mine-spent.webm");

const files = packageConfig.build.files.flatMap((entry) => {
  if (entry === "assets/**/*") return [entry, "!assets/**/*.webm", ...[...animationFiles].sort()];
  if (entry.startsWith("!assets/")) return [];
  return [entry];
});
files.push("map-layer-layout.mjs", "map-layer-runtime.mjs", "player-countermeasures.mjs");
module.exports = { ...packageConfig.build, files };
