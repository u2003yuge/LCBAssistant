import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import puppeteer from "puppeteer-core";
import { beastArtifactProbabilities } from "../hunters/artifact-random.mjs";

const browser = await puppeteer.launch({
  executablePath: process.env.LCB_BROWSER_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  headless: true,
});
const page = await browser.newPage();
const errors = [];
const checks = [];
page.on("pageerror", (error) => errors.push(error.message));
const command = (text) => page.evaluate((value) => window.LCBCommand.execute(value), text);
const state = () => page.evaluate(() => window.LCBHunter.getState());
const idle = () => page.waitForFunction(() => !window.LCBHunter.getState().hunterAnimating && !window.LCBHunter.getState().playerMoving, { timeout: 20000 });
const advance = () => page.evaluate(() => window.LCBHunter.advance({ force: true }));
const choiceCard = async () => {
  await page.waitForFunction(() => !document.querySelector("#artifactChoiceCard").hidden, { timeout: 10000 });
  assert.equal(await page.$eval("#artifactChoiceCard", (node) => node.tagName === "SECTION" && node.closest("#mapRightRail") !== null), true);
  assert.equal(await page.$$eval("dialog[open]", (nodes) => nodes.length), 0, "hunter choices never open a modal");
};
const choose = () => page.click("#artifactChoiceConfirmButton");
try {
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto(process.env.LCB_TEST_URL || "http://127.0.0.1:4173/?v=hunter-controls", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.LCBCommand && document.querySelector("#mapSvg .map-node"));
  assert.equal(await page.$eval("#hunterInfoDock", (node) => node.closest("#mapLeftRail") !== null), true);
  assert.equal(await page.$$eval("#mapRightRail #hunterInfoDock, #mapStage .hunter-interaction-card", (nodes) => nodes.length), 0);

  for (const width of [1440, 1280, 1024, 800]) {
    await page.setViewport({ width, height: 900 });
    const boxes = await page.evaluate(() => {
      const rect = (selector) => { const r = document.querySelector(selector).getBoundingClientRect(); return { left: r.left, right: r.right, width: r.width, bottom: r.bottom }; };
      return { left: rect("#mapLeftRail"), stage: rect("#mapStage"), right: rect("#mapRightRail"), width: innerWidth, bodyWidth: document.documentElement.scrollWidth };
    });
    assert.equal(Math.round(boxes.left.width), 190);
    assert.equal(Math.round(boxes.right.width), 270);
    assert.ok(boxes.left.right <= boxes.stage.left + 1 && boxes.stage.right <= boxes.right.left + 1);
    assert.ok(boxes.right.right <= width + 1 && boxes.bodyWidth <= width + 1);
  }
  checks.push("fixed 190px/270px rails at four desktop widths");
  await page.setViewport({ width: 1440, height: 900 });
  const stageWidth = await page.$eval("#mapStage", (node) => node.getBoundingClientRect().width);
  await page.click("#hunterInfoToggle");
  assert.equal(await page.$eval("#mapStage", (node) => node.getBoundingClientRect().width), stageWidth);
  await page.click("#hunterInfoToggle");
  await command("fullscreen");
  const full = await page.evaluate(() => ({ left: document.querySelector("#mapLeftRail").getBoundingClientRect().width, right: document.querySelector("#mapRightRail").getBoundingClientRect().width }));
  assert.deepEqual(full, { left: 190, right: 270 });
  await command("fullscreen");
  checks.push("collapse and window fullscreen preserve side rails");

  await command("hunter select c3");
  assert.equal(await page.$$eval("#hunterStagingTray .staging-token", (nodes) => nodes.length), 2);
  assert.ok(await page.$eval("#startHunterSession", (node) => node.disabled));
  const target = await page.$eval("#mapSvg .map-node:not(.is-player)", (node) => node.dataset.node);
  await page.click(".staging-token[data-staging-unit=primary]");
  await page.$eval(`[data-node="${target}"]`, (node) => node.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  assert.equal((await state()).hunter, target);
  assert.equal(await page.$$eval("#hunterStagingTray .staging-token", (nodes) => nodes.length), 1);
  await page.click("#autoDistributeHunter");
  await page.click("#startHunterSession");
  assert.equal((await state()).hunterPreparation, false);
  checks.push("idle staging pieces deploy from rail without overlay controls");

  await command("hunter select a8 random");
  await command("player move f3-r5-c5"); await idle(); await choiceCard();
  assert.equal((await state()).hunterSteps, 0);
  assert.equal(await page.$$eval("#artifactOptionGrid button", (nodes) => nodes.length), 16);
  await page.keyboard.press("Escape");
  assert.equal((await state()).hunterSteps, 0);
  await advance(); await choiceCard();
  await page.click('#artifactOptionGrid button[data-artifact-id="m11"]');
  await page.click("#artifactChoiceConfirmButton"); await idle();
  assert.equal((await state()).hunterSteps, 1);
  assert.equal(await page.$eval("#artifactChoiceCard", (node) => node.hidden), true);
  checks.push("mimic: report after movement; confirm executes exactly once");

  await command("hunter select beast random");
  await page.waitForSelector("#beastArtifactGrid .is-result");
  await advance();
  assert.equal(await page.$eval("#artifactChoiceCard", (node) => node.hidden), true);
  assert.equal(await page.$eval("#beastArtifactControls", (node) => node.closest("#mapRightRail") !== null && !node.hidden), true);
  assert.equal(await page.$$eval("#beastArtifactGrid [data-artifact-id]", (nodes) => nodes.some((node) => ["m10", "m16"].includes(node.dataset.artifactId))), false);
  await idle();
  assert.ok((await state()).memory.lastRandomArtifact, "automatic control rolls without requesting a confirmation");
  assert.equal(await page.$$eval("#beastArtifactControls input, #beastArtifactControls details", (nodes) => nodes.length), 0);
  for (const rate of beastArtifactProbabilities()) {
    const text = await page.$eval(`#beastArtifactGrid [data-artifact-id="${rate.id}"]`, (node) => node.title);
    assert.ok(text.includes(`${(rate.probability * 100).toFixed(2)}%`), text);
  }
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.LCBCommand && document.querySelector("#mapSvg .map-node"));
  await command("hunter select beast random");
  const expectedRate = beastArtifactProbabilities().find((item) => item.id === "m11");
  assert.ok((await page.$eval('#beastArtifactGrid [data-artifact-id="m11"]', (node) => node.title)).includes(`${(expectedRate.probability * 100).toFixed(2)}%`), "old local weights must not override fixed probabilities");
  assert.ok((await page.$eval('#beastArtifactGrid [data-artifact-id="m06"] img', (node) => node.src)).includes("M_06"));
  for (const width of [1440, 1024, 800]) {
    await page.setViewport({ width, height: 900 });
    const fits = await page.$eval("#beastArtifactControls", (node) => {
      const box = node.getBoundingClientRect(); const rail = node.closest("#mapRightRail").getBoundingClientRect();
      return box.left >= rail.left && box.right <= rail.right && node.scrollWidth <= node.clientWidth + 1;
    });
    assert.ok(fits, `beast card fits right rail at ${width}px`);
  }
  await page.setViewport({ width: 1440, height: 900 });
  await page.waitForSelector("#beastArtifactGrid .is-result");
  await advance();
  mkdirSync(resolve("outputs/hunter-controls"), { recursive: true });
  await page.screenshot({ path: resolve("outputs/hunter-controls/beast-artifact-panel.png") });
  checks.push("beast: automatic turns roll directly, fixed rarity probabilities remain visible, icon/rule preview, no Cannots");

  for (const [hunter, part] of [["a7", "m06"], ["b7", "m05"], ["c7", "m01"]]) {
    await command(`hunter select ${hunter} random`);
    for (const turn of [1, 2]) {
      await advance();
      assert.equal(await page.$eval("#artifactChoiceCard", (node) => node.hidden), true);
      await idle();
      assert.equal((await state()).hunterSteps, turn);
    }
  }
  await command("hunter select jet random");
  for (const turn of [1, 2, 3]) {
    await advance();
    assert.equal(await page.$eval("#artifactChoiceCard", (node) => node.hidden), true);
    await idle();
    assert.equal((await state()).hunterSteps, turn);
  }
  checks.push("fixed part users act repeatedly without confirmation, including the jetpack turn");

  await command("hunter select c4 random");
  await command(`hunter move ${(await state()).player}`); await idle();
  await advance(); await choiceCard();
  await page.keyboard.press("Escape");
  assert.equal(await page.$eval("#artifactChoiceCard", (node) => node.hidden), false, "demands require an explicit accept or reject");
  const pendingPlayer = (await state()).player;
  const attemptedTarget = await page.$$eval("#mapSvg .map-node", (nodes, player) => nodes.find((node) => node.dataset.node !== player).dataset.node, pendingPlayer);
  await command(`player move ${attemptedTarget}`);
  assert.equal((await state()).player, pendingPlayer, "an inline demand still blocks turn advancement until resolved");
  mkdirSync(resolve("outputs/hunter-controls"), { recursive: true });
  await page.screenshot({ path: resolve("outputs/hunter-controls/cerberus-demand-card.png") });
  assert.equal(await page.$eval("#artifactOptionField", (node) => node.hidden), true);
  await choose(); await idle();
  assert.equal((await state()).memory.itemDemandPending, false);
  assert.ok((await state()).memory.sleepUntil >= (await state()).hunterSteps + 3);
  checks.push("Cerberus accepts without checking inventory and sleeps three turns");

  await command("hunter select c4 random");
  await command(`hunter move ${(await state()).player}`); await idle();
  await advance(); await choiceCard();
  await page.click("#artifactChoiceDeclineButton"); await idle();
  assert.equal(await page.$eval("#artifactChoiceCard", (node) => node.hidden), true);
  assert.equal((await state()).memory.itemDemandPending, false);
  assert.equal((await state()).memory.pursuitTriggered, true);
  checks.push("all demands stay in the right rail; Cerberus rejects explicitly without opening a modal");

  await command("hunter select fang random");
  await page.evaluate(() => window.LCBHunter.setPlayerItems([]));
  for (let i = 0; i < 2; i += 1) { await advance(); await idle(); }
  const fangBeforeDemand = (await state()).hunter;
  await advance(); await idle();
  await choiceCard();
  assert.equal((await state()).hunter, fangBeforeDemand, "the skill turn pauses before any path movement");
  assert.equal((await state()).hunterSteps, 3);
  const fangBeforeArtifactMove = (await state()).hunter;
  assert.equal(await page.$eval("#artifactChoiceConfirmButton", (button) => button.disabled), true, "an item must be selected before confirming");
  assert.equal((await state()).memory.fangItemDemandPending, true);
  await page.click('#artifactOptionGrid button[data-artifact-id="m11"]');
  assert.ok((await page.$eval("#artifactChoiceIcon", (node) => node.src)).includes("M_11"));
  await choose(); await idle();
  assert.equal((await state()).memory.fangLastStolenItem, "m11");
  assert.equal((await state()).memory.fangArtifact.remainingUses, 2);
  assert.equal((await state()).memory.fangItemDemandPending, false);
  assert.notEqual((await state()).hunter, fangBeforeArtifactMove, "the stolen artifact controls the hunter's movement");
  assert.equal((await state()).hunterSteps, 3, "the post-skill artifact move does not add a second hunter step");
  checks.push("Fang's skill pauses before movement, then uses the confirmed artifact within the same turn");

  await command("hunter select fang random");
  for (let i = 0; i < 3; i += 1) { await advance(); await idle(); }
  await choiceCard();
  assert.equal(await page.$eval("#artifactChoiceDeclineButton", (node) => node.hidden || node.disabled), false);
  await page.$eval("#artifactChoiceDeclineButton", (node) => node.click());
  await page.waitForFunction(() => !window.LCBHunter.getState().memory.fangItemDemandPending);
  await idle();
  assert.equal(await page.$eval("#artifactChoiceCard", (node) => node.hidden), true, JSON.stringify({ state: await state(), pending: await page.$eval("#artifactChoiceTitle", (node) => node.textContent) }));
  assert.equal((await state()).memory.fangItemDemandPending, false);
  assert.equal((await state()).memory.pursuitTriggered, true);
  checks.push("Fang decline resolves from the same nonmodal right-side card");

  await command("hunter select zuba random");
  await page.waitForFunction(() => {
    const game = window.LCBHunter.getState();
    return game.memory.zubaSkillPlayed && !game.hunterAnimating;
  });
  await page.waitForFunction(() => document.querySelector("#mapSvg .hunter-video-active[data-unit-id=primary]")?.dataset.animation === "a_idle");
  assert.equal(await page.$eval("#zubaControls", (node) => node.hidden), false);
  assert.equal(await page.$eval("#zubaIncorrectButton", (node) => node.hidden), false);
  assert.equal(await page.$eval("#zubaCorrectButton", (node) => node.hidden), false);
  assert.equal(await page.$eval("#mapSvg .hunter-video-active[data-unit-id=primary]", (video) => video.dataset.animation), "a_idle");
  assert.equal((await state()).memory.zubaSecretId, undefined);
  await page.click("#zubaIncorrectButton");
  assert.equal((await state()).memory.zubaGuessesLeft, 2);
  assert.equal(await page.$eval("#zubaIncorrectButton", (node) => node.disabled), true, "only one external answer is recorded per turn");
  await advance(); await idle();
  await page.click("#zubaCorrectButton");
  assert.equal((await state()).memory.zubaSolved, true);
  assert.equal((await state()).hunter, null);
  checks.push("Zuba accepts external answer results and returns to looping idle after its single skill clip");

  await command("hunter select corpse random");
  await page.evaluate(() => window.LCBHunter.setPlayerItems([]));
  assert.equal(await page.$eval("#corpseRevealButton", (node) => node.disabled), false);
  await page.click("#corpseRevealButton");
  assert.equal((await state()).memory.corpseRevealed, true);
  assert.equal(await page.$("#corpseRevealItem"), null);
  const visibleCorpseCount = () => page.$$eval(".actor-layer [data-hunter-unit]", (nodes) => nodes.filter((node) => getComputedStyle(node).display !== "none").length);
  assert.equal(await visibleCorpseCount(), 3);
  await command("view path on"); await command("view hover-path on");
  await page.$eval("#mapSvg .map-node", (node) => node.dispatchEvent(new MouseEvent("mouseenter")));
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 700)));
  assert.equal(await page.$$eval(".hunter-preview-layer > *, .hunter-hover-route-layer > *, .hunter-route-layer > *", (nodes) => nodes.length), 0);
  assert.equal(await visibleCorpseCount(), 3, "revealing current positions must not generate a future forecast");
  await command("hunter control manual");
  const beforeConceal = (await state()).player;
  const concealTarget = await page.$$eval("#mapSvg .map-node", (nodes, id) => nodes.find((node) => node.dataset.node !== id).dataset.node, beforeConceal);
  await command(`player move ${concealTarget}`);
  assert.equal((await state()).memory.corpseRevealed, false, "reconceal at movement start, before the player arrives");
  assert.equal(await visibleCorpseCount(), 0);
  await idle();
  assert.equal(await visibleCorpseCount(), 0, "manual turns must not prolong the reveal");
  assert.equal(await page.$eval("#mapHunterPosition", (node) => node.textContent), "隐匿");
  await page.$eval("#mapSvg .map-node", (node) => node.dispatchEvent(new MouseEvent("mouseenter")));
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 700)));
  assert.equal(await page.$$eval(".hunter-preview-layer > *, .hunter-hover-route-layer > *, .hunter-route-layer > *, .map-node.is-hunter", (nodes) => nodes.length), 0);
  assert.equal(await page.$("#manualHunterMoveButton"), null);
  assert.equal(await page.$$eval(".hunter-move-reachable", (nodes) => nodes.length), 0);
  await page.click("#manualHunterAutoButton"); await idle();
  assert.equal(await visibleCorpseCount(), 0, "the hunter's own move also stays invisible");
  await page.click("#corpseRevealButton");
  assert.equal(await visibleCorpseCount(), 3, "a new discard can reveal the new current positions");
  checks.push("corpse: discard shows only current positions; player/hunter movement conceals; forecasts disabled even when toggled on");

  await command("hunter control auto");
  await command("hunter select proto random");
  await command("hunter control manual");
  const player = (await state()).player;
  const other = await page.$$eval("#mapSvg .map-node", (nodes, id) => nodes.find((node) => node.dataset.node !== id).dataset.node, player);
  await command(`player move ${other}`); await idle();
  assert.equal((await state()).manualHunterTurn, "hunter");
  await page.click("#manualHunterAutoButton"); await idle();
  assert.equal((await state()).hunterSteps, 1);
  assert.equal((await state()).manualHunterTurn, "player");
  assert.equal((await state()).hunterControlMode, "manual");
  checks.push("manual automatic step resolves rule once and retains manual mode");
  assert.deepEqual(errors, []);
  mkdirSync(resolve("outputs/hunter-controls"), { recursive: true });
  await page.screenshot({ path: resolve("outputs/hunter-controls/desktop.png") });
  console.log(JSON.stringify({ passed: checks, errors }));
} finally {
  await browser.close();
}
