import assert from "node:assert/strict";
import test from "node:test";
import {
  FULL_RECOGNITION_PIPELINE_VERSION,
  buildFastFrameProbeRequest,
  buildFullRecognitionRequest,
  selectActionPointOcr
} from "../recognition/full-recognition-profile.mjs";

test("fast frame probe payload omits map catalogs and defers skipped-frame memory retention", () => {
  const request = buildFastFrameProbeRequest({
    imageDataUrl: "data:image/webp;base64,frame",
    selectedWindow: "window:game",
    frameCacheKey: "monitor:1:4"
  });
  assert.equal(request.fastFrameProbe, true);
  assert.equal(request.staticCacheKey, "window:game");
  assert.equal(request.frameCacheKey, "monitor:1:4");
  assert.equal(request.deferDecodedFrameCache, true);
  assert.equal("constructionCatalog" in request, false);
  assert.equal("playerTemplates" in request, false);
  assert.equal("nodeLexicon" in request, false);
});

test("full recognition profile keeps every optimized native stage enabled", () => {
  const request = buildFullRecognitionRequest({
    imageDataUrl: "data:image/png;base64,test",
    monitored: true,
    sourceScale: .5,
    selectedWindow: "game",
    constructions: [{ id: "3j" }],
    nodeLexicon: ["作战"],
    playerTemplates: [{ assetKey: "playerCurrentMarker" }]
  });

  assert.equal(request.pipelineVersion, FULL_RECOGNITION_PIPELINE_VERSION);
  assert.equal(request.recognizeConstruction, true);
  assert.equal(request.autoNodeSemantics, true);
  assert.equal(request.recognizeBosses, true);
  assert.equal(request.recognizeNodeMarkers, true);
  assert.equal(request.autoPlayerGrid, true);
  assert.equal(request.normalizeFrame, false);
  assert.equal(request.reuseStaticRecognition, true);
  assert.equal(request.staticCacheKey, "window:game");
  assert.equal(request.nodeIconSourceScale, .5);
  assert.deepEqual(request.constructionCatalog, [{ id: "3j" }]);
  assert.deepEqual(request.nodeLexicon, ["作战"]);
  assert.equal(request.regions[0].id, "actionPoints");
  assert.equal(request.regions[0].digitOnly, true);
});

test("full recognition profile does not share mutable action ROIs", () => {
  const first = buildFullRecognitionRequest();
  first.regions[0].roi.x = 0;
  const second = buildFullRecognitionRequest();
  assert.equal(second.regions[0].roi.x, 1152);
});

test("action point OCR chooses the clearer read across both HUD regions", () => {
  const base = { id: "actionPoints", text: "6", confidence: .86 };
  const shifted = { id: "actionPointsShifted", text: "3", confidence: .995 };
  assert.equal(selectActionPointOcr([base, shifted]), shifted);
  assert.equal(selectActionPointOcr([base, { ...shifted, confidence: .25 }]), base);
  assert.equal(selectActionPointOcr([{ ...base, text: "3级" }]), null);
});
