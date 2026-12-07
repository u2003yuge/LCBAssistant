import assert from "node:assert/strict";
import test from "node:test";
import { FrameRecognizer, RecognitionStage, describeRecognitionPipeline } from "../recognition/pipeline/recognition-pipeline.mjs";

test("replaceable recognition stages run independently and expose timings", async () => {
  const order = [];
  const recognizer = new FrameRecognizer({
    stages: [
      new RecognitionStage("geometry", async () => { order.push("geometry"); return { constructionId: "3j" }; }),
      new RecognitionStage("actionPoints", async () => { order.push("actionPoints"); return { value: 7 }; })
    ],
    fuse: (evidence) => ({ map: evidence.geometry, actionPoints: evidence.actionPoints })
  });
  const result = await recognizer.recognize(new Uint8Array([1]));
  assert.deepEqual(result.map, { constructionId: "3j" });
  assert.equal(result.actionPoints.value, 7);
  assert.equal(result.diagnostics.stages.length, 2);
  assert.deepEqual(order.sort(), ["actionPoints", "geometry"]);
});

test("pipeline contract explicitly forbids sample memory inputs", () => {
  const description = describeRecognitionPipeline();
  assert.equal(description.runtimeDataOnly, true);
  assert.ok(description.forbiddenInputs.includes("annotation markdown"));
  assert.ok(description.algorithm.auxiliary.includes("RANSAC"));
});
