import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import puppeteer from "puppeteer-core";

const browser = await puppeteer.launch({ executablePath: process.env.LCB_BROWSER_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true });
const page = await browser.newPage(); const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const command = (text) => page.evaluate((value) => window.LCBCommand.execute(value), text);
const state = () => page.evaluate(() => window.LCBHunter.getState());
const idle = () => page.waitForFunction(() => !window.LCBHunter.getState().hunterAnimating && !window.LCBHunter.getState().playerMoving, { timeout: 20000, polling: 50 });
try {
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto("http://127.0.0.1:4173/?v=summoner-mines", { waitUntil: "networkidle0" });
  await page.waitForFunction(() => window.LCBCommand && document.querySelector(".map-node"));
  await command("reset"); await command("hunter control auto"); await command("hunter select summoner");
  await page.click("#startHunterSession");
  const first = await page.$eval("#mapSvg .map-node:not(.is-player)", (node) => node.dataset.node);
  await command(`player move ${first}`); await idle();
  const firstCount = await page.$$eval(".summoner-reveal-count", (nodes) => nodes.map((node) => ({ id: node.dataset.summonerNode, text: node.textContent })));
  assert.ok(firstCount.length > 0);
  assert.equal(await page.$$eval(".summoner-reveal-count", (labels) => labels.every((label) => {
    const hit = label.ownerSVGElement.querySelector('.map-node[data-node="' + label.dataset.summonerNode + '"] .node-hit');
    return label.getAttribute("x") === hit?.getAttribute("cx") && label.getAttribute("y") === hit?.getAttribute("cy");
  })), true);
  assert.ok(firstCount.some((item) => item.text === "0"), "zero count must be visible when no mine is adjacent");
  const second = await page.$eval(`#mapSvg .map-node:not([data-node="${first}"]):not(.is-player)`, (node) => node.dataset.node);
  await command(`player move ${second}`); await idle();
  const secondCount = await page.$$eval(".summoner-reveal-count", (nodes) => nodes.map((node) => ({ id: node.dataset.summonerNode, text: node.textContent })));
  for (const item of firstCount) assert.ok(secondCount.some((next) => next.id === item.id && next.text === item.text), `previous count ${item.id} must persist`);
  const output = resolve("outputs/summoner-mines"); mkdirSync(output, { recursive: true });
  await page.screenshot({ path: resolve(output, "persistent-counts.png") });
  assert.deepEqual(errors, []);
  const result = { firstRevealed: firstCount.length, secondRevealed: secondCount.length, persistent: true, zeroVisible: secondCount.some((item) => item.text === "0"), errors };
  writeFileSync(resolve(output, "browser-test.json"), `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify(result));
} finally { await browser.close(); }
