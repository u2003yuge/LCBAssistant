import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import puppeteer from "puppeteer-core";

const map = JSON.parse(readFileSync("config/map-constructions.json", "utf8")).constructions.find((item) => item.id === "3a");
const browser = await puppeteer.launch({ executablePath: process.env.LCB_BROWSER_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true });
const page = await browser.newPage(); const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const command = (text) => page.evaluate((value) => window.LCBCommand.execute(value), text);
const state = () => page.evaluate(() => window.LCBHunter.getState());
const idle = () => page.waitForFunction(() => !window.LCBHunter.getState().hunterAnimating && !window.LCBHunter.getState().playerMoving, { timeout: 20000 });
async function checkCenter(targetId) {
  const geometry = await page.evaluate((id) => {
    const effect = document.querySelector('[data-effect="mechanist-star"]');
    const hit = document.querySelector(`.map-node[data-node="${id}"] .node-hit`);
    const circle = effect.querySelector("circle");
    return { target: effect.dataset.targetNode, point: [Number(hit.getAttribute("cx")), Number(hit.getAttribute("cy"))],
      center: [Number(circle.getAttribute("cx")), Number(circle.getAttribute("cy"))] };
  }, targetId);
  assert.equal(geometry.target, targetId);
  assert.deepEqual(geometry.center, geometry.point);
}
try {
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto("http://127.0.0.1:4173/?v=mechanist-target", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.LCBCommand && document.querySelector(".map-node"));
  await command("hunter control auto"); await command("hunter select mechanist random");
  await page.$eval("#hunterMoveSpeed", (input) => { input.value = "100"; input.dispatchEvent(new Event("input", { bubbles: true })); });
  await command("hunter advance"); await idle();
  const warning = await state(); const target = warning.memory.mechanistTarget;
  assert.ok(target); assert.equal(warning.memory.mechanistDueTurn, 2);
  await checkCenter(target);
  await command("hunter control manual");
  const destination = map.edges.flatMap(([a, b]) => a === warning.player ? [b] : b === warning.player ? [a] : [])
    .find((id) => id !== warning.hunter && !warning.units.some((unit) => unit.position === id));
  assert.ok(destination);
  await command(`player move ${destination}`); await idle();
  assert.equal((await state()).player, destination);
  assert.equal((await state()).memory.mechanistTarget, target);
  await checkCenter(target);
  const output = resolve("outputs/mechanist-target"); mkdirSync(output, { recursive: true });
  await page.screenshot({ path: resolve(output, "locked-warning-center.png") });
  await command("hunter control auto"); await command("hunter advance"); await idle();
  const impact = await state();
  assert.equal(impact.hunterSteps, 2);
  assert.equal(impact.memory.mechanistTarget, null);
  assert.equal(impact.effects.find((effect) => effect.effect === "mechanist-star").active, true);
  await checkCenter(target);
  assert.deepEqual(errors, []);
  const result = { warningTurn: 1, attackTurn: 2, target, movedPlayer: destination, centerMatchesMarkedNode: true, retainedTargetAfterPlayerMove: true, errors };
  writeFileSync(resolve(output, "browser-test.json"), `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify(result));
} finally { await browser.close(); }
