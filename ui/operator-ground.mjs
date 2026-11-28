// The checked sprite canvas uses the same bottom-aligned video box as the map.
// Measure one frame per clip so motion within a clip doesn't move its anchor.
export function operatorGroundAnchor(surface, width, height) {
  const { width: columns, height: rows } = surface;
  const pixels = surface.getContext("2d").getImageData(0, 0, columns, rows).data;
  let top = -1;
  let foot = -1;
  let footCenter = columns / 2;
  for (let row = 0; row < rows; row += 1) {
    let total = 0;
    let sum = 0;
    for (let column = 0; column < columns; column += 1) {
      if (pixels[(row * columns + column) * 4 + 3] < 112) continue;
      total += 1;
      sum += column + .5;
    }
    if (total < 3) continue;
    if (top < 0) top = row;
    foot = row + 1;
    footCenter = sum / total;
  }
  if (foot < 0) return null;
  return {
    x: (0.5 - footCenter / columns) * width,
    y: (1 - foot / rows) * height - 12,
    head: (top - foot) / rows * height,
  };
}
