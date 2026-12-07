import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import puppeteer from "puppeteer-core";

const browser = await puppeteer.launch({
  executablePath: process.env.LCB_BROWSER_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  headless: true,
});
const page = await browser.newPage();
const errors = []; const results = [];
page.on("pageerror", (error) => errors.push(error.message));
const command = (value) => page.evaluate((text) => window.LCBCommand.execute(text), value);
const state = () => page.evaluate(() => window.LCBHunter.getState());
const idle = () => page.waitForFunction(() => !window.LCBHunter.getState().hunterAnimating && !window.LCBHunter.getState().playerMoving, { timeout: 20000 });
const output = resolve("outputs/b4-challenge"); mkdirSync(output, { recursive: true });

async function meetHunter() {
  await command("hunter control auto");
  await command("hunter select b4 random");
  await page.$eval("#hunterMoveSpeed", (input) => { input.value = "100"; input.dispatchEvent(new Event("input", { bubbles: true })); });
  const adjacent = await page.evaluate(() => {
    const point = (node) => ({ e: Number(node.querySelector(".node-hit").getAttribute("cx")), f: Number(node.querySelector(".node-hit").getAttribute("cy")) });
    const player = window.LCBHunter.getState().player;
    const edge = [...document.querySelectorAll(".map-edge")].find((line) => {
      const token = point(document.querySelector(`.map-node[data-node="${player}"]`));
      return ["1", "2"].some((end) => Math.abs(Number(line.getAttribute(`x${end}`)) - token.e) < .01 && Math.abs(Number(line.getAttribute(`y${end}`)) - token.f) < .01);
    });
    const matrix = point(document.querySelector(`.map-node[data-node="${player}"]`));
    const end = Math.abs(Number(edge.getAttribute("x1")) - matrix.e) < .01 && Math.abs(Number(edge.getAttribute("y1")) - matrix.f) < .01 ? "2" : "1";
    return [...document.querySelectorAll(".map-node[data-node]")].find((node) => {
      const position = point(node);
      return Math.abs(position.e - Number(edge.getAttribute(`x${end}`))) < .01 && Math.abs(position.f - Number(edge.getAttribute(`y${end}`))) < .01;
    }).dataset.node;
  });
  await command(`hunter move ${adjacent}`); await idle();
  assert.equal(Boolean((await state()).memory.pursuitTriggered), false);
  assert.notEqual(await page.$eval("#hunterState", (node) => node.textContent), "CAUGHT");
  assert.equal(await page.$eval("#b4ChallengeControls", (node) => node.hidden), true);
  assert.equal(await page.$eval("#distanceLabel", (node) => node.textContent.includes("八格")), false);
  await command("hunter advance"); await idle();
  const snapshot = await state();
  assert.equal(snapshot.hunter, snapshot.player);
  assert.equal(snapshot.memory.b4ChallengePending, true);
  assert.equal(Boolean(snapshot.memory.pursuitTriggered), false);
  assert.equal(await page.$eval("#hunterState", (node) => node.textContent), "DEMAND");
  assert.equal(await page.$eval("#b4ChallengeControls", (node) => !node.hidden && node.closest("#mapRightRail") !== null), true);
  assert.equal(await page.$$eval("dialog[open]", (nodes) => nodes.length), 0);
  await command("hunter advance");
  assert.equal((await state()).hunterSteps, snapshot.hunterSteps, "waiting for the challenge must not spend another turn");
}

try {
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto(process.env.LCB_TEST_URL || "http://127.0.0.1:4173/?v=b4-challenge", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.LCBCommand && document.querySelector("#mapSvg .map-node"));
  await meetHunter();
  await page.screenshot({ path: resolve(output, "pending.png") });
  await page.click("#b4ChallengeLostButton");
  assert.equal((await state()).memory.pursuitTrigger, "b4-challenge-failed");
  assert.equal(await page.$eval("#hunterState", (node) => node.textContent), "CAUGHT");
  assert.equal(await page.$eval("#b4ChallengeControls", (node) => node.hidden), true);
  results.push("adjacent: no attack; same cell: right-side challenge; failure: pursuit");
  await meetHunter();
  await page.click("#b4ChallengeWonButton");
  assert.equal((await state()).hunter, null);
  assert.equal((await state()).memory.b4ChallengeWon, true);
  assert.equal(Boolean((await state()).memory.pursuitTriggered), false);
  assert.notEqual(await page.$eval("#hunterState", (node) => node.textContent), "CAUGHT");
  assert.equal(await page.$eval("#b4ChallengeControls", (node) => node.hidden), true);
  results.push("success: hunter disappears without pursuit");
  await command("hunter select b4 random");
  await command(`hunter move ${(await state()).player}`); await idle();
  assert.equal((await state()).memory.b4ChallengePending, true, "manual movement also requests a challenge on contact");
  assert.equal(Boolean((await state()).memory.pursuitTriggered), false);
  assert.equal(await page.$eval("#hunterState", (node) => node.textContent), "DEMAND");
  await page.click("#b4ChallengeWonButton");
  results.push("direct movement contact also waits for the challenge result");
  assert.deepEqual(errors, []);
  writeFileSync(resolve(output, "browser-test.json"), `${JSON.stringify({ results, errors }, null, 2)}\n`);
  console.log(JSON.stringify({ results, errors }));
} finally { await browser.close(); }
