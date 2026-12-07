#!/usr/bin/env node
import { resolve } from "node:path";
import { processAsset } from "./process-asset-outline.mjs";

const root = resolve(import.meta.dirname, "..");
const source = resolve(root, "assets/operators/warfarin_holiday/relax.webm");
const output = resolve(root, "outputs/task236-warfarin/relax-266-centroid-euclidean.webm");

await processAsset(source, output, {
  crf: 18,
  alphaCutoff: 225,
  alphaCutoffMode: "outside-black-contour",
  outlineMode: "centroid-scaled",
  centroidScale: 1.045,
  centroidDilationRadius: 4,
  centroidSmoothRadius: 1,
  opaqueAlphaGuard: 250,
}).then((file) => console.log(file));
