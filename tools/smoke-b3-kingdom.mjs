import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import puppeteer from "puppeteer-core";

const map = JSON.parse(readFileSync("config/map-constructions.json", "utf8")).constructions.find((item) => item.id === "3a");
const profile = JSON.parse(readFileSync("config/hunter.json", "utf8")).hunters.b3;
const browser = await puppeteer.launch({ executablePath: process.env.LCB_BROWSER_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true });
const page = await browser.newPage(); const errors = []; const results = [];
page.on("pageerror", (error) => errors.push(error.message));
const command = (text) => page.evaluate((value) => window.LCBCommand.execute(value), text);
const state = () => page.evaluate(() => window.LCBHunter.getState());
const idle = () => page.waitForFunction(() => !window.LCBHunter.getState().hunterAnimating && !window.LCBHunter.getState().playerMoving, { timeout: 20000, polling: 50 });
function distance(from, to) {
  const distances = new Map([[from, 0]]); const queue = [from];
  for (const current of queue) for (const [a, b] of map.edges) {
    const next = a === current ? b : b === current ? a : null;
    if (next && !distances.has(next)) { distances.set(next, distances.get(current) + 1); queue.push(next); }
  }
  return distances.get(to);
}
async function opening() {
  await command("hunter control auto"); await command("hunter select b3 random");
  await page.$eval("#hunterMoveSpeed", (input) => { input.value = "100"; input.dispatchEvent(new Event("input", { bubbles: true })); });
  assert.deepEqual((await state()).memory.kingdomNodes, []);
  assert.equal(await page.$eval("#mapHunterDescription", (node) => node.textContent), profile.description.replace("<br />", "\n"));
  for (const turn of [1, 2]) {
    const before = await state(); await command("hunter advance"); await idle(); const after = await state();
    assert.equal(after.hunterSteps, turn);
    assert.equal(distance(before.hunter, after.hunter), 1);
    assert.deepEqual(after.memory.kingdomNodes, []);
    assert.equal(await page.$('.kingdom-layer[data-kingdom="b3"]'), null);
  }
}
async function rollAt(centerId) {
  const roll = (map.nodes.findIndex((node) => node.id === centerId) + .1) / map.nodes.length;
  await page.evaluate(async (value) => {
    const previous = Math.random;
    try { Math.random = () => value; await window.LCBCommand.execute("hunter advance"); }
    finally { Math.random = previous; }
  }, roll);
  await page.waitForFunction(() => document.querySelector('.actor-layer [data-hunter-unit="primary"] video[data-animation="skill_01"]'), { polling: 50 });
  await idle();
}
try {
  await page.setViewport({ width: 1440, height: 900 });
  await page.evaluateOnNewDocument(() => localStorage.setItem("lcb-assistant.onboarding.v1", "seen"));
  await page.goto("http://127.0.0.1:4173/?v=b3-kingdom", { waitUntil: "networkidle0" });
  await page.waitForFunction(() => window.LCBCommand && document.querySelector(".map-node"), { polling: 50 });
  await opening(); const beforeInside = await state();
  await rollAt(beforeInside.player); const inside = await state();
  assert.equal(inside.memory.kingdomCenter, inside.player);
  assert.ok(inside.memory.kingdomNodes.includes(inside.player));
  assert.equal(distance(beforeInside.hunter, inside.hunter), Math.min(6, distance(beforeInside.hunter, inside.player)));
  assert.equal(await page.evaluate(() => { window.LCBHunter.setPlayerItems(["m08"]); return window.LCBHunter.usePlayerItem("m08"); }), false);
  assert.deepEqual(await page.$eval('.kingdom-layer[data-kingdom="b3"]', (layer) => layer.dataset.kingdomNodes.split(" ").sort()), [...inside.memory.kingdomNodes].sort());
  assert.equal(await page.$$eval('.kingdom-layer[data-kingdom="b3"] .kingdom-smoke-current > rect', (fields) => fields.length), 1);
  assert.equal(await page.$eval("#mapSvg", (map) => map.lastElementChild?.dataset.kingdom), "b3");
  await page.waitForFunction(() => {
    const smoke = document.querySelector(".kingdom-smoke");
    return smoke?.getAnimations().some((animation) => animation.animationName === "kingdom-condense" && animation.playState === "finished");
  }, { polling: 50 });
  const output = resolve("outputs/b3-kingdom"); mkdirSync(output, { recursive: true });
  const board = await page.$("#mapSvg");
  await board.screenshot({ path: resolve(output, "player-inside-kingdom.png") });
  results.push({ scenario: "player inside", moved: distance(beforeInside.hunter, inside.hunter), artifactsBlocked: true });

  await opening(); const beforeOutside = await state();
  const playerNode = map.nodes.find((node) => node.id === beforeOutside.player);
  const outsideCenter = map.nodes.find((node) => Math.abs(node.row - playerNode.row) + Math.abs(node.column - playerNode.column) > 2);
  assert.ok(outsideCenter);
  await rollAt(outsideCenter.id); const outside = await state();
  assert.equal(outside.memory.kingdomCenter, outsideCenter.id);
  assert.equal(outside.memory.kingdomNodes.includes(outside.player), false);
  assert.equal(distance(beforeOutside.hunter, outside.hunter), 1);
  assert.equal(await page.evaluate(() => { window.LCBHunter.setPlayerItems(["m08"]); return window.LCBHunter.usePlayerItem("m08"); }), true);
  results.push({ scenario: "player outside", moved: 1, artifactsBlocked: false });
  assert.deepEqual(errors, []);
  writeFileSync(resolve(output, "browser-test.json"), `${JSON.stringify({ results, errors }, null, 2)}\n`);
  console.log(JSON.stringify({ results, errors }));
} finally { await browser.close(); }
