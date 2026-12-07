#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { distanceTransformSquared } from "./outline-distance.mjs";
import { processAsset } from "./process-asset-outline.mjs";

const projectRoot = resolve(import.meta.dirname, "..");
const outputDir = resolve(process.argv[2] || resolve(projectRoot, "outputs/task227-alpha-stability"));
const inputs = [
  { id: "source", label: "源动画", path: "assets/enemies/proto/idle.webm", codec: "vp8" },
  { id: "217a", label: "217A", path: "outputs/task217-outline-variants/proto-idle-supersample.webm", codec: "vp9" },
  { id: "225", label: "225 alpha cutoff", path: "outputs/task225-alpha-cutoff/proto-idle-alpha225.webm", codec: "vp9" },
  { id: "227", label: "227 endpoint consensus", path: "outputs/task227-alpha-stability/proto-idle-endpoint-consensus.webm", codec: "vp9" },
  { id: "227-crf10", label: "227 endpoint consensus · CRF 10", path: "outputs/task227-alpha-stability/proto-idle-endpoint-consensus-crf10.webm", codec: "vp9" },
  { id: "227-lossless", label: "227 endpoint consensus · lossless encode", path: "outputs/task227-alpha-stability/proto-idle-endpoint-consensus-lossless.webm", codec: "vp9" },
  { id: "227-guard", label: "227 局部运动保护", path: "outputs/task227-alpha-stability/proto-idle-local-motion-guard.webm", codec: "vp9" },
  { id: "227-guard-crf10", label: "227 局部运动保护 · CRF 10", path: "outputs/task227-alpha-stability/proto-idle-local-motion-guard-crf10.webm", codec: "vp9" },
  { id: "227-guard-lossless", label: "227 局部运动保护 · 无损编码", path: "outputs/task227-alpha-stability/proto-idle-local-motion-guard-lossless.webm", codec: "vp9" },
  { id: "227-static-control", label: "227 局部锁定对照 · 无损编码", path: "outputs/task227-alpha-stability/proto-idle-static-region-control-lossless.webm", codec: "vp9" },
  { id: "227-static", label: "227 后腿底缘静止区锁定 · 无损编码", path: "outputs/task227-alpha-stability/proto-idle-static-hind-lock-lossless.webm", codec: "vp9" },
  { id: "227-static-line-p50", label: "227 两条脚底线锁定 · 50%", path: "outputs/task227-alpha-stability/proto-idle-static-hind-line-p50-lossless.webm", codec: "vp9" },
  { id: "227-static-line-p80", label: "227 两条脚底线锁定 · 80%", path: "outputs/task227-alpha-stability/proto-idle-static-hind-line-p80-lossless.webm", codec: "vp9" },
  { id: "227-static-line-p95", label: "227 两条脚底线锁定 · 95%", path: "outputs/task227-alpha-stability/proto-idle-static-hind-line-p95-lossless.webm", codec: "vp9" },
  { id: "227-static-line-raster-p50", label: "227 脚底线仅种子光栅锁定 · 50%", path: "outputs/task227-alpha-stability/proto-idle-static-hind-line-raster-p50-lossless.webm", codec: "vp9" },
];
const hindLowerBounds = { x0: 280, x1: 510, y0: 750, y1: 830 };
const hindFootLines = [
  { id: "hind-left", label: "左后腿底线", x0: 322, x1: 384, y0: 799, y1: 800 },
  { id: "hind-right", label: "右后腿底缘", x0: 399, x1: 462, y0: 796, y1: 799 },
];
const hindLineLockRegions = hindFootLines.map(({ x0, x1, y0, y1 }) => ({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 }));
const hindLineRasterLockRegions = [{ x: 322, y: 799, width: 62, height: 1 }, { x: 399, y: 796, width: 63, height: 1 }];
const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
const ffprobe = process.env.FFPROBE_PATH || "ffprobe";
let availableInputs = inputs.filter(({ path }) => existsSync(resolve(projectRoot, path)));

function runProbe(file) {
  const result = spawnSync(ffprobe, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name,width,height,avg_frame_rate", "-of", "json", file], { encoding: "utf8", windowsHide: true });
  if (result.status !== 0) throw new Error(result.stderr || `ffprobe failed: ${file}`);
  const stream = JSON.parse(result.stdout).streams?.[0];
  if (!stream) throw new Error(`No video stream: ${file}`);
  const [rateNumerator, rateDenominator = 1] = String(stream.avg_frame_rate || "1/1").split("/").map(Number);
  return { width: stream.width, height: stream.height, fps: rateNumerator / rateDenominator };
}

async function* rawFrames(file, codec, frameSize) {
  const decoder = codec === "vp8" ? "libvpx" : "libvpx-vp9";
  const child = spawn(ffmpeg, ["-hide_banner", "-loglevel", "error", "-c:v", decoder, "-i", file, "-map", "0:v:0", "-vsync", "0", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr = (stderr + chunk.toString()).slice(-4000); });
  let pending = Buffer.alloc(0);
  for await (const chunk of child.stdout) {
    pending = pending.length ? Buffer.concat([pending, chunk], pending.length + chunk.length) : chunk;
    while (pending.length >= frameSize) {
      yield pending.subarray(0, frameSize);
      pending = pending.subarray(frameSize);
    }
  }
  const exitCode = await new Promise((resolveExit, reject) => {
    child.once("error", reject);
    child.once("close", resolveExit);
  });
  if (exitCode !== 0) throw new Error(stderr || `ffmpeg decode failed: ${file}`);
  if (pending.length) throw new Error(`Incomplete RGBA frame from ${file}: ${pending.length}/${frameSize}`);
}

function newStats(width, height) {
  const size = width * height;
  const minAlpha = new Uint8Array(size).fill(255);
  return {
    width, height, frames: 0,
    alphaBins: [0, 0, 0, 0],
    alphaThresholdCounts: { nonzero: 0, cutoffTail226to250: 0, seedOver250: 0 },
    alphaSums: new Uint32Array(size),
    alphaSquaredSums: new Uint32Array(size),
    minAlpha,
    maxAlpha: new Uint8Array(size),
    seedCounts: new Uint16Array(size),
    seedFlips: new Uint16Array(size),
    absAlphaDelta: new Uint32Array(size),
    alphaDeltaEvents: new Uint16Array(size),
    previousAlpha: null,
    previousSeed: null,
    totalAbsAlphaDelta: 0,
    stableBandAlphaDelta: 0,
    stableBandRgbaDelta: 0,
    stableBandActiveSamples: 0,
    stableBandChangeSamples: 0,
    stableBand: null,
    hindBottomEdgeRows: [],
    hindFootAlphaRows: Object.fromEntries(hindFootLines.map(({ id }) => [id, []])),
    hindFootBottomEdgeRows: Object.fromEntries(hindFootLines.map(({ id }) => [id, []])),
    frameBins: [],
  };
}

function consumeFrame(stats, rgba) {
  const frameBins = [0, 0, 0, 0];
  const size = stats.width * stats.height;
  const seed = new Uint8Array(size);
  const alpha = new Uint8Array(size);
  for (let pixel = 0, offset = 0; pixel < size; pixel += 1, offset += 4) {
    const value = rgba[offset + 3];
    alpha[pixel] = value;
    stats.alphaBins[value === 0 ? 0 : value <= 225 ? 1 : value <= 250 ? 2 : 3] += 1;
    frameBins[value === 0 ? 0 : value <= 225 ? 1 : value <= 250 ? 2 : 3] += 1;
    if (value > 0) stats.alphaThresholdCounts.nonzero += 1;
    if (value >= 226 && value <= 250) stats.alphaThresholdCounts.cutoffTail226to250 += 1;
    if (value > 250) {
      stats.alphaThresholdCounts.seedOver250 += 1;
      seed[pixel] = 1;
      stats.seedCounts[pixel] += 1;
    }
    stats.alphaSums[pixel] += value;
    stats.alphaSquaredSums[pixel] += value * value;
    if (value < stats.minAlpha[pixel]) stats.minAlpha[pixel] = value;
    if (value > stats.maxAlpha[pixel]) stats.maxAlpha[pixel] = value;
    if (stats.previousAlpha) {
      const delta = Math.abs(value - stats.previousAlpha[pixel]);
      stats.absAlphaDelta[pixel] += delta;
      stats.alphaDeltaEvents[pixel] += delta > 0 ? 1 : 0;
      stats.totalAbsAlphaDelta += delta;
      if (stats.stableBand?.[pixel]) {
        stats.stableBandAlphaDelta += delta;
        stats.stableBandActiveSamples += 1;
        if (delta > 0) stats.stableBandChangeSamples += 1;
        for (let channel = 0; channel < 3; channel += 1) {
          stats.stableBandRgbaDelta += Math.abs(rgba[offset + channel] - stats.previousRgba[pixel * 4 + channel]);
        }
      }
      if (seed[pixel] !== stats.previousSeed[pixel]) stats.seedFlips[pixel] += 1;
    }
  }
  const hindBottomEdge = new Int16Array(hindLowerBounds.x1 - hindLowerBounds.x0).fill(-1);
  for (let x = hindLowerBounds.x0; x < hindLowerBounds.x1; x += 1) {
    for (let y = hindLowerBounds.y1 - 1; y >= hindLowerBounds.y0; y -= 1) {
      if (!seed[y * stats.width + x]) continue;
      hindBottomEdge[x - hindLowerBounds.x0] = y;
      break;
    }
  }
  for (const line of hindFootLines) {
    const alphaRow = new Uint8Array(line.x1 - line.x0);
    const bottomEdge = new Int16Array(line.x1 - line.x0).fill(-1);
    for (let column = 0; column < alphaRow.length; column += 1) {
      const x = line.x0 + column;
      for (let y = line.y0; y < line.y0 + 1; y += 1) {
        const alphaValue = alpha[y * stats.width + x];
        if (alphaValue > alphaRow[column]) alphaRow[column] = alphaValue;
      }
      for (let y = line.y0; y < Math.min(stats.height, line.y1 + 13); y += 1) {
        if (seed[y * stats.width + x]) bottomEdge[column] = y;
      }
    }
    stats.hindFootAlphaRows[line.id].push(alphaRow);
    stats.hindFootBottomEdgeRows[line.id].push(bottomEdge);
  }
  stats.hindBottomEdgeRows.push(hindBottomEdge);
  stats.previousAlpha = alpha;
  stats.previousSeed = seed;
  stats.previousRgba = rgba;
  stats.frameBins.push(frameBins);
  stats.frames += 1;
}

function percentile(histogram, total, fraction) {
  const target = Math.ceil(total * fraction);
  let sum = 0;
  for (let value = 0; value < histogram.length; value += 1) {
    sum += histogram[value];
    if (sum >= target) return value;
  }
  return 0;
}

function summarizeHindFootLine(stats, line) {
  let rangeSum = 0;
  let changingAlphaPixels = 0;
  let seedFlippingPixels = 0;
  let seedFlipEvents = 0;
  let seedPresence = 0;
  let alphaChangeEvents = 0;
  const pixelCount = (line.x1 - line.x0) * (line.y1 - line.y0);
  for (let y = line.y0; y < line.y1; y += 1) {
    for (let x = line.x0; x < line.x1; x += 1) {
      const pixel = y * stats.width + x;
      const range = stats.maxAlpha[pixel] - stats.minAlpha[pixel];
      rangeSum += range;
      if (range) changingAlphaPixels += 1;
      if (stats.seedFlips[pixel]) seedFlippingPixels += 1;
      seedFlipEvents += stats.seedFlips[pixel];
      seedPresence += stats.seedCounts[pixel];
      alphaChangeEvents += stats.alphaDeltaEvents[pixel];
    }
  }
  const edgeRows = stats.hindFootBottomEdgeRows[line.id];
  const edgeShifts = [];
  let edgeChangedSamples = 0;
  let edgeObservedSamples = 0;
  const width = line.x1 - line.x0;
  for (let column = 0; column < width; column += 1) {
    const observed = edgeRows.map((row) => row[column]).filter((value) => value >= 0).sort((a, b) => a - b);
    if (!observed.length) continue;
    const baseline = observed[Math.floor(observed.length / 2)];
    for (const row of edgeRows) {
      if (row[column] < 0) continue;
      const shift = row[column] - baseline;
      edgeShifts.push(Math.abs(shift));
      edgeObservedSamples += 1;
      if (shift !== 0) edgeChangedSamples += 1;
    }
  }
  edgeShifts.sort((a, b) => a - b);
  const alphaSamples = pixelCount * stats.frames;
  return {
    label: line.label,
    bounds: { x0: line.x0, x1: line.x1, y0: line.y0, y1: line.y1 },
    seedPresencePercent: alphaSamples ? 100 * seedPresence / alphaSamples : 0,
    seedFlippingPixels,
    seedFlipEvents,
    meanAlphaRange: pixelCount ? rangeSum / pixelCount : 0,
    changingAlphaPixels,
    changedAlphaSamplesPercent: alphaSamples > pixelCount ? 100 * alphaChangeEvents / (pixelCount * (stats.frames - 1)) : 0,
    bottomEdgeChangedPercent: edgeObservedSamples ? 100 * edgeChangedSamples / edgeObservedSamples : 0,
    bottomEdgeMeanAbsoluteShift: edgeShifts.length ? edgeShifts.reduce((sum, value) => sum + value, 0) / edgeShifts.length : 0,
    bottomEdgeP95AbsoluteShift: edgeShifts.length ? edgeShifts[Math.ceil(edgeShifts.length * 0.95) - 1] : 0,
  };
}

function summarize(stats) {
  const alphaRangeHistogram = new Uint32Array(256);
  const alphaStdHistogram = new Uint32Array(256);
  let activePixels = 0;
  let varyingAlphaPixels = 0;
  let flippingSeedPixels = 0;
  let alphaRangeSum = 0;
  let alphaStdSum = 0;
  let seedFlipEvents = 0;
  let hindLowerFlippingPixels = 0;
  let hindLowerSeedFlipEvents = 0;
  let hindLowerRangeSum = 0;
  let hindLowerRangePixels = 0;
  let hindStableBandPixels = 0;
  let hindStableBandChangedSamples = 0;
  let hindStableBandTotalSamples = 0;
  for (let pixel = 0; pixel < stats.minAlpha.length; pixel += 1) {
    const x = pixel % stats.width;
    const y = Math.floor(pixel / stats.width);
    const hindLower = x >= hindLowerBounds.x0 && x < hindLowerBounds.x1 && y >= hindLowerBounds.y0 && y < hindLowerBounds.y1;
    const range = stats.maxAlpha[pixel] - stats.minAlpha[pixel];
    const mean = stats.alphaSums[pixel] / stats.frames;
    const variance = Math.max(0, stats.alphaSquaredSums[pixel] / stats.frames - mean * mean);
    const deviation = Math.sqrt(variance);
    const rangeKey = Math.min(255, range);
    const stdKey = Math.min(255, Math.round(deviation));
    alphaRangeHistogram[rangeKey] += 1;
    alphaStdHistogram[stdKey] += 1;
    if (stats.maxAlpha[pixel]) activePixels += 1;
    if (range) varyingAlphaPixels += 1;
    if (stats.seedFlips[pixel]) flippingSeedPixels += 1;
    if (hindLower) {
      if (stats.seedFlips[pixel]) hindLowerFlippingPixels += 1;
      hindLowerSeedFlipEvents += stats.seedFlips[pixel];
      hindLowerRangeSum += range;
      if (range) hindLowerRangePixels += 1;
      if (stats.stableBand?.[pixel]) {
        hindStableBandPixels += 1;
        hindStableBandTotalSamples += Math.max(0, stats.frames - 1);
        hindStableBandChangedSamples += stats.alphaDeltaEvents[pixel];
      }
    }
    alphaRangeSum += range;
    alphaStdSum += deviation;
    seedFlipEvents += stats.seedFlips[pixel];
  }
  const edgeShifts = [];
  let edgeChangedSamples = 0;
  let edgeObservedSamples = 0;
  for (let column = 0; column < hindLowerBounds.x1 - hindLowerBounds.x0; column += 1) {
    const observed = stats.hindBottomEdgeRows.map((row) => row[column]).filter((value) => value >= 0).sort((a, b) => a - b);
    if (!observed.length) continue;
    const baseline = observed[Math.floor(observed.length / 2)];
    for (const row of stats.hindBottomEdgeRows) {
      if (row[column] < 0) continue;
      const shift = row[column] - baseline;
      edgeShifts.push(Math.abs(shift));
      edgeObservedSamples += 1;
      if (shift !== 0) edgeChangedSamples += 1;
    }
  }
  edgeShifts.sort((a, b) => a - b);
  const stableBandPixelCount = stats.stableBand ? stats.stableBand.reduce((sum, value) => sum + (value ? 1 : 0), 0) : 0;
  return {
    width: stats.width, height: stats.height, frames: stats.frames,
    alphaBins: stats.alphaBins,
    alphaThresholdCounts: stats.alphaThresholdCounts,
    activePixels,
    varyingAlphaPixels,
    alphaRangeMean: alphaRangeSum / stats.minAlpha.length,
    alphaRangeP95: percentile(alphaRangeHistogram, stats.minAlpha.length, 0.95),
    alphaStdMean: alphaStdSum / stats.minAlpha.length,
    alphaStdP95: percentile(alphaStdHistogram, stats.minAlpha.length, 0.95),
    seedFlippingPixels: flippingSeedPixels,
    seedFlipEvents,
    meanAdjacentAlphaAbsDelta: stats.frames > 1 ? stats.totalAbsAlphaDelta / (stats.width * stats.height * (stats.frames - 1)) : 0,
    stableWhiteBandPixels: stableBandPixelCount,
    stableWhiteBandMeanAlphaDelta: stats.stableBandActiveSamples ? stats.stableBandAlphaDelta / stats.stableBandActiveSamples : 0,
    stableWhiteBandMeanRgbDelta: stats.stableBandActiveSamples ? stats.stableBandRgbaDelta / (stats.stableBandActiveSamples * 3) : 0,
    stableWhiteBandChangedAlphaPercent: stats.stableBandActiveSamples ? 100 * stats.stableBandChangeSamples / stats.stableBandActiveSamples : 0,
    hindLowerRoi: {
      bounds: hindLowerBounds,
      seedFlippingPixels: hindLowerFlippingPixels,
      seedFlipEvents: hindLowerSeedFlipEvents,
      meanAlphaRange: hindLowerRangeSum / ((hindLowerBounds.x1 - hindLowerBounds.x0) * (hindLowerBounds.y1 - hindLowerBounds.y0)),
      varyingAlphaPixels: hindLowerRangePixels,
      stableWhiteBandPixels: hindStableBandPixels,
      stableWhiteBandChangedAlphaPercent: hindStableBandTotalSamples ? 100 * hindStableBandChangedSamples / hindStableBandTotalSamples : 0,
      bottomEdgeChangedPercent: edgeObservedSamples ? 100 * edgeChangedSamples / edgeObservedSamples : 0,
      bottomEdgeMeanAbsoluteShift: edgeShifts.length ? edgeShifts.reduce((sum, value) => sum + value, 0) / edgeShifts.length : 0,
      bottomEdgeP95AbsoluteShift: edgeShifts.length ? edgeShifts[Math.ceil(edgeShifts.length * 0.95) - 1] : 0,
    },
    hindFootLines: Object.fromEntries(hindFootLines.map((line) => [line.id, summarizeHindFootLine(stats, line)])),
    alphaRangeHistogram: Array.from(alphaRangeHistogram),
    alphaStdHistogram: Array.from(alphaStdHistogram),
    frameBins: stats.frameBins,
    _maps: { alphaRange: stats.maxAlpha.map((value, pixel) => value - stats.minAlpha[pixel]), alphaStd: Array.from(stats.minAlpha, (_, pixel) => {
      const mean = stats.alphaSums[pixel] / stats.frames;
      return Math.sqrt(Math.max(0, stats.alphaSquaredSums[pixel] / stats.frames - mean * mean));
    }), seedFlips: stats.seedFlips },
  };
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const name = Buffer.from(type, "ascii");
  const chunk = Buffer.allocUnsafe(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  name.copy(chunk, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(Buffer.concat([name, data])), 8 + data.length);
  return chunk;
}

function encodeRgbPng(width, height, rgb) {
  const rows = Buffer.allocUnsafe(height * (width * 3 + 1));
  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * (width * 3 + 1);
    rows[rowOffset] = 0;
    Buffer.from(rgb.buffer, rgb.byteOffset + y * width * 3, width * 3).copy(rows, rowOffset + 1);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4);
  header[8] = 8; header[9] = 2; header[10] = 0; header[11] = 0; header[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk("IHDR", header), pngChunk("IDAT", deflateSync(rows, { level: 6 })), pngChunk("IEND", Buffer.alloc(0))]);
}

function heatColor(value, maximum) {
  const t = Math.max(0, Math.min(1, value / Math.max(1, maximum)));
  const stops = [[16, 24, 48], [25, 120, 160], [58, 190, 130], [244, 210, 70], [220, 62, 48]];
  const position = t * (stops.length - 1);
  const index = Math.min(stops.length - 2, Math.floor(position));
  const mix = position - index;
  return stops[index].map((channel, i) => Math.round(channel * (1 - mix) + stops[index + 1][i] * mix));
}

function writeHeatmap(name, values, width, height, maximum, crop = null) {
  const sourceX = crop?.x || 0; const sourceY = crop?.y || 0;
  const outputWidth = crop?.width || width; const outputHeight = crop?.height || height;
  const rgb = new Uint8Array(outputWidth * outputHeight * 3);
  for (let y = 0; y < outputHeight; y += 1) {
    for (let x = 0; x < outputWidth; x += 1) {
      const pixel = (sourceY + y) * width + sourceX + x;
      const outputPixel = y * outputWidth + x;
      const color = heatColor(values[pixel], maximum);
      rgb[outputPixel * 3] = color[0]; rgb[outputPixel * 3 + 1] = color[1]; rgb[outputPixel * 3 + 2] = color[2];
    }
  }
  writeFileSync(resolve(outputDir, name), encodeRgbPng(outputWidth, outputHeight, rgb));
}

function writeBottomEdgeMotion(name, rows) {
  const width = hindLowerBounds.x1 - hindLowerBounds.x0;
  const rgb = new Uint8Array(width * rows.length * 3);
  const baseline = new Int16Array(width).fill(-1);
  for (let x = 0; x < width; x += 1) {
    const observed = rows.map((row) => row[x]).filter((value) => value >= 0).sort((a, b) => a - b);
    if (observed.length) baseline[x] = observed[Math.floor(observed.length / 2)];
  }
  for (let frame = 0; frame < rows.length; frame += 1) {
    for (let x = 0; x < width; x += 1) {
      const y = rows[frame][x];
      const offset = (frame * width + x) * 3;
      if (y < 0 || baseline[x] < 0) {
        rgb[offset] = 16; rgb[offset + 1] = 20; rgb[offset + 2] = 25;
        continue;
      }
      const shift = y - baseline[x];
      const magnitude = Math.min(1, Math.abs(shift) / 4);
      if (!shift) {
        rgb[offset] = 34; rgb[offset + 1] = 114; rgb[offset + 2] = 83;
      } else if (shift < 0) {
        rgb[offset] = Math.round(34 + 20 * magnitude);
        rgb[offset + 1] = Math.round(114 - 70 * magnitude);
        rgb[offset + 2] = Math.round(83 + 150 * magnitude);
      } else {
        rgb[offset] = Math.round(34 + 200 * magnitude);
        rgb[offset + 1] = Math.round(114 - 62 * magnitude);
        rgb[offset + 2] = Math.round(83 - 65 * magnitude);
      }
    }
  }
  writeFileSync(resolve(outputDir, name), encodeRgbPng(width, rows.length, rgb));
}

function writeAlphaTimeline(name, rows) {
  const width = rows[0]?.length || 0;
  const scale = 4;
  const outputWidth = width * scale;
  const outputHeight = rows.length * scale;
  const rgb = new Uint8Array(outputWidth * outputHeight * 3);
  for (let frame = 0; frame < rows.length; frame += 1) {
    for (let x = 0; x < width; x += 1) {
      const color = heatColor(rows[frame][x], 255);
      for (let dy = 0; dy < scale; dy += 1) for (let dx = 0; dx < scale; dx += 1) {
        const offset = ((frame * scale + dy) * outputWidth + x * scale + dx) * 3;
        rgb[offset] = color[0]; rgb[offset + 1] = color[1]; rgb[offset + 2] = color[2];
      }
    }
  }
  writeFileSync(resolve(outputDir, name), encodeRgbPng(outputWidth, outputHeight, rgb));
}

function writeFootBottomEdgeMotion(name, rows) {
  const width = rows[0]?.length || 0;
  const scale = 4;
  const outputWidth = width * scale;
  const outputHeight = rows.length * scale;
  const rgb = new Uint8Array(outputWidth * outputHeight * 3);
  const baseline = new Int16Array(width).fill(-1);
  for (let x = 0; x < width; x += 1) {
    const observed = rows.map((row) => row[x]).filter((value) => value >= 0).sort((a, b) => a - b);
    if (observed.length) baseline[x] = observed[Math.floor(observed.length / 2)];
  }
  for (let frame = 0; frame < rows.length; frame += 1) {
    for (let x = 0; x < width; x += 1) {
      const y = rows[frame][x];
      const color = [16, 20, 25];
      if (y < 0 || baseline[x] < 0) {
        // Keep the missing edge dark.
      } else {
        const shift = y - baseline[x];
        const magnitude = Math.min(1, Math.abs(shift) / 4);
        if (!shift) color.splice(0, 3, 34, 114, 83);
        else if (shift < 0) color.splice(0, 3, Math.round(34 + 20 * magnitude), Math.round(114 - 70 * magnitude), Math.round(83 + 150 * magnitude));
        else color.splice(0, 3, Math.round(34 + 200 * magnitude), Math.round(114 - 62 * magnitude), Math.round(83 - 65 * magnitude));
      }
      for (let dy = 0; dy < scale; dy += 1) for (let dx = 0; dx < scale; dx += 1) {
        const offset = ((frame * scale + dy) * outputWidth + x * scale + dx) * 3;
        rgb[offset] = color[0]; rgb[offset + 1] = color[1]; rgb[offset + 2] = color[2];
      }
    }
  }
  writeFileSync(resolve(outputDir, name), encodeRgbPng(outputWidth, outputHeight, rgb));
}

function writeHeatmapStrip(name, values, maximum, scaleY = 12) {
  const width = values.length;
  const rgb = new Uint8Array(width * scaleY * 3);
  for (let x = 0; x < width; x += 1) {
    const color = heatColor(values[x], maximum);
    for (let y = 0; y < scaleY; y += 1) {
      const offset = (y * width + x) * 3;
      rgb[offset] = color[0]; rgb[offset + 1] = color[1]; rgb[offset + 2] = color[2];
    }
  }
  writeFileSync(resolve(outputDir, name), encodeRgbPng(width, scaleY, rgb));
}

function writeStaticSeedMask(name, sourceStats, minimumPresence) {
  const mask = new Uint8Array(sourceStats.width * sourceStats.height);
  const minimumFrames = Math.ceil(sourceStats.frames * minimumPresence);
  for (const region of hindLineLockRegions) {
    for (let y = region.y; y < region.y + region.height; y += 1) {
      for (let x = region.x; x < region.x + region.width; x += 1) {
        const pixel = y * sourceStats.width + x;
        if (sourceStats.seedCounts[pixel] >= minimumFrames) mask[pixel] = 1;
      }
    }
  }
  const crop = { x: 310, y: 790, width: 165, height: 24 };
  const rgb = new Uint8Array(crop.width * crop.height * 3);
  for (let y = 0; y < crop.height; y += 1) {
    for (let x = 0; x < crop.width; x += 1) {
      const sourceX = crop.x + x; const sourceY = crop.y + y;
      const pixel = sourceY * sourceStats.width + sourceX;
      const at = (y * crop.width + x) * 3;
      if (mask[pixel]) rgb.set([255, 255, 255], at);
      else {
        const presence = sourceStats.seedCounts[pixel] / sourceStats.frames;
        const color = heatColor(255 * presence, 255);
        rgb.set(color, at);
      }
    }
  }
  writeFileSync(resolve(outputDir, name), encodeRgbPng(crop.width, crop.height, rgb));
}

function writeHtml(report) {
  const imageCards = availableInputs.flatMap(({ id, label }) => [
    { title: `${label} · Alpha 帧间范围`, src: `${id}-alpha-range.png`, detail: "每个像素在整段动画中的最大 alpha - 最小 alpha。" },
    { title: `${label} · Alpha 标准差`, src: `${id}-alpha-std.png`, detail: "每像素 alpha 随时间的标准差。" },
    { title: `${label} · 轮廓种子翻转`, src: `${id}-seed-flips.png`, detail: "alpha > 250 二值种子在相邻帧间切换的次数。" },
  ]);
  const legCards = availableInputs.map(({ id, label }) => ({ title: `${label} · 后腿下缘 Alpha 波动`, src: `${id}-lower-legs-alpha-range.png`, detail: "放大区域 x=280–779、y=690–849；与上方全图使用相同色阶。" }));
  const legFlipCards = availableInputs.map(({ id, label }) => ({ title: `${label} · 后腿下缘轮廓翻转`, src: `${id}-lower-legs-seed-flips.png`, detail: "同一区域，统计 alpha > 250 种子在相邻帧间的变化。" }));
  const hindCards = availableInputs.map(({ id, label }) => ({ title: `${label} · 后侧下缘 ROI`, src: `${id}-hind-lower-alpha-range.png`, detail: "x=280–509、y=750–829；用于量化后侧两腿底缘。" }));
  const hindPresenceCards = availableInputs.map(({ id, label }) => ({ title: `${label} · 后侧底缘 alpha > 250 占比`, src: `${id}-hind-seed-presence.png`, detail: "每像素在整段动画中 alpha > 250 的帧占比；处理后视频还包含白边，不等于输入主体种子。" }));
  const hindEdgeCards = availableInputs.map(({ id, label }) => ({ title: `${label} · 后侧底缘位置偏移`, src: `${id}-hind-edge-motion.png`, detail: "横轴为 ROI 内 x，纵轴为帧；绿为该列中位位置，蓝/红分别表示向上/向下偏移。" }));
  const footCards = availableInputs.flatMap(({ id, label }) => hindFootLines.flatMap((line) => [
    { title: `${label} · ${line.label} Alpha 范围`, src: `${id}-${line.id}-alpha-range.png`, detail: "只显示用户指出的底缘窄条 ROI。" },
    { title: `${label} · ${line.label} Alpha 时间热图`, src: `${id}-${line.id}-alpha-timeline.png`, detail: "横轴为底缘 x，纵轴为帧；颜色表示该位置的 alpha。" },
    { title: `${label} · ${line.label} 轮廓翻转`, src: `${id}-${line.id}-seed-flips.png`, detail: "窄条内 alpha > 250 种子相邻帧翻转次数。" },
    { title: `${label} · ${line.label} 底缘偏移`, src: `${id}-${line.id}-edge-motion.png`, detail: "绿为中位位置，蓝/红表示上下偏移。" },
  ]));
  const seedCoverageCards = [50, 80, 95].map((presence) => ({
    title: `源动画 · 底线固定种子覆盖率 ${presence}%`,
    src: `source-hind-line-seed-coverage-p${presence}.png`,
    detail: "白色为会被固定的种子，彩色为该像素在原始动画中的 alpha>250 出现率。",
  }));
  const hindStatsRows = Object.entries(report.analyses).map(([id, data]) => `<tr><th scope="row">${report.labels[id]}</th><td>${data.hindLowerRoi.seedFlippingPixels.toLocaleString()}</td><td>${data.hindLowerRoi.stableWhiteBandChangedAlphaPercent.toFixed(2)}%</td><td>${data.hindLowerRoi.bottomEdgeChangedPercent.toFixed(2)}%</td><td>${data.hindLowerRoi.bottomEdgeMeanAbsoluteShift.toFixed(3)}px</td><td>${data.hindLowerRoi.bottomEdgeP95AbsoluteShift}px</td></tr>`).join("");
  const lineStatsRows = Object.entries(report.analyses).flatMap(([id, data]) => hindFootLines.map((line) => {
    const item = data.hindFootLines[line.id];
    return `<tr><th scope="row">${report.labels[id]} · ${line.label}</th><td>${item.seedFlippingPixels.toLocaleString()}</td><td>${item.changedAlphaSamplesPercent.toFixed(2)}%</td><td>${item.bottomEdgeChangedPercent.toFixed(2)}%</td><td>${item.bottomEdgeMeanAbsoluteShift.toFixed(3)}px</td><td>${item.bottomEdgeP95AbsoluteShift}px</td></tr>`;
  })).join("");
  const html = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>猎犬白边稳定性诊断</title>
<style>
:root{color-scheme:dark;font:14px/1.5 "Segoe UI","Microsoft YaHei",sans-serif;background:#171b1a;color:#edf1ee}*{box-sizing:border-box}body{margin:0;padding:20px}main{max-width:1280px;margin:auto}h1,h2,h3,p{margin:0}h1{font-size:20px}h2{font-size:16px;margin:26px 0 10px}h3{font-size:14px;font-weight:500;margin:0 0 6px}p,small{color:#b8c2bc}.metrics,.movies,.heatmaps{display:grid;gap:14px}.metrics{grid-template-columns:repeat(auto-fit,minmax(220px,1fr));margin-top:14px}.movies{grid-template-columns:repeat(auto-fit,minmax(240px,1fr))}.heatmaps{grid-template-columns:repeat(auto-fit,minmax(280px,1fr))}.metric,.plot{border-top:1px solid #46504b;padding-top:10px}.value{font-variant-numeric:tabular-nums;font-size:16px}video{display:block;width:100%;aspect-ratio:1;background:#101311;object-fit:contain}figure{margin:0}figcaption{padding:6px 0;color:#c9d1cc}img{display:block;width:100%;image-rendering:pixelated;background:#0f1211}canvas{width:100%;height:130px;display:block}button{font:inherit;color:inherit;background:#27352e;border:1px solid #59685f;border-radius:3px;min-height:36px;padding:6px 12px}button:focus-visible{outline:2px solid #c6f0d5;outline-offset:2px}.controls{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:12px 0}.controls input{flex:1;min-width:180px}#frame{width:90px}output{font-variant-numeric:tabular-nums}.legend{display:flex;align-items:center;gap:7px;color:#c1cbc4}.ramp{height:10px;flex:1;background:linear-gradient(90deg,#101830,#1978a0,#3abe82,#f4d246,#dc3e30)}@media(max-width:540px){body{padding:12px}.heatmaps{grid-template-columns:1fr}}
table{border-collapse:collapse;width:100%;margin-top:8px}th,td{padding:6px 8px;border-bottom:1px solid #46504b;text-align:left;white-space:nowrap}.table-scroll{overflow-x:auto}
</style><main>
<h1>猎犬 proto · idle 白边波动诊断</h1><p>固定解码器读取 alpha；互动对照与热图使用同一批 57 帧、1000×1000、60 fps。</p>
<div class="controls"><button id="play" type="button">播放</button><button id="reset" type="button">同步回到首帧</button><label for="frame">逐帧</label><input id="frame" type="range" min="0" max="56" value="0"><output id="frame-value">1 / 57</output></div>
<div class="movies">${availableInputs.map(({ id, label, path }) => `<figure><figcaption>${label}</figcaption><video data-id="${id}" muted playsinline loop preload="metadata" src="/${path.replaceAll("\\", "/")}"></video></figure>`).join("")}</div>
<h2>后侧底缘指标</h2><p>固定测量区域 x=280–509、y=750–829；热图共用统一色阶。</p><div class="table-scroll"><table><thead><tr><th>版本</th><th>alpha&gt;250 翻转像素</th><th>静止白边 Alpha 变化</th><th>底缘偏移样本</th><th>平均绝对位移</th><th>P95 位移</th></tr></thead><tbody>${hindStatsRows}</tbody></table></div>
<h2>两条底线窄条统计</h2><div class="table-scroll"><table><thead><tr><th>版本 · 底线</th><th>种子翻转像素</th><th>Alpha 变化样本</th><th>底缘偏移样本</th><th>平均绝对位移</th><th>P95 位移</th></tr></thead><tbody>${lineStatsRows}</tbody></table></div>
<h2>统计对照</h2><div class="metrics" id="metrics"></div><h2>Alpha 频段分布</h2><canvas id="histogram" aria-label="整段动画 alpha 频段像素计数柱状图"></canvas><div class="legend"><span>少</span><span class="ramp"></span><span>多</span></div>
<h2>后腿下缘 Alpha 范围</h2><p>先看静止轮廓的 alpha 是否仍在变化。</p><div class="heatmaps">${legCards.map(({ title, src, detail }) => `<figure class="plot"><h3>${title}</h3><img loading="lazy" src="${src}" alt="${title}"><small>${detail}</small></figure>`).join("")}</div><h2>后侧两腿底缘 ROI</h2><div class="heatmaps">${hindCards.map(({ title, src, detail }) => `<figure class="plot"><h3>${title}</h3><img loading="lazy" src="${src}" alt="${title}"><small>${detail}</small></figure>`).join("")}</div><h2>后腿下缘轮廓翻转</h2><div class="heatmaps">${legFlipCards.map(({ title, src, detail }) => `<figure class="plot"><h3>${title}</h3><img loading="lazy" src="${src}" alt="${title}"><small>${detail}</small></figure>`).join("")}</div><h2>整图逐像素热图</h2><p>颜色由蓝绿到黄红表示数值由低到高。轮廓翻转图的色阶上限为每像素 8 次。</p><div class="heatmaps">${imageCards.map(({ title, src, detail }) => `<figure class="plot"><h3>${title}</h3><img loading="lazy" src="${src}" alt="${title}"><small>${detail}</small></figure>`).join("")}</div>
<h2>后侧底缘种子出现率</h2><div class="heatmaps">${hindPresenceCards.map(({ title, src, detail }) => `<figure class="plot"><h3>${title}</h3><img loading="lazy" src="${src}" alt="${title}"><small>${detail}</small></figure>`).join("")}</div><h2>后侧底缘位置偏移</h2><div class="heatmaps">${hindEdgeCards.map(({ title, src, detail }) => `<figure class="plot"><h3>${title}</h3><img loading="lazy" src="${src}" alt="${title}"><small>${detail}</small></figure>`).join("")}</div>
<h2>两条脚底线专用热图</h2><div class="heatmaps">${footCards.map(({ title, src, detail }) => `<figure class="plot"><h3>${title}</h3><img loading="lazy" src="${src}" alt="${title}"><small>${detail}</small></figure>`).join("")}</div><h2>固定种子覆盖率对照</h2><div class="heatmaps">${seedCoverageCards.map(({ title, src, detail }) => `<figure class="plot"><h3>${title}</h3><img loading="lazy" src="${src}" alt="${title}"><small>${detail}</small></figure>`).join("")}</div>
</main><script>
const report=${JSON.stringify(report)};const videos=[...document.querySelectorAll("video")];const frame=document.querySelector("#frame");const frameValue=document.querySelector("#frame-value");const fps=report.fps;let playing=false;
function seekAll(seconds){for(const video of videos){const max=Number.isFinite(video.duration)?Math.max(0,video.duration-.015):seconds;video.currentTime=Math.min(seconds,max)}}
function showFrame(value){frameValue.value=String(Number(value)+1)+" / "+report.frames;seekAll(Number(value)/fps)}
Promise.all(videos.map(video=>video.readyState>=1?Promise.resolve():new Promise(resolve=>video.addEventListener("loadedmetadata",resolve,{once:true})))).then(()=>showFrame(0));
frame.addEventListener("input",()=>{videos.forEach(video=>video.pause());playing=false;document.querySelector("#play").textContent="播放";showFrame(frame.value)});
document.querySelector("#play").addEventListener("click",async()=>{if(playing){videos.forEach(video=>video.pause());playing=false;document.querySelector("#play").textContent="播放";return}await Promise.all(videos.map(video=>video.play()));playing=true;document.querySelector("#play").textContent="暂停";requestAnimationFrame(function sync(){if(!playing)return;const master=videos[0].currentTime;frame.value=Math.min(report.frames-1,Math.floor(master*fps));frameValue.value=String(Number(frame.value)+1)+" / "+report.frames;for(const video of videos.slice(1)){const drift=video.currentTime-master;if(Math.abs(drift)>.08)video.currentTime=master;else video.playbackRate=Math.max(.96,Math.min(1.04,1-drift*.2))}requestAnimationFrame(sync)})});
document.querySelector("#reset").addEventListener("click",()=>{videos.forEach(video=>video.pause());playing=false;document.querySelector("#play").textContent="播放";showFrame(0)});
const metricRoot=document.querySelector("#metrics");for(const [id,data]of Object.entries(report.analyses)){const item=document.createElement("div");item.className="metric";item.innerHTML="<h3>"+report.labels[id]+"</h3><div>相邻帧 alpha 平均绝对差 <span class=value>"+data.meanAdjacentAlphaAbsDelta.toFixed(3)+"</span></div><div>alpha > 250 种子翻转像素 <span class=value>"+data.seedFlippingPixels.toLocaleString()+"</span></div><div>静止白边区 alpha 变化 <span class=value>"+data.stableWhiteBandChangedAlphaPercent.toFixed(2)+"%</span></div><div>后侧底缘轮廓翻转像素 <span class=value>"+data.hindLowerRoi.seedFlippingPixels.toLocaleString()+"</span></div><div>后侧底缘静止白边 alpha 变化 <span class=value>"+data.hindLowerRoi.stableWhiteBandChangedAlphaPercent.toFixed(2)+"%</span></div><div>静止白边区 RGB 平均帧差 <span class=value>"+data.stableWhiteBandMeanRgbDelta.toFixed(3)+"</span></div>";metricRoot.append(item)}
const canvas=document.querySelector("#histogram"),ctx=canvas.getContext("2d");function drawHistogram(){const w=canvas.clientWidth,dpr=devicePixelRatio||1;canvas.width=w*dpr;canvas.height=130*dpr;ctx.scale(dpr,dpr);const h=108,left=48,right=w-6,bottom=114,max=Math.max(...Object.values(report.analyses).map(x=>x.alphaBins.reduce((sum,value)=>sum+value,0)));ctx.clearRect(0,0,w,130);ctx.fillStyle="#aebbb3";ctx.font="12px Segoe UI";ctx.fillText("帧像素",5,14);const colors=["#65716b","#2482a6","#e4bd4d","#e6634c"];const labels=["0","1–225","226–250","251–255"];const ids=Object.keys(report.analyses),slot=(right-left)/ids.length;ids.forEach((id,index)=>{const x=left+index*slot+8;let y=bottom;report.analyses[id].alphaBins.forEach((count,bin)=>{const barH=max?count/max*h:0;y-=barH;ctx.fillStyle=colors[bin];ctx.fillRect(x,y,Math.max(12,slot-16),barH)});ctx.fillStyle="#c8d1cb";ctx.fillText(report.labels[id],x,bottom+14)});let legendX=left;labels.forEach((label,index)=>{ctx.fillStyle=colors[index];ctx.fillRect(legendX,bottom+22,10,10);ctx.fillStyle="#c8d1cb";ctx.fillText(label,legendX+14,bottom+31);legendX+=72})}drawHistogram();new ResizeObserver(drawHistogram).observe(canvas);
</script></html>`;
  writeFileSync(resolve(outputDir, "index.html"), html);
}

async function analyze(id, label, relativePath, codec, staticBand = null) {
  const path = resolve(projectRoot, relativePath);
  const info = runProbe(path);
  const stats = newStats(info.width, info.height);
  stats.stableBand = staticBand;
  for await (const frame of rawFrames(path, codec, info.width * info.height * 4)) consumeFrame(stats, frame);
  stats.previousRgba = null;
  const summary = summarize(stats);
  const maxRange = 64;
  const maxStd = 64;
  writeHeatmap(`${id}-alpha-range.png`, summary._maps.alphaRange, info.width, info.height, Math.max(1, maxRange));
  writeHeatmap(`${id}-alpha-std.png`, summary._maps.alphaStd, info.width, info.height, maxStd);
  writeHeatmap(`${id}-seed-flips.png`, stats.seedFlips, info.width, info.height, 8);
  writeHeatmap(`${id}-lower-legs-alpha-range.png`, summary._maps.alphaRange, info.width, info.height, Math.max(1, maxRange), { x: 280, y: 690, width: 500, height: 160 });
  writeHeatmap(`${id}-lower-legs-seed-flips.png`, stats.seedFlips, info.width, info.height, 8, { x: 280, y: 690, width: 500, height: 160 });
  writeHeatmap(`${id}-hind-lower-alpha-range.png`, summary._maps.alphaRange, info.width, info.height, Math.max(1, maxRange), { x: 280, y: 750, width: 230, height: 80 });
  writeHeatmap(`${id}-hind-seed-presence.png`, stats.seedCounts.map((count) => 100 * count / stats.frames), info.width, info.height, 100, { x: hindLowerBounds.x0, y: hindLowerBounds.y0, width: hindLowerBounds.x1 - hindLowerBounds.x0, height: hindLowerBounds.y1 - hindLowerBounds.y0 });
  writeBottomEdgeMotion(`${id}-hind-edge-motion.png`, stats.hindBottomEdgeRows);
  for (const line of hindFootLines) {
    const crop = { x: line.x0, y: line.y0, width: line.x1 - line.x0, height: line.y1 - line.y0 };
    writeHeatmapStrip(`${id}-${line.id}-alpha-range.png`, Array.from({ length: crop.width }, (_, column) => summary._maps.alphaRange[line.y0 * info.width + line.x0 + column]), Math.max(1, maxRange));
    writeHeatmapStrip(`${id}-${line.id}-seed-flips.png`, Array.from({ length: crop.width }, (_, column) => stats.seedFlips[line.y0 * info.width + line.x0 + column]), 8);
    writeHeatmapStrip(`${id}-${line.id}-seed-presence.png`, Array.from({ length: crop.width }, (_, column) => 100 * stats.seedCounts[line.y0 * info.width + line.x0 + column] / stats.frames), 100);
    writeAlphaTimeline(`${id}-${line.id}-alpha-timeline.png`, stats.hindFootAlphaRows[line.id]);
    writeFootBottomEdgeMotion(`${id}-${line.id}-edge-motion.png`, stats.hindFootBottomEdgeRows[line.id]);
  }
  delete summary._maps;
  return { summary, stats, fps: info.fps };
}

async function main() {
  mkdirSync(outputDir, { recursive: true });
  const staticControlOutput = resolve(projectRoot, "outputs/task227-alpha-stability/proto-idle-static-region-control-lossless.webm");
  const staticOutput = resolve(projectRoot, "outputs/task227-alpha-stability/proto-idle-static-hind-lock-lossless.webm");
  await processAsset(resolve(projectRoot, inputs[0].path), staticControlOutput, {
    radius: 10,
    alphaCutoff: 225,
    temporalMode: "endpoint-consensus",
    lossless: true,
  });
  await processAsset(resolve(projectRoot, inputs[0].path), staticOutput, {
    radius: 10,
    alphaCutoff: 225,
    temporalMode: "endpoint-consensus",
    staticSeedRegion: { x: hindLowerBounds.x0, y: hindLowerBounds.y0, width: hindLowerBounds.x1 - hindLowerBounds.x0, height: hindLowerBounds.y1 - hindLowerBounds.y0, minimumPresence: 0.95 },
    lossless: true,
  });
  for (const [suffix, minimumPresence] of [["p50", 0.5], ["p80", 0.8], ["p95", 0.95]]) {
    await processAsset(resolve(projectRoot, inputs[0].path), resolve(projectRoot, `outputs/task227-alpha-stability/proto-idle-static-hind-line-${suffix}-lossless.webm`), {
      radius: 10,
      alphaCutoff: 225,
      temporalMode: "endpoint-consensus",
      staticSeedRegions: hindLineLockRegions.map((region) => ({ ...region, minimumPresence })),
      lossless: true,
    });
  }
  await processAsset(resolve(projectRoot, inputs[0].path), resolve(projectRoot, "outputs/task227-alpha-stability/proto-idle-static-hind-line-raster-p50-lossless.webm"), {
    radius: 10,
    alphaCutoff: 225,
    temporalMode: "endpoint-consensus",
    staticSeedRegions: hindLineRasterLockRegions.map((region) => ({ ...region, minimumPresence: 0.5 })),
    lossless: true,
  });
  availableInputs = inputs.filter(({ path }) => existsSync(resolve(projectRoot, path)));
  const source = await analyze("source", "源动画", inputs[0].path, inputs[0].codec);
  const { width, height, frames } = source.summary;
  const stableCore = new Uint8Array(width * height);
  for (let pixel = 0; pixel < stableCore.length; pixel += 1) stableCore[pixel] = source.stats.seedCounts[pixel] >= frames - 1 ? 1 : 0;
  const distance = distanceTransformSquared(stableCore, width, height);
  const stableBand = new Uint8Array(width * height);
  for (let pixel = 0; pixel < stableBand.length; pixel += 1) stableBand[pixel] = distance[pixel] > 0 && distance[pixel] <= 13 * 13 && source.stats.maxAlpha[pixel] <= 225 ? 1 : 0;
  const sourceWithBand = await analyze("source", "源动画", inputs[0].path, inputs[0].codec, stableBand);
  writeStaticSeedMask("source-hind-line-seed-coverage-p50.png", source.stats, 0.5);
  writeStaticSeedMask("source-hind-line-seed-coverage-p80.png", source.stats, 0.8);
  writeStaticSeedMask("source-hind-line-seed-coverage-p95.png", source.stats, 0.95);
  const analyses = { source: sourceWithBand.summary };
  for (const input of availableInputs.slice(1)) {
    const result = await analyze(input.id, input.label, input.path, input.codec, stableBand);
    analyses[input.id] = result.summary;
  }
  const report = { fps: source.fps, frames, width, height, labels: Object.fromEntries(availableInputs.map(({ id, label }) => [id, label])), analyses };
  writeFileSync(resolve(outputDir, "statistics.json"), JSON.stringify(report, null, 2));
  writeHtml(report);
  console.log(JSON.stringify({ outputDir, fps: source.fps, frames, width, height, analyses: Object.fromEntries(Object.entries(analyses).map(([id, value]) => [id, {
    alphaBins: value.alphaBins,
    cutoffTail226to250: value.alphaThresholdCounts.cutoffTail226to250,
    meanAdjacentAlphaAbsDelta: value.meanAdjacentAlphaAbsDelta,
    seedFlippingPixels: value.seedFlippingPixels,
    stableWhiteBandPixels: value.stableWhiteBandPixels,
    stableWhiteBandChangedAlphaPercent: value.stableWhiteBandChangedAlphaPercent,
    stableWhiteBandMeanRgbDelta: value.stableWhiteBandMeanRgbDelta,
    hindLowerRoi: value.hindLowerRoi,
  }])) }, null, 2));
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
