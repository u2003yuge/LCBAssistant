import assert from "node:assert/strict";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import puppeteer from "puppeteer-core";
import { createHunter } from "../hunters/index.mjs";

const catalog = JSON.parse(readFileSync("config/map-constructions.json", "utf8"));
const browser = await puppeteer.launch({ executablePath: process.env.LCB_BROWSER_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true });
const page = await browser.newPage(); const errors = []; const checks = [];
page.on("pageerror", (error) => errors.push(error.message));
const command = (text) => page.evaluate((value) => window.LCBCommand.execute(value), text);
const state = () => page.evaluate(() => window.LCBHunter.getState());
const idle = () => page.waitForFunction(() => !window.LCBHunter.getState().hunterAnimating && !window.LCBHunter.getState().playerMoving, { timeout: 20000 });
function distances(map, player) {
  const result = { [player]: 0 }; const queue = [player];
  for (const current of queue) for (const [a, b] of map.edges) {
    const next = a === current ? b : b === current ? a : null;
    if (next && result[next] == null) { result[next] = result[current] + 1; queue.push(next); }
  }
  return result;
}
try {
  await page.setViewport({ width: 1440, height: 900 });
  await page.evaluateOnNewDocument(() => localStorage.setItem("lcb-assistant.onboarding.v1", "seen"));
  await page.goto("http://127.0.0.1:4173/?v=woodsplit-ab", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.LCBCommand && document.querySelector(".map-node"));
  await command("reset"); await command("hunter control auto"); await command("hunter select a1 random");
  await page.$eval("#hunterMoveSpeed", (input) => { input.value = "1500"; input.dispatchEvent(new Event("input", { bubbles: true })); });
  const map = catalog.constructions.find((item) => item.id === "3a");
  const player = (await state()).player; const lineDistances = distances(map, player);
  for (const count of [2, 3]) {
    const source = map.nodes.find((node) => createHunter("a1", node.id).move({ nodes: map.nodes, edges: map.edges, player, hunter: node.id, lineDistances, memory: {} }).filter((item) => item.type === "move").length === count);
    assert.ok(source, `fixture must offer a ${count}-step straight route`);
    await command(`hunter move ${source.id}`); await idle();
    await command("hunter advance");
    const animation = count >= 3 ? "move_b" : "move_a";
    await page.waitForFunction((expected) => {
      const video = document.querySelector('.actor-layer [data-hunter-unit="primary"] .hunter-video-active') || document.querySelector('.actor-layer [data-hunter-unit="primary"] .hunter-video');
      return video?.dataset.animation === expected && video.getAttribute("src")?.includes(`${expected}_outlined_20261121` ) && video.readyState >= 2;
    }, { timeout: 10000 }, animation);
    const trail = await page.waitForFunction(() => {
      const images = [...document.querySelectorAll(".woodsplit-afterimages > image")];
      return images.find((image) => image.getAttribute("href")?.startsWith("data:image/png;base64,")
        && image.getAnimations().some((animation) => animation.playState === "running"));
    }, { timeout: 2500 });
    await trail.dispose();
    await idle();
    await page.waitForFunction(() => !document.querySelector(".woodsplit-afterimages > image"), { timeout: 2000 });
    checks.push({ count, animation, loaded: true, trail: true });
  }
  assert.deepEqual(errors, []);
  mkdirSync("outputs/woodsplit-moves", { recursive: true });
  writeFileSync("outputs/woodsplit-moves/browser-test.json", JSON.stringify({ checks, errors }, null, 2));
  console.log(JSON.stringify({ checks, errors }));
} finally { await browser.close(); }
