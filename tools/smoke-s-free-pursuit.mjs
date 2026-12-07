import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import puppeteer from "puppeteer-core";

const browser = await puppeteer.launch({ executablePath: process.env.LCB_BROWSER_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true });
const page = await browser.newPage(); const errors = []; const results = [];
page.on("pageerror", (error) => errors.push(error.message));
const command = (text) => page.evaluate((value) => window.LCBCommand.execute(value), text);
const state = () => page.evaluate(() => window.LCBHunter.getState());
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
try {
  await page.setViewport({ width: 1440, height: 900 });
  await page.evaluateOnNewDocument(() => {
    const AudioElement = window.Audio;
    window.pursuitAudio = { starts: [], player: null };
    window.Audio = function (...args) {
      const audio = new AudioElement(...args);
      const play = audio.play.bind(audio);
      audio.play = () => {
        if (/\/audio\/intrusive-call\//.test(audio.src)) {
          window.pursuitAudio.player = audio;
          window.pursuitAudio.starts.push(new URL(audio.src).pathname.split("/").at(-1));
        }
        return play();
      };
      return audio;
    };
  });
  await page.goto("http://127.0.0.1:4173/?v=s-free-pursuit", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.LCBCommand && document.querySelector(".map-node"));
  await command("reset");
  await command("gamemode 1");
  const drawItem = async (id) => {
    await page.select("#counterDrawChoice", id);
    await page.$eval("#drawCounterItem", (button) => button.click());
  };
  await drawItem("flash");
  await drawItem("totem");
  assert.equal(await page.$$eval("#counterSlots button:not([disabled])", (slots) => slots.length), 2);
  await command("hunter select s");
  const countdownMusic = "#mapRightRail #sPursuitCountdownMusic";
  assert.equal(await page.$eval(countdownMusic, (input) => input.checked), true);
  assert.equal(await page.$eval("#drawCounterItem", (button) => button.disabled), true);
  assert.equal(await page.$$eval("#counterSlots button:not([disabled])", (slots) => slots.length), 0);
  assert.match(await page.$eval("#counterStatus", (status) => status.textContent), /道具与加工品停用/);
  assert.equal(await page.$eval("#startHunterSession", (button) => button.disabled), false);
  assert.deepEqual(await page.$$eval("#hunterStagingTray [data-staging-unit]", (tokens) => tokens.map((token) => token.dataset.stagingUnit)), ["primary"]);
  await page.click('#hunterStagingTray [data-staging-unit="primary"]');
  const desiredPoint = await page.evaluate(() => {
    const svg = document.querySelector("#mapSvg"); const playerNode = document.querySelector("#mapSvg .map-node.is-player .node-hit");
    const player = { x: Number(playerNode.getAttribute("cx")), y: Number(playerNode.getAttribute("cy")) };
    const x = Math.max(20, Math.min(880, player.x - 115)); const y = player.y + 50;
    const point = svg.createSVGPoint(); point.x = x; point.y = y; const screen = point.matrixTransform(svg.getScreenCTM());
    return { x, y, clientX: screen.x, clientY: screen.y };
  });
  await page.mouse.click(desiredPoint.clientX, desiredPoint.clientY);
  const prepared = await state();
  assert.ok(Math.abs(prepared.memory.sPlacementPoint.x - desiredPoint.x) < 2);
  assert.ok(Math.abs(prepared.memory.sPlacementPoint.y - desiredPoint.y) < 2);
  assert.equal(prepared.hunter, null, "the hand must not occupy a map node");
  const started = await page.$eval("#startHunterSession", button => { button.click(); return window.LCBHunter.getState(); });
  assert.equal(started.pursuit.status, "chasing");
  assert.ok(Math.hypot(started.pursuit.position.x - prepared.memory.sPlacementPoint.x,
    started.pursuit.position.y - prepared.memory.sPlacementPoint.y) < 5);
  await command("item give m01");
  assert.equal((await command("item use m01")).ok, false);
  assert.match((await command("item list")).message, /m01/);
  await drawItem("mine");
  await sleep(250);
  const afterMovement = await state();
  assert.notDeepEqual(afterMovement.pursuit.position, started.pursuit.position, "the hand moves continuously from its manually placed point");
  await page.waitForSelector(".s-pursuit-line:not([visibility])");
  const lineGeometry = () => page.$eval(".s-pursuit-line", (line) => {
    const svg = line.ownerSVGElement;
    const matrix = line.getScreenCTM();
    const screen = new DOMPoint(line.x2.baseVal.value, line.y2.baseVal.value).matrixTransform(matrix);
    const tip = new DOMPoint(line.x1.baseVal.value, line.y1.baseVal.value).matrixTransform(matrix);
    const origin = new DOMPoint(0, 0).matrixTransform(matrix);
    const hit = svg.querySelector("[data-player-token] [data-operator-ground-y]");
    const foot = new DOMPoint(hit.cx.baseVal.value, Number(hit.dataset.operatorGroundY)).matrixTransform(hit.getScreenCTM());
    return {
      playerError: Math.hypot(screen.x - foot.x, screen.y - foot.y),
      tipOffset: Math.hypot(tip.x - origin.x, tip.y - origin.y),
      color: getComputedStyle(line).stroke,
    };
  });
  const geometry = await lineGeometry();
  assert.ok(geometry.playerError < 1, JSON.stringify(geometry));
  assert.ok(geometry.tipOffset > 3, JSON.stringify(geometry));
  assert.equal(geometry.color, "rgb(221, 36, 54)");
  const cellShape = await page.$eval(".map-node.is-intruded > .s-node-portrait", (portrait) => {
    const node = portrait.parentElement;
    const hit = node.querySelector(".node-hit");
    const row = Number(node.dataset.node.match(/r(\d+)/)?.[1]);
    const column = Number(node.dataset.node.match(/c(\d+)/)?.[1]);
    const neighbor = [...node.ownerSVGElement.querySelectorAll(".map-nodes > [data-node]")]
      .find((candidate) => Number(candidate.dataset.node.match(/r(\d+)/)?.[1]) === row
        && Number(candidate.dataset.node.match(/c(\d+)/)?.[1]) === column + 1);
    return {
      width: portrait.width.baseVal.value,
      height: portrait.height.baseVal.value,
      aspect: portrait.getAttribute("preserveAspectRatio"),
      cellWidth: Math.abs(neighbor.querySelector(".node-hit").cx.baseVal.value - hit.cx.baseVal.value),
      cellHeight: Math.abs(portrait.height.baseVal.value),
    };
  });
  assert.equal(cellShape.width, cellShape.height, JSON.stringify(cellShape));
  assert.equal(cellShape.aspect, "none");
  assert.ok(Math.abs(cellShape.width - cellShape.cellWidth) < 1e-6, JSON.stringify(cellShape));
  const slowButton = "#mapRightRail #sPursuitSlowButton";
  await page.click(slowButton);
  assert.equal(await page.$eval(slowButton, button => button.getAttribute("aria-pressed")), "true");
  const slowStart = (await state()).pursuit.position;
  await sleep(800);
  const slow = (await state()).pursuit;
  assert.equal(slow.status, "chasing");
  const slowDistance = Math.hypot(slow.position.x - slowStart.x, slow.position.y - slowStart.y);
  assert.ok(slowDistance > .25 && slowDistance < .5, "800 ms at 0.4 map units/s moved " + slowDistance);
  assert.equal(await page.$eval("#sPursuitCountdown", badge => badge.hidden), true);
  await page.$eval(".s-pursuit-video", (video) => {
    video.playbackRate = 4;
  });
  await page.waitForFunction(() => {
    const line = document.querySelector(".s-pursuit-line");
    return Math.abs(line.x1.baseVal.value - 4.22) < 9 && line.y1.baseVal.value > 53;
  }, { timeout: 10000 });
  await page.$eval(".s-pursuit-video", (video) => { video.playbackRate = 1; });
  assert.equal((await command("player move f3-r5-c5")).ok, true);
  await page.waitForFunction(() => {
    const token = document.querySelector("[data-player-token]");
    return window.LCBHunter.getState().playerMoving && Math.abs(token.transform.baseVal.getItem(0).matrix.e) > 12;
  });
  assert.ok((await lineGeometry()).playerError < 3, "the tether follows the moving player's foot");
  await page.waitForFunction(() => !window.LCBHunter.getState().playerMoving);
  await page.keyboard.press("Space");
  assert.equal((await state()).pursuit.slowed, false);
  await page.waitForFunction(() => {
    const overlay = document.querySelector("#sPursuitCountdown:not([hidden])");
    return overlay?.textContent.length > 10 && [...overlay.textContent].every(digit => digit === "5");
  }, { timeout: 20000 });
  assert.equal(await page.$(".hunter-s-pursuit .s-hunter-countdown"), null);
  const fillsMap = await page.$eval("#sPursuitCountdown", (badge) => {
    const box = badge.getBoundingClientRect();
    const map = badge.parentElement.getBoundingClientRect();
    return Math.abs(box.left - map.left) < 1 && Math.abs(box.top - map.top) < 1
      && Math.abs(box.width - map.width) < 1 && Math.abs(box.height - map.height) < 1;
  });
  assert.equal(fillsMap, true);
  assert.equal((await state()).pursuit.status, "countdown");
  const deadline = (await state()).pursuit.countdownEndsAt;
  const remaining = await page.evaluate(value => value - performance.now(), deadline);
  assert.ok(remaining > 4500 && remaining <= 5000, "five-second countdown remaining: " + remaining);
  await page.waitForFunction(() => window.pursuitAudio.player?.currentTime > 0.05);
  assert.equal((await command("player move f3-r5-c6")).ok, true);
  await page.waitForFunction(() => window.pursuitAudio.player.paused && window.pursuitAudio.player.currentTime === 0);
  await page.waitForFunction(() => !window.LCBHunter.getState().playerMoving);
  await page.waitForFunction(() => window.LCBHunter.getState().pursuit?.status === "countdown", { timeout: 20000 });
  await page.waitForFunction(() => window.pursuitAudio.player?.currentTime > 0.05);
  await page.click(countdownMusic);
  await page.waitForFunction(() => window.pursuitAudio.player.paused);
  const nextDeadline = (await state()).pursuit.countdownEndsAt;
  await page.click(slowButton);
  assert.equal((await state()).pursuit.countdownEndsAt, nextDeadline);
  await page.waitForFunction(() => window.LCBHunter.getState().pursuit?.status === "caught", { timeout: 20000 });
  const caught = await state();
  assert.ok(Number.isFinite(caught.pursuit.position.x) && Number.isFinite(caught.pursuit.position.y));
  assert.equal(caught.memory.pursuitTriggered, true);
  assert.equal(caught.memory.pursuitTrigger, "contact-countdown");
  assert.deepEqual(await page.evaluate(() => window.pursuitAudio.starts), ["countdown-alarm.wav", "countdown-alarm.wav"]);
  await page.waitForFunction(() => window.pursuitAudio.player.paused && window.pursuitAudio.player.currentTime === 0);
  assert.equal(await page.$("#mapPursuitNotice"), null);
  const portrait = await page.$eval(".map-node.is-intruded > .s-node-portrait", (image) => ({
    opacity: getComputedStyle(image).opacity,
    animation: getComputedStyle(image).animationName,
    hit: Boolean(image.parentElement.querySelector(".node-hit")),
  }));
  assert.deepEqual(portrait, { opacity: "1", animation: "none", hit: true });
  mkdirSync("outputs/s-free-pursuit", { recursive: true });
  await page.screenshot({ path: "outputs/s-free-pursuit/caught.png" });
  await command("hunter select c8 random");
  assert.equal(await page.$eval("#drawCounterItem", (button) => button.disabled), false);
  assert.deepEqual(await page.$$eval("#counterSlots button:not([disabled])", (slots) => slots.map((slot) => slot.textContent)), ["闪光弹", "不死图腾"]);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.LCBCommand && document.querySelector(".map-node"));
  assert.equal(await page.$eval(countdownMusic, (input) => input.checked), false);
  assert.deepEqual(errors, []);
  results.push({ placedAt: prepared.memory.sPlacementPoint, slowDistance, geometry, trackedIndexDuringCurl: true, followedMovingFoot: true, countdownSeconds: 5, finalPosition: caught.pursuit.position, portrait, itemsLockedDuringIntrusion: true });
  writeFileSync("outputs/s-free-pursuit/browser-test.json", `${JSON.stringify({ results, errors }, null, 2)}\n`);
  console.log(JSON.stringify({ results, errors }));
} finally { await browser.close(); }
