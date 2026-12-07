import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PNG } from "pngjs";
import { freezeFrameAt, frozenNodeMarkup } from "../effects/node-freeze.mjs";
import { resolveNodeAssetKey } from "../recognition/node-asset-policy.mjs";

test("freeze starts with generation then loops idle without restarting", () => {
  assert.equal(freezeFrameAt(0).phase, "generation");
  assert.equal(freezeFrameAt(0).frame, 0);
  assert.equal(freezeFrameAt(1799).phase, "generation");
  assert.equal(freezeFrameAt(1800).phase, "idle");
  assert.equal(freezeFrameAt(1800).frame, 0);
  assert.deepEqual(freezeFrameAt(2500), freezeFrameAt(6300));
  assert.equal(freezeFrameAt(-500).frame, 0);
  assert.deepEqual(freezeFrameAt(0, true), freezeFrameAt(8000, true));
});

test("atlas frame addresses stay inside the two sheets", () => {
  for (let time = 0; time < 15000; time += 11) {
    const { phase, frame, viewBox } = freezeFrameAt(time);
    assert.ok(frame >= 0 && frame < (phase === "generation" ? 37 : 72));
    const [x, y, width, height] = viewBox.split(" ").map(Number);
    assert.equal(width, 256); assert.equal(height, 256);
    assert.ok(x >= 0 && x + width <= (phase === "generation" ? 7 : 9) * 256);
    assert.ok(y >= 0 && y + height <= (phase === "generation" ? 6 : 8) * 256);
  }
});

test("exported overlays retain a transparent frost veil and are empty at time zero", () => {
  const root = new URL("../assets/effects/node-freeze/", import.meta.url);
  const generation = PNG.sync.read(readFileSync(new URL("generation-atlas.png", root)));
  const idle = PNG.sync.read(readFileSync(new URL("idle-atlas.png", root)));
  const still = PNG.sync.read(readFileSync(new URL("overlay.png", root)));
  assert.equal(generation.width, 7 * 256); assert.equal(generation.height, 6 * 256);
  assert.equal(idle.width, 9 * 256); assert.equal(idle.height, 8 * 256);
  for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
    assert.equal(generation.data[(y * generation.width + x) * 4 + 3], 0);
  }
  const centreAlpha = still.data[(128 * 256 + 128) * 4 + 3];
  assert.ok(centreAlpha > 0 && centreAlpha < 40, "thin frost veil must preserve the underlying icon");
  assert.ok(still.data.some((value, index) => index % 4 === 3 && value > 0));
});

test("idle keeps the ice base stable while upper particles move", () => {
  const idle = PNG.sync.read(readFileSync(new URL("../assets/effects/node-freeze/idle-atlas.png", import.meta.url)));
  const pixelAt = (frame, x, y) => {
    const offset = ((Math.floor(frame / 9) * 256 + y) * idle.width + frame % 9 * 256 + x) * 4;
    return idle.data.subarray(offset, offset + 4);
  };
  let changes = 0;
  for (let y = 20; y < 210; y++) for (let x = 40; x < 215; x++) {
    const first = pixelAt(0, x, y), later = pixelAt(28, x, y);
    if (y > 145) assert.deepEqual(first, later, "the base must not flicker during idle");
    else if (!first.equals(later)) changes++;
  }
  assert.ok(changes > 20, "idle must animate visible frost particles");
});

test("markup preserves the node hit target and scales with icon size", () => {
  const markup = frozenNodeMarkup({ point: { x: 300, y: 200 }, iconSize: 98, nodeId: "f3-r2-c4", stillUrl: "assets/effects/node-freeze/overlay.png" });
  assert.match(markup, /data-frozen-node="f3-r2-c4"/);
  assert.match(markup, /aria-hidden="true"/);
  assert.doesNotMatch(markup, /c2-freeze-shards/);
  assert.doesNotMatch(markup, /c2-freeze-lock/);
  assert.doesNotMatch(markup, /c2-frost-film|c2-frost-specks|c2-top-triangles|c2-node-frost-mask/);
  assert.match(markup, /data-base-transform/);
  assert.match(markup, /clipPath/);
  assert.match(markup, /scale\(/);
  assert.doesNotMatch(markup, /<circle|<text|tabindex/);
  const scale = Number(markup.match(/scale\(([^)]+)\)/)[1]);
  assert.ok(scale > .46 && scale < .51);
  assert.match(markup, /translate\(-128 -128\)/);
});

test("preview node types keep their original semantic icons under the overlay", () => {
  assert.equal(resolveNodeAssetKey({ type: "battle_normal" }, 3), "battleNormal");
  assert.equal(resolveNodeAssetKey({ type: "shop" }, 3), "shop");
  assert.equal(resolveNodeAssetKey({ type: "event" }, 3), "incident");
  assert.equal(resolveNodeAssetKey({ type: "rest" }, 3), "rest");
  assert.equal(resolveNodeAssetKey({ type: "light" }, 3), "light");
  assert.equal(resolveNodeAssetKey({ type: "loss_gain" }, 3), "sacrifice");
  assert.equal(resolveNodeAssetKey({ type: "fate" }, 3), "story");
  assert.equal(resolveNodeAssetKey({ type: "wonderland" }, 3), "portal");
});

test("distinct node names use distinct canonical icons and templates stay aligned", () => {
  const expected = {
    event: "incident", battle_normal: "battleNormal", battle_elite: "battleElite", duel: "duel",
    exit_path: "evacuate", shop: "shop", rest: "rest", light: "light", wish: "wish",
    loss_gain: "sacrifice", wonderland: "portal", emergency_aid: "employ", resident: "battleSavage",
    scout: "expedition", fate: "story", secret_shop: "scrapShop", door: "door",
    unknown_fierce: "hideBattle", unknown_occult: "hideInvisible", final: "final", empty: "empty", unknown: "unknown"
  };
  const keys = Object.entries(expected).map(([type, asset]) => {
    assert.equal(resolveNodeAssetKey({ type, assetKey: "wish" }, 3), asset, `${type} must ignore stale template icon keys`);
    return asset;
  });
  assert.equal(new Set(keys).size, keys.length, "distinct node names must not share the same canonical icon");

  const config = JSON.parse(readFileSync(new URL("../config/node-recognition.json", import.meta.url), "utf8"));
  const assets = JSON.parse(readFileSync(new URL("../config/assets.json", import.meta.url), "utf8"));
  for (const template of config.templates) {
    if (template.assetKey === null) continue;
    assert.equal(resolveNodeAssetKey({ type: template.semanticType }, 3), template.assetKey, `${template.displayName} template asset must match its semantic type`);
  }
  for (const asset of keys) assert.ok(assets.nodes[asset]?.path, `missing node image asset: ${asset}`);
  const namesByAsset = new Map();
  for (const template of config.templates) {
    if (!template.assetKey) continue;
    const names = namesByAsset.get(template.assetKey) || new Set();
    names.add(template.displayName);
    namesByAsset.set(template.assetKey, names);
  }
  for (const [asset, names] of namesByAsset) assert.ok(names.size === 1, `${asset} must not identify multiple node names: ${[...names].join(", ")}`);
});
