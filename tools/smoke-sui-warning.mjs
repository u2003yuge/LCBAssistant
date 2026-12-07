import assert from "node:assert/strict";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import puppeteer from "puppeteer-core";
import { gridRangeNodes } from "../hunters/grid-ranges.mjs";

const map = JSON.parse(readFileSync("config/map-constructions.json", "utf8")).constructions.find((item) => item.id === "3a");
const browser = await puppeteer.launch({ executablePath: process.env.LCB_BROWSER_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true });
const page = await browser.newPage(); const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const command = (text) => page.evaluate((value) => window.LCBCommand.execute(value), text);
const state = () => page.evaluate(() => window.LCBHunter.getState());
const idle = () => page.waitForFunction(() => !window.LCBHunter.getState().hunterAnimating && !window.LCBHunter.getState().playerMoving, { timeout: 20000 });
async function centerFrame(phase, target) {
  const selector = `image[data-a3-artillery="${phase}"]`;
  await page.waitForSelector(selector);
  const frame = await page.$eval(selector, async (element) => {
    const node = element.dataset.targetNode;
    const cell = document.querySelector(`[data-node="${CSS.escape(node)}"] .node-hit`);
    const width = element.width.baseVal.value;
    const height = element.height.baseVal.value;
    const aligned = Math.abs(element.x.baseVal.value + width / 2 - cell.cx.baseVal.value) < .01
      && Math.abs(element.y.baseVal.value + height / 2 - cell.cy.baseVal.value) < .01;
    const adjacentDistances = [...document.querySelectorAll(".map-nodes .node-hit")].map((hit) =>
      Math.hypot(hit.cx.baseVal.value - cell.cx.baseVal.value, hit.cy.baseVal.value - cell.cy.baseVal.value))
      .filter((distance) => distance > .01);
    const source = element.getAttribute("href");
    const image = new Image();
    image.src = source;
    await image.decode();
    return { node, aligned, source, width, height, minDistance: Math.min(...adjacentDistances), imageWidth: image.naturalWidth };
  });
  assert.equal(frame.node, target);
  assert.equal(frame.aligned, true, "the image should be centered on the target node");
  assert.ok(frame.width > 0 && frame.width === frame.height && frame.width < frame.minDistance);
  assert.equal(frame.imageWidth, 160);
  assert.match(frame.source, new RegExp(`/sui-artillery/sui-${phase}-first-frame\\.png`));
  assert.equal(await page.$(".a3-artillery-center-layer video"), null);
}
try {
  await page.setViewport({ width: 1440, height: 900 });
  await page.evaluateOnNewDocument(() => localStorage.setItem("lcb-assistant.onboarding.v1", "seen"));
  await page.goto("http://127.0.0.1:4173/?v=sui-warning", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#saveSlots button[data-save-action=new]", { visible: true });
  await page.click("#saveSlots button[data-save-action=new]");
  await page.waitForFunction(() => window.LCBCommand && document.querySelector(".map-node"));
  await command("map set 3a");
  await page.waitForFunction(() => document.querySelector("#mapTransition").hidden);
  await command("reset"); await command("hunter control auto"); await command("hunter select a3 random");
  await page.evaluate(async () => {
    const original = Math.random;
    try { Math.random = () => .5; await window.LCBCommand.execute("hunter advance"); }
    finally { Math.random = original; }
  });
  await idle();
  const marked = await state();
  assert.equal(marked.memory.artilleryDue, 3);
  const expected = gridRangeNodes(map.nodes, marked.player, 20).map((node) => node.id);
  assert.deepEqual(marked.effects.find((effect) => effect.effect === "artillery-lock").nodeIds, expected);
  const covered = await page.$eval('[data-effect="artillery-lock"] .a3-warning-range', (outline) =>
    [...document.querySelectorAll(".map-nodes [data-node]")].filter((node) => {
      const hit = node.querySelector(".node-hit");
      const point = outline.ownerSVGElement.createSVGPoint();
      point.x = hit.cx.baseVal.value;
      point.y = hit.cy.baseVal.value;
      return outline.isPointInFill(point);
    }).map((node) => node.dataset.node));
  assert.deepEqual(covered.sort(), expected.slice().sort());
  assert.equal(await page.$('[data-effect="artillery-lock"] rect'), null);
  assert.equal(await page.$$eval('[data-effect="artillery-lock"] text', (nodes) => nodes.length), 0);
  assert.equal(await page.$eval('[data-effect="artillery-lock"]', (node) => node.classList.contains("is-imminent")), false);
  await centerFrame("idle", marked.player);
  await page.evaluate(() => { window.__suiIdle = document.querySelector('image[data-a3-artillery="idle"]'); });
  const output = "outputs/sui-warning"; mkdirSync(output, { recursive: true });
  await page.screenshot({ path: `${output}/warning.png` });
  await command("hunter advance"); await idle();
  assert.equal(await page.$eval('[data-effect="artillery-lock"]', (node) => node.classList.contains("is-imminent")), true);
  assert.equal(await page.evaluate(() => window.__suiIdle === document.querySelector('image[data-a3-artillery="idle"]')), true);
  await page.screenshot({ path: `${output}/last-turn-red.png` });
  await page.evaluate(() => {
    window.__suiClips = [];
    const observe = () => {
      for (const video of document.querySelectorAll('.actor-layer [data-hunter-unit="primary"] video')) {
        const name = video.dataset.animation;
        if (name && window.__suiClips.at(-1)?.name !== name) window.__suiClips.push({ name, time: performance.now() });
      }
    };
    window.__suiObserver = new MutationObserver(observe);
    window.__suiObserver.observe(document.querySelector("#mapSvg"), { childList: true, subtree: true, attributes: true, attributeFilter: ["data-animation", "src"] });
  });
  await command("hunter advance");
  const waitForArtilleryFrame = (name) => page.waitForFunction((animation) => {
    const video = document.querySelector(`.actor-layer [data-animation="${animation}"]:not(.hunter-video-next)`);
    const frame = video?.nextElementSibling;
    return video?.videoWidth === 1024 && frame?.matches("canvas.sprite-frame") && frame.width === 1024;
  }, {}, name);
  await waitForArtilleryFrame("skill_begin_a");
  assert.equal(await page.evaluate(() => window.__suiIdle === document.querySelector('image[data-a3-artillery="idle"]')), true);
  await centerFrame("impact", marked.player);
  await waitForArtilleryFrame("skill_idle_a");
  assert.equal(await page.$('[data-a3-artillery="idle"]'), null);
  assert.ok((await state()).effects.some((effect) => effect.effect === "artillery-impact"));
  assert.equal(await page.$('[data-effect="artillery-impact"], .a3-impact-cell'), null);
  await page.screenshot({ path: `${output}/impact.png` });
  await waitForArtilleryFrame("skill_end_a");
  await idle();
  const finished = await state();
  assert.equal(finished.hunterSteps, 3, "retirement requires no additional turn");
  assert.equal(finished.hunter, null);
  assert.equal(finished.memory.artilleryFired, false);
  assert.equal(finished.memory.artilleryTarget, null);
  assert.equal(finished.effects.some((effect) => effect.effect === "artillery-impact"), false);
  assert.equal(await page.$("[data-a3-artillery]"), null);
  const clips = await page.evaluate(() => { window.__suiObserver.disconnect(); return window.__suiClips; });
  const begin = clips.findIndex((clip) => clip.name === "skill_begin_a");
  const hold = clips.findIndex((clip, index) => index > begin && clip.name === "skill_idle_a");
  const end = clips.findIndex((clip, index) => index > hold && clip.name === "skill_end_a");
  assert.ok(begin >= 0 && hold > begin && end > hold, JSON.stringify(clips));
  assert.ok(clips[end].time - clips[hold].time < 1200, "idle only stays briefly before end begins");
  assert.equal(await page.$('.actor-layer [data-hunter-unit="primary"]'), null);
  await command("hunter advance"); await idle();
  assert.ok((await state()).memory.artilleryTarget, "next turn starts a fresh lock");
  assert.deepEqual(errors, []);
  const result = { warningCells: expected.length, lastTurnRed: true, noText: true, retiredOnImpactTurn: true, clips, errors };
  writeFileSync(`${output}/browser-test.json`, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
} finally { await browser.close(); }
