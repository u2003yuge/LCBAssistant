import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { requiresConstructionTransition } from "../map-layer-layout.mjs";

const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
const markup = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const styles = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
const tipsConfigUrl = new URL("../config/floor-transition-tips.json", import.meta.url);

test("floor transition composes individual artwork layers next to the destination and tip", () => {
  const stageIndex = markup.indexOf("id=\"mapStage\"");
  const transitionIndex = markup.indexOf("id=\"mapTransition\"");
  const sidebarIndex = markup.indexOf("id=\"debugSidebar\"");
  assert.ok(stageIndex >= 0 && stageIndex < transitionIndex && transitionIndex < sidebarIndex);
  const artwork = markup.slice(transitionIndex, markup.indexOf('class="map-transition-content"', transitionIndex));
  const layers = [...artwork.matchAll(/src="assets\/ui\/([a-z-]+\.webp)"/g)].map((match) => match[1]);
  assert.deepEqual(layers, [
    "floor-transition-glints.webp",
    "floor-transition-linework.webp",
    "floor-transition-particles.webp",
    "floor-transition-birds-west.webp",
    "floor-transition-birds-east.webp",
    "kv-branches.webp",
    "floor-transition-portrait.webp",
    "floor-transition-ribbons.webp",
    "floor-transition-profile.webp",
    "floor-transition-ring.webp",
    "floor-transition-lines.webp",
    "floor-transition-figure.webp",
  ]);
  const content = markup.slice(transitionIndex + artwork.length, sidebarIndex);
  assert.match(content, /id="mapTransitionLogo"[^>]*src="assets\/ui\/floor-transition-title\.webp" alt="老缠杯"/);
  assert.match(content, /src="assets\/ui\/floor-transition-subtitle\.webp" alt="黑流树海 · 追猎赛季"/);
  assert.match(content, /id="mapTransitionFloorNumber"[\s\S]*id="mapTransitionConstruction"[\s\S]*id="mapTransitionFloor"[\s\S]*id="mapTransitionTip" aria-live="polite"/);
  for (const layer of [...layers, "floor-transition-title.webp", "floor-transition-subtitle.webp"]) {
    assert.ok(existsSync(new URL(`../assets/ui/${layer}`, import.meta.url)), layer);
  }
});

test("app state exists before boot mutates it and floor transitions never intercept map clicks", () => {
  const stateDeclaration = app.indexOf("const state = {");
  const stateMutation = app.indexOf("Object.assign(state.recognition");
  assert.ok(stateDeclaration >= 0 && stateDeclaration < stateMutation);
  assert.match(styles, /\.map-transition\.is-active \{[^}]*pointer-events: none/);
});

test("auxiliary map runtimes and construction memories are initialized before the first draw", () => {
  const runtimeDefaults = app.indexOf("state.sideRuntimeByMap = Object.create(null)");
  const firstDraw = app.indexOf('$("#saveMenu").showModal()');
  assert.ok(runtimeDefaults >= 0 && runtimeDefaults < firstDraw);
  assert.match(app, /state\.sideConstructionIdByFloor \|\|= \{\}/);
  assert.match(app, /state\.treeholeConstructionIdByFloor \|\|= \{\}/);
});

test("floor transition runs when changing floor or returning from the treehole", () => {
  assert.match(app, /if \(requiresConstructionTransition\(state\.floor, map\.floor, state\.activeMapLayer\)\) showFloorTransition\(map\);/);
  assert.match(app, /function selectFloor\(floor\)[\s\S]*?if \(Number\(state\.floor\) === floor\) return true;[\s\S]*?floorSessionMemory\.get\(floor\)[\s\S]*?selectConstruction\(construction\)/);
  assert.equal(requiresConstructionTransition(5, 6, "main"), true);
  assert.equal(requiresConstructionTransition(5, 5, "main"), false);
  assert.equal(requiresConstructionTransition(5, 5, "treehole"), true);
});

test("changing the Ember construction redraws the scene", () => {
  assert.match(app, /if \(next === previous\) \{\s*populateConstructionPicker\(\);\s*svg\.dataset\.lcbStaticRenderKey = "";\s*drawMap\(\);\s*return;\s*\}/);
  assert.match(app, /\$\("#sideConstructionSelect"\)\?\.addEventListener\("change",[\s\S]*?setMapLayer\(state\.activeMapLayer, \{ transition: false \}\)/);
  assert.doesNotMatch(markup, /treeholeConstructionSelect|data-map-layer="treehole"/);
});

test("side and treehole nodes share the main-map presentation without a marked treehole start", () => {
  assert.match(app, /function auxiliaryNodeMarkup[\s\S]*?class="map-node \$\{layerClass\} \$\{node\.type\}/);
  assert.match(app, /class="node-hit" cx="\$\{point\.x\}" cy="\$\{point\.y\}"/);
  assert.match(app, /class="\$\{className\}"[^>]* x="\$\{point\.x\}" y="\$\{point\.y \+ labelOffset\}"/);
  assert.match(app, /const labelOffset = size \* \(intrusive \? \.25 : \.37\)/);
  assert.doesNotMatch(app, /treehole-start-ring|side-node-asset|treehole-node-asset|side-node-label|treehole-node-label/);
  assert.match(styles, /\.map-node:hover \.node-asset, \.map-node:focus \.node-asset/);
  assert.match(styles, /\.map-stage\s*\{[^}]*aspect-ratio: 900 \/ 510/);
  assert.doesNotMatch(styles, /\.map-stage\.has-auxiliary-map/);
  assert.match(app, /function mapGridLayout\(map\)[\s\S]*?createMapGridLayout\(map\)/);
  assert.match(app, /function sharedBackgroundLayout\(mainMap = currentConstruction\(\), sideMap = currentSideConstruction\(\)\)[\s\S]*?sideVerticalOffset: runtime\?\.verticalOffset/);
  assert.match(markup, /id="mapViewport"[\s\S]*?id="mapSvg"[\s\S]*?id="counterMineLayer"[\s\S]*?id="counterAimLayer"/);
  assert.match(app, /for \(const layer of \[svg, counterMineLayer, counterAimLayer\]\)[\s\S]*?layer\.setAttribute\("viewBox", viewBox\)/);
});

test("the active app keeps play and recognition on the main map and Ember", () => {
  assert.match(app, /const next = layer === "ember" \? "ember" : "main"/);
  assert.doesNotMatch(app, /setMapLayer\("treehole"\)|fetch\(TREEHOLE_CONSTRUCTIONS_URL/);
  assert.match(app, /analyzeBlackFlowImage\(image, \{ \.\.\.recognitionOptions, mapLayer: "main" \}\)/);
  assert.match(app, /if \(canWaitAtCurrentNode\(target\)\) return waitAtCurrentNode\(recognizedActionPoints\)/);
});

test("each floor transition chooses a non-repeating random rule tip and then dismisses itself", () => {
  assert.match(app, /config\/floor-transition-tips\.json/);
  assert.match(app, /Math\.floor\(Math\.random\(\) \* tips\.length\)/);
  assert.match(app, /lastFloorTransitionTipIndex/);
  assert.match(app, /overlay\.hidden = true/);
  assert.match(app, /const FLOOR_TRANSITION_DURATION_MS = 3250/);
  assert.match(app, /const FLOOR_TRANSITION_FADE_MS = 480/);
  assert.match(app, /const FLOOR_TRANSITION_HOLD_MS = FLOOR_TRANSITION_DURATION_MS - FLOOR_TRANSITION_FADE_MS/);
  assert.match(app, /function showFloorTransition\(map\)[\s\S]*?overlay\.hidden = true;[\s\S]*?\}, FLOOR_TRANSITION_FADE_MS\);\s*\}, FLOOR_TRANSITION_HOLD_MS\);/);
  assert.match(styles, /\.map-transition\.is-leaving \{[^}]*transition: opacity \.48s ease/);
  assert.match(styles, /\.map-transition\.is-active/);
  assert.match(markup, /class="map-transition-progress" aria-hidden="true"/);
  assert.match(styles, /\.map-transition\.is-active \.map-transition-progress::before \{[^}]*var\(--floor-transition-duration\)/);
  assert.ok(app.includes('overlay.style.setProperty("--floor-transition-duration", '));
  assert.match(styles, /@container floor-transition \(max-width: 600px\) \{[\s\S]*?\.map-transition-content/);
  assert.ok(existsSync(tipsConfigUrl));
  const tipList = JSON.parse(readFileSync(tipsConfigUrl, "utf8")).tips;
  assert.ok(Array.isArray(tipList) && tipList.length > 0);
  assert.ok(tipList.every((tip) => typeof tip === "string" && tip.trim()));
});

test("floor transition respects reduced-motion preferences", () => {
  assert.match(styles, /@media \(prefers-reduced-motion: reduce\) \{[^]*?\.map-transition:is\(\.is-active, \.is-leaving\) \{ transition: none; \}[^]*?\.map-transition\.is-active \.map-transition-content/);
});

test("switching floors restores the construction and hunter session with a fresh player start", () => {
  assert.match(app, /state\.floorSessionMemory = new Map\(\)/);
  assert.match(app, /localStorage\.getItem\(FLOOR_SESSION_MEMORY_KEY\)/);
  assert.match(app, /function cloneFloorSession[\s\S]*?liveHunter: cloneLiveHunterSnapshot\(\)[\s\S]*?ap: state\.ap[\s\S]*?mapEffects: state\.mapEffects/);
  assert.match(app, /function persistFloorSessionMemory\(\)[\s\S]*?localStorage\.setItem\(\`\$\{FLOOR_SESSION_MEMORY_KEY\}\.\$\{activeSave\.slot\}\`/);
  const restore = app.slice(app.indexOf("function restoreFloorSession("), app.indexOf("function prepareHunterFloor("));
  assert.match(restore, /restoreLiveHunterSnapshot\(snapshot\.liveHunter, map, \{ sameConstruction: true \}\)[\s\S]*?state\.ap =/);
  assert.match(restore, /nodeMap\(map\)\.has\(snapshot\.player\)\) state\.player = snapshot\.player/);
  assert.match(app, /function selectConstruction[\s\S]*?const playerSlot = map\.start[\s\S]*?state\.player = playerSlot/);
  assert.match(app, /state\.floorSessionMemory\.set\(Number\(leaving\.floor\), snapshot\)/);
  assert.match(app, /const construction = item\.constructions\.includes\(remembered\?\.constructionId\) \? remembered\.constructionId : item\.constructions\[0\]/);
});

test("reset all floors is available from the top menu and blank-map context menu", () => {
  assert.match(markup, /id="resetAllFloorsButton"[^>]*>重置全部楼层/);
  assert.match(app, /addAction\("重置全部楼层…", \(\) => executeMapCommand\("reset all"/);
  assert.match(app, /\$\("#resetAllFloorsButton"\)\?\.addEventListener\("click", \(\) => executeMapCommand\("reset all"/);
  assert.match(app, /function resetAllFloorSessions[\s\S]*?window\.confirm\([\s\S]*?commandDefaults[\s\S]*?floorSessionMemory\.clear\(\)[\s\S]*?selectConstruction\(firstConstruction, false\)/);
  assert.match(app, /name: "reset"[\s\S]*?usage: "reset \[all\]"/);
});
