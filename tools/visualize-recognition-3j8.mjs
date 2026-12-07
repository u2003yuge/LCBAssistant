/* Export a pixel-only recognition snapshot for 3j_8.
 *
 * This is intentionally separate from the UI. It runs the same normalizer,
 * fixed-grid recognizer, MAA-sized template matcher and native ORB sidecar
 * used by the application, then serializes all evidence needed by the Python
 * renderer. No sample names, annotations or persistent state are passed to
 * the recognizer.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { PNG } from "pngjs";

const project = resolve(fileURLToPath(new URL("..", import.meta.url)));
const input = resolve(process.argv[2] || join(project, "..", "示例", "3j_8.png"));
const output = resolve(process.argv[3] || join(project, "..", "outputs", "3j8-recognition.json"));

class Canvas2D {
  constructor(canvas) { this.canvas = canvas; this.imageSmoothingEnabled = true; this.imageSmoothingQuality = "high"; }
  drawImage(source, sx, sy, sw, sh, dx, dy, dw, dh) {
    const src = source.data || source._data; const dst = this.canvas.data;
    for (let y = 0; y < dh; y += 1) for (let x = 0; x < dw; x += 1) {
      const fx = sx + ((x + .5) / dw) * sw - .5; const fy = sy + ((y + .5) / dh) * sh - .5;
      const xx = Math.max(0, Math.min(source.width - 1, Math.round(fx))); const yy = Math.max(0, Math.min(source.height - 1, Math.round(fy)));
      const si = (yy * source.width + xx) * 4; const di = ((dy + y) * this.canvas.width + (dx + x)) * 4;
      dst[di] = src[si]; dst[di + 1] = src[si + 1]; dst[di + 2] = src[si + 2]; dst[di + 3] = src[si + 3] ?? 255;
    }
  }
  getImageData(sx = 0, sy = 0, sw = this.canvas.width, sh = this.canvas.height) {
    const out = new Uint8ClampedArray(sw * sh * 4);
    for (let y = 0; y < sh; y += 1) for (let x = 0; x < sw; x += 1) {
      const si = ((sy + y) * this.canvas.width + sx + x) * 4; const di = (y * sw + x) * 4;
      out[di] = this.canvas.data[si]; out[di + 1] = this.canvas.data[si + 1]; out[di + 2] = this.canvas.data[si + 2]; out[di + 3] = this.canvas.data[si + 3];
    }
    return { data: out, width: sw, height: sh };
  }
}
class Canvas {
  constructor() { this._width = 300; this._height = 150; this.data = new Uint8ClampedArray(this._width * this._height * 4); }
  get width() { return this._width; } set width(v) { this._width = Math.max(1, Number(v) || 1); this.data = new Uint8ClampedArray(this._width * this._height * 4); }
  get height() { return this._height; } set height(v) { this._height = Math.max(1, Number(v) || 1); this.data = new Uint8ClampedArray(this._width * this._height * 4); }
  getContext() { return new Canvas2D(this); }
}
globalThis.document = { createElement: (tag) => tag === "canvas" ? new Canvas() : {} };

const sourcePng = PNG.sync.read(readFileSync(input));
const source = { width: sourcePng.width, height: sourcePng.height, data: new Uint8ClampedArray(sourcePng.data) };
const catalog = JSON.parse(readFileSync(join(project, "config", "map-constructions.json"), "utf8"));
const assets = JSON.parse(readFileSync(join(project, "config", "assets.json"), "utf8"));
const nodeConfig = JSON.parse(readFileSync(join(project, "config", "node-recognition.json"), "utf8"));
const { analyzeBlackFlowImage } = await import("../recognition/blackflow-recognizer.mjs");
const normalized = (await import("../recognition/frame-normalizer.mjs")).normalizeFrame(source, { mode: "auto" });
const observation = analyzeBlackFlowImage(source, { catalog, cropMode: "auto" });
const normalizedPng = PNG.sync.write({ width: normalized.canvas.width, height: normalized.canvas.height, data: Buffer.from(normalized.canvas.data) });
const imageDataUrl = `data:image/png;base64,${normalizedPng.toString("base64")}`;

function decodeTemplateEntries() {
  const maaNames = ["battle_elite", "battle_normal", "battle_savage", "duel", "door", "employ", "expedition", "hide_battle", "hide_invisible", "incident", "light", "portal", "rest", "sacrifice", "scrap_shop", "shop", "wish", "empty", "final", "evacuate", "battle_mid_boss_shsgzd", "battle_mid_boss_shwksc", "battle_boss_cadejo"];
  const maa = maaNames.map((name) => {
    const path = join(project, "assets", "recognition", "maa", "blackflow", `${name}.png`); return existsSync(path) ? { id: `maa-${name}`, assetKey: name, path } : null;
  }).filter(Boolean);
  const semantic = new Map((nodeConfig.templates || []).filter((item) => item.assetKey).map((item) => [item.assetKey, item]));
  const nodeColor = Object.entries(assets.nodes || {}).map(([assetKey, asset]) => {
    if (["empty", "unknown", "start", "playerFocus"].includes(assetKey)) return null;
    const path = asset?.path ? join(project, "assets", asset.path) : "";
    return path && existsSync(path) ? { id: `node-${assetKey}`, assetKey, path, displayName: semantic.get(assetKey)?.displayName } : null;
  }).filter(Boolean);
  return [...maa, ...nodeColor].filter((item, index, all) => all.findIndex((other) => other.assetKey === item.assetKey) === index);
}
function requestSidecar(script, payload, timeoutMs = 15000) {
  const python = join(project, "desktop", "bin", ".build", "venv", "Scripts", "python.exe");
  return new Promise((resolveRequest) => {
    if (!existsSync(python)) return resolveRequest({ available: false, reason: "python runtime unavailable", matches: [], results: [] });
    const child = spawn(python, [join(project, "recognition", "native", script)], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let buffer = ""; let settled = false;
    const finish = (value) => { if (settled) return; settled = true; clearTimeout(timer); try { child.kill(); } catch {} resolveRequest(value); };
    const timer = setTimeout(() => finish({ available: false, reason: "sidecar timeout", matches: [], results: [] }), timeoutMs);
    child.stdout.on("data", (chunk) => { buffer += chunk.toString(); const index = buffer.indexOf("\n"); if (index < 0) return; const line = buffer.slice(0, index).trim(); try { finish(JSON.parse(line)); } catch { finish({ available: false, reason: "invalid sidecar response", matches: [], results: [] }); } });
    child.on("error", (error) => finish({ available: false, reason: String(error), matches: [], results: [] }));
    child.stdin.write(`${JSON.stringify(payload)}\n`); child.stdin.end();
  });
}

const candidates = (observation.nodes || []).filter((node) => node.roi).map((node) => ({ id: node.id, roi: node.roi }));
const templates = decodeTemplateEntries();
const orb = await requestSidecar("opencv_orb_matcher.py", { imageDataUrl, templates, playerTemplates: [], candidates, playerRegion: observation.regions?.map || null, threshold: .42, forceOrb: true }, 20000);
const labelRegions = (observation.nodes || []).map((node) => ({ id: `node-label-${node.id}`, roi: { x: Math.max(0, node.point.x - 82), y: Math.max(0, node.point.y + 12), width: 164, height: 46 } }));
const ocrRegions = [
  { id: "floor-title", roi: observation.regions?.title, withoutDet: false },
  { id: "action-points", roi: observation.regions?.actionDigit, withoutDet: false, digitOnly: true },
  ...labelRegions
].filter((item) => item.roi && item.roi.width > 0 && item.roi.height > 0);
const ocr = await requestSidecar("paddleocr_recognizer.py", { imageDataUrl, regions: ocrRegions }, 30000);
const result = {
  schemaVersion: "lcb-recognition-visualization.v1", input, normalized: { width: 1280, height: 720, crop: normalized.crop },
  observation: { floor: observation.floor, actionPoints: observation.actionPoints, map: observation.map, currentNode: observation.currentNode, nodes: observation.nodes, edges: observation.edges, diagnostics: observation.diagnostics },
  maaOcr: ocr, orb: { ...orb, algorithm: orb.algorithm || "ORB + BFMatcher + Lowe ratio + RANSAC findHomography" },
  generatedAt: new Date().toISOString(),
  assets: { templates: templates.map((item) => ({ id: item.id, assetKey: item.assetKey })) },
  nodeSemanticCatalog: nodeConfig.templates?.map((item) => ({ assetKey: item.assetKey, displayName: item.displayName, semanticType: item.semanticType })) || []
};
writeFileSync(output, JSON.stringify(result, null, 2), "utf8");
console.log(JSON.stringify({ output, orbMatches: orb.matches?.length || 0, ocrResults: ocr.results?.length || 0, nodes: observation.nodes?.length || 0, construction: observation.map?.constructionId || null }, null, 2));
