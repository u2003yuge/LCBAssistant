import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import puppeteer from "puppeteer-core";

const browser = await puppeteer.launch({
  executablePath: process.env.LCB_BROWSER_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  headless: true, args: ["--edge-skip-compat-layer-relaunch"],
});
const page = await browser.newPage(); const errors = []; const results = [];
page.on("pageerror", (error) => errors.push(error.message));
const command = (text) => page.evaluate((value) => window.LCBCommand.execute(value), text);
const state = () => page.evaluate(() => window.LCBHunter.getState());
const idle = () => page.waitForFunction(() => !window.LCBHunter.getState().hunterAnimating && !window.LCBHunter.getState().playerMoving, { timeout: 25000 });
const output = resolve("outputs/b6-tear"); mkdirSync(output, { recursive: true });
const bodyPosition = () => page.$eval("[data-b6-body]", (node) => {
  const { e, f } = node.getScreenCTM();
  const viewport = node.closest("#mapViewport").getBoundingClientRect();
  return { x: e - viewport.left, y: f - viewport.top };
});
async function setup() {
  await command("hunter control auto");
  const selected = await command("hunter select b6 random"); assert.equal(selected.ok, true, selected.message);
  await page.waitForFunction(() => document.querySelector(".b6-body-video")?.readyState >= 2);
  const snapshot = await state();
  assert.equal(snapshot.hunter, null); assert.equal(snapshot.hunterSteps, 0);
  assert.ok(snapshot.memory.summonNode && snapshot.memory.summonNode !== snapshot.player);
  assert.equal(snapshot.memory.summonUntil, 3);
  assert.deepEqual(await page.$eval(".b6-tear-label", (node) => ({
    text: node.textContent, belowMarker: Number(node.getAttribute("y")) > 27,
  })), { text: "还剩3回合", belowMarker: true });
  assert.equal(await page.$('.actor-layer [data-hunter-unit="primary"]'), null);
  const body = await bodyPosition();
  assert.equal(await page.$eval("[data-b6-body]", (node) => node.dataset.b6OffNode), "true");
  assert.ok(body.x > 0 && body.x < 100, "fixed body stays near the left edge");
  assert.ok(body.y > 0 && body.y < 150, "fixed body stays near the top edge");
  assert.equal(await page.$eval("#mapHunterName", (node) => node.textContent), "伊莎玛拉，腐化之心");
  assert.ok(await page.$eval("#mapHunterDescription", (node) => node.textContent.includes("3回合")));
  return { target: snapshot.memory.summonNode, body };
}
async function moveAvoid(target) {
  const destination = await page.$$eval("#mapSvg .map-node", (nodes, info) => nodes.find((node) => node.dataset.node !== info.target && node.dataset.node !== info.player).dataset.node, { target, player: (await state()).player });
  await command(`player move ${destination}`); await idle();
}
try {
  await page.setViewport({ width: 1440, height: 900 });
  await page.evaluateOnNewDocument(() => localStorage.setItem("lcb-assistant.onboarding.v1", "seen"));
  await page.goto("http://127.0.0.1:4173/?v=b6-tear", { waitUntil: "domcontentloaded" });
  await page.waitForSelector('#saveMenu [data-save-action="new"]', { timeout: 12000 });
  await page.$eval('#saveMenu [data-save-action="new"]', (button) => button.click());
  await page.waitForFunction(() => window.LCBCommand && document.querySelector("#mapSvg .map-node"));
  await command("floor 3");
  await command("hunter select b6");
  assert.equal((await state()).hunterPreparation, true);
  assert.equal(await page.$eval("#startHunterSession", (node) => node.disabled), false);
  assert.equal(await page.$eval("#autoDistributeHunter", (node) => node.disabled), true);
  assert.equal(await page.$$eval(".staging-token", (nodes) => nodes.length), 0);
  assert.equal(await page.$$eval("[data-b6-body]", (nodes) => nodes.length), 1);
  await page.click("#startHunterSession");
  assert.equal((await state()).hunter, null);

  let encounter = await setup();
  for (const remaining of [2, 1]) {
    await moveAvoid(encounter.target);
    assert.equal((await state()).hunter, null);
    assert.deepEqual(await bodyPosition(), encounter.body);
    assert.equal(await page.$eval(".b6-tear-label", (node, value) => node.textContent.includes(`${value}回合`), remaining), true);
  }
  // Arriving on the third and final allowed turn wins over the timeout.
  await command(`player move ${encounter.target}`); await idle();
  const reached = await state();
  assert.equal(reached.hunterSteps, 3); assert.equal(reached.hunter, null);
  assert.equal(Boolean(reached.memory.enraged), false); assert.equal(reached.memory.summonNode, null);
  assert.equal(await page.$(".b6-tear-marker"), null);
  assert.deepEqual(await bodyPosition(), encounter.body);
  results.push({ scenario: "third-turn-arrival", transformed: false, offBoardBodyStable: true });
  await moveAvoid(null); await moveAvoid(null);
  assert.equal((await state()).hunter, null);
  await moveAvoid(null);
  assert.ok((await state()).memory.summonNode, "mark again after the peace window");

  encounter = await setup();
  await page.screenshot({ path: resolve(output, "opening-mark.png") });
  for (let turn = 0; turn < 2; turn += 1) await moveAvoid(encounter.target);
  const finalTurn = moveAvoid(encounter.target);
  await page.waitForFunction(() => document.querySelector('.actor-layer [data-hunter-unit="primary"] video[data-animation="move"]'));
  await page.waitForFunction(() => document.querySelector('.actor-layer [data-hunter-unit="primary"] video[data-animation="start"]'));
  await finalTurn;
  const expired = await state();
  assert.equal(expired.hunterSteps, 3);
  assert.equal(expired.hunter, encounter.target, "monster spawns exactly at the original mark");
  assert.equal(expired.memory.enraged, true);
  assert.equal(expired.memory.b6TransformPending, false);
  assert.equal(await page.$(".b6-tear-marker"), null);
  assert.equal(await page.$("[data-b6-body]"), null, "fixed body is replaced by the moving token");
  await page.waitForFunction(() => document.querySelector('.actor-layer [data-hunter-unit="primary"] video')?.getAttribute("src")?.includes("idle_02"));
  await page.screenshot({ path: resolve(output, "monster-at-mark.png") });
  results.push({ scenario: "deadline-missed", marked: encounter.target, monsterAt: expired.hunter, transformedClip: "idle_02" });
  await page.$eval("#hunterMoveSpeed", (input) => { input.value = "100"; input.dispatchEvent(new Event("input", { bubbles: true })); });
  await moveAvoid(expired.hunter);
  assert.equal((await state()).hunterSteps, 4);
  assert.ok((await state()).hunter, "transformed monster remains active on subsequent turns");
  assert.deepEqual(errors, []);
  writeFileSync(resolve(output, "browser-test.json"), `${JSON.stringify({ results, errors }, null, 2)}\n`);
  console.log(JSON.stringify({ results, errors }));
} finally { await browser.close(); }
