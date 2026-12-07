import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import puppeteer from "puppeteer-core";

const browser = await puppeteer.launch({
  executablePath: process.env.LCB_BROWSER_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  headless: true,
});
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
try {
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto(process.env.LCB_TEST_URL || "http://127.0.0.1:4173/?v=ground-anchor", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.LCBCommand && document.querySelector("#mapSvg .map-node"));
  await page.evaluate(() => window.LCBCommand.execute("hunter select corpse"));
  const units = await page.$$eval(".staging-token", (buttons) => buttons.map((button) => button.dataset.stagingUnit));
  assert.equal(units.length, 3);
  const targets = await page.$$eval("#mapSvg .map-node:not(.is-player)", (nodes) => nodes.slice(0, 3).map((node) => node.dataset.node));
  await page.setDragInterception(true);
  for (const [index, unitId] of units.entries()) {
    const source = await page.$(`[data-staging-unit="${unitId}"]`);
    const target = await page.$(`[data-node="${targets[index]}"] .node-hit`);
    const from = await source.boundingBox(); const to = await target.boundingBox();
    await page.mouse.dragAndDrop(
      { x: from.x + from.width / 2, y: from.y + from.height / 2 },
      { x: to.x + to.width / 2, y: to.y + to.height / 2 },
    );
    await page.waitForFunction((id) => !document.querySelector(`[data-staging-unit="${id}"]`), {}, unitId);
  }
  const results = [];
  for (const width of [1440, 800]) {
    await page.setViewport({ width, height: 900 });
    await page.waitForFunction(() => [...document.querySelectorAll("#mapSvg .hunter-video")].every((video) => video.readyState >= 2));
    for (const mirrored of [false, true]) {
      const measurements = await page.evaluate(async ({ mirrored }) => {
        const units = window.LCBHunter.getState().units;
        return Promise.all(units.map(async (unit) => {
          const token = document.querySelector(`#mapSvg [data-hunter-unit="${unit.unitId}"]`);
          const video = token.querySelector(".hunter-video");
          video.pause(); video.classList.toggle("hunter-facing-left", mirrored);
          const canvas = document.createElement("canvas"); canvas.width = video.videoWidth; canvas.height = video.videoHeight;
          const context = canvas.getContext("2d"); context.drawImage(video, 0, 0);
          const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
          let bottom = -1;
          for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
            if (pixels[(y * canvas.width + x) * 4 + 3] >= 225) bottom = y;
          }
          let minX = canvas.width; let maxX = 0;
          for (let y = Math.max(0, bottom - 12); y <= bottom; y++) for (let x = 0; x < canvas.width; x++) {
            if (pixels[(y * canvas.width + x) * 4 + 3] >= 225) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); }
          }
          const footX = (minX + maxX) / 2;
          const rect = video.getBoundingClientRect();
          const scale = Math.min(rect.width / canvas.width, rect.height / canvas.height);
          const x = rect.left + rect.width / 2 + (mirrored ? -1 : 1) * (footX - canvas.width / 2) * scale;
          const y = rect.bottom - (canvas.height - bottom - 1) * scale;
          const hit = document.querySelector(`[data-node="${unit.position}"] .node-hit`);
          const point = new DOMPoint(hit.cx.baseVal.value, hit.cy.baseVal.value).matrixTransform(hit.getScreenCTM());
          return { unitId: unit.unitId, node: unit.position, mirrored, dx: x - point.x, dy: y - point.y };
        }));
      }, { mirrored });
      for (const item of measurements) {
        assert.ok(Math.abs(item.dx) < 1 && Math.abs(item.dy) < 1, JSON.stringify({ width, ...item }));
      }
      results.push({ width, measurements });
    }
  }
  assert.deepEqual(errors, []);
  mkdirSync(resolve("outputs/hunter-controls"), { recursive: true });
  await page.screenshot({ path: resolve("outputs/hunter-controls/ground-anchor.png") });
  console.log(JSON.stringify({ results, errors }));
} finally { await browser.close(); }
