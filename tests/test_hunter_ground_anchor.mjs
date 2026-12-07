import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { hunterGroundOffset, hunterSpriteScale, hunterViewport } from "../hunters/ground-anchor.mjs";

const manifest = JSON.parse(readFileSync("config/assets.json", "utf8"));

test("every hunter clip, including partners and summons, has a persistent measured foot anchor", () => {
  const visit = (value, key) => {
    if (!value || typeof value !== "object") return;
    if (value.mime === "video/webm" && value.path) {
      const anchor = value.groundAnchor;
      assert.ok(anchor, key);
      assert.ok([anchor.x, anchor.y, anchor.width, anchor.height].every(Number.isFinite), key);
      assert.ok(anchor.width > 0 && anchor.height > 0, key);
      assert.ok(anchor.x >= 0 && anchor.x <= anchor.width && anchor.y >= 0 && anchor.y <= anchor.height, key);
      return;
    }
    for (const [name, child] of Object.entries(value)) visit(child, `${key}.${name}`);
  };
  for (const [id, definition] of Object.entries(manifest.enemies)) visit(definition, id);
});

test("ground projection stays at the node under scaling, mirroring and different canvas aspect ratios", () => {
  for (const anchor of [
    { x: 325.5, y: 519, width: 640, height: 640 },
    { x: 228, y: 410, width: 960, height: 480 },
    { x: 85, y: 750, width: 320, height: 960 },
  ]) for (const displayScale of [1, .84, .74]) for (const bottom of [36, 23]) {
    const scale = 160 / Math.max(anchor.width, anchor.height) * displayScale;
    const offset = hunterGroundOffset(null, { groundAnchor: anchor }, { displayScale, bottom });
    for (const mirror of [1, -1]) {
      assert.ok(Math.abs(mirror * ((anchor.x - anchor.width / 2) * scale - offset.x)) < 1e-10);
      assert.ok(Math.abs(bottom - (anchor.height - anchor.y) * scale + offset.y) < 1e-10);
    }
  }
});

test("clip anchors override a model fallback and account for special display scales", () => {
  const fallback = { groundAnchor: { x: 160, y: 320, width: 320, height: 320 } };
  const clip = { groundAnchor: { x: 180, y: 240, width: 320, height: 320 }, outlineProcessed: true };
  assert.deepEqual(hunterGroundOffset(fallback, clip), { x: 8.4, y: -2.3999999999999986 });
  for (const spriteScale of [.69, 1.5]) {
    assert.deepEqual(hunterGroundOffset(fallback, { ...clip, spriteScale }), hunterGroundOffset(fallback, clip, { displayScale: spriteScale }));
  }
  assert.deepEqual(hunterGroundOffset(null, null), { x: 0, y: 0 });
});

test("each configured unit viewport contains every complete scaled video in both facings", () => {
  for (const [id, def] of Object.entries(manifest.enemies)) {
    for (const animations of [def.animations, def.partnerAnimations, ...Object.values(def.unitAnimations || {})].filter(Boolean)) {
      const unit = { ...def, animations };
      const radius = Number(hunterViewport(unit).match(/width="(\d+)"/)[1])/2;
      for (const [key, asset] of Object.entries(animations)) {
        const scale = hunterSpriteScale(asset), offset = hunterGroundOffset(unit, asset);
        assert.ok(80*scale+Math.abs(offset.x)<=radius, id+"/"+key+" horizontal");
        assert.ok(36+offset.y<=radius && 36+offset.y-160*scale>=-radius, id+"/"+key+" vertical");
      }
    }
  }
});
