const TAU = Math.PI * 2;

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

function endpointAtBounds(center, angle, points, padding = 28) {
  const xs = points.map((point) => Number(point.x));
  const ys = points.map((point) => Number(point.y));
  const left = Math.min(...xs) - padding;
  const right = Math.max(...xs) + padding;
  const top = Math.min(...ys) - padding;
  const bottom = Math.max(...ys) + padding;
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  const candidates = [];
  if (dx > 1e-9) candidates.push((right - center.x) / dx);
  if (dx < -1e-9) candidates.push((left - center.x) / dx);
  if (dy > 1e-9) candidates.push((bottom - center.y) / dy);
  if (dy < -1e-9) candidates.push((top - center.y) / dy);
  const distance = Math.min(...candidates.filter((value) => value > 0));
  return { x: center.x + dx * distance, y: center.y + dy * distance };
}

function distanceToSegment(point, start, end) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  const projection = lengthSquared ? Math.max(0, Math.min(1,
    ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared)) : 0;
  return Math.hypot(point.x - (start.x + projection * dx), point.y - (start.y + projection * dy));
}

export function lorentzLaserSweep(nodes, renderPoints, fromAngle = -Math.PI / 2, toAngle = fromAngle) {
  const points = nodes.map((node) => renderPoints[node.id]).filter((point) => point
    && Number.isFinite(Number(point.x)) && Number.isFinite(Number(point.y)));
  if (!points.length) return null;
  const left = Math.min(...points.map((point) => point.x));
  const right = Math.max(...points.map((point) => point.x));
  const top = Math.min(...points.map((point) => point.y));
  const bottom = Math.max(...points.map((point) => point.y));
  const center = { x: (left + right) / 2, y: (top + bottom) / 2 };
  const horizontalGaps = points.map((point) => Math.abs(point.x - center.x)).filter((value) => value > 0);
  const verticalGaps = points.map((point) => Math.abs(point.y - center.y)).filter((value) => value > 0);
  const spacing = Math.min(
    horizontalGaps.length ? Math.min(...horizontalGaps) * 2 : 58,
    verticalGaps.length ? Math.min(...verticalGaps) * 2 : 58,
  );
  const tolerance = Math.max(8, spacing * .34);
  const startAngle = positiveAngle(fromAngle);
  const endAngle = positiveAngle(toAngle);
  const sweepAngle = positiveAngle(endAngle - startAngle);
  const beamEnd = endpointAtBounds(center, endAngle, points);
  const sweepStart = endpointAtBounds(center, startAngle, points);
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
    sweepPoints.push(endpointAtBounds(center, angle, points));
  }
  return { center, beamEnd, sweepStart, sweepPoints, nodeIds, beamNodeIds, fromAngle: startAngle, angle: endAngle };
}

export function nextLorentzLaserSweep(nodes, renderPoints, memory = {}) {
  const fromAngle = Number.isFinite(Number(memory.lorentzAngle)) ? Number(memory.lorentzAngle) : -Math.PI / 2;
  const toAngle = fromAngle + Math.PI / 4;
  const sweep = lorentzLaserSweep(nodes, renderPoints, fromAngle, toAngle);
  if (!sweep) return null;
  memory.lorentzAngle = sweep.angle;
  memory.lorentzSweepNodeIds = sweep.nodeIds;
  memory.lorentzBeamNodeIds = sweep.beamNodeIds;
  return sweep;
}
