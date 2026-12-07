import { mapGridCells } from "../map-layer-layout.mjs";

function inFlowerbed(center, cell) {
  return Math.abs(center.row - cell.row) + Math.abs(center.column - cell.column) <= 1;
}

export function flowerbedCoverageCells(map, { centerIds = [], nodeIds = [] } = {}) {
  const covered = new Set(nodeIds);
  const centerSet = new Set(centerIds);
  const centers = map.nodes.filter(({ id }) => centerSet.has(id));
  return mapGridCells(map).filter((cell) =>
    covered.has(cell.node?.id) || centers.some((center) => inFlowerbed(center, cell)));
}

export function cressonFlowerbedCommand(nodes, landingId, floor) {
  if (![4, 5].includes(Number(floor))) return null;
  const landing = nodes.find((node) => node.id === landingId);
  if (!landing) return null;
  const neighbours = nodes.filter((node) => node.id !== landingId && node.mapLayer === landing.mapLayer
    && inFlowerbed(landing, node));
  return {
    type: "effect", effect: "flowerbed", nodeIds: [landingId, ...neighbours.map((node) => node.id)],
    persistent: true, flashCount: 3,
  };
}

export function mergeFlowerbedEffect(effects, command, constructionId) {
  const current = Array.isArray(effects) ? effects : [];
  const key = String(constructionId || "");
  const existing = current.find((effect) => effect?.effect === "flowerbed" && String(effect.constructionId || "") === key);
  const nodeIds = [...new Set([...(existing?.nodeIds || []), ...(command?.nodeIds || [])].filter(Boolean))];
  const merged = {
    ...(existing || {}), ...(command || {}), effect: "flowerbed", constructionId: key,
    nodeIds, flashNodeIds: existing?.flashNodeIds || [], flashToken: Number(existing?.flashToken || 0),
    persistent: true, phase: "sustain",
  };
  return [...current.filter((effect) => effect !== existing), merged];
}

export function landsInCressonFlowerbed(effect, landingId) {
  return Boolean(landingId && effect?.nodeIds?.includes(landingId));
}

export function triggerFlowerbedFlash(effects, path, constructionId, { includeStartingNode = false, flash = true } = {}) {
  const entered = new Set((Array.isArray(path) ? path : []).slice(includeStartingNode ? 0 : 1));
  if (!entered.size) return { effects, nodeIds: [] };
  let hit = [];
  const next = (Array.isArray(effects) ? effects : []).map((effect) => {
    if (effect?.effect !== "flowerbed" || String(effect.constructionId || "") !== String(constructionId || "")) return effect;
    hit = effect.nodeIds.filter((nodeId) => entered.has(nodeId));
    return flash && hit.length ? { ...effect, flashNodeIds: hit, flashToken: Number(effect.flashToken || 0) + 1 } : effect;
  });
  return { effects: next, nodeIds: hit };
}
