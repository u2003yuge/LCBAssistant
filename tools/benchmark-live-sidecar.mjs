#!/usr/bin/env node
/**
 * Measure the same JSONL sidecar sequence used by the desktop/live monitor.
 * This is an inference benchmark only: it never opens Markdown labels,
 * filenames as metadata, localStorage or previous result files.
 *
 *   node tools/benchmark-live-sidecar.mjs ../示例 --runs 3
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const dataset = path.resolve(ROOT, args.find((item) => !item.startsWith("--")) || "../示例");
const numberArg = (flag, fallback) => {
  const index = args.indexOf(flag);
  const value = index >= 0 ? Number(args[index + 1]) : fallback;
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
};
const runs = numberArg("--runs", 2);
const limit = numberArg("--limit", Number.MAX_SAFE_INTEGER);
const outputFlag = args.indexOf("--output");
const output = outputFlag >= 0 ? path.resolve(args[outputFlag + 1]) : null;

const nestedBinary = path.join(ROOT, "desktop", "bin", "lcb-paddleocr-recognizer", "lcb-paddleocr-recognizer.exe");
const legacyBinary = path.join(ROOT, "desktop", "bin", "lcb-paddleocr-recognizer.exe");
const binary = fs.existsSync(nestedBinary) ? nestedBinary : legacyBinary;
if (!fs.existsSync(binary)) {
  console.error(`OCR sidecar not found: ${nestedBinary}`);
  process.exitCode = 2;
  process.exit();
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const catalog = readJson(path.join(ROOT, "config", "map-constructions.json")).constructions;
const nodeConfig = readJson(path.join(ROOT, "config", "node-recognition.json"));
const lexicon = [...new Set(nodeConfig.templates
  .filter((item) => item.semanticType !== "empty")
  .map((item) => item.displayName)
  .filter(Boolean))];
const playerManifest = readJson(path.join(ROOT, "config", "assets.json"))?.recognition?.player || {};
const playerTemplates = Object.entries(playerManifest)
  .filter(([, item]) => item?.path)
  .map(([key, item]) => ({
    id: `player-${key}`,
    assetKey: `player${key[0].toUpperCase()}${key.slice(1)}`,
    path: `assets/${String(item.path).replace(/^assets[\\/]/, "")}`
  }));
const imagePaths = fs.readdirSync(dataset)
  .filter((name) => /\.(?:png|jpe?g|webp)$/i.test(name))
  .sort((left, right) => left.localeCompare(right, "en"))
  .slice(0, limit)
  .map((name) => path.join(dataset, name));
if (!imagePaths.length) {
  console.error(`No image files found in ${dataset}`);
  process.exitCode = 2;
  process.exit();
}

const child = spawn(binary, [], {
  cwd: ROOT,
  windowsHide: true,
  stdio: ["pipe", "pipe", "pipe"],
  env: {
    ...process.env,
    LCB_ASSET_ROOT: path.join(ROOT, "assets"),
    LCB_PADDLEOCR_DET: path.join(ROOT, "assets", "recognition", "ocr", "maa", "det", "inference.onnx"),
    LCB_PADDLEOCR_REC: path.join(ROOT, "assets", "recognition", "ocr", "maa", "rec", "inference.onnx"),
    LCB_PADDLEOCR_KEYS: path.join(ROOT, "assets", "recognition", "ocr", "maa", "rec", "keys.txt"),
    LCB_CV_THREADS: process.env.LCB_CV_THREADS || "2",
    LCB_OCR_THREADS: process.env.LCB_OCR_THREADS || "4",
    LCB_SOURCE_LABEL_REVIEW: process.env.LCB_SOURCE_LABEL_REVIEW || "compact"
  }
});
let stdout = "";
let sequence = 0;
const pending = new Map();
child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk) => {
  stdout += chunk;
  let newline = stdout.indexOf("\n");
  while (newline >= 0) {
    const line = stdout.slice(0, newline).trim();
    stdout = stdout.slice(newline + 1);
    if (line) {
      try {
        const result = JSON.parse(line);
        const resolve = pending.get(result.requestId);
        if (resolve) { pending.delete(result.requestId); resolve(result); }
      } catch {
        // Keep the line protocol alive if a diagnostic build emits one stray
        // non-JSON line; the sidecar response remains authoritative.
      }
    }
    newline = stdout.indexOf("\n");
  }
});
let stderr = "";
child.stderr.setEncoding("utf8");
child.stderr.on("data", (chunk) => { stderr = `${stderr}${chunk}`.slice(-4000); });
const stop = () => { if (!child.killed) child.kill(); };
process.once("exit", stop);

function request(payload) {
  const requestId = `bench-${++sequence}`;
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      pending.delete(requestId);
      reject(new Error("sidecar request timed out"));
    }, 30000);
    pending.set(requestId, (result) => { clearTimeout(timeout); resolve(result); });
    try { child.stdin.write(`${JSON.stringify({ ...payload, requestId })}\n`); }
    catch (error) { clearTimeout(timeout); pending.delete(requestId); reject(error); }
  });
}

const percentile = (values, fraction) => {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.round((sorted.length - 1) * fraction))] : 0;
};
const stats = (values) => ({
  count: values.length,
  meanMs: Number((values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length)).toFixed(2)),
  p50Ms: Number(percentile(values, .5).toFixed(2)),
  p95Ms: Number(percentile(values, .95).toFixed(2))
});

const fullCold = [];
const fullCached = [];
const gateTimes = [];
const decodeCacheHits = [];
const staticCacheHits = [];
const cachedSemanticMatches = [];
const records = [];
const semanticDigest = (response) => {
  // nodeMarkers are intentionally rescanned on every frame so marker moves
  // remain observable.  Their elapsedMs is operational telemetry, not
  // semantic output, and must not make an otherwise identical cache result
  // look different.
  const markers = response.nodeMarkers == null ? null : JSON.parse(JSON.stringify(response.nodeMarkers));
  if (markers && typeof markers === "object") delete markers.elapsedMs;
  return JSON.stringify({ construction: response.autoConstructionId,
    results: response.results, bosses: response.bosses, coreDetection: response.coreDetection,
    areaEffect: response.areaEffect, nodeMarkers: markers });
};
try {
  for (let imageIndex = 0; imageIndex < imagePaths.length; imageIndex += 1) {
    const imagePath = imagePaths[imageIndex];
    const data = `data:image/${path.extname(imagePath).slice(1).toLowerCase().replace("jpg", "jpeg")};base64,${fs.readFileSync(imagePath).toString("base64")}`;
    const staticCacheKey = `benchmark:${imageIndex}`;
    let imageRecord;
    let coldSemanticDigest = null;
    for (let run = 0; run < runs; run += 1) {
      const frameKey = `benchmark-frame:${imageIndex}:${run}`;
      const common = {
        imageDataUrl: data,
        normalizeFrame: true,
        recognizeConstruction: true,
        autoNodeSemantics: true,
        recognizeBosses: true,
        recognizeNodeMarkers: true,
        recognizeCore: true,
        autoPlayerGrid: true,
        playerTemplates,
        playerRegion: { x: 79, y: 95, width: 1022, height: 504 },
        playerThreshold: .58,
        reuseStaticRecognition: true,
        staticCacheKey,
        staticCacheMaxHits: 180,
        constructionCatalog: catalog,
        nodeLexicon: lexicon,
        batchMaxWidth: 96,
        regions: [{ id: "actionPoints", withoutDet: true, digitOnly: true,
          roi: { x: 1152, y: 114, width: 58, height: 82 } }]
      };
      const gate = await request({ ...common, frameCacheKey: frameKey, reuseDecodedFrame: false, fastFrameProbe: true,
        recognizeConstruction: false, autoNodeSemantics: false, recognizeBosses: false,
        recognizeNodeMarkers: false, recognizeCore: false, autoPlayerGrid: false, regions: [] });
      gateTimes.push(Number(gate.elapsedMs || 0));
      const full = await request({ ...common, frameCacheKey: frameKey, reuseDecodedFrame: true });
      const elapsed = Number(full.elapsedMs || 0);
      (run === 0 ? fullCold : fullCached).push(elapsed);
      decodeCacheHits.push(Boolean(full.timings?.decodedFrameCacheHit));
      staticCacheHits.push(Boolean(full.staticCache?.hit));
      const digest = semanticDigest(full);
      if (run === 0) coldSemanticDigest = digest;
      else cachedSemanticMatches.push(digest === coldSemanticDigest);
      imageRecord = { image: path.basename(imagePath), run: run + 1, gateMs: gate.elapsedMs, fullMs: full.elapsedMs,
        decodedFrameCacheHit: Boolean(full.timings?.decodedFrameCacheHit), staticCacheHit: Boolean(full.staticCache?.hit),
        construction: full.autoConstructionId,
        semanticSameAsCold: run === 0 ? true : digest === coldSemanticDigest };
      records.push(imageRecord);
    }
  }
} catch (error) {
  stop();
  console.error(error.message);
  if (stderr) console.error(stderr);
  process.exitCode = 1;
}
stop();
const report = {
  scope: "sidecar-only live sequence; no labels or historical results",
  dataset,
  sampleCount: imagePaths.length,
  runs,
  gate: stats(gateTimes),
  fullCold: stats(fullCold),
  fullCached: stats(fullCached),
  decodedFrameCacheHitRate: decodeCacheHits.filter(Boolean).length / Math.max(1, decodeCacheHits.length),
  staticCacheHitRate: staticCacheHits.filter(Boolean).length / Math.max(1, staticCacheHits.length),
  cachedSemanticMatchRate: cachedSemanticMatches.filter(Boolean).length / Math.max(1, cachedSemanticMatches.length),
  records
};
if (output) { fs.mkdirSync(path.dirname(output), { recursive: true }); fs.writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`); }
console.log(JSON.stringify(report, null, 2));
