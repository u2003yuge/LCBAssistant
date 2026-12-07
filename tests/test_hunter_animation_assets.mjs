import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { HUNTER_CLASSES } from "../hunters/index.mjs";
import { resolveHunterAnimationName, resolveHunterRestAnimation } from "../hunters/animation-assets.mjs";
import { createHunter } from "../hunters/index.mjs";

const manifest = JSON.parse(readFileSync(new URL("../config/assets.json", import.meta.url), "utf8"));
const assetRoot = fileURLToPath(new URL("../assets/", import.meta.url));

test("each hunter has loadable idle, move, and attack clips resolved from its manifest", () => {
  const failures = [];
  for (const HunterClass of HUNTER_CLASSES) {
    const hunter = new HunterClass();
    const enemy = manifest.enemies?.[hunter.id] || {};
    const animations = enemy.animations || {};
    const visit = (value) => {
      if (!value || typeof value !== "object") return;
      if (value.mime === "video/webm" && value.path) {
        if (!existsSync(join(assetRoot, value.path))) failures.push(`${hunter.id}: missing ${value.path}`);
        return;
      }
      Object.values(value).forEach(visit);
    };
    visit(enemy);
    for (const action of ["idle", "move", "attack"]) {
      const selected = resolveHunterAnimationName(animations, action);
      const asset = animations[selected];
      if (!asset?.path || !existsSync(join(assetRoot, asset.path))) {
        failures.push(`${hunter.id}.${action} -> ${selected} (${asset?.path || "no manifest entry"})`);
      }
    }
  }
  assert.deepEqual(failures, []);
});

test("new roster hunters map generic actions to their A-state animation clips", () => {
  const zuba = manifest.enemies.zuba.animations;
  const mechanist = manifest.enemies.mechanist.animations;
  assert.equal(resolveHunterAnimationName(zuba, "idle"), "a_idle");
  assert.equal(resolveHunterAnimationName(zuba, "move"), "a_move");
  assert.equal(resolveHunterAnimationName(zuba, "attack"), "a_attack");
  assert.equal(resolveHunterAnimationName(mechanist, "attack"), "a_attack");
});

test("both twin knights retire with the matching supplied Die clip and retain their standing origin", () => {
  const twins = manifest.enemies.c3;
  for (const [animations, character] of [[twins.animations, "凋零骑士"], [twins.unitAnimations["c3-second"], "腐败骑士"]]) {
    assert.ok(animations.idle.sourceAsset.includes(character));
    assert.equal(animations.die.sourceCharacter, character);
    assert.equal(animations.die.sourceFile, `${character}-默认-战斗-Die-x1.webm`);
    assert.equal(resolveHunterAnimationName(animations, "die"), "die");
    assert.equal(animations.die.loop, false);
    assert.equal(animations.die.outlineProcessed, true);
    assert.equal(animations.die.groundAnchorReference, "idle");
    const worldAnchor = clip => {
      const [x,y,span] = clip.modelViewport;
      const a = clip.groundAnchor;
      return [x+(a.x/a.width-.5)*span, y+(.5-a.y/a.height)*span];
    };
    const idle = worldAnchor(animations.idle);
    for (const [axis,value] of worldAnchor(animations.die).entries()) assert.ok(Math.abs(value-idle[axis]) < .01);
    assert.ok(Math.abs(animations.die.spriteScale/animations.die.modelViewport[2] - animations.idle.spriteScale/animations.idle.modelViewport[2]) < 1e-7);
  }
  assert.equal(twins.partnerAnimations.die.path, twins.unitAnimations["c3-second"].die.path);
});

test("resting model resolution follows mounted, transformed, flight and phase rules", () => {
  for (const [id, visual, expected] of [
    ["knight", {}, "move_2"], ["charger", { phase: 2 }, "idle_2"],
    ["b6", { transformed: true }, "idle_02"], ["c8", { mode: "02" }, "b_idle"],
    ["a3", {}, "skill_idle_a"], ["zuba", {}, "a_idle"],
  ]) {
    assert.equal(resolveHunterRestAnimation(createHunter(id), manifest.enemies[id].animations, visual), expected, id);
  }
  for (const Hunter of HUNTER_CLASSES) {
    const hunter = new Hunter(); const animations = manifest.enemies[hunter.id].animations;
    const asset = animations[resolveHunterRestAnimation(hunter, animations)];
    assert.ok(asset?.outlineProcessed && existsSync(join(assetRoot, asset.path)), hunter.id);
  }
});

test("current action aliases point to the supplied updated files rather than legacy generic clips", () => {
  for (const [id, role, actual] of [
    ["knight", "idle", "move_2"], ["knight", "move", "move_2"], ["knight", "attack", "move_2"],
    ["c4", "idle", "l_idle"], ["c4", "l_eat_begin", "begin"], ["dice", "move", "a_move"],
    ["b7", "attack", "a_attack_1"], ["b3", "attack", "attack02"], ["b5", "move", "idle"],
    ["a6", "idle", "a_idle"], ["a4", "idle", "b_idle"], ["a4", "a_skill_1", "b_attack"],
    ["a10", "idle", "a_idle"], ["jet", "takeoff", "take_off"], ["a3", "skill_begin_a", "skill_begin"],
    ["s", "grab_begin", "begin"], ["s", "grab_end", "end"],
    ["c6", "2_die_begin", "begin"], ["charger", "die_end", "end"],
  ]) {
    const animations = manifest.enemies[id].animations;
    assert.equal(animations[role].path, animations[actual].path, `${id}.${role}`);
    assert.equal(animations[role].aliasOf, actual, `${id}.${role}`);
  }
});

test("woodsplit resolves Move_A for short moves and Move_B from three steps with distinct supplied assets", () => {
  const hunter = createHunter("a1");
  const animations = manifest.enemies.a1.animations;
  for (const count of [1, 2, 3, 4]) {
    const name = hunter.animationFor("move", hunter.visualStateForTurn({ plannedMoveCount: count }));
    const variant = count >= 3 ? "B" : "A";
    const asset = animations[resolveHunterAnimationName(animations, name)];
    assert.equal(asset.sourceName, `Move_${variant}`);
    assert.ok(asset.sourceAsset.endsWith(`-Move_${variant}-x1.webm`));
    assert.ok(asset.outlineProcessed && existsSync(join(assetRoot, asset.path)));
    assert.ok(asset.groundAnchor);
  }
  assert.notEqual(animations.move_a.path, animations.move_b.path);
  assert.equal(animations.move.path, animations.move_a.path);
});

test("each deployed unit uses one world scale and foot origin across its model clips", () => {
  let checked = 0;
  for (const [id, hunter] of Object.entries(manifest.enemies)) {
    const groups = [hunter.animations, hunter.partnerAnimations, ...Object.values(hunter.unitAnimations || {})].filter(Boolean);
    for (const animations of groups) {
      let reference;
      for (const clip of Object.values(animations)) {
        if (!clip.modelViewport) continue;
        const [x, y, span] = clip.modelViewport;
        const foot = clip.groundAnchor;
        const placement = [x + (foot.x / foot.width - .5) * span, y + (.5 - foot.y / foot.height) * span, clip.spriteScale / span];
        reference ||= placement;
        assert.ok(Math.abs(placement[0] - reference[0]) < .01 && Math.abs(placement[1] - reference[1]) < .01, id + " foot " + clip.path);
        assert.ok(Math.abs(placement[2] - reference[2]) < 1e-7, id + " scale " + clip.path);
        checked++;
      }
    }
  }
  assert.ok(checked >= 392);
});
