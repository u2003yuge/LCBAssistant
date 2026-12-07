import assert from "node:assert/strict";
import test from "node:test";
import { ChargerHunter } from "../hunters/ChargerHunter.mjs";
import { JetHunter } from "../hunters/JetHunter.mjs";
import { C7Hunter, C8Hunter } from "../hunters/AdvancedHunters.mjs";

test("C-7 plays the skill lead-in and loop for movement beginning on turn five", () => {
  const hunter = new C7Hunter("start");
  const turnFour = hunter.visualStateForTurn({ turn: 4, plannedMoveCount: 1 });
  assert.deepEqual(turnFour.preludeBefore, []);
  assert.equal(hunter.animationFor("move", turnFour), "move");
  const turnFive = hunter.visualStateForTurn({ turn: 5, plannedMoveCount: 2 });
  assert.deepEqual(turnFive.preludeBefore, [{ animation: "skill_begin", waitForEnd: true, playbackRate: 1.5 }]);
  assert.equal(hunter.animationFor("move", turnFive), "skill_loop");
  assert.equal(hunter.animationFor("idle", turnFive), "idle");
  assert.deepEqual(hunter.visualStateForTurn({ turn: 6, plannedMoveCount: 0 }).preludeBefore, []);
});

test("charger declares the complete phase-two transition after the second move", () => {
  const hunter = new ChargerHunter("start");
  hunter.steps = 2;
  assert.equal(hunter.beginTurn(), 2);
  assert.equal(hunter.movesThisTurn(), 2);
  const state = hunter.visualStateForTurn({ phase: 1, moveBudget: 2, plannedMoveCount: 2 });
  assert.equal(state.phase, 2);
  assert.deepEqual(state.prelude.map((item) => [item.animation, item.duration]), [
    ["die", 1000], ["die_loop", 500], ["die_end", 1000]
  ]);
  assert.deepEqual(state.preludeBefore, []);
  assert.deepEqual(state.preludeAfter.map((item) => item.animation), ["die", "die_loop", "die_end"]);
  assert.equal(state.transitionTiming, "after-move");
  assert.equal(hunter.animationFor("move", state), "move_2");
  assert.deepEqual(hunter.visualStateForTurn({ phase: 2, moveBudget: 2 }).prelude, []);
});

test("charger does not transition when the route contains fewer than two moves", () => {
  const hunter = new ChargerHunter("start");
  hunter.steps = 2;
  assert.equal(hunter.beginTurn(), 2);
  assert.equal(hunter.movesThisTurn(), 2);
  const state = hunter.visualStateForTurn({ phase: 1, moveBudget: 2, plannedMoveCount: 1 });
  assert.equal(state.phase, 1);
  assert.deepEqual(state.prelude, []);
});

test("charger budget increases one move per turn", () => {
  const hunter = new ChargerHunter("start");
  assert.deepEqual([hunter.beginTurn(), hunter.beginTurn(), hunter.beginTurn(), hunter.beginTurn()], [0, 1, 2, 3]);
});

test("jet uses a jetpack on every third hunter round", () => {
  const hunter = new JetHunter("a");
  const nodes = ["a", "b", "c", "d", "e"].map((id, index) => ({ id, row: 0, column: index }));
  const context = { nodes, player: "e", path: ["a", "b"], random: () => 0.5 };
  for (const turn of [1, 2]) {
    hunter.steps = turn;
    assert.deepEqual(hunter.move(context), [{ type: "move", from: "a", to: "b", mode: "path", consumeMove: true }]);
    assert.equal(hunter.visualStateForTurn().jetpack, false);
  }
  hunter.steps = 3;
  const jetpackCommands = hunter.move(context);
  assert.deepEqual(jetpackCommands.map((command) => command.type), ["use-item", "move"]);
  assert.equal(jetpackCommands[0].itemId, "m08");
  assert.deepEqual(jetpackCommands[1], { type: "move", from: "a", to: "d", mode: "jetpack", random: true, ignorePath: true, consumeMove: true, animation: "takeoff", landingAnimation: "land", artifactId: "m08" });
  const visual = hunter.visualStateForTurn();
  assert.equal(visual.jetpack, true);
  assert.equal(visual.mode, "02");
  assert.deepEqual(visual.preludeBefore.map((item) => item.animation), ["takeoff"]);
  assert.deepEqual(visual.preludeAfter.map((item) => item.animation), ["land"]);
  assert.equal(hunter.animationFor("move", { mode: "02" }), "move_02");
  assert.equal(hunter.animationFor("idle", { mode: "02" }), "idle");
});

test("fire dragon inherits the former jet walk and eight-direction flight cycle", () => {
  const hunter = new C8Hunter("center");
  const nodes = [{ id: "center", row: 1, column: 1 }, { id: "east", row: 1, column: 2 }, { id: "southEast", row: 2, column: 2 }, { id: "player", row: 4, column: 4 }];
  const context = { nodes, player: "player", path: ["center", "east"], edges: [["center", "east"], ["east", "player"], ["southEast", "player"]] };
  hunter.steps = 1;
  assert.equal(hunter.move(context)[0].mode, "path");
  const ground = hunter.visualStateForTurn();
  assert.equal(ground.flight, false);
  assert.equal(ground.mode, "02");
  assert.deepEqual(ground.preludeAfter.map((item) => item.animation), ["takeoff"]);
  hunter.steps = 2;
  const flight = hunter.move(context)[0];
  assert.equal(flight.mode, "flight");
  assert.equal(flight.directions, 8);
  assert.equal(flight.ignorePath, true);
  const flightVisual = hunter.visualStateForTurn();
  assert.equal(flightVisual.flight, true);
  assert.equal(flightVisual.mode, "01");
  assert.deepEqual(flightVisual.preludeAfter.map((item) => item.animation), ["fall_start", "fall_loop", "fall_end"]);
  assert.equal(hunter.animationFor("move", { mode: "02" }), "b_move");
  assert.equal(hunter.animationFor("idle", { mode: "02" }), "b_idle");
});

test("jetpack cadence follows every third hunter round even when earlier moves were skipped", () => {
  const hunter = new JetHunter("a");
  const context = {
    nodes: [{ id: "a" }, { id: "b" }],
    player: "b",
    path: ["a", "b"],
    memory: { jetMovesSincePack: 0 },
    random: () => 0,
  };
  hunter.steps = 3;
  assert.equal(hunter.move({ ...context, turn: 3 }).find((command) => command.type === "move").mode, "jetpack");
  assert.equal(hunter.visualStateForTurn({ turn: 3 }).jetpack, true);
  hunter.steps = 4;
  assert.equal(hunter.move({ ...context, turn: 4 })[0].mode, "path");
  assert.equal(hunter.visualStateForTurn({ turn: 4 }).jetpack, false);
});
