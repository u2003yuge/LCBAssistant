#!/usr/bin/env node
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
const source = resolve(root, "assets/operators/warfarin_holiday/relax.webm");
const variants = [
  { id: "239", label: "239 Alpha 滞回 + 跨帧处理", file: "outputs/task236-warfarin/relax-239-hysteresis-seed-8px.webm" },
  { id: "240e", label: "240E 逐帧 Alpha 滞回", file: "outputs/task236-warfarin/relax-240e-perframe-hysteresis.webm" },
  { id: "240f", label: "240F 运动门控种子中值", file: "outputs/task236-warfarin/relax-240f-motion-gated-distance.webm" },
  { id: "240g", label: "240G 运动门控状态去抖", file: "outputs/task236-warfarin/relax-240g-state-debounce.webm" },
  { id: "240h", label: "240H 连贯运动门控状态去抖", file: "outputs/task236-warfarin/relax-240h-coherent-motion-gate.webm" },
  { id: "241a", label: "241A 外部黑线边界 + 不闭合缝隙", file: "outputs/task236-warfarin/relax-241a-black-contour-cleanup.webm" },
  { id: "241b", label: "241B 黑线外边界 + 仅小缺口闭合", file: "outputs/task236-warfarin/relax-241b-black-contour-gap-repair.webm" },
  { id: "241c", label: "241C 黑线边界 + 连贯运动门控", file: "outputs/task236-warfarin/relax-241c-black-contour-stable.webm" },
  { id: "241d", label: "241D 黑线外部清理 + 240H 稳定轮廓", file: "outputs/task236-warfarin/relax-241d-black-clean-h-stable.webm" },
  { id: "241e", label: "241E 闭合黑线外清除 + 240H 稳定轮廓", file: "outputs/task236-warfarin/relax-241e-closed-black-clean-h-stable.webm" },
  { id: "241f", label: "241F 纯黑线闭合外轮廓 + 状态去抖", file: "outputs/task236-warfarin/relax-241f-black-loop-boundary.webm" },
  { id: "242", label: "242 持续透明窄缝保留 + 241C", file: "outputs/task236-warfarin/relax-242-persistent-gaps.webm" },
  { id: "243", label: "243 内洞与外轮廓 + 持续透明窄缝", file: "outputs/task236-warfarin/relax-243-enclosed-holes-v2.webm" },
  { id: "244", label: "244 外轮廓与内洞分层，限制内洞白边厚度", file: "outputs/task236-warfarin/relax-244-separated-hole-outline.webm" },
  { id: "245", label: "245 当前帧封闭洞 + 完整内沿描边", file: "outputs/task236-warfarin/relax-245-complete-interior-holes.webm" },
  { id: "246", label: "246 五帧运动门控洞区共识 + 完整内沿描边", file: "outputs/task236-warfarin/relax-246-motion-gated-holes.webm" },
  { id: "247", label: "247 实体轮廓种子 + 五帧洞区共识", file: "outputs/task236-warfarin/relax-247-alpha-contour-holes.webm" },
  { id: "248", label: "248 连续两帧确认 + 连贯运动释放", file: "outputs/task236-warfarin/relax-248-coherent-alpha-stability.webm" },
  { id: "249", label: "249 邻接运动确认 + 原位状态释放", file: "outputs/task236-warfarin/relax-249-local-motion-release.webm" },
  { id: "250", label: "250 种子与洞区共同做运动门控中值", file: "outputs/task236-warfarin/relax-250-motion-gated-seed-median.webm" },
  { id: "251", label: "251 黑线边界 + 中等运动门控中值", file: "outputs/task236-warfarin/relax-251-balanced-motion-gate.webm" },
  { id: "252", label: "252 两帧确认边缘种子 + 五帧窗口", file: "outputs/task236-warfarin/relax-252-relaxed-seed-consensus.webm" },
  { id: "253", label: "253 连贯运动共识 + 当前外部透明区域", file: "outputs/task236-warfarin/relax-253-coherent-motion-consensus.webm" },
  { id: "254", label: "254 完整轮廓覆盖优先", file: "outputs/task236-warfarin/relax-254-full-coverage.webm" },
  { id: "255", label: "255 原始拓扑判断 + 当前帧内洞边界", file: "outputs/task236-warfarin/relax-255-closed-loop-current.webm" },
  { id: "256", label: "256 完整外沿 + 内洞运动共识", file: "outputs/task236-warfarin/relax-256-loop-motion-consensus.webm" },
  { id: "257", label: "257 黑轮廓 + 低 alpha 闭环内洞共识", file: "outputs/task236-warfarin/relax-257-hollow-contour-ring.webm" },
  { id: "258", label: "258 小空洞局部二帧滞回", file: "outputs/task236-warfarin/relax-258-small-hollow-hysteresis.webm" },
  { id: "259", label: "259 小空洞跨帧空间连续性", file: "outputs/task236-warfarin/relax-259-small-hole-continuity.webm" },
  { id: "260", label: "260 小空洞逐帧开关滞回", file: "outputs/task236-warfarin/relax-260-small-hole-temporal-hysteresis.webm" },
  { id: "261", label: "261 小空洞运动容忍共识", file: "outputs/task236-warfarin/relax-261-motion-tolerant-hole-consensus.webm" },
  { id: "262", label: "262 小空洞五帧三帧确认", file: "outputs/task236-warfarin/relax-262-small-hole-three-of-five.webm" },
  { id: "263", label: "263 小空洞质心追踪滞回", file: "outputs/task236-warfarin/relax-263-tracked-small-holes.webm" },
  { id: "264", label: "264 连通块重心等比缩放", file: "outputs/task236-warfarin/relax-264-centroid-scaled.webm" },
  { id: "265", label: "265 重心缩放 + 局部膨胀平滑", file: "outputs/task236-warfarin/relax-265-centroid-dilated-smooth.webm" },
  { id: "266", label: "266 重心缩放 + 各向同性欧氏扩张", file: "outputs/task236-warfarin/relax-266-centroid-euclidean.webm" },
  { id: "267", label: "267 欧氏距离均匀 8px 描边", file: "outputs/task236-warfarin/relax-267-uniform-8px.webm" },
  { id: "268", label: "268 低阈值连通源轮廓 + 均匀 8px 描边", file: "outputs/task236-warfarin/relax-268-uniform-8px-connected.webm" },
  { id: "269", label: "269 五帧运动门控 + 无损均匀 8px 描边", file: "outputs/task236-warfarin/relax-269-uniform-8px-temporal.webm" },
  { id: "270", label: "270 VP9 黑色边缘清理 + 透明区白色底色", file: "outputs/task236-warfarin/relax-270-vp9-fringe-clean.webm" },
];
const focused241 = process.argv.includes("--focused-241");
const focused242 = process.argv.includes("--focused-242");
const focused243 = process.argv.includes("--focused-243");
const focused244 = process.argv.includes("--focused-244");
const focused245 = process.argv.includes("--focused-245");
const focused246 = process.argv.includes("--focused-246");
const focused247 = process.argv.includes("--focused-247");
const focused248 = process.argv.includes("--focused-248");
const focused249 = process.argv.includes("--focused-249");
const focused250 = process.argv.includes("--focused-250");
const focused251 = process.argv.includes("--focused-251");
const focused252 = process.argv.includes("--focused-252");
const focused253 = process.argv.includes("--focused-253");
const focused255 = process.argv.includes("--focused-255");
const focused256 = process.argv.includes("--focused-256");
const focused257 = process.argv.includes("--focused-257");
const focused258 = process.argv.includes("--focused-258");
const focused259 = process.argv.includes("--focused-259");
const focused260 = process.argv.includes("--focused-260");
const focused261 = process.argv.includes("--focused-261");
const focused262 = process.argv.includes("--focused-262");
const focused263 = process.argv.includes("--focused-263");
const focused264 = process.argv.includes("--focused-264");
const focused265 = process.argv.includes("--focused-265");
const focused266 = process.argv.includes("--focused-266");
const focused267 = process.argv.includes("--focused-267");
const focused268 = process.argv.includes("--focused-268");
const focused269 = process.argv.includes("--focused-269");
const focused270 = process.argv.includes("--focused-270");
const focused = focused241 || focused242 || focused243 || focused244 || focused245 || focused246 || focused247 || focused248 || focused249 || focused250 || focused251 || focused252 || focused253 || focused255 || focused256 || focused257 || focused258 || focused259 || focused260 || focused261 || focused262 || focused263 || focused264 || focused265;
const selectedVariants = focused270
  ? variants.filter((variant) => ["258", "269", "270"].includes(variant.id))
  : focused269
  ? variants.filter((variant) => ["241c", "258", "268", "269"].includes(variant.id))
  : focused268
  ? variants.filter((variant) => ["241c", "258", "267", "268"].includes(variant.id))
  : focused267
  ? variants.filter((variant) => ["241c", "258", "266", "267"].includes(variant.id))
  : focused266
  ? variants.filter((variant) => ["241c", "258", "265", "266"].includes(variant.id))
  : focused265
  ? variants.filter((variant) => ["241c", "258", "264", "265"].includes(variant.id))
  : focused264
  ? variants.filter((variant) => ["241c", "258", "263", "264"].includes(variant.id))
  : focused263
  ? variants.filter((variant) => ["241c", "258", "261", "263"].includes(variant.id))
  : focused262
  ? variants.filter((variant) => ["241c", "258", "261", "262"].includes(variant.id))
  : focused261
  ? variants.filter((variant) => ["241c", "258", "260", "261"].includes(variant.id))
  : focused260
  ? variants.filter((variant) => ["241c", "258", "259", "260"].includes(variant.id))
  : focused259
  ? variants.filter((variant) => ["241c", "256", "257", "258", "259"].includes(variant.id))
  : focused258
  ? variants.filter((variant) => ["241c", "256", "257", "258"].includes(variant.id))
  : focused257
  ? variants.filter((variant) => ["241c", "254", "256", "257"].includes(variant.id))
  : focused256
  ? variants.filter((variant) => ["241c", "254", "255", "256"].includes(variant.id))
  : focused255
  ? variants.filter((variant) => ["241c", "254", "255"].includes(variant.id))
  : focused253
  ? variants.filter((variant) => ["241c", "245", "250", "253"].includes(variant.id))
  : focused252
    ? variants.filter((variant) => ["241c", "245", "250", "252"].includes(variant.id))
  : focused251
    ? variants.filter((variant) => ["241c", "245", "250", "251"].includes(variant.id))
  : focused250
    ? variants.filter((variant) => ["241c", "245", "246", "250"].includes(variant.id))
  : focused249
    ? variants.filter((variant) => ["241c", "245", "247", "249"].includes(variant.id))
  : focused248
    ? variants.filter((variant) => ["241c", "245", "247", "248"].includes(variant.id))
  : focused247
    ? variants.filter((variant) => ["241c", "245", "246", "247"].includes(variant.id))
  : focused246
    ? variants.filter((variant) => ["241c", "245", "246"].includes(variant.id))
  : focused245
  ? variants.filter((variant) => ["241c", "243", "244", "245"].includes(variant.id))
  : focused244
  ? variants.filter((variant) => ["241c", "243", "244"].includes(variant.id))
  : focused243
  ? variants.filter((variant) => ["241c", "242", "243"].includes(variant.id))
  : focused242
  ? variants.filter((variant) => ["240h", "241c", "242"].includes(variant.id))
  : focused241
    ? variants.filter((variant) => ["239", "240h", "241e", "241f"].includes(variant.id))
    : variants;
const regions = [
  { id: "cuff", x: 480, y: 520, width: 120, height: 160 },
  { id: "hair", x: 395, y: 340, width: 230, height: 300 },
  { id: "hair-crossings", x: 430, y: 390, width: 180, height: 170 },
  { id: "skirt", x: 420, y: 600, width: 180, height: 150 },
  { id: "hair-lower-body-gap", x: 500, y: 560, width: 100, height: 200 },
  { id: "inner-void", x: 450, y: 600, width: 150, height: 190 },
];
const width = 1000;
const height = 1000;
const frameSize = width * height * 4;

async function* readRgbaFrames(file, codec) {
  const args = ["-hide_banner", "-loglevel", "error"];
  if (codec) args.push("-c:v", codec);
  args.push("-i", file, "-map", "0:v:0", "-vsync", "0", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1");
  const decoder = spawn(ffmpeg, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  decoder.stderr.on("data", (chunk) => { stderr = (stderr + chunk.toString()).slice(-4000); });
  const decoderDone = new Promise((resolveCode, reject) => {
    decoder.once("error", reject);
    decoder.once("close", resolveCode);
  });
  decoderDone.catch(() => {});
  let pending = Buffer.alloc(0);
  for await (const chunk of decoder.stdout) {
    pending = pending.length ? Buffer.concat([pending, chunk], pending.length + chunk.length) : chunk;
    while (pending.length >= frameSize) {
      yield pending.subarray(0, frameSize);
      pending = pending.subarray(frameSize);
    }
  }
  const code = await decoderDone;
  if (code !== 0) throw new Error(stderr || `FFmpeg decode failed: ${file}`);
  if (pending.length) throw new Error(`Incomplete frame in ${file}: ${pending.length}/${frameSize}`);
}

function newRegionStats() {
  return Object.fromEntries(regions.map((region) => [region.id, { unchangedSourceSamples: 0, outlineFlips: 0, outlineOnSamples: 0 }]));
}

function hasWhiteOutline(output, sourceFrame, offset) {
  return sourceFrame[offset + 3] <= 225
    && output[offset + 3] >= 240
    && output[offset] >= 240 && output[offset + 1] >= 240 && output[offset + 2] >= 240;
}

function alphaBand(alpha) {
  return alpha > 250 ? 2 : alpha > 225 ? 1 : 0;
}

function darkBand(frame, offset) {
  const luma = frame[offset] * 0.2126 + frame[offset + 1] * 0.7152 + frame[offset + 2] * 0.0722;
  return luma <= 92 ? 1 : 0;
}

function localSegmentationStable(previous, current, x, y) {
  for (let dy = -1; dy <= 1; dy += 1) {
    const ny = y + dy;
    if (ny < 0 || ny >= height) continue;
    for (let dx = -1; dx <= 1; dx += 1) {
      const nx = x + dx;
      if (nx < 0 || nx >= width) continue;
      const offset = (ny * width + nx) * 4;
      if (alphaBand(previous[offset + 3]) !== alphaBand(current[offset + 3])) return false;
      if (darkBand(previous, offset) !== darkBand(current, offset)) return false;
    }
  }
  return true;
}

async function evaluateVariants() {
  const sourceFrames = readRgbaFrames(source, "libvpx");
  const outputFrames = selectedVariants.map((variant) => readRgbaFrames(resolve(root, variant.file), "libvpx-vp9"));
  const previousSource = { value: null };
  const previousOutputs = selectedVariants.map(() => ({ value: null }));
  const stats = selectedVariants.map(() => newRegionStats());
  let frames = 0;
  while (true) {
    const next = await Promise.all([sourceFrames.next(), ...outputFrames.map((iterator) => iterator.next())]);
    const [sourceNext, ...outputNext] = next;
    if (sourceNext.done || outputNext.some((item) => item.done)) {
      if (!sourceNext.done || outputNext.some((item) => !item.done)) throw new Error(`Variant frame count differs from source at ${frames}`);
      break;
    }
    const sourceFrame = sourceNext.value;
    const outputImages = outputNext.map((item) => item.value);
    if (previousSource.value) {
      for (const region of regions) {
        for (let y = region.y; y < region.y + region.height; y += 1) {
          for (let x = region.x; x < region.x + region.width; x += 1) {
            const offset = (y * width + x) * 4;
            if (sourceFrame[offset + 3] > 225 || !localSegmentationStable(previousSource.value, sourceFrame, x, y)) continue;
            for (let variantIndex = 0; variantIndex < selectedVariants.length; variantIndex += 1) {
              const current = stats[variantIndex][region.id];
              current.unchangedSourceSamples += 1;
              const wasOutlined = hasWhiteOutline(previousOutputs[variantIndex].value, previousSource.value, offset);
              const isOutlined = hasWhiteOutline(outputImages[variantIndex], sourceFrame, offset);
              if (wasOutlined !== isOutlined) current.outlineFlips += 1;
              if (isOutlined) current.outlineOnSamples += 1;
            }
          }
        }
      }
    }
    previousSource.value = sourceFrame;
    for (let variantIndex = 0; variantIndex < selectedVariants.length; variantIndex += 1) previousOutputs[variantIndex].value = outputImages[variantIndex];
    frames += 1;
  }
  return selectedVariants.map((variant, variantIndex) => ({
    id: variant.id,
    label: variant.label,
    frames,
    regions: Object.fromEntries(Object.entries(stats[variantIndex]).map(([id, value]) => [id, {
      ...value,
      outlineFlipRatePercent: value.unchangedSourceSamples ? 100 * value.outlineFlips / value.unchangedSourceSamples : 0,
    }])),
  }));
}

const results = await evaluateVariants();
const outputName = focused270 ? "outline-stability-270-focused.json"
  : focused269 ? "outline-stability-269-focused.json"
  : focused268 ? "outline-stability-268-focused.json"
  : focused267 ? "outline-stability-267-focused.json"
  : focused266 ? "outline-stability-266-focused.json"
  : focused265 ? "outline-stability-265-focused.json"
  : focused264 ? "outline-stability-264-focused.json"
  : focused263 ? "outline-stability-263-focused.json"
  : focused262 ? "outline-stability-262-focused.json"
  : focused261 ? "outline-stability-261-focused.json"
  : focused260 ? "outline-stability-260-focused.json"
  : focused259 ? "outline-stability-259-focused.json"
  : focused258 ? "outline-stability-258-focused.json"
  : focused257 ? "outline-stability-257-focused.json"
  : focused256 ? "outline-stability-256-focused.json"
  : focused255 ? "outline-stability-255-focused.json"
  : focused253 ? "outline-stability-253-focused.json"
  : focused252 ? "outline-stability-252-focused.json"
  : focused251 ? "outline-stability-251-focused.json"
  : focused250 ? "outline-stability-250-focused.json"
  : focused249 ? "outline-stability-249-focused.json"
  : focused248 ? "outline-stability-248-focused.json"
  : focused247 ? "outline-stability-247-focused.json"
  : focused245 ? "outline-stability-245-focused.json"
  : focused246 ? "outline-stability-246-focused.json"
  : focused244 ? "outline-stability-244-focused.json"
  : focused243 ? "outline-stability-243-focused.json"
  : focused242 ? "outline-stability-242-focused.json"
  : focused241 ? "outline-stability-241-focused.json" : "outline-stability-240.json";
const output = resolve(root, `outputs/task236-warfarin/${outputName}`);
mkdirSync(resolve(root, "outputs/task236-warfarin"), { recursive: true });
writeFileSync(output, `${JSON.stringify({ source: "assets/operators/warfarin_holiday/relax.webm", method: "white-outline occupancy changes only where the local 3x3 alpha band (>250, 226-250, <=225) and dark-luma class (<=92) stay unchanged across adjacent decoded frames", regions, results }, null, 2)}\n`);
console.log(output);
