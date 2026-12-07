#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { processAsset } from "./process-asset-outline.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const assetsRoot = resolve(root, "assets");
const manifestPath = resolve(root, "config/assets.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const onlyArgument = process.argv.find((value) => value.startsWith("--only="));
const selected = onlyArgument ? new Set(onlyArgument.slice("--only=".length).split(",").filter(Boolean)) : null;
const applySelected = process.argv.includes("--apply-selected");
const reuseExisting = process.argv.includes("--reuse-existing");
const jobsArgument = process.argv.find((value) => value.startsWith("--jobs="));
const concurrency = Math.max(1, Math.min(2, Math.floor(Number(jobsArgument?.slice("--jobs=".length)) || 1)));
const dryRun = process.argv.includes("--dry-run");
const referencesBySource = new Map();

function collectAnimations(value) {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    value.forEach(collectAnimations);
    return;
  }
  if (typeof value.path === "string" && value.path.toLowerCase().endsWith(".webm")) {
    const relativePath = value.path.replaceAll("\\", "/").replace(/^\/+/, "");
    const sourceRelative = relativePath.replace(/_outlined_(?:stable|\d+[a-z]?)((?=\.webm$))/i, "");
    const source = resolve(assetsRoot, sourceRelative);
    const sourceFromRoot = relative(assetsRoot, source);
    if (!sourceFromRoot || sourceFromRoot.startsWith(`..${sep}`) || sourceFromRoot === ".." || isAbsolute(sourceFromRoot)) {
      throw new Error(`素材路径越出 assets 目录：${value.path}`);
    }
    const sourceBytes = statSync(source).size;
    if (sourceBytes < 1024) return;
    const outputRelative = sourceRelative.replace(/\.webm$/i, "_outlined_259.webm");
    const item = referencesBySource.get(sourceRelative) || { source, sourceRelative, outputRelative, references: [] };
    item.references.push(value);
    referencesBySource.set(sourceRelative, item);
    return;
  }
  for (const child of Object.values(value)) collectAnimations(child);
}

for (const group of ["operators", "enemies"]) {
  for (const definition of Object.values(manifest[group] || {})) {
    for (const key of ["animations", "unitAnimations", "partnerAnimations"]) collectAnimations(definition[key]);
  }
}

const jobs = [...referencesBySource.values()].filter((job) => !selected
  || selected.has(job.sourceRelative)
  || selected.has(job.sourceRelative.replace(/\.webm$/i, "")));

console.log(`待处理角色/追猎者动画：${jobs.length} 段（共 ${referencesBySource.size} 段唯一素材；并行 ${concurrency}）`);
if (dryRun) {
  jobs.forEach((job) => console.log(`${job.sourceRelative} -> ${job.outputRelative}`));
  process.exit(0);
}

let nextIndex = 0;
const failures = [];
async function worker() {
  while (nextIndex < jobs.length) {
    const index = nextIndex++;
    const job = jobs[index];
    const output = resolve(assetsRoot, job.outputRelative);
    try {
      if (!(reuseExisting && existsSync(output) && statSync(output).size >= 1024)) await processAsset(job.source, output, {
        lossless: true,
        outlineMode: "uniform-distance",
        // Opaque subject pixels seed the rim. This rejects translucent lamp
        // glows and VP9 alpha crumbs before distance expansion.
        uniformDistanceAlphaThreshold: 250,
        uniformDistanceMinimumComponentArea: 32,
        uniformDistanceRadius: 8,
        uniformDistanceTemporalOptions: {
          backgroundThreshold: 0,
          foregroundThreshold: 250,
          motionRadius: 2,
          maxMotionPixels: 8,
          minimumPresence: 3,
        },
        preserveAlphaAbove: 0,
        cleanupDarkFringeAlpha: 24,
        cleanupDarkFringeLuma: 96,
        transparentRgbPadding: 4,
      });
      if (!selected || applySelected) {
        const manifestRelative = relative(assetsRoot, output).split(sep).join("/");
        for (const reference of job.references) {
          reference.path = manifestRelative;
          reference.outlineProcessed = true;
        }
      }
      console.log(`[${index + 1}/${jobs.length}] ${job.sourceRelative}`);
    } catch (error) {
      failures.push({ path: job.sourceRelative, message: error.message });
      console.error(`[失败] ${job.sourceRelative}: ${error.message}`);
    }
  }
}

await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));
if (failures.length) {
  throw new Error(`${failures.length} 段素材处理失败；清单未更新。`);
}

if (!selected || applySelected) {
  manifest.assetRevision = "20261029-259-opaque-core-outline";
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  console.log(`已更新 ${manifestPath}`);
}
