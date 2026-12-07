#!/usr/bin/env node
/**
 * Create a persistent white outline around transparent animation assets.
 * The source is never modified.  ffmpeg performs the operation frame by
 * frame, preserving the WebM alpha channel; PNG/JPEG inputs are supported
 * as well so the same tool can be used for avatars and preview art.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname, extname, basename, resolve } from "node:path";
import { removeFlatSpriteBackground } from "../ui/sprite-background.mjs";
import { applySpriteOutline, alphaHysteresisMaskFromRgba, applyCentroidScaledOutline, applyInteriorRegionOutline, applyMotionGatedAlphaMedian, applyPureDistanceOutline, applyUniformDistanceOutline, applyWhiteOutline, buildOpacityMotionSupport, clearAlphaAtOrBelow, clearAlphaOutsideBlackContour, clearAlphaOutsideDarkContour, connectedAlphaSupportMaskFromRgba, endpointConsensusWindowMask, motionGatedMaskMedian, normalizeAlphaBand, opaqueMaskFromRgba, outerContourBoundaryMaskFromRgba, persistentTransparentMaskFromAlpha, removeSmallMaskComponents, resolveOutlineOptions, stabilizeAlphaSeedState, stabilizeSmallHoleComponents, stabilizeSmallMaskComponents, temporalMask } from "./outline-distance.mjs";

export function normalizeAssetId(value, fallback = "asset") {
  const text = String(value ?? "").trim().toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_").replace(/^[_-]+|[_-]+$/g, "");
  return text || fallback;
}

export function normalizeAnimationKey(fileName, fallback = "animation") {
  const stem = basename(String(fileName ?? ""), extname(String(fileName ?? "")))
    .toLowerCase().replace(/x\d+$/i, "").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  const tokens = stem.split("_").filter(Boolean);
  const known = ["default", "idle", "move", "attack", "die", "interact", "relax", "sit", "sleep", "special", "revive", "takeoff", "take_off", "land", "start", "begin", "loop", "end"];
  const skillIndex = tokens.indexOf("skill");
  if (skillIndex >= 0) {
    const number = /^\d+$/.test(tokens[skillIndex + 1] || "") ? `_${tokens[skillIndex + 1]}` : "";
    const phaseIndex = skillIndex + (number ? 2 : 1);
    const phase = ["begin", "start", "loop", "end"].includes(tokens[phaseIndex]) ? `_${tokens[phaseIndex]}` : "";
    return `skill${number}${phase}`;
  }
  for (let index = tokens.length - 1; index >= 0; index -= 1) {
    if (known.includes(tokens[index])) {
      const prefix = index > 0 && ["a", "b", "c", "l", "r"].includes(tokens[index - 1]) ? `${tokens[index - 1]}_` : "";
      const suffix = /^\d+$/.test(tokens[index + 1] || "") ? `_${tokens[index + 1]}` : "";
      return `${prefix}${tokens[index]}${suffix}`;
    }
  }
  return normalizeAssetId(stem, fallback);
}

function ffmpegPath() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  try {
    const bundled = createRequire(import.meta.url)("ffmpeg-static");
    if (bundled) return bundled;
  } catch {
    // Development environments may use a system ffmpeg instead.
  }
  return "ffmpeg";
}

export function estimateFrameRateFromTiming(frameCount, durationSeconds, fallback = 60) {
  const frames = Number(frameCount);
  const duration = Number(durationSeconds);
  const estimated = frames / duration;
  return Number.isFinite(estimated) && estimated >= 1 && estimated <= 120
    ? Number(estimated.toFixed(6))
    : fallback;
}

function probeFrameTiming(command, input) {
  return new Promise((resolveTiming) => {
    const child = spawn(command, [
      "-hide_banner", "-v", "error", "-i", input, "-map", "0:v:0", "-vsync", "0",
      "-f", "null", "-", "-progress", "pipe:1",
    ], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    let progress = "";
    child.stdout.on("data", (chunk) => { progress = (progress + chunk.toString()).slice(-12000); });
    child.once("error", () => resolveTiming(null));
    child.once("close", (code) => {
      if (code !== 0) return resolveTiming(null);
      const frameValues = [...progress.matchAll(/^frame=(\d+)\s*$/gm)].map((match) => Number(match[1]));
      const timeValues = [...progress.matchAll(/^out_time=(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)\s*$/gm)];
      if (!frameValues.length || !timeValues.length) return resolveTiming(null);
      const [hours, minutes, seconds] = timeValues.at(-1).slice(1).map(Number);
      const duration = hours * 3600 + minutes * 60 + seconds;
      const frameCount = frameValues.at(-1);
      if (!(duration > 0) || !(frameCount > 0)) return resolveTiming(null);
      resolveTiming({ frameCount, duration, fps: estimateFrameRateFromTiming(frameCount, duration, null) });
    });
  });
}

function inputInfo(command, input) {
  return new Promise((resolveInfo, reject) => {
    const child = spawn(command, ["-hide_banner", "-i", input], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr = (stderr + chunk.toString()).slice(-6000); });
    child.once("error", reject);
    // ffmpeg exits nonzero because the probe intentionally has no output.
    child.once("close", async () => {
      const videoLine = stderr.match(/Video:\s*([^\r\n]+)/i)?.[1] || "";
      const codec = videoLine.match(/^([^,\s]+)/)?.[1]?.toLowerCase() || "";
      const dimensions = videoLine.match(/\b(\d{2,5})x(\d{2,5})\b/);
      const rate = videoLine.match(/,\s*(\d+(?:\.\d+)?(?:\/\d+(?:\.\d+)?)?)\s+fps\b/i)?.[1]
        || videoLine.match(/,\s*(\d+(?:\.\d+)?(?:\/\d+(?:\.\d+)?)?)\s+tbr\b/i)?.[1];
      const [width, height] = dimensions ? dimensions.slice(1).map(Number) : [];
      let fps = rate ? rate.split("/").map(Number).reduce((value, part, index) => index ? value / part : part, 0) : null;
      if (!codec || !width || !height) reject(new Error("无法读取素材的视频流尺寸。"));
      else {
        const validReportedRate = Number.isFinite(fps) && fps >= 1 && fps <= 120;
        if (!validReportedRate) {
          try {
            const timing = await probeFrameTiming(command, input);
            fps = timing?.fps;
          } catch {
            fps = null;
          }
        }
        resolveInfo({ codec, decoder: codec.includes("vp9") ? "libvpx-vp9" : codec.includes("vp8") ? "libvpx" : null, width, height, fps: Number.isFinite(fps) && fps >= 1 && fps <= 120 ? fps : 60 });
      }
    });
  });
}

function childExit(child, stderr, label) {
  return new Promise((resolveExit, rejectExit) => {
    child.once("error", rejectExit);
    child.once("close", (code) => code === 0 ? resolveExit() : rejectExit(new Error(stderr() || `${label} 退出码 ${code}`)));
  });
}

async function* readRawFrames(stream, frameSize) {
  let pending = Buffer.alloc(0);
  for await (const chunk of stream) {
    pending = pending.length ? Buffer.concat([pending, chunk], pending.length + chunk.length) : chunk;
    while (pending.length >= frameSize) {
      yield pending.subarray(0, frameSize);
      pending = pending.subarray(frameSize);
    }
  }
  if (pending.length) throw new Error(`FFmpeg 输出了不完整帧 (${pending.length}/${frameSize} 字节)。`);
}

async function writeFrame(stream, frame) {
  await new Promise((resolveWrite, rejectWrite) => {
    stream.write(frame, (error) => error ? rejectWrite(error) : resolveWrite());
  });
}

function resolveStaticSeedRegion(region, width, height) {
  const values = [region.x, region.y, region.width, region.height];
  if (!values.every(Number.isInteger) || region.width <= 0 || region.height <= 0
    || region.x < 0 || region.y < 0 || region.x + region.width > width || region.y + region.height > height) {
    throw new RangeError("固定种子区域必须是画面内的正整数矩形。");
  }
  const presence = Number(region.minimumPresence ?? 0.95);
  if (!Number.isFinite(presence) || presence <= 0 || presence > 1) {
    throw new RangeError("固定种子区域的 minimumPresence 必须大于 0 且不超过 1。");
  }
  return { x: region.x, y: region.y, width: region.width, height: region.height, minimumPresence: presence };
}

function resolveStaticSeedRegions(options, width, height) {
  const additionalRegions = options.staticSeedRegions ?? [];
  if (!Array.isArray(additionalRegions)) {
    throw new TypeError("固定种子区域列表 staticSeedRegions 必须是数组。");
  }
  const configured = [
    ...(options.staticSeedRegion ? [options.staticSeedRegion] : []),
    ...additionalRegions,
  ];
  return configured.map((region) => resolveStaticSeedRegion(region, width, height));
}

async function buildStaticSeedMasks(input, info, options, regions) {
  if (!regions.length) return [];
  const ffmpeg = ffmpegPath();
  const args = ["-hide_banner", "-loglevel", "error"];
  if (info.decoder) args.push("-c:v", info.decoder);
  args.push("-i", input, "-map", "0:v:0", "-vsync", "0", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1");
  const decoder = spawn(ffmpeg, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let decoderStderr = "";
  decoder.stderr.on("data", (chunk) => { decoderStderr = (decoderStderr + chunk.toString()).slice(-6000); });
  const decoderDone = childExit(decoder, () => decoderStderr, "固定种子预扫描器");
  decoderDone.catch(() => {});
  const coverages = regions.map((region) => new Uint32Array(region.width * region.height));
  const frameSize = info.width * info.height * 4;
  let frames = 0;
  try {
    for await (const frame of readRawFrames(decoder.stdout, frameSize)) {
      frames += 1;
      for (let regionIndex = 0; regionIndex < regions.length; regionIndex += 1) {
        const region = regions[regionIndex];
        const coverage = coverages[regionIndex];
        for (let localY = 0; localY < region.height; localY += 1) {
          let pixel = (region.y + localY) * info.width + region.x;
          const localRow = localY * region.width;
          for (let localX = 0; localX < region.width; localX += 1, pixel += 1) {
            const alpha = frame[pixel * 4 + 3];
            if (alpha > 250 && alpha > Number(options.alphaCutoff ?? -1)) coverage[localRow + localX] += 1;
          }
        }
      }
    }
    await decoderDone;
  } catch (error) {
    decoder.kill();
    await Promise.allSettled([decoderDone]);
    throw error;
  }
  if (!frames) throw new Error("固定种子预扫描没有读取到动画帧。");
  return regions.map((region, index) => {
    const minimumFrames = Math.ceil(frames * region.minimumPresence);
    const mask = new Uint8Array(coverages[index].length);
    for (let pixel = 0; pixel < mask.length; pixel += 1) mask[pixel] = coverages[index][pixel] >= minimumFrames ? 1 : 0;
    return mask;
  });
}

function applyStaticSeedRegion(seed, staticMask, width, region) {
  if (!staticMask || !region) return;
  for (let row = 0; row < region.height; row += 1) {
    const targetStart = (region.y + row) * width + region.x;
    const sourceStart = row * region.width;
    seed.set(staticMask.subarray(sourceStart, sourceStart + region.width), targetStart);
  }
}

function extractAlpha(rgba, size) {
  const alpha = new Uint8Array(size);
  for (let pixel = 0, offset = 3; pixel < size; pixel += 1, offset += 4) alpha[pixel] = rgba[offset];
  return alpha;
}

function finalizeAnimatedFrame(current, seed, info, options) {
  applyWhiteOutline(current.data, info.width, info.height, seed, options);
}

function applyAlphaCutoff(frame, info, options) {
  if (options.alphaCutoff == null) return;
  const threshold = Number(options.alphaCutoff);
  if (options.alphaCutoffMode === "outside-black-contour") {
    clearAlphaOutsideBlackContour(frame, info.width, info.height, threshold, options.darkContourOptions);
  } else if (options.alphaCutoffMode === "outside-dark-contour") {
    clearAlphaOutsideDarkContour(frame, info.width, info.height, threshold, options.darkContourOptions);
  } else if (!options.preserveSourcePixels) {
    clearAlphaAtOrBelow(frame, threshold);
  }
}

async function processRawAsset(input, temporary, info, options, animated) {
  const ffmpeg = ffmpegPath();
  const decoderArgs = ["-hide_banner", "-loglevel", "error"];
  if (info.decoder) decoderArgs.push("-c:v", info.decoder);
  decoderArgs.push("-i", input, "-map", "0:v:0", "-vsync", "0", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1");
  const requestedFps = Number(options.outputFps);
  const outputFps = Number.isFinite(requestedFps) && requestedFps > 0 ? requestedFps : info.fps;
  const encoderArgs = ["-hide_banner", "-loglevel", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", `${info.width}x${info.height}`, "-framerate", String(outputFps), "-i", "pipe:0", "-an"];
  if (Number.isFinite(Number(options.outputWidth)) && Number(options.outputWidth) > 0) {
    const outputWidth = Math.min(info.width, Math.max(2, Math.floor(Number(options.outputWidth) / 2) * 2));
    const requestedHeight = Number(options.outputHeight);
    const outputHeight = Number.isFinite(requestedHeight) && requestedHeight > 0
      ? Math.min(info.height, Math.max(2, Math.floor(requestedHeight / 2) * 2))
      : Math.max(2, Math.floor((info.height * outputWidth / info.width) / 2) * 2);
    encoderArgs.push("-vf", `scale=${outputWidth}:${outputHeight}:flags=lanczos`);
  }
  if (animated) {
    const crf = Number.isInteger(Number(options.crf)) ? Math.max(0, Math.min(63, Number(options.crf))) : 20;
    encoderArgs.push("-metadata:s:v:0", "alpha_mode=1", "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-auto-alt-ref", "0");
    if (options.lossless === true) encoderArgs.push("-lossless", "1", "-crf", "0", "-b:v", "0");
    else encoderArgs.push("-crf", String(crf), "-b:v", "0");
  } else {
    encoderArgs.push("-frames:v", "1", "-c:v", "png", "-pix_fmt", "rgba");
  }
  encoderArgs.push(temporary);

  const staticSeedRegions = animated ? resolveStaticSeedRegions(options, info.width, info.height) : [];
  const staticSeedMasks = await buildStaticSeedMasks(input, info, options, staticSeedRegions);

  const decoder = spawn(ffmpeg, decoderArgs, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  const encoder = spawn(ffmpeg, encoderArgs, { windowsHide: true, stdio: ["pipe", "ignore", "pipe"] });
  let decoderStderr = ""; let encoderStderr = "";
  decoder.stderr.on("data", (chunk) => { decoderStderr = (decoderStderr + chunk.toString()).slice(-6000); });
  encoder.stderr.on("data", (chunk) => { encoderStderr = (encoderStderr + chunk.toString()).slice(-6000); });
  // A downstream encoder error is reported by its close status; this listener
  // prevents a secondary EPIPE event from becoming an unhandled exception.
  encoder.stdin.on("error", () => {});
  const decoderDone = childExit(decoder, () => decoderStderr, "素材解码器");
  const encoderDone = childExit(encoder, () => encoderStderr, "描边编码器");
  decoderDone.catch(() => {}); encoderDone.catch(() => {});

  try {
    const frameSize = info.width * info.height * 4;
    const temporalOptions = {
      ...(options.temporalRadius == null ? {} : { radius: options.temporalRadius }),
      ...(options.temporalMode == null ? {} : { mode: options.temporalMode }),
    };
    let frameCount = 0;
    let previous = null; let current = null;
    if (animated && (options.temporalMode === "endpoint-consensus-5"
      || options.temporalAlphaMode === "motion-gated-median"
      || options.temporalMaskMode === "motion-gated-median"
      || options.temporalMaskMode === "motion-gated-state"
      || (options.outlineMode === "uniform-distance" && options.uniformDistanceTemporal !== false))) {
      const pendingFrames = [];
      let pendingStart = 0;
      let writtenFrames = 0;
      let alphaSeedState = null;
      let interiorSeedState = null;
      let interiorHoleMaskState = null;
      let sourceInteriorHoleState = null;
      const writeMedianFrame = async (frame, window) => {
        if (options.temporalAlphaMode === "motion-gated-median" && !options.preserveSourcePixels) {
          applyMotionGatedAlphaMedian(window.map((item) => item.sourceAlpha), frame.data, info.width, info.height, options.temporalAlphaOptions);
        }
        applyAlphaCutoff(frame.data, info, options);
        if (options.alphaBandNormalize && !options.preserveSourcePixels) {
          const band = options.alphaBandNormalize;
          normalizeAlphaBand(frame.data, band.lower, band.upper, band.value);
        }
        const cutoff = options.alphaCutoff == null ? -1 : Number(options.alphaCutoff);
        const useInteriorHoleMedian = options.interiorHoleTemporalMode === "motion-gated-median"
          && options.includeTransparentHoles === true;
        let interiorDrawMask = null;
        if (useInteriorHoleMedian) {
          const holeFrames = window.map((item) => item.interiorHole);
          if (holeFrames.some((mask) => !(mask instanceof Uint8Array))) {
            throw new Error("封闭透明洞帧缓存缺失，无法执行运动门控共识。");
          }
          const consensusMask = motionGatedMaskMedian(
            holeFrames,
            window.map((item) => item.sourceAlpha),
            info.width,
            info.height,
            options.interiorHoleTemporalOptions,
          ).mask;
          if (options.interiorHoleStateOptions?.enabled === true) {
            const stabilizedHoles = stabilizeSmallMaskComponents(
              consensusMask,
              info.width,
              info.height,
              interiorHoleMaskState,
              options.interiorHoleStateOptions,
            );
            interiorHoleMaskState = stabilizedHoles.state;
            interiorDrawMask = stabilizedHoles.mask;
          } else interiorDrawMask = consensusMask;
        }
        let seed;
        let interiorSeed = null;
        let exteriorDrawMask = null;
        if (options.temporalMaskMode === "motion-gated-state") {
          const alphaFrames = window.map((item) => item.sourceAlpha);
          let candidateSeed = frame.seed;
          let exteriorBoundary = null;
          let interiorBoundary = null;
          let exteriorRegion = null;
          if (options.preservePersistentGaps === true && options.seedMode === "outer-contour-boundary") {
            const persistentGapMask = persistentTransparentMaskFromAlpha(
              alphaFrames,
              info.width,
              info.height,
              options.persistentGapOptions,
            );
            if (options.includeTransparentHoles === true) {
              exteriorBoundary = new Uint8Array(info.width * info.height);
              exteriorRegion = new Uint8Array(info.width * info.height);
              if (!useInteriorHoleMedian) {
                interiorBoundary = new Uint8Array(info.width * info.height);
                interiorDrawMask = new Uint8Array(info.width * info.height);
              }
            }
            candidateSeed = outerContourBoundaryMaskFromRgba(frame.data, info.width, info.height, {
              alphaThreshold: options.outerContourAlphaThreshold ?? 250,
              darkAlpha: options.darkContourOptions?.darkAlpha,
              darkLuma: options.darkContourOptions?.darkLuma,
              closeGaps: options.darkContourOptions?.closeGaps,
              includeOpaqueBarrier: options.darkContourOptions?.includeOpaqueBarrier,
              darkBoundaryOnly: options.darkContourOptions?.darkBoundaryOnly,
              hollowDarkContour: options.darkContourOptions?.hollowDarkContour,
              hollowDarkContourRadius: options.darkContourOptions?.hollowDarkContourRadius,
              hollowDarkContourMinimumTransparent: options.darkContourOptions?.hollowDarkContourMinimumTransparent,
              hollowDarkContourAlphaMaximum: options.darkContourOptions?.hollowDarkContourAlphaMaximum,
              persistentGapMask,
              gapAlphaMaximum: options.persistentGapOptions?.maximumAlpha,
              includeTransparentHoles: options.includeTransparentHoles && !useInteriorHoleMedian,
              interiorHoleCloseGaps: options.interiorHoleCloseGaps,
              interiorHoleAlphaMaximum: options.interiorHoleAlphaMaximum,
              interiorHoleUsePersistentMask: options.interiorHoleUsePersistentMask,
              minimumInteriorHoleArea: options.minimumInteriorHoleArea,
              exteriorBoundaryOutput: exteriorBoundary,
              exteriorRegionOutput: exteriorRegion,
              interiorBoundaryOutput: interiorBoundary,
              interiorHoleOutput: useInteriorHoleMedian ? undefined : interiorDrawMask,
            });
            exteriorDrawMask = exteriorRegion;
          }
          const motionSupport = buildOpacityMotionSupport(alphaFrames, info.width, info.height, options.temporalStateOptions);
          const stabilized = stabilizeAlphaSeedState(
            exteriorBoundary || candidateSeed,
            frame.sourceAlpha,
            motionSupport,
            alphaSeedState,
            options.temporalStateOptions,
          );
          alphaSeedState = stabilized.state;
          seed = stabilized.mask;
          if (interiorBoundary) {
            // Derive the inner rim from the current enclosed transparent region
            // when requested, avoiding any stale edge seed after a loop closes.
            if (options.interiorHoleOutlineMode === "region-boundary") {
              interiorSeed = null;
              interiorSeedState = null;
            } else if (options.interiorTemporalMode === "current") {
              // This mode opts out of retaining an old hole boundary for a
              // frame after the loop changes topology.
              interiorSeed = interiorBoundary;
              interiorSeedState = null;
            } else {
              const stabilizedInterior = stabilizeAlphaSeedState(
                interiorBoundary,
                frame.sourceAlpha,
                motionSupport,
                interiorSeedState,
                options.interiorTemporalStateOptions || options.temporalStateOptions,
              );
              interiorSeedState = stabilizedInterior.state;
              interiorSeed = stabilizedInterior.mask;
            }
          }
        } else if (options.temporalMaskMode === "motion-gated-median") {
          seed = motionGatedMaskMedian(
            window.map((item) => item.seed),
            window.map((item) => item.sourceAlpha),
            info.width,
            info.height,
            options.temporalMaskOptions,
          ).mask;
          if (options.preservePersistentGaps === true && options.seedMode === "outer-contour-boundary") {
            exteriorDrawMask = new Uint8Array(info.width * info.height);
            outerContourBoundaryMaskFromRgba(frame.data, info.width, info.height, {
              alphaThreshold: options.outerContourAlphaThreshold ?? 250,
              darkAlpha: options.darkContourOptions?.darkAlpha,
              darkLuma: options.darkContourOptions?.darkLuma,
              closeGaps: options.darkContourOptions?.closeGaps,
              includeOpaqueBarrier: options.darkContourOptions?.includeOpaqueBarrier,
              darkBoundaryOnly: options.darkContourOptions?.darkBoundaryOnly,
              hollowDarkContour: options.darkContourOptions?.hollowDarkContour,
              hollowDarkContourRadius: options.darkContourOptions?.hollowDarkContourRadius,
              hollowDarkContourMinimumTransparent: options.darkContourOptions?.hollowDarkContourMinimumTransparent,
              hollowDarkContourAlphaMaximum: options.darkContourOptions?.hollowDarkContourAlphaMaximum,
              exteriorRegionOutput: exteriorDrawMask,
            });
          }
        } else if (cutoff >= 255) seed = new Uint8Array(info.width * info.height);
        else if (options.seedMode === "alpha-hysteresis" && options.temporalAlphaMode === "motion-gated-median") {
          seed = alphaHysteresisMaskFromRgba(frame.data, info.width, info.height, {
            lowThreshold: Math.max(Number(options.alphaHysteresisLow ?? 225), cutoff),
            highThreshold: Math.max(Number(options.alphaHysteresisHigh ?? 250), cutoff + 1),
            connectivity: options.alphaHysteresisConnectivity,
            weakLumaMax: options.alphaHysteresisWeakLumaMax,
          });
        } else seed = frame.seed;
        if (options.temporalMode === "endpoint-consensus-5") {
          seed = endpointConsensusWindowMask(window.map((item) => item.seed));
        }
        for (let regionIndex = 0; regionIndex < staticSeedRegions.length; regionIndex += 1) {
          applyStaticSeedRegion(seed, staticSeedMasks[regionIndex], info.width, staticSeedRegions[regionIndex]);
        }
        if (options.outlineMode === "uniform-distance") {
          const sourceMasks = window.map((item) => item.seed);
          const opaque = options.uniformDistanceTemporal === false
            ? sourceMasks[Math.floor(sourceMasks.length / 2)].slice()
            : motionGatedMaskMedian(
              sourceMasks,
              window.map((item) => item.sourceAlpha),
              info.width,
              info.height,
              { backgroundThreshold: 0, foregroundThreshold: 16, motionRadius: 2, maxMotionPixels: 8, minimumPresence: 3, ...options.uniformDistanceTemporalOptions },
            ).mask;
          // A temporal support vote may survive a fade or a cut to an empty pose.
          for (let i = 0; i < opaque.length; i++) if (frame.sourceAlpha[i] < 16) opaque[i] = 0;
          removeSmallMaskComponents(opaque, info.width, info.height, options.uniformDistanceMinimumComponentArea ?? 1);
          const support = options.connectedAlphaSupport === true
            ? connectedAlphaSupportMaskFromRgba(frame.data, info.width, info.height, {
              seedMask: opaque,
              lowThreshold: options.connectedAlphaSupportLowThreshold ?? 24,
              maxWeakDistance: options.connectedAlphaSupportDistance ?? 2,
              connectivity: options.connectedAlphaSupportConnectivity ?? 8,
            })
            : opaque;
          applyUniformDistanceOutline(frame.data, info.width, info.height, support, options.uniformDistanceRadius ?? 8, {
            ...options,
            ...(support === opaque ? {} : { supportBaseMask: opaque }),
          });
        } else if (options.outlineMode === "centroid-scaled") {
          applyCentroidScaledOutline(frame.data, info.width, info.height, opaqueMaskFromRgba(frame.data, info.width, info.height, options.opaqueAlphaGuard ?? 250), options.centroidScale ?? 1.08, options);
        } else if (options.distanceOnly === true) {
          applyPureDistanceOutline(frame.data, info.width, info.height, seed, options.radius, {
            ...options,
            ...(exteriorDrawMask ? { drawMask: exteriorDrawMask } : {}),
          });
          if ((useInteriorHoleMedian || options.interiorHoleOutlineMode === "region-boundary") && interiorDrawMask) {
            applyInteriorRegionOutline(frame.data, info.width, info.height, interiorDrawMask, options.interiorHoleRadius ?? 8, options.interiorHoleDrawOptions);
          } else if (interiorSeed && interiorDrawMask) {
            applyPureDistanceOutline(frame.data, info.width, info.height, interiorSeed, options.interiorHoleRadius ?? 3, {
              ...options,
              drawMask: interiorDrawMask,
            });
          }
        } else applyWhiteOutline(frame.data, info.width, info.height, seed, options);
        await writeFrame(encoder.stdin, frame.data);
        writtenFrames += 1;
      };
      const frameWindow = (queue, queueStart, targetIndex, totalFrames) => {
        const window = [];
        for (let offset = -2; offset <= 2; offset += 1) {
          const absoluteIndex = Math.max(0, Math.min(totalFrames - 1, targetIndex + offset));
          window.push(queue[absoluteIndex - queueStart]);
        }
        return window;
      };
      for await (const data of readRawFrames(decoder.stdout, frameSize)) {
        const frameData = Buffer.from(data);
        const cutoff = options.alphaCutoff == null ? -1 : Number(options.alphaCutoff);
        let seed;
        let interiorHole = null;
        if (cutoff >= 255) seed = new Uint8Array(info.width * info.height);
        else if (options.seedMode === "outer-contour-boundary") {
          const captureInteriorHole = options.interiorHoleTemporalMode === "motion-gated-median"
            && options.includeTransparentHoles === true;
          if (captureInteriorHole) interiorHole = new Uint8Array(info.width * info.height);
          seed = outerContourBoundaryMaskFromRgba(frameData, info.width, info.height, {
            alphaThreshold: options.outerContourAlphaThreshold ?? 250,
            darkAlpha: options.darkContourOptions?.darkAlpha,
            darkLuma: options.darkContourOptions?.darkLuma,
            closeGaps: options.darkContourOptions?.closeGaps,
            includeOpaqueBarrier: options.darkContourOptions?.includeOpaqueBarrier,
            darkBoundaryOnly: options.darkContourOptions?.darkBoundaryOnly,
            includeTransparentHoles: options.includeTransparentHoles,
            interiorHoleCloseGaps: options.interiorHoleCloseGaps,
            interiorHoleAlphaMaximum: options.interiorHoleAlphaMaximum,
            interiorHoleUsePersistentMask: options.interiorHoleUsePersistentMask,
            minimumInteriorHoleArea: options.minimumInteriorHoleArea,
            interiorHoleOutput: interiorHole,
          });
        }
        else if (options.seedMode === "alpha-hysteresis") {
          // Capture the contour from decoded source alpha before mutating the
          // RGBA frame; exterior cleanup is only for the pixels we encode.
          seed = alphaHysteresisMaskFromRgba(frameData, info.width, info.height, {
            lowThreshold: Math.max(Number(options.alphaHysteresisLow ?? 225), cutoff),
            highThreshold: Math.max(Number(options.alphaHysteresisHigh ?? 250), cutoff + 1),
            connectivity: options.alphaHysteresisConnectivity,
            weakLumaMax: options.alphaHysteresisWeakLumaMax,
          });
        } else {
          seed = options.outlineMode === "uniform-distance"
            ? opaqueMaskFromRgba(frameData, info.width, info.height, options.uniformDistanceAlphaThreshold ?? 16)
            : opaqueMaskFromRgba(frameData, info.width, info.height);
          if (cutoff >= 250) {
            for (let pixel = 0, alphaOffset = 3; pixel < seed.length; pixel += 1, alphaOffset += 4) {
              if (frameData[alphaOffset] <= cutoff) seed[pixel] = 0;
            }
          }
        }
        if (interiorHole && options.interiorHoleComponentStateOptions?.enabled === true) {
          const stabilizedHoles = stabilizeSmallHoleComponents(
            interiorHole,
            info.width,
            info.height,
            sourceInteriorHoleState,
            options.interiorHoleComponentStateOptions,
          );
          sourceInteriorHoleState = stabilizedHoles.state;
          interiorHole = stabilizedHoles.mask;
        }
        applyAlphaCutoff(frameData, info, options);
        for (let regionIndex = 0; regionIndex < staticSeedRegions.length; regionIndex += 1) {
          applyStaticSeedRegion(seed, staticSeedMasks[regionIndex], info.width, staticSeedRegions[regionIndex]);
        }
        pendingFrames.push({ data: frameData, sourceAlpha: extractAlpha(frameData, info.width * info.height), seed, interiorHole });
        frameCount += 1;
        if (pendingFrames.length < 5) continue;
        if (!writtenFrames) {
          for (let targetIndex = 0; targetIndex < 3; targetIndex += 1) {
            await writeMedianFrame(pendingFrames[targetIndex], frameWindow(pendingFrames, 0, targetIndex, pendingFrames.length));
          }
          pendingFrames.shift();
          pendingStart = 1;
          continue;
        }
        const targetIndex = writtenFrames;
        const localIndex = targetIndex - pendingStart;
        await writeMedianFrame(pendingFrames[localIndex], frameWindow(pendingFrames, pendingStart, targetIndex, frameCount));
        pendingFrames.shift();
        pendingStart += 1;
      }
      if (!frameCount) throw new Error("素材中没有可处理的视频帧。");
      if (!writtenFrames) {
        for (let targetIndex = 0; targetIndex < frameCount; targetIndex += 1) {
          await writeMedianFrame(pendingFrames[targetIndex], frameWindow(pendingFrames, 0, targetIndex, frameCount));
        }
      } else {
        while (writtenFrames < frameCount) {
          const targetIndex = writtenFrames;
          const localIndex = targetIndex - pendingStart;
          await writeMedianFrame(pendingFrames[localIndex], frameWindow(pendingFrames, pendingStart, targetIndex, frameCount));
          pendingFrames.shift();
          pendingStart += 1;
        }
      }
    } else {
    for await (const data of readRawFrames(decoder.stdout, frameSize)) {
      const frameData = Buffer.from(data);
      if (options.profile === "sprite-import") {
        frameCount++;
        removeFlatSpriteBackground(frameData, info.width, info.height);
        await writeFrame(encoder.stdin, applySpriteOutline(frameData, info.width, info.height, options.radius));
        continue;
      }
      let seed = null;
      if (options.seedMode === "outer-contour-boundary") {
        seed = outerContourBoundaryMaskFromRgba(frameData, info.width, info.height, {
          alphaThreshold: options.outerContourAlphaThreshold ?? 250,
          darkAlpha: options.darkContourOptions?.darkAlpha,
          darkLuma: options.darkContourOptions?.darkLuma,
          closeGaps: options.darkContourOptions?.closeGaps,
          includeOpaqueBarrier: options.darkContourOptions?.includeOpaqueBarrier,
          darkBoundaryOnly: options.darkContourOptions?.darkBoundaryOnly,
          hollowDarkContour: options.darkContourOptions?.hollowDarkContour,
          hollowDarkContourRadius: options.darkContourOptions?.hollowDarkContourRadius,
          hollowDarkContourMinimumTransparent: options.darkContourOptions?.hollowDarkContourMinimumTransparent,
          hollowDarkContourAlphaMaximum: options.darkContourOptions?.hollowDarkContourAlphaMaximum,
          includeTransparentHoles: options.includeTransparentHoles,
          interiorHoleAlphaMaximum: options.interiorHoleAlphaMaximum,
        });
      } else if (options.seedMode === "alpha-hysteresis") {
        const cutoff = options.alphaCutoff == null ? -1 : Number(options.alphaCutoff);
        if (cutoff >= 255) seed = new Uint8Array(info.width * info.height);
        else {
          const lowThreshold = Math.max(Number(options.alphaHysteresisLow ?? 225), cutoff);
          const highThreshold = Math.max(Number(options.alphaHysteresisHigh ?? 250), cutoff + 1);
          seed = alphaHysteresisMaskFromRgba(frameData, info.width, info.height, {
            lowThreshold,
            highThreshold,
            connectivity: options.alphaHysteresisConnectivity,
            weakLumaMax: options.alphaHysteresisWeakLumaMax,
          });
        }
      }
      applyAlphaCutoff(frameData, info, options);
      if (options.alphaBandNormalize && !options.preserveSourcePixels) {
        const band = options.alphaBandNormalize;
        normalizeAlphaBand(frameData, band.lower, band.upper, band.value);
      }
      if (!seed) seed = opaqueMaskFromRgba(frameData, info.width, info.height);
      const frame = { data: frameData, seed };
      for (let regionIndex = 0; regionIndex < staticSeedRegions.length; regionIndex += 1) {
        applyStaticSeedRegion(frame.seed, staticSeedMasks[regionIndex], info.width, staticSeedRegions[regionIndex]);
      }
      frameCount += 1;
      if (options.outlineMode === "uniform-distance") {
        const opaque = opaqueMaskFromRgba(frame.data, info.width, info.height, options.uniformDistanceAlphaThreshold ?? 16);
        removeSmallMaskComponents(opaque, info.width, info.height, options.uniformDistanceMinimumComponentArea ?? 1);
        const support = options.connectedAlphaSupport === true
          ? connectedAlphaSupportMaskFromRgba(frame.data, info.width, info.height, {
            seedMask: opaque,
            lowThreshold: options.connectedAlphaSupportLowThreshold ?? 24,
            maxWeakDistance: options.connectedAlphaSupportDistance ?? 2,
            connectivity: options.connectedAlphaSupportConnectivity ?? 8,
          })
          : opaque;
        applyUniformDistanceOutline(frame.data, info.width, info.height, support, options.uniformDistanceRadius ?? 8, {
          ...options,
          ...(support === opaque ? {} : { supportBaseMask: opaque }),
        });
        await writeFrame(encoder.stdin, frame.data);
        continue;
      }
      if (options.outlineMode === "centroid-scaled") {
        applyCentroidScaledOutline(frame.data, info.width, info.height, opaqueMaskFromRgba(frame.data, info.width, info.height, options.opaqueAlphaGuard ?? 250), options.centroidScale ?? 1.08, options);
        await writeFrame(encoder.stdin, frame.data);
        continue;
      }
      if (options.distanceOnly === true) {
        applyPureDistanceOutline(frame.data, info.width, info.height, frame.seed, options.radius, options);
        await writeFrame(encoder.stdin, frame.data);
        continue;
      }
      if (!animated) {
        applyWhiteOutline(frame.data, info.width, info.height, frame.seed, options);
        await writeFrame(encoder.stdin, frame.data);
        continue;
      }
      if (!current) {
        current = frame;
        continue;
      }
      if (!previous) {
        const stable = options.temporalMedian === false ? current.seed : temporalMask(current.seed, current.seed, frame.seed, info.width, info.height, temporalOptions);
        finalizeAnimatedFrame(current, stable, info, options);
        await writeFrame(encoder.stdin, current.data);
        previous = current;
        current = frame;
        continue;
      }
      const stable = options.temporalMedian === false ? current.seed : temporalMask(previous.seed, current.seed, frame.seed, info.width, info.height, temporalOptions);
      finalizeAnimatedFrame(current, stable, info, options);
      await writeFrame(encoder.stdin, current.data);
      previous = current;
      current = frame;
    }
    if (!frameCount) throw new Error("素材中没有可处理的视频帧。");
    if (animated && current) {
      const stable = previous && options.temporalMedian !== false ? temporalMask(previous.seed, current.seed, current.seed, info.width, info.height, temporalOptions) : current.seed;
      finalizeAnimatedFrame(current, stable, info, options);
      await writeFrame(encoder.stdin, current.data);
    }
    }
    encoder.stdin.end();
    await Promise.all([decoderDone, encoderDone]);
  } catch (error) {
    decoder.kill(); encoder.kill();
    await Promise.allSettled([decoderDone, encoderDone]);
    throw error;
  }
}

export async function processAsset(inputPath, outputPath, options = {}) {
  const input = resolve(inputPath); const output = resolve(outputPath);
  if (!existsSync(input)) throw new Error(`素材不存在: ${input}`);
  mkdirSync(dirname(output), { recursive: true });
  const ext = extname(output).toLowerCase();
  if (ext !== ".webm" && ext !== ".png") throw new Error("描边结果仅支持 WebM 或 PNG 输出。");
  const temporary = `${output}.processing-${process.pid}-${Date.now()}${ext}`;
  const animated = ext === ".webm";
  try {
    const info = await inputInfo(ffmpegPath(), input);
    if (animated && !info.decoder) throw new Error("仅支持 VP8/VP9 WebM 动画素材。");
    await processRawAsset(input, temporary, info, resolveOutlineOptions(options), animated);
    // The output is always a derived asset. Keep an older generated copy
    // recoverable until the new result has been moved into place.
    const backup = `${output}.previous-${process.pid}-${Date.now()}`;
    const hadPrevious = existsSync(output);
    if (hadPrevious) renameSync(output, backup);
    try {
      renameSync(temporary, output);
      if (hadPrevious) rmSync(backup, { force: true });
    } catch (error) {
      if (hadPrevious && existsSync(backup) && !existsSync(output)) renameSync(backup, output);
      throw error;
    }
  }
  catch (error) { try { rmSync(temporary, { force: true }); } catch {} throw error; }
  return output;
}

export function defaultOutlinedPath(inputPath) {
  const ext = extname(inputPath); return resolve(dirname(inputPath), `${basename(inputPath, ext)}_outlined_stable${ext}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [input, output = defaultOutlinedPath(input), radius, profile] = process.argv.slice(2);
  if (!input) { console.error("usage: process-asset-outline.mjs <input> [output] [radius] [task215]"); process.exit(2); }
  processAsset(input, output, { radius, profile }).then((file) => console.log(file)).catch((error) => { console.error(error.message); process.exit(1); });
}
