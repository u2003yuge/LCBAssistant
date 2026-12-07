export const THREAD_DIRECTIONS = Object.freeze(["up", "right", "down", "left"]);

export function normalizeThreadDirection(message) {
  const text = String(message ?? "").trim().toLowerCase();
  const patterns = [
    ["up", /^(?:上|上面|向上|往上|up|u|↑)$/],
    ["right", /^(?:右|右边|向右|往右|right|r|→)$/],
    ["down", /^(?:下|下面|向下|往下|down|d|↓)$/],
    ["left", /^(?:左|左边|向左|往左|left|l|←)$/],
  ];
  return patterns.find(([, pattern]) => pattern.test(text))?.[0] || null;
}

export function directionDelta(direction) {
  return ({ up: [-1, 0], right: [0, 1], down: [1, 0], left: [0, -1] })[direction] || null;
}

export function requiredThreadDirection(nodes, path) {
  const index = THREAD_DIRECTIONS.indexOf(routeDirection(nodes, path));
  return index < 0 ? null : THREAD_DIRECTIONS[(index + 2) % THREAD_DIRECTIONS.length];
}

export function movementHasDirectionComponent(nodes, fromId, toId, direction) {
  const delta = directionDelta(direction);
  const from = nodes.find((node) => node.id === fromId);
  const to = nodes.find((node) => node.id === toId);
  if (!delta || !from || !to) return false;
  const dr = Number(to.row) - Number(from.row);
  const dc = Number(to.column) - Number(from.column);
  // Positive projection accepts diagonal and long moves; the first graph
  // edge need not have the same direction as the player's actual displacement.
  return Number.isFinite(dr) && Number.isFinite(dc) && dr * delta[0] + dc * delta[1] > 0;
}

export function routeDirection(nodes, path) {
  if (!Array.isArray(path) || path.length < 2) return null;
  const first = nodes.find((node) => node.id === path[0]);
  const second = nodes.find((node) => node.id === path[1]);
  if (!first || !second) return null;
  const dr = Number(second.row) - Number(first.row);
  const dc = Number(second.column) - Number(first.column);
  if (dr < 0 && dc === 0) return "up";
  if (dr > 0 && dc === 0) return "down";
  if (dr === 0 && dc < 0) return "left";
  if (dr === 0 && dc > 0) return "right";
  return null;
}

export function directionStep(nodes, edges, fromId, direction, { includePortals = [] } = {}) {
  const current = nodes.find((node) => node.id === fromId);
  const delta = directionDelta(direction);
  if (!current || !delta) return null;
  const edgeNeighbors = new Set(edges.flatMap(([first, second]) => first === fromId ? [second] : second === fromId ? [first] : []));
  for (const pair of includePortals) if (pair.includes(fromId)) edgeNeighbors.add(pair[0] === fromId ? pair[1] : pair[0]);
  return nodes.find((node) => edgeNeighbors.has(node.id)
    && routeDirection(nodes, [current.id, node.id]) === direction) || null;
}

export function selectThreadDirection(votes = {}) {
  return THREAD_DIRECTIONS
    .map((direction, index) => ({ direction, index, count: Math.max(0, Number(votes?.[direction]) || 0) }))
    .sort((first, second) => second.count - first.count || first.index - second.index)[0]?.count > 0
    ? THREAD_DIRECTIONS.map((direction, index) => ({ direction, index, count: Math.max(0, Number(votes?.[direction]) || 0) }))
      .sort((first, second) => second.count - first.count || first.index - second.index)[0].direction
    : null;
}

export function diagonalArtilleryNodes(nodes, targetId, side, radius = 2) {
  const target = nodes.find((node) => node.id === targetId);
  if (!target) return [];
  const diagonal = side === "B" ? [1, -1] : [1, 1];
  return nodes.filter((node) => {
    const dr = Number(node.row) - Number(target.row);
    const dc = Number(node.column) - Number(target.column);
    return Math.abs(dr) <= radius && Math.abs(dc) <= radius && dr * diagonal[1] === dc * diagonal[0];
  }).sort((first, second) => Number(first.row) - Number(second.row) || Number(first.column) - Number(second.column)).map((node) => node.id);
}

export function parseBilibiliDanmaku(message) {
  const info = message?.info;
  if (!String(message?.cmd || "").startsWith("DANMU_MSG") || !Array.isArray(info)) return null;
  const text = typeof info[1] === "string" ? info[1].trim().slice(0, 80) : "";
  if (!text) return null;
  const user = Array.isArray(info[2]) ? info[2] : [];
  return { text, userId: String(user[0] ?? ""), userName: String(user[1] ?? "") };
}
