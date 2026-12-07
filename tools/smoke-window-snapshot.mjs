import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import puppeteer from "puppeteer-core";

// Run with the local preview/recognition service started. The image follows the
// real OCR pipeline with controlled player and node evidence for specific cases.
const browser = await puppeteer.launch({
  executablePath: process.env.LCB_BROWSER_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  headless: true,
});
const fixture = readFileSync(new URL("../../示例/3f.png", import.meta.url));
let page;
try {
  page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.evaluateOnNewDocument(() => {
    localStorage.setItem("lcb-assistant.onboarding.v1", "seen");
    const test = window.snapshotTest = { captures: 0, applied: 0, position: "f3-r5-c5", hold: false, pending: false };
    let capturedPosition;
    window.addEventListener("lcb:recognition-updated", () => { test.applied++; });
    const service = async (path, payload) => {
      const response = await fetch("/api/recognition/" + path, {
        method: payload ? "POST" : "GET",
        headers: payload ? { "Content-Type": "application/json" } : undefined,
        body: payload ? JSON.stringify(payload) : undefined,
      });
      return response.json();
    };
    window.LCBDesktop = {
      listWindows: async () => [{ id: "window:fixture", title: "单次同步测试", kind: "window" }],
      selectDisplaySource: async () => ({ available: true, sourceId: "window:fixture" }),
      cvRuntimeStatus: () => service("status"),
      captureWindow: async () => {
        test.captures++;
        capturedPosition = test.position;
        const response = await fetch("/snapshot-fixture.png");
        const blob = await response.blob();
        const image = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = reject;
          reader.readAsDataURL(blob);
        });
        return { image };
      },
      recognizeText: async (request) => {
        const result = await service("ocr", request);
        if (request.autoPlayerGrid && result.available) {
          result.playerScan = { matches: [{ candidateId: capturedPosition, accepted: true, score: .99, margin: .20, x: 20, y: 20, width: 10, height: 10 }] };
          if (test.nodeEvidence) {
            const id = "node:f3-r2-c3";
            result.results = result.results.filter((entry) => !String(entry.id).endsWith(id.slice(5)));
            result.results.push({ id, ...test.nodeEvidence });
          }
          if (test.hold) {
            test.hold = false;
            test.pending = true;
            await new Promise((resolve) => { test.resume = resolve; });
            test.pending = false;
          }
        }
        return result;
      },
      matchNodeTemplates: (request) => service("templates", request),
    };
  });
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    if (request.url().endsWith("/snapshot-fixture.png")) request.respond({ status: 200, contentType: "image/png", body: fixture });
    else request.continue();
  });
  await page.goto(process.env.LCB_PREVIEW_URL || "http://127.0.0.1:4173/?verify=window-snapshot", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.LCBCommand && document.querySelector(".map-node"));
  const click = (selector) => page.$eval(selector, (element) => element.click());
  const state = () => page.evaluate(() => window.LCBHunter.getState());
  const metrics = () => page.evaluate(() => ({ captures: window.snapshotTest.captures, applied: window.snapshotTest.applied }));
  const status = () => page.$eval("#windowCaptureStatus", (element) => element.textContent);
  const command = async (text) => {
    const result = await page.evaluate((value) => window.LCBCommand.execute(value), text);
    assert.ok(result.ok, result.message);
    return result;
  };
  const ready = () => page.waitForFunction(() => !document.querySelector("#captureLiveFrameButton").disabled, { timeout: 30000 });
  const idle = () => page.waitForFunction(() => {
    const game = window.LCBHunter.getState();
    return !game.playerMoving && !game.hunterAnimating && !game.pendingHunterAdvances;
  }, { timeout: 20000 });
  const sync = async () => {
    await click("#captureLiveFrameButton");
    await ready();
  };
  const pauseSync = async () => {
    await page.evaluate(() => { window.snapshotTest.hold = true; });
    await click("#captureLiveFrameButton");
    await page.waitForFunction(() => window.snapshotTest.pending, { timeout: 30000 });
  };
  const resumeSync = async () => {
    await page.evaluate(() => window.snapshotTest.resume());
    await ready();
  };

  const currentConstruction = () => page.$eval("#constructionSelect", (select) => select.value);
  assert.equal(await currentConstruction(), "3a");
  await click("#captureLiveFrameButton");
  await page.waitForFunction(() => document.querySelector("#windowSourceSelect").options.length > 1);
  await page.select("#windowSourceSelect", "window:fixture");
  await click("#toggleMonitorButton");
  await ready();
  await wait(800);
  assert.deepEqual(await metrics(), { captures: 0, applied: 0 });
  await sync();
  assert.match(await status(), /^已同步/);
  assert.equal(await currentConstruction(), "3f");
  const nodeIcon = () => page.$eval('[data-node="f3-r2-c3"] .node-asset', (image) => image.getAttribute("href"));
  assert.match(await nodeIcon(), /battle_normal/);
  await command("hunter select proto random");
  await command("hunter control auto");
  if (!(await state()).hunterStarted) {
    await click("#autoDistributeHunter");
    await click("#startHunterSession");
  }
  const before = await state();
  assert.equal(before.hunterStarted, true);
  await page.evaluate(() => { window.snapshotTest.position = "f3-r5-c6"; });
  await wait(800);
  assert.deepEqual(await metrics(), { captures: 1, applied: 1 });
  await sync();
  await idle();
  const after = await state();
  assert.equal(after.player, before.player);
  assert.equal(after.hunterSteps, before.hunterSteps);
  assert.equal(after.hunter, before.hunter);
  await sync();
  assert.equal((await state()).hunterSteps, before.hunterSteps);
  assert.deepEqual(await metrics(), { captures: 3, applied: 3 });
  console.log("PASS: captures synchronize nodes without changing actor positions or turns.");

  await pauseSync();
  await page.evaluate(() => {
    for (let i = 0; i < 4; i++) window.dispatchEvent(new KeyboardEvent("keydown", { key: "F8", ctrlKey: true, shiftKey: true }));
  });
  assert.equal((await metrics()).captures, 4);
  await command("ap set 13");
  await resumeSync();
  assert.equal((await metrics()).applied, 4);
  assert.match((await command("status")).message, /AP 13[/]/);
  assert.match(await status(), /^已同步/);
  console.log("PASS: concurrent shortcuts are ignored and node sync preserves an AP edit.");

  await pauseSync();
  await command("map set 3a");
  await resumeSync();
  assert.equal((await metrics()).applied, 4);
  assert.match((await command("status")).message, /构造 3a/);
  console.log("PASS: changing the map rejects the previous map's delayed result.");

  await pauseSync();
  await click("#stopLiveCaptureButton");
  await resumeSync();
  assert.equal((await metrics()).applied, 4);
  assert.match(await status(), /已断开/);
  await wait(800);
  assert.deepEqual(await metrics(), { captures: 6, applied: 4 });
  console.log("PASS: disconnect discards pending results and captures stop.");

  await command("map set 3f");
  const playerBeforeReconnect = (await state()).player;
  await click("#captureLiveFrameButton");
  await page.select("#windowSourceSelect", "window:fixture");
  await click("#toggleMonitorButton");
  await ready();
  await sync();
  assert.equal((await state()).player, playerBeforeReconnect);
  assert.equal((await metrics()).applied, 5);
  const reconnected = await state();
  await sync();
  assert.equal((await state()).hunterSteps, reconnected.hunterSteps);
  assert.deepEqual(await metrics(), { captures: 8, applied: 6 });
  console.log("PASS: reconnect resumes node synchronization.");

  await pauseSync();
  await command("node set r2c3 shop");
  await resumeSync();
  assert.deepEqual(await metrics(), { captures: 9, applied: 6 });
  assert.match(await status(), /地图或节点已更改/);
  const nodeType = async () => JSON.parse((await command("node show r2c3")).message).type;
  assert.equal(await nodeType(), "shop");
  const syncNode = async (text, confidence, accepted = true) => {
    await page.evaluate((evidence) => { window.snapshotTest.nodeEvidence = evidence; },
      { text, confidence, semantic: { accepted } });
    await sync();
    assert.match(await status(), /^已同步/);
    return nodeType();
  };
  assert.equal(await syncNode("不期而遇", .85), "event");
  assert.notEqual(await syncNode("未知节点", .99, false), "unknown");
  assert.equal(await syncNode("林间空地", .99), "empty");
  assert.equal(await syncNode("不期而遇", .99), "event");
  assert.match(await nodeIcon(), /icon_incident/);
  assert.deepEqual(await metrics(), { captures: 13, applied: 10 });
  await command("map set 3a");
  await command("hunter select proto random");
  if (!(await state()).hunterStarted) {
    await click("#autoDistributeHunter");
    await click("#startHunterSession");
  }
  assert.equal((await state()).hunterStarted, true);
  await sync();
  assert.equal(await currentConstruction(), "3f");
  assert.match(await nodeIcon(), /icon_incident/);
  assert.deepEqual(errors, []);
  console.log("PASS: fresh window imports overwrite manual node edits and show the detected construction during combat.");
} catch (error) {
  if (page) console.error(await page.evaluate(() => ({
    boot: document.querySelector("#appLoadError")?.textContent,
    capture: document.querySelector("#windowCaptureStatus")?.textContent,
    recognition: document.querySelector("#recognitionStatus")?.textContent,
    captures: window.snapshotTest?.captures, applied: window.snapshotTest?.applied,
  })).catch(() => null));
  throw error;
} finally {
  await browser.close();
}
