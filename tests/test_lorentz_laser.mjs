import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createHunter } from "../hunters/index.mjs";
import { interpolateLorentzSweepAngle, lorentzLaserLength, lorentzLaserSweep, translatedLorentzBeamHits } from "../hunters/lorentz-laser.mjs";

const grid = Array.from({ length: 25 }, (_, index) => ({
  id: String(index),
  row: Math.floor(index / 5),
  column: index % 5,
}));
const points = Object.fromEntries(grid.map((node) => [node.id, { x: node.column * 100, y: node.row * 100 }]));

test("A-11 deploys to the central real node and anchors its upward full-map beam there", () => {
  const hunter = createHunter("lorentz", null);
  assert.equal(hunter.spawnPosition({ nodes: grid, player: "0", farthestNode: "24" }), "12");
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const roster = readFileSync(new URL("../hunters/RosterHunter.mjs", import.meta.url), "utf8");
  const styles = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(app, /const lorentzCenterId = state\.hunter \|\| lorentzNodeIdForMap\(pursuitMap\)/);
  assert.match(app, /function beginHunterSession\(\) \{\s*if \(!state\.hunterPreparation \|\| !hunterPreparationRevealed\(\)\s*\|\| \(!state\.hunter && !state\.hunterMemory\.sPlacementPoint && !hunterCanStartWithoutPrimary\(\)\)/);
  assert.match(app, /if \(state\.activeHunterId === "lorentz"\) return \{ lorentzAngle: -Math\.PI \/ 2/);
  assert.match(app, /if \(state\.activeHunterId === "lorentz"\) drawMap\(\)/);
  assert.match(app, /\["lorentz", "summoner"\]\.includes\(state\.activeHunterId\)\s*\? \[\.\.\.hunter\.move\(context\), \.\.\.hunter\.attack\(context\)\]/);
  assert.match(app, /const center = state\.hunterRenderPoint \|\| lorentzLaserCenter\(map\)/);
  assert.match(app, /function updateLorentzLaserPosition\(point\)/);
  assert.match(app, /!state\.hunterMemory\.lorentzLaserActive \|\| !state\.hunter\) return ""/);
  assert.match(app, /state\.activeHunterId === "lorentz" && lorentzLaserCenter\(pursuitMap, position\)/);
  assert.match(roster, /return nodes\.reduce\(\(best, node\)/);
  assert.match(app, /const x2 = center\.x \+ beamLength;\s*const y2 = center\.y;/);
  assert.match(app, /function syncLorentzLaserAnimation\(\)/);
  assert.match(app, /window\.requestAnimationFrame\(frame\)/);
  assert.match(app, /rotor\.setAttribute\("transform", `rotate\(\$\{degrees\}/);
  assert.doesNotMatch(app, /lorentz-laser-swept-sector/);
  assert.match(styles, /\.lorentz-laser-beam \{[^}]*stroke-width: 28/);
  assert.match(roster, /每当玩家移动一次，激光顺时针扫动45度/);
  assert.doesNotMatch(app, /animateTransform attributeName="transform"/);
  assert.doesNotMatch(app, /class="lorentz-laser-hit"/);
  const initial = lorentzLaserSweep(grid, points, -Math.PI / 2, -Math.PI / 2);
  assert.deepEqual(initial.center, { x: 200, y: 200 });
  assert.equal(initial.beamNodeIds.includes("2"), true);
  assert.equal(initial.beamNodeIds.includes("22"), false);
  assert.ok(initial.beamEnd.y < 0, "beam reaches beyond the top map edge");
});

test("A-11 sweeps Ember from the joined map center, then from its pushed node", () => {
  const nodes = [
    { id: "left", mapLayer: "main" },
    { id: "home", mapLayer: "main" },
    { id: "pushed", mapLayer: "main" },
    { id: "ember", mapLayer: "ember" },
    { id: "outside-sweep", mapLayer: "ember" },
  ];
  const renderPoints = { left: { x: 0, y: 0 }, home: { x: 120, y: 60 }, pushed: { x: 60, y: 0 },
    ember: { x: 360, y: 60 }, "outside-sweep": { x: 360, y: 120 } };
  const hunter = createHunter("lorentz", "home");
  const center = { x: 180, y: 60 };
  const memory = { lorentzAngle: -Math.PI / 4 };
  const turn = { nodes, renderPoints, memory, hunter: "home", player: "ember", turn: 2, lorentzCenter: center };
  const [sweep] = hunter.move(turn);
  assert.deepEqual(sweep.center, center);
  assert.ok(sweep.beamEnd.x > renderPoints.ember.x);
  assert.ok(Math.abs(sweep.beamEnd.x - center.x - lorentzLaserLength(center, Object.values(renderPoints))) < 1e-9);
  assert.ok(sweep.beamNodeIds.includes("ember"));
  assert.ok(!sweep.nodeIds.includes("outside-sweep"));
  assert.equal(hunter.attack(turn)[0]?.trigger, "lorentz-laser-sweep");
  const [afterPush] = hunter.move({ ...turn, hunter: "pushed", turn: 3, lorentzCenter: renderPoints.pushed });
  assert.deepEqual(afterPush.center, renderPoints.pushed);
});

test("A-11 laser angle interpolates through the 45 degree sweep instead of jumping", () => {
  const from = -Math.PI / 2;
  const to = from + Math.PI / 4;
  assert.ok(Math.abs(interpolateLorentzSweepAngle(from, to, 0) - from) < 1e-9);
  assert.ok(Math.abs(interpolateLorentzSweepAngle(from, to, 0.5) - (from + Math.PI / 8)) < 1e-9);
  assert.ok(Math.abs(interpolateLorentzSweepAngle(from, to, 1) - to) < 1e-9);
});

test("A-11 translated beams hit between animation frames and keep the beam's finite reach", () => {
  const from = { x: 0, y: 0 };
  const to = { x: 0, y: 100 };
  assert.equal(translatedLorentzBeamHits({ x: 160, y: 50 }, from, to, 0, 200), true);
  assert.equal(translatedLorentzBeamHits({ x: 210, y: 50 }, from, to, 0, 200), true);
  assert.equal(translatedLorentzBeamHits({ x: 215, y: 50 }, from, to, 0, 200), false);
  assert.equal(translatedLorentzBeamHits({ x: -30, y: 50 }, from, to, 0, 200), false);
  assert.equal(translatedLorentzBeamHits({ x: 250, y: 0 }, from, { x: 100, y: 0 }, 0, 200), true);
  assert.equal(translatedLorentzBeamHits({ x: 160, y: 50 }, to, from, 0, 200), true);
});

test("A-11 rotates clockwise 45 degrees per player move and catches nodes crossed by the sweep", () => {
  const hunter = createHunter("lorentz", null);
  const memory = { lorentzAngle: -Math.PI / 2 };
  const first = hunter.move({ nodes: grid, renderPoints: points, memory, turn: 1 })[0];
  assert.equal(first.effect, "lorentz-laser");
  assert.ok(first.sweepPoints.length > 2);
  assert.ok(first.nodeIds.includes("4"));
  const wrap = (angle) => ((angle % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  assert.ok(Math.abs(wrap(memory.lorentzAngle) - wrap(-Math.PI / 4)) < 1e-9);
  assert.equal(hunter.attack({ memory, player: first.nodeIds[0] })[0]?.trigger, "lorentz-laser-sweep");
  memory.lorentzSweepNodeIds = [];
  memory.lorentzBeamNodeIds = ["held-beam-node"];
  assert.equal(hunter.attack({ memory, player: "held-beam-node" })[0]?.trigger, "lorentz-laser-beam");
  assert.deepEqual(hunter.attack({ memory, player: "24" }), []);
  assert.deepEqual(hunter.attack({ memory, player: "24" }), []);
  const second = hunter.move({ nodes: grid, renderPoints: points, memory, turn: 2 })[0];
  assert.ok(Math.abs(wrap(memory.lorentzAngle) - wrap(0)) < 1e-9);
  assert.notDeepEqual(second.nodeIds, first.nodeIds);
});
