import { readdirSync, readFileSync, statSync } from "node:fs";
import { resolve, join, parse } from "node:path";
import { parseAnnotation } from "../recognition/evaluation/blind-evaluator.mjs";

// Test-side inventory only. Runtime recognizers never receive these names or
// annotation contents; this command prepares the complete evaluation set.
const root = resolve(process.argv[2] || "../示例");
const entries = readdirSync(root).filter((name) => /\.(png|jpe?g|webp)$/i.test(name)).sort();
const cases = entries.map((name, index) => {
  const stem = parse(name).name;
  const annotationPath = [".md", ".markdown"].map((ext) => join(root, `${stem}${ext}`)).find((path) => { try { return statSync(path).isFile(); } catch { return false; } });
  const annotation = annotationPath ? parseAnnotation(readFileSync(annotationPath, "utf8")) : null;
  return { opaqueId: `blind-${index + 1}`, image: name, hasAnnotation: Boolean(annotation), annotationRows: annotation?.rows.length || 0, expectedNodes: annotation?.nodeCount || null, expectedPlayer: annotation?.playerNode || null };
});
const annotated = cases.filter((item) => item.hasAnnotation);
console.log(JSON.stringify({ root, totalImages: cases.length, annotatedImages: annotated.length, unannotatedImages: cases.length - annotated.length, cases }, null, 2));
