import assert from "node:assert/strict";
import puppeteer from "puppeteer-core";

const browser = await puppeteer.launch({ executablePath: process.env.LCB_BROWSER_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true });
const page = await browser.newPage(); const errors = []; page.on("pageerror", (error) => errors.push(error.message));
const command = (text) => page.evaluate((value) => window.LCBCommand.execute(value), text);
const state = () => page.evaluate(() => window.LCBHunter.getState());
try {
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto("http://127.0.0.1:4173/?v=corpse-count", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.LCBCommand && document.querySelector("#mapSvg .map-node"));
  await command("reset"); await command("hunter control auto"); await command("hunter select corpse");
  assert.deepEqual(await page.$$eval("#hunterStagingTray .staging-token", (tokens) => tokens.map((token) => token.dataset.stagingUnit)), ["primary", "corpse-2", "corpse-3"]);
  await page.click("#autoDistributeHunter");
  const prepared = await state();
  assert.equal(prepared.units.filter((unit) => unit.alive !== false).length, 3);
  assert.ok(prepared.hunter);
  assert.equal(await page.$eval("#startHunterSession", (button) => button.disabled), false);
  await page.click("#startHunterSession");
  assert.equal((await state()).units.filter((unit) => unit.unitId !== "primary").length, 2);
  await page.click("#corpseRevealButton");
  const revealed = await state();
  assert.equal(revealed.units.filter((unit) => unit.alive !== false).length, 3);
  assert.equal(await page.$$eval(".actor-layer [data-hunter-unit]", (tokens) => tokens.length), 3);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ hunter: revealed.hunter, extraUnits: revealed.units.map((unit) => ({ id: unit.unitId, position: unit.position, hidden: unit.hidden })), renderedPieces: await page.$$eval(".actor-layer [data-hunter-unit]", (tokens) => tokens.map((token) => token.dataset.hunterUnit)), errors }));
} finally { await browser.close(); }
