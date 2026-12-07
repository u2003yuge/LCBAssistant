import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import puppeteer from "puppeteer-core";
import { HUNTER_DEFINITIONS, createHunter } from "../hunters/index.mjs";
import { resolveHunterRestAnimation } from "../hunters/animation-assets.mjs";

const manifest = JSON.parse(readFileSync("config/assets.json", "utf8"));
const changedAliases = JSON.parse(readFileSync("outputs/hunter-animation-audit/alias-changes.json", "utf8"));
const output = resolve("outputs/hunter-animation-audit"); mkdirSync(output, { recursive: true });
const browser = await puppeteer.launch({ executablePath: process.env.LCB_BROWSER_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true });
const page = await browser.newPage(); const errors = []; const staging = []; const forecasts = []; const actors = [];
page.on("pageerror", (error) => errors.push(error.message));
const command = (text) => page.evaluate((value) => window.LCBCommand.execute(value), text);
const idle = () => page.waitForFunction(() => !window.LCBHunter.getState().hunterAnimating && !window.LCBHunter.getState().playerMoving, { timeout: 30000 });
const definitionFor = (id, unitId) => {
  const definition = manifest.enemies[id];
  return definition.unitAnimations?.[unitId] ? { ...definition, animations: definition.unitAnimations[unitId] }
    : id === "c3" && unitId === "c3-second" ? { ...definition, animations: definition.partnerAnimations } : definition;
};
const checkMedia = (rows, id, visual = {}) => {
  for (const row of rows) {
    const definition = definitionFor(row.hunterId || id, row.unitId);
    const expected = resolveHunterRestAnimation(createHunter(row.hunterId || id), definition.animations, visual);
    assert.ok(row.source.includes(definition.animations[expected].path), `${id}/${row.unitId}: ${row.source} should use ${definition.animations[expected].path}`);
    assert.ok(row.ready >= 2 && row.width > 0 && row.height > 0 && row.duration > 0 && !row.error, `${id}: media decodes`);
    assert.equal(row.loop, true);
    if (id === "knight") assert.equal(row.rate, .9);
  }
};
async function checkActors(id) {
  const definitions = Object.fromEntries(["primary", ...Object.keys(manifest.enemies[id].unitAnimations || {})].map((unitId) => [unitId, definitionFor(id, unitId).animations]));
  await page.waitForFunction((definitions) => [...document.querySelectorAll('.actor-layer .hunter-video:not(.hunter-video-next)')].every((video) => {
    if (!video.getBoundingClientRect().width) return true;
    const asset = definitions[video.dataset.unitId || "primary"]?.[video.dataset.animation];
    return asset && video.getAttribute("src").includes(asset.path) && video.readyState >= 2;
  }), { timeout: 15000 }, definitions);
  const rows = await page.$$eval('.actor-layer .hunter-video:not(.hunter-video-next)', (videos) => videos.filter((video) => video.getBoundingClientRect().width > 0).map((video) => ({ unitId: video.dataset.unitId || "primary", animation: video.dataset.animation, source: video.getAttribute("src"), ready: video.readyState })));
  for (const row of rows) assert.ok(row.source.includes(definitions[row.unitId][row.animation].path));
  if (id === "knight") assert.ok(rows.length && rows.every((row) => row.animation === "move_2" && row.source.includes(manifest.enemies.knight.animations.move_2.path)));
  if (id === "a4") {
    await page.waitForFunction((path) => { const video = document.querySelector("#wangHunterVideo"); return video.src.includes(path) && video.readyState >= 2; }, {}, manifest.enemies.a4.animations.idle.path);
  }
  actors.push({ id, media: rows });
}
async function forecast(id, visual = {}) {
  await page.mouse.move(900, 175);
  const target = await page.evaluate(() => {
    const state = window.LCBHunter.getState(); const nodes = [...document.querySelectorAll("#mapSvg .map-node[data-node]")];
    const positions = new Set(state.units.map((unit) => unit.position));
    const point = (node) => { const hit = node.querySelector(".node-hit"); return { x: hit.cx.baseVal.value, y: hit.cy.baseVal.value }; };
    const hunter = nodes.find((node) => node.dataset.node === state.hunter); const from = hunter ? point(hunter) : { x: 0, y: 0 };
    return nodes.filter((node) => !positions.has(node.dataset.node) && node.dataset.node !== state.player).sort((a, b) => {
      const ap = point(a); const bp = point(b); return Math.hypot(bp.x - from.x, bp.y - from.y) - Math.hypot(ap.x - from.x, ap.y - from.y);
    })[0]?.dataset.node;
  });
  if (target) {
    await page.$eval(`#mapSvg [data-node="${target}"]`, (node) => node.dispatchEvent(new MouseEvent("mouseenter")));
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 650)));
    await page.waitForFunction(() => [...document.querySelectorAll(".hunter-preview-video")].every((video) => video.readyState >= 2), { timeout: 15000 });
  }
  const rows = await page.$$eval(".hunter-preview-video", (videos) => videos.map((video) => ({ unitId: video.dataset.previewUnit, animation: video.dataset.animation,
    source: video.getAttribute("src"), ready: video.readyState, width: video.videoWidth, height: video.videoHeight, duration: video.duration, loop: video.loop, rate: video.playbackRate, error: video.error?.message || null })));
  checkMedia(rows, id, visual);
  const sizes = await page.$$eval(".hunter-preview-video", (videos) => videos.map((video) => {
    const actual = document.querySelector(`.actor-layer [data-hunter-unit="${video.dataset.previewUnit}"] .hunter-video-active`)
      || document.querySelector(`.actor-layer [data-hunter-unit="${video.dataset.previewUnit}"] .hunter-video`);
    const source = video.getAttribute("src");
    return actual?.getAttribute("src") === source ? { actual: actual.getBoundingClientRect().width, preview: video.getBoundingClientRect().width } : null;
  }).filter(Boolean));
  assert.ok(sizes.every((size) => Math.abs(size.actual - size.preview) < .1), `${id}: same animation keeps the map piece's scale`);
  if (id === "knight") {
    assert.ok(rows.length > 0, "the mounted knight has a destination preview");
    assert.ok(rows.every((row) => row.animation === "move_2"));
    await page.screenshot({ path: resolve(output, "mounted-knight-preview.png") });
  }
  const snapshot = { id, visual, target, media: rows, noNodeForecast: rows.length === 0 };
  forecasts.push(snapshot);
  if (target) await page.$eval(`#mapSvg [data-node="${target}"]`, (node) => node.dispatchEvent(new MouseEvent("mouseleave")));
  return snapshot;
}
try {
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto("http://127.0.0.1:4173/?v=current-hunter-animations", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.LCBCommand && document.querySelector("#mapSvg .map-node"));
  for (const { id } of HUNTER_DEFINITIONS) {
    await command(`hunter select ${id}`);
    await page.waitForFunction(() => [...document.querySelectorAll("#hunterStagingTray video")].every((video) => video.readyState >= 2 && video.currentTime > 0));
    const rows = await page.$$eval("#hunterStagingTray video", (videos) => videos.map((video) => ({ unitId: video.dataset.unitId || "primary", animation: video.dataset.animation,
      source: video.getAttribute("src"), ready: video.readyState, width: video.videoWidth, height: video.videoHeight, duration: video.duration, loop: video.loop, rate: video.playbackRate, error: video.error?.message || null })));
    assert.ok(rows.length > 0, `${id} staging piece exists`);
    // Staging playback is free-running; the map/forecast rate is checked below.
    for (const row of rows) {
      const definition = definitionFor(id, row.unitId);
      const expected = resolveHunterRestAnimation(createHunter(id), definition.animations);
      assert.ok(row.source.includes(definition.animations[expected].path), `${id} staging uses current asset`);
      assert.ok(row.ready >= 2 && row.width > 0 && row.loop && !row.error);
      if (id === "knight") assert.equal(row.rate, .9);
    }
    staging.push({ id, media: rows });
    if (staging.length % 10 === 0) console.log(`Decoded staging models ${staging.length}/${HUNTER_DEFINITIONS.length}`);
  }
  await command("view hover-path on");
  await page.$eval("#hunterMoveSpeed", (input) => { input.value = "100"; input.dispatchEvent(new Event("input", { bubbles: true })); });
  for (const { id } of HUNTER_DEFINITIONS) {
    await command(`hunter select ${id} random`); await idle();
    await checkActors(id);
    await forecast(id);
    if (forecasts.length % 10 === 0) console.log(`Checked map forecasts ${forecasts.length}/${HUNTER_DEFINITIONS.length}`);
  }
  for (const [id, turns, visual, clip] of [["charger", 3, { phase: 2 }, "idle_2"], ["b6", 6, { transformed: true }, "idle_02"], ["c8", 1, { mode: "02" }, "b_idle"]]) {
    await command(`hunter select ${id} random`); await idle();
    for (let turn = 0; turn < turns; turn += 1) { await page.evaluate(() => window.LCBHunter.advance({ force: true })); await idle(); }
    await checkActors(id);
    const result = await forecast(id, visual);
    assert.ok(result.media.some((row) => row.animation === clip), `${id} forecasts the active form`);
  }
  await command("hunter select knight random");
  await page.evaluate(async () => {
    const { HUNTER_DEFINITIONS } = await import("./hunters/index.mjs");
    const [gacha, rates] = await Promise.all([fetch("config/gacha.json").then((response) => response.json()), fetch("config/hunter-rates.json").then((response) => response.json())]);
    const disabled = new Set([...(gacha.disabledHunterIds || ["s"]), ...(rates.disabledHunterIds || [])]);
    const pool = HUNTER_DEFINITIONS.filter((definition) => !definition.pendingName && !disabled.has(definition.id));
    const index = pool.findIndex((definition) => definition.id === "knight");
    const original = Math.random;
    try { Math.random = () => (index + .5) / pool.length; document.querySelector("#hunterGachaButton").click(); }
    finally { Math.random = original; }
  });
  await page.waitForFunction(() => document.querySelector("#hunterGachaDialog").open);
  const cards = await page.$$eval('.gacha-hunter[data-hunter-id="knight"] video', (videos) => videos.map((video) => ({ source: video.dataset.src, fallback: video.dataset.fallbackSrc })));
  assert.ok(cards.length > 0);
  assert.ok(cards.every((card) => card.source.includes(manifest.enemies.knight.animations.move_2.path)));
  assert.ok(cards.every((card) => !card.fallback || card.fallback.includes(manifest.enemies.knight.animations.move_2.path)));
  await page.waitForFunction(() => [...document.querySelectorAll('.gacha-hunter[data-hunter-id="knight"] video')].some((video) => video.readyState >= 2 && video.playbackRate === .9));
  await page.evaluate(() => document.querySelector("#hunterGachaDialog").close());
  const paths = [...new Set(changedAliases.map((change) => change.current))];
  const decoded = await page.evaluate(async (paths) => {
    const decoded = []; let index = 0;
    const worker = async () => {
      while (index < paths.length) {
        const path = paths[index++];
        const video = document.createElement("video"); video.muted = true; video.playsInline = true;
        video.style.cssText = "position:fixed;width:1px;height:1px;left:0;top:0;opacity:0";
        document.body.append(video);
        try {
          const ready = new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`${path}: decode timeout`)), 15000);
            video.onloadeddata = () => { clearTimeout(timer); resolve(); };
            video.onerror = () => { clearTimeout(timer); reject(new Error(`${path}: ${video.error?.message}`)); };
          });
          video.src = `assets/${path}`; video.play().catch(() => {}); await ready;
          decoded.push({ path, duration: video.duration, width: video.videoWidth, height: video.videoHeight });
        } finally { video.pause(); video.removeAttribute("src"); video.load(); video.remove(); }
      }
    };
    await Promise.all([worker(), worker(), worker()]); return decoded;
  }, paths);
  assert.ok(decoded.every((media) => media.width > 0 && media.height > 0 && media.duration > 0));
  assert.deepEqual(errors, []);
  const result = { staging, actors, forecasts, decoded, mountedCards: cards.length, errors };
  writeFileSync(resolve(output, "browser-audit.json"), `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify({ stagedHunters: staging.length, actorScenarios: actors.length, forecastScenarios: forecasts.length, changedMediaDecoded: decoded.length, mountedCards: cards.length, errors }));
} finally { await browser.close(); }
