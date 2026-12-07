// Key out a flat, opaque backdrop connected to the frame edge. Retain the
// incoming alpha plane when the source already provides one.
export function removeFlatSpriteBackground(rgba, width, height) {
  if (width < 3 || height < 3) return;
  const last = width * height - 1;
  const corners = [0, width - 1, last - width + 1, last];
  const distance = (pixel, reference) => {
    const i = pixel * 4;
    const j = reference * 4;
    return Math.max(Math.abs(rgba[i] - rgba[j]), Math.abs(rgba[i + 1] - rgba[j + 1]), Math.abs(rgba[i + 2] - rgba[j + 2]));
  };
  const reference = corners.find(pixel => corners.filter(corner => distance(corner, pixel) <= 20).length >= 3);
  if (reference === undefined) return;

  const boundary = [];
  for (let x = 0; x < width; x += 1) boundary.push(x, last - x);
  for (let y = 1; y < height - 1; y += 1) boundary.push(y * width, (y + 1) * width - 1);
  if (boundary.some(pixel => rgba[pixel * 4 + 3] < 250)
    || boundary.filter(pixel => distance(pixel, reference) <= 20).length < boundary.length * .75) return;

  const queue = new Int32Array(width * height);
  let end = 0;
  const visit = (pixel) => {
    const alpha = pixel * 4 + 3;
    if (rgba[alpha] === 0 || distance(pixel, reference) > 24) return;
    rgba[alpha] = 0;
    queue[end++] = pixel;
  };
  boundary.forEach(visit);
  for (let index = 0; index < end; index += 1) {
    const pixel = queue[index];
    if (pixel % width) visit(pixel - 1);
    if (pixel % width !== width - 1) visit(pixel + 1);
    if (pixel >= width) visit(pixel - width);
    if (pixel <= last - width) visit(pixel + width);
  }
}
