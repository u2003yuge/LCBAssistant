"""Train/evaluate the node-marker models from reviewed proxy annotations.

Images are decoded and features are built before annotation values are used as
targets. Splits are by opaque record id so frames from one screenshot cannot
leak across folds. This tool is offline only; runtime recognition never opens
this dataset or its annotations.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import statistics
import sys
import time

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognition.native.node_marker_recognizer import extract_patch, feature_vector  # noqa: E402


def pitch(nodes):
    points = np.asarray([[n["pixel_anchor"]["x"], n["pixel_anchor"]["y"]]
                         for n in nodes if n.get("pixel_anchor")], np.float32)
    distances = np.sqrt(((points[:, None] - points[None]) ** 2).sum(2))
    distances[distances < 10] = np.inf
    return float(np.median(np.min(distances, axis=1)))


def svm(class_weights=None, c=.25):
    model = cv2.ml.SVM_create()
    model.setType(cv2.ml.SVM_C_SVC)
    model.setKernel(cv2.ml.SVM_LINEAR)
    model.setC(c)
    if class_weights is not None:
        model.setClassWeights(np.asarray(class_weights, np.float32).reshape(-1, 1))
    return model


def load_samples(bundle):
    manifest = json.loads((bundle / "dataset-manifest.json").read_text(encoding="utf-8"))
    images = {row["recordId"]: bundle / row["image"] for row in manifest["records"]
              if row.get("dataset") == "reviewed-931" and row["recordId"] != "D0098"}
    annotations = {}
    with (bundle / "annotations/reviewed/annotations.jsonl").open(encoding="utf-8") as handle:
        for line in handle:
            if line.strip():
                row = json.loads(line)
                annotations[row["record_id"]] = row
    samples = []
    for record_id, image_path in images.items():
        annotation = annotations[record_id]
        image = cv2.imdecode(np.fromfile(image_path, np.uint8), cv2.IMREAD_COLOR)
        node_pitch = pitch(annotation["nodes"])
        frame_features = []
        for node in annotation["nodes"]:
            anchor = node.get("pixel_anchor")
            if not anchor:
                continue
            patch, _ = extract_patch(image, (anchor["x"], anchor["y"]), node_pitch)
            feature = feature_vector(patch)
            if feature is not None:
                frame_features.append((node, feature))
        # Labels enter only after all frame pixels have been transformed.
        for node, feature in frame_features:
            marker = (node.get("marker_id") or {}).get("candidate")
            label = 0 if not marker else (1 if marker.endswith("01") else 2)
            samples.append((record_id, feature, label))
    return samples


def presence_score(model, features, labels):
    _, raw = model.predict(features, flags=cv2.ml.STAT_MODEL_RAW_OUTPUT)
    _, prediction = model.predict(features)
    positives = prediction.reshape(-1) == 1
    return np.where(positives, np.abs(raw.reshape(-1)), -np.abs(raw.reshape(-1)))


def counts(truth, predicted):
    tp = int(np.sum((truth == 1) & predicted)); fp = int(np.sum((truth == 0) & predicted))
    fn = int(np.sum((truth == 1) & ~predicted)); tn = int(np.sum((truth == 0) & ~predicted))
    return {"tp": tp, "fp": fp, "fn": fn, "tn": tn,
            "precision": tp / max(1, tp + fp), "recall": tp / max(1, tp + fn),
            "f1": 2 * tp / max(1, 2 * tp + fp + fn)}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("bundle", type=Path)
    parser.add_argument("--output", type=Path, default=ROOT.parent / "outputs/task126-node-marker-training.json")
    args = parser.parse_args()
    started = time.perf_counter()
    samples = load_samples(args.bundle)
    records = [row[0] for row in samples]
    features = np.asarray([row[1] for row in samples], np.float32)
    labels = np.asarray([row[2] for row in samples], np.int32)
    folds = np.asarray([int(hashlib.sha256(value.encode()).hexdigest()[:8], 16) % 5 for value in records])
    reports = []
    for fold in range(5):
        train, test = folds != fold, folds == fold
        binary = (labels > 0).astype(np.int32)
        model = svm([1, 12])
        model.train(features[train], cv2.ml.ROW_SAMPLE, binary[train])
        train_scores = presence_score(model, features[train], binary[train])
        candidates = np.quantile(train_scores, np.linspace(.88, .995, 200))
        threshold = max(candidates, key=lambda value: counts(binary[train], train_scores >= value)["f1"])
        report = counts(binary[test], presence_score(model, features[test], binary[test]) >= threshold)
        identity_train, identity_test = train & (labels > 0), test & (labels > 0)
        identity = svm([1, 5], 1.)
        identity.train(features[identity_train], cv2.ml.ROW_SAMPLE, labels[identity_train])
        _, identity_prediction = identity.predict(features[identity_test])
        report.update({"fold": fold, "threshold": float(threshold),
                       "identityAccuracyOnTruePositives": float(np.mean(identity_prediction.reshape(-1) == labels[identity_test])),
                       "identityCases": int(np.sum(identity_test))})
        reports.append(report)
    output_dir = ROOT / "assets/recognition/node_markers"
    output_dir.mkdir(parents=True, exist_ok=True)
    final_presence = svm([1, 12])
    final_presence.train(features, cv2.ml.ROW_SAMPLE, (labels > 0).astype(np.int32))
    final_presence.save(str(output_dir / "presence_svm.xml"))
    final_identity = svm([1, 5], 1.)
    final_identity.train(features[labels > 0], cv2.ml.ROW_SAMPLE, labels[labels > 0])
    final_identity.save(str(output_dir / "identity_01_02_svm.xml"))
    result = {"scope": "reviewed-931 proxy annotations", "sampleCount": len(samples),
              "positiveCount": int(np.sum(labels > 0)), "negativeCount": int(np.sum(labels == 0)),
              "classCounts": {str(key): int(np.sum(labels == key)) for key in (0, 1, 2)},
              "split": "five folds by sha256(opaque record id) mod 5", "folds": reports,
              "meanPresenceF1": statistics.mean(row["f1"] for row in reports),
              "meanPresencePrecision": statistics.mean(row["precision"] for row in reports),
              "meanPresenceRecall": statistics.mean(row["recall"] for row in reports),
              "meanIdentityAccuracyOnTruePositives": statistics.mean(row["identityAccuracyOnTruePositives"] for row in reports),
              "elapsedMs": round((time.perf_counter() - started) * 1000, 2),
              "limitations": ["reviewed-931 marker labels are proxy/review-candidate labels, not frozen seven-class human gold",
                              "reviewed-931 contains only classes 01 and 02",
                              "supplied class 02 and 03 PNG files are byte-identical"]}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
