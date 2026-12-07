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
    const observed = item.observedNode || item.observed;
    const point = !item.observedNode && (item.coordinateSpace === "normalized"
      || (observed.x >= -0.02 && observed.x <= 1.02 && observed.y >= -0.02 && observed.y <= 1.02))
      ? item.observed
      : { x: (observed.x - region.x) / region.width, y: (observed.y - region.y) / region.height };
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

export function treeholeObservationNodes(construction, candidate, region, detectedNodes) {
  if (!construction || !candidate?.mapping?.length) return [];
  const transform = fittedTopology(construction, candidate, region);
  const mapped = new Map(candidate.mapping.map((item) => [item.nodeId, item.observedNode]));
  return construction.nodes.flatMap((node) => {
    const point = transform.point(node);
    if (point.x < region.x || point.x >= region.x + region.width
      || point.y < region.y || point.y >= region.y + region.height) return [];
    const observed = mapped.get(node.id) || detectedNodes.find((item) => Math.hypot(item.x - point.x, item.y - point.y) <= 24);
    return {
      ...observed, id: node.id, row: node.row, column: node.column,
      x: point.x, y: point.y, point, observed: Boolean(observed),
      type: observed?.type || "unknown",
    };
  });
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

function rankTreeholeGrids(image, region, constructions, nodes) {
  const centers = nodes.filter((node) => !node.id?.startsWith("anchor-"));
  if (centers.length < 5) return [];
  const pitchVotes = new Map();
  for (const [index, first] of centers.entries()) {
    for (const second of centers.slice(index + 1)) {
      const dx = Math.abs(first.x - second.x);
      const dy = Math.abs(first.y - second.y);
      const step = Math.max(dx, dy);
      if (Math.min(dx, dy) > step * .10 || step < 34 || step > 320) continue;
      const pitch = Math.round(step / 4) * 4;
      pitchVotes.set(pitch, (pitchVotes.get(pitch) || 0) + 1);
    }
  }
  const pitches = [...pitchVotes.keys()].sort((a, b) => pitchVotes.get(b) - pitchVotes.get(a)).slice(0, 6);
  const bestById = new Map();
  for (const map of constructions) {
    const slots = new Map(map.nodes.map((node) => [slotKey(node.slot), node]));
    for (const pitch of pitches) for (const center of centers) for (const anchor of map.nodes) {
      const origin = { x: center.x - (anchor.column - 1) * pitch, y: center.y - (anchor.row - 1) * pitch };
      const fits = new Map();
      for (const observed of centers) {
        const x = Math.round((observed.x - origin.x) / pitch);
        const y = Math.round((observed.y - origin.y) / pitch);
        const target = slots.get(slotKey([x, y]));
        if (!target) continue;
        const distance = Math.hypot(observed.x - origin.x - x * pitch, observed.y - origin.y - y * pitch);
        if (distance > pitch * .19 || distance >= (fits.get(target.id)?.distance ?? Infinity)) continue;
        fits.set(target.id, { nodeId: target.id, distance, observed, observedNode: observed, coordinateSpace: "pixels" });
      }
      const coverage = fits.size / centers.length;
      const occupancy = fits.size / map.nodes.length;
      if (fits.size < 5 || coverage < .55 || occupancy < .65) continue;
      const score = 2 * fits.size / (centers.length + map.nodes.length);
      if (score <= (bestById.get(map.id)?.geometry || 0)) continue;
      const mapping = [...fits.values()];
      bestById.set(map.id, { id: map.id, floor: map.floor, geometry: score, mapping,
        observed: { matched: fits.size, coverage, occupancy } });
    }
  }
  const ranked = [...bestById.values()].map((candidate) => {
    const map = constructions.find((item) => item.id === candidate.id);
    const roads = treeholeEdgeScore(image, region, map, candidate);
    const start = treeholeStartScore(image, region, map, candidate);
    const score = candidate.geometry * .83 + roads * .11 + start * .06;
    return { ...candidate, score, confidence: { level: "candidate", value: score },
      evidence: { geometry: candidate.geometry, roads, start } };
  }).sort((a, b) => b.score - a.score);
  return ranked.map((candidate, index) => {
    const margin = candidate.score - (ranked[index + 1]?.score || 0);
    return { ...candidate, margin, ambiguous: candidate.score < .72 || margin < .055 };
  });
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
  const grids = rankTreeholeGrids(image, region, constructions, nodes);
  const grid = grids[0];
  if (grid && !grid.ambiguous) {
    const confidence = { level: "confirmed", value: grid.score, reason: "树洞节点间距、槽位与道路匹配" };
    return {
      floor: grid.floor, region: { ...region }, constructionId: grid.id, active: true,
      candidates: [{ ...grid, confidence }, ...grids.slice(1)], nodeCount: nodes.length, confidence,
    };
  }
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
    ? compactBest.score - Math.max(compact[1]?.score || 0, ranked.find((item) => item.id !== compactBest.id)?.score || 0)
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
  const enoughTopology = Number(top?.observed?.matched || 0) >= Math.min(5, constructions.find((item) => item.id === top?.id)?.nodes.length || 5)
    && Number(top?.observed?.coverage || 0) >= 0.58
    && Number(top?.observed?.occupancy || 0) >= 0.45;
  const compactConfirmed = Boolean(compactResult && !compactResult.ambiguous);
  const confirmed = compactConfirmed || Boolean(top && !top.ambiguous && top.score >= 0.62 && top.margin >= 0.055 && enoughTopology);
  const confirmedCandidate = compactConfirmed ? compactResult : regularResults[0];
  const constructionId = confirmed ? confirmedCandidate.id : null;
  const candidates = confirmed
    ? [confirmedCandidate, ...merged.filter((candidate) => candidate.id !== constructionId)]
    : merged;
  return {
    floor: confirmedCandidate?.floor ?? floorNumber,
    region: { ...region },
    constructionId,
    active: confirmed,
    candidates,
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

export function applyTreeholeNodeObservations(construction, candidate, { minConfidence = 0.7 } = {}) {
  if (!construction?.nodes?.length || !Array.isArray(candidate?.mapping)) return 0;
  const byId = new Map(construction.nodes.map((node) => [node.id, node]));
  let updated = 0;
  for (const mapping of candidate.mapping) {
    const target = byId.get(mapping?.nodeId);
    const observed = mapping?.observedNode;
    if (!target || !observed) continue;
    const semanticType = observed.semanticType || observed.type;
    const confidence = Number(observed.confidence?.value ?? 0);
    if (!semanticType || semanticType === "unknown" || observed.semanticRejected || observed.recognitionConflict || confidence < minConfidence) continue;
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
