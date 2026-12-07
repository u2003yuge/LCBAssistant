import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import puppeteer from "puppeteer-core";

const browser = await puppeteer.launch({
  executablePath: process.env.LCB_BROWSER_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  headless: true,
  args: ["--edge-skip-compat-layer-relaunch"],
});
const page = await browser.newPage(); const errors = []; const results = [];
page.on("pageerror", (error) => errors.push(error.message));
const command = async (text) => {
  const result = await page.evaluate((value) => window.LCBCommand.execute(value), text);
  assert.ok(result.ok, result.message);
};
const state = () => page.evaluate(() => window.LCBHunter.getState());
const idle = () => page.waitForFunction(() => !window.LCBHunter.getState().hunterAnimating && !window.LCBHunter.getState().playerMoving, { timeout: 20000 });
const required = () => page.$eval(".thread-control-layer", (layer) => layer.dataset.direction);
const hit = (id) => `#mapSvg [data-node="f4-${id}"] > .node-hit`;
const forecast = async (hover, destination) => {
  await page.hover(hit(hover));
  await page.waitForSelector(`[data-preview-node="f4-${destination}"]`);
  await page.mouse.move(4, 4);
};
async function setup(position) {
  await command("reset");
  await command("hunter select b9 random");
  await page.$eval("#hunterMoveSpeed", (input) => { input.value = "180"; input.dispatchEvent(new Event("input", { bubbles: true })); });
  await command(`hunter move f4-${position}`);
  await idle();
  assert.equal((await state()).player, "f4-r2-c5");
  assert.equal((await state()).hunterSteps, 0);
  assert.equal(await required(), "left");
}
async function move(id) {
  await command(`player move f4-${id}`);
  await idle();
}
async function placeLure() {
  await page.select("#counterDrawChoice", "instinct");
  await page.$eval("#drawCounterItem", (button) => button.click());
  await page.$eval(".counter-slot[data-counter-draggable]", (button) => button.click());
  await page.$eval("#useCounterItem", (button) => button.click());
  await page.$eval(hit("r1-c3"), (node) => node.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  await page.waitForSelector('[data-counter-sprite="instinct"][data-node-id="f4-r1-c3"]');
}
async function traceMotion(startAction) {
  await page.evaluate(() => {
    const trace = { running: true, samples: [] };
    window.threadTrace = trace;
    const tick = () => {
      if (!trace.running) return;
      const line = document.querySelector(".thread-control-layer line");
      const first = document.querySelector('.actor-layer [data-hunter-unit="primary"] .actor-context-hit');
      const second = document.querySelector('.actor-layer [data-player-token] .actor-context-hit');
      if (line && first && second && getComputedStyle(line.parentElement).display !== "none") {
        const point = (x, y, node) => new DOMPoint(x, y).matrixTransform(node.getScreenCTM());
        const a = point(line.x1.baseVal.value, line.y1.baseVal.value, line);
        const b = point(line.x2.baseVal.value, line.y2.baseVal.value, line);
        const hunter = point(first.cx.baseVal.value, first.cy.baseVal.value, first);
        const player = point(second.cx.baseVal.value, second.cy.baseVal.value, second);
        trace.samples.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y,
          hunterError: Math.hypot(a.x - hunter.x, a.y - hunter.y), playerError: Math.hypot(b.x - player.x, b.y - player.y) });
      }
      if (trace.running) requestAnimationFrame(tick);
    };
    tick();
  });
  await startAction(); await idle();
  const samples = await page.evaluate(() => { window.threadTrace.running = false; return window.threadTrace.samples; });
  assert.ok(samples.length > 2);
  assert.ok(samples.every((sample) => sample.hunterError < .1 && sample.playerError < .1), "silk stays attached to both rendered actors during motion");
  return samples;
}
try {
  await page.setViewport({ width: 1440, height: 900 });
  await page.evaluateOnNewDocument(() => localStorage.setItem("lcb-assistant.onboarding.v1", "seen"));
  await page.goto("http://127.0.0.1:4173/?v=tongue-thread", { waitUntil: "domcontentloaded" });
  await page.waitForSelector('#saveMenu [data-save-action="new"]');
  await page.$eval('#saveMenu [data-save-action="new"]', (button) => button.click());
  await command("gamemode 1");
  await command("floor 4");
  assert.equal(await page.$("#b9DanmakuControls"), null);
  assert.equal(await page.$$eval("[data-thread-direction]", (nodes) => nodes.length), 0);
  await command("hunter select b9");
  assert.equal((await state()).hunterPreparation, true);
  assert.equal(await page.$eval(".thread-control-layer", (node) => getComputedStyle(node).display), "none", "no control effect during preparation");
  await page.$eval("#hunterMoveSpeed", (input) => { input.value = "100"; input.dispatchEvent(new Event("input", { bubbles: true })); });
  const output = resolve("outputs/tongue-thread"); mkdirSync(output, { recursive: true });
  await setup("r2-c1");
  await forecast("r1-c4", "r2-c2");
  const samples = await traceMotion(() => command("player move f4-r1-c4"));
  assert.ok(new Set(samples.map((sample) => sample.x2.toFixed(2))).size > 2);
  assert.ok(new Set(samples.map((sample) => sample.x1.toFixed(2))).size > 2);
  assert.equal((await state()).hunter, "f4-r2-c2");
  assert.ok(!(await state()).memory.pursuitTriggered);
  await page.screenshot({ path: resolve(output, "diagonal-follow.png") });
  results.push("The first-turn diagonal follows the displayed direction and the silk tracks both actors.");
  for (const target of ["r1-c5", "r2-c6"]) {
    await setup("r2-c1");
    await move(target);
    assert.equal((await state()).memory.pursuitTrigger, "thread-direction-violation");
    assert.equal((await state()).hunterSteps, 0);
  }
  results.push("Perpendicular and same-direction moves trigger pursuit on turn one.");
  await setup("r2-c1");
  await move("r2-c5");
  assert.equal((await state()).hunter, "f4-r2-c3");
  await setup("r2-c1");
  await page.click("#skipPlayerTurn");
  await idle();
  assert.equal((await state()).hunter, "f4-r2-c2");
  results.push("Waiting in place gives two steps and skipping the player turn gives one.");
  await setup("r2-c3");
  await placeLure();
  assert.equal(await required(), "");
  await forecast("r2-c6", "r1-c3");
  await move("r2-c6");
  assert.equal((await state()).hunter, "f4-r1-c3");
  assert.ok(!(await state()).memory.pursuitTriggered);
  assert.equal(await page.$('[data-counter-sprite="instinct"]:not([data-phase="end"])'), null);
  assert.equal(await required(), "up");
  await forecast("r1-c5", "r2-c3");
  await move("r1-c5");
  assert.equal((await state()).hunter, "f4-r2-c3");
  assert.equal((await state()).hunterSteps, 2);
  assert.ok(!(await state()).memory.pursuitTriggered);
  results.push("The lure redirects the preview and the move for one turn, then the rule follows the new route.");
  await setup("r2-c3");
  await command("hunter control manual");
  await placeLure();
  await move("r2-c6");
  assert.equal((await state()).manualHunterTurn, "hunter");
  await page.$eval(hit("r2-c4"), (node) => node.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  await idle();
  assert.equal((await state()).hunter, "f4-r1-c3");
  assert.equal((await state()).manualHunterTurn, "player");
  assert.equal(await required(), "up");
  results.push("Manual target selection also resolves the active lure.");
  await command("hunter control auto");
  await command("hunter select proto random");
  assert.equal(await page.$(".thread-control-layer"), null, "other hunters do not inherit the silk");
  assert.deepEqual(errors, []);
  writeFileSync(resolve(output, "browser-test.json"), `${JSON.stringify({ results, errors }, null, 2)}\n`);
  console.log(JSON.stringify({ results, noControlPanel: true, errors }));
} finally { await browser.close(); }
