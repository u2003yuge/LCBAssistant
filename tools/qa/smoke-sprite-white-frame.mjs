import assert from "node:assert/strict";
import { PNG } from "pngjs";
import puppeteer from "puppeteer-core";

const browser = await puppeteer.launch({
  executablePath: process.env.LCB_BROWSER_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  headless: true,
});
const page = await browser.newPage();
const errors = [];
page.on("pageerror", error => errors.push(error.message));
try {
  await page.setViewport({ width: 1440, height: 900 });
  await page.evaluateOnNewDocument(fallback => {
    // Inject bad reads at the decoder boundary, before the rendered canvas is updated.
    if (fallback) HTMLVideoElement.prototype.requestVideoFrameCallback = undefined;
    const nativeDraw = CanvasRenderingContext2D.prototype.drawImage;
    window.spriteFault = { targets: [], mode: "normal", counts: {} };
    CanvasRenderingContext2D.prototype.drawImage = function (source, ...args) {
      const type = source instanceof HTMLVideoElement &&
        (source.classList.contains("operator-video") ? "operator" : source.classList.contains("hunter-video") ? "hunter" : "");
      const fault = window.spriteFault;
      if (type && fault.targets.includes(type) && (fault.mode !== "pending" || source.classList.contains(type + "-video-next"))) {
        if (fault.mode === "once") fault.targets = fault.targets.filter(target => target !== type);
        fault.counts[type] = (fault.counts[type] || 0) + 1;
        const [left, top, width, height] = args;
        if (fault.mode === "once") {
          nativeDraw.call(this, source, ...args);
          this.save();
          this.globalCompositeOperation = "source-in";
        }
        this.fillStyle = "#fff";
        this.fillRect(left, top, width, height);
        if (fault.mode === "once") this.restore();
        return;
      }
      return nativeDraw.call(this, source, ...args);
    };
  }, process.env.LCB_SPRITE_TIMER_FALLBACK === "1");
  const command = text => page.evaluate(text => window.LCBCommand.execute(text), text);
  await page.goto(process.env.LCB_TEST_URL || "http://127.0.0.1:4173/", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.LCBCommand && document.querySelector("#mapSvg .map-node"));
  assert.ok((await command("hunter select c3")).ok);
  await page.click("#autoDistributeHunter");
  await page.click("#startHunterSession");
  const layers = {
    operator: "#mapSvg .operator-video-active",
    hunter: '#mapSvg [data-hunter-unit="primary"] .hunter-video-active',
  };
  await page.waitForFunction(layers => Object.values(layers).every(selector => {
    const video = document.querySelector(selector);
    const paint = video?.nextElementSibling;
    return video?.readyState >= 2 && paint?.matches(".sprite-frame")
      && paint.getContext("2d").getImageData(0, 0, paint.width, paint.height).data.some((value, i) => i % 4 === 3 && value > 180);
  }), {}, layers);
  const sample = (faultTargets = []) => page.evaluate(({ layers, faultTargets }) => {
    window.spriteFault.targets = faultTargets;
    return Object.fromEntries(Object.entries(layers).map(([type, selector]) => {
    const video = document.querySelector(selector);
    const canvas = video.nextElementSibling;
    const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    let solid = 0;
    let white = 0;
    for (let index = 0; index < data.length; index += 4) {
      if (data[index + 3] < 160) continue;
      solid++;
      if (data[index] >= 230 && data[index + 1] >= 230 && data[index + 2] >= 230) white++;
    }
    return [type, { animation: video.dataset.animation, solid, white, url: canvas.toDataURL() }];
    }));
  }, { layers, faultTargets });
  const before = await sample(["operator", "hunter"]);
  await page.waitForFunction(() => window.spriteFault.counts.operator > 2 && window.spriteFault.counts.hunter > 2);
  const during = await sample(["operator", "hunter"]);
  for (const key of Object.keys(layers)) {
    assert.ok(during[key].solid > 0 && during[key].white < during[key].solid * .96, key);
    assert.ok(during[key].url === before[key].url, key + " must keep the last valid image");
  }
  // Capture the composited browser output as well as the backing canvases.
  const png = PNG.sync.read(await page.screenshot());
  const boxes = await page.evaluate(layers => Object.values(layers).map(selector => {
    const { left, right, top, bottom } = document.querySelector(selector).getBoundingClientRect();
    return { left, right, top, bottom };
  }), layers);
  for (const { left, right, top, bottom } of boxes) {
    let white = 0;
    let total = 0;
    for (let y = Math.max(0, Math.ceil(top)); y < Math.min(png.height, bottom); y++) {
      for (let x = Math.max(0, Math.ceil(left)); x < Math.min(png.width, right); x++) {
        const offset = (y * png.width + x) * 4;
        if (Math.min(...png.data.subarray(offset, offset + 3)) >= 230) white++;
        total++;
      }
    }
    assert.ok(total > 0 && white < total * .35, "native white backing must not be composited");
  }
  await page.evaluate(() => { window.spriteFault.targets = []; });
  await page.waitForFunction(({ layers, before }) => Object.entries(layers).every(([type, selector]) => {
    return document.querySelector(selector).nextElementSibling.toDataURL() !== before[type].url;
  }), {}, { layers, before });
  await page.evaluate(() => {
    window.spriteFault = { mode: "once", targets: ["operator", "hunter"], counts: {} };
    // Read immediately after the forced bad frame, before playback can resume.
    for (const selector of [".operator-video-active", '[data-hunter-unit="primary"] .hunter-video-active']) {
      const video = document.querySelector(selector);
      const canvas = video.nextElementSibling;
      const previous = canvas.toDataURL();
      video.dispatchEvent(new Event("loadeddata"));
      if (canvas.toDataURL() !== previous) throw Error("A one-frame white silhouette reached the canvas");
    }
  });
  assert.deepEqual(await page.evaluate(() => window.spriteFault.counts), { operator: 1, hunter: 1 });

  await page.evaluate(() => {
    window.spriteFault = { mode: "pending", targets: ["operator", "hunter"], counts: {} };
  });
  await command("operator interact");
  await command("hunter advance");
  await page.waitForFunction(() => window.spriteFault.counts.operator > 0 && window.spriteFault.counts.hunter > 0);
  const pending = await sample(["operator", "hunter"]);
  assert.equal(pending.operator.animation, "relax");
  assert.equal(pending.hunter.animation, "idle");
  await page.evaluate(() => { window.spriteFault.targets = []; });
  await page.waitForFunction(() => document.querySelector(".operator-video-active")?.dataset.animation === "interact");
  await page.waitForFunction(() => !document.querySelector(".hunter-video-next, .operator-video-next"));
  assert.deepEqual(errors, []);
  console.log("Operator and hunter kept their last valid RGBA frames through injected white frames and resumed playback. White first frames did not replace either actor during a clip switch.");
} finally {
  await browser.close();
}
