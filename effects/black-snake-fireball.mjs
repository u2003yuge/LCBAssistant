const EMBERS = [
  [-8, -7, -48, -24, 3.2, 1.15, 520, .00],
  [-14, 6, -55, 17, 2.3, .95, 670, .17],
  [-24, -5, -39, -12, 1.8, .85, 580, .31],
  [-28, 7, -44, 14, 2.8, 1.05, 730, .45],
  [-35, -10, -48, -18, 1.6, .75, 610, .61],
  [-44, 4, -39, 9, 1.8, .80, 770, .74],
  [-49, -5, -35, -13, 2.2, .75, 640, .89],
  [-58, 5, -32, 11, 1.4, .65, 810, .54],
];

const FLAME_FRAGMENT_SHAPES = [
  "M8 0C5-4 0-5-4-3L-1-1C-5 0-8 1-10 4C-4 2 1 5 6 2Z",
  "M7-1C3-4-1-3-5-1L-2 0L-8 4C-4 4 0 2 3 2Z",
  "M6 0C3-2-2-4-5-2L-3 0L-8 2C-4 3 2 3 6 0Z",
];

const FLAME_FRAGMENTS = [
  [-29, -7, -36, -10, 1020, .10, 0],
  [-46, 8, -37, 11, 1230, .46, 1],
  [-68, -6, -29, -9, 1090, .73, 2],
  [-80, 5, -23, 7, 1370, .24, 1],
];

export const BLACK_SNAKE_IMPACT_MS = 620;
const FLAME_FRAMES = 32;
const FLAME_FRAME_WIDTH = 192;
const FLAME_FRAME_HEIGHT = 72;
const FLAME_LOOP_MS = 1000;
export const FIREBALL_FRAME_CLIP = `<clipPath id="black-snake-fireball-frame"><rect width="${FLAME_FRAME_WIDTH}" height="${FLAME_FRAME_HEIGHT}"/></clipPath>`;

export function fireballMarkup(textureUrl, { row, column }) {
  const offset = (row * 113 + column * 59) % 760;
  const phase = (row * 149 + column * 67) % FLAME_LOOP_MS;
  const embers = EMBERS.map(([x, y, dx, dy, length, radius, duration, phase], index) =>
    `<ellipse class="black-snake-fireball-ember" cx="${x}" cy="${y}" rx="${length}" ry="${radius}" fill="${index % 2 ? "#ff9d4e" : "#ffd28a"}" style="--ember-x:${dx}px;--ember-y:${dy}px;--ember-duration:${duration}ms;--ember-delay:-${Math.round(offset + phase * duration)}ms"/>`
  ).join("");
  const fragments = FLAME_FRAGMENTS.map(([x, y, dx, dy, duration, cycle, shape]) =>
    `<g transform="translate(${x} ${y})">
      <path class="black-snake-fireball-fragment" d="${FLAME_FRAGMENT_SHAPES[shape]}"
        style="--fragment-x:${dx}px;--fragment-y:${dy}px;--fragment-duration:${duration}ms;--fragment-delay:-${Math.round(offset + cycle * duration)}ms"/>
    </g>`
  ).join("");
  return `<g class="black-snake-fireball-flame" transform="translate(0 -12) scale(.8)">
    <svg class="black-snake-fireball-plume" x="-118" y="-27" width="144" height="54"
      viewBox="0 0 ${FLAME_FRAME_WIDTH} ${FLAME_FRAME_HEIGHT}" overflow="hidden">
      <g clip-path="url(#black-snake-fireball-frame)">
        <image class="black-snake-fireball-atlas" href="${textureUrl}" width="${FLAME_FRAMES * FLAME_FRAME_WIDTH}" height="${FLAME_FRAME_HEIGHT}"
          style="--flame-frames:${FLAME_FRAMES};--flame-loop:${FLAME_LOOP_MS}ms;--flame-delay:-${phase}ms;--flame-shift:-${FLAME_FRAMES * FLAME_FRAME_WIDTH}px"/>
      </g>
    </svg>
    ${fragments}${embers}
  </g>`;
}

export function fireballImpactMarkup({ x, y }, elapsed) {
  if (elapsed >= BLACK_SNAKE_IMPACT_MS) return "";
  const sparks = Array.from({ length: 12 }, (_, index) => {
    const angle = index * Math.PI / 6;
    const distance = 23 + (index * 17) % 22;
    const dx = Math.cos(angle) * distance;
    const dy = Math.sin(angle) * distance * .8;
    return `<path class="black-snake-impact-spark" d="M${(dx * .12).toFixed(2)} ${(dy * .12).toFixed(2)}L${(dx * .29).toFixed(2)} ${(dy * .29).toFixed(2)}" style="--spark-x:${dx.toFixed(2)}px;--spark-y:${dy.toFixed(2)}px" stroke="${index % 3 ? "#ff9b3e" : "#ffe2a0"}"/>`;
  }).join("");
  return `<g class="black-snake-impact" transform="translate(${x} ${y - 16})" style="--impact-duration:${BLACK_SNAKE_IMPACT_MS}ms;--impact-delay:${-elapsed}ms">
    <circle class="black-snake-impact-flash" r="13"/>
    <circle class="black-snake-impact-ring" r="23"/>
    ${sparks}
  </g>`;
}
