import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import puppeteer from "puppeteer-core";
import { HUNTER_DEFINITIONS } from "../hunters/index.mjs";

const manifest = JSON.parse(readFileSync("config/assets.json", "utf8"));
const assetByPath = {};
const collect = (value) => {
  if (!value || typeof value !== "object") return;
  if (value.mime === "video/webm" && value.path) { assetByPath[value.path] = value; return; }
  Object.values(value).forEach(collect);
};
collect(manifest.enemies);
const reportDir = resolve("outputs/hunter-ground-audit");
mkdirSync(reportDir, { recursive: true });
const browser = await puppeteer.launch({ executablePath: process.env.LCB_BROWSER_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const results = [];
const command = (text) => page.evaluate((value) => window.LCBCommand.execute(value), text);
try {
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto(process.env.LCB_TEST_URL || "http://127.0.0.1:4173/?v=all-hunter-foot-audit", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.LCBCommand && document.querySelector("#mapSvg .map-node"));
  await page.setDragInterception(true);
  const ids = process.env.LCB_AUDIT_HUNTERS?.split(",") || HUNTER_DEFINITIONS.map((hunter) => hunter.id);
  for (const id of ids) {
    await page.setViewport({ width: 1440, height: 900 });
    await command(`hunter select ${id}`);
    const unitIds = await page.$$eval(".staging-token", (nodes) => nodes.map((node) => node.dataset.stagingUnit));
    const targets = await page.$$eval("#mapSvg .map-node:not(.is-player)", (nodes) => nodes.slice(5, 5 + 8).map((node) => node.dataset.node));
    for (const [index, unitId] of unitIds.entries()) {
      const from = await (await page.$(`[data-staging-unit="${unitId}"]`)).boundingBox();
      const to = await (await page.$(`[data-node="${targets[index]}"] .node-hit`)).boundingBox();
      await page.mouse.dragAndDrop({ x: from.x + from.width / 2, y: from.y + from.height / 2 }, { x: to.x + to.width / 2, y: to.y + to.height / 2 });
      await page.waitForFunction(({ unitId, position, id }) => id === "s" ? Boolean(window.LCBHunter.getState().memory.sPlacementPoint) : window.LCBHunter.getState().units.some((unit) => unit.unitId === unitId && unit.position === position), {}, { unitId, position: targets[index], id });
    }
    // Reposition a deployed piece with the map's pointer-drag path as well.
    // Keep the grab-to-foot offset while dragging rather than moving the foot
    // to the mouse cursor; Lorentz deliberately stays fixed at map center.
    if (unitIds.includes("primary") && id !== "lorentz") {
      const targetId = targets[unitIds.length + 1];
      const drag = await page.evaluate((targetId) => {
        const token = document.querySelector('#mapSvg [data-hunter-unit="primary"]');
        const hit = token.querySelector(".actor-context-hit");
        const matrix = token.getScreenCTM();
        const start = new DOMPoint(hit.cx.baseVal.value, hit.cy.baseVal.value).matrixTransform(matrix);
        const foot = new DOMPoint(0, 0).matrixTransform(matrix);
        const node = document.querySelector(`[data-node="${targetId}"] .node-hit`);
        const target = new DOMPoint(node.cx.baseVal.value, node.cy.baseVal.value).matrixTransform(node.getScreenCTM());
        return { start: { x: start.x, y: start.y }, end: { x: target.x + start.x - foot.x, y: target.y + start.y - foot.y } };
      }, targetId);
      await page.mouse.move(drag.start.x, drag.start.y); await page.mouse.down();
      await page.mouse.move(drag.end.x, drag.end.y, { steps: 8 }); await page.mouse.up();
      if (id === "s") {
        const distance = await page.$eval('[data-node="'+targetId+'"] .node-hit', node => {
          const point = window.LCBHunter.getState().memory.sPlacementPoint;
          return Math.hypot(point.x-node.cx.baseVal.value, point.y-node.cy.baseVal.value);
        });
        assert.ok(distance < 2, "free placement follows the pointer");
      } else assert.equal(await page.evaluate(() => window.LCBHunter.getState().hunter), targetId, `${id}: on-map drag snaps to the target node`);
    }
    await page.waitForFunction(() => [...document.querySelectorAll("#mapSvg .actor-layer .hunter-video")].every((video) => video.readyState >= 2 && video.videoWidth > 0));
    await page.evaluate(() => document.querySelectorAll("#mapSvg .hunter-video").forEach((video) => { video.pause(); video.currentTime = 0; }));
    await page.waitForFunction(() => [...document.querySelectorAll("#mapSvg .actor-layer .hunter-video")].every((video) => !video.seeking));
    for (const width of [1440, 800]) {
      await page.setViewport({ width, height: 900 });
      for (const mirrored of [false, true]) {
        const measurements = await page.evaluate(({ assetByPath, mirrored }) => {
          const svg = document.querySelector("#mapSvg");
          return window.LCBHunter.getState().units.filter(unit => unit.position).map((unit) => {
            const token = svg.querySelector(`[data-hunter-unit="${unit.unitId}"]`);
            const video = token?.querySelector(".hunter-video");
            if (!video) return { unitId: unit.unitId, noVideo: true };
            video.classList.toggle("hunter-facing-left", mirrored);
            const path = decodeURIComponent(new URL(video.src).pathname).split("/assets/").at(-1);
            const asset = assetByPath[path];
            const anchor = asset?.groundAnchor;
            if (!anchor) return { unitId: unit.unitId, path, missingAnchor: true };
            const rect = video.getBoundingClientRect();
            const scale = Math.min(rect.width / anchor.width, rect.height / anchor.height);
            const x = rect.left + rect.width / 2 + (mirrored ? -1 : 1) * (anchor.x - anchor.width / 2) * scale;
            const y = rect.bottom - (anchor.height - anchor.y) * scale;
            const hit = svg.querySelector(`[data-node="${unit.position}"] .node-hit`);
            const node = new DOMPoint(hit.cx.baseVal.value, hit.cy.baseVal.value).matrixTransform(hit.getScreenCTM());
            return { unitId: unit.unitId, path, animation: video.dataset.animation, dx: x - node.x, dy: y - node.y };
          });
        }, { assetByPath, mirrored });
        for (const measurement of measurements) assert.ok(!measurement.missingAnchor && !measurement.noVideo && Math.abs(measurement.dx) < .1 && Math.abs(measurement.dy) < .1, JSON.stringify({ id, width, mirrored, ...measurement }));
        results.push({ id, width, mirrored, measurements });
      }
    }
    if (["c4", "charger", "beast", "b10", "a2", "knight"].includes(id)) {
      await page.setViewport({ width: 1440, height: 900 });
      await page.screenshot({ path: resolve(reportDir, `${id}-placed.png`) });
      const foot = await page.$eval('#mapSvg [data-hunter-unit="primary"]', (token) => {
        const point = new DOMPoint(0, 0).matrixTransform(token.getScreenCTM()); return { x: point.x, y: point.y };
      });
      await page.screenshot({ path: resolve(reportDir, `${id}-foot.png`), clip: { x: foot.x - 95, y: foot.y - 150, width: 190, height: 175 } });
    }
    console.log(`${id}: ${unitIds.length} pieces aligned at both widths and facings`);
  }
  assert.deepEqual(errors, []);
  writeFileSync(resolve(reportDir, process.env.LCB_AUDIT_HUNTERS ? "browser-audit-subset.json" : "browser-audit.json"), `${JSON.stringify({ results, errors }, null, 2)}\n`);
  console.log(JSON.stringify({ hunters: ids.length, measurements: results.flatMap((result) => result.measurements).length, errors }));
} finally { await browser.close(); }
