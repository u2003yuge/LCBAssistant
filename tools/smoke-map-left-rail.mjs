import assert from "node:assert/strict";
import { join } from "node:path";
import puppeteer from "puppeteer-core";

const browser = await puppeteer.launch({
  executablePath: process.env.LCB_BROWSER_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  headless: true,
});
const page = await browser.newPage();
const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const select = async id => {
  const result = await page.evaluate(id => window.LCBCommand.execute("hunter select " + id), id);
  assert.ok(result.ok, id);
  await settle();
};
const dimensions = () => page.evaluate(() => {
  const rail = document.querySelector("#mapLeftRail");
  const prep = document.querySelector("#hunterPrepActions");
  const tray = document.querySelector("#hunterStagingTray");
  const stack = tray.parentElement;
  const info = document.querySelector("#hunterInfoDock");
  const more = document.querySelector("#mapHunterRuleMore");
  const rect = element => element.getBoundingClientRect();
  const contains = (outer, inner) => {
    const a = rect(outer), b = rect(inner);
    return b.left >= a.left - 1 && b.right <= a.right + 1 && b.top >= a.top - 1 && b.bottom <= a.bottom + 1;
  };
  const inside = (parent, children) => [...children].filter(el => el.getClientRects().length).every(el => contains(parent, el));
  const tokens = [...tray.children];
  return {
    noScroll: rail.scrollHeight <= rail.clientHeight && rail.scrollWidth <= rail.clientWidth,
    regionsFit: inside(rail, rail.children) && inside(stack, stack.children) && rect(prep).bottom <= (tokens.length ? rect(tray).top : rect(info).top) + 1
      && rect(tray).bottom <= rect(info).top + 1,
    controlsFit: inside(prep, prep.children),
    headingFits: inside(info, info.querySelectorAll("h2, img")),
    fullText: more.hidden && contains(document.querySelector("#mapHunterRuleArea"), document.querySelector("#mapHunterDescription")),
    moreFits: !more.hidden && contains(info, more),
    tokens: tokens.length,
    stacked: tokens.every((token, i) => !i || rect(token).top >= rect(tokens[i - 1]).bottom),
    mapScales: tokens.map(token => token.querySelector("svg").getScreenCTM().a / document.querySelector("#mapSvg").getScreenCTM().a),
    tokensFit: tokens.every(token => contains(tray, token) && contains(token, token.querySelector("svg"))
      && rect(token).height >= 24),
    heights: [rail, prep, tray, info].map(el => Math.round(rect(el).height)),
  };
});
try {
  await page.setViewport({width: 1440, height: 900});
  await page.evaluateOnNewDocument(() => localStorage.setItem("lcb-assistant.onboarding.v1", "seen"));
  await page.goto(process.env.LCB_TEST_URL || "http://127.0.0.1:4173/", {waitUntil: "domcontentloaded"});
  await page.waitForFunction(() => window.LCBCommand && document.querySelector("#mapSvg .map-node"), {timeout: 60000});
  const ids = ["b5", "mechanist", "a2", "c3", "corpse"];
  const sizes = [[2560, 1440], [1920, 1080], [1440, 900], [1280, 720], [960, 640], [960, 576], [390, 844]];
  for (const [width, height] of sizes) {
    await page.setViewport({width, height});
    for (const fullscreen of [false, true]) {
      await page.evaluate(on => {
        const panel = document.querySelector(".map-panel");
        if (panel.classList.contains("window-fullscreen") !== on) document.querySelector("#mapFullscreenButton").click();
      }, fullscreen);
      for (const id of ids) {
        await select(id);
        const layout = await dimensions();
        const context = JSON.stringify({width, height, fullscreen, id, ...layout});
        assert.ok(layout.noScroll && layout.regionsFit && layout.controlsFit && layout.headingFits && layout.tokensFit, context);
        assert.ok(layout.fullText || layout.moreFits, context);
        assert.ok(layout.stacked, context);
        if (height >= 900) assert.ok(layout.fullText, context);
        if (["a2", "c3", "mechanist", "corpse"].includes(id)) assert.ok(layout.tokens >= 2, context);
        const scaleTolerance = width <= 760 ? .005 : .002;
        if (height >= 640) assert.ok(layout.mapScales.every(ratio => Math.abs(ratio - 1) < scaleTolerance), context);
        if (process.env.LCB_RAIL_SCREENSHOTS && !fullscreen && width === 1280 && id === "c3") {
          await page.waitForFunction(() => [...document.querySelectorAll(".staging-token video")].every(video => video.readyState >= 2));
          await page.screenshot({path: join(process.env.LCB_RAIL_SCREENSHOTS, "map-left-rail.png")});
        }
      }
    }
  }
  await page.setViewport({width: 960, height: 640});
  await page.evaluate(() => document.querySelector("#mapFullscreenButton").click());
  await select("mechanist");
  const longRule = await page.$eval("#mapHunterDescription", el => el.textContent.repeat(10));
  await page.evaluate(text => {
    // Desktop editions allow arbitrary rule copy in the editable hunter configuration.
    for (const id of ["mapHunterDescription", "hunterRule"]) document.getElementById(id).textContent = text;
  }, longRule);
  await settle();
  const custom = await dimensions();
  assert.ok(custom.noScroll && custom.moreFits && custom.tokensFit, JSON.stringify(custom));
  await page.click("#mapHunterRuleMore");
  assert.equal(await page.$eval("#controlDialog[open] #hunterRule", el => el.textContent), longRule);
  await page.keyboard.press("Escape");
  await select("b5");
  await page.click("#autoDistributeHunter");
  await page.click("#startHunterSession");
  await settle();
  const started = await dimensions();
  assert.ok(await page.evaluate(() => window.LCBHunter.getState().hunterStarted));
  assert.ok(!started.tokens && started.noScroll && started.fullText && started.regionsFit);
  const picker = "#mapLeftRail #hunterControlMode";
  const menu = "details.app-menu:has(#hunterControlMenuMode)";
  const control = () => page.evaluate(() => window.LCBHunter.getState().hunterControlMode);
  await page.click(menu + " > summary");
  assert.equal(await page.$eval("#hunterControlMenuMode", (label) => label.textContent), "自动");
  assert.equal(await page.$(menu + " select"), null);
  await page.click(picker);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  assert.equal(await control(), "manual");
  await page.focus(picker);
  await page.keyboard.press("End");
  assert.equal(await control(), "full-manual");
  await page.click(menu + " > summary");
  assert.equal(await page.$eval("#hunterControlMenuMode", (label) => label.textContent), "完全手动");
  await page.evaluate(() => window.LCBCommand.execute("hunter control auto"));
  assert.equal(await page.$eval(picker, (field) => field.value), "auto");
  assert.equal(await page.$eval("#hunterControlMenuMode", (label) => label.textContent), "自动");
  console.log("Left rail layout and control switching passed, including keyboard, menu readout, and command updates.");
} finally {
  await browser.close();
}
