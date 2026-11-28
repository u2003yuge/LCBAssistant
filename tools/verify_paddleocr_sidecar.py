"""Verify the frozen OCR sidecar with a real screenshot and pixel-only input."""
from __future__ import annotations

import base64
import json
import os
import subprocess
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def fail(message: str, process: subprocess.Popen | None = None) -> None:
    if process is not None and process.poll() is None:
        process.kill()
    raise SystemExit(message)


def main() -> None:
    if len(sys.argv) != 3:
        fail("usage: verify_paddleocr_sidecar.py BINARY SCREENSHOT")
    binary = Path(sys.argv[1]).resolve()
    screenshot = Path(sys.argv[2]).resolve()
    catalog = json.loads((ROOT / "config" / "map-constructions.json").read_text(encoding="utf-8"))
    node_config = json.loads((ROOT / "config" / "node-recognition.json").read_text(encoding="utf-8"))
    lexicon = sorted({item["displayName"] for item in node_config["templates"]
                      if item["semanticType"] != "empty"})
    request = {
        "requestId": 1,
        "imageDataUrl": base64.b64encode(screenshot.read_bytes()).decode("ascii"),
        "normalizeFrame": True,
        "recognizeConstruction": True,
        "autoNodeSemantics": True,
        "constructionCatalog": catalog["constructions"],
        "nodeLexicon": lexicon,
        "batchMaxWidth": 96,
        "regions": [],
    }
    process = subprocess.Popen(
        [str(binary)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        stderr=subprocess.PIPE, cwd=ROOT,
        env={**os.environ,
             "LCB_ASSET_ROOT": os.environ.get("LCB_ASSET_ROOT", str(ROOT / "assets"))})
    try:
        stdout_bytes, stderr_bytes = process.communicate(
            (json.dumps(request, ensure_ascii=False) + "\n").encode("utf-8"), timeout=45)
    except subprocess.TimeoutExpired:
        fail("frozen OCR sidecar timed out", process)
    stdout = stdout_bytes.decode("utf-8", errors="replace") if stdout_bytes else ""
    stderr = stderr_bytes.decode("utf-8", errors="replace") if stderr_bytes else ""
    if process.returncode != 0:
        fail(f"frozen OCR sidecar exited with {process.returncode}: {stderr[-2000:]}")
    lines = [line for line in stdout.splitlines() if line.strip()]
    if not lines:
        fail(f"frozen OCR sidecar returned no JSON: {stderr[-2000:]}")
    response = json.loads(lines[-1])
    node_results = [item for item in response.get("results", [])
                    if str(item.get("id", "")).startswith("node:")]
    accepted = [item for item in node_results if item.get("semantic", {}).get("accepted")]
    chinese = [item for item in node_results
               if any("\u3400" <= char <= "\u9fff" for char in str(item.get("text", "")))]
    checks = {
        "available": response.get("available") is True,
        "pipelineVersion": response.get("pipelineVersion") == "canny-maa-v126",
        "construction": response.get("autoConstructionId") == "3j",
        "nodeCount": len(node_results) == 31,
        "accepted": len(accepted) == 31,
        "chineseOutput": bool(chinese),
    }
    if not all(checks.values()):
        fail(f"frozen OCR sidecar result failed checks: {checks}; response={response}")
    print(json.dumps({
        "verified": True, "construction": response["autoConstructionId"],
        "nodeCount": len(node_results), "accepted": len(accepted),
        "elapsedMs": response.get("elapsedMs"), "provider": response.get("provider"),
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
