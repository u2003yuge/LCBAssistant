import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const source = fs.readFileSync(new URL("../config/side-constructions.json", import.meta.url), "utf8");
const catalog = JSON.parse(source);

test("余径配置覆盖官方 S3/S4/S5 构造", () => {
  assert.equal(catalog.schemaVersion, "side-constructions.v1");
  assert.deepEqual(catalog.constructions.map((item) => item.id), [
    "S3.1", "S3.2", "S3.3", "S4.1", "S4.2", "S4.3", "S4.4", "S5.1", "S5.2", "S5.3", "S5.4", "S5.5",
  ]);
  for (const item of catalog.constructions) {
    const { id } = item;
    assert.equal(item.grid.length, 3, `${id} row count`);
    assert.ok(item.grid.every((row) => /^[.#]+$/.test(row)));
    assert.ok(item.grid.some((row) => row.includes("#")));
    assert.equal(item.exit.length, 2);
    assert.equal(item.grid[item.exit[0] - 1]?.[item.exit[1] - 1], "#", `${id} exit must be a node`);
    const coords = new Set(item.grid.flatMap((row, r) => [...row].flatMap((cell, c) => cell === "#" ? [`${r}:${c}`] : [])));
    const edgeKeys = item.edges.map(([from, to]) => [from, to].sort().join("|"));
    assert.equal(new Set(edgeKeys).size, edgeKeys.length, `${id} duplicate edges`);
    for (const [from, to] of item.edges) {
      assert.ok(coords.has(from) && coords.has(to), `${id} edge references a missing slot`);
      const [rowA, columnA] = from.split(":").map(Number);
      const [rowB, columnB] = to.split(":").map(Number);
      assert.equal(Math.abs(rowA - rowB) + Math.abs(columnA - columnB), 1, `${id} edge must join orthogonal slots`);
    }
  }
});

test("余径构造不会复用主图构造 id", () => {
  const ids = catalog.constructions.map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every((id) => /^S\d+\.\d+$/.test(id)));
});

test("余径各构造的节点数与出口位置对应截图", () => {
  const expected = {
    "S3.1": { nodes: 7, exit: [2, 3] }, "S3.2": { nodes: 8, exit: [2, 2] }, "S3.3": { nodes: 6, exit: [2, 3] },
    "S4.1": { nodes: 8, exit: [2, 2] }, "S4.2": { nodes: 9, exit: [2, 3] }, "S4.3": { nodes: 9, exit: [3, 3] }, "S4.4": { nodes: 8, exit: [2, 3] },
    "S5.1": { nodes: 9, exit: [1, 3] }, "S5.2": { nodes: 9, exit: [1, 3] }, "S5.3": { nodes: 9, exit: [2, 2] }, "S5.4": { nodes: 9, exit: [2, 2] }, "S5.5": { nodes: 9, exit: [2, 3] },
  };
  for (const item of catalog.constructions) {
    const target = expected[item.id];
    const actualNodes = item.grid.reduce((total, row) => total + [...row].filter((cell) => cell === "#").length, 0);
    assert.equal(actualNodes, target.nodes, `${item.id} node count`);
    assert.deepEqual(item.exit, target.exit, `${item.id} exit slot`);
    assert.equal(item.grid[item.exit[0] - 1]?.[item.exit[1] - 1], "#", `${item.id} exit must be an occupied slot`);
  }
});
