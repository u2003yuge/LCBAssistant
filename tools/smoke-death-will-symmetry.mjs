import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import puppeteer from "puppeteer-core";
import { centerSymmetricNode } from "../hunters/center-symmetry.mjs";

const map = JSON.parse(readFileSync("config/map-constructions.json", "utf8")).constructions.find((item) => item.id === "3a");
const browser = await puppeteer.launch({ executablePath: process.env.LCB_BROWSER_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true });
const page = await browser.newPage(); const errors = []; const results = [];
page.on("pageerror", (error) => errors.push(error.message));
const command = async (text) => {
  const result = await page.evaluate((value) => window.LCBCommand.execute(value), text);
  assert.ok(result.ok, text + ": " + result.message);
};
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
async function checkSymmetry() {
  const snapshot = await state();
  const opposite = centerSymmetricNode(map.nodes, snapshot.player);
  assert.equal(snapshot.hunter, opposite.id);
  const geometry = await page.evaluate(() => {
    const nodes = [...document.querySelectorAll("#mapSvg .map-node .node-hit")].map((node) => ({ x: Number(node.getAttribute("cx")), y: Number(node.getAttribute("cy")) }));
    const hit = document.querySelector('.map-node.is-player .node-hit');
    const token = document.querySelector('.actor-layer [data-hunter-unit="primary"]');
    const matrix = token.transform.baseVal.consolidate().matrix;
    return { center: [(Math.min(...nodes.map((p) => p.x)) + Math.max(...nodes.map((p) => p.x))) / 2,
      (Math.min(...nodes.map((p) => p.y)) + Math.max(...nodes.map((p) => p.y))) / 2],
      player: [Number(hit.getAttribute("cx")), Number(hit.getAttribute("cy"))], hunter: [matrix.e, matrix.f], nodes: nodes.length };
  });
  assert.ok(Math.abs(geometry.player[0] + geometry.hunter[0] - 2 * geometry.center[0]) < .01);
  assert.ok(Math.abs(geometry.player[1] + geometry.hunter[1] - 2 * geometry.center[1]) < .01);
  assert.equal(geometry.nodes, map.nodes.length, "virtual actor positions never add playable nodes");
}
async function startDeathWill() {
  await command("reset");
  await command("hunter control auto");
  await command("hunter select death-will random");
  await command("ap set 100");
}
async function movePlayer(nodeId) {
  await command("player move " + nodeId);
  await idle();
  assert.equal((await state()).player, nodeId);
}
async function useCounter(item, target, direction) {
  await page.select("#counterDrawChoice", item);
  await page.$eval("#drawCounterItem", (button) => button.click());
  await page.$eval(".counter-slot:not([disabled])", (button) => button.click());
  await page.$eval("#useCounterItem", (button) => button.click());
  if (target) {
    const hit = '.map-node[data-node="' + target + '"] > .node-hit';
    await page.click(hit);
  }
  if (direction) {
    await page.keyboard.press("Arrow" + direction[0].toUpperCase() + direction.slice(1));
    await page.keyboard.press("Enter");
    await idle();
  }
}
async function clickBlankFromCounterAim() {
  const point = await page.$eval("#counterWaterAim", (aim) => {
    const svg = aim.ownerSVGElement;
    const center = new DOMPoint(0, 0).matrixTransform(aim.getScreenCTM());
    const matrix = svg.getScreenCTM();
    for (let radius = 70; radius <= 130; radius += 10) {
      for (let angle = 0; angle < 360; angle += 15) {
        const radians = angle * Math.PI / 180;
        const candidate = new DOMPoint(
          aim.transform.baseVal.consolidate().matrix.e + Math.cos(radians) * radius,
          aim.transform.baseVal.consolidate().matrix.f + Math.sin(radians) * radius,
        ).matrixTransform(matrix);
        const hit = document.elementFromPoint(candidate.x, candidate.y);
        if (!hit?.closest?.("[data-node], [data-side-node], [data-treehole-node], [data-actor-context]")) {
          return { x: candidate.x, y: candidate.y, centerX: center.x, centerY: center.y };
        }
      }
    }
    return null;
  });
  assert.ok(point, "find a blank point beyond the map node hit targets");
  await page.mouse.click(point.x, point.y);
}
try {
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto("http://127.0.0.1:4173/?v=death-will-symmetry", { waitUntil: "networkidle0" });
  await page.waitForFunction(() => window.LCBCommand && document.querySelector(".map-node"));
  await startDeathWill();
  await page.$eval("#hunterMoveSpeed", (input) => { input.value = "100"; input.dispatchEvent(new Event("input", { bubbles: true })); });
  await checkSymmetry();
  const gapSource = map.nodes.find((node) => centerSymmetricNode(map.nodes, node.id).virtual && node.id !== (map.start));
  assert.ok(gapSource);
  await command(`player move ${gapSource.id}`); await idle(); await checkSymmetry();
  assert.ok((await state()).hunter.startsWith("death-will:"));
  const output = resolve("outputs/death-will-symmetry"); mkdirSync(output, { recursive: true });
  await page.screenshot({ path: resolve(output, "virtual-landing.png") });
  const virtualPosition = (await state()).hunter;
  await command("undo"); await checkSymmetry();
  await command("redo"); await checkSymmetry();
  assert.equal((await state()).hunter, virtualPosition);
  results.push({ scenario: "center symmetry into absent node", virtualPosition, undoRedo: true });

  const realSource = map.nodes.find((node) => !centerSymmetricNode(map.nodes, node.id).virtual && node.id !== gapSource.id);
  await command(`player move ${realSource.id}`); await idle(); await checkSymmetry();
  while ((await state()).hunterSteps < 3) { await command("hunter advance"); await idle(); }
  const spawned = (await state()).units.find((unit) => unit.unitId === "death-will-proto");
  assert.ok(spawned);
  for (let index = 0; index < 2; index += 1) {
    const before = await state(); const dogBefore = before.units.find((unit) => unit.unitId === "death-will-proto");
    await command("hunter advance"); await idle();
    const after = await state(); const dogAfter = after.units.find((unit) => unit.unitId === "death-will-proto");
    assert.equal(distance(dogAfter.position, after.player), Math.max(0, distance(dogBefore.position, before.player) - 1));
    assert.equal(after.units.filter((unit) => unit.unitId === "death-will-proto").length, 1);
    results.push({ scenario: "summoned proto pursuit", turn: after.hunterSteps, from: dogBefore.position, to: dogAfter.position });
  }
  await command("hunter select proto random");
  const before = await state(); await command("hunter advance"); await idle(); const after = await state();
  assert.equal(distance(after.hunter, after.player), distance(before.hunter, before.player) - 1);
  results.push({ scenario: "standalone proto pursuit", from: before.hunter, to: after.hunter });

  await startDeathWill();
  for (let turn = 0; turn < 3; turn += 1) {
    await command("hunter advance");
    await idle();
  }
  await command("hunter move f3-r2-c1");
  await idle();
  await command("hunter move f3-r1-c1 death-will-proto");
  await idle();
  assert.ok(!(await state()).memory.pursuitTriggered);
  await command("hunter advance");
  await idle();
  const caught = await state();
  assert.equal(caught.units.find((unit) => unit.unitId === "death-will-proto").position, caught.hunter);
  assert.notEqual(caught.hunter, caught.player);
  assert.equal(caught.memory.pursuitTriggered, true);
  assert.equal(caught.memory.pursuitTrigger, "death-will-proto-contact");
  assert.match(await page.$eval("#playerPursuitNotice", (notice) => notice.textContent), /已被追猎/);
  results.push({ scenario: "proto catches the mirrored hunter and triggers player pursuit" });

  await command("gamemode 1");
  for (const scenario of [
    { item: "flash", landings: ["f3-r5-c5", "f3-r5-c4", "f3-r5-c3"], expected: ["f3-r1-c2", "f3-r1-c2", "f3-r1-c3"] },
    { item: "yu", target: "f3-r2-c2", afterUse: "f3-r2-c2", landings: ["f3-r5-c5"], expected: ["f3-r2-c3"] },
    { item: "water", target: "f3-r1-c2", direction: "right", afterUse: "f3-r1-c5", landings: ["f3-r4-c6"], expected: ["f3-r2-c5"] },
    { item: "millet", target: "f3-r1-c3", landings: ["f3-r5-c5", "f3-r4-c2", "f3-r3-c2"], expected: ["f3-r1-c3", "f3-r1-c3", "f3-r2-c3"] },
  ]) {
    await startDeathWill();
    await useCounter(scenario.item, scenario.target, scenario.direction);
    assert.equal((await state()).hunter, scenario.afterUse || "f3-r1-c2");
    for (const [index, landing] of scenario.landings.entries()) {
      await movePlayer(landing);
      assert.equal((await state()).hunter, scenario.expected[index], scenario.item + " after " + landing);
    }
    await command("hunter advance");
    await idle();
    assert.equal((await state()).hunter, scenario.expected.at(-1), "no displacement replay");
    results.push({ scenario: scenario.item, hunterPositions: scenario.expected });
  }
  const occupied = "f3-r1-c2";
  for (const item of ["mine", "instinct", "millet", "yu", "water"]) {
    await startDeathWill();
    const fieldCount = (await page.$$(".counter-field-marker")).length;
    await useCounter(item, occupied);
    const slot = ".counter-slot:not([disabled])";
    if (item === "mine") {
      assert.ok(await page.$(slot));
      assert.equal(await page.$('[data-counter-mine="' + occupied + '"]'), null);
      await page.$eval("#discardCounterItem", (button) => button.click());
    } else if (item === "instinct") {
      const sprite = '[data-counter-sprite="instinct"][data-node-id="' + occupied + '"]';
      assert.equal(await page.$eval(sprite + " foreignObject", (node) => node.getAttribute("width")), "208");
    } else if (item === "millet") {
      const bubble = ".counter-field-millet .counter-millet-bubble";
      await page.waitForSelector(bubble);
      assert.equal(await page.$eval(bubble, (image) => image.getAttribute("href")), "assets/player-tools/millet.png");
      assert.equal(await page.$eval(bubble, (image) => image.getAttribute("width")), "46");
      assert.ok(await page.$eval(bubble, (image) => getComputedStyle(image).animationName === "counter-millet-plant"));
      assert.ok(await page.$eval(".counter-millet-plots", (layer) => layer.parentElement.id === "counterMineLayer"));
      assert.equal(await page.$eval(bubble, (image) => getComputedStyle(image).animationIterationCount), "infinite");
      assert.ok(await page.$eval(bubble, (image) => {
        const [, , nodeY] = image.parentNode.getAttribute("transform").match(/^translate\(([-\d.]+) ([-\d.]+)\)$/);
        return Number(image.getAttribute("y")) + 46 <= Number(nodeY);
      }));
    } else if (item === "yu") {
      assert.equal(await page.$(slot), null);
      assert.equal((await page.$$(".counter-field-marker")).length, fieldCount);
      assert.equal(await page.$('[data-counter-sprite="yu"]'), null);
    } else {
      const aiming = "#counterWaterAim[data-open]";
      await page.waitForSelector(aiming, { visible: true });
      assert.equal(await page.$("#confirmCounterAim, #cancelCounterAim"), null);
      const pointOnRing = (x, y) => page.$eval("#counterAimRing", (ring, { x, y }) => {
        const point = new DOMPoint(x, y).matrixTransform(ring.getScreenCTM());
        return [point.x, point.y];
      }, { x, y });
      await page.mouse.move(...await pointOnRing(0, -36));
      await page.waitForSelector(aiming + '[data-direction="up"]');
      await page.mouse.move(...await pointOnRing(36, 0));
      await page.waitForSelector(aiming + '[data-direction="right"]');
      assert.equal((await state()).hunter, occupied);
      await page.keyboard.press("Escape");
      assert.equal(await page.$(aiming), null);
      assert.ok(await page.$(slot));
      await page.$eval("#useCounterItem", (button) => button.click());
      await page.click('.map-node[data-node="' + occupied + '"] > .node-hit');
      await page.mouse.move(...await pointOnRing(36, 0));
      await page.waitForSelector(aiming + '[data-direction="right"]');
      await page.mouse.down();
      await page.mouse.up();
      await clickBlankFromCounterAim();
      await idle();
      assert.equal((await state()).hunter, "f3-r1-c5");
      assert.equal(await page.$(aiming), null);
      assert.equal(await page.$(slot), null);
      await command("undo");
      assert.equal((await state()).hunter, occupied);
      assert.ok(await page.$(slot));
      assert.equal(await page.$(aiming), null);
      await page.$eval(slot, (button) => button.click());
      await page.$eval("#discardCounterItem", (button) => button.click());
    }
  }
  results.push({ scenario: "placement on occupied node and pointer aiming, cancel, confirm, undo" });
  await startDeathWill();
  await useCounter("water", "f3-r1-c1", "right");
  assert.equal((await state()).hunter, occupied);
  assert.ok(await page.$("#counterWaterAim[data-open]"));
  assert.ok(await page.$(".counter-slot:not([disabled])"));
  await page.keyboard.press("Escape");
  results.push({ scenario: "water cannot reach a hunter across a missing road", hunterPosition: occupied });
  await startDeathWill();
  await command("marker link f3-r5-c5 f3-r4-c6");
  await command("view hover-path on");
  await page.$eval('.map-node[data-node="f3-r5-c5"]', (node) => node.dispatchEvent(new MouseEvent("mouseenter")));
  await page.waitForSelector('[data-preview-unit="primary"][data-preview-node="f3-r2-c2"]');
  await command("player move f3-r5-c5");
  await idle();
  assert.equal((await state()).player, "f3-r4-c6");
  assert.equal((await state()).hunter, "f3-r2-c2");
  results.push({ scenario: "player portal landing matches preview", hunterPosition: "f3-r2-c2" });
  assert.deepEqual(errors, []);
  writeFileSync(resolve(output, "browser-test.json"), `${JSON.stringify({ results, errors }, null, 2)}\n`);
  console.log(JSON.stringify({ results, errors }));
} finally { await browser.close(); }
