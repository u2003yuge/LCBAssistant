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
  const safeStepX = Math.max(1, Number(stepX) || 58);
  const safeStepY = Math.max(1, Number(stepY) || safeStepX);
  const initialRange = Number(radius) <= 0;
  const paddingX = initialRange ? safeStepX * 0.42 : Math.min(4, safeStepX * 0.07);
  const paddingY = initialRange ? safeStepY * 0.42 : Math.min(4, safeStepY * 0.07);
  return fitEllipseToPoints(points, paddingX, paddingY, center);
}
