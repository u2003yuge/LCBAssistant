import assert from "node:assert/strict";
import puppeteer from "puppeteer-core";

const browser = await puppeteer.launch({
  executablePath: process.env.LCB_BROWSER_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  headless: true,
});
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
try {
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto(process.env.LCB_TEST_URL || "http://127.0.0.1:4173/?v=transparent-drag", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.LCBCommand && document.querySelector("#mapSvg .map-node"));
  await page.evaluate(() => window.LCBCommand.execute("hunter select c3"));
  await page.waitForFunction(() => {
    const video = document.querySelector(".staging-token video");
    return video?.readyState >= 2 && video.videoWidth > 0;
  });
  const preview = await page.evaluate(() => {
    const button = document.querySelector(".staging-token[data-staging-unit=primary]");
    // Selection styling must not leak into the drag bitmap either.
    button.click();
    const box = button.getBoundingClientRect();
    const dataTransfer = new DataTransfer();
    let image;
    dataTransfer.setDragImage = (canvas, x, y) => {
      const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
      let visible = 0; let transparent = 0;
      for (let i = 3; i < data.length; i += 4) {
        if (data[i] === 0) transparent += 1;
        else visible += 1;
      }
      const corners = [data[3], data[(canvas.width - 1) * 4 + 3], data[(canvas.height - 1) * canvas.width * 4 + 3], data.at(-1)];
      image = { width: canvas.width, height: canvas.height, visible, transparent, corners, x, y };
    };
    button.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 }));
    button.dispatchEvent(new DragEvent("dragend", { bubbles: true }));
    return { ...image, cleaned: !document.querySelector(".staging-drag-image") };
  });
  assert.ok(preview.visible > 0, "preview contains the decoded character");
  assert.ok(preview.transparent > preview.visible, "transparent space surrounds the character");
  assert.deepEqual(preview.corners, [0, 0, 0, 0], "no rectangular background in drag bitmap");
  assert.ok(preview.cleaned, "dragend removes the temporary canvas");

  // Exercise the native drag/drop path and verify the placement is still exact.
  await page.setDragInterception(true);
  const source = await page.$(".staging-token[data-staging-unit=primary]");
  const sourceSprite = await source.$eval("video", video => {
    const { width, height } = video.getBoundingClientRect();
    return { src: video.getAttribute("src"), width, height };
  });
  const target = await page.$("#mapSvg .map-node:not(.is-player)");
  const targetId = await target.evaluate((node) => node.dataset.node);
  const sourceBox = await source.boundingBox();
  const targetBox = await target.boundingBox();
  await page.mouse.dragAndDrop(
    { x: sourceBox.x + sourceBox.width / 2, y: sourceBox.y + sourceBox.height / 2 },
    { x: targetBox.x + targetBox.width / 2, y: targetBox.y + targetBox.height / 2 },
  );
  await page.waitForFunction((id) => window.LCBHunter.getState().hunter === id, {}, targetId);
  await page.waitForFunction(src => document.querySelector(
    '#mapSvg [data-hunter-unit="primary"] .hunter-video:not(.hunter-video-next)',
  )?.getAttribute("src") === src, {}, sourceSprite.src);
  const placedSprite = await page.$eval('#mapSvg [data-hunter-unit="primary"] .hunter-video', video => {
    const { width, height } = video.getBoundingClientRect();
    return { src: video.getAttribute("src"), width, height };
  });
  assert.equal(placedSprite.src, sourceSprite.src);
  assert.ok(Math.abs(sourceSprite.width - placedSprite.width) < .25, "deployed sprite preserves staging width");
  assert.ok(Math.abs(sourceSprite.height - placedSprite.height) < .25, "deployed sprite preserves staging height");
  assert.equal(await page.$(".staging-drag-image"), null, "native drag cleans up its canvas");
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ preview, placedAt: targetId, stagingSize: [sourceSprite.width, sourceSprite.height], mapSize: [placedSprite.width, placedSprite.height], errors }));
} finally {
  await browser.close();
}
