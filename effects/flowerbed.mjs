export function cressonFlowerbedCommand(nodes, landingId, floor) {
  if (![4, 5].includes(Number(floor))) return null;
  const landing = nodes.find((node) => node.id === landingId);
  if (!landing) return null;
  const neighbours = nodes.filter((node) => node.mapLayer === landing.mapLayer
    && Math.abs(node.row - landing.row) + Math.abs(node.column - landing.column) === 1);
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
