import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const page = readFileSync("index.html", "utf8");
const app = readFileSync("app.js", "utf8");
const styles = readFileSync("styles.css", "utf8");

test("artifact decisions use the shared right-side card or the beast's persistent right panel", () => {
  assert.match(page, /id="artifactChoiceCard"/);
  assert.match(page, /id="artifactChoiceConfirmButton"/);
  assert.match(page, /id="artifactChoiceDeclineButton"/);
  assert.match(page, /id="manualHunterAutoButton"/);
  assert.match(app, /function openArtifactChoice\(/);
  assert.match(app, /kind: "mimic"/);
  assert.match(app, /artifactIds: MOVEMENT_ARTIFACTS\.map\(\(item\) => item\.id\), declineLabel: "未使用加工品"/);
  assert.match(app, /if \(playerActionCompleted && beginMimicHunterTurn\(\)\) return;/);
  assert.match(page, /id="beastArtifactControls"/);
  assert.match(page, /id="artifactOptionGrid"/);
  assert.doesNotMatch(page, /id="playerArtifactControls"/);
  assert.doesNotMatch(app, /kind: "fixed-artifact"/);
  assert.match(app, /kind: "hunter-demand"/);
  assert.match(app, /kind: "hunter-steal"/);
  assert.match(app, /function automateManualHunterMove\(/);
  assert.match(app, /advanceHunter\(\{ force: false, manualAuto: true \}\)/);
});

test("map allocates separate columns for the canvas and side rails", () => {
  assert.match(page, /class="map-canvas-layout"/);
  assert.match(page, /id="mapLeftRail"/);
  assert.match(page, /id="mapRightRail"/);
  assert.match(page, /id="hunterPrepActions"/);
  assert.match(page, /id="hunterInfoDock"/);
  assert.match(styles, /\.map-canvas-layout \{[^}]*grid-template-columns: [^;]+ minmax\(0, 1fr\) var\(--map-right-width\)/);
  assert.match(styles, /\.hunter-info-dock \{ position: relative/);
  assert.match(styles, /\.map-left-rail \{[^}]*border-right/);
  assert.match(styles, /\.map-right-rail \{[^}]*border-left/);
  assert.match(styles, /\.map-canvas-layout, \.map-left-rail \{ overflow: visible; \}/);
});

test("fixed item users equip their rule automatically; random users still choose in the side panel", () => {
  assert.match(app, /const fixedArtifactId = state\.activeHunterId === "a7" \? "m06"/);
  assert.match(app, /state\.activeHunterId === "b7" \? "m05"/);
  assert.match(app, /state\.activeHunterId === "c7" \? "m01"/);
  assert.match(app, /state\.activeHunterId === "jet" && nextHunterTurn % 3 === 0 \? "m08"/);
  assert.match(app, /function prepareBeastDraw\(/);
  assert.match(app, /if \(fixedArtifactId\) \{\s*state\.selectedHunterArtifact = fixedArtifactId;\s*state\.hunterMemory\.artifactTurnReady = true;/);
});

test("beast draws in advance and manual turns expose separate move choices", () => {
  assert.match(page, /id="beastArtifactManualMove"/);
  assert.match(page, /id="beastArtifactAutoMove"/);
  assert.match(page, /id="beastArtifactGrid"/);
  assert.match(app, /const result = rollBeastArtifact\(Math\.random\);\s*memory\.beastNextArtifact = result/);
  assert.match(app, /class="beast-artifact-bubble"/);
  assert.match(app, /function automateBeastManualMove\(\)[\s\S]*?advanceHunter\(\{ force: true, manualAuto: true \}\);/);
  assert.match(app, /const moveActions = \$\("#beastArtifactMoveActions"\);\s*moveActions\.hidden = !canChooseMove/);
  assert.match(app, /moveActions\.toggleAttribute\("data-hunter-input", canChooseMove && !busy && !state\.hunterMoveMode\)/);
});

test("fang's delivered artifacts render directly as independent icon buttons", () => {
  assert.match(page, /<fieldset[^>]*id="artifactOptionField"[\s\S]*?id="artifactOptionGrid"/);
  assert.doesNotMatch(page, /id="artifactChoiceInput"|id="artifactChoiceNames"/);
  assert.match(app, /function renderArtifactOptionButtons\(items\)[\s\S]*?createElement\("button"\)[\s\S]*?image\.src = artifactIconUrl\(item\.id\)/);
  assert.match(app, /function selectArtifactOption\(itemId\)[\s\S]*?pending\.selectedArtifactId = itemId/);
  assert.match(styles, /\.artifact-option-grid \{[^}]*grid-template-columns: repeat\(4, minmax\(0, 1fr\)\)/);
});

test("required artifact reports prompt the selection, usage field, and confirmation as appropriate", () => {
  assert.match(app, /\$\("#artifactOptionField"\)\.toggleAttribute\("data-hunter-input", Boolean\(pending\?\.items\.length && !item\)\)/);
  assert.match(app, /\$\("#artifactChoiceUsesField"\)\.toggleAttribute\("data-hunter-input", Boolean\(fangChoice && item\)\)/);
  assert.match(app, /confirm\.toggleAttribute\("data-hunter-input", Boolean\(pending && \(item \|\| !pending\.items\.length\)\)\)/);
  assert.match(app, /\$\("#artifactChoiceDeclineButton"\)\.toggleAttribute\("data-hunter-input", pending\?\.kind === "mimic" && !item\)/);
  assert.match(app, /panel\.querySelector\("\.artifact-choice-actions"\)\.toggleAttribute\("data-hunter-input", !disabled && !fullyManualControl\(\)\)/);
});
