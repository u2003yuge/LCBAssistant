const TILE = 100;
const FRONT_Y = 82;
const FRONT_GLOW_DEPTH = 26;
const TAIL_TOP = -28;
const TAIL_LENGTH = FRONT_Y - TAIL_TOP;
const TAIL_SCALE = 1.4;
const VIEW_TOP = FRONT_Y - TAIL_LENGTH * TAIL_SCALE;
const WAKE_HEIGHT = TILE - TAIL_TOP;
const WAKE_FRAMES = 48; // Unity export, 30 fps over 1.6 seconds.
const DIAMOND_CENTER = TILE / 2 - 5;
const DIAMOND_BOTTOM = DIAMOND_CENTER + 24;
export const TERMINAL_WAVE_MOVE_MS = 180;
export function terminalWaveRow(row) {
  // A wave covers one row of the main grid, including offset Ember cells.
  return Math.round(row + 1e-9);
}
const escapeAttribute = (value) => String(value).replace(/[&"<]/g, (char) =>
  ({ "&": "&amp;", '"': "&quot;", "<": "&lt;" })[char]);

const wavePaint = `<defs>
  <linearGradient id="terminal-wave-side-light">
    <stop stop-color="#e5fff0" stop-opacity=".66"/>
    <stop offset=".07" stop-color="#e5fff0" stop-opacity=".68"/>
    <stop offset=".18" stop-color="#c9f8db" stop-opacity=".43"/>
    <stop offset=".34" stop-color="#183f2e" stop-opacity=".31"/>
    <stop offset=".46" stop-color="#020806" stop-opacity=".83"/>
    <stop offset=".54" stop-color="#020806" stop-opacity=".83"/>
    <stop offset=".66" stop-color="#183f2e" stop-opacity=".31"/>
    <stop offset=".82" stop-color="#c9f8db" stop-opacity=".43"/>
    <stop offset=".93" stop-color="#e5fff0" stop-opacity=".68"/>
    <stop offset="1" stop-color="#e5fff0" stop-opacity=".66"/>
  </linearGradient>
  <linearGradient id="terminal-wave-tail-fade" gradientUnits="userSpaceOnUse" x1="0" y1="${TAIL_TOP}" x2="0" y2="${FRONT_Y}">
    <stop stop-color="#fff" stop-opacity="0"/>
    <stop offset=".32" stop-color="#fff" stop-opacity=".07"/>
    <stop offset=".70" stop-color="#fff" stop-opacity=".61"/>
    <stop offset="1" stop-color="#fff"/>
  </linearGradient>
  <linearGradient id="terminal-wave-front-blend" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${FRONT_Y - FRONT_GLOW_DEPTH}" y2="${FRONT_Y}">
    <stop stop-color="#eaffef" stop-opacity="0"/>
    <stop offset=".54" stop-color="#eaffef" stop-opacity=".055"/>
    <stop offset=".84" stop-color="#f0fff6" stop-opacity=".22"/>
    <stop offset="1" stop-color="#f7fffa" stop-opacity=".49"/>
  </linearGradient>
  <linearGradient id="terminal-wave-wake-fade" gradientUnits="userSpaceOnUse" x1="0" y1="${TAIL_TOP}" x2="0" y2="${FRONT_Y}">
    <stop stop-color="#fff" stop-opacity="0"/>
    <stop offset=".10" stop-color="#fff" stop-opacity=".32"/>
    <stop offset=".24" stop-color="#fff" stop-opacity=".78"/>
    <stop offset=".47" stop-color="#fff"/>
  </linearGradient>
  <filter id="terminal-wave-glow" filterUnits="userSpaceOnUse" x="0" y="${FRONT_Y - 16}" width="100%" height="32">
    <feGaussianBlur stdDeviation="2.75"/>
  </filter>
</defs>`;

function tileTailMarkup(cell, index, wakeUrl) {
  const frame = (cell.column * 7 + cell.row * 3) % WAKE_FRAMES;
  const atlasWidth = WAKE_FRAMES * TILE;
  const wake = wakeUrl ? `<image class="terminal-wave-wake" href="${escapeAttribute(wakeUrl)}"
    width="${atlasWidth}" height="${WAKE_HEIGHT}" preserveAspectRatio="none"
    style="--wake-delay:${-frame / 30}s;--wake-frames:${WAKE_FRAMES};--wake-distance:-${atlasWidth}px"/>` : "";
  return `<svg data-hazard-node="${escapeAttribute(cell.id)}" x="${index * TILE}" y="${TAIL_TOP}" width="${TILE}" height="${WAKE_HEIGHT}" overflow="hidden">
    ${wake}
    <g fill="none" stroke-linecap="round" style="--wave-phase:${-frame / 30}s">
      <path class="terminal-wave-signal" d="M8 110V18 M22 103V37 M76 107V42 M91 110V26"
        stroke="#d6ffe6" stroke-width=".8" stroke-dasharray="15 49"/>
      <path class="terminal-wave-signal terminal-wave-signal-short" d="M13 102V39 M29 110V62 M70 110V67 M84 99V47"
        stroke="#f2fff7" stroke-width="1" stroke-dasharray="4 60"/>
    </g>
  </svg>`;
}

function diamondMarkup(cell, index, rowSize) {
  const phase = (cell.column * 7 + cell.row * 3) % WAKE_FRAMES;
  const y = DIAMOND_CENTER + (cell.nodeOffsetY || 0) * TILE / rowSize;
  return `<g transform="translate(${index * TILE + TILE / 2} ${y})" style="--wave-phase:${-phase / 30}s">
    <path class="terminal-wave-diamond" d="M0 -21 14 0 0 21 -14 0Z"
      fill="none" stroke="#edf6d1" stroke-width="5" stroke-linejoin="miter"/>
  </g>`;
}

export function terminalWaveMarkup(cells, cellSize, wakeUrl, elapsed = TERMINAL_WAVE_MOVE_MS, rowSize = cellSize) {
  if (!cells.length || !(cellSize > 0) || !(rowSize > 0)) return "";
  const ordered = [...cells].sort((a, b) => a.y - b.y || a.x - b.x);
  const runs = [];
  for (const cell of ordered) {
    const run = runs.at(-1);
    const previous = run?.at(-1);
    // The same map pitch sets both the tile size and how far its neighbor starts.
    if (previous && Math.abs(previous.y - cell.y) < .01
      && Math.abs(cell.x - previous.x - cellSize) < .01) run.push(cell);
    else runs.push([cell]);
  }
  const markup = runs.map((run, index) => {
    const { x, y, offsetY = 0 } = run[0];
    const width = run.length * TILE;
    const crest = `M0 ${FRONT_Y}H${width}`;
    const maskId = `terminal-wave-wake-${index}`;
    const tailMaskId = `terminal-wave-tail-${index}`;
    const top = y + rowSize * (VIEW_TOP / TILE - .5);
    const viewBottom = Math.max(TILE, ...run.map(({ nodeOffsetY = 0 }) => DIAMOND_BOTTOM + nodeOffsetY * TILE / rowSize));
    const viewHeight = viewBottom - VIEW_TOP;
    const moving = offsetY !== 0 && elapsed < TERMINAL_WAVE_MOVE_MS;
    const motion = moving
      ? `class="terminal-wave-glide" style="--wave-shift-y:${offsetY}px;--wave-move-time:${TERMINAL_WAVE_MOVE_MS}ms;--wave-move-delay:${-elapsed}ms"`
      : "";
    return `<g ${motion}><svg class="terminal-wave-run" x="${x - cellSize / 2}" y="${top}"
      width="${run.length * cellSize}" height="${rowSize * viewHeight / TILE}" viewBox="0 ${VIEW_TOP} ${width} ${viewHeight}" preserveAspectRatio="none" overflow="hidden">
      <defs>
        <mask id="${tailMaskId}" maskUnits="userSpaceOnUse" x="0" y="${TAIL_TOP}" width="${width}" height="${TAIL_LENGTH}">
          <rect y="${TAIL_TOP}" width="${width}" height="${TAIL_LENGTH}" fill="url(#terminal-wave-tail-fade)"/>
        </mask>
        <mask id="${maskId}" maskUnits="userSpaceOnUse" x="0" y="${TAIL_TOP}" width="${width}" height="${TAIL_LENGTH}">
          <rect y="${TAIL_TOP}" width="${width}" height="${TAIL_LENGTH}" fill="url(#terminal-wave-wake-fade)"/>
        </mask>
      </defs>
      <g transform="translate(0 ${FRONT_Y}) scale(1 ${TAIL_SCALE}) translate(0 ${-FRONT_Y})">
        <g mask="url(#${tailMaskId})">
          ${run.map((_, index) => `<rect x="${index * TILE}" y="${TAIL_TOP}" width="${TILE}" height="${TAIL_LENGTH}" fill="url(#terminal-wave-side-light)"/>`).join("")}
        </g>
        <g mask="url(#${maskId})">
          ${run.map((cell, index) => tileTailMarkup(cell, index, wakeUrl)).join("")}
        </g>
      </g>
      <g class="terminal-wave-crest">
        <rect y="${FRONT_Y - FRONT_GLOW_DEPTH}" width="${width}" height="${FRONT_GLOW_DEPTH}" fill="url(#terminal-wave-front-blend)"/>
        ${moving ? `<path class="terminal-wave-echo" d="M0 ${FRONT_Y - 7}H${width}M0 ${FRONT_Y - 18}H${width}"
          fill="none" stroke="#dcffe8" stroke-width="1.8"/>` : ""}
        <path d="${crest}" fill="none" stroke="#cff9df" stroke-width="8" opacity=".78" filter="url(#terminal-wave-glow)"/>
        <path d="${crest}" fill="none" stroke="#e8fff0" stroke-width="3"/>
        <path d="${crest}" fill="none" stroke="#fff" stroke-width="1.65"/>
      </g>
      <g class="terminal-wave-centers" aria-hidden="true">
        ${run.map((cell, index) => diamondMarkup(cell, index, rowSize)).join("")}
      </g>
    </svg></g>`;
  }).join("");
  return `<g class="map-effect map-effect-terminal-wave" data-effect="terminal-wave" aria-label="信息洪流">${wavePaint}${markup}</g>`;
}
