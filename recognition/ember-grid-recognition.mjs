import { clamp } from "./contracts.mjs";

const slots = Array.from({ length: 9 }, (_, i) => ({ row: Math.floor(i / 3), column: i % 3 }));
const edges = slots.flatMap(({ row, column }, i) => [
  ...(column < 2 ? [[i, i + 1]] : []),
  ...(row < 2 ? [[i, i + 3]] : []),
]);

function slotOf(node) {
  return (node.row - 1) * 3 + node.column - 1;
}

function compile(construction) {
  const byId = new Map(construction.nodes.map((node) => [node.id, slotOf(node)]));
  const roads = new Set(construction.edges.map(([a, b]) => [byId.get(a), byId.get(b)].sort((a, b) => a - b).join(":")));
  return { construction, nodes: new Set(byId.values()), roads: edges.map((edge) => roads.has(edge.join(":"))) };
}

function nearestNode(point, detections, pitch) {
  let best = null;
  let score = 0;
  for (const node of detections) {
    const distance = Math.hypot(point.x - node.x, point.y - node.y);
    const evidence = clamp(1 - Math.max(0, distance - pitch * .06) / (.22 * pitch)) * node.strength;
    if (evidence <= score) continue;
    best = node;
    score = evidence;
  }
  return { score, detection: best };
}

export function isEmberEmptyAnchor(image, point, pitch) {
  const luminance = (x, y) => {
    const i = (Math.round(y) * image.width + Math.round(x)) * 4;
    return (image.data[i] + 2 * image.data[i + 1] + image.data[i + 2]) / 4;
  };
  const radius = Math.max(5, Math.round(pitch * .078));
  const directions = Array.from({ length: 8 }, (_, i) => [Math.cos(i * Math.PI / 4), Math.sin(i * Math.PI / 4)]);
  const search = Math.max(9, Math.round(pitch * .12));
  for (let dx = -search; dx <= search; dx += 2) for (let dy = -search; dy <= search; dy += 2) {
    const x = point.x + dx;
    const y = point.y + dy;
    const centerIndex = (Math.round(y) * image.width + Math.round(x)) * 4;
    const center = image.data.slice(centerIndex, centerIndex + 3);
    if (Math.max(...center) - Math.min(...center) > 23) continue;
    let brightArc = 0;
    let fadingArc = 0;
    for (const [vx, vy] of directions) {
      const at = (distance) => luminance(x + vx * distance, y + vy * distance);
      const edge = Math.max(at(radius * .65), at(radius * .85), at(radius), at(radius * 1.20));
      const inner = Math.min(at(radius * .46), at(radius * .58), at(radius * .70));
      if (edge >= inner + 9) brightArc++;
      if (edge >= at(radius * 1.60) + 12) fadingArc++;
    }
    if (brightArc >= 5 && fadingArc >= 6) return true;
  }
  return false;
}

export function emberIconSemantic(image, point, pitch) {
  const radius = Math.round(pitch * .17);
  const x = Math.round(point.x);
  const y = Math.round(point.y);
  let teal = 0;
  let violet = 0;
  for (let dy = -radius; dy <= radius; dy += 2) for (let dx = -radius; dx <= radius; dx += 2) {
    if (dx * dx + dy * dy > radius * radius) continue;
    const i = ((y + dy) * image.width + x + dx) * 4;
    const r = image.data[i], g = image.data[i + 1], b = image.data[i + 2];
    teal += Math.min(g, b) - r >= 15 && g >= .80 * b && g > 37 ? 1 : 0;
    violet += Math.min(r, b) - g >= 20 && Math.min(r, b) > 68 ? 1 : 0;
  }
  const minimum = radius * radius * .17;
  if (teal >= minimum && teal > violet * 2) return { semanticType: "unknown_occult", assetKey: "hideInvisible", displayName: "未知的诡秘" };
  if (violet >= radius * radius * .04 && violet > teal) return { semanticType: "unknown_fierce", assetKey: "hideBattle", displayName: "未知的凶戾" };
  return null;
}

function roadEvidence(image, from, to, pitch) {
  const horizontal = from.y === to.y;
  const lane = Math.max(4, pitch * .065);
  const sample = (x, y) => {
    const i = (Math.round(y) * image.width + Math.round(x)) * 4;
    return image.data[i + 2] * .55 + image.data[i + 1] * .45;
  };
  const values = [];
  for (const position of [.33, .41, .50, .59, .67]) {
    const x = from.x + (to.x - from.x) * position;
    const y = from.y + (to.y - from.y) * position;
    const at = (offset) => sample(x + (horizontal ? 0 : offset), y + (horizontal ? offset : 0));
    const center = Math.max(at(0), at(lane * .45), at(-lane * .45), at(lane * .85), at(-lane * .85));
    const outside = (at(-lane * 1.7) + at(lane * 1.7)) / 2;
    values.push(clamp((center - outside - 1) / 14));
  }
  values.sort((a, b) => a - b);
  return values[1] * .60 + values[2] * .40;
}

function roadRidgeEvidence(image, from, to, pitch) {
  const horizontal = from.y === to.y;
  const band = Math.round(pitch * .105);
  const search = Math.round(pitch * .095);
  const sample = (x, y) => {
    const i = (Math.round(y) * image.width + Math.round(x)) * 4;
    return (image.data[i] + 2 * image.data[i + 1] + image.data[i + 2]) / 4;
  };
  const contrasts = Array.from({ length: 17 }, (_, index) => {
    const position = .34 + index * .02;
    const x = from.x + (to.x - from.x) * position;
    const y = from.y + (to.y - from.y) * position;
    const at = (offset) => sample(x + (horizontal ? 0 : offset), y + (horizontal ? offset : 0));
    let contrast = 0;
    for (let offset = -search; offset <= search; offset++) {
      const center = (at(offset - 1) + at(offset) + at(offset + 1)) / 3;
      contrast = Math.max(contrast, center - Math.max(at(offset - band), at(offset + band)));
    }
    return contrast;
  }).sort((a, b) => a - b);
  // A sloping background or stray particle can brighten one sample. An actual
  // path stays brighter than the background on both sides through the gap.
  return clamp((contrasts[4] - 3) / 11);
}

export function rankEmberGrid(image, region, constructions, detections, { pitch = null, fullFrame = false } = {}) {
  if (detections.length < 3) return [];
  const templates = constructions.filter((map) => map.rows === 3 && map.columns === 3).map(compile);
  const proposals = new Map();
  const maxStep = Math.min(region.width, region.height, fullFrame ? image.width * .23 : Infinity) / 2;
  const minStep = Math.max(30, fullFrame ? image.width * .047 : Math.min(region.width, region.height) * .15);
  const add = (x, y, step) => {
    const right = x + step * 2;
    const bottom = y + step * 2;
    if (step < minStep || step > maxStep || x < Math.max(12, region.x - step * .24)
      || y < Math.max(12, region.y - step * .26) || right >= Math.min(image.width - 12, region.x + region.width + step * .20)
      || bottom >= Math.min(image.height - 12, region.y + region.height + step * .20)) return;
    const key = [Math.round(x / 5), Math.round(y / 5), Math.round(step / 3)].join(":");
    if (proposals.has(key)) return;
    const points = slots.map(({ row, column }) => ({ x: x + column * step, y: y + row * step }));
    const occupied = points.map((point) => nearestNode(point, detections, step));
    const strong = occupied.filter(({ score }) => score >= .45).length;
    if (strong < 3) return;
    const quality = occupied.reduce((sum, { score }) => sum + score, 0);
    proposals.set(key, { x, y, step, points, occupied, quality });
  };
  for (const a of detections) {
    for (const b of detections) {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      if (dx <= 0 && dy <= 0) continue;
      for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) {
        if (dr === 0 && dc === 0) continue;
        const step = (dx * dc + dy * dr) / (dc * dc + dr * dr);
        if (step < minStep || step > maxStep || Math.hypot(dx - step * dc, dy - step * dr) > step * .19) continue;
        for (const { row, column } of slots) {
          if (row + dr < 0 || row + dr > 2 || column + dc < 0 || column + dc > 2) continue;
          add(a.x - column * step, a.y - row * step, step);
        }
      }
    }
    if (pitch) for (const { row, column } of slots) add(a.x - column * pitch, a.y - row * pitch, pitch);
  }
  const bestById = new Map();
  for (const proposal of [...proposals.values()].sort((a, b) => b.quality - a.quality).slice(0, 48)) {
    const { points, occupied, step } = proposal;
    const roads = edges.map(([a, b]) => {
      const midpoint = roadEvidence(image, points[a], points[b], step);
      const ridge = roadRidgeEvidence(image, points[a], points[b], step);
      return ridge > .75 ? Math.max(midpoint, ridge) : .15 * midpoint + .85 * ridge;
    });
    let externalRoad = 0;
    if (fullFrame && proposal.x - step > 12) {
      externalRoad = Math.max(...[0, 3, 6].map((slot) => {
        const point = points[slot];
        return roadEvidence(image, point, { x: point.x - step, y: point.y }, step) * occupied[slot].score;
      }));
    }
    for (const template of templates) {
      const { construction } = template;
      const hits = occupied.reduce((sum, { score }, i) => sum + (template.nodes.has(i) ? score : 0), 0);
      const extraNodes = proposal.quality - hits;
      const roadHits = roads.reduce((sum, value, i) => sum + (template.roads[i] ? value : 0), 0);
      const roadMisses = roads.reduce((sum, value, i) => sum + (template.roads[i] ? 0 : value), 0);
      const missing = construction.edges.length - roadHits;
      const nodes = (hits - 1.6 * extraNodes) / template.nodes.size;
      const lines = 1 - (missing + 1.10 * roadMisses) / edges.length;
      const score = clamp(.55 * nodes + .45 * lines - .13 * externalRoad);
      if (score <= (bestById.get(construction.id)?.score || 0)) continue;
      bestById.set(construction.id, { proposal, template, score, hits, roadHits, roadMisses });
    }
  }
  const initial = [...bestById.values()].sort((a, b) => b.score - a.score);
  const [leader, runnerUp] = initial;
  if (leader?.score >= .72 && leader.score - runnerUp?.score < .035) {
    for (const entry of initial.filter((item) => leader.score - item.score < .035)) {
      const { proposal, template } = entry;
      const newlyObserved = [...template.nodes].filter((slot) =>
        proposal.occupied[slot].score < .45
        && initial.some((other) => !other.template.nodes.has(slot) && leader.score - other.score < .035)
        && isEmberEmptyAnchor(image, proposal.points[slot], proposal.step));
      entry.score = clamp(entry.score + .55 * .68 * newlyObserved.length / template.nodes.size);
    }
  }
  const ranked = [...bestById.values()].sort((a, b) => b.score - a.score);
  return ranked.map(({ template, proposal, score, hits, roadHits, roadMisses }, index) => {
    const { construction } = template;
    const margin = score - (ranked[index + 1]?.score || 0);
    return { id: construction.id, floor: construction.floor, score, margin, roadHits,
      observed: { nodes: hits, extraRoadEvidence: roadMisses, pitch: proposal.step,
        origin: { x: proposal.x, y: proposal.y } },
      ambiguous: score < .61 || hits < 3.6 || roadHits < 3 || margin < .022,
      mapping: construction.nodes.map((node) => ({
        nodeId: node.id, coordinateSpace: "pixels", observed: proposal.points[slotOf(node)],
        evidence: proposal.occupied[slotOf(node)].score,
        anchorType: proposal.occupied[slotOf(node)].detection?.anchorType || null,
      })),
    };
  });
}
