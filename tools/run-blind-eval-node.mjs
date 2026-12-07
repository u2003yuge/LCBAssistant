/* Pure Node blind evaluator.
 * This intentionally supplies only decoded pixels to the recognizer.  It does
 * not read annotation files, image names, or local storage during inference;
 * those are consumed only by the scoring code after analyze() returns.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve, parse } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { PNG } from "pngjs";

const project = resolve(fileURLToPath(new URL("..", import.meta.url)));
const sampleRoot = resolve(process.argv[2] || join(project, "..", "示例"));
const catalog = JSON.parse(readFileSync(join(project, "config", "map-constructions.json"), "utf8"));
const scoreOnlyTruth = JSON.parse(readFileSync(join(project, "tests", "fixtures", "blind-eval-truth.json"), "utf8"));

class Canvas2D {
  constructor(canvas) { this.canvas = canvas; this.imageSmoothingEnabled = true; this.imageSmoothingQuality = "high"; this.fillStyle = "#000000"; }
  fillRect(x, y, width, height) {
    const match = String(this.fillStyle || "#000000").match(/^#([0-9a-f]{6})$/i);
    const r = match ? parseInt(match[1].slice(0, 2), 16) : 0;
    const g = match ? parseInt(match[1].slice(2, 4), 16) : 0;
    const b = match ? parseInt(match[1].slice(4, 6), 16) : 0;
    const left = Math.max(0, Math.floor(x)); const top = Math.max(0, Math.floor(y));
    const right = Math.min(this.canvas.width, Math.ceil(x + width)); const bottom = Math.min(this.canvas.height, Math.ceil(y + height));
    for (let yy = top; yy < bottom; yy += 1) for (let xx = left; xx < right; xx += 1) {
      const index = (yy * this.canvas.width + xx) * 4;
      this.canvas.data[index] = r; this.canvas.data[index + 1] = g; this.canvas.data[index + 2] = b; this.canvas.data[index + 3] = 255;
    }
  }
  drawImage(source, sx, sy, sw, sh, dx, dy, dw, dh) {
    const src = source.data || source._data; if (!src) throw new Error("source pixels unavailable");
    const sWidth = source.width; const sHeight = source.height; const dst = this.canvas.data;
    for (let y = 0; y < dh; y += 1) {
      const fy = sy + ((y + .5) / dh) * sh - .5; const y0 = Math.max(0, Math.min(sHeight - 1, Math.round(fy)));
      for (let x = 0; x < dw; x += 1) {
        const fx = sx + ((x + .5) / dw) * sw - .5; const x0 = Math.max(0, Math.min(sWidth - 1, Math.round(fx)));
        const si = (y0 * sWidth + x0) * 4; const di = ((dy + y) * this.canvas.width + (dx + x)) * 4;
        dst[di] = src[si]; dst[di + 1] = src[si + 1]; dst[di + 2] = src[si + 2]; dst[di + 3] = src[si + 3] ?? 255;
      }
    }
  }
  getImageData(sx = 0, sy = 0, sw = this.canvas.width, sh = this.canvas.height) {
    const out = new Uint8ClampedArray(sw * sh * 4);
    for (let y = 0; y < sh; y += 1) for (let x = 0; x < sw; x += 1) {
      const si = ((sy + y) * this.canvas.width + (sx + x)) * 4; const di = (y * sw + x) * 4;
      out[di] = this.canvas.data[si]; out[di + 1] = this.canvas.data[si + 1]; out[di + 2] = this.canvas.data[si + 2]; out[di + 3] = this.canvas.data[si + 3];
    }
    return { data: out, width: sw, height: sh };
  }
}
class Canvas {
  constructor() { this._width = 300; this._height = 150; this.data = new Uint8ClampedArray(this._width * this._height * 4); }
  get width() { return this._width; }
  set width(value) { this._width = Math.max(1, Number(value) || 1); this.data = new Uint8ClampedArray(this._width * this._height * 4); }
  get height() { return this._height; }
  set height(value) { this._height = Math.max(1, Number(value) || 1); this.data = new Uint8ClampedArray(this._width * this._height * 4); }
  getContext() { return new Canvas2D(this); }
}
globalThis.document = { createElement: (tag) => tag === "canvas" ? new Canvas() : {} };

function parseTruth(markdown) {
  const rows = []; let player = null; let playerRow = null; let playerColumn = null; let constructionId = null;
  // Human annotations have used both `# 4a_9` and `## 3j_8`; this is test
  // input parsing only. The image recognizer never receives the heading,
  // filename, or Markdown content.
  const heading = String(markdown || "").match(/^#{1,6}\s+([0-9]+[a-z])(?:[_-].*)?\s*$/im); if (heading) constructionId = heading[1];
  for (const line of String(markdown || "").split(/\r?\n/)) {
    const row = line.match(/^\s*-\s*(.+?)\s*$/); if (!row) continue;
    const values = row[1].split("、").map((value, column) => { if (value.includes("**")) { player = value.replaceAll("**", "").trim(); playerRow = rows.length + 1; playerColumn = column + 1; } return value.replaceAll("**", "").trim(); }).filter(Boolean);
    if (values.length) rows.push(values);
  }
  const playerIndex = playerRow && playerColumn ? rows.slice(0, playerRow - 1).reduce((sum, row) => sum + row.length, 0) + playerColumn - 1 : null;
  const action = String(markdown || "").match(/(?:行动力|行动点|AP)\s*[:：]?\s*(\d{1,2})/i);
  return { rows, names: rows.flat(), player, playerRow, playerColumn, playerIndex, constructionId, floor: constructionId ? Number(constructionId[0]) : null, actionPoints: action ? Number(action[1]) : null };
}
function readCases() {
  return readdirSync(sampleRoot).filter((name) => /\.png$/i.test(name)).sort().map((name, index) => {
    // This deliberately returns only image bytes/path metadata.  Truth is
    // loaded strictly after pixel inference in `scoreOnlyTruthForCase`.
    return { id: `blind-${index + 1}`, name, imagePath: join(sampleRoot, name) };
  });
}
function scoreOnlyTruthForCase(item) {
  const stem = parse(item.name).name; const mdPath = join(sampleRoot, `${stem}.md`); let truth = null;
  try { if (existsSync(mdPath) && statSync(mdPath).isFile()) truth = parseTruth(readFileSync(mdPath, "utf8")); } catch {}
  const fixture = scoreOnlyTruth.cases?.[stem] || {};
  if (!truth && !Object.keys(fixture).length) return null;
  return { ...(truth || { rows: [], names: [], player: null, playerIndex: null, constructionId: null, floor: null, actionPoints: null }), ...fixture };
}
function decode(file) { const png = PNG.sync.read(readFileSync(file)); return { width: png.width, height: png.height, data: new Uint8ClampedArray(png.data) }; }
function normalize(value) {
  // One historical annotation uses the obvious typo ``空姐点``.  Normalize it
  // only inside the scorer; this alias is never sent to a recognizer and does
  // not affect runtime inference.
  return String(value || "").replaceAll("**", "").replace(/[“”]/g, '"')
    .replace("空姐点", "林间空地").replace("空节点", "林间空地").trim();
}
function nodePairs(nodes, truth) {
  const pairs = [];
  truth.rows.forEach((row, ri) => {
    const actual = nodes.filter((n) => Number(n.row) === ri + 1).sort((a, b) => Number(a.column) - Number(b.column));
    const count = Math.max(row.length, actual.length);
    for (let ci = 0; ci < count; ci += 1) pairs.push({ expected: row[ci] ? normalize(row[ci]) : "<none>", predicted: actual[ci] ? normalize(actual[ci].displayName || actual[ci].name || "") : "<missing>" });
  });
  return pairs;
}
function score(observation, truth, nativeTemplate = null) {
  if (!truth) return { supervised: false, predictedNodes: observation?.nodes?.length || 0 };
  const nodes = observation?.nodes || observation?.map?.nodes || []; const expected = truth.names.map(normalize); const predicted = nodes.map((n) => normalize(n.displayName || n.name || ""));
  const pairs = nodePairs(nodes, truth); const nodeHits = pairs.filter((pair) => pair.expected !== "<none>" && pair.expected === pair.predicted).length;
  const playerMatch = nativeTemplate?.playerScan?.matches?.find((match) => match.accepted !== false && Number(match.score || 0) >= .48 && Number(match.margin || 0) >= .012);
  const playerCenter = playerMatch ? { x: Number(playerMatch.x) + Number(playerMatch.width || 0) / 2, y: Number(playerMatch.y) + Number(playerMatch.height || 0) / 2 } : null;
  const snappedPlayer = playerCenter ? nodes.map((node, index) => { const point = node.point || node; return { index, distance: Math.hypot(Number(point.x) - playerCenter.x, Number(point.y) - playerCenter.y) }; }).sort((a, b) => a.distance - b.distance)[0] : null;
  const predictedPlayerId = snappedPlayer && snappedPlayer.distance <= 118 ? nodes[snappedPlayer.index]?.id : (observation?.currentNode || observation?.player?.nearestNode?.id || null);
  const playerIndexPredicted = nodes.findIndex((n) => n.id === predictedPlayerId);
  const predictedPlayerNode = playerIndexPredicted >= 0 ? nodes[playerIndexPredicted] : null;
  const playerRowPredicted = predictedPlayerNode?.row == null ? null : Number(predictedPlayerNode.row);
  const playerColumnPredicted = predictedPlayerNode?.column == null ? null : Number(predictedPlayerNode.column);
  // Row/column is the stable truth contract. The flattened index remains in
  // the report for backward compatibility, but must not be used when a
  // construction with a different row width was selected.
  const playerGridCorrect = truth.playerRow != null && truth.playerColumn != null
    ? playerRowPredicted === Number(truth.playerRow) && playerColumnPredicted === Number(truth.playerColumn)
    : playerIndexPredicted === truth.playerIndex;
  const actionExpected = Number.isInteger(truth.actionPoints) ? truth.actionPoints : null;
  const actionPredicted = Number.isInteger(observation?.actionPoints?.value) ? observation.actionPoints.value : null;
  return { supervised: true, pairs, nodeHits, nodeExpected: expected.length, nodePredicted: predicted.length, nodeAccuracy: nodeHits / Math.max(1, expected.length), exactNodes: nodeHits === expected.length && predicted.length === expected.length, constructionExpected: truth.constructionId || null, constructionPredicted: observation?.map?.constructionId || observation?.constructionCandidates?.[0]?.id || null, constructionCorrect: truth.constructionId ? (observation?.map?.constructionId || observation?.constructionCandidates?.[0]?.id) === truth.constructionId : null, floorCorrect: Number.isInteger(truth.floor) ? observation?.floor?.value === truth.floor : null, playerIndexPredicted, playerIndexExpected: truth.playerIndex, playerRowPredicted, playerColumnPredicted, playerRowExpected: truth.playerRow, playerColumnExpected: truth.playerColumn, playerCorrect: truth.playerIndex != null || (truth.playerRow != null && truth.playerColumn != null) ? playerGridCorrect : null, actionPointCorrect: actionExpected === null ? null : actionPredicted === actionExpected, actionPointExpected: actionExpected, actionPointPredicted: actionPredicted, artifactCorrect: null, artifactExpected: null, artifactPredicted: observation?.artifacts?.active?.number ?? null, nodePrecision: nodeHits / Math.max(1, predicted.length), nodeRecall: nodeHits / Math.max(1, expected.length), nodeF1: nodeHits ? (2 * nodeHits) / Math.max(1, predicted.length + expected.length) : 0 };
}

function applyNativePlayerScan(observation, nativeTemplate) {
  const match = nativeTemplate?.playerScan?.matches?.find((item) => item.accepted !== false);
  if (!match || !Array.isArray(observation?.nodes) || !observation.nodes.length) return;
  const center = { x: Number(match.x) + Number(match.width || 0) / 2, y: Number(match.y) + Number(match.height || 0) / 2 };
  const nearest = observation.nodes.map((node) => ({ node, distance: Math.hypot(Number(node.point?.x ?? node.x) - center.x, Number(node.point?.y ?? node.y) - center.y) })).sort((a, b) => a.distance - b.distance)[0];
  if (!nearest || nearest.distance > 118) return;
  observation.player = { ...(observation.player || {}), point: center, nearestNode: { id: nearest.node.id, distance: Math.round(nearest.distance) }, confidence: { level: "confirmed", value: Math.min(.98, Number(match.score || 0)), reason: "独立 cursor/current marker 模板扫描并吸附固定网格" }, evidence: "native-player-template" };
  observation.currentNode = nearest.node.id;
  observation.diagnostics.playerScan = { accepted: true, assetKey: match.assetKey, score: match.score, margin: match.margin, distance: Math.round(nearest.distance) };
}

const { analyzeBlackFlowImage } = await import("../recognition/blackflow-recognizer.mjs");
const { normalizeFrame, detectBrightTitleBar } = await import("../recognition/frame-normalizer.mjs");
const { prepareIconTemplates, matchIconTemplate, matchMaaTemplate, scoreConstructionWithMaaTemplates, scoreConstructionSpecialTemplates } = await import("../recognition/icon-template-matcher.mjs");
const nodeConfig = JSON.parse(readFileSync(join(project, "config", "node-recognition.json"), "utf8"));
const assetConfig = JSON.parse(readFileSync(join(project, "config", "assets.json"), "utf8"));
const floorConfig = JSON.parse(readFileSync(join(project, "config", "floor-recognition.json"), "utf8"));
const semanticByAsset = new Map((nodeConfig.templates || []).filter((item) => item.assetKey).map((item) => [item.assetKey, item]));
const nodeOcrLexicon = [...new Set((nodeConfig.templates || [])
  .filter((item) => item.semanticType !== "empty")
  .map((item) => item.displayName))];
const evaluationGridSeeds = {
  "3x5": [438, 242, 101, 101], "4x5": [438, 194, 101, 101],
  "5x6": [387, 145, 101, 100], "5x7": [337.5, 144, 100.75, 101],
  "5x8": [286.75, 145, 100.75, 99.5], "5x9": [236, 145, 100.75, 100],
  "5x10": [121, 141, 100.75, 100.25]
};
const actionEvaluationRegions = [
  { x: 1100, y: 120, width: 72, height: 68 }, { x: 1112, y: 126, width: 48, height: 56 },
  { x: 1158, y: 120, width: 46, height: 68 }, { x: 1162, y: 126, width: 38, height: 56 },
  { x: 1152, y: 114, width: 58, height: 82 }, { x: 1166, y: 130, width: 30, height: 48 }
].map((roi, index) => ({ id: `action-points-${index + 1}`, roi, withoutDet: true, digitOnly: true }));
const iconTemplates = prepareIconTemplates(Object.entries(assetConfig.nodes || {}).filter(([assetKey]) => !["empty", "unknown", "start", "playerFocus"].includes(assetKey)).map(([assetKey, asset]) => {
  if (!asset?.path) return null; try { return { id: assetKey, assetKey, ...semanticByAsset.get(assetKey), ...decode(join(project, "assets", asset.path)) }; } catch { return null; }
}).filter(Boolean));
const nodeTemplateMatcher = (image, roi) => {
  const matched = matchIconTemplate(image, roi, iconTemplates, { threshold: .62 });
  if (!matched) return null;
  const semantic = semanticByAsset.get(matched.assetKey) || {};
  return { ...matched, displayName: semantic.displayName, semanticType: semantic.semanticType };
};
const maaAssetByFile = { battle_elite: "battleElite", battle_normal: "battleNormal", battle_savage: "battleSavage", duel: "duel", door: "door", employ: "employ", expedition: "expedition", hide_battle: "hideBattle", hide_invisible: "hideInvisible", incident: "incident", light: "light", portal: "portal", rest: "rest", sacrifice: "sacrifice", scrap_shop: "scrapShop", shop: "shop", wish: "wish", empty: "empty", final: "final", evacuate: "evacuate", battle_mid_boss_shsgzd: "battleMidBossShsgzd", battle_mid_boss_shwksc: "battleMidBossShwksc", battle_boss_cadejo: "battleBossCadejo" };
const maaTemplates = Object.entries(maaAssetByFile).map(([name, assetKey]) => { try { return { id: `maa-${name}`, assetKey, ...decode(join(project, "assets", "recognition", "maa", "blackflow", `${name}.png`)) }; } catch { return null; } }).filter(Boolean);
const nativeNodeTemplates = Object.entries(assetConfig.nodes || {})
  .filter(([assetKey, asset]) => asset?.path && !["empty", "unknown", "start", "playerFocus"].includes(assetKey))
  .map(([assetKey, asset]) => { try { return { id: `node-${assetKey}`, assetKey, path: join(project, "assets", asset.path) }; } catch { return null; } })
  .filter(Boolean);
const nativePlayerTemplates = Object.entries(assetConfig.recognition?.player || {})
  .filter(([key, asset]) => asset?.path)
  .map(([key, asset]) => { try {
    // `recognition.player.playerFocus` is already a canonical runtime key;
    // avoid producing the historical `playerPlayerFocus` alias, which made
    // the sidecar silently fall back to the noisy cursor-tip label matcher.
    const assetKey = key === "playerFocus" ? "playerFocus" : `player${key[0].toUpperCase()}${key.slice(1)}`;
    return { id: `player-${key}`, assetKey, path: join(project, "assets", asset.path) };
  } catch { return null; } })
  .filter(Boolean);
// Native OpenCV receives the complete semantic node catalog plus the compact
// MAA fallback icons.  Keep one template per asset key so aliases such as
// `battle`/`battleBossCadejo` cannot overwrite each other in the sidecar's
// top-1 result.  The sidecar itself caches decoded templates across frames.
// Prefer MAA's fixed-size crops for screen-scale matching. The 260px
// node_color exports are retained as a fallback for assets without an MAA
// crop, but must not shadow the calibrated 50x40/67x66 templates.
const nativeTemplates = [...maaTemplates.map((template) => ({
  id: template.id,
  assetKey: template.assetKey,
  path: join(project, "assets", "recognition", "maa", "blackflow", `${String(template.id).replace(/^maa-/, "")}.png`)
})), ...nativeNodeTemplates].filter((template, index, all) => all.findIndex((item) => item.assetKey === template.assetKey) === index);
const preparedMaaTemplates = maaTemplates.map((item) => ({ ...item, descriptor: null }));
const maaSemanticMatcher = (image, roi, node = null) => {
  const type = String(node?.semanticType || node?.type || "");
  const narrowed = preparedMaaTemplates.filter((item) => {
    const key = item.assetKey;
    if (!type || type === "unknown" || type === "empty") return true;
    if (type === "battle" || type === "battle_elite" || type === "battle_boss") return /battle|duel|hide/i.test(key);
    if (type === "event") return key === "incident";
    if (type === "shop" || type === "secret_shop") return key === "shop" || key === "scrapShop";
    if (type === "rest") return key === "rest";
    if (type === "portal" || type === "wonderland") return key === "door" || key === "portal";
    if (type === "light") return key === "light";
    return true;
  });
  const matched = matchMaaTemplate(image, roi, narrowed.length ? narrowed : preparedMaaTemplates, { threshold: .62, searchRadius: 0 }); if (!matched) return null; const semantic = semanticByAsset.get(matched.assetKey) || {}; return { ...matched, displayName: semantic.displayName, semanticType: semantic.semanticType };
};
maaSemanticMatcher.constructionHint = (image, constructions, mapRegion = null, observedNodes = []) => new Map(constructions.map((construction) => {
  // MAA crops are intentionally small and anti-aliased after screenshot
  // normalization; a hard .58 cutoff discarded every cell on the supplied
  // captures. Keep a lower detection gate for geometry scoring, while the
  // per-node semantic matcher retains its stricter threshold.
  const occupancy = scoreConstructionWithMaaTemplates(image, construction, preparedMaaTemplates, { threshold: .28, searchRadius: 0 });
  const special = scoreConstructionSpecialTemplates(image, construction, preparedMaaTemplates, { observedNodes, mapRegion });
  // Occupancy is the primary MAA geometry signal. Special/boss templates are
  // sparse, so retain them only as a small tie-breaker.
  // Keep occupancy diagnostic unless it explains enough cells and separates
  // valid from invalid grid positions; dark animated captures otherwise give
  // every construction a similar background correlation.
  const reliable = Number(occupancy.explained || 0) >= .34
    && Number(occupancy.occupancyF1 || 0) >= .28
    && Number(occupancy.validLikelihood || 0) - Number(occupancy.invalidLikelihood || 0) >= .045;
  return [construction.id, {
    score: reliable ? Number(occupancy.score || 0) + Number(special.score || 0) * .08 : null,
    reliable,
    occupancy,
    special,
    hits: Number(occupancy.present || 0) + Number(special.hits || 0)
  }];
}));
class MaaTemplateProcess {
  constructor() {
    this.pending = new Map(); this.sequence = 0;
    const python = join(project, "desktop", "bin", ".build", "venv", "Scripts", "python.exe");
    // Use the same hybrid sidecar as the desktop application for blind
    // evaluation.  This prevents the report from silently measuring the old
    // template-only experiment while production uses the new matcher.
    this.child = spawn(python, [join(project, "recognition", "native", "opencv_orb_matcher.py")], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let buffer = "";
    this.child.stdout.on("data", (chunk) => { buffer += chunk.toString(); let index = buffer.indexOf("\n"); while (index >= 0) { const line = buffer.slice(0, index).trim(); buffer = buffer.slice(index + 1); if (line) { try { const result = JSON.parse(line); const pending = this.pending.get(result.requestId); if (pending) { this.pending.delete(result.requestId); if (pending.timer) clearTimeout(pending.timer); (pending.resolve || pending)(result); } } catch {} } index = buffer.indexOf("\n"); } });
  }
  request(payload) {
    return new Promise((resolveRequest) => {
      const send = (requestPayload, done) => {
        const requestId = ++this.sequence;
        // A hung native request must not turn one bad frame into a 15-second
        // tail. The sidecar is persistent and the next request can recover;
        // report a bounded failure so P95 reflects the actual UI contract.
        const timer = setTimeout(() => { if (!this.pending.has(requestId)) return; this.pending.delete(requestId); try { this.child.kill(); } catch {} done({ available: false, matches: [], elapsedMs: 5000, reason: "native matcher request timeout" }); }, 5000);
        this.pending.set(requestId, { resolve: done, timer });
        const templates = (requestPayload.templates || []).slice(0, 40).map((item) => ({ ...item, absolutePath: item.absolutePath || item.path }));
        const candidates = (requestPayload.candidates || []).slice(0, 40);
        if (!this.child.stdin.writable) { done({ available: false, matches: [], elapsedMs: 0, reason: "native matcher sidecar is not writable" }); return; }
        this.child.stdin.write(`${JSON.stringify({ ...requestPayload, templates, candidates, requestId })}\n`);
      };
      const candidateRois = payload.candidates || [];
      if (nativePlayerTemplates.length && candidateRois.length) {
        const xs = payload.candidates.flatMap((item) => [Number(item.roi?.x || 0), Number(item.roi?.x || 0) + Number(item.roi?.width || 0)]);
        const ys = payload.candidates.flatMap((item) => [Number(item.roi?.y || 0), Number(item.roi?.y || 0) + Number(item.roi?.height || 0)]);
        payload = {
          ...payload,
          playerTemplates: nativePlayerTemplates,
          playerThreshold: .48,
          playerCandidates: candidateRois,
          // The fixed-grid candidates are useful for speed, but a marker can
          // be rendered above or between a node's painted ROI. Let the native
          // scanner also search the authoritative map rectangle once, while
          // keeping player templates isolated from semantic node matching.
          playerRegion: payload.playerRegion || null
        };
      }
      send(payload, (primary) => resolveRequest(primary));
    });
  }
  close() { this.child.kill(); }
}
class PaddleOcrProcess {
  constructor() {
    this.pending = new Map(); this.sequence = 0; this.resultsByImageData = new Map();
    const python = join(project, "desktop", "bin", ".build", "venv", "Scripts", "python.exe");
    const binary = join(project, "desktop", "bin", "lcb-paddleocr-recognizer", "lcb-paddleocr-recognizer.exe");
    // The packaged executable performs a cold ONNX extraction on every test
    // process and can exceed the evaluator timeout. Use the already-built
    // development runtime for deterministic blind measurements; packaging is
    // exercised separately by the desktop build checks.
    const command = python;
    const args = [join(project, "recognition", "native", "paddleocr_recognizer.py")];
    this.child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
      env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" } });
    let buffer = "";
    this.child.stdout.on("data", (chunk) => {
      buffer += chunk.toString(); let index = buffer.indexOf("\n");
      while (index >= 0) {
        const line = buffer.slice(0, index).trim(); buffer = buffer.slice(index + 1);
        if (line) {
          try { const result = JSON.parse(line); const pending = this.pending.get(result.requestId); if (pending?.imageDataUrl) this.resultsByImageData.set(pending.imageDataUrl, result); if (pending) { this.pending.delete(result.requestId); clearTimeout(pending.timer); pending.resolve(result); } } catch { /* Ignore sidecar noise. */ }
        }
        index = buffer.indexOf("\n");
      }
    });
    this.child.stdin.on("error", () => {});
  }
  request(payload) {
    return new Promise((resolveRequest) => {
      const requestPayload = payload.recognizeConstruction === true ? {
        ...payload,
        autoNodeSemantics: true,
        autoPlayerGrid: true,
        constructionCatalog: catalog.constructions,
        nodeLexicon: nodeOcrLexicon,
        playerTemplates: nativePlayerTemplates,
        playerRegion: payload.playerRegion || { x: 79, y: 95, width: 1022, height: 504 },
        playerThreshold: 0.48,
        batchMaxWidth: 96,
        regions: actionEvaluationRegions
      } : payload;
      const requestId = ++this.sequence;
      const timer = setTimeout(() => { if (!this.pending.has(requestId)) return; this.pending.delete(requestId); resolveRequest({ requestId, available: false, results: [], elapsedMs: 8000, reason: "PaddleOCR request timeout" }); }, 8000);
      this.pending.set(requestId, { resolve: resolveRequest, timer, imageDataUrl: requestPayload.imageDataUrl });
      try { this.child.stdin.write(`${JSON.stringify({ ...requestPayload, requestId })}\n`); } catch (error) { clearTimeout(timer); this.pending.delete(requestId); resolveRequest({ requestId, available: false, results: [], elapsedMs: 0, reason: String(error) }); }
    });
  }
  close() { try { this.child.kill(); } catch {} }
}

function normalizedCanvasDataUrl(pixels) {
  const canvas = normalizeFrame(pixels, { mode: "auto" }).canvas;
  const png = PNG.sync.write({ width: canvas.width, height: canvas.height, data: Buffer.from(canvas.data) });
  return { canvas, imageDataUrl: `data:image/png;base64,${png.toString("base64")}` };
}

function floorVector(image, size = { width: 48, height: 28 }) {
  const canvas = new Canvas(); canvas.width = size.width; canvas.height = size.height;
  canvas.getContext().drawImage(image, image.width * .16, image.height * .16, image.width * .68, image.height * .68, 0, 0, size.width, size.height);
  const pixels = canvas.getContext().getImageData(0, 0, size.width, size.height).data; const values = new Float32Array(size.width * size.height); let mean = 0;
  for (let i = 0; i < values.length; i += 1) { const p = i * 4; values[i] = luminance(pixels[p], pixels[p + 1], pixels[p + 2]); mean += values[i]; }
  mean /= values.length; let variance = 0; for (const value of values) variance += (value - mean) ** 2; const deviation = Math.sqrt(variance / values.length) || 1; for (let i = 0; i < values.length; i += 1) values[i] = (values[i] - mean) / deviation;
  return values;
}
function luminance(r, g, b) { return (r * .2126 + g * .7152 + b * .0722) / 255; }
function inferFloorText(image) {
  const source = floorVector(image); const scores = [];
  for (const floor of Object.keys(assetConfig.backgrounds?.floor || {})) {
    const path = assetConfig.backgrounds.floor[floor]?.path; if (!path) continue;
    try { const vector = floorVector(decode(join(project, "assets", path))); let scoreValue = 0; for (let i = 0; i < source.length; i += 1) scoreValue += source[i] * vector[i]; scores.push({ floor: Number(floor), score: scoreValue / source.length }); } catch {}
  }
  scores.sort((a, b) => b.score - a.score); const best = scores[0]; const template = floorConfig.templates?.find((item) => item.id === best?.floor);
  return best && best.score > .08 ? { floor: best.floor, text: template?.name || "", score: best.score, margin: best.score - (scores[1]?.score || 0) } : null;
}
const requestedCase = process.argv.find((arg) => arg.startsWith("--case="))?.slice(7);
// The normal blind run must measure the same single-request path as the
// desktop application. A second OCR pass is retained only for explicit
// diagnostics, otherwise it doubles model work and makes timing incomparable.
const ocrDiagnostics = process.argv.includes("--ocr-diagnostics");
const floorEvaluationEnabled = process.argv.includes("--floor");
const cases = readCases().filter((item) => !requestedCase || item.name === requestedCase); const results = [];
const nativeThreshold = Number(process.argv.find((arg) => arg.startsWith("--native-threshold="))?.slice("--native-threshold=".length) || .62);
const maaProcess = process.argv.includes("--maa-native") ? new MaaTemplateProcess() : null;
const ocrProcess = process.argv.includes("--maa-ocr") ? new PaddleOcrProcess() : null;
for (const item of cases) {
  const started = performance.now(); try { const pixels = decode(item.imagePath); const visualFloor = process.argv.includes("--floor") ? inferFloorText(pixels) : null; const rawImageDataUrl = `data:image/png;base64,${readFileSync(item.imagePath).toString("base64")}`; const constructionOcr = ocrProcess ? await ocrProcess.request({ imageDataUrl: rawImageDataUrl, normalizeFrame: true, recognizeConstruction: true, constructionCatalog: catalog.constructions, nodeLexicon: nodeOcrLexicon, playerTemplates: nativePlayerTemplates, playerRegion: { x: 79, y: 95, width: 1022, height: 504 }, playerThreshold: .48, batchMaxWidth: 96, regions: actionEvaluationRegions }) : null; const observation = analyzeBlackFlowImage(pixels, { catalog, cropMode: "auto", floorText: visualFloor?.text || "", constructionRanking: constructionOcr?.constructionRanking || null, nodeTemplateMatcher: process.argv.includes("--maa") ? maaSemanticMatcher : process.argv.includes("--icons") ? nodeTemplateMatcher : null }); const ocrNodeResults = new Map((constructionOcr?.results || []).filter((entry) => String(entry.id || "").startsWith("node:") && entry.semantic?.accepted).map((entry) => [String(entry.id).slice(5), entry])); for (const node of observation.nodes || []) { const semantic = ocrNodeResults.get(`r${node.row}c${node.column}`); if (!semantic) continue; node.name = semantic.text === "空节点" ? "林间空地" : semantic.text; node.displayName = node.name; node.rejected = semantic.text === "未知节点"; node.confidence = semantic.confidence; node.evidence = "maa-paddleocr-fixed-grid"; } if (observation.map) observation.map.nodes = observation.nodes; const firstAction = (constructionOcr?.results || []).find((entry) => String(entry.id || "").startsWith("action-points-") && /^\d{1,2}$/.test(String(entry.text || ""))); if (firstAction) observation.actionPoints = { value: Number(firstAction.text), rawText: firstAction.text, source: "maa-paddleocr-action" }; applyNativePlayerScan(observation, constructionOcr); let nativeTemplate = null; if (maaProcess) { const candidates = observation.nodes.filter((node) => node.observed && node.roi).map((node) => ({ id: node.id, roi: node.roi })); nativeTemplate = await maaProcess.request({ imageDataUrl: rawImageDataUrl, templates: nativeTemplates, playerTemplates: nativePlayerTemplates, candidates, playerRegion: observation.regions?.map || null, threshold: nativeThreshold }); if (nativeTemplate?.matches?.length) { const byId = new Map(nativeTemplate.matches.filter((match) => semanticByAsset.has(match.assetKey)).map((match) => [match.candidateId, match])); observation.nodes = observation.nodes.map((node) => { const match = byId.get(node.id); if (!match) return node; if (match.accepted === false) return { ...node, semanticRejected: true, templateAccepted: false, templateMargin: Number(match.margin || 0), confidence: { level: "unknown", value: Number(match.score || 0), reason: "模板 Top-2 分差不足，拒识" } }; const semantic = semanticByAsset.get(match.assetKey) || {}; return { ...node, templateId: match.templateId, assetKey: match.assetKey || node.assetKey, displayName: semantic.displayName || node.displayName, semanticType: semantic.semanticType || node.semanticType, type: semantic.semanticType || node.type, evidence: match.method === "pixel-template" ? "opencv-masked-multiscale" : "opencv-orb-ransac", confidence: { level: "confirmed", value: Math.min(.98, match.score), reason: match.method === "pixel-template" ? "OpenCV masked multi-scale correlation" : "ORB BFMatcher RANSAC" }, templateMargin: Number(match.margin || 0), templateAccepted: Boolean(match.accepted) }; }); if (observation.map) observation.map.nodes = observation.nodes; } applyNativePlayerScan(observation, nativeTemplate); } const maaOccupancy = process.argv.includes("--maa-diagnostics") ? (() => { const canvas = normalizeFrame(pixels, { mode: "auto" }).canvas; const scene = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height); return Object.fromEntries(catalog.constructions.filter((construction) => construction.rows >= 3 && construction.columns >= 5).map((construction) => { const value = scoreConstructionWithMaaTemplates(scene, construction, preparedMaaTemplates, { threshold: .58, searchRadius: 0 }); return [construction.id, { score: Number((value.score || 0).toFixed(3)), validMean: Number((value.validMean || 0).toFixed(3)), invalidMean: Number((value.invalidMean || 0).toFixed(3)), explained: Number((value.explained || 0).toFixed(3)), present: value.present || 0, total: value.total || 0, tp: value.truePositive || 0, fp: value.falsePositive || 0, fn: value.falseNegative || 0 }]; })); })() : null; const truth = scoreOnlyTruthForCase(item); const evaluation = score(observation, truth, nativeTemplate); results.push({ id: item.id, image: item.name, elapsedMs: Math.round((performance.now() - started) * 100) / 100, score: evaluation, prediction: { floor: observation.floor, actionPoints: observation.actionPoints, currentNode: observation.currentNode, constructionId: observation.map?.constructionId, constructionCandidates: observation.constructionCandidates?.slice(0, 3).map((x) => ({ id: x.id, score: Number(Number(x.score || 0).toFixed(3)), subScores: Object.fromEntries(Object.entries(x.subScores || {}).map(([key, value]) => [key, Number(Number(value).toFixed(3))])), margin: Number(Number(x.margin || 0).toFixed(3)), ambiguous: Boolean(x.ambiguous) })), nodes: observation.nodes?.map((n) => ({ row: n.row, column: n.column, name: n.displayName || n.name, id: n.id, rejected: Boolean(n.semanticRejected), confidence: n.confidence?.value ?? null })) }, diagnostics: { visualFloor, constructionOcr: constructionOcr?.constructionRanking || null, nativeTemplate: nativeTemplate ? { available: nativeTemplate.available, elapsedMs: nativeTemplate.elapsedMs, workers: nativeTemplate.workers, matches: nativeTemplate.matches?.length || 0, algorithm: nativeTemplate.algorithm, threshold: nativeThreshold } : null, maaOccupancy, coloredNodeCount: observation.diagnostics?.coloredNodeCount, nodeCandidates: observation.diagnostics?.nodeCandidates?.length, nodeCount: observation.nodes?.length, rejectedNodes: observation.nodes?.filter((node) => node.semanticRejected || node.confidence?.level === "unknown").length || 0, constructionAmbiguous: Boolean(observation.constructionCandidates?.[0]?.ambiguous) } }); }
  catch (error) { results.push({ id: item.id, image: item.name, imagePath: item.imagePath, elapsedMs: Math.round((performance.now() - started) * 100) / 100, error: String(error?.stack || error) }); }
}
// Optional OCR is deliberately a post-inference evaluation stage. It receives
// only normalized pixels and a fixed action-digit ROI, then writes diagnostics
// back to the already-created result; no truth or filename is sent to OCR.
if (ocrProcess) {
  for (const item of results) {
    if (item.error) continue;
    const sourceCase = cases.find((candidate) => candidate.id === item.id);
    if (!sourceCase) continue;
    const pixels = decode(sourceCase.imagePath);
    const rawImageDataUrl = `data:image/png;base64,${readFileSync(sourceCase.imagePath).toString("base64")}`;
    const started = performance.now();
    // The counter is a single glyph around the upper-right HUD.  Submit a
    // small set of overlapping ROIs because window scaling and the glow
    // animation move its visible ink by a few pixels.  The sidecar performs
    // grayscale/threshold variants and marks these requests digitOnly, so
    // punctuation or Chinese OCR can never become an AP value.
    const actionRegions = [
      // The normalized viewport can be vertically letterboxed; in those
      // captures the right HUD shifts left by about 20 px. Keep two centered
      // crops for that layout in addition to the tight 16:9 crops below.
      { x: 1100, y: 120, width: 72, height: 68 },
      { x: 1112, y: 126, width: 48, height: 56 },
      { x: 1158, y: 120, width: 46, height: 68 },
      { x: 1162, y: 126, width: 38, height: 56 },
      { x: 1152, y: 114, width: 58, height: 82 },
      { x: 1166, y: 130, width: 30, height: 48 }
    ].map((roi, index) => ({ id: `action-points-${index + 1}`, roi, withoutDet: true, digitOnly: true }));
    const construction = catalog.constructions.find((candidate) => candidate.id === item.prediction?.constructionId);
    const seed = construction ? evaluationGridSeeds[`${construction.rows}x${construction.columns}`] : null;
    const nodeRegions = seed && construction ? [...construction.nodes]
      .sort((first, second) => first.row - second.row || first.column - second.column)
      .map((node) => {
        const x = Math.round(seed[0] + (node.column - 1) * seed[2]);
        const y = Math.round(seed[1] + (node.row - 1) * seed[3]);
        return { id: `node:r${node.row}c${node.column}`, nodeSemantic: true,
          roi: { x: x - 46, y: y + 15, width: 92, height: 36 } };
      }) : [];
    const ocr = ocrDiagnostics
      ? await ocrProcess.request({ imageDataUrl: rawImageDataUrl, normalizeFrame: true,
        regions: [...actionRegions, ...nodeRegions], nodeLexicon: nodeOcrLexicon, batchMaxWidth: 96 })
      : (ocrProcess.resultsByImageData.get(rawImageDataUrl) || null);
    const actionResults = (ocr?.results || []).filter((record) => String(record.id || "").startsWith("action-points-"));
    const records = actionResults.filter((record) => record && /^\d{1,2}$/.test(String(record.text || "")));
    // Prefer consensus across overlapping crops; confidence breaks ties.
    const grouped = new Map();
    for (const record of records) { const key = String(record.text); const item = grouped.get(key) || { value: Number(key), count: 0, confidence: 0, records: [] }; item.count += 1; item.confidence = Math.max(item.confidence, Number(record.confidence || 0)); item.records.push(record); grouped.set(key, item); }
    // OCR is a secondary witness.  A single low-confidence CTC result must
    // never overwrite the recognizer's classical pixel-shape result (the
    // supplied captures commonly decode the purple glow as `87`).  Require a
    // real consensus: either two independent crops agree with confidence
    // >= .50, or one crop is exceptionally confident (>= .82).  Otherwise
    // retain the value produced by the main image recognizer and expose the
    // rejected OCR candidates only in diagnostics.
    // The centered wide ROI (action-points-5) keeps the complete glyph and
    // avoids the purple glow being mistaken for a narrow ``1`` by a tight
    // crop.  It is a geometry-based preference, not sample-specific data:
    // only the fixed ROI id and the unmodified variant are considered here.
    // Prefer that evidence whenever it is a valid high-confidence digit;
    // otherwise fall back to the general multi-crop consensus below.
    const stableWide = records
      .filter((candidate) => candidate.id === "action-points-5" && Number(candidate.variant) === 0
        && candidate.confidence >= .70 && /^\d{1,2}$/.test(String(candidate.text || "")))
      .sort((a, b) => Number(b.confidence || 0) - Number(a.confidence || 0))[0] || null;
    const credible = [...grouped.values()]
      .filter((candidate) => candidate.confidence >= .50 && (candidate.count >= 2 || candidate.confidence >= .82))
      .sort((a, b) => b.count - a.count || b.confidence - a.confidence);
    const selected = stableWide
      ? { value: Number(stableWide.text), count: 1, confidence: Number(stableWide.confidence || 0), records: [stableWide] }
      : (credible[0] || null);
    const record = selected?.records?.[0] || actionResults[0] || {};
    const textValue = String(selected ? selected.value : "").replace(/[^0-9]/g, "");
    const ocrValue = /^\d{1,2}$/.test(textValue) ? Number(textValue) : null;
    const fallbackValue = Number.isInteger(item.prediction?.actionPoints?.value)
      ? item.prediction.actionPoints.value : null;
    const value = ocrValue === null ? fallbackValue : ocrValue;
    item.prediction ||= {};
    item.prediction.actionPoints = value === null
      ? { value: null, rawText: record.text || "", source: "unconfirmed-action-ocr" }
      : { value, rawText: selected ? record.text || "" : item.prediction.actionPoints?.rawText || "", source: selected ? "maa-paddleocr-consensus" : (item.prediction.actionPoints?.source || "classical-shape"), confidence: selected ? record.confidence : item.prediction.actionPoints?.confidence };
    item.diagnostics ||= {};
    item.diagnostics.actionOcr = { available: Boolean(ocr?.available), text: record.text || "", confidence: Number(record.confidence || 0), candidates: actionResults.map((entry) => ({ id: entry.id, text: entry.text || "", rawText: entry.rawText || "", confidence: Number(entry.confidence || 0), variant: entry.variant })), elapsedMs: Number(ocr?.elapsedMs || (performance.now() - started)), algorithm: ocr?.algorithm || "MAA PaddleOCR DB detector + batched rec ONNX + CTC postprocess" };
    const semanticResults = new Map((ocr?.results || [])
      .filter((entry) => String(entry.id || "").startsWith("node:") && entry.semantic?.accepted)
      .map((entry) => [String(entry.id).slice(5), entry]));
    for (const node of item.prediction?.nodes || []) {
      const semantic = semanticResults.get(`r${node.row}c${node.column}`);
      if (!semantic) continue;
      node.name = semantic.text === "空节点" ? "林间空地" : semantic.text;
      node.rejected = semantic.text === "未知节点";
      node.confidence = semantic.confidence;
    }
    item.diagnostics.nodeOcr = {
      available: Boolean(ocr?.available), provider: ocr?.provider || null,
      detectedTitleBarPixels: detectBrightTitleBar(pixels),
      nodeCount: nodeRegions.length, fallbackCount: Number(ocr?.fallbackCount || 0),
      prefilteredEmptyCount: Number(ocr?.prefilteredEmptyCount || 0),
      batchElapsedMs: Number(ocr?.batchElapsedMs || 0),
      accepted: semanticResults.size,
      rejected: (ocr?.results || []).filter((entry) => String(entry.id || "").startsWith("node:") && !entry.semantic?.accepted)
        .map((entry) => ({ id: entry.id, rawText: entry.rawText, text: entry.text,
          primary: entry.primary, fallback: entry.fallback })),
      algorithm: "fixed-grid Canny-tight batch OCR + staged high-resolution/normalized fallback",
      // Preserve the sidecar's stage timing and decision counters so the
      // evaluator can distinguish OCR work from PNG decode/construction. The
      // values are generated from pixels in this request only.
      timings: ocr?.timings || null,
      decisionCounts: ocr?.nodeDecisionCounts || null,
      sidecarElapsedMs: Number(ocr?.elapsedMs || 0),
      playerScan: ocr?.playerScan || null
    };
    const truth = scoreOnlyTruthForCase(sourceCase);
    if (item.score?.supervised && Number.isInteger(truth?.actionPoints)) {
      item.score.actionPointPredicted = value;
      item.score.actionPointExpected = truth.actionPoints;
      item.score.actionPointCorrect = value === truth.actionPoints;
    }
    if (item.score?.supervised && truth?.rows?.length) {
      const pairs = nodePairs(item.prediction?.nodes || [], truth);
      const expected = truth.names.map(normalize);
      const predicted = (item.prediction?.nodes || []).map((node) => normalize(node.name || ""));
      const hits = pairs.filter((pair) => pair.expected !== "<none>" && pair.expected === pair.predicted).length;
      item.score.pairs = pairs;
      item.score.nodeHits = hits;
      item.score.nodeExpected = expected.length;
      item.score.nodePredicted = predicted.length;
      item.score.nodeAccuracy = hits / Math.max(1, expected.length);
      item.score.nodePrecision = hits / Math.max(1, predicted.length);
      item.score.nodeRecall = hits / Math.max(1, expected.length);
      item.score.nodeF1 = hits ? (2 * hits) / Math.max(1, predicted.length + expected.length) : 0;
      item.score.exactNodes = hits === expected.length && predicted.length === expected.length;

    }
    // `constructionOcr` is the single recognition request used above.  The
    // later action/node fusion only reads its already returned results and
    // must not add `ocr.elapsedMs` a second time.  The old evaluator doubled
    // this cost, making the reported blind P50/P95 unrelated to the actual
    // one-frame contract.
    item.elapsedMs = Math.round(item.elapsedMs * 100) / 100;
  }
}
ocrProcess?.close();

// Derive semantic rejection counters after each frame has been scored. This
// keeps the existing per-image diagnostics compatible while exposing a
// denominator that excludes inferred grid cells when measuring refusal rate.
for (const item of results) {
  const nodes = item.prediction?.nodes || [];
  if (item.score?.supervised) {
    item.prediction ||= {};
    item.prediction.player = {
      predictedRow: item.score.playerRowPredicted,
      predictedColumn: item.score.playerColumnPredicted,
      expectedRow: item.score.playerRowExpected,
      expectedColumn: item.score.playerColumnExpected,
      correct: item.score.playerCorrect
    };
  }
  const nativeMatches = Number(item.diagnostics?.nativeTemplate?.matches || 0);
  const observed = nodes.filter((node) => node.rejected || node.confidence !== null);
  const rejected = nodes.filter((node) => node.rejected).length;
  item.diagnostics ||= {};
  item.diagnostics.semanticDecisionCount = nativeMatches || item.diagnostics.coloredNodeCount || observed.length;
  item.diagnostics.semanticRejectedCount = rejected;
}
const supervised = results.filter((r) => r.score?.supervised); const nodeCases = supervised.filter((r) => r.score.nodeExpected > 0); const nodeHits = nodeCases.reduce((s, r) => s + r.score.nodeHits, 0); const nodeExpected = nodeCases.reduce((s, r) => s + r.score.nodeExpected, 0);
const ratio = (field) => { const vals = supervised.map((r) => r.score?.[field]).filter((v) => typeof v === "boolean"); return vals.length ? vals.filter(Boolean).length / vals.length : null; };
const artifactCases = supervised.filter((r) => r.score.artifactCorrect !== null);
const actionCases = supervised.filter((r) => r.score.actionPointCorrect !== null);
const percentiles = (values) => {
  const sorted = values.filter(Number.isFinite).slice().sort((a, b) => a - b); if (!sorted.length) return { p50: null, p95: null };
  const at = (fraction) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1))];
  return { p50: at(.5), p95: at(.95) };
};
const matrix = (items, expectedField, predictedField) => items.reduce((output, item) => {
  if (!item.score?.supervised) return output;
  const expected = item.score?.[expectedField] ?? "<missing>";
  const predicted = item.score?.[predictedField] ?? "<missing>";
  output[expected] ||= {}; output[expected][predicted] = (output[expected][predicted] || 0) + 1; return output;
}, {});
const nodeConfusionMatrix = nodeCases.reduce((output, item) => {
  for (const pair of item.score.pairs || []) { output[pair.expected] ||= {}; output[pair.expected][pair.predicted] = (output[pair.expected][pair.predicted] || 0) + 1; }
  return output;
}, {});
const conditional = nodeCases.filter((item) => item.score.constructionCorrect === true);
const conditionalHits = conditional.reduce((sum, item) => sum + item.score.nodeHits, 0);
const conditionalExpected = conditional.reduce((sum, item) => sum + item.score.nodeExpected, 0);
const conditionalPredicted = conditional.reduce((sum, item) => sum + item.score.nodePredicted, 0);
const elapsed = percentiles(results.map((item) => item.elapsedMs));
const ambiguousAll = results.filter((item) => item.diagnostics?.constructionAmbiguous).length;
const ambiguousSupervised = supervised.filter((item) => item.diagnostics?.constructionAmbiguous).length;
const semanticDecisionCount = results.reduce((sum, item) => sum + Number(item.diagnostics?.semanticDecisionCount || 0), 0);
const semanticRejectedCount = results.reduce((sum, item) => sum + Number(item.diagnostics?.semanticRejectedCount || 0), 0);
maaProcess?.close();
const allGridNodeCount = results.reduce((sum, item) => sum + Number(item.diagnostics?.nodeCount || 0), 0);
const rejectedNodeCount = results.reduce((sum, item) => sum + Number(item.diagnostics?.rejectedNodes || 0), 0);
const report = { sampleCount: results.length, supervisedImages: supervised.length, unsupervisedImages: results.length - supervised.length, supervisedNodeCount: nodeExpected, metrics: { nodeHitAccuracy: nodeHits / Math.max(1, nodeExpected), nodePrecision: nodeHits / Math.max(1, nodeCases.reduce((sum, item) => sum + item.score.nodePredicted, 0)), nodeRecall: nodeHits / Math.max(1, nodeExpected), nodeF1: nodeHits ? (2 * nodeHits) / Math.max(1, nodeCases.reduce((sum, item) => sum + item.score.nodePredicted, 0) + nodeExpected) : 0, exactNodeMapAccuracy: nodeCases.filter((r) => r.score.exactNodes).length / Math.max(1, nodeCases.length), constructionAccuracy: ratio("constructionCorrect"), floorAccuracy: floorEvaluationEnabled ? ratio("floorCorrect") : null, floorEvaluationEnabled, playerAccuracy: ratio("playerCorrect"), actionPointAccuracy: actionCases.length ? actionCases.filter((r) => r.score.actionPointCorrect).length / actionCases.length : null, actionPointCases: actionCases.length, artifactAccuracy: artifactCases.length ? artifactCases.filter((r) => r.score.artifactCorrect).length / artifactCases.length : null, artifactCases: artifactCases.length, meanElapsedMs: results.reduce((s, r) => s + r.elapsedMs, 0) / Math.max(1, results.length), p50ElapsedMs: elapsed.p50, p95ElapsedMs: elapsed.p95, rejectedNodeCount, rejectedNodeRate: allGridNodeCount ? rejectedNodeCount / allGridNodeCount : null, rejectedNodeDenominator: "expanded-grid-nodes", semanticRejectedCount, semanticDecisionCount, semanticRejectedRate: semanticDecisionCount ? semanticRejectedCount / semanticDecisionCount : null, ambiguousConstructionCount: ambiguousAll, ambiguousConstructionSupervisedCount: ambiguousSupervised, ambiguousConstructionRate: results.length ? ambiguousAll / results.length : null, ambiguousConstructionSupervisedRate: supervised.length ? ambiguousSupervised / supervised.length : null, constructionCorrectNodePrecision: conditionalHits / Math.max(1, conditionalPredicted), constructionCorrectNodeRecall: conditionalHits / Math.max(1, conditionalExpected), constructionCorrectNodeF1: conditionalHits ? (2 * conditionalHits) / Math.max(1, conditionalPredicted + conditionalExpected) : 0, constructionCorrectNodeCases: conditional.length }, confusion: { construction: matrix(supervised, "constructionExpected", "constructionPredicted"), nodeClass: nodeConfusionMatrix }, results };
if (process.argv.includes("--summary")) {
  for (const item of results) console.log(`${item.image}\t${item.elapsedMs}ms\tnode=${item.score?.nodeAccuracy ?? "-"}\tconstruction=${item.score?.constructionPredicted ?? "-"}/${item.score?.constructionExpected ?? "-"}\tfloor=${item.prediction?.floor?.value ?? "-"}\tap=${item.prediction?.actionPoints?.value ?? "-"}\tplayer=${item.score?.playerCorrect ?? "-"}\tmaa=${item.diagnostics?.nativeTemplate ? `${item.diagnostics.nativeTemplate.matches}@${item.diagnostics.nativeTemplate.elapsedMs}ms` : "-"}\tcandidates=${item.prediction?.constructionCandidates?.map((c) => `${c.id}:${c.score}`).join(",") || "-"}`);
  console.log(JSON.stringify(report.metrics));
} else console.log(JSON.stringify(report, null, 2));
