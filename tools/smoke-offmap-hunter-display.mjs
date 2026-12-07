import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import puppeteer from "puppeteer-core";

const config = JSON.parse(readFileSync("config/hunter.json", "utf8"));
const browser = await puppeteer.launch({
  executablePath: process.env.LCB_BROWSER_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  headless: true, args: ["--edge-skip-compat-layer-relaunch"],
});
const page = await browser.newPage(); const errors = []; const results = [];
page.on("pageerror", (error) => errors.push(error.message));
const command = (text) => page.evaluate((value) => window.LCBCommand.execute(value), text);
const state = () => page.evaluate(() => window.LCBHunter.getState());
const idle = () => page.waitForFunction(() => !window.LCBHunter.getState().hunterAnimating && !window.LCBHunter.getState().playerMoving, { timeout: 20000 });
const output = resolve("outputs/offmap-hunter-display"); mkdirSync(output, { recursive: true });
async function checkDisplayPosition(videoSelector) {
  await page.waitForFunction(selector => {
    const canvas = document.querySelector(selector)?.nextElementSibling;
    if (!canvas?.matches(".sprite-frame")) return false;
    return canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data.some((value, i) => i % 4 === 3 && value > 160);
  }, {}, videoSelector);
  const sample = await page.$eval(videoSelector, video => {
    const canvas = video.nextElementSibling;
    const rect = canvas.getBoundingClientRect();
    const viewport = document.querySelector("#mapViewport").getBoundingClientRect();
    const stage = document.querySelector("#mapStage").getBoundingClientRect();
    const display = document.querySelector("#offBoardHunterDisplay").getBoundingClientRect();
    const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    let minX = canvas.width, minY = canvas.height, maxX = 0, maxY = 0;
    for (let index = 3; index < data.length; index += 4) {
      if (data[index] < 160) continue;
      const pixel = (index - 3) / 4;
      const x = pixel % canvas.width, y = Math.floor(pixel / canvas.width);
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + 1); maxY = Math.max(maxY, y + 1);
    }
    return { displayLeft: display.left - stage.left, displayTop: display.top - stage.top,
      viewportLeft: viewport.left - stage.left, width: display.width,
      stageWidth: stage.width,
      top: rect.top + rect.height * minY / canvas.height - display.top,
      left: rect.left + rect.width * minX / canvas.width - display.left,
      right: display.right - rect.left - rect.width * maxX / canvas.width,
      bottom: display.bottom - rect.top - rect.height * maxY / canvas.height };
  });
  if (videoSelector.includes('data-example-hunter="terminal"')) {
    assert.ok(Math.abs(sample.displayTop - 8) < 1, JSON.stringify(sample));
    assert.ok(Math.abs(sample.displayLeft - sample.viewportLeft - 8) < 1, JSON.stringify(sample));
    assert.ok(sample.width <= 225, JSON.stringify(sample));
    assert.ok(sample.top >= -1 && sample.left >= -1 && sample.right >= -1 && sample.bottom >= -1, JSON.stringify(sample));
  } else {
    assert.ok(Math.abs(sample.displayLeft - 8) < 1 && Math.abs(sample.displayTop - 8) < 1, JSON.stringify(sample));
    assert.ok(sample.top >= -1 && sample.left >= -1 && sample.right >= -1 && sample.bottom >= -1, JSON.stringify(sample));
  }
  return sample;
}
async function checkCard(id) {
  assert.equal(await page.$eval("#mapHunterName", (node) => node.textContent), config.hunters[id].displayName);
  assert.equal(await page.$eval("#mapHunterDescription", (node) => node.textContent), config.hunters[id].description.replace(/<br\s*\/?\s*>/gi, "\n"));
  assert.ok(await page.$$eval("#mapHunterAvatars img", (nodes) => nodes.length));
  assert.equal((await state()).hunter, null, "the example must not occupy a real node");
  assert.equal(await page.$$eval(".offmap-hunter-example [data-actor-context], .offmap-hunter-example [data-hunter-unit]", (nodes) => nodes.length), 0);
}
try {
  await page.setViewport({ width: 1440, height: 900 });
  await page.evaluateOnNewDocument(() => localStorage.setItem("lcb-assistant.onboarding.v1", "seen"));
  await page.goto("http://127.0.0.1:4173/?v=offmap-hunter-display", { waitUntil: "domcontentloaded" });
  await page.waitForSelector('#saveMenu [data-save-action="new"]', { timeout: 12000 });
  await page.$eval('#saveMenu [data-save-action="new"]', button => button.click());
  await page.waitForFunction(() => window.LCBCommand && document.querySelector(".map-node"));
  await command("floor 3");
  await command("hunter control auto");
  const boardBounds = () => page.$eval("#mapSvg", svg => {
    const { a, d, e, f } = svg.getScreenCTM();
    return [a, d, e, f];
  });
  for (const id of ["terminal", "black-snake", "summoner"]) {
    await command("reset");
    await command("hunter select proto");
    const initialBounds = await boardBounds();
    await command(`hunter select ${id}`);
    assert.deepEqual(await boardBounds(), initialBounds, "the display must not shift or resize the map");
    assert.equal((await state()).hunterPreparation, true);
    assert.equal(await page.$$eval(".staging-token", (nodes) => nodes.length), 0);
    assert.equal(await page.$eval("#startHunterSession", (node) => node.disabled), false);
    await page.click("#startHunterSession");
    await page.waitForFunction((expected) => {
      const video = document.querySelector(".offmap-example-video");
      return video?.dataset.exampleHunter === expected && video.readyState >= 2;
    }, {}, id);
    if (id === "terminal") {
      const layers = await page.evaluate(() => ({
        display: getComputedStyle(document.querySelector("#offBoardHunterDisplay")).zIndex,
        map: getComputedStyle(document.querySelector("#mapViewport")).zIndex,
      }));
      assert.equal(layers.display, "0");
      assert.equal(layers.map, "1");
    }
    await checkCard(id);
    await page.evaluate(() => { window.__offmapExampleBeforeRedraw = document.querySelector(".offmap-example-video"); });
    await command("view path on");
    await checkCard(id);
    assert.equal(await page.evaluate(() => window.__offmapExampleBeforeRedraw === document.querySelector(".offmap-example-video")), true, "view redraw preserves the playing decoder");
    await command("hunter advance"); await idle();
    await page.waitForFunction(() => document.querySelector(".offmap-example-video")?.readyState >= 2 && !document.querySelector(".offmap-previous"));
    const positions = [];
    for (const [width, height] of [[1440, 900], [1024, 640], [800, 600], [390, 844]]) {
      await page.setViewport({ width, height });
      assert.ok(await page.$eval(".offmap-example-video", v => { const r=v.getBoundingClientRect(); return r.width>0 && r.height>0 && r.right>0 && r.left<innerWidth; }));
      assert.equal(await page.$eval(".offmap-example-video", (video) => video.loop && !video.paused && video.readyState >= 2), true, `${id} video stopped at ${width}x${height}`);
      const videoSelector = id === "terminal" ? '.offmap-example-video[data-example-hunter="terminal"]' : ".offmap-example-video";
      positions.push({ viewportWidth: width, viewportHeight: height, ...await checkDisplayPosition(videoSelector) });
    }
    await page.setViewport({ width: 1024, height: 640 });
    await page.$eval("#mapFullscreenButton", button => button.click());
    const videoSelector = id === "terminal" ? '.offmap-example-video[data-example-hunter="terminal"]' : ".offmap-example-video";
    positions.push({ viewportWidth: 1024, viewportHeight: 640, fullscreen: true, ...await checkDisplayPosition(videoSelector) });
    await page.$eval("#mapFullscreenButton", button => button.click());
    await page.setViewport({ width: 1440, height: 900 });
    await page.screenshot({ path: resolve(output, `${id}.png`) });
    if (id === "terminal") {
      const wave = await page.$eval(".map-effect-terminal-wave", (effect) => {
        const map = effect.ownerSVGElement;
        const nodes = map.querySelector(".map-nodes");
        const actors = map.querySelector(".actor-layer");
        const gridClip = map.querySelector("#effect-map-main rect");
        const gridTop = new DOMPoint(0, gridClip.y.baseVal.value).matrixTransform(map.getScreenCTM()).y;
        return {
          aboveNodes: Boolean(nodes.compareDocumentPosition(effect) & Node.DOCUMENT_POSITION_FOLLOWING),
          belowActors: Boolean(effect.compareDocumentPosition(actors) & Node.DOCUMENT_POSITION_FOLLOWING),
          hasClip: Boolean(effect.closest("[clip-path]")),
          extendsAboveGrid: effect.querySelector(".terminal-wave-run").getBoundingClientRect().top < gridTop,
        };
      });
      assert.deepEqual(wave, { aboveNodes: true, belowActors: true, hasClip: false, extendsAboveGrid: true });
      for (let turn = 2; turn <= 5; turn += 1) { await command("hunter advance"); await idle(); }
      assert.equal((await state()).memory.pursuitTriggered, true);
      await checkCard(id);
      assert.match(await page.$eval("#playerPursuitNotice", (node) => node.textContent), /^已被追猎/);
      await page.screenshot({ path: resolve(output, "terminal-caught.png") });
    }
    results.push({ id, cardRetained: true, animatedExample: true, noNodeOccupied: true, decoderPreserved: true, positions });
  }
  await command("reset");
  assert.equal((await command("hunter select a4")).ok, true);
  const positions = [];
  for (const [width, height] of [[1440, 900], [1024, 640], [800, 600], [390, 844]]) {
    await page.setViewport({ width, height });
    positions.push({ viewportWidth: width, viewportHeight: height, ...await checkDisplayPosition("#wangHunterVideo") });
  }
  assert.equal((await state()).hunter, null);
  results.push({ id: "a4", noNodeOccupied: true, positions });
  await page.setViewport({ width: 1440, height: 900 });
  assert.equal((await command("hunter select lorentz random")).ok, true);
  const lorentz = await page.$eval('.actor-layer [data-hunter-unit="primary"]', token => {
    const hits = [...token.ownerSVGElement.querySelectorAll(".map-nodes .node-hit")];
    const xs = hits.map(hit => hit.cx.baseVal.value);
    const ys = hits.map(hit => hit.cy.baseVal.value);
    const anchor = token.transform.baseVal.getItem(0).matrix;
    return {
      x: anchor.e - (Math.min(...xs) + Math.max(...xs)) / 2,
      y: anchor.f - (Math.min(...ys) + Math.max(...ys)) / 2,
    };
  });
  assert.ok(Math.abs(lorentz.x) < .1 && Math.abs(lorentz.y) < .1, JSON.stringify(lorentz));
  results.push({ id: "lorentz", gridCenterOffset: lorentz });
  await command("hunter select proto random");
  assert.equal(await page.$(".offmap-hunter-example"), null, "switching away removes the old example");
  await command("floor 1");
  await page.waitForFunction(() => document.querySelector("#mapHunterName").textContent === "本层没有追猎者", { timeout: 10000 });
  assert.equal(await page.$(".offmap-hunter-example"), null);
  assert.deepEqual(errors, []);
  writeFileSync(resolve(output, "browser-test.json"), `${JSON.stringify({ results, errors }, null, 2)}\n`);
  console.log(JSON.stringify({ results, errors }));
} finally { await browser.close(); }
