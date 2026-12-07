import assert from "node:assert/strict";
import puppeteer from "puppeteer-core";

const browser = await puppeteer.launch({ executablePath: process.env.LCB_BROWSER_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless:true });
try {
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:4173/", { waitUntil:"domcontentloaded" });
  await page.waitForFunction(() => window.LCBCommand && document.querySelector(".map-node"));
  await page.evaluate(() => window.LCBCommand.execute("hunter select a4 random"));
  await page.waitForFunction(() => document.querySelector("#wangHunterVideo")?.readyState >= 2);
  await page.evaluate(() => {
    const trace = window.wangTest = { running:true, clips:[], emptyFrames:0, unavailable:[] };
    function sample() {
      const video = document.querySelector("#wangHunterVideo");
      // A looping decoder can seek to zero between actions. At a source change
      // the visible layer must remain decoded both while pending and at reveal.
      const switching = document.querySelector(".wang-pending") || trace.clips.at(-1) !== video?.dataset.animation;
      if (switching && (!video || video.readyState < 2 || Number(getComputedStyle(video).opacity) === 0)) {
        trace.emptyFrames++;
        trace.unavailable.push([video?.dataset.animation, video?.readyState]);
      }
      if (video && trace.clips.at(-1) !== video.dataset.animation) trace.clips.push(video.dataset.animation);
      if (trace.running) requestAnimationFrame(sample);
    }
    sample();
    const target = document.querySelector(".map-node:not(.is-player)").dataset.node;
    return window.LCBCommand.execute("player move " + target);
  });
  await page.waitForFunction(() => window.wangTest.clips.includes("a_skill_1") && window.wangTest.clips.at(-1) === "idle", {timeout:20000});
  const trace = await page.evaluate(() => { window.wangTest.running=false; return window.wangTest; });
  assert.equal(trace.emptyFrames,0, JSON.stringify(trace));
  console.log(JSON.stringify(trace));
} finally { await browser.close(); }
