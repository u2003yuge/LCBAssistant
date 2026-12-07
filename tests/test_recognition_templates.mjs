import assert from "node:assert/strict";
import test from "node:test";
import floorConfig from "../config/floor-recognition.json" with { type: "json" };
import nodeConfig from "../config/node-recognition.json" with { type: "json" };
import assets from "../config/assets.json" with { type: "json" };
import artifacts from "../config/artifact-recognition.json" with { type: "json" };
import { matchFloorTitle } from "../recognition/floor-matcher.mjs";
import { classifyHue, matchNodeName, fuseNodeEvidence } from "../recognition/node-matcher.mjs";
import { recognizeNodeLabel } from "../recognition/ocr-adapter.mjs";
import { FLOOR_THREE_BOSS_ASSETS, bossAssetForFloor, resolveNodeAssetKey } from "../recognition/node-asset-policy.mjs";

test("floor matcher recognizes Chinese, Roman, and wonderland titles", () => {
  assert.equal(matchFloorTitle("III · 血色空脉", floorConfig).value, 3);
  assert.equal(matchFloorTitle("第六层", floorConfig).value, 6);
  assert.equal(matchFloorTitle("误入奇境内 / 未萌生的摇篮", floorConfig).value, 0);
  assert.equal(matchFloorTitle("未知标题", floorConfig).value, null);
});

test("node matcher resolves Chinese aliases and configured hue semantics", () => {
  assert.equal(matchNodeName("紧急作战", nodeConfig).semanticType, "battle_elite");
  assert.equal(matchNodeName("险路恶敌", nodeConfig).semanticType, "battle_boss");
  assert.equal(matchNodeName("曲折密道", nodeConfig).semanticType, "portal");
  assert.equal(matchNodeName("曲折密道", nodeConfig).assetKey, "door");
  assert.equal(matchNodeName("应急助力", nodeConfig).assetKey, "employ");
  assert.equal(classifyHue(200, nodeConfig).value, "incident");
  assert.equal(classifyHue(10, nodeConfig).value, "emergency");
});

test("floor-specific boss and corrected special node assets are stable", () => {
  assert.ok(FLOOR_THREE_BOSS_ASSETS.includes(bossAssetForFloor(3, "f3-r4-c5")));
  assert.equal(bossAssetForFloor(5, "f5-r5-c3"), "battleBossCadejo");
  assert.equal(bossAssetForFloor(6, "f6-r3-c4"), "battleBossShchmr");
  assert.equal(resolveNodeAssetKey({ type: "portal" }, 3), "door");
  assert.equal(resolveNodeAssetKey({ type: "emergency_aid" }, 3), "employ");
  assert.equal(resolveNodeAssetKey({ type: "battle", typeCode: 3, id: "f3-r4-c5" }, 3), bossAssetForFloor(3, "f3-r4-c5"));
  assert.equal(resolveNodeAssetKey({ type: "battle_boss", assetKey: "battleMidBossShsgzd", assetKeySource: "cv-template" }, 3), "battleMidBossShsgzd");
});

test("duel and exit-path OCR labels retain distinct display types and assets", () => {
  for (const [label, type, asset] of [["狭路相逢", "duel", "duel"], ["险路小径", "exit_path", "evacuate"]]) {
    const result = matchNodeName(label, nodeConfig);
    assert.equal(result.displayName, label);
    assert.equal(result.semanticType, type);
    assert.equal(result.assetKey, asset);
    assert.equal(resolveNodeAssetKey({ type }, 3), asset);
    assert.ok(assets.nodes[asset]);
  }
  assert.equal(matchNodeName("险路尽头", nodeConfig).semanticType, "final");
  assert.equal(matchNodeName("险路恶敌", nodeConfig).semanticType, "battle_boss");
});

test("node matcher recognizes both configured unknown BlackFlow nodes", () => {
  assert.equal(matchNodeName("未知的凶戾").semanticType, "unknown_fierce");
  assert.equal(matchNodeName("未知的诡秘").semanticType, "unknown_occult");
  const result = matchNodeName("未收录节点名称");
  assert.equal(result.semanticType, "unknown");
  assert.equal(result.displayName, "未收录节点名称");
  assert.equal(result.assetKey, "unknown");
  assert.equal(result.confidence.level, "candidate");
});

test("node evidence fusion prefers strong OCR over a conflicting weak colour guess", () => {
  const ocr = matchNodeName("未知的凶戾");
  const icon = { ...classifyHue(200), semanticType: "event", displayName: "不期而遇", confidence: { level: "candidate", value: .45 } };
  const fused = fuseNodeEvidence({ ocr, icon });
  assert.equal(fused.semanticType, "unknown_fierce");
  assert.equal(fused.conflict, true);
  assert.equal(fused.evidence, "ocr-over-icon");
});

test("node evidence fusion keeps the higher-confidence side on ordinary conflicts", () => {
  const fused = fuseNodeEvidence({
    ocr: { semanticType: "event", confidence: { level: "candidate", value: .74 } },
    icon: { semanticType: "shop", confidence: { level: "candidate", value: .88 } }
  });
  assert.equal(fused.semanticType, "shop");
  assert.equal(fused.evidence, "icon-over-ocr");
});

test("strict OCR and icon conflicts are rejected instead of silently choosing a label", () => {
  const ocr = matchNodeName("未知的凶戾");
  const icon = { semanticType: "unknown_occult", displayName: "未知的诡秘", confidence: { level: "confirmed", value: .91 } };
  const fused = fuseNodeEvidence({ ocr, icon, rejectOnConflict: true });
  assert.equal(fused.semanticType, "unknown");
  assert.equal(fused.rejected, true);
  assert.equal(fused.conflict, true);
});

test("movement artifact manifest maps all 16 M templates and preserves walking default", () => {
  assert.equal(artifacts.default.number, 0);
  assert.equal(artifacts.templates.length, 16);
  assert.equal(artifacts.templates.find((item) => item.number === 6).displayName, "试作外骨骼");
  assert.ok(artifacts.templates.every((item) => item.path.startsWith("recognition/parts/rogue_6_scrap_M_")));
  assert.equal(artifacts.templates.find((item) => item.number === 13).displayName, "紧急逃生座椅");
  assert.equal(artifacts.templates.find((item) => item.number === 16).convertsNodeTo, "shop");
});

test("node OCR adapter supports per-node source text and native adapter regions", () => {
  const source = { nodeTexts: { "n-1": "安全的角落" } };
  assert.equal(recognizeNodeLabel(source, { node: { id: "n-1" } }).text, "安全的角落");
  const calls = [];
  const result = recognizeNodeLabel({}, { node: { id: "n-2" }, region: { x: 10, y: 20, width: 80, height: 30 }, ocrAdapter: { recognize(input) { calls.push(input); return { text: "作战", box: { x: 10, y: 20 } }; } } });
  assert.equal(result.text, "作战");
  assert.deepEqual(calls[0].region, { kind: "node-label", x: 10, y: 20, width: 80, height: 30 });
});

test("floor backgrounds point to rogue_6_map assets", () => {
  for (let floor = 1; floor <= 6; floor += 1) assert.equal(assets.backgrounds.floor[String(floor)].path, `backgrounds/background/rogue_6_map_${floor}.png`);
  assert.equal(assets.backgrounds.special["wonderland-inner"].path, "backgrounds/background/rogue_6_map_0.png");
  assert.equal(assets.backgrounds.treehole.path, "backgrounds/background/rogue_6_map_0.png");
});
