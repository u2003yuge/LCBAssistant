const BURST_MS = 560;
const ELECTRIC_FRAME_COUNT = 6;
const WAVE_LENGTH = 112;
const BEAM_HALF_WIDTH = 8;
const DIRECTIONS = [
  ["right", 0], ["down", 90], ["left", 180], ["up", 270],
];

const beamPaint = `<defs>
  <linearGradient id="mechanist-beam-section" gradientUnits="userSpaceOnUse" x1="0" y1="-${BEAM_HALF_WIDTH}" x2="0" y2="${BEAM_HALF_WIDTH}">
    <stop stop-color="#7c401b" stop-opacity="0"/>
    <stop offset=".18" stop-color="#a36027" stop-opacity=".92"/>
    <stop offset=".34" stop-color="#e4a546"/>
    <stop offset=".50" stop-color="#fff2b9"/>
    <stop offset=".66" stop-color="#efb351"/>
    <stop offset=".82" stop-color="#a76127" stop-opacity=".92"/>
    <stop offset="1" stop-color="#7c401b" stop-opacity="0"/>
  </linearGradient>
  <linearGradient id="mechanist-beam-halo" x1="0" y1="0" x2="0" y2="1">
    <stop stop-color="#f39743" stop-opacity="0"/>
    <stop offset=".5" stop-color="#f39743" stop-opacity=".36"/>
    <stop offset="1" stop-color="#f39743" stop-opacity="0"/>
  </linearGradient>
  <radialGradient id="mechanist-star-glare">
    <stop stop-color="#ffedbf" stop-opacity=".82"/>
    <stop offset=".38" stop-color="#e8a752" stop-opacity=".44"/>
    <stop offset="1" stop-color="#cc7c39" stop-opacity="0"/>
  </radialGradient>
</defs>`;

function beamWaves(length, armIndex) {
  const front = [];
  const back = [];
  const halfTurn = WAVE_LENGTH / 2;
  const count = Math.ceil(length / halfTurn) + 5;
  for (const [color, offset, radius] of [
    ["black", 0, 8.6],
    ["blue", halfTurn * .58, 8],
  ]) {
    const depthPaths = [[], []];
    for (let turn = -5; turn <= count; turn++) {
      const path = Array.from({ length: 17 }, (_, index) => {
        const along = turn + index / 16;
        const x = along * halfTurn + offset + armIndex * 9;
        const y = radius * Math.sin(along * Math.PI);
        return `${index ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
      }).join("");
      depthPaths[Math.abs(turn % 2)].push(path);
    }
    const strand = (paths) => {
      const d = paths.join("");
      return `<g class="mechanist-wave-strand is-${color}">
        <path class="mechanist-wave-body" d="${d}"/>
        <path class="mechanist-wave-highlight" d="${d}"/>
      </g>`;
    };
    front.push(strand(depthPaths[0]));
    back.push(strand(depthPaths[1]));
  }
  return { front: front.join(""), back: back.join("") };
}

function electricFrames(length, armIndex) {
  const segments = Math.max(3, Math.ceil(length / 13));
  const main = [];
  const forks = [];
  for (let frame = 0; frame < ELECTRIC_FRAME_COUNT; frame++) {
    const phase = frame * Math.PI / 3 + armIndex * 1.7;
    const points = Array.from({ length: segments + 1 }, (_, index) => {
      const distance = index * length / segments;
      const coil = Math.sin(distance / 15 - phase);
      const jag = Math.sin(index * 4.7 + phase * 2 + armIndex) * 8;
      const rise = Math.min(distance / 21, 1);
      return [distance, (13 * coil + jag) * rise];
    });
    main.push("M" + points.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join("L"));
    forks.push(points.slice(1, -1).flatMap(([x, y], index) => {
      if ((index + frame) % 3 !== 0) return [];
      const direction = Math.sin(index * 2.4 + phase) >= 0 ? 1 : -1;
      const width = 12 + (index * 7 + frame * 5) % 14;
      const height = 9 + (index * 11 + frame * 3) % 12;
      return `M${x.toFixed(1)} ${y.toFixed(1)}l${width * .35} ${direction * height * .75} ${width * .27} ${-direction * height * .22} ${width * .38} ${direction * height * .47}`;
    }).join(" ") || "M0 0");
  }
  return { main, forks };
}

function electricPath(kind, frames) {
  const shapes = frames.map((frame, index) => `--bolt-${index}:path('${frame}')`).join(";");
  return `<path class="mechanist-electric-arc ${kind}" d="${frames[0]}" style="${shapes}"/>`;
}

function beamArm([direction, angle], length, index, firing) {
  const transform = `rotate(${angle})`;
  if (!firing) return `<path class="mechanist-lock-axis" transform="${transform}" d="M13 0H${Math.max(13, length)}"/>`;
  const clip = `mechanist-electric-${direction}`;
  const travel = Math.max(105, Math.min(248, length / 2.5));
  const { main, forks } = electricFrames(length, index);
  const waves = beamWaves(length, index);
  return `<g transform="${transform}" data-mechanist-beam="${direction}" style="--arm-length:${length}px;--arc-travel:${travel}ms;--arc-phase:${-index * 17}ms;--wave-shift:${WAVE_LENGTH}px">
    <defs>
      <clipPath id="${clip}">
        <rect class="mechanist-electric-front" y="-46" width="${length}" height="92"/>
      </clipPath>
    </defs>
    <g class="mechanist-electric-layer" clip-path="url(#${clip})">
      ${electricPath("is-fork", forks)}
    </g>
    <g class="mechanist-beam-extension">
      <g class="mechanist-beam-width">
        <rect y="-14" width="${length}" height="28" fill="url(#mechanist-beam-halo)"/>
        <rect class="mechanist-beam-core" y="-${BEAM_HALF_WIDTH}" width="${length}" height="${2 * BEAM_HALF_WIDTH}" fill="url(#mechanist-beam-section)"/>
        <g class="mechanist-beam-waves is-back" clip-path="url(#${clip})">${waves.back}</g>
        <path class="mechanist-beam-filament" d="M0 0H${length}"/>
        <g class="mechanist-beam-waves is-front" clip-path="url(#${clip})">${waves.front}</g>
      </g>
    </g>
    <g class="mechanist-electric-layer" clip-path="url(#${clip})">
      ${electricPath("is-main", main)}
      <path class="mechanist-electric-surge" d="M0 0l-9-13-7 6-11-15-8 10-16-4m26 11-8 10-9-3-13 13"/>
    </g>
  </g>`;
}

function blastSparks() {
  return Array.from({ length: 16 }, (_, index) => {
    const angle = index * 22.5 + (index % 3 - 1) * 6;
    const distance = 46 + (index * 29) % 51;
    const length = 7 + (index * 7) % 15;
    return `<g transform="rotate(${angle})">
      <path class="mechanist-blast-spark" d="M4 1l${length} -1" style="--spark-travel:${distance}px"/>
    </g>`;
  }).join("");
}

export function mechanistStarMarkup({ point, bounds, nodeId, label, elapsed = null }) {
  if (elapsed >= BURST_MS) return "";
  const { x, y } = point;
  const firing = elapsed !== null;
  const lengths = [bounds.right - x, bounds.bottom - y, x - bounds.left, y - bounds.top];
  const beams = DIRECTIONS.map((direction, index) => beamArm(direction, Math.max(1, lengths[index]), index, firing)).join("");
  const center = firing
    ? `<circle class="mechanist-beam-glare" r="52" fill="url(#mechanist-star-glare)"/>
       <circle class="mechanist-beam-ring" r="22"/>
       <circle class="mechanist-beam-ring is-shock" r="29"/>
       ${blastSparks()}
       <path class="mechanist-beam-ignition" d="M0-30 5-7 16-13 10-4 35 0 9 4 13 15 4 8 0 30-5 7-16 13-10 4-35 0-9-4-13-15-4-8Z"/>`
    : `<path class="mechanist-lock-reticle" d="M0 -17 17 0 0 17 -17 0Z M-23 0H-19 M19 0H23 M0 -23V-19 M0 19V23"/>
       <path class="mechanist-lock-pip" d="M0 -5 5 0 0 5 -5 0Z"/>`;
  const timing = firing ? ` style="--strike-time:${BURST_MS}ms;--strike-delay:${-elapsed}ms"` : "";
  return `<g class="map-effect map-effect-mechanist-star ${firing ? "is-active" : "is-warning"}" data-effect="mechanist-star"
    data-target-node="${nodeId}" aria-label="工程学十字星${firing ? "攻击" : "预警"} · ${label}"
    transform="translate(${x} ${y})"${timing}>${firing ? beamPaint : ""}${beams}${center}</g>`;
}
