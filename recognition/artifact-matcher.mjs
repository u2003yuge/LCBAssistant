import defaultConfig from "../config/artifact-recognition.json" with { type: "json" };
import { clamp, confidence } from "./contracts.mjs";

const FEATURE_SIZE = 24;

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`无法读取加工品模板：${url}`));
    image.src = url;
  });
}

function hueBin(r, g, b) {
  const maximum = Math.max(r, g, b); const minimum = Math.min(r, g, b); const delta = maximum - minimum;
  if (maximum < 24 || delta < 18) return 0;
  let hue = maximum === r ? (g - b) / delta : maximum === g ? 2 + (b - r) / delta : 4 + (r - g) / delta;
  hue = (hue * 60 + 360) % 360;
  return 1 + Math.min(11, Math.floor(hue / 30));
}

function featureFromImageData(imageData, { alphaMask = false } = {}) {
  const { data, width, height } = imageData; const histogram = new Float32Array(12); const grid = new Float32Array(FEATURE_SIZE * FEATURE_SIZE); let weight = 0;
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const index = (y * width + x) * 4; const alpha = data[index + 3] / 255;
    if (alphaMask && alpha < .1) continue;
    const r = data[index]; const g = data[index + 1]; const b = data[index + 2];
    const brightness = (r * .2126 + g * .7152 + b * .0722) / 255;
    const saturation = (Math.max(r, g, b) - Math.min(r, g, b)) / Math.max(1, Math.max(r, g, b));
    const pixelWeight = alphaMask ? alpha : clamp((brightness - .06) * (0.25 + saturation), 0, 1);
    if (pixelWeight <= .01) continue;
    histogram[hueBin(r, g, b)] += pixelWeight;
    const gx = Math.min(FEATURE_SIZE - 1, Math.floor(x / width * FEATURE_SIZE)); const gy = Math.min(FEATURE_SIZE - 1, Math.floor(y / height * FEATURE_SIZE));
    grid[gy * FEATURE_SIZE + gx] += pixelWeight * (.35 + brightness);
    weight += pixelWeight;
  }
  if (weight) { for (let index = 0; index < histogram.length; index += 1) histogram[index] /= weight; const gridWeight = grid.reduce((sum, item) => sum + item, 0) || 1; for (let index = 0; index < grid.length; index += 1) grid[index] /= gridWeight; }
  return { histogram, grid, weight };
}

function similarity(first, second) {
  if (!first.weight || !second.weight) return 0;
  let histogramDistance = 0; let gridDistance = 0;
  for (let index = 0; index < first.histogram.length; index += 1) histogramDistance += Math.abs(first.histogram[index] - second.histogram[index]);
  for (let index = 0; index < first.grid.length; index += 1) gridDistance += Math.abs(first.grid[index] - second.grid[index]);
  return clamp(1 - histogramDistance * .9 - gridDistance * 2.2);
}

function imageDataAt(context, region) {
  const size = Math.max(32, Math.min(region.width, region.height)); const scratch = document.createElement("canvas"); scratch.width = FEATURE_SIZE; scratch.height = FEATURE_SIZE;
  const scratchContext = scratch.getContext("2d", { willReadFrequently: true });
  scratchContext.drawImage(context.canvas, region.x, region.y, region.width, region.height, 0, 0, FEATURE_SIZE, FEATURE_SIZE);
  return scratchContext.getImageData(0, 0, FEATURE_SIZE, FEATURE_SIZE);
}

// Templates and target captures use different glow/background treatments. The
// scorer therefore compares color distribution plus a coarse spatial feature,
// rather than requiring exact pixels. It reports unknown below the configured
// threshold so a false movement rule is never fabricated.
export async function createArtifactMatcher({ config = defaultConfig, basePath = "assets" } = {}) {
  const templates = await Promise.all((config.templates || []).map(async (template) => {
    const image = await loadImage(`${String(basePath).replace(/\/+$/, "")}/${template.path}`);
    const canvas = document.createElement("canvas"); canvas.width = FEATURE_SIZE; canvas.height = FEATURE_SIZE;
    const context = canvas.getContext("2d", { willReadFrequently: true }); context.drawImage(image, 0, 0, FEATURE_SIZE, FEATURE_SIZE);
    return { ...template, feature: featureFromImageData(context.getImageData(0, 0, FEATURE_SIZE, FEATURE_SIZE), { alphaMask: true }) };
  }));
  return {
    config,
    match(context, region) {
      const feature = featureFromImageData(imageDataAt(context, region));
      const ranked = templates.map((template) => ({ template, score: similarity(template.feature, feature) })).sort((a, b) => b.score - a.score);
      const best = ranked[0]; const threshold = Number(config.minimumScore || .57);
      if (!best || best.score < threshold) return { ...config.default, templateId: null, region, candidates: ranked.slice(0, 3).map(({ template, score }) => ({ id: template.id, score })), confidence: confidence("unknown", best?.score || 0, "加工品图标未达到模板阈值；保留徒步默认，不套用移动规则") };
      return { ...best.template, templateId: best.template.id, region, candidates: ranked.slice(0, 3).map(({ template, score }) => ({ id: template.id, score })), confidence: confidence(best.score >= .76 ? "confirmed" : "candidate", best.score, "行动力右侧已装载加工品与 M 模板的颜色/形状特征匹配") };
    }
  };
}

export { defaultConfig as ARTIFACT_RECOGNITION_CONFIG };
