import assert from "node:assert/strict";
import puppeteer from "puppeteer-core";

const browser = await puppeteer.launch({ executablePath: process.env.LCB_BROWSER_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const command = (text) => page.evaluate((value) => window.LCBCommand.execute(value), text);
const state = () => page.evaluate(() => window.LCBHunter.getState());
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

try {
  await page.setViewport({ width: 1440, height: 900 });
  await page.evaluateOnNewDocument(() => localStorage.setItem("lcb-assistant.onboarding.v1", "seen"));
  await page.goto("http://127.0.0.1:4173/?v=beast-fang-interactions", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.LCBCommand && document.querySelector(".map-node"));
  const beastResult = () => page.waitForSelector("#beastArtifactGrid .is-result", { visible: true });
  await command("floor 3");
  await command("reset");
  await command("hunter select beast");

  const stagingWidth = await page.$eval("#hunterStagingTray .hunter-video", (video) => video.getBoundingClientRect().width);
  await page.click("#autoDistributeHunter");
  await page.waitForSelector('#mapSvg .actor-layer [data-hunter-unit="primary"] .hunter-video');
  const mapWidth = await page.$eval('#mapSvg .actor-layer [data-hunter-unit="primary"] .hunter-video', (video) => video.getBoundingClientRect().width);
  assert.ok(Math.abs(stagingWidth - mapWidth) <= 1, `staging hunter width ${stagingWidth}px should match map width ${mapWidth}px`);

  await page.click("#startHunterSession");
  await beastResult();
  await command("hunter control manual");
  for (let turn = 0; turn < 2; turn += 1) {
    const target = await page.evaluate(async () => {
      const game = window.LCBHunter.getState();
      const config = await (await fetch("config/map-constructions.json")).json();
      const map = config.constructions.find((entry) => entry.id === "3a");
      return map.edges.map(([from, to]) => from === game.player ? to : to === game.player ? from : "")
        .find((id) => id && id !== game.hunter);
    });
    assert.ok(target, "the current player has an available adjacent node");
    await command(`player move ${target}`);
    await page.waitForFunction(() => window.LCBHunter.getState().manualHunterTurn === "hunter");
    await page.waitForFunction(() => !document.querySelector("#beastArtifactMoveActions").hidden);
    await page.click("#beastArtifactAutoMove");
    await page.waitForFunction(() => window.LCBHunter.getState().manualHunterTurn === "player");
    await beastResult();
  }

  const playerTarget = await page.evaluate(async () => {
    const game = window.LCBHunter.getState();
    const config = await (await fetch("config/map-constructions.json")).json();
    const map = config.constructions.find((entry) => entry.id === "3a");
    return map.edges.map(([from, to]) => from === game.player ? to : to === game.player ? from : "").find(Boolean);
  });
  await command(`player move ${playerTarget}`);
  await page.waitForFunction(() => window.LCBHunter.getState().manualHunterTurn === "hunter");
  await page.waitForFunction(() => !document.querySelector("#beastArtifactMoveActions").hidden);
  assert.ok((await state()).memory.beastNextArtifact);
  await page.click("#beastArtifactManualMove");
  await page.waitForSelector(".map-node.hunter-move-reachable");
  const reachable = await page.$eval(".map-node.hunter-move-reachable", (node) => node.dataset.node);
  await page.click(`[data-node="${reachable}"]`);
  await page.waitForFunction(() => window.LCBHunter.getState().manualHunterTurn === "player");

  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.LCBCommand && document.querySelector(".map-node"));
  await command("floor 3");
  await command("reset");
  await command("hunter select beast");
  await page.click("#autoDistributeHunter");
  await page.click("#startHunterSession");
  await beastResult();
  const automaticTarget = await page.evaluate(async () => {
    const game = window.LCBHunter.getState();
    const config = await (await fetch("config/map-constructions.json")).json();
    const map = config.constructions.find((entry) => entry.id === "3a");
    return map.edges.map(([from, to]) => from === game.player ? to : to === game.player ? from : "").find(Boolean);
  });
  await command(`player move ${automaticTarget}`);
  await page.waitForFunction(() => {
    const game = window.LCBHunter.getState();
    return game.hunterSteps > 0 && !game.hunterAnimating && !game.playerMoving;
  });
  assert.ok((await state()).memory.lastRandomArtifact, "auto control rolls and uses an artifact without a confirmation step");

  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.LCBCommand && document.querySelector(".map-node"));
  await command("floor 3");
  await command("reset");
  await command("hunter select fang");
  await page.click("#autoDistributeHunter");
  await page.click("#startHunterSession");
  await command("hunter control manual");

  for (let turn = 0; turn < 3; turn += 1) {
    const target = await page.evaluate(async () => {
      const game = window.LCBHunter.getState();
      const config = await (await fetch("config/map-constructions.json")).json();
      const map = config.constructions.find((entry) => entry.id === "3a");
      return map.edges.map(([from, to]) => from === game.player ? to : to === game.player ? from : "").find(Boolean);
    });
    assert.ok(target);
    await command(`player move ${target}`);
    await page.waitForFunction(() => window.LCBHunter.getState().manualHunterTurn === "hunter");
    await page.waitForFunction(() => !document.querySelector("#manualHunterAutoButton").disabled);
    await page.click("#manualHunterAutoButton");
    if (turn < 2) await page.waitForFunction(() => window.LCBHunter.getState().manualHunterTurn === "player");
  }

  await page.waitForFunction(() => !document.querySelector("#artifactChoiceCard").hidden, { timeout: 10000 });
  const menuBounds = await page.evaluate(() => {
    const card = document.querySelector("#artifactChoiceCard").getBoundingClientRect();
    const grid = document.querySelector("#artifactOptionGrid");
    const bounds = grid.getBoundingClientRect();
    const rail = document.querySelector("#mapRightRail").getBoundingClientRect();
    return { cardRight: card.right, gridRight: bounds.right, railRight: rail.right, visibleOptions: grid.querySelectorAll("button img").length };
  });
  assert.equal(menuBounds.visibleOptions, 16);
  assert.ok(menuBounds.gridRight <= menuBounds.cardRight + 1);
  assert.ok(menuBounds.gridRight <= menuBounds.railRight + 1);
  const option = '#artifactOptionGrid button[data-artifact-id="m11"]';
  await page.focus(option);
  await page.keyboard.press("Enter");
  assert.equal(await page.$eval(option, (button) => button.getAttribute("aria-pressed")), "true");
  assert.equal(await page.$eval("#artifactChoiceUses", (input) => input.valueAsNumber), 3);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ stagingWidth, mapWidth, beastManualMove: true, beastAutoMove: true, fangCandidateCount: menuBounds.visibleOptions, gridFitsCard: true, errors }));
} finally {
  await browser.close();
}
