function orientation(a, b, c) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function onSegment(a, b, point) {
  return point.x >= Math.min(a.x, b.x) - 1e-9
    && point.x <= Math.max(a.x, b.x) + 1e-9
    && point.y >= Math.min(a.y, b.y) - 1e-9
    && point.y <= Math.max(a.y, b.y) + 1e-9;
}

export function segmentsIntersect(firstStart, firstEnd, secondStart, secondEnd) {
  const o1 = orientation(firstStart, firstEnd, secondStart);
  const o2 = orientation(firstStart, firstEnd, secondEnd);
  const o3 = orientation(secondStart, secondEnd, firstStart);
  const o4 = orientation(secondStart, secondEnd, firstEnd);
  if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0))
    && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) return true;
  return (Math.abs(o1) < 1e-9 && onSegment(firstStart, firstEnd, secondStart))
    || (Math.abs(o2) < 1e-9 && onSegment(firstStart, firstEnd, secondEnd))
    || (Math.abs(o3) < 1e-9 && onSegment(secondStart, secondEnd, firstStart))
    || (Math.abs(o4) < 1e-9 && onSegment(secondStart, secondEnd, firstEnd));
}

function segmentsProperlyIntersect(firstStart, firstEnd, secondStart, secondEnd) {
  const firstSide = orientation(firstStart, firstEnd, secondStart);
  const secondSide = orientation(firstStart, firstEnd, secondEnd);
  const thirdSide = orientation(secondStart, secondEnd, firstStart);
  const fourthSide = orientation(secondStart, secondEnd, firstEnd);
  const firstTolerance = 1e-9 * Math.max(1, Math.hypot(firstEnd.x - firstStart.x, firstEnd.y - firstStart.y));
  const secondTolerance = 1e-9 * Math.max(1, Math.hypot(secondEnd.x - secondStart.x, secondEnd.y - secondStart.y));
  const oppositeSides = (a, b, tolerance) => (a > tolerance && b < -tolerance) || (a < -tolerance && b > tolerance);
  return oppositeSides(firstSide, secondSide, firstTolerance)
    && oppositeSides(thirdSide, fourthSide, secondTolerance);
}

// Leave a small safe area at each sealed node, measured in grid units so
// long walls do not acquire oversized gaps and map scaling keeps the rule.
const FIREWALL_ENDPOINT_CLEARANCE = 0.12;

export function firewallBlocksMove(nodes, wallEdges, fromId, toId, pointOf = null) {
  const byId = nodes instanceof Map ? nodes : new Map((nodes || []).map((node) => [node.id, node]));
  const from = byId.get(fromId);
  const to = byId.get(toId);
  if (!from || !to || fromId === toId) return false;
  const coordinates = (node) => {
    const point = pointOf?.(node) || { x: node.column, y: node.row };
    return { x: Number(point?.x), y: Number(point?.y) };
  };
  const start = coordinates(from);
  const end = coordinates(to);
  if (![start.x, start.y, end.x, end.y].every(Number.isFinite)) return false;
  return (wallEdges || []).some(([firstId, secondId]) => {
    const first = byId.get(firstId);
    const second = byId.get(secondId);
    if (!first || !second) return false;
    const wallStart = coordinates(first);
    const wallEnd = coordinates(second);
    if (![wallStart.x, wallStart.y, wallEnd.x, wallEnd.y].every(Number.isFinite)) return false;
    const gridLength = Math.hypot(Number(second.column) - Number(first.column), Number(second.row) - Number(first.row)) || 1;
    const inset = Math.min(0.45, FIREWALL_ENDPOINT_CLEARANCE / gridLength);
    const dx = wallEnd.x - wallStart.x; const dy = wallEnd.y - wallStart.y;
    const collisionStart = { x: wallStart.x + dx * inset, y: wallStart.y + dy * inset };
    const collisionEnd = { x: wallEnd.x - dx * inset, y: wallEnd.y - dy * inset };
    // Only crossing the wall's interior counts. Leaving a seal, touching an
    // endpoint, or travelling along its edge must not immediately catch the
    // player just because the previous move created a seal under their feet.
    return segmentsProperlyIntersect(start, end, collisionStart, collisionEnd);
  });
}

export function firewallBlocksPath(nodes, wallEdges, path, pointOf = null) {
  if (!Array.isArray(path) || path.length < 2) return false;
  for (let index = 1; index < path.length; index += 1) {
    if (firewallBlocksMove(nodes, wallEdges, path[index - 1], path[index], pointOf)) return true;
  }
  return false;
}

export function firewallBlocksPlayerMovement(nodes, wallEdges, fromId, targetId, route = [], portalDestination = null, pointOf = null) {
  if (firewallBlocksMove(nodes, wallEdges, fromId, targetId, pointOf)) return true;
  return Boolean(portalDestination
    && firewallBlocksMove(nodes, wallEdges, targetId, portalDestination, pointOf));
}

export function findFirewallTestScenario(nodes, edges, pointOf = null) {
  const list = [...(nodes || [])];
  const byId = new Map(list.map((node) => [node.id, node]));
  const adjacency = new Map(list.map((node) => [node.id, new Set()]));
  for (const [from, to] of edges || []) {
    if (!adjacency.has(from) || !adjacency.has(to)) continue;
    adjacency.get(from).add(to);
    adjacency.get(to).add(from);
  }
  const coordinates = (node) => {
    const point = pointOf?.(node) || { x: node.column, y: node.row };
    return { x: Number(point?.x), y: Number(point?.y) };
  };
  const pointCache = new Map(list.map((node) => [node.id, coordinates(node)]));
  const validPoint = (point) => Number.isFinite(point?.x) && Number.isFinite(point?.y);
  const nodePairs = [];
  for (let first = 0; first < list.length; first += 1) {
    for (let second = first + 1; second < list.length; second += 1) {
      const a = list[first]; const b = list[second];
      if (validPoint(pointCache.get(a.id)) && validPoint(pointCache.get(b.id))) nodePairs.push([a, b]);
    }
  }
  for (const [start, target] of nodePairs) {
    const visited = new Set([start.id]); const queue = [start.id];
    for (let index = 0; index < queue.length; index += 1) {
      for (const next of adjacency.get(queue[index]) || []) {
        if (visited.has(next)) continue;
        visited.add(next); queue.push(next);
      }
    }
    if (!visited.has(target.id)) continue;
    const movementStart = pointCache.get(start.id); const movementEnd = pointCache.get(target.id);
    for (const [wallStart, wallEnd] of nodePairs) {
      if (wallStart.id === start.id || wallStart.id === target.id || wallEnd.id === start.id || wallEnd.id === target.id) continue;
      const wallStartPoint = pointCache.get(wallStart.id);
      const wallEndPoint = pointCache.get(wallEnd.id);
      if (segmentsProperlyIntersect(movementStart, movementEnd, wallStartPoint, wallEndPoint)
        && firewallBlocksMove(byId, [[wallStart.id, wallEnd.id]], start.id, target.id, (node) => pointCache.get(node.id))) {
        return { fromId: start.id, targetId: target.id, wallEdges: [[wallStart.id, wallEnd.id]] };
      }
    }
  }
  return null;
}

export function extendFirewallTrail(trail, playerPath) {
  const next = [...(trail || [])].filter(Boolean);
  const movement = (playerPath || []).filter(Boolean);
  if (movement.length >= 2 && movement[0] !== movement.at(-1)) {
    const from = movement[0];
    const to = movement.at(-1);
    if (!next.length) next.push(from);
    else if (next.at(-1) !== from) next.push(from);
    if (next.at(-1) !== to) next.push(to);
  }
  const walls = new Set();
  for (let index = 1; index < next.length; index += 1) {
    const edge = [next[index - 1], next[index]].sort();
    walls.add(edge.join("\u0000"));
  }
  return { trail: next, wallEdges: [...walls].map((edge) => edge.split("\u0000")) };
}
