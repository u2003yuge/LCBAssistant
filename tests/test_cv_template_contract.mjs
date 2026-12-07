import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { emptyCvMatchResult, nodeTemplateRequests } from "../recognition/cv-node-matcher-contract.mjs";
import { RECOGNITION_ALGORITHM } from "../recognition/pipeline/recognition-pipeline.mjs";

const assets = JSON.parse(fs.readFileSync(new URL("../config/assets.json", import.meta.url), "utf8"));

test("CV template contract keeps matcher input inside controlled recognition catalogs", () => {
  const request = nodeTemplateRequests(assets, [{ id: "f3-r1-c1", x: 100.4, y: 200.6, width: 100, height: 120 }]);
  assert.ok(request.templates.length > 8);
  assert.ok(request.templates.every((template) => [
    "assets/nodes/node_color/", "assets/recognition/player/"
  ].some((prefix) => template.path.startsWith(prefix))));
  assert.ok(request.playerTemplates.some((template) => template.assetKey === "playerCursorTip"));
  assert.ok(request.templates.every((template) => !String(template.assetKey).startsWith("player")));
  assert.deepEqual(request.candidates, [{ id: "f3-r1-c1", x: 100, y: 201, width: 100, height: 120 }]);
});

test("CV matcher fallback remains explicit when no native runtime exists", () => {
  const fallback = emptyCvMatchResult("not installed");
  assert.equal(fallback.available, false);
  assert.equal(fallback.engine, "canvas-fallback");
  assert.equal(fallback.reason, "not installed");
});

test("recognition algorithm records NCC as an auxiliary method without replacing ORB", () => {
  assert.match(RECOGNITION_ALGORITHM.auxiliary, /normalized cross-correlation/);
  assert.match(RECOGNITION_ALGORITHM.auxiliary, /ORB/);
});
