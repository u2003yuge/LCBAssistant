/* Test-side blind evaluator. Runtime receives only an Image object and the
 * catalog. Annotation markdown is parsed here, after recognition returns. */
import { app, BrowserWindow } from "electron";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve, parse } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Keep the evaluator deterministic in headless/CI environments.  GPU and
// sandbox startup failures otherwise leave Electron alive without surfacing
// an actionable error to the test runner.
app.commandLine.appendSwitch("disable-gpu");
app.commandLine.appendSwitch("disable-gpu-compositing");
app.commandLine.appendSwitch("no-sandbox");
process.on("uncaughtException", (error) => { console.error("[blind-eval] uncaught", error?.stack || error); process.exitCode = 1; });
process.on("unhandledRejection", (error) => { console.error("[blind-eval] rejection", error?.stack || error); process.exitCode = 1; });

const project = resolve(fileURLToPath(new URL("..", import.meta.url)));
const sampleRoot = resolve(process.argv[2] || join(project, "..", "示例"));
const catalog = JSON.parse(readFileSync(join(project, "config", "map-constructions.json"), "utf8"));

function parseTruth(markdown) {
  const rows = [];
  let player = null; let playerRow = null; let playerColumn = null;
  let constructionId = null;
  const heading = String(markdown || "").match(/^##\s+([0-9]+[a-z])(?:[_-].*)?\s*$/im);
  if (heading) constructionId = heading[1];
  for (const line of String(markdown || "").split(/\r?\n/)) {
    const heading = line.match(/^##\s+([^\s]+)/);
    const row = line.match(/^\s*-\s*(.+?)\s*$/);
    if (row) {
      const values = row[1].split("、").map((value, column) => {
        if (value.includes("**")) { player = value.replaceAll("**", "").trim(); playerRow = rows.length + 1; playerColumn = column + 1; }
        return value.replaceAll("**", "").trim();
      }).filter(Boolean);
      if (values.length) rows.push(values);
    }
    if (heading) {
      // Header is test metadata, never passed to the recognizer.
    }
  }
  return { rows, names: rows.flat(), player, playerRow, playerColumn, playerIndex: playerRow && playerColumn ? rows.slice(0, playerRow - 1).reduce((sum, row) => sum + row.length, 0) + playerColumn - 1 : null, constructionId, floor: constructionId ? Number(constructionId[0]) : null };
}

function readCases() {
  return readdirSync(sampleRoot).filter((name) => /\.(png|jpe?g|webp)$/i.test(name)).sort().map((name, index) => {
    const stem = parse(name).name;
    const md = [".md", ".markdown"].map((ext) => join(sampleRoot, stem + ext)).find((file) => { try { return statSync(file).isFile(); } catch { return false; } });
    const suffix = stem.match(/_(\d+)$/)?.[1];
    const artifactNumber = suffix ? Number(suffix) : null;
    return { id: `blind-${index + 1}`, name, imagePath: join(sampleRoot, name), truth: md ? { ...parseTruth(readFileSync(md, "utf8")), artifactNumber } : (artifactNumber ? { artifactNumber } : null) };
  });
}

function dataUrl(file) {
  const ext = parse(file).ext.toLowerCase();
  const mime = ext === ".jpg" || ext === ".jpeg" ? "image/jpeg" : ext === ".webp" ? "image/webp" : "image/png";
  return `data:${mime};base64,${readFileSync(file).toString("base64")}`;
}

async function recognize(win, imageDataUrl) {
  const argument = JSON.stringify({ imageDataUrl, catalog });
  return win.webContents.executeJavaScript(`(async()=>{
    const input=${argument};
    const image=await new Promise((resolve,reject)=>{const value=new Image(); value.onload=()=>resolve(value); value.onerror=reject; value.src=input.imageDataUrl;});
    const o=window.LCBRecognition.analyze(image,{catalog:input.catalog,cropMode:"auto"});
    return {floor:o.floor, map:o.map, nodes:o.nodes, currentNode:o.currentNode, player:o.player, actionPoints:o.actionPoints, constructionCandidates:o.constructionCandidates, diagnostics:{coloredNodeCount:o.diagnostics?.coloredNodeCount, nodeCandidates:o.diagnostics?.nodeCandidates}};
  })()`);
}

function score(observation, truth) {
  if (!truth) return { supervised: false, predictedNodes: observation?.nodes?.length || 0 };
  const nodes = observation?.nodes || observation?.map?.nodes || [];
  const normalize = (value) => String(value || "").replaceAll("**", "").replace(/[“”]/g, '"').replace("空节点", "林间空地").trim();
  const predicted = nodes.map((node) => normalize(node.displayName || node.name || ""));
  const expected = (truth.names || []).map(normalize);
  let nodeHits = 0;
  const hasGrid = nodes.some((node) => Number.isFinite(node.row) && Number.isFinite(node.column));
  if (hasGrid) (truth.rows || []).forEach((row, rowIndex) => { const actual = nodes.filter((node) => Number(node.row) === rowIndex + 1).sort((a, b) => Number(a.column) - Number(b.column)).map((node) => normalize(node.displayName || node.name || "")); row.map(normalize).forEach((name, index) => { if (actual[index] === name) nodeHits += 1; }); });
  else nodeHits = expected.reduce((sum, name, index) => sum + (predicted[index] === name ? 1 : 0), 0);
  const predictedPlayerId = observation?.currentNode || observation?.player?.nearestNode?.id || null;
  const predictedPlayerIndex = nodes.findIndex((node) => node.id === predictedPlayerId);
  const expectedPlayerIndex = Number.isInteger(truth.playerIndex) ? truth.playerIndex : expected.findIndex((name) => name === normalize(truth.player));
  return {
    supervised: true,
    nodeHits,
    nodeExpected: expected.length,
    nodePredicted: predicted.length,
    nodeAccuracy: nodeHits / Math.max(1, expected.length),
    exactNodes: nodeHits === expected.length && predicted.length === expected.length,
    playerExpected: truth.player,
    playerPredicted: predictedPlayerId,
    playerIndexPredicted: predictedPlayerIndex,
    playerIndexExpected: expectedPlayerIndex,
    constructionExpected: truth.constructionId || null,
    constructionPredicted: observation?.map?.constructionId || observation?.constructionCandidates?.[0]?.id || null,
    constructionCorrect: truth.constructionId ? (observation?.map?.constructionId || observation?.constructionCandidates?.[0]?.id) === truth.constructionId : null,
    floorExpected: truth.floor,
    floorPredicted: observation?.floor?.value ?? null,
    floorCorrect: Number.isInteger(truth.floor) ? observation?.floor?.value === truth.floor : null,
    actionPointsPredicted: observation?.actionPoints?.value ?? null,
    artifactExpected: Number.isInteger(truth.artifactNumber) ? truth.artifactNumber : null,
    artifactPredicted: observation?.artifacts?.active?.number ?? null,
    artifactCorrect: Number.isInteger(truth.artifactNumber) ? observation?.artifacts?.active?.number === truth.artifactNumber : null,
    nodePrecision: nodeHits / Math.max(1, predicted.length),
    nodeRecall: nodeHits / Math.max(1, expected.length),
    nodeF1: nodeHits ? (2 * nodeHits) / Math.max(1, predicted.length + expected.length) : 0
  };
}

console.error(`[blind-eval] starting Electron ${process.versions.electron}, sampleRoot=${sampleRoot}`);
await Promise.race([
  app.whenReady(),
  new Promise((_, reject) => setTimeout(() => reject(new Error("Electron app.whenReady 超时")), 10000))
]);
const win = new BrowserWindow({ show: false, webPreferences: { contextIsolation: false, sandbox: false } });
win.webContents.on("console-message", (_event, _level, message) => process.stderr.write(`[page] ${message}\n`));
win.webContents.on("did-fail-load", (_event, code, description, url) => console.error(`[blind-eval] did-fail-load ${code} ${description} ${url}`));
await Promise.race([win.loadURL("http://127.0.0.1:4173/"), new Promise((_, reject) => setTimeout(() => reject(new Error("页面加载超时，请先启动 npm run preview")), 15000))]);
console.error("[blind-eval] page loaded");
await win.webContents.executeJavaScript("typeof window.LCBRecognition");
console.error("[blind-eval] recognition bridge ready");
await win.webContents.executeJavaScript("new Promise(r=>setTimeout(r,1500))");
const cases = readCases();
const results = [];
for (const item of cases) {
  const started = performance.now();
  try {
    const observation = await recognize(win, dataUrl(item.imagePath));
    results.push({ id: item.id, image: item.name, elapsedMs: Math.round((performance.now() - started) * 100) / 100, score: score(observation, item.truth), diagnostics: { constructionCandidates: observation.constructionCandidates?.slice(0, 3).map((x) => x.id), nodeCount: observation.nodes?.length, coloredNodeCount: observation.diagnostics?.coloredNodeCount, actionPoints: observation.actionPoints?.value, floor: observation.floor?.value } });
  } catch (error) {
    results.push({ id: item.id, image: item.name, elapsedMs: Math.round((performance.now() - started) * 100) / 100, error: String(error) });
  }
}
const supervised = results.filter((item) => item.score?.supervised);
const nodeSupervised = supervised.filter((item) => (item.score.nodeExpected || 0) > 0);
const nodeHits = nodeSupervised.reduce((sum, item) => sum + (item.score.nodeHits || 0), 0);
const nodeExpected = nodeSupervised.reduce((sum, item) => sum + (item.score.nodeExpected || 0), 0);
const mean = (field) => { const values = supervised.map((item) => item.score?.[field]).filter((value) => typeof value === "boolean"); return values.length ? values.filter(Boolean).length / values.length : null; };
const artifactCases = supervised.filter((item) => item.score.artifactCorrect !== null);
const report = { sampleCount: results.length, supervisedImages: supervised.length, unsupervisedImages: results.length - supervised.length, supervisedNodeCount: nodeExpected, metrics: { nodeHitAccuracy: nodeHits / Math.max(1, nodeExpected), nodePrecision: nodeSupervised.reduce((sum, item) => sum + (item.score.nodePrecision || 0), 0) / Math.max(1, nodeSupervised.length), nodeRecall: nodeSupervised.reduce((sum, item) => sum + (item.score.nodeRecall || 0), 0) / Math.max(1, nodeSupervised.length), nodeF1: nodeSupervised.reduce((sum, item) => sum + (item.score.nodeF1 || 0), 0) / Math.max(1, nodeSupervised.length), exactNodeMapAccuracy: nodeSupervised.filter((item) => item.score.exactNodes).length / Math.max(1, nodeSupervised.length), constructionAccuracy: mean("constructionCorrect"), floorAccuracy: mean("floorCorrect"), playerAccuracy: nodeSupervised.length ? nodeSupervised.filter((item) => item.score.playerIndexPredicted >= 0 && item.score.playerIndexPredicted === item.score.playerIndexExpected).length / nodeSupervised.length : null, actionPointAccuracy: null, artifactAccuracy: artifactCases.length ? artifactCases.filter((item) => item.score.artifactCorrect).length / artifactCases.length : null, artifactCases: artifactCases.length, meanElapsedMs: results.reduce((sum, item) => sum + item.elapsedMs, 0) / Math.max(1, results.length) }, results };
console.log(JSON.stringify(report, null, 2));
win.destroy();
app.quit();
