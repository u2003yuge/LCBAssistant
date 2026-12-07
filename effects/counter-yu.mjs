export const COUNTER_YU_RADIUS = 2;

const EFFECT_MS = 160;
const SPARK_COUNT = 10;
const SIDES = [
  { row: -1, column: 0, start: [-.5, -.5], end: [.5, -.5] },
  { row: 0, column: 1, start: [.5, -.5], end: [.5, .5] },
  { row: 1, column: 0, start: [.5, .5], end: [-.5, .5] },
  { row: 0, column: -1, start: [-.5, .5], end: [-.5, -.5] },
];

function perimeter(pointAt, target) {
  const edges = new Map();
  const radius = COUNTER_YU_RADIUS;
  for (let row = -radius; row <= radius; row += 1) {
    const span = radius - Math.abs(row);
    for (let column = -span; column <= span; column += 1) {
      for (const side of SIDES) {
        if (Math.abs(row + side.row) + Math.abs(column + side.column) <= radius) continue;
        const start = [column + side.start[0], row + side.start[1]];
        const end = [column + side.end[0], row + side.end[1]];
        edges.set(start.join(","), { start, end });
      }
    }
  }
  const points = [];
  let edge = edges.values().next().value;
  for (let index = 0; index < edges.size; index += 1) {
    const [column, row] = edge.start;
    points.push(pointAt({ row: Number(target.row) + row, column: Number(target.column) + column }));
    edge = edges.get(edge.end.join(","));
  }
  return points;
}

function inwardSparks(points, center) {
  return Array.from({ length: SPARK_COUNT }, (_, index) => {
    const edge = points[Math.floor(index * points.length / SPARK_COUNT)];
    const reach = .72 + (index % 3) * .07;
    const dx = (center.x - edge.x) * reach;
    const dy = (center.y - edge.y) * reach;
    const angle = Math.atan2(dy, dx) * 180 / Math.PI;
    const delay = 5 + (index * 11) % 24;
    const length = 8 + (index * 5) % 7;
    return `<g transform="translate(${center.x - dx} ${center.y - dy})">
      <g class="counter-yu-spark" style="--spark-x:${dx}px;--spark-y:${dy}px;--spark-delay:${delay}ms">
        <path transform="rotate(${angle})" d="M${-length},0 L-3,-1.3 Q1,-1.4 1,0 Q1,1.4 -3,1.3 Z"/>
      </g>
    </g>`;
  }).join("");
}

function fieldMarkup(points, center, id) {
  const outline = points.map(({ x, y }) => `${x},${y}`).join(" ");
  return `<defs>
    <radialGradient id="${id}-field">
      <stop stop-color="#ff6751" stop-opacity=".37"/>
      <stop offset=".58" stop-color="#e64040" stop-opacity=".24"/>
      <stop offset="1" stop-color="#d23245" stop-opacity=".17"/>
    </radialGradient>
    <radialGradient id="${id}-focus">
      <stop stop-color="#fff1c5" stop-opacity=".8"/>
      <stop offset=".32" stop-color="#ffa16f" stop-opacity=".51"/>
      <stop offset="1" stop-color="#ff503a" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <polygon class="counter-yu-field" points="${outline}" fill="url(#${id}-field)"/>
  ${inwardSparks(points, center)}
  <g transform="translate(${center.x} ${center.y})">
    <ellipse class="counter-yu-focus" rx="34" ry="29" fill="url(#${id}-focus)"/>
  </g>`;
}

export function createCounterYuEffects(layer) {
  const active = new Map();
  let nextId = 0;

  function remove(group) {
    clearTimeout(active.get(group));
    active.delete(group);
    group.remove();
  }

  function play(target, pointAt) {
    const group = document.createElementNS(layer.namespaceURI, "g");
    group.setAttribute("class", "counter-yu-effect");
    group.style.setProperty("--counter-yu-duration", `${EFFECT_MS}ms`);
    group.innerHTML = fieldMarkup(perimeter(pointAt, target), pointAt(target), `counter-yu-field-${++nextId}`);
    layer.append(group);
    active.set(group, setTimeout(() => remove(group), EFFECT_MS));
  }

  return { play, clear: () => active.forEach((_, group) => remove(group)) };
}
