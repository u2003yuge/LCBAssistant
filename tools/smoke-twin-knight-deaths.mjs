import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import puppeteer from "puppeteer-core";

const twins = JSON.parse(readFileSync("config/assets.json", "utf8")).enemies.c3;
const browser = await puppeteer.launch({ executablePath: process.env.LCB_BROWSER_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true });
const page = await browser.newPage();
const errors = [];
const results = [];
page.on("pageerror", (error) => errors.push(error.message));
const command = (text) => page.evaluate((value) => window.LCBCommand.execute(value), text);
const idle = () => page.waitForFunction(() => !window.LCBHunter.getState().hunterAnimating, { timeout: 20000 });
const output = resolve("outputs/twin-knight-deaths"); mkdirSync(output, { recursive: true });
try {
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto("http://127.0.0.1:4173/?v=twin-knight-deaths", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.LCBCommand && document.querySelector("#mapSvg .map-node"));
  await page.$eval("#hunterMoveSpeed", (input) => { input.value = "100"; input.dispatchEvent(new Event("input", { bubbles: true })); });
  for (const [random, retiring, survivor] of [[.1, "c3-second", "primary"], [.9, "primary", "c3-second"]]) {
    await command("hunter select c3 random");
    for (let turn = 0; turn < 4; turn += 1) { await page.evaluate(() => window.LCBHunter.advance({ force: true })); await idle(); }
    assert.equal(await page.evaluate(() => window.LCBHunter.getState().hunterSteps), 4);
    await page.evaluate(() => {
      window.twinDeathEvents = [];
      if (window.twinDeathListener) document.removeEventListener("ended", window.twinDeathListener, true);
      window.twinDeathListener = (event) => {
        const video = event.target;
        if (!video.matches?.(".hunter-video") || video.dataset.animation !== "die") return;
        const unitId = video.dataset.unitId;
        window.twinDeathEvents.push({ unitId, source: video.getAttribute("src"), duration: video.duration, currentTime: video.currentTime,
          tokenStillPresent: Boolean(document.querySelector(`#mapSvg [data-hunter-unit="${unitId}"]`)), at: performance.now() });
      };
      document.addEventListener("ended", window.twinDeathListener, true);
    });
    await page.evaluate((random) => {
      const original = Math.random;
      try { Math.random = () => random; window.LCBHunter.advance({ force: true }); }
      finally { Math.random = original; }
    }, random);
    await page.waitForFunction((unitId) => {
      const video = [...document.querySelectorAll("#mapSvg .hunter-video")].find((video) => video.dataset.unitId === unitId && video.dataset.animation === "die");
      return video?.readyState >= 2 && video.currentTime > .12 && !video.ended;
    }, { timeout: 10000 }, retiring);
    const during = await page.evaluate((unitId) => {
      const token = document.querySelector(`#mapSvg [data-hunter-unit="${unitId}"]`);
      const video = token.querySelector('.hunter-video[data-animation="die"]');
      return { source: video.getAttribute("src"), loop: video.loop, playbackRate: video.playbackRate, duration: video.duration,
        currentTime: video.currentTime, alive: window.LCBHunter.getState().units.some((unit) => unit.unitId === unitId && unit.alive !== false) };
    }, retiring);
    const expected = retiring === "primary" ? twins.animations.die : twins.unitAnimations["c3-second"].die;
    assert.ok(during.source.includes(expected.path)); assert.equal(during.loop, false); assert.equal(during.playbackRate, 1); assert.equal(during.alive, true);
    await page.screenshot({ path: resolve(output, `${retiring}-retiring.png`) });
    await idle();
    const after = await page.evaluate(() => ({ state: window.LCBHunter.getState(), events: window.twinDeathEvents }));
    const event = after.events.find((item) => item.unitId === retiring && item.source.includes(expected.path));
    assert.ok(event, `${retiring}: Die must emit ended before despawn`);
    assert.equal(event.tokenStillPresent, true);
    assert.ok(Math.abs(event.currentTime - event.duration) < .02);
    assert.equal(after.state.units.some((unit) => unit.unitId === retiring && unit.alive !== false), false);
    assert.equal(await page.$(`#mapSvg [data-hunter-unit="${retiring}"]`), null);
    assert.equal(after.state.memory.enragedUnit, survivor);
    assert.equal(after.state.units.some((unit) => unit.unitId === survivor && unit.alive !== false), true);
    results.push({ retiring, survivor, character: expected.sourceCharacter, during, ended: event });
  }
  assert.deepEqual(errors, []);
  writeFileSync(resolve(output, "browser-test.json"), `${JSON.stringify({ results, errors }, null, 2)}\n`);
  console.log(JSON.stringify({ results, errors }));
} finally { await browser.close(); }
