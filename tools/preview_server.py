"""Local web application server with the same native CV contract as Electron."""

from __future__ import annotations

import functools
import http.server
import json
import os
import signal
import subprocess
import threading
from pathlib import Path
from urllib.parse import urlsplit


PROJECT_ROOT = Path(__file__).resolve().parents[1]
MAX_BODY_BYTES = 12 * 1024 * 1024
CV_ALGORITHM = "MAA masked multi-scale template matching + ORB/BFMatcher(Hamming)/Lowe/RANSAC fallback"
ALLOWED_TEMPLATE_ROOTS = (
    PROJECT_ROOT / "assets" / "nodes" / "node_color",
    PROJECT_ROOT / "assets" / "recognition" / "player",
    PROJECT_ROOT / "assets" / "recognition" / "maa" / "blackflow",
)


def python_runtime() -> Path | str:
    bundled = PROJECT_ROOT / "desktop" / "bin" / ".build" / "venv" / "Scripts" / "python.exe"
    return bundled if bundled.exists() else "python"


def safe_template_path(value: object) -> str | None:
    if not isinstance(value, str) or not value.lower().endswith((".png", ".jpg", ".jpeg", ".webp")):
        return None
    normalized = value.replace("\\", "/")
    candidate = (PROJECT_ROOT / normalized).resolve()
    if not candidate.is_file():
        return None
    return str(candidate) if any(root.resolve() in candidate.parents for root in ALLOWED_TEMPLATE_ROOTS) else None


class JsonLineSidecar:
    def __init__(self, script: Path, name: str, binary: Path | None = None, prefer_source: bool = False):
        self.script = script
        self.name = name
        self.binary = binary
        self.prefer_source = prefer_source
        self.process: subprocess.Popen | None = None
        self.lock = threading.Lock()
        self.sequence = 0
        self.stderr_tail = ""
        self.idle_timer: threading.Timer | None = None

    def available(self) -> bool:
        return bool(self.binary and self.binary.is_file()) or self.script.is_file()

    def warmup(self) -> None:
        """Start model loading while the browser UI is still booting."""
        if not self.available():
            return
        with self.lock:
            self._start()

    def _start(self) -> subprocess.Popen:
        if self.process and self.process.poll() is None:
            return self.process
        env = {**os.environ, "PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8",
               "LCB_CV_THREADS": os.environ.get("LCB_CV_THREADS", "2"),
               "LCB_OCR_THREADS": os.environ.get("LCB_OCR_THREADS", "4"),
               "LCB_OCR_LOW_MEMORY": os.environ.get("LCB_OCR_LOW_MEMORY", "1")}
        python = python_runtime()
        source_available = self.script.is_file() and Path(python).is_file()
        binary = (self.binary if self.binary and self.binary.is_file()
                  and not (self.prefer_source and source_available) else None)
        if binary:
            command = [str(binary)]
            env.update({
                "LCB_ASSET_ROOT": str(PROJECT_ROOT / "assets"),
                "LCB_PADDLEOCR_DET": str(PROJECT_ROOT / "assets" / "recognition" / "ocr" / "maa" / "det" / "inference.onnx"),
                "LCB_PADDLEOCR_REC": str(PROJECT_ROOT / "assets" / "recognition" / "ocr" / "maa" / "rec" / "inference.onnx"),
                "LCB_PADDLEOCR_KEYS": str(PROJECT_ROOT / "assets" / "recognition" / "ocr" / "maa" / "rec" / "keys.txt"),
            })
        else:
            command = [str(python), str(self.script)]
        self.process = subprocess.Popen(
            command, cwd=str(PROJECT_ROOT), env=env,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, encoding="utf-8", bufsize=1,
            creationflags=(subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0))
        # Always drain stderr.  A long-running OCR process can otherwise fill
        # the pipe buffer and block before it emits its next JSON response.
        def drain_stderr(stream):
            try:
                for line in iter(stream.readline, ""):
                    if line:
                        self.stderr_tail = (self.stderr_tail + line)[-4000:]
            finally:
                stream.close()
        threading.Thread(target=drain_stderr, args=(self.process.stderr,), daemon=True,
                         name=f"lcb-{self.name}-stderr").start()
        return self.process

    def request(self, payload: dict) -> dict:
        with self.lock:
            if self.idle_timer:
                self.idle_timer.cancel()
                self.idle_timer = None
            process = self._start()
            self.sequence += 1
            request_id = f"web-{self.name}-{self.sequence}"
            try:
                process.stdin.write(json.dumps({**payload, "requestId": request_id}, ensure_ascii=False) + "\n")
                process.stdin.flush()
                line = process.stdout.readline()
                if not line:
                    raise RuntimeError(self.stderr_tail.strip() or f"{self.name} sidecar exited")
                result = json.loads(line)
                timer = threading.Timer(60.0, self._stop_if_idle, args=(process,))
                timer.daemon = True
                self.idle_timer = timer
                timer.start()
                return result
            except Exception:
                self.stop()
                raise

    def _stop_if_idle(self, expected: subprocess.Popen) -> None:
        with self.lock:
            if self.process is expected:
                self.stop()

    def stop(self) -> None:
        if self.idle_timer:
            self.idle_timer.cancel()
            self.idle_timer = None
        process, self.process = self.process, None
        if not process:
            return
        try:
            if process.stdin:
                process.stdin.close()
        except (BrokenPipeError, OSError):
            pass
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=1.5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=1.5)
        self.stderr_tail = ""


OCR = JsonLineSidecar(
    PROJECT_ROOT / "recognition" / "native" / "paddleocr_recognizer.py", "ocr",
    PROJECT_ROOT / "desktop" / "bin" / "lcb-paddleocr-recognizer" / "lcb-paddleocr-recognizer.exe",
    prefer_source=True)
TEMPLATES = JsonLineSidecar(
    PROJECT_ROOT / "recognition" / "native" / "opencv_orb_matcher.py", "templates",
    PROJECT_ROOT / "desktop" / "bin" / "lcb-orb-matcher.exe")


class PreviewServer(http.server.ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True


class PreviewHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def send_json(self, status: int, payload: dict) -> None:
        encoded = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)

    def read_json(self) -> dict:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError as error:
            raise ValueError("invalid content length") from error
        if length <= 0 or length > MAX_BODY_BYTES:
            raise ValueError("invalid request size")
        payload = json.loads(self.rfile.read(length).decode("utf-8"))
        if not isinstance(payload, dict):
            raise ValueError("JSON object required")
        return payload

    def do_GET(self):
        if urlsplit(self.path).path == "/api/recognition/status":
            available = OCR.available()
            self.send_json(200, {"available": available, "engine": "maa-paddleocr-det-rec",
                "runtime": "local-web-sidecar" if available else "unavailable",
                "algorithm": "Canny fixed-grid + MAA PaddleOCR + alpha-aware icon/player templates",
                "templateMatcherAvailable": TEMPLATES.available(),
                "reason": "" if available else "本机识别侧车不可用。"})
            return
        super().do_GET()

    def do_POST(self):
        path = urlsplit(self.path).path
        if path == "/api/recognition/release":
            OCR.stop(); TEMPLATES.stop()
            self.send_json(200, {"released": True})
            return
        if path not in {"/api/recognition/ocr", "/api/recognition/templates"}:
            self.send_json(404, {"available": False, "reason": "unknown endpoint"})
            return
        try:
            payload = self.read_json()
            image = payload.get("imageDataUrl")
            reuse_decoded_frame = (path.endswith("/ocr") and bool(payload.get("reuseDecodedFrame"))
                                   and bool(payload.get("frameCacheKey")))
            # A live fast probe that requested full recognition can leave its
            # decoded frame in the OCR sidecar and send only ``frameCacheKey``
            # for the authoritative request. Stable probe frames are not kept.
            # Do not reject that valid no-payload form merely because
            # ``imageDataUrl`` is absent; validate the image only when the
            # request is not explicitly asking to reuse the decoded frame.
            if (not reuse_decoded_frame and
                    (not isinstance(image, str) or not image.startswith("data:image/"))):
                raise ValueError("invalid image payload")
            if path.endswith("/templates"):
                templates = []
                for item in list(payload.get("templates") or [])[:40]:
                    if not isinstance(item, dict):
                        continue
                    absolute = safe_template_path(item.get("path"))
                    if absolute:
                        templates.append({**item, "absolutePath": absolute})
                candidates = [item for item in list(payload.get("candidates") or [])[:48]
                              if isinstance(item, dict) and isinstance(item.get("id"), str)
                              and isinstance(item.get("roi"), dict)]
                if not templates or not candidates:
                    self.send_json(200, {"available": False, "engine": "canvas-fallback",
                        "algorithm": CV_ALGORITHM, "matches": [], "elapsedMs": 0,
                        "templateMatchMs": 0, "reason": "No valid node templates or ROIs"})
                    return
                result = TEMPLATES.request({**payload, "templates": templates, "candidates": candidates})
                result.update(runtime="local-web-sidecar", algorithm=result.get("algorithm") or CV_ALGORITHM)
            else:
                result = OCR.request(payload)
                result["runtime"] = "local-web-sidecar"
            self.send_json(200, result)
        except (ValueError, json.JSONDecodeError) as error:
            self.send_json(400, {"available": False, "results": [], "matches": [], "reason": str(error)})
        except Exception as error:
            self.send_json(503, {"available": False, "results": [], "matches": [], "reason": str(error)})


def main() -> None:
    handler = functools.partial(PreviewHandler, directory=str(PROJECT_ROOT))
    server = PreviewServer(("127.0.0.1", 4173), handler)

    def stop(*_):
        OCR.stop(); TEMPLATES.stop()
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGINT, stop)
    signal.signal(signal.SIGTERM, stop)
    # Load OCR on demand. An idle preview should not retain the complete ONNX
    # runtime before the user starts recognition or monitoring.
    print("LCB Assistant web app: http://127.0.0.1:4173/", flush=True)
    try:
        server.serve_forever()
    finally:
        OCR.stop(); TEMPLATES.stop(); server.server_close()


if __name__ == "__main__":
    main()
