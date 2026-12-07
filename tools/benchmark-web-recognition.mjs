#!/usr/bin/env node
/**
 * Measure the real local-web recognition path (HTTP + JSON/base64 + sidecar).
 * This is intentionally the same pixel-only request contract as the live UI;
 * it never reads labels, filenames as semantics, localStorage or history.
 *
 *   node tools/benchmark-web-recognition.mjs ../示例 --runs 3
 */
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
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
const urlArg = args.indexOf("--url");
const endpoint = urlArg >= 0 ? String(args[urlArg + 1]) : "http://127.0.0.1:4173";
const outputArg = args.indexOf("--output");
const output = outputArg >= 0 ? path.resolve(args[outputArg + 1]) : null;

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
if (!imagePaths.length) throw new Error(`No image files found in ${dataset}`);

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
const request = async (payload) => {
  const started = performance.now();
  const response = await fetch(`${endpoint.replace(/\/$/, "")}/api/recognition/ocr`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(payload)
  });
  const result = await response.json();
  if (!response.ok || result.available === false) throw new Error(`${result.reason || `HTTP ${response.status}`} (${response.status})`);
  return { result, wallMs: performance.now() - started };
};

const gateTimes = [];
const fullCold = [];
const fullCached = [];
const records = [];
const decodedHits = [];
const staticHits = [];
try {
  for (let imageIndex = 0; imageIndex < imagePaths.length; imageIndex += 1) {
    const imagePath = imagePaths[imageIndex];
    const ext = path.extname(imagePath).slice(1).toLowerCase().replace("jpg", "jpeg");
    const imageDataUrl = `data:image/${ext};base64,${fs.readFileSync(imagePath).toString("base64")}`;
    const staticCacheKey = `web-benchmark:${imageIndex}`;
    for (let run = 0; run < runs; run += 1) {
      const frameCacheKey = `web-benchmark-frame:${imageIndex}:${run}`;
      const common = {
        normalizeFrame: true, recognizeConstruction: true, autoNodeSemantics: true,
        recognizeBosses: true, recognizeNodeMarkers: true, recognizeCore: true,
        autoPlayerGrid: true, playerTemplates,
        playerRegion: { x: 79, y: 95, width: 1022, height: 504 }, playerThreshold: .58,
        reuseStaticRecognition: true, staticCacheKey, staticCacheMaxHits: 180,
        constructionCatalog: catalog, nodeLexicon: lexicon, batchMaxWidth: 96,
        regions: [{ id: "actionPoints", withoutDet: true, digitOnly: true,
          roi: { x: 1152, y: 114, width: 58, height: 82 } }]
      };
      const gate = await request({ ...common, imageDataUrl, frameCacheKey, fastFrameProbe: true,
        recognizeConstruction: false, autoNodeSemantics: false, recognizeBosses: false,
        recognizeNodeMarkers: false, recognizeCore: false, autoPlayerGrid: false, regions: [] });
      gateTimes.push(gate.wallMs);
      const full = await request({ ...common, frameCacheKey, reuseDecodedFrame: true });
      (run === 0 ? fullCold : fullCached).push(full.wallMs);
      decodedHits.push(Boolean(full.result.timings?.decodedFrameCacheHit));
      staticHits.push(Boolean(full.result.staticCache?.hit));
      records.push({ image: path.basename(imagePath), run: run + 1,
        gateMs: Number(gate.wallMs.toFixed(2)), fullMs: Number(full.wallMs.toFixed(2)),
        sidecarFullMs: full.result.elapsedMs, decodedFrameCacheHit: decodedHits.at(-1),
        staticCacheHit: staticHits.at(-1), construction: full.result.autoConstructionId });
    }
  }
} finally {
  // No persistent browser or sidecar resources are opened by this tool.
}
const report = {
  scope: "local web HTTP path; pixel-only live request contract",
  endpoint, dataset, sampleCount: imagePaths.length, runs,
  gate: stats(gateTimes), fullCold: stats(fullCold), fullCached: stats(fullCached),
  decodedFrameCacheHitRate: decodedHits.filter(Boolean).length / Math.max(1, decodedHits.length),
  staticCacheHitRate: staticHits.filter(Boolean).length / Math.max(1, staticHits.length),
  records
};
if (output) { fs.mkdirSync(path.dirname(output), { recursive: true }); fs.writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`); }
console.log(JSON.stringify(report, null, 2));
