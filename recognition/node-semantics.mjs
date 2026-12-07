// A node's type drives rules, while its semantic type also drives presentation.
// Keep both in sync when replacing the contents of a fixed map slot.
export function applyNodeSemantics(node, { type, semanticType = type, displayName, assetKey, assetKeySource }) {
  const value = semanticType || type;
  const canonicalType = value === "portal" ? "door" : value === "battle" ? "battle_normal" : value;
  if (!canonicalType) return;
  node.type = type === "final" && canonicalType === "fate" ? "final" : canonicalType;
  node.semanticType = canonicalType;
  if (node.type === "empty") node.typeCode = 1;
  else if (node.type === "final") node.typeCode = 2;
  else if (node.type === "battle_boss") node.typeCode = 3;
  else delete node.typeCode;
  if (displayName) node.displayName = displayName;
  else delete node.displayName;
  if (assetKey) node.assetKey = assetKey;
  else delete node.assetKey;
  if (assetKey && assetKeySource) node.assetKeySource = assetKeySource;
  else delete node.assetKeySource;
}

export function fixedConstructionNodeObservation(observed, target) {
  const fixed = target?.fixedSemantic;
  if (!fixed) return observed;
  return {
    ...observed,
    ...fixed,
    semanticType: fixed.type,
    templateId: null,
    assetKeySource: "fixed-construction-rule",
    nativeSemantic: null,
    semanticRejected: false,
    recognitionConflict: null,
    evidence: "fixed-construction-rule",
    confidence: { level: "confirmed", value: 1, reason: "固定构造格位" },
  };
}
