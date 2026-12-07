const TAU = Math.PI * 2;
const BEAM_RADIUS = 14;

function positiveAngle(value) {
  return ((value % TAU) + TAU) % TAU;
}

export function interpolateLorentzSweepAngle(fromAngle, toAngle, progress) {
  const start = Number.isFinite(Number(fromAngle)) ? Number(fromAngle) : -Math.PI / 2;
  const end = Number.isFinite(Number(toAngle)) ? Number(toAngle) : start;
  const t = Math.max(0, Math.min(1, Number(progress) || 0));
  const distance = positiveAngle(end - start);
  const eased = t * t * (3 - 2 * t);
  return start + distance * eased;
}

export function lorentzLaserLength(center, points) {
  const reach = Math.max(...points.map((point) => Math.hypot(point.x - center.x, point.y - center.y)));
  return reach + 160;
}

function distanceToSegment(point, start, end) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  const projection = lengthSquared ? Math.max(0, Math.min(1,
    ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared)) : 0;
  return Math.hypot(point.x - (start.x + projection * dx), point.y - (start.y + projection * dy));
}

export function translatedLorentzBeamHits(point, from, to, angle, length) {
  const dx = Math.cos(angle) * length;
  const dy = Math.sin(angle) * length;
  const fromTip = { x: from.x + dx, y: from.y + dy };
  const toTip = { x: to.x + dx, y: to.y + dy };
  const corners = [from, fromTip, toTip, to];
  const edges = corners.map((start, index) => [start, corners[(index + 1) % corners.length]]);
  if (edges.some(([start, end]) => distanceToSegment(point, start, end) <= BEAM_RADIUS)) return true;
  const area = dx * (to.y - from.y) - dy * (to.x - from.x);
  if (Math.abs(area) < 1e-6) return false;
  return edges.every(([start, end]) => ((end.x - start.x) * (point.y - start.y)
    - (end.y - start.y) * (point.x - start.x)) * area > 0);
}

export function lorentzLaserSweep(nodes, renderPoints, fromAngle = -Math.PI / 2, toAngle = fromAngle, centerNodeId = null, centerPoint = null) {
  const points = nodes.map((node) => renderPoints[node.id]).filter((point) => point
    && Number.isFinite(Number(point.x)) && Number.isFinite(Number(point.y)));
  if (!points.length) return null;
  const left = Math.min(...points.map((point) => point.x));
  const right = Math.max(...points.map((point) => point.x));
  const top = Math.min(...points.map((point) => point.y));
  const bottom = Math.max(...points.map((point) => point.y));
  const center = centerPoint || (centerNodeId && renderPoints[centerNodeId]
    ? renderPoints[centerNodeId]
    : { x: (left + right) / 2, y: (top + bottom) / 2 });
  const tolerance = BEAM_RADIUS;
  const startAngle = positiveAngle(fromAngle);
  const endAngle = positiveAngle(toAngle);
  const sweepAngle = positiveAngle(endAngle - startAngle);
  const beamLength = lorentzLaserLength(center, points);
  const endpoint = (angle) => ({ x: center.x + Math.cos(angle) * beamLength, y: center.y + Math.sin(angle) * beamLength });
  const beamEnd = endpoint(endAngle);
  const sweepStart = endpoint(startAngle);
  const nodeIds = [];
  const beamNodeIds = [];
  for (const node of nodes) {
    const point = renderPoints[node.id];
    if (!point) continue;
    const dx = point.x - center.x;
    const dy = point.y - center.y;
    const radius = Math.hypot(dx, dy);
    if (radius <= 1e-6) {
      nodeIds.push(node.id);
      beamNodeIds.push(node.id);
      continue;
    }
    const angle = positiveAngle(Math.atan2(dy, dx));
    const relative = positiveAngle(angle - startAngle);
    const angularPad = Math.asin(Math.min(1, tolerance / radius));
    if (sweepAngle <= 1e-9
      ? distanceToSegment(point, center, beamEnd) <= tolerance
      : relative <= sweepAngle + angularPad || relative >= TAU - angularPad) nodeIds.push(node.id);
    if (distanceToSegment(point, center, beamEnd) <= tolerance) beamNodeIds.push(node.id);
  }
  const arcSteps = 12;
  const sweepPoints = [center, sweepStart];
  for (let index = 1; index <= arcSteps; index += 1) {
    const angle = startAngle + sweepAngle * index / arcSteps;
    sweepPoints.push(endpoint(angle));
  }
  return { center, beamEnd, sweepStart, sweepPoints, nodeIds, beamNodeIds, fromAngle: startAngle, angle: endAngle };
}

export function nextLorentzLaserSweep(nodes, renderPoints, memory = {}, centerNodeId = null, centerPoint = null) {
  const fromAngle = Number.isFinite(Number(memory.lorentzAngle)) ? Number(memory.lorentzAngle) : -Math.PI / 2;
  const toAngle = fromAngle + Math.PI / 4;
  const centerId = centerNodeId || memory.lorentzNodeId || null;
  const sweep = lorentzLaserSweep(nodes, renderPoints, fromAngle, toAngle, centerId, centerPoint);
  if (!sweep) return null;
  if (centerId) memory.lorentzNodeId = centerId;
  memory.lorentzAngle = sweep.angle;
  memory.lorentzSweepNodeIds = sweep.nodeIds;
  memory.lorentzBeamNodeIds = sweep.beamNodeIds;
  return sweep;
}
