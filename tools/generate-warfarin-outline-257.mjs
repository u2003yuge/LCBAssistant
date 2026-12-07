#!/usr/bin/env node
import { resolve } from "node:path";
import { processAsset } from "./process-asset-outline.mjs";

const root = resolve(import.meta.dirname, "..");
const source = resolve(root, "assets/operators/warfarin_holiday/relax.webm");
const output = resolve(root, "outputs/task236-warfarin/relax-257-hollow-contour-ring.webm");

await processAsset(source, output, {
  radius: 8,
  crf: 18,
  alphaCutoff: 225,
  alphaCutoffMode: "outside-black-contour",
  seedMode: "outer-contour-boundary",
  outerContourAlphaThreshold: 250,
  darkContourOptions: {
    darkAlpha: 96,
    darkLuma: 112,
    closeGaps: true,
    includeOpaqueBarrier: true,
    darkBoundaryOnly: true,
    hollowDarkContour: true,
    hollowDarkContourRadius: 5,
    hollowDarkContourMinimumTransparent: 12,
    hollowDarkContourAlphaMaximum: 225,
  },
  temporalMaskMode: "motion-gated-state",
  temporalStateOptions: { strongAlpha: 250, clearAlpha: 16, stableFrames: 2 },
  preservePersistentGaps: true,
  persistentGapOptions: { maximumAlpha: 16, minimumPresence: 3 },
  includeTransparentHoles: true,
  // Alpha <= 225 is the project's lossy-WebM transparency ceiling. Since the
  // region must be enclosed by the repaired contour barrier, this also catches
  // near-transparent pixels inside a real hollow without accepting exterior haze.
  interiorHoleAlphaMaximum: 225,
  interiorHoleUsePersistentMask: false,
  minimumInteriorHoleArea: 1,
  interiorHoleCloseGaps: false,
  interiorHoleTemporalMode: "motion-gated-median",
  interiorHoleTemporalOptions: {
    backgroundThreshold: 225,
    foregroundThreshold: 250,
    motionRadius: 3,
    maxMotionPixels: 8,
    minimumPresence: 3,
  },
  interiorHoleRadius: 8,
  interiorHoleDrawOptions: { closeRegionGaps: false, opaqueAlphaGuard: 250 },
  distanceOnly: true,
}).then((file) => console.log(file));
