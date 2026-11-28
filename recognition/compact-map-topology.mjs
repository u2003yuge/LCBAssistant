import { clamp } from "./contracts.mjs";

const GRID_EDGES = Array.from({ length: 9 }, (_, slot) => [
  ...(slot % 3 < 2 ? [[slot, slot + 1]] : []),
  ...(slot < 6 ? [[slot, slot + 3]] : []),
]).flat();

export function estimateNodePitch(nodes) {
  const nearest = [];
  for (let index = 0; index < nodes.length; index += 1) {
    const point = nodes[index];
    const distances = nodes.filter((_, other) => other !== index)
      .map((other) => Math.hypot(Number(point.x) - Number(other.x), Number(point.y) - Number(other.y)))
      .filter((distance) => distance >= 70 && distance <= 320)
      .sort((a, b) => a - b);
    if (distances.length) nearest.push(distances[0]);
  }
  if (!nearest.length) return null;
  nearest.sort((a, b) => a - b);
  return nearest[Math.floor(nearest.length / 2)];
}

function roadEvidence(image, first, second, step) {
  const horizontal = first.y === second.y;
  const flank = step * .075;
  const pixel = (x, y) => {
    const column = Math.max(0, Math.min(image.width - 1, Math.round(x)));
    const row = Math.max(0, Math.min(image.height - 1, Math.round(y)));
    const index = (row * image.width + column) * 4;
    return (image.data[index + 2] - .38 * image.data[index]) / 255;
  };
  const samples = [.32, .4, .5, .6, .68].map((t) => {
    const x = first.x + (second.x - first.x) * t;
    const y = first.y + (second.y - first.y) * t;
    const sample = (offset) => horizontal ? pixel(x, y + offset) : pixel(x + offset, y);
    const center = Math.max(sample(0), sample(flank / 3), sample(-flank / 3));
    return center - (sample(flank) + sample(-flank)) / 2;
  });
  samples.sort((a, b) => a - b);
  return clamp((samples[2] - .012) / .065);
}

export function rankCompactMapTopology(image, region, constructions, { pitch = null, floor = null } = {}) {
  const sameFloor = Number.isInteger(Number(floor))
    ? constructions.filter((map) => Number(map.floor) === Number(floor))
    : constructions;
  const uniqueLayouts = new Map();
  for (const map of sameFloor.filter((item) => item.rows === 3 && item.columns === 3)) {
    const slots = new Map(map.nodes.map((node) => [node.id, (node.row - 1) * 3 + node.column - 1]));
    const edges = new Set(map.edges.map(([a, b]) => [slots.get(a), slots.get(b)].sort((x, y) => x - y).join(":")));
    const key = GRID_EDGES.map((edge) => Number(edges.has(edge.join(":")))).join("");
    if (!uniqueLayouts.has(key)) uniqueLayouts.set(key, []);
    uniqueLayouts.get(key).push(map);
  }
  const templates = [...uniqueLayouts.values()].map((maps) => {
    const map = maps[0];
    const slots = new Map(map.nodes.map((node) => [node.id, (node.row - 1) * 3 + node.column - 1]));
    const edges = new Set(map.edges.map(([a, b]) => [slots.get(a), slots.get(b)].sort((x, y) => x - y).join(":")));
    return { maps, mask: GRID_EDGES.map((edge) => edges.has(edge.join(":"))) };
  });
  if (!templates.length) return [];
  const bestById = new Map();
  const evaluate = (x, y, step) => {
    if (x < 1 || y < 1 || x + 2 * step >= image.width - 1 || y + 2 * step >= image.height - 1) return;
    const points = Array.from({ length: 9 }, (_, slot) => ({ x: x + (slot % 3) * step, y: y + Math.floor(slot / 3) * step }));
    const signals = GRID_EDGES.map(([a, b]) => roadEvidence(image, points[a], points[b], step));
    for (const { maps, mask } of templates) {
      let hits = 0;
      let misses = 0;
      let extras = 0;
      for (const [index, signal] of signals.entries()) {
        if (mask[index]) { hits += signal; misses += 1 - signal; }
        else extras += signal;
      }
      const score = 2 * hits / (2 * hits + misses + extras);
      for (const map of maps) {
        if (score <= (bestById.get(map.id)?.score || 0)) continue;
        bestById.set(map.id, { map, x, y, step, score, hits, points });
      }
    }
  };
  const span = Math.min(region.width, region.height);
  const minPitch = pitch ? pitch * .97 : Math.max(36, span * .21);
  const maxPitch = pitch ? pitch * 1.03 : span * .47;
  for (let step = minPitch; step <= maxPitch; step += pitch ? Math.max(2, pitch * .03) : 6) {
    for (let y = region.y + 4; y + 2 * step < region.y + region.height; y += Math.max(4, step * .04)) {
      for (let x = region.x + 4; x + 2 * step < region.x + region.width; x += Math.max(4, step * .04)) {
        evaluate(x, y, step);
      }
    }
  }
  for (const { x, y, step } of [...bestById.values()]) {
    for (let dy = -6; dy <= 6; dy += 3) {
      for (let dx = -6; dx <= 6; dx += 3) {
        for (let ds = -3; ds <= 3; ds += 3) evaluate(x + dx, y + dy, step + ds);
      }
    }
  }
  const ranked = [...bestById.values()].sort((a, b) => b.score - a.score);
  return ranked.map(({ map, score, hits, points }, index) => {
    const margin = score - (ranked[index + 1]?.score || 0);
    return {
      id: map.id, floor: map.floor, score, margin, roadHits: hits,
      ambiguous: score < .78 || hits < 5.5 || margin < .055,
      mapping: map.nodes.map((node) => ({
        nodeId: node.id, coordinateSpace: "pixels",
        observed: points[(node.row - 1) * 3 + node.column - 1],
      })),
    };
  });
}
