import test from "node:test";
import assert from "node:assert/strict";
import { advanceLayerHunter, centerLayerNode, closestReachableNode, createMapTrajectory, ensureMapLayerRuntime, facingTowardHorizontalTarget, joinPursuitMaps, mapLayerMotionTranslation, mapLayerPlayerMotionDuration, mapLayerPath, mapLayerPlayerMotionPoints, mapLayerPlayerRoute, resolveLayerPursuit } from "../map-layer-runtime.mjs";
import { createMapGridLayout, createSharedBackgroundLayout, fitMapViewport, mapGridBounds, mapGridCells, requiresConstructionTransition, requiresTreeholeTransition } from "../map-layer-layout.mjs";
import { artifactMoveCandidates } from "../hunters/artifact-movement.mjs";
import { createHunter } from "../hunters/index.mjs";

const map = {
  id: "ember-test", floor: 3, start: "a",
  nodes: ["a", "b", "c", "d"].map((id) => ({ id })),
  edges: [["a", "b"], ["b", "c"], ["c", "d"]]
};

test("effect grids include unoccupied cells and keep the gap between islands outside both clips", () => {
  const main = { rows: 3, columns: 4, nodes: [{ id: "start", row: 1, column: 1 }] };
  const side = { rows: 2, columns: 2, nodes: [] };
  const layout = createSharedBackgroundLayout(main, side, { sideVerticalOffset: .25 });
  const cells = mapGridCells(main);
  assert.equal(cells.length, 12);
  assert.equal(cells[0].node.id, "start");
  assert.deepEqual(cells.at(-1), { row: 3, column: 4, key: "3:4", node: undefined });
  const mainBounds = mapGridBounds(main, layout.mainPoint.bind(layout), layout);
  const sideBounds = mapGridBounds(side, layout.sidePoint.bind(layout), layout);
  assert.ok(mainBounds.x + mainBounds.width < layout.gapCenterX);
  assert.ok(layout.gapCenterX < sideBounds.x);
  assert.ok(sideBounds.y > mainBounds.y);
});

test("map-layer runtime is isolated per map and persists its player and hunter", () => {
  const store = {};
  const first = ensureMapLayerRuntime(store, map, { hunter: true });
  first.player = "b";
  const second = ensureMapLayerRuntime(store, { ...map, id: "other" }, { hunter: true });
  assert.notEqual(first, second);
  assert.equal(ensureMapLayerRuntime(store, map, { hunter: true }).player, "b");
});

test("layer dog pursues one connected node per player action", () => {
  const runtime = { player: "a", hunter: "d", steps: 0 };
  assert.deepEqual(mapLayerPath(map, "d", "a"), ["d", "c", "b", "a"]);
  assert.deepEqual(advanceLayerHunter(runtime, map), { from: "d", to: "c", path: ["d", "c", "b", "a"] });
  assert.equal(runtime.hunter, "c");
  assert.equal(runtime.steps, 1);
});

test("side hunters begin on the node nearest the center of their map", () => {
  const centeredMap = {
    ...map,
    rows: 3,
    columns: 3,
    nodes: [
      { id: "top-left", row: 1, column: 1 },
      { id: "center", row: 2, column: 2 },
      { id: "bottom-right", row: 3, column: 3 },
    ],
  };
  assert.equal(centerLayerNode(centeredMap), "center");
  assert.equal(ensureMapLayerRuntime({}, centeredMap, { hunter: true }).hunter, "center");
});

test("the ember gap blocks road movement but allows artifacts with sufficient range", () => {
  const main = {
    id: "main", floor: 3, rows: 2, columns: 2,
    nodes: [{ id: "m1", row: 1, column: 1 }, { id: "m2", row: 1, column: 2 }],
    edges: [["m1", "m2"]],
  };
  const side = {
    id: "side", floor: 3, rows: 2, columns: 2,
    nodes: [{ id: "s1", row: 1, column: 1 }, { id: "s2", row: 2, column: 1 }],
    edges: [["s1", "s2"]],
  };
  const joined = joinPursuitMaps(main, side, { sideVerticalOffset: 1 });
  const { nodes } = joined;
  const firstEmber = nodes.find(({ id }) => id === "s1");
  assert.equal(firstEmber.mapLayer, "ember");
  assert.equal(firstEmber.column, 4);
  assert.equal(firstEmber.row, 2);
  assert.deepEqual(mapLayerPath(joined, "m1", "s2"), []);
  assert.deepEqual(mapLayerPath(joined, "s1", "m2"), []);
  assert.deepEqual(mapLayerPath(joined, "s1", "s2"), ["s1", "s2"]);
  assert.ok(artifactMoveCandidates({ nodes, position: "m2", artifact: "m08" }).some(({ id }) => id === "s1"));
  assert.ok(artifactMoveCandidates({ nodes, position: "s1", artifact: "m08" }).some(({ id }) => id === "m2"));
  assert.ok(!artifactMoveCandidates({ nodes, position: "m2", artifact: "m02" }).some(({ mapLayer }) => mapLayer === "ember"));
  const aligned = joinPursuitMaps(main, side);
  assert.deepEqual(artifactMoveCandidates({ nodes: aligned.nodes, position: "m2", artifact: "m01" }).map(({ id }) => id), ["m1", "s1"]);
  const distances = new Map([["m1", 0], ["m2", 1]]);
  assert.equal(closestReachableNode(nodes, firstEmber, distances), "m2");
  assert.equal(createHunter("b5", "m2").move({ nodes, random: () => .99 })[0].to, "m1");
  assert.deepEqual(createHunter("knight", "m2").move({ nodes: aligned.nodes }), []);
  const jetMoves = createHunter("jet", "m2").move({ nodes, turn: 3, random: () => .99 });
  assert.equal(jetMoves.find(({ type }) => type === "move").to, "s2");
});

test("ember hunter faces the player and preserves its direction when horizontally aligned", () => {
  assert.equal(facingTowardHorizontalTarget(10, 5), -1);
  assert.equal(facingTowardHorizontalTarget(5, 10), 1);
  assert.equal(facingTowardHorizontalTarget(10, 10, -1), -1);
  assert.equal(facingTowardHorizontalTarget(10, Number.NaN, 1), 1);
});

test("an unreachable target on the same map draws pursuit toward the closest reachable node", () => {
  const player = { id: "player", row: 1, column: 3 };
  const nodes = [
    player,
    { id: "start", row: 4, column: 3 },
    { id: "longer-route", row: 2, column: 2 },
    { id: "shorter-route", row: 2, column: 4 },
    { id: "blocked", row: 2, column: 3, blocked: true },
    { id: "other-island", row: 1, column: 2 },
  ];
  const distances = new Map([["start", 0], ["longer-route", 3], ["shorter-route", 2], ["blocked", 1]]);
  assert.equal(closestReachableNode(nodes, player, distances), "shorter-route");
});

test("disconnected layer nodes do not move the hunter", () => {
  const runtime = { player: "z", hunter: "d", steps: 0 };
  assert.equal(advanceLayerHunter(runtime, map), null);
  assert.equal(runtime.hunter, "d");
});

test("auxiliary player movement follows each layer's own route and movement lock", () => {
  const runtime = { player: "a", moving: false };
  assert.deepEqual(mapLayerPlayerRoute(runtime, map, "d"), ["a", "b", "c", "d"]);
  runtime.moving = true;
  assert.deepEqual(mapLayerPlayerRoute(runtime, map, "d"), []);
  runtime.moving = false;
  assert.deepEqual(mapLayerPlayerRoute(runtime, map, "a"), []);
  assert.deepEqual(mapLayerPlayerRoute(runtime, map, "missing"), []);
});

test("layer token animations preserve absolute hunter anchors and offset player sprites", () => {
  const from = { x: 810, y: 175.5 };
  const to = { x: 933.3333333333333, y: 332.5 };
  assert.deepEqual(mapLayerMotionTranslation(from, to, 0), { x: -123.33333333333326, y: -157 });
  assert.deepEqual(mapLayerMotionTranslation(from, to, 1), { x: 0, y: 0 });
  assert.deepEqual(mapLayerMotionTranslation(from, to, 0, { absolute: true }), from);
  assert.deepEqual(mapLayerMotionTranslation(from, to, 1, { absolute: true }), to);
});

test("player can animate from an auxiliary map position to a main-map target", () => {
  const mainAnchor = { x: 420, y: 210 };
  const emberPosition = { x: 735, y: 268 };
  const mainTarget = { x: 510, y: 300 };
  assert.deepEqual(mapLayerPlayerMotionPoints(mainAnchor, emberPosition, mainTarget), [
    { x: 315, y: 58 },
    { x: 90, y: 90 },
  ]);
});

test("player animation duration scales with distance within its limits", () => {
  assert.equal(mapLayerPlayerMotionDuration(180), 750);
  assert.equal(mapLayerPlayerMotionDuration(0), 560);
  assert.equal(mapLayerPlayerMotionDuration(1000), 2600);
});

test("road movement accelerates and brakes once across consecutive segments", () => {
  const motion = createMapTrajectory([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 200, y: 0 }], [600, 600]);
  assert.equal(motion.totalDuration, 1200);
  const x = (time) => motion.sample(time).point.x;
  assert.equal(x(0), 0);
  assert.ok(x(50) - x(0) < x(100) - x(50));
  assert.equal(x(600), 100);
  assert.ok(Math.abs((x(600) - x(550)) - (x(650) - x(600))) < .001);
  assert.ok(x(1200) - x(1150) < x(1150) - x(1100));
  assert.equal(x(1200), 200);
});

test("portal easing starts and ends at the portal endpoints", () => {
  const motion = createMapTrajectory([
    { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 80 }, { x: 200, y: 80 },
  ], [600, 360, 600], [1]);
  assert.equal(motion.sample(599).teleporting, false);
  assert.deepEqual(motion.sample(600).point, { x: 100, y: 0 });
  assert.equal(motion.sample(600).teleporting, true);
  assert.deepEqual(motion.sample(780).point, { x: 100, y: 40 });
  assert.deepEqual(motion.sample(960).point, { x: 100, y: 80 });
  assert.equal(motion.sample(960).teleporting, false);
});

test("side hunter pursuit triggers once when it reaches the player node", () => {
  const runtime = { player: "a", hunter: "b" };
  assert.deepEqual(advanceLayerHunter(runtime, map), { from: "b", to: "a", path: ["b", "a"] });
  assert.equal(resolveLayerPursuit(runtime), true);
  assert.equal(resolveLayerPursuit(runtime), false);
});

test("side hunter pursuit also triggers when player moves onto its current node", () => {
  const runtime = { player: "b", hunter: "b" };
  assert.equal(resolveLayerPursuit(runtime), true);
  assert.equal(resolveLayerPursuit(runtime), false);
});

test("side map has one empty column between maps and shares its vertical alignment", () => {
  for (const mainColumns of [5, 6, 7, 10]) {
    const layout = createSharedBackgroundLayout(
      { columns: mainColumns, rows: 5 },
      { columns: 3, rows: 3 },
    );
    const mainLast = layout.mainPoint({ column: mainColumns, row: 5 });
    const sideFirst = layout.sidePoint({ column: 1, row: 1 });
    const mapGap = sideFirst.x - mainLast.x;
    const gapCenter = (sideFirst.x + mainLast.x) / 2;
    assert.ok(Math.abs(mapGap - layout.columnStep * 2) < 1e-8);
    assert.ok(Math.abs(layout.gapCenterX - gapCenter) < 1e-8);
    assert.equal(layout.columnStep, layout.rowStep);
    assert.ok(Math.abs(layout.mainPoint({ column: 2, row: 2 }).y - layout.mainPoint({ column: 2, row: 1 }).y - layout.rowStep) < 1e-8);
    assert.ok(layout.sidePoint({ column: 3, row: 3 }).x <= 1180);
  }
});

test("shared maps preserve square cell spacing regardless of map dimensions", () => {
  const layout = createSharedBackgroundLayout(
    { columns: 7, rows: 5 },
    { columns: 3, rows: 3 },
  );
  const first = layout.mainPoint({ column: 1, row: 1 });
  const nextX = layout.mainPoint({ column: 2, row: 1 });
  const nextY = layout.mainPoint({ column: 1, row: 2 });
  assert.equal(nextX.x - first.x, nextY.y - first.y);
  assert.equal(layout.columnStep, 60);
  assert.equal(layout.rowStep, 60);
  assert.ok(layout.sidePoint({ column: 1, row: 1 }).x - layout.mainPoint({ column: 7, row: 1 }).x > 0);
  assert.ok(layout.sidePoint({ column: 3, row: 3 }).x < 1180);
});

test("shifted ember is drawn in the corresponding rows and remains inside the map", () => {
  const main = { columns: 8, rows: 5 };
  const side = { columns: 3, rows: 3 };
  for (const sideVerticalOffset of [-2, -1, 1, 2]) {
    const layout = createSharedBackgroundLayout(main, side, { sideVerticalOffset });
    const mainCenter = layout.mainPoint({ column: 4, row: 3 });
    const sideCenter = layout.sidePoint({ column: 2, row: 2 });
    assert.ok(Math.abs(sideCenter.y - mainCenter.y - sideVerticalOffset * layout.rowStep) < 1e-8);
    assert.ok(Math.abs(layout.sidePoint(null).y - sideCenter.y) < 1e-8);
  }
});

test("standalone and treehole grids use fixed square spacing across map dimensions", () => {
  let expectedSpacing;
  for (const shape of [{ columns: 7, rows: 5 }, { columns: 10, rows: 5 }, { columns: 4, rows: 4 }]) {
    const grid = createMapGridLayout(shape);
    const origin = grid.point({ column: 1, row: 1 });
    const nextX = grid.point({ column: 2, row: 1 });
    const nextY = grid.point({ column: 1, row: 2 });
    assert.equal(nextX.x - origin.x, nextY.y - origin.y);
    assert.equal(grid.columnStep, 60);
    assert.equal(grid.rowStep, 60);
    if (expectedSpacing === undefined) expectedSpacing = nextX.x - origin.x;
    assert.equal(nextX.x - origin.x, expectedSpacing);
    assert.ok(origin.x < grid.point({ column: shape.columns, row: 1 }).x);
  }
});

test("adding an Ember map keeps main-map node spacing unchanged", () => {
  const main = { columns: 10, rows: 5 };
  const side = { columns: 3, rows: 3 };
  const standalone = createMapGridLayout(main);
  const combined = createSharedBackgroundLayout(main, side);
  assert.equal(
    standalone.point({ column: 2, row: 3 }).x - standalone.point({ column: 1, row: 3 }).x,
    combined.mainPoint({ column: 2, row: 3 }).x - combined.mainPoint({ column: 1, row: 3 }).x,
  );
  assert.equal(
    standalone.point({ column: 1, row: 4 }).y - standalone.point({ column: 1, row: 3 }).y,
    combined.mainPoint({ column: 1, row: 4 }).y - combined.mainPoint({ column: 1, row: 3 }).y,
  );
  assert.equal(combined.columnStep, standalone.columnStep);
  assert.equal(combined.rowStep, standalone.rowStep);
});

test("map viewport fits both boards within the stage and gives the standalone map more room", () => {
  const main = { rows: 5, columns: 10 };
  const side = { rows: 3, columns: 3 };
  const standalone = createMapGridLayout(main, { spreadColumns: true });
  const mainBounds = mapGridBounds(main, standalone.point, standalone);
  assert.equal(standalone.columnStep, 72);
  assert.equal(standalone.rowStep, 60);
  for (const sideVerticalOffset of [0, -2, 2]) {
    const layout = createSharedBackgroundLayout(main, side, { sideVerticalOffset });
    const combinedBounds = [
      mapGridBounds(main, layout.mainPoint, layout),
      mapGridBounds(side, (node) => layout.sidePoint(node), layout),
    ];
    for (const [width, height] of [[1774, 1200], [845, 590], [390, 340], [1800, 600]]) {
      const combinedView = fitMapViewport(width, height, combinedBounds);
      const singleView = fitMapViewport(width, height, [mainBounds]);
      assert.ok(singleView.scale >= combinedView.scale);
      const { scale, centerX, centerY } = combinedView;
      for (const bounds of combinedBounds) {
        assert.ok((centerX - bounds.x) * scale < width / 2);
        assert.ok((bounds.x + bounds.width - centerX) * scale < width / 2);
        assert.ok((centerY - bounds.y) * scale < height / 2);
        assert.ok((bounds.y + bounds.height - centerY) * scale < height / 2);
      }
    }
  }
});

test("compact floor maps use their own bounds while keeping room around the board", () => {
  for (const rows of [3, 4]) {
    const map = { rows, columns: 5 };
    const layout = createMapGridLayout(map, { spreadColumns: true });
    const board = mapGridBounds(map, layout.point, layout);
    for (const [width, height] of [[1050, 700], [1800, 550], [390, 340]]) {
      const regular = fitMapViewport(width, height, [board]);
      const compact = fitMapViewport(width, height, [board], { compact: true });
      assert.ok(compact.scale > regular.scale);
      assert.equal(compact.centerX, regular.centerX);
      assert.equal(compact.centerY, regular.centerY);
      assert.ok((compact.centerX - board.x) * compact.scale < width / 2);
      assert.ok((board.x + board.width - compact.centerX) * compact.scale < width / 2);
      assert.ok((compact.centerY - board.y) * compact.scale < height / 2);
      assert.ok((board.y + board.height - compact.centerY) * compact.scale < height / 2);
    }
  }
});

test("treehole transitions are required in both directions but not within a layer", () => {
  assert.equal(requiresTreeholeTransition("main", "treehole"), true);
  assert.equal(requiresTreeholeTransition("treehole", "main"), true);
  assert.equal(requiresTreeholeTransition("treehole", "ember"), true);
  assert.equal(requiresTreeholeTransition("main", "ember"), false);
  assert.equal(requiresTreeholeTransition("treehole", "treehole"), false);
});

test("treehole-to-map return transitions even when the floor does not change", () => {
  assert.equal(requiresConstructionTransition(5, 5, "treehole"), true);
  assert.equal(requiresConstructionTransition(5, 5, "main"), false);
  assert.equal(requiresConstructionTransition(5, 6, "main"), true);
});

test("advancing one auxiliary map leaves another map's pursuer state untouched", () => {
  const runtimes = {};
  const ember = ensureMapLayerRuntime(runtimes, map, { hunter: true });
  const treehole = ensureMapLayerRuntime(runtimes, { ...map, id: "treehole-test" }, { hunter: false });
  const treeholeBefore = { player: treehole.player, hunter: treehole.hunter, steps: treehole.steps };
  ember.player = "a";
  advanceLayerHunter(ember, map);
  assert.deepEqual({ player: treehole.player, hunter: treehole.hunter, steps: treehole.steps }, treeholeBefore);
});
