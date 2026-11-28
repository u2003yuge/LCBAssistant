import { rankConstructions } from "./construction-matcher.mjs";
import { estimateNodePitch, rankCompactMapTopology } from "./compact-map-topology.mjs";
import { applyNodeSemantics } from "./node-semantics.mjs";

function slotKey([x, y]) { return `${Number(x)}:${Number(y)}`; }

function edgeKey(first, second) {
  return [slotKey(first), slotKey(second)].sort().join("|");
}

function clamp(value, min = 0, max = 1) { return Math.max(min, Math.min(max, value)); }

function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function fitAxis(samples, fallbackStep) {
  if (!samples.length) return { step: fallbackStep, offset: 0 };
  const meanAxis = samples.reduce((sum, item) => sum + item.axis, 0) / samples.length;
  const meanValue = samples.reduce((sum, item) => sum + item.value, 0) / samples.length;
  const variance = samples.reduce((sum, item) => sum + (item.axis - meanAxis) ** 2, 0);
  const covariance = samples.reduce((sum, item) => sum + (item.axis - meanAxis) * (item.value - meanValue), 0);
  const step = variance > 1e-5 ? covariance / variance : fallbackStep;
  return { step, offset: meanValue - step * meanAxis };
}

function fittedTopology(construction, candidate, region) {
  const nodesById = new Map(construction.nodes.map((node) => [node.id, node]));
  const samples = (candidate?.mapping || []).map((item) => {
    const node = nodesById.get(item.nodeId);
    if (!node || !item.observed) return null;
    const point = item.coordinateSpace === "normalized"
      || (item.observed.x >= -0.02 && item.observed.x <= 1.02 && item.observed.y >= -0.02 && item.observed.y <= 1.02)
      ? item.observed
      : { x: (item.observed.x - region.x) / region.width, y: (item.observed.y - region.y) / region.height };
    return { node, point };
  }).filter(Boolean);
  const x = fitAxis(samples.map(({ node, point }) => ({ axis: node.column - 1, value: point.x })), 1 / Math.max(1, construction.columns - 1));
  const y = fitAxis(samples.map(({ node, point }) => ({ axis: node.row - 1, value: point.y })), 1 / Math.max(1, construction.rows - 1));
  return {
    point(node) {
      return {
        x: region.x + (x.offset + x.step * (node.column - 1)) * region.width,
        y: region.y + (y.offset + y.step * (node.row - 1)) * region.height,
      };
    },
  };
}

export function nearestTreeholeNode(construction, candidate, region, point, maxSpacingRatio = 0.62) {
  if (!construction?.nodes?.length || !candidate?.mapping?.length || !region?.width || !region?.height
    || !Number.isFinite(Number(point?.x)) || !Number.isFinite(Number(point?.y))) return null;
  const transform = fittedTopology(construction, candidate, region);
  const projected = construction.nodes.map((node) => ({ node, point: transform.point(node) }));
  const byId = new Map(projected.map((item) => [item.node.id, item.point]));
  const spacing = median((construction.edges || []).map(([from, to]) => {
    const first = byId.get(from); const second = byId.get(to);
    return first && second ? Math.hypot(first.x - second.x, first.y - second.y) : NaN;
  }).filter((value) => value > 0));
  if (!spacing) return null;
  const nearest = projected.map((item) => ({
    nodeId: item.node.id,
    distance: Math.hypot(Number(point.x) - item.point.x, Number(point.y) - item.point.y),
  })).sort((first, second) => first.distance - second.distance)[0];
  const maxDistance = spacing * Math.max(0.1, Math.min(0.9, Number(maxSpacingRatio) || 0.62));
  return nearest.distance <= maxDistance ? { ...nearest, maxDistance } : null;
}

function yellowShare(image, point, radius) {
  let yellow = 0;
  let samples = 0;
  for (let y = Math.round(point.y - radius); y <= point.y + radius; y += 2) {
    if (y < 0 || y >= image.height) continue;
    for (let x = Math.round(point.x - radius); x <= point.x + radius; x += 2) {
      if (x < 0 || x >= image.width) continue;
      const index = (y * image.width + x) * 4;
      const r = image.data[index];
      const g = image.data[index + 1];
      const b = image.data[index + 2];
      if (r > 145 && g > 105 && b < 155 && r > g * 1.08 && g > b * 1.22) yellow += 1;
      samples += 1;
    }
  }
  return samples ? yellow / samples : 0;
}

function treeholeStartScore(image, region, construction, candidate) {
  const transform = fittedTopology(construction, candidate, region);
  const start = construction.nodes.find((node) => node.id === construction.start);
  if (!start) return 0.5;
  const spacing = Math.min(region.width / Math.max(1, construction.columns - 1), region.height / Math.max(1, construction.rows - 1));
  const radius = Math.max(5, Math.min(15, spacing * 0.16));
  const startShare = yellowShare(image, transform.point(start), radius);
  const otherShares = construction.nodes.filter((node) => node.id !== start.id)
    .map((node) => yellowShare(image, transform.point(node), radius));
  const otherMean = otherShares.length ? otherShares.reduce((sum, value) => sum + value, 0) / otherShares.length : 0;
  return clamp(0.5 + (startShare - otherMean) * 3.5);
}

function roadSignal(image, first, second) {
  const dx = second.x - first.x;
  const dy = second.y - first.y;
  const length = Math.hypot(dx, dy) || 1;
  const nx = -dy / length;
  const ny = dx / length;
  let total = 0;
  let count = 0;
  for (const t of [0.3, 0.42, 0.54, 0.66, 0.78]) {
    const x = Math.round(first.x + dx * t);
    const y = Math.round(first.y + dy * t);
    let center = 0;
    let flank = 0;
    let samples = 0;
    for (let offset = -2; offset <= 2; offset += 1) {
      const cx = x + Math.round(nx * offset);
      const cy = y + Math.round(ny * offset);
      if (cx < 0 || cy < 0 || cx >= image.width || cy >= image.height) continue;
      const index = (cy * image.width + cx) * 4;
      center += (image.data[index] * 0.2126 + image.data[index + 1] * 0.7152 + image.data[index + 2] * 0.0722) / 255;
      samples += 1;
    }
    for (const side of [-1, 1]) {
      const fx = Math.round(x + nx * side * 8);
      const fy = Math.round(y + ny * side * 8);
      if (fx < 0 || fy < 0 || fx >= image.width || fy >= image.height) continue;
      const index = (fy * image.width + fx) * 4;
      flank += (image.data[index] * 0.2126 + image.data[index + 1] * 0.7152 + image.data[index + 2] * 0.0722) / 255;
    }
    if (samples) { total += center / samples - flank / 2; count += 1; }
  }
  return count ? total / count : 0;
}

function treeholeEdgeScore(image, region, construction, candidate) {
  const transform = fittedTopology(construction, candidate, region);
  const occupied = new Set(construction.nodes.map((node) => slotKey([node.column - 1, node.row - 1])));
  const present = new Set(construction.edges.map(([a, b]) => {
    const first = construction.nodes.find((node) => node.id === a);
    const second = construction.nodes.find((node) => node.id === b);
    return first && second ? edgeKey([first.column - 1, first.row - 1], [second.column - 1, second.row - 1]) : "";
  }));
  const onRoad = [];
  const offRoad = [];
  for (const node of construction.nodes) {
    const x = node.column - 1;
    const y = node.row - 1;
    for (const neighbor of [[x + 1, y], [x, y + 1]]) {
      if (!occupied.has(slotKey(neighbor))) continue;
      const other = construction.nodes.find((candidateNode) => candidateNode.column - 1 === neighbor[0] && candidateNode.row - 1 === neighbor[1]);
      if (!other) continue;
      const signal = roadSignal(image, transform.point(node), transform.point(other));
      (present.has(edgeKey([x, y], neighbor)) ? onRoad : offRoad).push(signal);
    }
  }
  const mean = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
  return clamp(0.5 + (mean(onRoad) - mean(offRoad)) * 3.5);
}

function emptyTreeholeResult(floor, reason) {
  return {
    floor: Number.isInteger(Number(floor)) ? Number(floor) : null,
    constructionId: null,
    active: false,
    candidates: [],
    nodeCount: 0,
    confidence: { level: "unknown", value: 0, reason },
  };
}

export function normalizeTreeholeCatalog(value) {
  const templates = Array.isArray(value?.templates) ? value.templates : [];
  const variants = Array.isArray(value?.variants) ? value.variants : [];
  const templateById = new Map(templates.map((item) => [item.id, item]));
  const constructions = [];

  for (const variant of variants) {
    const template = templateById.get(variant.templateId);
    if (!template || !Array.isArray(template.gridShape) || !Array.isArray(template.occupiedSlots)) continue;
    const columns = Number(template.gridShape[0]);
    const rows = Number(template.gridShape[1]);
    if (!Number.isInteger(columns) || columns < 1 || !Number.isInteger(rows) || rows < 1) continue;

    const occupied = new Set(template.occupiedSlots.map(slotKey));
    const startKey = slotKey(template.startSlot || []);
    const fixedBySlot = new Map((template.fixedNodes || []).map((node) => [slotKey(node.slot || []), node]));
    const nodes = template.occupiedSlots.map(([x, y]) => {
      const slot = [Number(x), Number(y)];
      const fixed = fixedBySlot.get(slotKey(slot));
      const isStart = slotKey(slot) === startKey;
      return {
        id: `${variant.id}-r${slot[1] + 1}-c${slot[0] + 1}`,
        row: slot[1] + 1,
        column: slot[0] + 1,
        slot,
        type: fixed?.type || "empty",
        displayName: fixed?.displayName || "树洞节点",
        isStart,
      };
    });
    const nodeIdAt = new Map(nodes.map((node) => [slotKey(node.slot), node.id]));
    const excluded = new Set((template.excludedEdges || []).map(([a, b]) => edgeKey(a, b)));
    const edges = [];
    for (const [x, y] of template.occupiedSlots) {
      for (const neighbor of [[x + 1, y], [x, y + 1]]) {
        if (!occupied.has(slotKey(neighbor)) || excluded.has(edgeKey([x, y], neighbor))) continue;
        edges.push([nodeIdAt.get(slotKey([x, y])), nodeIdAt.get(slotKey(neighbor))]);
      }
    }

    const start = nodeIdAt.get(startKey);
    if (!start) continue;
    constructions.push({
      id: variant.id,
      label: variant.id,
      topologyId: template.id,
      sourceId: template.sourceId,
      name: template.name || "树洞构造",
      floor: Number(variant.floor),
      rows,
      columns,
      nodes,
      edges,
      start,
      startSlot: template.startSlot.map(Number),
      excludedEdges: template.excludedEdges || [],
      fixedNodes: template.fixedNodes || [],
    });
  }
  return { ...value, constructions };
}

export function treeholeConstructionsForFloor(catalog, floor) {
  const floorNumber = Number(floor);
  if (!Number.isInteger(floorNumber)) return [];
  return (catalog?.constructions || []).filter((item) => Number(item.floor) === floorNumber);
}

export function recognizeTreeholeConstruction(image, region, catalog, floor, detectedNodes = []) {
  const floorNumber = floor == null ? null : Number(floor);
  const constructions = floorNumber == null ? catalog?.constructions || [] : treeholeConstructionsForFloor(catalog, floorNumber);
  if (!constructions.length) return emptyTreeholeResult(floorNumber, "当前楼层没有树洞构造");
  if (!region || region.width < 100 || region.height < 100) return emptyTreeholeResult(floorNumber, "树洞地图区域不足");
  const nodes = detectedNodes.filter((node) => node.x >= region.x && node.x <= region.x + region.width && node.y >= region.y && node.y <= region.y + region.height);
  if (nodes.length < 5) return { ...emptyTreeholeResult(floorNumber, "树洞节点候选不足"), nodeCount: nodes.length };
  // Compare 3×3 layouts across floors before applying the floor constraint.
  // A fully connected grid and the interrupted center column are distinct shapes.
  const gridEvidence = nodes.filter((node) => String(node.id || "").startsWith("color-"));
  const compact = rankCompactMapTopology(image, region, catalog.constructions, { floor: floorNumber, pitch: estimateNodePitch(gridEvidence) });
  const compactBest = compact[0];

  const ranked = rankConstructions({ constructions }, nodes, region, {
    limit: constructions.length,
    ambiguityThreshold: 0.58,
    ambiguityMargin: 0.045,
    validMaskScore: (_construction, fingerprint) => clamp(fingerprint.coverage * 0.52 + fingerprint.occupancy * 0.48),
    edgeVisualScore: (construction, fingerprint) => treeholeEdgeScore(image, region, construction, fingerprint),
    specialNodeScore: (construction, fingerprint) => treeholeStartScore(image, region, construction, fingerprint),
  });
  const top = ranked[0];
  const compactMargin = compactBest
    ? compactBest.score - Math.max(compact[1]?.score || 0, ranked[0]?.score || 0)
    : 0;
  const compactResult = compactBest ? {
    ...compactBest,
    margin: compactMargin,
    ambiguous: compactBest.score < .70 || compactBest.roadHits < 5.5 || compactMargin < .055,
    observed: { matched: 9, coverage: 1, occupancy: 1 },
    confidence: { level: "confirmed", value: compactBest.score, reason: "树洞网格道路拓扑与独立 3×3 路网匹配" },
    evidence: { roads: compactBest.roadHits },
  } : null;
  const regularResults = ranked.map((candidate) => ({
    id: candidate.id,
    floor: candidate.floor,
    score: candidate.score,
    margin: candidate.margin,
    ambiguous: candidate.ambiguous,
    mapping: candidate.mapping,
    observed: candidate.observed,
    confidence: candidate.confidence,
    evidence: {
      geometry: candidate.subScores?.geometry ?? null,
      occupancy: candidate.subScores?.validMask ?? null,
      roads: candidate.edgeEvidence ?? null,
      start: candidate.specialNodeEvidence ?? null,
    },
  }));
  const merged = [...(compactResult ? [compactResult] : []), ...regularResults]
    .sort((a, b) => b.score - a.score)
    .filter((candidate, index, all) => all.findIndex((other) => other.id === candidate.id) === index);
  const mergedBest = merged[0];
  const mergedMargin = mergedBest ? mergedBest.score - (merged[1]?.score || 0) : 0;
  const enoughTopology = Number(top?.observed?.matched || 0) >= Math.min(5, constructions.find((item) => item.id === top?.id)?.nodes.length || 5)
    && Number(top?.observed?.coverage || 0) >= 0.58
    && Number(top?.observed?.occupancy || 0) >= 0.45;
  const compactConfirmed = Boolean(compactResult && !compactResult.ambiguous);
  const confirmed = compactConfirmed || Boolean(top && !top.ambiguous && top.score >= 0.62 && top.margin >= 0.055 && enoughTopology);
  const constructionId = compactConfirmed ? compactResult.id : confirmed ? top.id : null;
  const confirmedCandidate = compactConfirmed ? compactResult : top;
  return {
    floor: confirmedCandidate?.floor ?? floorNumber,
    region: { ...region },
    constructionId,
    active: confirmed,
    candidates: merged.map((candidate, index) => ({
      ...candidate,
      margin: index === 0 ? mergedMargin : candidate.margin,
      ambiguous: candidate.id === compactResult?.id && compactConfirmed
        ? false
        : candidate.ambiguous,
    })),
    nodeCount: nodes.length,
    confidence: {
      level: confirmed ? "confirmed" : top ? "candidate" : "unknown",
      value: Number(confirmedCandidate?.score || 0),
      reason: compactConfirmed ? "树洞网格道路拓扑与独立 3×3 路网匹配" : confirmed ? "楼层限定下的树洞节点占位、起点颜色与道路拓扑一致" : top?.ambiguous ? "树洞拓扑候选分差不足，保留该层记忆" : "树洞证据不足，保留该层记忆",
    },
  };
}

export function confirmedTreeholeConstructionId(treehole, catalog, floor) {
  const floorNumber = Number(floor);
  if (!Number.isInteger(floorNumber) || floorNumber < 3 || floorNumber > 5) return null;
  if (!treehole || Number(treehole.floor) !== floorNumber || treehole.active === false) return null;
  if (treehole.confidence?.level !== "confirmed" || Number(treehole.confidence?.value) < .62) return null;

  const id = treehole.constructionId;
  const candidate = treehole.candidates?.[0];
  if (!id || candidate?.id !== id || candidate.ambiguous || Number(candidate.score) < .62 || Number(candidate.margin) < .055) return null;
  return treeholeConstructionsForFloor(catalog, floorNumber).some((item) => item.id === id) ? id : null;
}

export function applyTreeholeNodeObservations(construction, candidate, { minConfidence = 0.7, canUpdate = () => true } = {}) {
  if (!construction?.nodes?.length || !Array.isArray(candidate?.mapping)) return 0;
  const byId = new Map(construction.nodes.map((node) => [node.id, node]));
  let updated = 0;
  for (const mapping of candidate.mapping) {
    const target = byId.get(mapping?.nodeId);
    const observed = mapping?.observedNode;
    if (!target || !observed) continue;
    const semanticType = observed.semanticType || observed.type;
    const confidence = Number(observed.confidence?.value ?? 0);
    if (!semanticType || semanticType === "unknown" || confidence < minConfidence || !canUpdate(target, observed)) continue;
    const existingConfidence = Number(target.recognitionConfidence?.value ?? target.confidence?.value ?? 0);
    if (existingConfidence > confidence) continue;
    applyNodeSemantics(target, observed);
    target.recognitionConfidence = observed.confidence;
    target.recognitionEvidence = observed.nativeSemantic || observed.evidence || null;
    if (observed.nodeMarker) {
      target.nodeMarker = observed.nodeMarker;
      target.markerId = observed.markerId || observed.nodeMarker.markerId || null;
      target.markerCandidates = observed.markerCandidates || [];
      target.markerStatus = observed.markerStatus || observed.nodeMarker.status || null;
    }
    updated += 1;
  }
  return updated;
}
