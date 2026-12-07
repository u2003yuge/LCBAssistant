export function fitEllipseToPoints(points, paddingX = 0, paddingY = paddingX, center = null) {
  const valid = (Array.isArray(points) ? points : []).filter((point) =>
    Number.isFinite(Number(point?.x)) && Number.isFinite(Number(point?.y))
  );
  if (!valid.length) return null;
  const xs = valid.map((point) => Number(point.x));
  const ys = valid.map((point) => Number(point.y));
  const cx = Number.isFinite(center?.x) ? center.x : (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = Number.isFinite(center?.y) ? center.y : (Math.min(...ys) + Math.max(...ys)) / 2;
  let rx = Math.max(1, ...xs.map((x) => Math.abs(x - cx) + Math.max(0, Number(paddingX) || 0)));
  let ry = Math.max(1, ...ys.map((y) => Math.abs(y - cy) + Math.max(0, Number(paddingY) || 0)));
  const padX = Math.max(0, Number(paddingX) || 0);
  const padY = Math.max(0, Number(paddingY) || 0);
  const scale = Math.max(1, ...valid.map((point) => Math.hypot(
    (Math.abs(Number(point.x) - cx) + padX) / rx,
    (Math.abs(Number(point.y) - cy) + padY) / ry
  )));
  rx *= scale;
  ry *= scale;
  return { cx, cy, rx, ry };
}

export function fitBolivarRangeEllipse(points, stepX = 58, stepY = stepX, radius = 0, center = null) {
  const valid = (points || []).filter((point) => Number.isFinite(point?.x) && Number.isFinite(point?.y));
  if (!valid.length) return null;
  const safeStepX = Math.max(1, Number(stepX) || 58);
  const safeStepY = Math.max(1, Number(stepY) || safeStepX);
  const xs = valid.map(({ x }) => x);
  const ys = valid.map(({ y }) => y);
  const cx = Number.isFinite(center?.x) ? center.x : (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = Number.isFinite(center?.y) ? center.y : (Math.min(...ys) + Math.max(...ys)) / 2;
  const initialRange = Number(radius) <= 0;
  const paddingX = initialRange ? .42 : Math.min(4 / safeStepX, .07);
  const paddingY = initialRange ? .42 : Math.min(4 / safeStepY, .07);
  const gridRadius = Math.max(...valid.map(({ x, y }) => Math.hypot(
    Math.abs(x - cx) / safeStepX + paddingX,
    Math.abs(y - cy) / safeStepY + paddingY,
  )));
  return { cx, cy, rx: gridRadius * safeStepX, ry: gridRadius * safeStepY };
}
