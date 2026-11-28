export function mapLayerKey(map) {
  return `${Number(map?.floor) || 0}:${String(map?.id || "")}`;
}

export function ensureMapLayerRuntime(store, map, { hunter = false } = {}) {
  if (!map?.id || !Array.isArray(map.nodes) || !map.nodes.length) return null;
  const key = mapLayerKey(map);
  if (store[key]) return store[key];
  const runtime = { player: map.start || map.nodes[0].id, steps: 0, moving: false, hunterFacing: 1 };
  if (hunter) runtime.hunter = centerLayerNode(map);
  store[key] = runtime;
  return runtime;
}

export function mapLayerPath(map, start, target) {
  if (!start || !target || start === target) return start === target ? [start] : [];
  const adjacency = new Map((map?.nodes || []).map((node) => [node.id, []]));
  for (const [from, to] of map?.edges || []) {
    if (!adjacency.has(from) || !adjacency.has(to)) continue;
    adjacency.get(from).push(to);
    adjacency.get(to).push(from);
  }
  if (!adjacency.has(start) || !adjacency.has(target)) return [];
  const queue = [start];
  const previous = new Map([[start, null]]);
  for (let index = 0; index < queue.length; index += 1) {
    const node = queue[index];
    if (node === target) break;
    for (const next of adjacency.get(node)) {
      if (previous.has(next)) continue;
      previous.set(next, node);
      queue.push(next);
    }
  }
  if (!previous.has(target)) return [];
  const path = [];
  for (let node = target; node; node = previous.get(node)) path.push(node);
  return path.reverse();
}

export function mapLayerPlayerRoute(runtime, map, target) {
  if (!runtime?.player || runtime.moving || runtime.hunterAnimating) return [];
  const route = mapLayerPath(map, runtime.player, target);
  return route.length > 1 ? route : [];
}

export function mapMotionProgress(elapsed, duration) {
  if (duration <= 0) return 1;
  const time = Math.max(0, Math.min(elapsed, duration));
  const ramp = Math.min(duration * .32, 220);
  const cruise = duration - ramp;
  if (time < ramp) return (time * time) / (2 * ramp * cruise);
  if (time <= cruise) return (time - ramp / 2) / cruise;
  const remaining = duration - time;
  return 1 - (remaining * remaining) / (2 * ramp * cruise);
}

export function createMapTrajectory(points, durations, teleportSegments = []) {
  const teleports = new Set(teleportSegments);
  const phases = [];
  let totalDuration = 0;
  const segments = points.slice(0, -1).map((from, index) => {
    const duration = Math.max(1, Number(durations?.[index]) || 1);
    const start = totalDuration;
    totalDuration += duration;
    const teleporting = teleports.has(index);
    const previous = phases.at(-1);
    // A continuous road run shares one acceleration and braking phase.
    // A portal starts a new phase so its effect stays tied to its endpoints.
    if (!teleporting && previous && !previous.teleporting) previous.end = totalDuration;
    else phases.push({ start, end: totalDuration, teleporting });
    return { from, to: points[index + 1], start, end: totalDuration, duration };
  });
  return {
    totalDuration,
    sample(elapsed) {
      const phase = phases.find(({ end }) => elapsed < end) || phases.at(-1);
      const duration = phase.end - phase.start;
      const local = Math.max(0, Math.min(elapsed - phase.start, duration));
      const fraction = local / duration;
      const progress = phase.teleporting
        ? fraction * fraction * (3 - 2 * fraction)
        : mapMotionProgress(local, duration);
      const time = phase.start + progress * duration;
      const segment = segments.find(({ end }) => time < end) || segments.at(-1);
      const { from, to, start } = segment;
      return {
        point: mapLayerMotionTranslation(from, to, (time - start) / segment.duration, { absolute: true }),
        teleporting: phase.teleporting,
        dx: to.x - from.x,
      };
    },
  };
}

export function mapLayerMotionTranslation(from, to, progress, { absolute = false } = {}) {
  const t = Math.max(0, Math.min(1, Number(progress) || 0));
  const normalize = (value) => Object.is(value, -0) ? 0 : value;
  if (absolute) {
    return {
      x: normalize(Number(from?.x || 0) + (Number(to?.x || 0) - Number(from?.x || 0)) * t),
      y: normalize(Number(from?.y || 0) + (Number(to?.y || 0) - Number(from?.y || 0)) * t),
    };
  }
  return {
    x: normalize((Number(from?.x || 0) - Number(to?.x || 0)) * (1 - t)),
    y: normalize((Number(from?.y || 0) - Number(to?.y || 0)) * (1 - t)),
  };
}

export function mapLayerPlayerMotionPoints(anchor, source, target, landing = null) {
  const offset = (point) => ({ x: Number(point?.x || 0) - Number(anchor?.x || 0), y: Number(point?.y || 0) - Number(anchor?.y || 0) });
  return [offset(source), offset(target), ...(landing ? [offset(landing)] : [])];
}

export function mapLayerPlayerMotionDuration(distance) {
  const unitsPerMs = .24;
  return Math.max(560, Math.min(2600, Math.round(Math.max(Number(distance) || 0, 1) / unitsPerMs)));
}

export function resolveLayerPursuit(runtime) {
  if (!runtime?.player || !runtime?.hunter || runtime.player !== runtime.hunter || runtime.pursuitTriggered) return false;
  runtime.pursuitTriggered = true;
  return true;
}

export function facingTowardHorizontalTarget(originX, targetX, currentFacing = 1) {
  const delta = Number(targetX) - Number(originX);
  if (Number.isFinite(delta) && Math.abs(delta) > 0.5) return delta < 0 ? -1 : 1;
  return Number(currentFacing) < 0 ? -1 : 1;
}

export function advanceLayerHunter(runtime, map) {
  if (!runtime?.hunter || !runtime.player) return null;
  const path = mapLayerPath(map, runtime.hunter, runtime.player);
  if (path.length < 2) return null;
  runtime.hunter = path[1];
  runtime.steps = (Number(runtime.steps) || 0) + 1;
  return { from: path[0], to: path[1], path };
}

export function centerLayerNode(map) {
  const row = (Number(map.rows) + 1) / 2 || 1;
  const column = (Number(map.columns) + 1) / 2 || 1;
  const distance = (node) => (Number(node.row ?? 1) - row) ** 2 + (Number(node.column ?? 1) - column) ** 2;
  return map.nodes.reduce((best, node) => distance(node) < distance(best) ? node : best).id;
}

export function joinPursuitMaps(main, side, bridge = null, sideLayer = "ember") {
  const rows = Math.max(main.rows, side.rows);
  const place = (map, layer, offset) => map.nodes.map((node) => ({
    ...node,
    mapLayer: layer,
    localRow: node.row,
    localColumn: node.column,
    row: node.row + (rows - map.rows) / 2,
    column: node.column + offset,
  }));
  return {
    ...main,
    rows,
    columns: main.columns + 1 + side.columns,
    nodes: [...place(main, "main", 0), ...place(side, sideLayer, main.columns + 1)],
    edges: [
      ...main.edges,
      ...side.edges,
      ...(bridge?.mainNodeId && bridge?.sideNodeId ? [[bridge.mainNodeId, bridge.sideNodeId]] : []),
    ],
    mainMap: main,
  };
}

export function closestReachableNode(nodes, target, distances, layer) {
  let best = null;
  let bestDistance = Infinity;
  for (const node of nodes) {
    if (node.mapLayer !== layer || !distances.has(node.id) || node.disabled || node.blocked) continue;
    const distance = Math.hypot(node.row - target.row, node.column - target.column);
    if (distance < bestDistance || (distance === bestDistance && distances.get(node.id) < distances.get(best.id))) {
      best = node;
      bestDistance = distance;
    }
  }
  return best?.id;
}
