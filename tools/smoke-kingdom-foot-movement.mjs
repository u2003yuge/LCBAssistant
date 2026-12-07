import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import puppeteer from "puppeteer-core";
import { kingdomPlayerMovement } from "../hunters/kingdom-movement.mjs";

const catalog = JSON.parse(readFileSync("config/map-constructions.json", "utf8"));
const browser = await puppeteer.launch({ executablePath: process.env.LCB_BROWSER_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const command = (text) => page.evaluate((value) => window.LCBCommand.execute(value), text);
const state = () => page.evaluate(() => window.LCBHunter.getState());
const idle = () => page.waitForFunction(() => !window.LCBHunter.getState().hunterAnimating && !window.LCBHunter.getState().playerMoving, { timeout: 20000 });
const ap = () => page.$eval("#mapActionPoints", (node) => Number(node.textContent));
const neighbors = (map, id) => map.edges.flatMap(([a, b]) => a === id ? [b] : b === id ? [a] : []);
try {
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto("http://127.0.0.1:4173/?v=kingdom-foot", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.LCBCommand && document.querySelector("#mapSvg .map-node"));
  const map = catalog.constructions.find((map) => map.id === "3a");
  await command("hunter select b1 random");
  await page.$eval("#hunterMoveSpeed", (input) => { input.value = "100"; input.dispatchEvent(new Event("input", { bubbles: true })); });
  await page.evaluate(() => window.LCBHunter.advance({ force: true })); await idle();
  await command("hunter control manual");
  const initial = await state();
  assert.ok(!initial.memory.kingdomNodes.includes(initial.player), "start outside the live kingdom");
  const kingdom = new Set(initial.memory.kingdomNodes);
  const entry = map.nodes.find((node) => kingdom.has(node.id) && neighbors(map, node.id).some((id) => !kingdom.has(id) && id !== initial.hunter));
  assert.ok(entry, "fixture includes an edge leaving the real aura");
  const exit = neighbors(map, entry.id).find((id) => !kingdom.has(id) && id !== initial.hunter);

  assert.equal(await page.evaluate(() => { window.LCBHunter.setPlayerItems(["m08"]); return window.LCBHunter.usePlayerItem("m08"); }), true);
  await command(`player move ${entry.id}`); await idle();
  assert.equal((await state()).player, entry.id, "an item used outside may enter the kingdom");
  // Keep the hunter stationary while exercising the player's input policy.
  await command("hunter control auto"); await command("hunter control manual");
  const adjacent = neighbors(map, entry.id);
  for (const id of adjacent) assert.ok((await command(`node set ${id} battle_normal`)).ok);
  const { allowedNodeIds: allowed } = kingdomPlayerMovement({
    hunterId: "b1", player: entry.id, kingdomNodes: [...kingdom], edges: map.edges,
    nodes: map.nodes.map((node) => adjacent.includes(node.id) ? { ...node, type: "battle_normal", semanticType: "battle_normal" } : node),
  });
  const far = map.nodes.find((node) => node.id !== entry.id && !allowed.includes(node.id));
  assert.ok(far);
  const before = await state(); const beforeAp = await ap();
  assert.deepEqual((await page.$$eval(".kingdom-foot-reachable", (nodes) => nodes.map((node) => node.dataset.node))).sort(), [...new Set(allowed)].sort());
  assert.equal(await page.$eval(`[data-node="${far.id}"]`, (node) => node.getAttribute("aria-disabled")), "true");

  await page.click(`#mapSvg [data-node="${far.id}"] .node-hit`);
  assert.deepEqual(await state(), before, "a click on a distant node cannot move either side");
  assert.equal(await ap(), beforeAp);
  await page.$eval(`#mapSvg [data-node="${far.id}"]`, (node) => node.focus()); await page.keyboard.press("Enter");
  assert.equal((await state()).player, entry.id, "keyboard activation cannot bypass the policy");
  assert.equal((await command(`player move ${far.id}`)).ok, false, "commands enforce the same foot route rules");
  await command(`marker link ${entry.id} ${far.id}`);
  assert.equal((await command(`player move ${far.id}`)).ok, false, "a portal shortcut is not a real adjacent road");
  assert.equal((await state()).player, entry.id); assert.equal(await ap(), beforeAp);

  await page.evaluate(() => window.LCBHunter.setPlayerItems(["m08"]));
  const inventory = await command("item list");
  assert.equal(await page.evaluate(() => window.LCBHunter.usePlayerItem("m08")), false);
  assert.deepEqual(await command("item list"), inventory, "forbidden item use does not consume inventory");
  assert.equal(await page.$$eval(".player-artifact-reachable", (nodes) => nodes.length), 0);

  const output = resolve("outputs/kingdom-foot-movement"); mkdirSync(output, { recursive: true });
  await page.screenshot({ path: resolve(output, "restricted-nodes.png") });
  await command(`player move ${exit}`); await idle();
  assert.equal((await state()).player, exit, "one ordinary edge may leave the kingdom");
  assert.equal(await ap(), beforeAp - 1, "one foot step consumes exactly one action point");
  assert.equal((await state()).hunterSteps, before.hunterSteps, "manual hunter remains independent");
  assert.equal(await page.$$eval(".kingdom-foot-unreachable", (nodes) => nodes.length), 0);

  await command("hunter control auto"); await command("hunter control manual");
  await command("marker clear all");
  const outsideTarget = map.nodes.find((node) => node.id !== exit && !neighbors(map, exit).includes(node.id));
  await command(`player move ${outsideTarget.id}`); await idle();
  assert.equal((await state()).player, outsideTarget.id, "ordinary movement resumes outside the kingdom");
  assert.deepEqual(errors, []);
  const result = { entry: entry.id, allowed, blocked: far.id, exit, clickBlocked: true, keyboardBlocked: true,
    commandBlocked: true, portalShortcutBlocked: true, artifactBlockedWithoutConsumption: true,
    oneStepCost: 1, restoredOutside: true, errors };
  writeFileSync(resolve(output, "browser-test.json"), `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify(result));
} finally { await browser.close(); }
