#!/usr/bin/env node
import { resolve } from "node:path";
import { processAsset } from "./process-asset-outline.mjs";

const root = resolve(import.meta.dirname, "..");
const source = resolve(root, "assets/operators/warfarin_holiday/relax.webm");
const output = resolve(root, "outputs/task236-warfarin/relax-268-uniform-8px-connected.webm");

await processAsset(source, output, {
  crf: 18,
  outlineMode: "uniform-distance",
  uniformDistanceAlphaThreshold: 16,
  uniformDistanceRadius: 8,
  preserveAlphaAbove: 0,
}).then((file) => console.log(file));
