#!/usr/bin/env node
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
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
const version = process.argv.find((value) => value.startsWith("--version="))?.slice("--version=".length) || "281";
if (!new Set(["281", "282"]).has(version)) throw new Error(`不支持的素材版本：${version}`);
const outputSuffix = version === "281" ? "_outlined_281.webm" : "_outlined_282.webm";
const jobsArgument = process.argv.find((value) => value.startsWith("--jobs="));
const concurrency = Math.max(1, Math.min(2, Math.floor(Number(jobsArgument?.slice("--jobs=".length)) || 1)));
const processWorkersArgument = process.argv.find((value) => value.startsWith("--process-workers="));
const processWorkers = Math.max(1, Math.min(8, Math.floor(Number(processWorkersArgument?.slice("--process-workers=".length)) || 1)));
const dryRun = process.argv.includes("--dry-run");
const referencesBySource = new Map();

function collectAnimations(value) {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) { value.forEach(collectAnimations); return; }
  if (typeof value.path === "string" && value.path.toLowerCase().endsWith(".webm")) {
    const relativePath = value.path.replaceAll("\\", "/").replace(/^\/+/, "");
    const sourceRelative = relativePath.replace(/_outlined_(?:stable|\d+[a-z]?)((?=\.webm$))/i, "");
    const source = resolve(assetsRoot, sourceRelative);
    const sourceFromRoot = relative(assetsRoot, source);
    if (!sourceFromRoot || sourceFromRoot.startsWith(`..${sep}`) || sourceFromRoot === ".." || isAbsolute(sourceFromRoot)) {
      throw new Error(`素材路径越出 assets 目录：${value.path}`);
    }
    if (statSync(source).size < 1024) return;
    const outputRelative = sourceRelative.replace(/\.webm$/i, outputSuffix);
    const item = referencesBySource.get(sourceRelative) || { source, sourceRelative, outputRelative, references: [] };
    item.references.push(value);
    referencesBySource.set(sourceRelative, item);
    return;
  }
  Object.values(value).forEach(collectAnimations);
}

for (const group of ["operators", "enemies"]) {
  for (const definition of Object.values(manifest[group] || {})) {
    for (const key of ["animations", "unitAnimations", "partnerAnimations"]) collectAnimations(definition[key]);
  }
}

const jobs = [...referencesBySource.values()].filter((job) => !selected
  || selected.has(job.sourceRelative)
  || selected.has(job.sourceRelative.replace(/\.webm$/i, "")));
console.log(`待处理角色/追猎者动画：${jobs.length} 段（共 ${referencesBySource.size} 段唯一素材；进程 ${processWorkers}，每进程并行 ${concurrency}）`);
if (dryRun) {
  jobs.forEach((job) => console.log(`${job.sourceRelative} -> ${job.outputRelative}`));
  process.exit(0);
}

if (processWorkers > 1 && !selected) {
  const partitions = Array.from({ length: Math.min(processWorkers, jobs.length) }, () => []);
  jobs.forEach((job, index) => partitions[index % partitions.length].push(job));
  const workerPath = fileURLToPath(import.meta.url);
  const results = await Promise.all(partitions.map((partition, index) => new Promise((resolveResult) => {
    const args = [workerPath, `--only=${partition.map((job) => job.sourceRelative).join(",")}`, "--jobs=1", "--reuse-existing", `--version=${version}`];
    const child = spawn(process.execPath, args, { cwd: root, windowsHide: true, stdio: "inherit" });
    child.once("error", (error) => resolveResult({ index, code: null, error }));
    child.once("close", (code) => resolveResult({ index, code }));
  })));
  const failures = results.filter((result) => result.code !== 0);
  if (failures.length) {
    throw new Error(`${failures.length}/${partitions.length} 个并行素材批次失败；素材清单未更新。`);
  }
  for (const job of jobs) {
    const output = resolve(assetsRoot, job.outputRelative);
    const manifestRelative = relative(assetsRoot, output).split(sep).join("/");
    for (const reference of job.references) {
      reference.path = manifestRelative;
      reference.outlineProcessed = true;
    }
  }
  if (version === "281") manifest.assetRevision = "20261102-281-partial-alpha-underlay-640";
  else manifest.assetRevision = "20261102-282-connected-alpha-support-underlay-640";
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  console.log(`已完成 ${jobs.length} 段素材并更新 ${manifestPath}`);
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
        connectedAlphaSupport: version === "282",
        connectedAlphaSupportLowThreshold: 24,
        connectedAlphaSupportDistance: 2,
        connectedAlphaSupportConnectivity: 8,
        supportUnderlayAlphaMaximum: 254,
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
if (failures.length) throw new Error(`${failures.length} 段素材处理失败；清单未更新。`);
if (!selected || applySelected) {
  if (version === "281") manifest.assetRevision = "20261102-281-partial-alpha-underlay-640";
  else manifest.assetRevision = "20261102-282-connected-alpha-support-underlay-640";
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  console.log(`已更新 ${manifestPath}`);
}
