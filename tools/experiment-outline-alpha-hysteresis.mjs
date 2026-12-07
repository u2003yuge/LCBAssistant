#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, relative, resolve, sep } from "node:path";
import { PNG } from "pngjs";
import { alphaHysteresisMaskFromRgba, opaqueMaskFromRgba, endpointConsensusMask } from "./outline-distance.mjs";
import { processAsset } from "./process-asset-outline.mjs";

const projectRoot = resolve(import.meta.dirname, "..");
const outputDir = resolve(process.argv[2] || resolve(projectRoot, "outputs/task228-alpha-hysteresis"));
const sourcePath = process.argv[3] ? resolve(projectRoot, process.argv[3]) : resolve(projectRoot, "assets/enemies/proto/idle.webm");
const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
const ffprobe = process.env.FFPROBE_PATH || "ffprobe";
const weakThreshold = 225;
const strongThreshold = 250;

function probe(file) {
  const result = spawnSync(ffprobe, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name,width,height,avg_frame_rate,r_frame_rate", "-of", "json", file], { encoding: "utf8", windowsHide: true });
  if (result.status !== 0) throw new Error(result.stderr || `无法读取视频信息: ${file}`);
  const stream = JSON.parse(result.stdout).streams?.[0];
  if (!stream) throw new Error(`视频流不存在: ${file}`);
  const parseRate = (rate) => {
    const [numerator, denominator = 1] = String(rate || "").split("/").map(Number);
    const value = numerator / denominator;
    return Number.isFinite(value) && value > 0 ? value : 0;
  };
  return { width: stream.width, height: stream.height, fps: parseRate(stream.avg_frame_rate) || parseRate(stream.r_frame_rate) || 30, codec: stream.codec_name };
}

async function* rawFrames(file, codec, frameSize) {
  const decoder = codec.includes("vp9") ? "libvpx-vp9" : "libvpx";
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
  if (exitCode !== 0) throw new Error(stderr || `视频解码失败: ${file}`);
  if (pending.length) throw new Error(`解码帧长度异常: ${pending.length}/${frameSize}`);
}

function colorFor(value, maximum) {
  const t = Math.max(0, Math.min(1, value / Math.max(1, maximum)));
  const stops = [[12, 28, 62], [23, 130, 169], [82, 194, 132], [242, 204, 73], [210, 54, 43]];
  const position = t * (stops.length - 1);
  const index = Math.min(stops.length - 2, Math.floor(position));
  const amount = position - index;
  return stops[index].map((channel, i) => Math.round(channel + (stops[index + 1][i] - channel) * amount));
}

function writeHeatmap(name, values, width, height, maximum) {
  const image = new PNG({ width, height });
  for (let pixel = 0; pixel < values.length; pixel += 1) {
    const [red, green, blue] = colorFor(values[pixel], maximum);
    const offset = pixel * 4;
    image.data[offset] = red;
    image.data[offset + 1] = green;
    image.data[offset + 2] = blue;
    image.data[offset + 3] = 255;
  }
  writeFileSync(resolve(outputDir, name), PNG.sync.write(image));
}

function countMaskFlips(previous, current, events, pixels) {
  if (!previous) return;
  for (let pixel = 0; pixel < current.length; pixel += 1) {
    if (previous[pixel] === current[pixel]) continue;
    events[pixel] += 1;
    pixels.count += 1;
  }
}

function localChangeSupport(sourceChanges, candidateChanges, width, height) {
  let sourceSupported = 0;
  let candidateSupported = 0;
  let sourceCount = 0;
  let candidateCount = 0;
  for (let pixel = 0; pixel < sourceChanges.length; pixel += 1) {
    if (sourceChanges[pixel]) {
      sourceCount += 1;
      const x = pixel % width; const y = Math.floor(pixel / width);
      let found = false;
      for (let dy = -1; dy <= 1 && !found; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
        const nx = x + dx; const ny = y + dy;
        if (nx >= 0 && nx < width && ny >= 0 && ny < height && candidateChanges[ny * width + nx]) { found = true; break; }
      }
      if (found) sourceSupported += 1;
    }
    if (candidateChanges[pixel]) {
      candidateCount += 1;
      const x = pixel % width; const y = Math.floor(pixel / width);
      let found = false;
      for (let dy = -1; dy <= 1 && !found; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
        const nx = x + dx; const ny = y + dy;
        if (nx >= 0 && nx < width && ny >= 0 && ny < height && sourceChanges[ny * width + nx]) { found = true; break; }
      }
      if (found) candidateSupported += 1;
    }
  }
  return {
    sourceChangeSupportPercent: sourceCount ? 100 * sourceSupported / sourceCount : 100,
    candidateChangeSupportPercent: candidateCount ? 100 * candidateSupported / candidateCount : 100,
    sourceChangedPixelsPerPair: sourceCount,
    candidateChangedPixelsPerPair: candidateCount,
  };
}

function dilateChangesSquare(changed, width, height, radius) {
  const horizontal = new Uint8Array(changed.length);
  const expanded = new Uint8Array(changed.length);
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    let hits = 0;
    for (let x = 0; x <= Math.min(radius, width - 1); x += 1) hits += changed[row + x];
    for (let x = 0; x < width; x += 1) {
      if (x > 0) {
        const add = x + radius;
        const remove = x - radius - 1;
        if (add < width) hits += changed[row + add];
        if (remove >= 0) hits -= changed[row + remove];
      }
      horizontal[row + x] = hits ? 1 : 0;
    }
  }
  for (let x = 0; x < width; x += 1) {
    let hits = 0;
    for (let y = 0; y <= Math.min(radius, height - 1); y += 1) hits += horizontal[y * width + x];
    for (let y = 0; y < height; y += 1) {
      if (y > 0) {
        const add = y + radius;
        const remove = y - radius - 1;
        if (add < height) hits += horizontal[add * width + x];
        if (remove >= 0) hits -= horizontal[remove * width + x];
      }
      expanded[y * width + x] = hits ? 1 : 0;
    }
  }
  return expanded;
}

async function analyzeSource(info) {
  const size = info.width * info.height;
  const hardFlips = new Uint16Array(size);
  const hysteresisFlips = new Uint16Array(size);
  const thresholdPresence = new Uint16Array(size);
  const promotedPresence = new Uint16Array(size);
  const cutoffCrossings = new Uint16Array(size);
  const hardEvents = { count: 0 };
  const hysteresisEvents = { count: 0 };
  const hardMasks = [];
  const hysteresisMasks = [];
  const alphaBins = [0, 0, 0, 0];
  let frames = 0;
  let promotedWeakPixels = 0;
  let previousHard = null;
  let previousHysteresis = null;
  const previousAlpha = new Uint8Array(size);
  let strongAlphaTransitionCount = 0;
  let strongAlphaTransitionSupported = 0;
  let hysteresisChangeSupportedByStrongAlpha = 0;
  let hysteresisChangesNearStrongAlpha = 0;
  let cutoffCrossingEvents = 0;
  for await (const rgba of rawFrames(sourcePath, info.codec, size * 4)) {
    const hard = opaqueMaskFromRgba(rgba, info.width, info.height, strongThreshold);
    const hysteresis = alphaHysteresisMaskFromRgba(rgba, info.width, info.height, { lowThreshold: weakThreshold, highThreshold: strongThreshold });
    const strongAlphaTransitions = frames ? new Uint8Array(size) : null;
    const hysteresisChanges = previousHysteresis ? new Uint8Array(size) : null;
    for (let pixel = 0, alphaOffset = 3; pixel < size; pixel += 1, alphaOffset += 4) {
      const alpha = rgba[alphaOffset];
      if (alpha === 0) alphaBins[0] += 1;
      else if (alpha <= weakThreshold) alphaBins[1] += 1;
      else if (alpha <= strongThreshold) { alphaBins[2] += 1; thresholdPresence[pixel] += 1; }
      else alphaBins[3] += 1;
      if (hysteresis[pixel] && !hard[pixel]) {
        promotedWeakPixels += 1;
        promotedPresence[pixel] += 1;
      }
      if (strongAlphaTransitions && ((previousAlpha[pixel] > strongThreshold && alpha <= weakThreshold)
        || (alpha > strongThreshold && previousAlpha[pixel] <= weakThreshold))) strongAlphaTransitions[pixel] = 1;
      if (frames && (previousAlpha[pixel] > weakThreshold) !== (alpha > weakThreshold)) {
        cutoffCrossings[pixel] += 1;
        cutoffCrossingEvents += 1;
      }
      if (hysteresisChanges) hysteresisChanges[pixel] = previousHysteresis[pixel] !== hysteresis[pixel] ? 1 : 0;
      previousAlpha[pixel] = alpha;
    }
    if (strongAlphaTransitions) {
      const support = localChangeSupport(strongAlphaTransitions, hysteresisChanges, info.width, info.height);
      strongAlphaTransitionCount += support.sourceChangedPixelsPerPair;
      strongAlphaTransitionSupported += support.sourceChangeSupportPercent * support.sourceChangedPixelsPerPair;
      hysteresisChangeSupportedByStrongAlpha += support.candidateChangeSupportPercent * support.candidateChangedPixelsPerPair;
      hysteresisChangesNearStrongAlpha += support.candidateChangedPixelsPerPair;
    }
    countMaskFlips(previousHard, hard, hardFlips, hardEvents);
    countMaskFlips(previousHysteresis, hysteresis, hysteresisFlips, hysteresisEvents);
    previousHard = hard;
    previousHysteresis = hysteresis;
    hardMasks.push(hard);
    hysteresisMasks.push(hysteresis);
    frames += 1;
  }
  const endpointFlips = new Uint16Array(size);
  const endpointEvents = { count: 0 };
  let previousEndpoint = null;
  for (let frame = 0; frame < frames; frame += 1) {
    const current = hysteresisMasks[frame];
    const before = hysteresisMasks[Math.max(0, frame - 1)];
    const after = hysteresisMasks[Math.min(frames - 1, frame + 1)];
    const stabilized = endpointConsensusMask(before, current, after);
    countMaskFlips(previousEndpoint, stabilized, endpointFlips, endpointEvents);
    previousEndpoint = stabilized;
  }
  const motion = { hysteresis: { sourceChangeSupportTotal: 0, candidateChangeSupportTotal: 0, sourceChangedPixels: 0, candidateChangedPixels: 0 }, endpoint: { sourceChangeSupportTotal: 0, candidateChangeSupportTotal: 0, sourceChangedPixels: 0, candidateChangedPixels: 0 } };
  let previousStabilized = null;
  for (let frame = 0; frame < frames; frame += 1) {
    const stabilized = endpointConsensusMask(
      hysteresisMasks[Math.max(0, frame - 1)],
      hysteresisMasks[frame],
      hysteresisMasks[Math.min(frames - 1, frame + 1)],
    );
    if (frame === 0) { previousStabilized = stabilized; continue; }
    const hardChanged = new Uint8Array(size);
    const hysteresisChanged = new Uint8Array(size);
    const endpointChanged = new Uint8Array(size);
    for (let pixel = 0; pixel < size; pixel += 1) {
      hardChanged[pixel] = hardMasks[frame - 1][pixel] !== hardMasks[frame][pixel] ? 1 : 0;
      hysteresisChanged[pixel] = hysteresisMasks[frame - 1][pixel] !== hysteresisMasks[frame][pixel] ? 1 : 0;
      endpointChanged[pixel] = previousStabilized[pixel] !== stabilized[pixel] ? 1 : 0;
    }
    for (const [name, changed] of [["hysteresis", hysteresisChanged], ["endpoint", endpointChanged]]) {
      const support = localChangeSupport(hardChanged, changed, info.width, info.height);
      motion[name].sourceChangeSupportTotal += support.sourceChangeSupportPercent * support.sourceChangedPixelsPerPair;
      motion[name].candidateChangeSupportTotal += support.candidateChangeSupportPercent * support.candidateChangedPixelsPerPair;
      motion[name].sourceChangedPixels += support.sourceChangedPixelsPerPair;
      motion[name].candidateChangedPixels += support.candidateChangedPixelsPerPair;
    }
    previousStabilized = stabilized;
  }
  const heatMax = Math.max(1, frames - 1);
  writeHeatmap("hard-threshold-flips.png", hardFlips, info.width, info.height, heatMax);
  writeHeatmap("hysteresis-seed-flips.png", hysteresisFlips, info.width, info.height, heatMax);
  writeHeatmap("endpoint-consensus-flips.png", endpointFlips, info.width, info.height, heatMax);
  writeHeatmap("alpha-cutoff-crossings.png", cutoffCrossings, info.width, info.height, heatMax);
  writeHeatmap("near-threshold-alpha-occupancy.png", thresholdPresence, info.width, info.height, frames);
  writeHeatmap("hysteresis-promoted-alpha.png", promotedPresence, info.width, info.height, frames);
  const motionSummary = Object.fromEntries(Object.entries(motion).map(([name, value]) => [name, {
    sourceChangeSupportPercent: value.sourceChangedPixels ? value.sourceChangeSupportTotal / value.sourceChangedPixels : 100,
    candidateChangeSupportPercent: value.candidateChangedPixels ? value.candidateChangeSupportTotal / value.candidateChangedPixels : 100,
    sourceChangedPixelsPerPair: value.sourceChangedPixels / Math.max(1, frames - 1),
    candidateChangedPixelsPerPair: value.candidateChangedPixels / Math.max(1, frames - 1),
  }]));
  return {
    frames,
    width: info.width,
    height: info.height,
    fps: info.fps,
    alphaBins: alphaBins.map((value) => value / frames),
    hardThreshold: { flippingPixels: hardFlips.reduce((sum, value) => sum + (value > 0 ? 1 : 0), 0), flipEvents: hardEvents.count },
    hysteresis: { flippingPixels: hysteresisFlips.reduce((sum, value) => sum + (value > 0 ? 1 : 0), 0), flipEvents: hysteresisEvents.count, weakPixelsAddedPerFrame: promotedWeakPixels / frames },
    endpointConsensus: { flippingPixels: endpointFlips.reduce((sum, value) => sum + (value > 0 ? 1 : 0), 0), flipEvents: endpointEvents.count },
    alphaCutoffCrossings: { flippingPixels: cutoffCrossings.reduce((sum, value) => sum + (value > 0 ? 1 : 0), 0), flipEvents: cutoffCrossingEvents },
    hardThresholdChangeAgreement: motionSummary,
    motionPreservation: {
      sourceTransitionCount: strongAlphaTransitionCount,
      strongOpaqueTransitionRetainedWithin1pxPercent: strongAlphaTransitionCount ? strongAlphaTransitionSupported / strongAlphaTransitionCount : 100,
      candidateChangesNearStrongTransitionPercent: hysteresisChangesNearStrongAlpha ? hysteresisChangeSupportedByStrongAlpha / hysteresisChangesNearStrongAlpha : 100,
    },
  };
}

async function analyzeOutput(id, file, codec, info) {
  const size = info.width * info.height;
  const previousSourceAlpha = new Uint8Array(size);
  const previousOutputAlpha = new Uint8Array(size);
  const previousOutputRgb = new Uint8Array(size * 3);
  const alphaMin = new Uint8Array(size).fill(255);
  const alphaMax = new Uint8Array(size);
  const stableOutputChanges = new Uint16Array(size);
  const stableCompositeChanges = new Uint16Array(size);
  const stableOutlineChanges = new Uint16Array(size);
  let frames = 0;
  let stableSamples = 0;
  let stableChangedSamples = 0;
  let stableAlphaDelta = 0;
  let stableCompositeSamples = 0;
  let stableCompositeChangedSamples = 0;
  let stableCompositeDelta = 0;
  let stableOutlineSamples = 0;
  let stableOutlineChangedSamples = 0;
  let stableOutlineDelta = 0;
  let nearCutoffSamples = 0;
  let nearCutoffChangedSamples = 0;
  let nearCutoffAlphaDelta = 0;
  const sourceIterator = rawFrames(sourcePath, info.codec, size * 4)[Symbol.asyncIterator]();
  const outputIterator = rawFrames(file, codec, size * 4)[Symbol.asyncIterator]();
  while (true) {
    const [sourceResult, outputResult] = await Promise.all([sourceIterator.next(), outputIterator.next()]);
    if (sourceResult.done !== outputResult.done) throw new Error(`源动画与描边输出帧数不一致: ${sourcePath} / ${file}`);
    if (sourceResult.done) break;
    const sourceRgba = sourceResult.value;
    const rgba = outputResult.value;
    const sourceChanges = new Uint8Array(size);
    if (frames) {
      for (let pixel = 0, offset = 3; pixel < size; pixel += 1, offset += 4) {
        sourceChanges[pixel] = Math.abs(sourceRgba[offset] - previousSourceAlpha[pixel]) > 2 ? 1 : 0;
      }
    }
    const unstableNeighborhoods = frames ? dilateChangesSquare(sourceChanges, info.width, info.height, 12) : null;
    for (let pixel = 0, offset = 3; pixel < size; pixel += 1, offset += 4) {
      const alpha = rgba[offset];
      alphaMin[pixel] = Math.min(alphaMin[pixel], alpha);
      alphaMax[pixel] = Math.max(alphaMax[pixel], alpha);
      const sourceAlpha = sourceRgba[offset];
      if (frames && !unstableNeighborhoods[pixel] && (alpha > 0 || previousOutputAlpha[pixel] > 0)) {
        const delta = Math.abs(alpha - previousOutputAlpha[pixel]);
        stableAlphaDelta += delta;
        stableSamples += 1;
        if (delta) {
          stableChangedSamples += 1;
          stableOutputChanges[pixel] += 1;
        }
        let compositeDelta = 0;
        for (let channel = 0; channel < 3; channel += 1) {
          const previousDisplay = (previousOutputRgb[pixel * 3 + channel] * previousOutputAlpha[pixel] + 32 * (255 - previousOutputAlpha[pixel])) / 255;
          const currentDisplay = (rgba[offset + channel] * alpha + 32 * (255 - alpha)) / 255;
          compositeDelta += Math.abs(currentDisplay - previousDisplay) / 3;
        }
        stableCompositeDelta += compositeDelta;
        stableCompositeSamples += 1;
        if (compositeDelta > 0.5) {
          stableCompositeChangedSamples += 1;
          stableCompositeChanges[pixel] += 1;
        }
        const currentWhite = sourceAlpha <= weakThreshold + 16
          && Math.min(rgba[offset], rgba[offset + 1], rgba[offset + 2]) >= 235
          && Math.max(rgba[offset], rgba[offset + 1], rgba[offset + 2]) - Math.min(rgba[offset], rgba[offset + 1], rgba[offset + 2]) <= 8;
        const previousWhite = previousSourceAlpha[pixel] <= weakThreshold + 16
          && Math.min(previousOutputRgb[pixel * 3], previousOutputRgb[pixel * 3 + 1], previousOutputRgb[pixel * 3 + 2]) >= 235
          && Math.max(previousOutputRgb[pixel * 3], previousOutputRgb[pixel * 3 + 1], previousOutputRgb[pixel * 3 + 2]) - Math.min(previousOutputRgb[pixel * 3], previousOutputRgb[pixel * 3 + 1], previousOutputRgb[pixel * 3 + 2]) <= 8;
        if (currentWhite || previousWhite) {
          stableOutlineSamples += 1;
          stableOutlineDelta += compositeDelta;
          if (compositeDelta > 0.5) {
            stableOutlineChangedSamples += 1;
            stableOutlineChanges[pixel] += 1;
          }
        }
      }
      const cutoffBand = 16;
      if (frames && !unstableNeighborhoods[pixel]
        && sourceAlpha >= weakThreshold - cutoffBand && sourceAlpha <= weakThreshold + cutoffBand
        && previousSourceAlpha[pixel] >= weakThreshold - cutoffBand && previousSourceAlpha[pixel] <= weakThreshold + cutoffBand) {
        const delta = Math.abs(alpha - previousOutputAlpha[pixel]);
        nearCutoffAlphaDelta += delta;
        nearCutoffSamples += 1;
        if (delta) nearCutoffChangedSamples += 1;
      }
      previousSourceAlpha[pixel] = sourceAlpha;
      previousOutputAlpha[pixel] = alpha;
      previousOutputRgb[pixel * 3] = rgba[offset];
      previousOutputRgb[pixel * 3 + 1] = rgba[offset + 1];
      previousOutputRgb[pixel * 3 + 2] = rgba[offset + 2];
    }
    frames += 1;
  }
  let rangeSum = 0;
  let rangePixels = 0;
  const range = new Uint8Array(size);
  for (let pixel = 0; pixel < size; pixel += 1) {
    const value = alphaMax[pixel] - alphaMin[pixel];
    range[pixel] = value;
    rangeSum += value;
    rangePixels += value > 0 ? 1 : 0;
  }
  writeHeatmap(`${id}-static-alpha-changes.png`, stableOutputChanges, info.width, info.height, Math.max(1, frames - 1));
  writeHeatmap(`${id}-static-composite-changes.png`, stableCompositeChanges, info.width, info.height, Math.max(1, frames - 1));
  writeHeatmap(`${id}-static-outline-changes.png`, stableOutlineChanges, info.width, info.height, Math.max(1, frames - 1));
  return {
    frames,
    alphaRangeMean: rangeSum / size,
    alphaChangingPixels: rangePixels,
    locallyStaticAlphaChangedPercent: stableSamples ? 100 * stableChangedSamples / stableSamples : 0,
    locallyStaticMeanAdjacentAlphaDelta: stableSamples ? stableAlphaDelta / stableSamples : 0,
    locallyStaticPixelSamples: stableSamples,
    locallyStaticCompositeChangedPercent: stableCompositeSamples ? 100 * stableCompositeChangedSamples / stableCompositeSamples : 0,
    locallyStaticMeanCompositeDelta: stableCompositeSamples ? stableCompositeDelta / stableCompositeSamples : 0,
    locallyStaticOutlineChangedPercent: stableOutlineSamples ? 100 * stableOutlineChangedSamples / stableOutlineSamples : 0,
    locallyStaticMeanOutlineCompositeDelta: stableOutlineSamples ? stableOutlineDelta / stableOutlineSamples : 0,
    nearCutoffStaticAlphaChangedPercent: nearCutoffSamples ? 100 * nearCutoffChangedSamples / nearCutoffSamples : 0,
    nearCutoffStaticMeanAdjacentAlphaDelta: nearCutoffSamples ? nearCutoffAlphaDelta / nearCutoffSamples : 0,
    nearCutoffStaticPixelSamples: nearCutoffSamples,
    range,
  };
}

function pathForHtml(file) {
  return relative(outputDir, file).split(sep).join("/");
}

function writeHtml(report, variants) {
  const cards = variants.map(({ id, label, path }) => `<figure><figcaption>${label}</figcaption><video id="video-${id}" src="${pathForHtml(path)}" muted playsinline loop preload="metadata"></video></figure>`).join("");
  const metrics = variants.map(({ id, label }) => {
    const data = report.outputMetrics[id];
    return `<tr><th scope="row">${label}</th><td>${data.alphaChangingPixels.toLocaleString()}</td><td>${data.alphaRangeMean.toFixed(2)}</td><td>${data.locallyStaticAlphaChangedPercent.toFixed(3)}%</td><td>${data.locallyStaticMeanAdjacentAlphaDelta.toFixed(4)}</td><td>${data.locallyStaticOutlineChangedPercent.toFixed(3)}%</td><td>${data.locallyStaticMeanOutlineCompositeDelta.toFixed(4)}</td><td>${data.nearCutoffStaticAlphaChangedPercent.toFixed(2)}%</td><td>${data.nearCutoffStaticMeanAdjacentAlphaDelta.toFixed(3)}</td></tr>`;
  }).join("");
  const compositeHeatmaps = variants.map(({ id, label }) => `<figure><figcaption>${label} · 局部静止白边变化</figcaption><img src="${id}-static-outline-changes.png" alt="${label}的全图静止白边变化热图"></figure>`).join("");
  const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Alpha 滞回轮廓稳定性对照</title><style>
:root{color-scheme:dark;font:14px/1.5 "Segoe UI","Microsoft YaHei",sans-serif;background:#171b1a;color:#edf1ee}*{box-sizing:border-box}body{margin:0;padding:20px}main{max-width:1440px;margin:auto}h1,h2,p{margin:0}h1{font-size:21px}h2{font-size:16px;margin:22px 0 8px}p{color:#b9c2bc}.tools{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:12px 0}button{font:inherit;color:inherit;background:#29362f;border:1px solid #59665f;border-radius:3px;padding:6px 12px;min-height:36px}input{min-width:180px;flex:1}output{font-variant-numeric:tabular-nums}.videos{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px}figure{margin:0}figcaption{padding:6px 0;color:#c8d0cb}video{display:block;width:100%;aspect-ratio:1;background:#101311;object-fit:contain}.heatmaps{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px}.heatmaps figure{border-top:1px solid #46504b;padding-top:8px}.heatmaps img{display:block;width:100%;image-rendering:pixelated}.table-wrap{overflow:auto}table{border-collapse:collapse;width:100%;min-width:900px;text-align:right;font-variant-numeric:tabular-nums}th,td{padding:7px 10px;border-bottom:1px solid #39423d}th:first-child{text-align:left}.legend{display:flex;gap:8px;align-items:center;color:#b9c2bc;margin:8px 0}.ramp{width:180px;height:10px;background:linear-gradient(90deg,#0c1c3e,#1782a9,#52c284,#f2cc49,#d2362b)}@media(max-width:560px){body{padding:12px}.heatmaps{grid-template-columns:1fr}}
</style><main><h1>轮廓 Alpha 稳定性</h1><p>${report.frames} 帧 · ${report.width}×${report.height} · ${report.fps.toFixed(3)} fps · 滞回：alpha &gt; ${report.weakThreshold} 连通至 alpha &gt; ${report.strongThreshold}</p><div class="tools"><button id="play" type="button">播放对照</button><button id="reset" type="button">回到首帧</button><label for="frame">逐帧</label><input id="frame" type="range" min="0" max="${report.frames - 1}" value="0"><output id="frame-value">1 / ${report.frames}</output></div><div class="videos">${cards}</div><h2>Alpha 与轮廓抖动热图</h2><div class="legend"><span>低</span><span class="ramp"></span><span>高</span><span>· 颜色使用同一数量级映射</span></div><div class="heatmaps"><figure><figcaption>硬阈值（alpha &gt; 250）种子翻转</figcaption><img src="hard-threshold-flips.png" alt="全图硬阈值种子翻转热图"></figure><figure><figcaption>双阈值连通滞回后的种子翻转</figcaption><img src="hysteresis-seed-flips.png" alt="全图滞回种子翻转热图"></figure><figure><figcaption>再做三帧端点共识后的种子翻转</figcaption><img src="endpoint-consensus-flips.png" alt="全图端点共识种子翻转热图"></figure><figure><figcaption>原图 Alpha 穿越225截止线的次数</figcaption><img src="alpha-cutoff-crossings.png" alt="全图 Alpha 截止线穿越次数热图"></figure><figure><figcaption>弱 Alpha（226–250）出现帧数</figcaption><img src="near-threshold-alpha-occupancy.png" alt="近阈值 Alpha 出现热图"></figure><figure><figcaption>被高置信轮廓连通滞回提升的弱 Alpha</figcaption><img src="hysteresis-promoted-alpha.png" alt="滞回提升弱 Alpha 区域热图"></figure><figure><figcaption>滞回 + 三帧共识输出 Alpha 范围</figcaption><img src="228-output-alpha-range.png" alt="候选输出 Alpha 帧间范围热图"></figure></div><h2>整段指标</h2><p>局部静止样本不是固定画面区域：仅统计源 Alpha 相邻帧差异不超过2、且12px邻域内也无 Alpha 变化的位置；近阈值样本还要求当前及前一帧均处于225±16范围。运动保留只统计源 Alpha 从强不透明到弱透明（或反向）的明显过渡，并允许1px空间误差。</p><div class="table-wrap"><table><thead><tr><th>版本</th><th>Alpha 变化像素</th><th>平均 Alpha 范围</th><th>局部静止变化率</th><th>静止样本相邻 Alpha 差</th><th>近阈值变化率</th><th>近阈值相邻 Alpha 差</th></tr></thead><tbody>${metrics}</tbody></table></div><pre id="mask-metrics"></pre></main><script>
const report=${JSON.stringify(report, (key, value) => key === "stableBand" || key === "diagnostics" || key === "range" ? undefined : value)};const videos=[...document.querySelectorAll("video")],frame=document.querySelector("#frame"),value=document.querySelector("#frame-value");let playing=false;function seek(index){for(const video of videos)video.currentTime=Math.min(index/report.fps,Math.max(0,(video.duration||index/report.fps)-.02));value.value=(Number(index)+1)+" / "+report.frames}Promise.all(videos.map(video=>video.readyState>=1?Promise.resolve():new Promise(resolve=>video.addEventListener("loadedmetadata",resolve,{once:true})))).then(()=>seek(0));frame.addEventListener("input",()=>{videos.forEach(video=>video.pause());playing=false;document.querySelector("#play").textContent="播放对照";seek(frame.value)});document.querySelector("#reset").addEventListener("click",()=>{videos.forEach(video=>video.pause());playing=false;document.querySelector("#play").textContent="播放对照";seek(0)});document.querySelector("#play").addEventListener("click",async()=>{if(playing){videos.forEach(video=>video.pause());playing=false;document.querySelector("#play").textContent="播放对照";return}await Promise.all(videos.map(video=>video.play()));playing=true;document.querySelector("#play").textContent="暂停";requestAnimationFrame(function sync(){if(!playing)return;const master=videos[0].currentTime;frame.value=Math.min(report.frames-1,Math.floor(master*report.fps));value.value=(Number(frame.value)+1)+" / "+report.frames;for(const video of videos.slice(1)){const drift=video.currentTime-master;if(Math.abs(drift)>.08)video.currentTime=master}if(videos[0].ended){videos.forEach(video=>video.pause());playing=false;document.querySelector("#play").textContent="播放对照";return}requestAnimationFrame(sync)})});document.querySelector("#mask-metrics").textContent=JSON.stringify({hardThreshold:report.hardThreshold,hysteresis:report.hysteresis,endpointConsensus:report.endpointConsensus,hardThresholdChangeAgreement:report.hardThresholdChangeAgreement,motionPreservation:report.motionPreservation},null,2);
</script></html>`;
  const expandedHtml = html
    .replace("<th>近阈值变化率</th>", "<th>静止白边变化率</th><th>静止白边平均亮度差</th><th>近阈值变化率</th>")
    .replace("<h2>整段指标</h2>", `<h2>最终合成画面变化热图</h2><div class="heatmaps">${compositeHeatmaps}</div><h2>整段指标</h2>`);
  writeFileSync(resolve(outputDir, "index.html"), expandedHtml);
}

async function main() {
  if (!existsSync(sourcePath)) throw new Error(`源动画不存在: ${sourcePath}`);
  mkdirSync(outputDir, { recursive: true });
  const info = probe(sourcePath);
  const hardEndpointPath = resolve(outputDir, "source-hard-endpoint.webm");
  const algorithmOnlyPath = resolve(outputDir, "alpha-hysteresis-only.webm");
  const stabilizedPath = resolve(outputDir, "alpha-hysteresis-consensus.webm");
  const motionGatedAlphaPath = resolve(outputDir, "motion-gated-alpha-median.webm");
  const motionGatedAlphaLocalPath = resolve(outputDir, "motion-gated-alpha-median-local-only.webm");
  const boundaryAlphaPath = resolve(outputDir, "boundary-alpha-median.webm");
  const alphaBandNormalizedPath = resolve(outputDir, "alpha-band-normalized.webm");
  const endpointFivePath = resolve(outputDir, "endpoint-consensus-five.webm");
  const motionGatedSeedPresence2Path = resolve(outputDir, "motion-gated-seed-presence2.webm");
  const motionGatedSeedPath = resolve(outputDir, "motion-gated-seed-median.webm");
  const motionGatedSeedLocalPath = resolve(outputDir, "motion-gated-seed-local-only.webm");
  const motionGatedStatePath = resolve(outputDir, "motion-gated-state.webm");
  const motionGatedStateLocalPath = resolve(outputDir, "motion-gated-state-local.webm");
  const motionGatedStateRadius1Path = resolve(outputDir, "motion-gated-state-radius1.webm");
  const motionGatedStateRadius2Path = resolve(outputDir, "motion-gated-state-radius2.webm");
  const motionGatedStateAlphaRangePath = resolve(outputDir, "motion-gated-state-alpha-range.webm");
  const hysteresisWidePath = resolve(outputDir, "hysteresis-low200-consensus.webm");
  const hysteresisNarrowPath = resolve(outputDir, "hysteresis-low235-consensus.webm");
  await processAsset(sourcePath, hardEndpointPath, {
    radius: 10,
    alphaCutoff: weakThreshold,
    temporalMode: "endpoint-consensus",
    lossless: true,
  });
  await processAsset(sourcePath, algorithmOnlyPath, {
    radius: 10,
    alphaCutoff: weakThreshold,
    seedMode: "alpha-hysteresis",
    alphaHysteresisLow: weakThreshold,
    alphaHysteresisHigh: strongThreshold,
    temporalMedian: false,
    lossless: true,
  });
  await processAsset(sourcePath, stabilizedPath, {
    radius: 10,
    alphaCutoff: weakThreshold,
    seedMode: "alpha-hysteresis",
    alphaHysteresisLow: weakThreshold,
    alphaHysteresisHigh: strongThreshold,
    temporalMode: "endpoint-consensus",
    lossless: true,
  });
  // Probe whether the current weak-alpha boundary (225) is the source of
  // near-edge flicker. Keep the strong seed and temporal consensus unchanged;
  // only widen/narrow the connected weak-alpha band for a fair comparison.
  await processAsset(sourcePath, hysteresisWidePath, {
    radius: 10,
    alphaCutoff: weakThreshold,
    seedMode: "alpha-hysteresis",
    alphaHysteresisLow: 200,
    alphaHysteresisHigh: strongThreshold,
    temporalMode: "endpoint-consensus",
    lossless: true,
  });
  await processAsset(sourcePath, hysteresisNarrowPath, {
    radius: 10,
    alphaCutoff: weakThreshold,
    seedMode: "alpha-hysteresis",
    alphaHysteresisLow: 235,
    alphaHysteresisHigh: strongThreshold,
    temporalMode: "endpoint-consensus",
    lossless: true,
  });
  await processAsset(sourcePath, motionGatedAlphaPath, {
    radius: 10,
    alphaCutoff: weakThreshold,
    seedMode: "alpha-hysteresis",
    alphaHysteresisLow: weakThreshold,
    alphaHysteresisHigh: strongThreshold,
    temporalMode: "endpoint-consensus",
    temporalAlphaMode: "motion-gated-median",
    lossless: true,
  });
  await processAsset(sourcePath, motionGatedAlphaLocalPath, {
    radius: 10,
    alphaCutoff: weakThreshold,
    seedMode: "alpha-hysteresis",
    alphaHysteresisLow: weakThreshold,
    alphaHysteresisHigh: strongThreshold,
    temporalAlphaMode: "motion-gated-median",
    temporalAlphaOptions: {
      backgroundThreshold: 16,
      foregroundThreshold: strongThreshold,
      motionSupportRadius: 0,
      maxMotionPixels: 0,
    },
    lossless: true,
  });
  await processAsset(sourcePath, boundaryAlphaPath, {
    radius: 10,
    alphaCutoff: weakThreshold,
    seedMode: "alpha-hysteresis",
    alphaHysteresisLow: weakThreshold,
    alphaHysteresisHigh: strongThreshold,
    temporalAlphaMode: "motion-gated-median",
    temporalAlphaOptions: {
      backgroundThreshold: 16,
      foregroundThreshold: strongThreshold,
      motionSupportRadius: 0,
      maxMotionPixels: 0,
      alphaBand: [209, 241],
      maxTemporalRange: 48,
    },
    lossless: true,
  });
  await processAsset(sourcePath, alphaBandNormalizedPath, {
    radius: 10,
    alphaCutoff: weakThreshold,
    alphaBandNormalize: { lower: weakThreshold + 1, upper: strongThreshold, value: 238 },
    seedMode: "alpha-hysteresis",
    alphaHysteresisLow: weakThreshold,
    alphaHysteresisHigh: strongThreshold,
    temporalMode: "endpoint-consensus",
    lossless: true,
  });
  await processAsset(sourcePath, endpointFivePath, {
    radius: 10,
    alphaCutoff: weakThreshold,
    seedMode: "alpha-hysteresis",
    alphaHysteresisLow: weakThreshold,
    alphaHysteresisHigh: strongThreshold,
    temporalMode: "endpoint-consensus-5",
    lossless: true,
  });
  await processAsset(sourcePath, motionGatedSeedPresence2Path, {
    radius: 10,
    alphaCutoff: weakThreshold,
    seedMode: "alpha-hysteresis",
    alphaHysteresisLow: weakThreshold,
    alphaHysteresisHigh: strongThreshold,
    temporalMaskMode: "motion-gated-median",
    temporalMaskOptions: {
      backgroundThreshold: 16,
      foregroundThreshold: strongThreshold,
      motionRadius: 3,
      maxMotionPixels: 1,
      minimumPresence: 2,
    },
    lossless: true,
  });
  await processAsset(sourcePath, motionGatedSeedPath, {
    radius: 10,
    alphaCutoff: weakThreshold,
    seedMode: "alpha-hysteresis",
    alphaHysteresisLow: weakThreshold,
    alphaHysteresisHigh: strongThreshold,
    temporalMaskMode: "motion-gated-median",
    lossless: true,
  });
  // Same full-frame five-sample consensus, but only suppress it at pixels
  // that themselves show a strong opaque/transparent transition. This tests
  // whether the previous 3px guard was unnecessarily protecting neighboring
  // near-threshold alpha noise from stabilization.
  await processAsset(sourcePath, motionGatedSeedLocalPath, {
    radius: 10,
    alphaCutoff: weakThreshold,
    seedMode: "alpha-hysteresis",
    alphaHysteresisLow: weakThreshold,
    alphaHysteresisHigh: strongThreshold,
    temporalMaskMode: "motion-gated-median",
    temporalMaskOptions: {
      backgroundThreshold: 16,
      foregroundThreshold: strongThreshold,
      motionRadius: 0,
      maxMotionPixels: 0,
    },
    lossless: true,
  });
  await processAsset(sourcePath, motionGatedStatePath, {
    radius: 10,
    alphaCutoff: weakThreshold,
    seedMode: "alpha-hysteresis",
    alphaHysteresisLow: weakThreshold,
    alphaHysteresisHigh: strongThreshold,
    temporalMaskMode: "motion-gated-state",
    temporalStateOptions: {
      transparentThreshold: 16,
      opaqueThreshold: strongThreshold,
      motionSupportRadius: 3,
      stableFrames: 2,
    },
    lossless: true,
  });
  for (const [path, radius] of [[motionGatedStateLocalPath, 0], [motionGatedStateRadius1Path, 1], [motionGatedStateRadius2Path, 2]]) {
    await processAsset(sourcePath, path, {
      radius: 10,
      alphaCutoff: weakThreshold,
      seedMode: "alpha-hysteresis",
      alphaHysteresisLow: weakThreshold,
      alphaHysteresisHigh: strongThreshold,
      temporalMaskMode: "motion-gated-state",
      temporalStateOptions: {
        transparentThreshold: 16,
        opaqueThreshold: strongThreshold,
        motionSupportRadius: radius,
        stableFrames: 2,
      },
      lossless: true,
    });
  }
  await processAsset(sourcePath, motionGatedStateAlphaRangePath, {
    radius: 10,
    alphaCutoff: weakThreshold,
    seedMode: "alpha-hysteresis",
    alphaHysteresisLow: weakThreshold,
    alphaHysteresisHigh: strongThreshold,
    temporalMaskMode: "motion-gated-state",
    temporalStateOptions: {
      transparentThreshold: 16,
      opaqueThreshold: strongThreshold,
      motionSupportRadius: 1,
      motionAlphaDelta: 16,
      stableFrames: 2,
    },
    lossless: true,
  });

  const source = await analyzeSource(info);
  const variants = [
    { id: "source", label: "原动画", path: sourcePath },
    { id: "hard-endpoint", label: "硬阈值 + 三帧共识", path: hardEndpointPath },
    { id: "consensus-supersample", label: "端点共识 + 2×轮廓超采样", path: resolve(projectRoot, "outputs/task228-consensus-supersample", (() => {
      const sourceStem = basename(sourcePath).replace(/\.[^.]+$/, "");
      const parentStem = basename(dirname(sourcePath));
      return `${parentStem === "proto" ? "proto" : parentStem.split("_")[0]}-${sourceStem}.webm`;
    })()) },
    { id: "mask-morph-supersample", label: "3×3多数 mask + 2×轮廓超采样", path: resolve(projectRoot, "outputs/task228-mask-morph", (() => {
      const sourceStem = basename(sourcePath).replace(/\.[^.]+$/, "");
      const parentStem = basename(dirname(sourcePath));
      return `${parentStem === "proto" ? "proto" : parentStem.split("_")[0]}-${sourceStem}.webm`;
    })()) },
    { id: "presence2", label: "运动保护 + 至少2/5帧保留（外部）", path: resolve(projectRoot, "outputs/task228-presence2", (() => {
      const sourceStem = basename(sourcePath).replace(/\.[^.]+$/, "");
      const parentStem = basename(dirname(sourcePath));
      return `${parentStem === "proto" ? "proto" : parentStem.split("_")[0]}-${sourceStem}.webm`;
    })()) },
    { id: "state-alpha-range", label: "状态滞回 + Alpha幅度运动检测（外部）", path: resolve(projectRoot, "outputs/task228-state-alpha-range", (() => {
      const sourceStem = basename(sourcePath).replace(/\.[^.]+$/, "");
      const parentStem = basename(dirname(sourcePath));
      return `${parentStem === "proto" ? "proto" : parentStem.split("_")[0]}-${sourceStem}.webm`;
    })()) },
    ...(sourcePath.toLowerCase() === resolve(projectRoot, "assets/enemies/proto/idle.webm").toLowerCase() ? [
      { id: "217a", label: "217A", path: resolve(projectRoot, "outputs/task217-outline-variants/proto-idle-supersample.webm") },
      { id: "227-lossless", label: "227 无损编码", path: resolve(projectRoot, "outputs/task227-alpha-stability/proto-idle-endpoint-consensus-lossless.webm") },
    ] : []),
    { id: "hysteresis-only", label: "双阈值连通滞回", path: algorithmOnlyPath },
    { id: "hysteresis-consensus", label: "滞回 + 三帧共识", path: stabilizedPath },
    { id: "hysteresis-low200-consensus", label: "弱边界200 + 三帧共识", path: hysteresisWidePath },
    { id: "hysteresis-low235-consensus", label: "弱边界235 + 三帧共识", path: hysteresisNarrowPath },
    { id: "motion-gated-alpha-median", label: "运动保护 + Alpha 三帧中值", path: motionGatedAlphaPath },
    { id: "motion-gated-alpha-median-local-only", label: "仅运动像素保护 + Alpha 五帧中值", path: motionGatedAlphaLocalPath },
    { id: "boundary-alpha-median", label: "仅近阈值边缘 Alpha 中值", path: boundaryAlphaPath },
    { id: "alpha-band-normalized", label: "近阈值 Alpha 统一覆盖值", path: alphaBandNormalizedPath },
    { id: "endpoint-consensus-five", label: "五帧端点一致性", path: endpointFivePath },
    { id: "motion-gated-seed-presence2", label: "运动保护 + 至少2/5帧保留", path: motionGatedSeedPresence2Path },
    { id: "motion-gated-seed-median", label: "运动保护 + 种子五帧中值", path: motionGatedSeedPath },
    { id: "motion-gated-seed-local-only", label: "仅运动像素保护 + 种子五帧中值", path: motionGatedSeedLocalPath },
    { id: "motion-gated-state", label: "全图运动门控 + Alpha 状态滞回", path: motionGatedStatePath },
    { id: "motion-gated-state-local", label: "状态滞回 + 运动像素保护", path: motionGatedStateLocalPath },
    { id: "motion-gated-state-radius1", label: "状态滞回 + 1px运动支持", path: motionGatedStateRadius1Path },
    { id: "motion-gated-state-radius2", label: "状态滞回 + 2px运动支持", path: motionGatedStateRadius2Path },
    { id: "motion-gated-state-alpha-range", label: "状态滞回 + Alpha幅度运动检测", path: motionGatedStateAlphaRangePath },
  ].filter((variant) => existsSync(variant.path));
  const outputMetrics = {};
  for (const variant of variants) {
    const variantInfo = probe(variant.path);
    const measured = await analyzeOutput(variant.id, variant.path, variantInfo.codec, info);
    writeHeatmap(`${variant.id}-output-alpha-range.png`, measured.range, info.width, info.height, Math.max(1, Math.ceil(measured.alphaRangeMean * 8)));
    if (variant.id === "hysteresis-consensus") {
      writeHeatmap("228-output-alpha-range.png", measured.range, info.width, info.height, Math.max(1, Math.ceil(measured.alphaRangeMean * 8)));
    }
    const { range, ...summary } = measured;
    outputMetrics[variant.id] = summary;
  }
  const report = {
    source: relative(projectRoot, sourcePath).split(sep).join("/"),
    frames: source.frames,
    width: info.width,
    height: info.height,
    fps: info.fps,
    weakThreshold,
    strongThreshold,
    alphaBinsPerFrame: source.alphaBins,
    hardThreshold: source.hardThreshold,
    hysteresis: source.hysteresis,
    endpointConsensus: source.endpointConsensus,
    hardThresholdChangeAgreement: source.hardThresholdChangeAgreement,
    motionPreservation: source.motionPreservation,
    outputMetrics,
  };
  writeFileSync(resolve(outputDir, "statistics.json"), JSON.stringify(report, null, 2));
  writeHtml(report, variants);
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
