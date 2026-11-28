import { CV_NODE_MATCHER_ALGORITHM, emptyCvMatchResult } from "./cv-node-matcher-contract.mjs";

const MIN_GOOD_MATCHES = 4;
const MIN_INLIERS = 4;
const LOWE_RATIO = 0.75;

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`无法读取节点 ORB 模板：${url}`));
    image.src = url;
  });
}

let openCvScriptLoad;

async function openCvRuntime(basePath) {
  if (!window.cv) {
    openCvScriptLoad ||= new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = new URL("vendor/opencv.js", new URL(basePath.replace(/\/+$/, "") + "/", document.baseURI)).href;
      script.onload = resolve;
      script.onerror = () => {
        script.remove();
        openCvScriptLoad = null;
        reject(new Error("浏览器 OpenCV.js 资源加载失败。"));
      };
      document.head.append(script);
    });
    await openCvScriptLoad;
  }
  const initial = window.cv;
  if (!initial) throw new Error("浏览器 OpenCV.js 资源尚未加载。");
  const cv = typeof initial.then === "function" ? await initial : initial;
  if (!cv?.Mat || !cv?.ORB || !cv?.BFMatcher || !cv?.findHomography) {
    throw new Error("当前 OpenCV.js 构建未提供完整 ORB 特征匹配模块。");
  }
  return cv;
}

function deleteAll(items) {
  items.filter(Boolean).forEach((item) => item.delete?.());
}

function imageToMat(cv, image, { compositeBlack = false } = {}) {
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth || image.width;
  canvas.height = image.naturalHeight || image.height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (compositeBlack) { context.fillStyle = "#000"; context.fillRect(0, 0, canvas.width, canvas.height); }
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const rgba = cv.matFromImageData(context.getImageData(0, 0, canvas.width, canvas.height));
  const gray = new cv.Mat(); cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY); rgba.delete();
  return gray;
}

function canvasToGray(cv, canvas) {
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const rgba = cv.matFromImageData(context.getImageData(0, 0, canvas.width, canvas.height));
  const gray = new cv.Mat(); cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY); rgba.delete();
  return gray;
}

function goodMatches(cv, matcher, templateDescriptors, sceneDescriptors, ratio = LOWE_RATIO) {
  if (!templateDescriptors || templateDescriptors.empty() || !sceneDescriptors || sceneDescriptors.empty()) return [];
  const groups = new cv.DMatchVectorVector();
  try {
    matcher.knnMatch(templateDescriptors, sceneDescriptors, groups, 2);
    const result = [];
    for (let index = 0; index < groups.size(); index += 1) {
      const pair = groups.get(index);
      try {
        if (pair.size() < 2) continue;
        const first = pair.get(0); const second = pair.get(1);
        try { if (first.distance < ratio * second.distance) result.push({ queryIdx: first.queryIdx, trainIdx: first.trainIdx }); }
        finally { first.delete?.(); second.delete?.(); }
      } finally { pair.delete(); }
    }
    return result;
  } finally { groups.delete(); }
}

function verifyHomography(cv, templateKeypoints, sceneKeypoints, matches) {
  if (matches.length < MIN_GOOD_MATCHES) return null;
  const source = []; const destination = [];
  matches.forEach((match) => {
    const templatePoint = templateKeypoints.get(match.queryIdx); const scenePoint = sceneKeypoints.get(match.trainIdx);
    try { source.push(templatePoint.pt.x, templatePoint.pt.y); destination.push(scenePoint.pt.x, scenePoint.pt.y); }
    finally { templatePoint.delete?.(); scenePoint.delete?.(); }
  });
  const sourceMat = cv.matFromArray(matches.length, 1, cv.CV_32FC2, source);
  const destinationMat = cv.matFromArray(matches.length, 1, cv.CV_32FC2, destination);
  const inlierMask = new cv.Mat(); let homography = null;
  try {
    homography = cv.findHomography(sourceMat, destinationMat, cv.RANSAC, 3, inlierMask);
    if (!homography || homography.empty()) return null;
    let inliers = 0; for (let index = 0; index < inlierMask.data.length; index += 1) inliers += inlierMask.data[index] ? 1 : 0;
    if (inliers < MIN_INLIERS) return null;
    return { inliers, score: Math.round(inliers / matches.length * 10000) / 10000, homography: Array.from(homography.data64F || homography.data32F || []) };
  } finally { deleteAll([sourceMat, destinationMat, inlierMask, homography]); }
}

export function createBrowserOrbMatcher({ basePath = "assets" } = {}) {
  let runtimePromise = null;
  let templatePromise = null;
  const getRuntime = () => {
    if (!runtimePromise) runtimePromise = openCvRuntime(basePath).catch((error) => {
      runtimePromise = null;
      throw error;
    });
    return runtimePromise;
  };
  const prepareTemplates = async (templates) => {
    if (templatePromise) return templatePromise;
    templatePromise = (async () => {
      const cv = await getRuntime(); const orb = cv.ORB.create ? cv.ORB.create(1000, 1.2, 8, 31, 0, 2, cv.ORB_HARRIS_SCORE, 31, 8) : new cv.ORB(1000, 1.2, 8, 31, 0, 2, cv.ORB_HARRIS_SCORE, 31, 8);
      try {
        const prepared = [];
        // Decode image assets concurrently; descriptor extraction stays on the
        // single OpenCV.js runtime to avoid racing WASM heap operations.
        const decoded = await Promise.all(templates.map(async (template) => ({
          template,
          image: await loadImage(template.path.startsWith("assets/") ? template.path : `${basePath.replace(/\/+$/, "")}/${template.path}`)
        })));
        for (const { template, image } of decoded) {
          const gray = imageToMat(cv, image, { compositeBlack: true }); const mask = new cv.Mat(); const keypoints = new cv.KeyPointVector(); const descriptors = new cv.Mat();
          try { orb.detectAndCompute(gray, mask, keypoints, descriptors); }
          finally { deleteAll([gray, mask]); }
          if (keypoints.size() >= MIN_GOOD_MATCHES && !descriptors.empty()) prepared.push({ ...template, keypoints, descriptors });
          else deleteAll([keypoints, descriptors]);
        }
        return { cv, orb: null, templates: prepared };
      } finally { orb.delete(); }
    })();
    return templatePromise;
  };
  return {
    async status() {
      try { await getRuntime(); return { available: true, engine: "opencvjs-orb", runtime: "browser-wasm", algorithm: CV_NODE_MATCHER_ALGORITHM }; }
      catch (error) { return { ...emptyCvMatchResult(error.message), runtime: "browser-wasm" }; }
    },
    async match({ imageDataUrl, templates, candidates }) {
      const startedAt = performance.now();
      try {
        const prepared = await prepareTemplates(templates);
        const image = await loadImage(imageDataUrl); const canvas = document.createElement("canvas"); canvas.width = image.width; canvas.height = image.height;
        canvas.getContext("2d", { willReadFrequently: true }).drawImage(image, 0, 0);
        const scene = canvasToGray(prepared.cv, canvas); const matcher = new prepared.cv.BFMatcher(prepared.cv.NORM_HAMMING, false);
        const orb = prepared.cv.ORB.create ? prepared.cv.ORB.create(1000, 1.2, 8, 31, 0, 2, prepared.cv.ORB_HARRIS_SCORE, 31, 8) : new prepared.cv.ORB(1000, 1.2, 8, 31, 0, 2, prepared.cv.ORB_HARRIS_SCORE, 31, 8);
        try {
          const matches = [];
          const work = candidates.slice(0, 80);
          let processed = 0;
          for (const candidate of work) {
            const roi = candidate.roi; const x = Math.max(0, Math.round(roi.x)); const y = Math.max(0, Math.round(roi.y)); const width = Math.min(scene.cols - x, Math.max(1, Math.round(roi.width))); const height = Math.min(scene.rows - y, Math.max(1, Math.round(roi.height)));
            if (width < 16 || height < 16) continue;
            const patch = scene.roi(new prepared.cv.Rect(x, y, width, height)); const keypoints = new prepared.cv.KeyPointVector(); const descriptors = new prepared.cv.Mat();
            try {
              const mask = new prepared.cv.Mat();
              try { orb.detectAndCompute(patch, mask, keypoints, descriptors); }
              finally { mask.delete(); }
              let best = null; const bestPlayer = new Map();
              for (const template of prepared.templates) {
                const playerTemplate = String(template.assetKey || "").startsWith("player");
                const ratio = template.assetKey === "playerCursorTip" ? .82 : playerTemplate ? .8 : LOWE_RATIO;
                const good = goodMatches(prepared.cv, matcher, template.descriptors, descriptors, ratio); const verified = verifyHomography(prepared.cv, template.keypoints, keypoints, good);
                if (!verified) continue;
                const found = { candidateId: candidate.id, templateId: template.id, assetKey: template.assetKey, x, y, width, height, matches: good.length, ...verified };
                if (playerTemplate) {
                  const previous = bestPlayer.get(template.assetKey);
                  if (!previous || (found.inliers > previous.inliers || found.inliers === previous.inliers && found.score > previous.score)) bestPlayer.set(template.assetKey, found);
                } else if (!best || (found.inliers > best.inliers || found.inliers === best.inliers && found.score > best.score)) best = found;
              }
              if (best) matches.push(best);
              matches.push(...bestPlayer.values());
            } finally { deleteAll([patch, keypoints, descriptors]); }
            processed += 1;
            // Yield between small batches so importing a screenshot does not
            // monopolize the browser event loop. Desktop native matching uses
            // real worker threads; browser WASM remains single-runtime.
            if (processed % 8 === 0) await Promise.resolve();
          }
          const elapsedMs = Math.round((performance.now() - startedAt) * 100) / 100;
          return { available: true, engine: "opencvjs-orb", runtime: "browser-wasm", algorithm: CV_NODE_MATCHER_ALGORITHM, elapsedMs, templateMatchMs: elapsedMs, workers: 1, matches };
        } finally { deleteAll([scene, matcher, orb]); }
      } catch (error) {
        return { ...emptyCvMatchResult(`浏览器 OpenCV.js ORB 调用失败：${error.message}`), runtime: "browser-wasm", elapsedMs: Math.round((performance.now() - startedAt) * 100) / 100 };
      }
    },
    dispose() {
      templatePromise?.then((prepared) => prepared.templates.forEach((item) => deleteAll([item.keypoints, item.descriptors]))).catch(() => {});
      templatePromise = null; runtimePromise = null;
    }
  };
}
