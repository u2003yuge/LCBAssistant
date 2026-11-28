/**
 * Blind-set evaluator.  The caller supplies image bytes (or an opaque image
 * object) and a recognizer callback.  File names are intentionally replaced by
 * opaque ids before recognition so a recognizer cannot use naming conventions.
 * Ground truth is consumed only by this test-side module.
 */

function normalizeText(value) {
  return String(value || "")
    .replaceAll("**", "")
    .replaceAll("~~", "")
    .replace(/[“”]/g, '"')
    .replace("空节点", "林间空地")
    .trim();
}
function equalText(left, right) { return normalizeText(left) === normalizeText(right); }

export function parseAnnotation(markdown) {
  const rows = [];
  let playerNode = null;
  let playerRow = null;
  let playerColumn = null;
  let constructionId = null;
  const heading = String(markdown || "").match(/^##\s+([0-9]+[a-z])(?:[_-].*)?\s*$/im);
  if (heading) constructionId = heading[1];
  for (const line of String(markdown || "").split(/\r?\n/)) {
    const match = line.match(/^\s*-\s*(.+?)\s*$/);
    if (!match) continue;
    const row = match[1].split("、").map((item, column) => {
      const marked = item.includes("**");
      const value = item.replaceAll("**", "").trim();
      if (marked) { playerNode = value; playerRow = rows.length + 1; playerColumn = column + 1; }
      return value;
    }).filter(Boolean);
    if (row.length) rows.push(row);
  }
  return { rows, playerNode, playerRow, playerColumn, playerIndex: playerRow && playerColumn ? rows.slice(0, playerRow - 1).reduce((sum, row) => sum + row.length, 0) + playerColumn - 1 : null, constructionId, floor: constructionId ? Number(constructionId[0]) : null, nodeCount: rows.reduce((sum, row) => sum + row.length, 0) };
}

function matchNodeNames(predictedNodes, truthRows) {
  const expected = truthRows.flat().map(normalizeText);
  const predicted = predictedNodes.map((node) => normalizeText(node.displayName || node.name || ""));
  // Prefer row/column alignment when the fixed-grid recognizer exposes it;
  // otherwise retain the deterministic reading-order fallback.
  const hasGrid = predictedNodes.some((node) => Number.isFinite(node.row) && Number.isFinite(node.column));
  let correct = 0;
  if (hasGrid) {
    for (let row = 0; row < truthRows.length; row += 1) {
      const expectedRow = truthRows[row].map(normalizeText);
      const actualRow = predictedNodes.filter((node) => Number(node.row) === row + 1).sort((a, b) => Number(a.column) - Number(b.column)).map((node) => normalizeText(node.displayName || node.name || ""));
      expectedRow.forEach((value, index) => { if (actualRow[index] === value) correct += 1; });
    }
  } else {
    expected.forEach((value, index) => { if (predicted[index] === value) correct += 1; });
  }
  return { expected, predicted, correct };
}

export function scoreBlindObservation(observation, truth) {
  const predictedNodes = observation?.nodes || observation?.map?.nodes || [];
  const truthRows = truth?.rows || [];
  const { expected: expectedNames, predicted: predictedNames, correct: nodeCorrect } = matchNodeNames(predictedNodes, truthRows);
  const nodeMissing = Math.max(0, expectedNames.length - predictedNames.length);
  const nodeExtra = Math.max(0, predictedNames.length - expectedNames.length);
  const nodeTotal = Math.max(expectedNames.length, predictedNames.length);
  const expectedPlayer = truth?.playerNode || null;
  const predictedPlayerId = observation?.currentNode || observation?.player?.nearestNode?.id || null;
  const predictedPlayerIndex = predictedNodes.findIndex((node) => node.id === predictedPlayerId);
  const expectedPlayerIndex = Number.isInteger(truth?.playerIndex) ? truth.playerIndex : expectedNames.findIndex((name) => equalText(name, expectedPlayer));
  return {
    construction: equalText(observation?.map?.constructionId, truth?.constructionId),
    nodesCorrect: nodeCorrect,
    nodesTotal: nodeTotal,
    nodesExpected: expectedNames.length,
    nodesPredicted: predictedNames.length,
    nodesMissing: nodeMissing,
    nodesExtra: nodeExtra,
    player: expectedPlayer ? (predictedPlayerIndex >= 0 && expectedPlayerIndex >= 0 ? predictedPlayerIndex === expectedPlayerIndex : false) : null,
    actionPoints: Number.isInteger(truth?.actionPoints) ? observation?.actionPoints?.value === truth.actionPoints : null,
    floor: Number.isInteger(truth?.floor) ? observation?.floor?.value === truth.floor : null,
    nodePrecision: nodeCorrect / Math.max(1, predictedNames.length),
    nodeRecall: nodeCorrect / Math.max(1, expectedNames.length),
    nodeF1: nodeCorrect ? (2 * nodeCorrect) / Math.max(1, predictedNames.length + expectedNames.length) : 0
  };
}

export async function evaluateBlindSet(cases, recognize) {
  const results = [];
  for (let index = 0; index < cases.length; index += 1) {
    const item = cases[index];
    const opaqueInput = { image: item.image, id: `blind-${index + 1}` };
    const started = performance.now();
    const observation = await recognize(opaqueInput);
    results.push({ id: opaqueInput.id, score: scoreBlindObservation(observation, item.truth), elapsedMs: performance.now() - started });
  }
  const count = Math.max(1, results.length);
  const mean = (field) => results.filter((item) => item.score[field] !== null).reduce((sum, item) => sum + (item.score[field] ? 1 : 0), 0) / Math.max(1, results.filter((item) => item.score[field] !== null).length);
  const nodeCorrect = results.reduce((sum, item) => sum + item.score.nodesCorrect, 0);
  const nodeTotal = results.reduce((sum, item) => sum + item.score.nodesTotal, 0);
  return {
    cases: results,
    metrics: {
      constructionAccuracy: mean("construction"),
      nodeSemanticAccuracy: nodeCorrect / Math.max(1, nodeTotal),
      playerAccuracy: mean("player"),
      actionPointAccuracy: mean("actionPoints"),
      floorAccuracy: mean("floor"),
      meanElapsedMs: results.reduce((sum, item) => sum + item.elapsedMs, 0) / count
    }
  };
}
