import { matchMaaTemplate, prepareIconTemplates, matchIconTemplate } from "./icon-template-matcher.mjs";

// Browser implementation of the MAA fixed-template path. Templates are the
// same 40x50/66x67 crops used by the native matcher; only pixels and explicit
// candidate ROIs cross this boundary.
const MAA_FILES = Object.freeze({
  battleElite: "battle_elite", battleNormal: "battle_normal", battleSavage: "battle_savage",
  duel: "duel", door: "door", employ: "employ", expedition: "expedition",
  hideBattle: "hide_battle", hideInvisible: "hide_invisible", incident: "incident",
  light: "light", portal: "portal", rest: "rest", sacrifice: "sacrifice",
  scrapShop: "scrap_shop", shop: "shop", wish: "wish", empty: "empty", final: "final",
  evacuate: "evacuate", battleMidBossShsgzd: "battle_mid_boss_shsgzd",
  battleMidBossShwksc: "battle_mid_boss_shwksc", battleBossCadejo: "battle_boss_cadejo"
});

function loadImage(url) {
  return new Promise((resolve, reject) => { const image = new Image(); image.onload = () => resolve(image); image.onerror = () => reject(new Error(`无法读取 MAA 模板：${url}`)); image.src = url; });
}

function imageData(image, preserveAlpha = false) {
  const canvas = document.createElement("canvas"); canvas.width = image.naturalWidth || image.width; canvas.height = image.naturalHeight || image.height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!preserveAlpha) { context.fillStyle = "#000"; context.fillRect(0, 0, canvas.width, canvas.height); }
  context.drawImage(image, 0, 0);
  return { width: canvas.width, height: canvas.height, data: context.getImageData(0, 0, canvas.width, canvas.height).data };
}

export function createBrowserMaaTemplateMatcher({ basePath = "assets" } = {}) {
  let preparedPromise = null;
  const prepare = async (templates) => {
    if (preparedPromise) return preparedPromise;
    preparedPromise = (async () => {
      // Keep the MAA path as the default, but honour explicit paths supplied
      // by nodeTemplateRequests().  Those paths point at the large in-game
      // node_color exports and are the browser equivalent of the native
      // matcher receiving the same custom templates.
      const selected = templates.filter((template) => template?.path || MAA_FILES[template.assetKey]).map((template) => ({
        ...template,
        path: template.path || `${basePath.replace(/\/+$/, "")}/recognition/maa/blackflow/${MAA_FILES[template.assetKey]}.png`
      }));
      const decoded = await Promise.all(selected.map(async (template) => ({ template, pixels: imageData(await loadImage(template.path), /nodes[\\/]node_color/i.test(String(template.path || ""))) })));
      const prepared = decoded.map(({ template, pixels }) => ({
        ...template, ...pixels, descriptor: null,
        custom: /nodes[\\/]node_color|nodes\/node_color/i.test(String(template.path || ""))
      }));
      return { all: prepared, custom: prepareIconTemplates(prepared.filter((item) => item.custom)), maa: prepared.filter((item) => !item.custom) };
    })();
    return preparedPromise;
  };
  return {
    async status() { return { available: typeof document !== "undefined", engine: "opencv-maa-template", runtime: "browser-canvas", algorithm: "MAA fixed-template TM_CCOEFF_NORMED equivalent" }; },
    async match({ imageDataUrl, templates = [], candidates = [] }) {
      const started = performance.now();
      try {
        const prepared = await prepare(templates); const image = await loadImage(imageDataUrl); const scene = imageData(image); const matches = [];
        for (const candidate of candidates.slice(0, 64)) {
          const maa = matchMaaTemplate(scene, candidate.roi, prepared.maa, { threshold: 0, searchRadius: 0 });
          const custom = matchIconTemplate(scene, candidate.roi, prepared.custom, { threshold: -1 });
          // Custom exports retain the original alpha-bounded artwork and are
          // more discriminative than tiny MAA crops. Prefer them when their
          // normalized score is competitive, while retaining MAA as a robust
          // fallback for screenshots with heavy glow/compression.
          const customScore = Number(custom?.score ?? -1);
          const maaScore = Number(maa?.score ?? -1);
          if (custom && customScore >= maaScore - .04) matches.push({ candidateId: candidate.id, templateId: custom.templateId, assetKey: custom.assetKey, score: customScore, method: "maa-node_color-ncc", inliers: 0, matches: 0, x: candidate.roi.x, y: candidate.roi.y, width: candidate.roi.width, height: candidate.roi.height });
          else if (maa) matches.push({ candidateId: candidate.id, templateId: maa.templateId, assetKey: maa.assetKey, score: maa.score, method: "maa-matchTemplate", inliers: 0, matches: 0, x: maa.x, y: maa.y, width: maa.width, height: maa.height });
        }
        const elapsedMs = Math.round((performance.now() - started) * 100) / 100;
        return { available: true, engine: "opencv-maa-template", runtime: "browser-canvas", algorithm: "MAA fixed-template TM_CCOEFF_NORMED equivalent", elapsedMs, templateMatchMs: elapsedMs, workers: 1, matches };
      } catch (error) { return { available: false, engine: "opencv-maa-template", runtime: "browser-canvas", algorithm: "MAA fixed-template TM_CCOEFF_NORMED equivalent", elapsedMs: Math.round((performance.now() - started) * 100) / 100, templateMatchMs: 0, workers: 0, matches: [], reason: error.message }; }
    },
    dispose() { preparedPromise = null; }
  };
}
