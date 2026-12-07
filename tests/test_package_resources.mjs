import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { collectAssetPaths } from "../tools/packaging/asset-paths.cjs";

test("packaged app keeps one CV runtime copy under resources/cv and only bundles referenced assets", () => {
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  const files = manifest.build.files;
  const resources = manifest.build.extraResources;

  assert.equal(files.includes("desktop/**/*"), true);
  assert.equal(files.includes("!desktop/bin/**/*"), true);
  assert.equal(resources.some((item) => item.to === "cv" && item.from === "desktop/bin"), true);
  assert.equal(resources.some((item) => item.to === "cv/lcb-paddleocr-recognizer"), true);
  assert.equal(resources.some((item) => item.to === "cv/assets/recognition/ocr/maa"), true);
  assert.equal(resources.some((item) => item.from === "assets/recognition/maa/blackflow" && item.to === "cv/assets/recognition/maa/blackflow"), true);
  assert.equal(resources.some((item) => item.from === "assets/recognition/node_markers" && item.to === "cv/assets/recognition/node_markers"), true);
  assert.equal(resources.some((item) => item.from === "config/node-marker-recognition.json" && item.to === "cv/assets/recognition/node_markers/config.json"), true);
  assert.equal(resources.some((item) => item.from === "config/hunter.json" && item.to === "config/hunter.json"), true);

  const config = createRequire(import.meta.url)("../electron-builder.config.cjs");
  const packaged = new Set(config.files);
  const assetManifest = JSON.parse(readFileSync("config/assets.json", "utf8"));
  const paths = new Set([...collectAssetPaths(assetManifest)].map((asset) => "assets/" + asset));
  const artifactConfig = JSON.parse(readFileSync("config/artifact-recognition.json", "utf8"));
  for (const { path } of artifactConfig.templates) paths.add(`assets/${path}`);
  for (let number = 1; number <= 16; number += 1) {
    paths.add(`assets/recognition/parts/rogue_6_scrap_M_${String(number).padStart(2, "0")}.png`);
  }
  for (const name of ["app.js", "index.html", "styles.css", "ui/field-guide.css"]) {
    const source = readFileSync(name, "utf8");
    for (const match of source.matchAll(/assets\/([A-Za-z0-9_./%-]+\.(?:png|webp|svg|ico|wav|mp3|onnx|txt))/g)) paths.add("assets/" + match[1]);
  }
  for (const file of ["instinct-start.webm", "instinct-loop.webm", "instinct-end.webm",
    "mine-trigger.webm", "mine-spent.webm", "water-fire-front.webm", "water-fire-back.webm"]) {
    paths.add("assets/player-tools/" + file);
  }
  for (const entry of readdirSync("assets/player-tools", { withFileTypes: true })) {
    if (entry.isFile()) paths.add("assets/player-tools/" + entry.name);
  }
  assert.equal(packaged.has("assets/**/*"), false, "packaging must use explicit media paths instead of globbing all assets");
  assert.ok(packaged.size < 3000);
  for (const file of paths) {
    assert.equal(existsSync(resolve(file)), true, `${file} is referenced but missing`);
    assert.equal(packaged.has(file), true, `${file} is referenced but not packaged`);
  }
  const sourceVideos = [...packaged].filter((file) => file.startsWith("assets/") && file.endsWith(".webm"));
  assert.ok(sourceVideos.length < 600, "do not package the entire source-video archive");
});

test("only manifest, interface, and dynamic tool assets are included in the desktop package", () => {
  const require = createRequire(import.meta.url);
  const build = require("../electron-builder.config.cjs");
  const assets = JSON.parse(readFileSync("config/assets.json", "utf8")).enemies.s.animations;
  const includedFiles = new Set(build.files);

  for (const file of Object.values(assets)
    .filter((animation) => animation.mime === "video/webm")
    .map((animation) => `assets/${animation.path}`)) {
    assert.equal(existsSync(resolve(file)), true, `${file} must exist`);
    assert.equal(includedFiles.has(file), true, `${file} must be included explicitly`);
  }
  assert.equal(assets.grab_loop.mime, "image/png");
  assert.equal(existsSync(resolve(`assets/${assets.grab_loop.path}`)), true);
  assert.equal(includedFiles.has("assets/**/*"), false, "the entire asset tree is no longer bundled");
  assert.equal(includedFiles.has("assets/enemies/s/grab_loop.png"), true, "the held PNG remains explicitly included");
  assert.equal(includedFiles.has("!assets/**/*.webm"), false, "unreferenced source videos are not part of the package");
  assert.ok(includedFiles.has("assets/player-tools/mine.png"));
  assert.ok(includedFiles.has("assets/player-tools/water-fire-front.webm"));
  assert.ok(includedFiles.has("assets/effects/node-freeze/animation.json"), "the renderer imports the freeze animation metadata on startup");
});

test("hunter labels are configurable and the right rail keeps its round counter in fullscreen", async () => {
  const { HUNTER_DEFINITIONS } = await import("../hunters/index.mjs");
  const copy = JSON.parse(readFileSync("config/hunter.json", "utf8"));
  const markup = readFileSync("index.html", "utf8");
  const app = readFileSync("app.js", "utf8");
  const styles = readFileSync("styles.css", "utf8");
  const ids = new Set(Object.keys(copy.hunters));

  for (const profile of HUNTER_DEFINITIONS) {
    assert.equal(ids.has(profile.id), true, `missing editable copy for ${profile.id}`);
    assert.equal(typeof copy.hunters[profile.id].displayName, "string");
    assert.equal(typeof copy.hunters[profile.id].description, "string");
  }
  assert.equal((markup.match(/id="hunterInfoDock"/g) || []).length, 1);
  assert.doesNotMatch(markup, /fullscreenHunterRail/);
  assert.doesNotMatch(app, /renderFullscreenHunterCards/);
  assert.match(app, /getHunterConfig/);
  assert.match(styles, /\.map-svg \{ position: absolute; inset: 0/);
  assert.match(styles, /\.map-turn-counter output \{[^}]*font-variant-numeric:[^;{}]*\btabular-nums\b/);
  assert.match(markup, /id="hunterRound"/);
  assert.doesNotMatch(markup, /hunterInfoToggle|mapHunterState|mapHunterPosition|mapHunterSteps/);
  assert.doesNotMatch(markup, /run-strip|id="floorValue|id="apValue|id="nodeCount/);
  assert.doesNotMatch(styles, /fullscreen-hunter-rail|fullscreen-hunter-card/);
});
