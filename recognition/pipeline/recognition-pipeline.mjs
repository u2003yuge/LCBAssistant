/**
 * Replaceable BlackFlow recognition pipeline.
 *
 * Runtime stages receive pixels and configuration only.  They must not inspect
 * source filenames, annotation files, local history, or browser storage.
 * Independent stages may run in parallel; a later fusion stage consumes their
 * evidence and applies explicit confidence gates.
 */

export const RECOGNITION_ALGORITHM = Object.freeze({
  geometry: "finite-construction grid registration + edge/link consistency",
  specialNodes: "normalized cross-correlation template score atlas",
  ordinaryNodes: "ROI OCR + Chinese whitelist + Levenshtein margin",
  player: "cursor_tip/current-marker template + nearest registered grid node",
  actionPoints: "dedicated HUD ROI OCR with digit whitelist",
  auxiliary: "ORB + BFMatcher(Hamming) + Lowe ratio + RANSAC findHomography + normalized cross-correlation",
  parallelism: "independent evidence stages and ROI batches"
});

export class RecognitionStage {
  constructor(id, recognize) {
    if (!id || typeof recognize !== "function") throw new TypeError("RecognitionStage requires id and recognize()");
    this.id = id;
    this.recognize = recognize;
  }
}

export class FrameRecognizer {
  constructor({ stages = [], fuse = null } = {}) {
    this.stages = stages.map((stage) => stage instanceof RecognitionStage ? stage : new RecognitionStage(stage.id, stage.recognize));
    this.fuse = typeof fuse === "function" ? fuse : ((evidence) => evidence);
  }

  async recognize(frame, context = {}) {
    const started = performance.now();
    const settled = await Promise.all(this.stages.map(async (stage) => {
      const stageStarted = performance.now();
      try {
        const value = await stage.recognize(frame, context);
        return { id: stage.id, ok: true, value, elapsedMs: performance.now() - stageStarted };
      } catch (error) {
        return { id: stage.id, ok: false, value: null, error: String(error?.message || error), elapsedMs: performance.now() - stageStarted };
      }
    }));
    const evidence = Object.fromEntries(settled.map((item) => [item.id, item.value]));
    const result = await this.fuse(evidence, context);
    return {
      ...result,
      diagnostics: {
        ...(result?.diagnostics || {}),
        algorithm: RECOGNITION_ALGORITHM,
        stages: settled.map(({ id, ok, elapsedMs, error }) => ({ id, ok, elapsedMs: Math.round(elapsedMs * 100) / 100, error: error || "" })),
        totalMs: Math.round((performance.now() - started) * 100) / 100
      }
    };
  }
}

export function createBlackFlowPipeline({ geometry, specialNodes, ordinaryNodes, player, actionPoints, fuse } = {}) {
  return new FrameRecognizer({
    stages: [
      ["geometry", geometry], ["specialNodes", specialNodes], ["ordinaryNodes", ordinaryNodes],
      ["player", player], ["actionPoints", actionPoints]
    ].filter(([, recognize]) => typeof recognize === "function").map(([id, recognize]) => new RecognitionStage(id, recognize)),
    fuse
  });
}

export function describeRecognitionPipeline() {
  return {
    version: 1,
    runtimeDataOnly: true,
    forbiddenInputs: ["source filename", "annotation markdown", "recognition memory database", "browser localStorage"],
    algorithm: RECOGNITION_ALGORITHM
  };
}
