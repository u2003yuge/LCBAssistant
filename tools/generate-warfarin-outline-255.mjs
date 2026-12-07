#!/usr/bin/env node
import { resolve } from "node:path";
import { processAsset } from "./process-asset-outline.mjs";

const root = resolve(import.meta.dirname, "..");
const source = resolve(root, "assets/operators/warfarin_holiday/relax.webm");
const output = resolve(root, "outputs/task236-warfarin/relax-255-closed-loop-current.webm");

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
  },
  // Keep the stable exterior contour, but derive the inner rim directly from
  // the current enclosed transparent region rather than carrying edge seeds.
  temporalMaskMode: "motion-gated-state",
  temporalStateOptions: {
    strongAlpha: 250,
    clearAlpha: 16,
    stableFrames: 2,
  },
  preservePersistentGaps: true,
  persistentGapOptions: {
    maximumAlpha: 16,
    minimumPresence: 3,
  },
  includeTransparentHoles: true,
  interiorHoleCloseGaps: false,
  // VP9 can leave a near-transparent fringe around a closed loop. Treat only
  // fully transparent pixels as cavity pixels so that fringe samples cannot
  // become a transient inner white ghost.
  interiorHoleAlphaMaximum: 0,
  interiorHoleUsePersistentMask: false,
  minimumInteriorHoleArea: 1,
  interiorHoleRadius: 8,
  interiorHoleOutlineMode: "region-boundary",
  interiorHoleDrawOptions: {
    closeRegionGaps: false,
    opaqueAlphaGuard: 250,
  },
  distanceOnly: true,
}).then((file) => console.log(file));
