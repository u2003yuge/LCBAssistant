#!/usr/bin/env node
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { outerContourBoundaryMaskFromRgba } from "./outline-distance.mjs";

const root = resolve(import.meta.dirname, "..");
const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
const source = resolve(root, "assets/operators/warfarin_holiday/relax.webm");
const width = 1000;
const height = 1000;
const frameBytes = width * height * 4;
const roi = { x: 430, y: 390, width: 180, height: 170 };
const decoder = spawn(ffmpeg, [
  "-hide_banner", "-loglevel", "error", "-c:v", "libvpx", "-i", source,
  "-map", "0:v:0", "-vsync", "0", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1",
], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
let stderr = "";
decoder.stderr.on("data", (chunk) => { stderr = (stderr + chunk.toString()).slice(-4000); });
const done = new Promise((resolveDone, reject) => {
  decoder.once("error", reject);
  decoder.once("close", (code) => code === 0 ? resolveDone() : reject(new Error(stderr || `ffmpeg exit ${code}`)));
});
done.catch(() => {});

function findComponents(mask) {
  const size = width * height;
  const visited = new Uint8Array(size);
  const queue = new Uint32Array(roi.width * roi.height);
  const components = [];
  for (let y = roi.y; y < roi.y + roi.height; y += 1) {
    for (let x = roi.x; x < roi.x + roi.width; x += 1) {
      const start = y * width + x;
      if (!mask[start] || visited[start]) continue;
      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      visited[start] = 1;
      let minX = x; let minY = y; let maxX = x; let maxY = y;
      while (head < tail) {
        const pixel = queue[head++];
        const currentX = pixel % width;
        const currentY = Math.floor(pixel / width);
        minX = Math.min(minX, currentX); minY = Math.min(minY, currentY);
        maxX = Math.max(maxX, currentX); maxY = Math.max(maxY, currentY);
        for (let dy = -1; dy <= 1; dy += 1) {
          const ny = currentY + dy;
          if (ny < roi.y || ny >= roi.y + roi.height) continue;
          for (let dx = -1; dx <= 1; dx += 1) {
            if (dx === 0 && dy === 0) continue;
            const nx = currentX + dx;
            if (nx < roi.x || nx >= roi.x + roi.width) continue;
            const neighbor = ny * width + nx;
            if (mask[neighbor] && !visited[neighbor]) {
              visited[neighbor] = 1;
              queue[tail++] = neighbor;
            }
          }
        }
      }
      if (tail <= 512) components.push({ area: tail, x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 });
    }
  }
  return components;
}

let pending = Buffer.alloc(0);
let frames = 0;
const perFrame = [];
for await (const chunk of decoder.stdout) {
  pending = pending.length ? Buffer.concat([pending, chunk], pending.length + chunk.length) : chunk;
  while (pending.length >= frameBytes) {
    const frame = pending.subarray(0, frameBytes);
    pending = pending.subarray(frameBytes);
    const holes = new Uint8Array(width * height);
    outerContourBoundaryMaskFromRgba(frame, width, height, {
      alphaThreshold: 250,
      darkAlpha: 96,
      darkLuma: 112,
      closeGaps: true,
      includeOpaqueBarrier: true,
      includeTransparentHoles: true,
      interiorHoleCloseGaps: false,
      interiorHoleAlphaMaximum: 225,
      minimumInteriorHoleArea: 1,
      interiorHoleOutput: holes,
    });
    perFrame.push({ frame: frames, holes: findComponents(holes) });
    frames += 1;
  }
}
await done;
if (pending.length) throw new Error(`Partial frame: ${pending.length}/${frameBytes}`);
const runs = [];
let active = null;
for (const frame of perFrame) {
  const components = frame.holes.filter((component) => component.area <= 96);
  const largest = components.sort((a, b) => b.area - a.area)[0];
  if (!largest) {
    if (active) { runs.push(active); active = null; }
    continue;
  }
  if (!active || frame.frame !== active.endFrame + 1
    || Math.hypot(largest.x - active.last.x, largest.y - active.last.y) > 24) {
    if (active) runs.push(active);
    active = { startFrame: frame.frame, endFrame: frame.frame, maxArea: largest.area, last: largest, samples: 1 };
  } else {
    active.endFrame = frame.frame;
    active.maxArea = Math.max(active.maxArea, largest.area);
    active.last = largest;
    active.samples += 1;
  }
}
if (active) runs.push(active);
const summary = {
  source: "assets/operators/warfarin_holiday/relax.webm",
  roi,
  frames,
  framesWithSmallHoles: perFrame.filter((frame) => frame.holes.some((component) => component.area <= 96)).length,
  framesWithMediumHoles: perFrame.filter((frame) => frame.holes.some((component) => component.area > 96 && component.area <= 512)).length,
  longestSmallHoleRun: Math.max(0, ...runs.map((run) => run.samples)),
  shortSmallHoleRuns: runs.filter((run) => run.samples <= 2),
  runs,
};
const output = resolve(root, "outputs/task236-warfarin/hair-hole-topology.json");
mkdirSync(resolve(root, "outputs/task236-warfarin"), { recursive: true });
writeFileSync(output, `${JSON.stringify(summary, null, 2)}\n`);
console.log(output);
