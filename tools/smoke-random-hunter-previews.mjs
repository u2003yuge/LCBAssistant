import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import puppeteer from "puppeteer-core";

const browser = await puppeteer.launch({ executablePath: process.env.LCB_BROWSER_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true });
const page = await browser.newPage();
const errors = [];
const results = [];
page.on("pageerror", (error) => errors.push(error.message));
const command = (text) => page.evaluate((value) => window.LCBCommand.execute(value), text);
const state = () => page.evaluate(() => window.LCBHunter.getState());
const idle = () => page.waitForFunction(() => !window.LCBHunter.getState().hunterAnimating && !window.LCBHunter.getState().playerMoving, { timeout: 20000 });
const leave = async () => {
  const box = await page.$eval("#mapStage", (node) => { const box = node.getBoundingClientRect(); return { x: box.left + 15, y: box.top + 10 }; });
  await page.mouse.move(box.x, box.y);
};
const target = () => page.evaluate(() => {
  const state = window.LCBHunter.getState(); const nodes = [...document.querySelectorAll("#mapSvg .map-node")];
  const point = (node) => { const hit = node.querySelector(".node-hit"); return { x: hit.cx.baseVal.value, y: hit.cy.baseVal.value }; };
  const from = point(nodes.find((node) => node.dataset.node === state.hunter));
  return nodes.filter((node) => ![state.hunter, state.player].includes(node.dataset.node)).sort((a, b) => {
    const ap = point(a); const bp = point(b);
    return Math.hypot(bp.x - from.x, bp.y - from.y) - Math.hypot(ap.x - from.x, ap.y - from.y);
  })[0].dataset.node;
});
async function observe(id, random) {
  await leave();
  const before = await state();
  const hovered = await target();
  await page.hover(`#mapSvg [data-node="${hovered}"] .node-hit`);
  await page.waitForFunction(() => document.querySelector(".hunter-preview-video")?.readyState >= 2, { timeout: 10000 });
  const samples = await page.evaluate(async () => {
    const marker = document.querySelector(".hunter-preview-unit");
    const video = marker.querySelector("video");
    const samples = [];
    for (let index = 0; index < 38; index += 1) {
      const current = document.querySelector(".hunter-preview-unit");
      samples.push({ nodeId: current?.dataset.previewNode,
        sameVideo: current?.querySelector("video") === video, random: current?.dataset.previewRandom,
        visible: current?.getAttribute("visibility") !== "hidden", timers: window.activePreviewTimers.size });
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    return samples;
  });
  const destinations = [...new Set(samples.filter((sample) => sample.visible).map((sample) => sample.nodeId))];
  assert.equal(samples.every((sample) => sample.sameVideo), true, `${id}: keep a single decoded idle ghost`);
  if (random) {
    assert.ok(destinations.length >= 2, `${id}: landing changes while the mouse stays still (${JSON.stringify(destinations)})`);
    assert.ok(samples.every((sample) => sample.random === "true" && sample.timers === 1));
  } else {
    assert.equal(destinations.length, 1);
    assert.ok(samples.every((sample) => sample.random === "false" && sample.timers === 0));
  }
  const mapNodes = await page.$$eval("#mapSvg .map-node", (nodes) => nodes.map((node) => node.dataset.node));
  assert.ok(destinations.every((node) => mapNodes.includes(node) && node !== before.hunter));
  assert.deepEqual(await state(), before, `${id}: forecasting must not move units or change the turn/memory`);
  await leave();
  assert.equal(await page.$$eval(".hunter-preview-layer > *", (nodes) => nodes.length), 0);
  assert.equal(await page.evaluate(() => window.activePreviewTimers.size), 0);
  results.push({ id, random, hovered, destinations, reusedVideo: true, unchangedState: true, stoppedOnLeave: true });
  return hovered;
}

try {
  await page.evaluateOnNewDocument(() => {
    localStorage.setItem("lcb-assistant.onboarding.v1", "seen");
    window.activePreviewTimers = new Set();
    const set = window.setInterval; const clear = window.clearInterval;
    window.setInterval = (callback, ms, ...args) => { const id = set(callback, ms, ...args); if (ms === 1800) window.activePreviewTimers.add(id); return id; };
    window.clearInterval = (id) => { window.activePreviewTimers.delete(id); return clear(id); };
    let seed = 12345;
    Math.random = () => {
      if (window.diceSample != null && new Error().stack.includes("rollDiceMoveDistance")) return window.diceSample;
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
  });
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto("http://127.0.0.1:4173/?v=random-preview", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.LCBCommand && document.querySelector("#mapSvg .map-node"));
  await command("view hover-path on");
  await page.$eval("#hunterMoveSpeed", (input) => { input.value = "100"; input.dispatchEvent(new Event("input", { bubbles: true })); });
  await command("hunter select jet random");
  await observe("jet-normal", false);
  for (let turn = 0; turn < 2; turn += 1) { await page.evaluate(() => window.LCBHunter.advance({ force: true })); await idle(); }
  assert.equal((await state()).hunterSteps, 2);
  const jetTarget = await observe("jet-jetpack", true);
  // A quick re-entry used to reuse the cached landing and omit the timer.
  await page.hover(`#mapSvg [data-node="${jetTarget}"] .node-hit`);
  await page.waitForFunction(() => document.querySelector(".hunter-preview-random"));
  assert.equal(await page.evaluate(() => window.activePreviewTimers.size), 1);
  await command("view hover-path off");
  assert.equal(await page.evaluate(() => window.activePreviewTimers.size), 0);
  assert.equal(await page.$$eval(".hunter-preview-layer > *", (nodes) => nodes.length), 0);
  await leave();
  await page.hover(`#mapSvg [data-node="${jetTarget}"] .node-hit`);
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 750)));
  assert.equal(await page.$$eval(".hunter-preview-layer > *", (nodes) => nodes.length), 0);
  await command("view hover-path on");
  await command("hunter select b5 random");
  await observe("b5", true);
  await page.evaluate(() => { window.diceSample = .4; });
  await command("hunter select dice random");
  assert.equal(await page.$eval("[data-dice-steps]", (badge) => badge.dataset.diceSteps), "2");
  await observe("dice", false);
  await command("hunter select corpse random");
  await leave(); await page.hover(`#mapSvg [data-node="${await target()}"] .node-hit`);
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 750)));
  assert.equal(await page.$$eval(".hunter-preview-layer > *", (nodes) => nodes.length), 0);
  assert.equal(await page.evaluate(() => window.activePreviewTimers.size), 0);
  assert.deepEqual(errors, []);
  const directory = resolve("outputs/random-hunter-previews"); mkdirSync(directory, { recursive: true });
  writeFileSync(resolve(directory, "browser-test.json"), `${JSON.stringify({ results, errors }, null, 2)}\n`);
  console.log(JSON.stringify({ results, toggleStopsImmediately: true, corpseRemainsConcealed: true, errors }));
} finally { await browser.close(); }
