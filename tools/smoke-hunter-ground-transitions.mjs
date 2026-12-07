import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import puppeteer from "puppeteer-core";
import { HUNTER_DEFINITIONS } from "../hunters/index.mjs";

const assets = JSON.parse(readFileSync("config/assets.json", "utf8"));
const anchors = {};
function collect(value) {
  if (!value || typeof value !== "object") return;
  if (value.mime === "video/webm" && value.path) { anchors[value.path] = value.groundAnchor; return; }
  Object.values(value).forEach(collect);
}
collect(assets.enemies);
const browser = await puppeteer.launch({ executablePath: process.env.LCB_BROWSER_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true });
const page = await browser.newPage();
const errors = [];
const results = [];
const offmap = [];
page.on("pageerror", (error) => errors.push(error.message));
try {
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto("http://127.0.0.1:4173/?v=hunter-ground-transition", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.LCBCommand && document.querySelector("#mapSvg .map-node"));
  const command = (text) => page.evaluate((value) => window.LCBCommand.execute(value), text);
  const ids = HUNTER_DEFINITIONS.map((item) => item.id).filter((id) => !["s", "a3", "a4", "lorentz", "summoner", "black-snake", "terminal"].includes(id));
  for (const id of ids) {
    await command(`hunter select ${id} random`);
    await page.waitForFunction(() => [...document.querySelectorAll("#mapSvg .hunter-video")].filter((video) => !video.classList.contains("hunter-video-next")).every((video) => video.readyState >= 2));
    const target = await page.evaluate(() => {
      const state = window.LCBHunter.getState();
      const nodes = [...document.querySelectorAll("#mapSvg .map-node")];
      const center = (node) => { const hit = node.querySelector(".node-hit"); return { x: hit.cx.baseVal.value, y: hit.cy.baseVal.value }; };
      if (!state.hunter) return null;
      const from = center(nodes.find((node) => node.dataset.node === state.hunter));
      return nodes.filter((node) => ![state.hunter, state.player].includes(node.dataset.node)).sort((a, b) => {
        const ap = center(a); const bp = center(b);
        return Math.hypot(ap.x - from.x, ap.y - from.y) - Math.hypot(bp.x - from.x, bp.y - from.y);
      })[0].dataset.node;
    });
    if (!target) {
      assert.ok(["b6", "c5", "death-will"].includes(id), id + " has no starting node");
      offmap.push(id);
      continue;
    }
    await page.evaluate((anchors) => {
      window.anchorTrace = { running: true, frames: 0, errors: [], clips: new Set() };
      const sample = () => {
        const trace = window.anchorTrace;
        for (const video of document.querySelectorAll("#mapSvg .hunter-foreign-padded > .hunter-video")) {
          const style = getComputedStyle(video);
          if (Number(style.opacity) < .5 || style.visibility === "hidden") continue;
          const path = decodeURIComponent(new URL(video.src).pathname).split("/assets/").at(-1);
          const anchor = anchors[path];
          const token = video.closest("[data-hunter-unit]");
          if (!anchor || !token) continue;
          const rect = video.getBoundingClientRect();
          if (!rect.width || !rect.height) continue; // Concealed corpse tokens have no rendered box.
          const scale = Math.min(rect.width / anchor.width, rect.height / anchor.height);
          const sign = video.classList.contains("hunter-facing-left") ? -1 : 1;
          const foot = { x: rect.left + rect.width / 2 + sign * (anchor.x - anchor.width / 2) * scale, y: rect.bottom - (anchor.height - anchor.y) * scale };
          const node = new DOMPoint(0, 0).matrixTransform(token.getScreenCTM());
          const dx = foot.x - node.x; const dy = foot.y - node.y;
          if (Math.abs(dx) > .1 || Math.abs(dy) > .1) trace.errors.push({ path, dx, dy });
          trace.clips.add(path); trace.frames += 1;
        }
        if (trace.running) requestAnimationFrame(sample);
      };
      sample();
    }, anchors);
    await command(`hunter move ${target}`);
    await page.waitForFunction(() => !window.LCBHunter.getState().hunterAnimating, { timeout: 20000 });
    await page.waitForFunction(() => !document.querySelector("#mapSvg .hunter-video-next"));
    const trace = await page.evaluate(() => {
      window.anchorTrace.running = false;
      return { ...window.anchorTrace, clips: [...window.anchorTrace.clips] };
    });
    assert.ok(trace.frames > 0 || id === "corpse", id);
    assert.deepEqual(trace.errors, [], `${id}: every visible frame keeps its own clip anchor during cross-fade`);
    results.push({ id, frames: trace.frames, clips: trace.clips });
    if (results.length % 10 === 0) console.log(`Checked ${results.length}/${ids.length} hunter movement transitions`);
  }
  assert.deepEqual(errors, []);
  const reportDir = resolve("outputs/hunter-ground-audit"); mkdirSync(reportDir, { recursive: true });
  writeFileSync(resolve(reportDir, "transition-audit.json"), `${JSON.stringify({ results, offmap, errors }, null, 2)}\n`);
  console.log(JSON.stringify({ hunters: results.length, offmap, frames: results.reduce((sum, item) => sum + item.frames, 0), errors }));
} finally { await browser.close(); }
