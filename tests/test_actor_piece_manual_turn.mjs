import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
const markup = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const style = readFileSync(new URL("../styles.css", import.meta.url), "utf8");

test("only preprocessed operator and hunter videos use persistent rims and alpha compositing", () => {
  assert.match(style, /\.operator-video \{[^}]*mix-blend-mode: normal/);
  assert.match(style, /\.hunter-video \{[^}]*mix-blend-mode: normal/);
  assert.doesNotMatch(style, /--actor-white-rim/);
  assert.doesNotMatch(style, /\.operator-video:not\(\.operator-video-outlined\)[^\n]*filter:[^\n]*white/);
  assert.doesNotMatch(style, /\.hunter-video:not\(\.hunter-video-outlined\)[^\n]*filter:[^\n]*white/);
  assert.match(app, /outlineProcessed \? " operator-video-outlined"/);
  assert.match(app, /outlineProcessed \? " hunter-video-outlined"/);
  assert.doesNotMatch(style, /\.operator-video\.operator-video-outlined:hover\s*\{\s*filter: drop-shadow/);
});

test("hunter position forecasts use idle animation ghosts without breaking facing direction", () => {
  assert.match(app, /const idleUrl = hunterAnimationUrl\(idleAnimation, unit\.unitId\)/);
  assert.match(app, /class="hunter-preview-video\$\{facing\}\$\{outlined\}"[^>]*src="\$\{idleUrl\}"/);
  assert.match(app, /class="hunter-preview-foreign"[^>]+hunterViewport\(previewDefinition\)/);
  assert.match(app, /class="hunter-preview-foreign"[^<]+<video[^>]+><\/video>\$\{cressonEyeMarkup\(previewDefinition\)\}/);
  assert.match(app, /const offsetY = 0/);
  assert.match(style, /\.hunter-preview-video\s*\{[^}]*opacity: \.56/);
  assert.doesNotMatch(style, /hunter-(?:random-)?ghost-flicker/);
  assert.doesNotMatch(app, /hover-route-line/);
  assert.match(style, /\.hunter-preview-video\.hunter-facing-left\s*\{\s*transform:\s*scaleX\(-1\)/);
  assert.match(style, /\.hunter-preview-video\.hunter-video-outlined\s*\{\s*transform:\s*scale\(var\(--hunter-preview-scale, \.84\)\)/);
});

test("hunter forecast visibility is available in both hunter menus", () => {
  assert.match(markup, /id="hunterHoverPathMenu"/);
  assert.match(app, /`预示位置：\$\{state\.showHoverHunterPath \? "关闭" : "开启"\}`/);
  assert.match(app, /function updateHunterPathMenuLabels\(\)/);
  assert.match(app, /view hover-path \$\{state\.showHoverHunterPath \? "off" : "on"\}/);
});

test("random hunter forecasts leave time to see each position and reuse the ghost video", () => {
  assert.match(app, /const HOVER_PREVIEW_RANDOM_MS = 1800;/);
  assert.match(app, /randomMoveUnits = new Set\(commands[\s\S]*?command\.random === true/);
  assert.match(app, /state\.hoverPreviewAssumedPlayer === assumedPlayer && randomPreview/);
  assert.match(app, /data-preview-random="\$\{unit\.random \? "true" : "false"\}"/);
  assert.match(app, /marker\?\.setAttribute\("transform", `translate\(/);
  assert.match(app, /state\.activeHunterId === "b5"/);
});

test("manual hunter mode exposes a map-target movement action without a turn banner", () => {
  assert.doesNotMatch(markup, /轮到玩家移动/);
  assert.doesNotMatch(style, /\.turn-indicator/);
  assert.doesNotMatch(markup, /id="manualHunterMoveButton"/);
  assert.match(markup, /id="manualHunterAutoButton"/);
  assert.match(app, /function updateTurnIndicator\(\)/);
  assert.match(app, /直接点击地图选择目标，或按规则行动/);
  assert.match(app, /if \(state\.hunterMoveMode\) return moveHunterDirect\(nodeId, state\.hunterMoveUnitId, \{ consumeManualTurn: true \}\)/);
  const dispatch = app.match(/function dispatchNodeInteraction\(nodeId\) \{([\s\S]*?)\n\}/)?.[1] || "";
  assert.match(dispatch, /state\.hunterControlMode === "manual" && state\.manualHunterTurn === "hunter"\)\)\s*\{\s*return moveManualHunterToNode\(nodeId\);\s*\}/);
  assert.ok(dispatch.indexOf("if (state.areaSelectMode)") < dispatch.indexOf("state.manualHunterTurn === \"hunter\""));
  assert.ok(dispatch.indexOf("if (state.twistMode)") < dispatch.indexOf("state.manualHunterTurn === \"hunter\""));
  assert.ok(dispatch.indexOf("state.manualHunterTurn === \"hunter\"") < dispatch.indexOf("player move ${nodeId}"));
  assert.match(app, /state\.manualHunterTurn = "hunter";[\s\S]*?直接点击地图选择目标/);
  assert.match(app, /completeManualHunterTurn\(\)/);
  assert.match(app, /if \(event\.key === "Escape" && state\.hunterMoveMode\)/);
  assert.doesNotMatch(app, /manualHunterMoveButton.*beginManualHunterMoveSelection/);
  assert.match(app, /function automateManualHunterMove\(/);
  assert.match(app, /advanceHunter\(\{ force: false, manualAuto: true \}\)/);
});
