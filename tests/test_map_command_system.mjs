import test from "node:test";
import assert from "node:assert/strict";
import { createCommandRegistry, normalizeSlot, tokenizeCommand } from "../commands/map-command-system.mjs";

test("command tokenizer supports quoted labels and escaped spaces", () => {
  assert.deepEqual(tokenizeCommand('node set r2c3 "未知的 凶戾"'), ["node", "set", "r2c3", "未知的 凶戾"]);
  assert.deepEqual(tokenizeCommand("marker set r1c1 secret\\ shop"), ["marker", "set", "r1c1", "secret shop"]);
  assert.throws(() => tokenizeCommand('node set "r1c1'), /引号没有闭合/);
});

test("slot normalization accepts full ids and compact row-column coordinates", () => {
  const map = { nodes: [{ id: "f3-r2-c4", row: 2, column: 4 }] };
  assert.equal(normalizeSlot("r2c4", map), "f3-r2-c4");
  assert.equal(normalizeSlot("R2-C4", map), "f3-r2-c4");
  assert.equal(normalizeSlot("f3-r2-c4", map), "f3-r2-c4");
  assert.equal(normalizeSlot("r9c9", map), null);
});

test("command registry resolves aliases and reports command failures", async () => {
  const registry = createCommandRegistry([{ name: "map", aliases: ["地图"], run: ([id]) => id ? `地图 ${id}` : { ok: false, message: "缺少构造" } }]);
  assert.deepEqual(await registry.execute("地图 3j"), { ok: true, message: "地图 3j", command: "map" });
  assert.deepEqual(await registry.execute("map"), { ok: false, message: "缺少构造", command: "map" });
  assert.equal((await registry.execute("missing")).ok, false);
});
