const { app, BrowserWindow, desktopCapturer, globalShortcut, ipcMain, dialog, shell } = require("electron");
const { readHunterConfig } = require("./hunter-config.cjs");
const { mergeHunterRatesConfig } = require("./hunter-rates-config.cjs");
const { spawn } = require("node:child_process");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const MIME_TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".cjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".webm": "video/webm", ".wav": "audio/wav", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml" };
const CV_ALGORITHM = "MAA masked multi-scale template matching + ORB/BFMatcher(Hamming)/Lowe/RANSAC fallback";
const OCR_REQUEST_TIMEOUT_MS = 60000;
const WINDOW_SYNC_SHORTCUT = "Ctrl+Shift+F8";
const FEEDBACK_FORM_URL = "https://vcnbjpw1okol.feishu.cn/share/base/form/shrcnBER1RW0kFZ5g1DrF9Sdv0c";
let windowSyncShortcutOwner = null;
let server;
let cvMatcherProcess = null;
let bilibiliAbortController = null;
let bilibiliStarting = false;

function thumbnailDataUrl(image, quality = 85) {
  if (!image || (typeof image.isEmpty === "function" && image.isEmpty())) return "";
  // PNG screenshots are lossless but much larger than the OCR pipeline needs.
  // JPEG keeps the 1280x720 transport bounded and avoids a second large decode
  // in the renderer; retain a PNG fallback for older Electron implementations.
  try {
    const jpeg = image.toJPEG?.(quality);
    if (jpeg?.length) return `data:image/jpeg;base64,${jpeg.toString("base64")}`;
  } catch {
    // Fall through to the universally supported NativeImage method.
  }
  return image.toDataURL();
}
let cvMatcherBuffer = "";
let cvMatcherError = "";
let cvMatcherSequence = 0;
const cvMatcherPending = new Map();
let ocrProcess = null;
let ocrBuffer = "";
let ocrSequence = 0;
const ocrPending = new Map();
let ocrError = "";

function cvPaths() {
  const packagedRoot = path.join(process.resourcesPath, "cv");
  const devBinary = path.join(PROJECT_ROOT, "desktop", "bin", "lcb-orb-matcher.exe");
  const devOcrBinary = path.join(PROJECT_ROOT, "desktop", "bin", "lcb-paddleocr-recognizer", "lcb-paddleocr-recognizer.exe");
  const devOcrLegacyBinary = path.join(PROJECT_ROOT, "desktop", "bin", "lcb-paddleocr-recognizer.exe");
  return {
    binary: app.isPackaged ? path.join(packagedRoot, "lcb-orb-matcher.exe") : devBinary,
    // Development builds use the same on-disk OCR sidecar as packaged builds.
    // Falling back to an arbitrary `python` executable made the web/desktop
    // path silently lose its bundled ONNX runtime and added several seconds
    // (or failed outright when cv2 was not installed globally).
    ocrBinary: app.isPackaged
      ? path.join(packagedRoot, "lcb-paddleocr-recognizer", "lcb-paddleocr-recognizer.exe")
      : (fs.existsSync(devOcrBinary) ? devOcrBinary : devOcrLegacyBinary),
    assetRoot: app.isPackaged ? path.join(packagedRoot, "assets") : path.join(PROJECT_ROOT, "assets"),
    script: path.join(PROJECT_ROOT, "recognition", "native", "opencv_orb_matcher.py")
  };
}
function cvRuntimeStatus() {
  const paths = cvPaths();
  if (fs.existsSync(paths.binary)) return { available: true, engine: "opencv-hybrid", runtime: app.isPackaged ? "bundled-sidecar" : "bundled-sidecar-development", algorithm: CV_ALGORITHM };
  if (!app.isPackaged && fs.existsSync(paths.script)) return { available: false, engine: "canvas-fallback", runtime: "python-development", algorithm: CV_ALGORITHM, reason: "未构建受控 OpenCV sidecar；开发回退需要本机 Python 和 cv2。" };
  return { available: false, engine: "canvas-fallback", runtime: "unavailable", algorithm: CV_ALGORITHM, reason: "发布包缺少 OpenCV sidecar。" };
}

async function windowSources() {
  const sources = await desktopCapturer.getSources({ types: ["window", "screen"], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false });
  return sources
    .filter((source) => source.name && !source.name.includes("LCB Assistant"))
    .map((source) => ({ id: source.id, kind: source.id.startsWith("screen:") ? "screen" : "window", title: source.name }));
}

ipcMain.handle("lcb:set-display-source", async (_event, sourceId) => {
  if (typeof sourceId !== "string" || !/^(window|screen):/.test(sourceId)) {
    throw new Error("无效的窗口或屏幕来源。");
  }
  // Resolve the selected id against a real thumbnail only when the user asks
  // for a sync. A zero-size validation enumeration can invalidate source ids
  // on some Windows Electron builds and report a false connection failure.
  return { available: true, sourceId };
});

ipcMain.handle("lcb:windows", async () => windowSources());

function clearWindowSyncShortcut(contents) {
  if (windowSyncShortcutOwner !== contents) return;
  globalShortcut.unregister(WINDOW_SYNC_SHORTCUT);
  windowSyncShortcutOwner = null;
}

ipcMain.handle("lcb:set-window-monitoring", ({ sender }, monitoring) => {
  // Keep Chromium's background renderer throttled during long monitoring
  // sessions. The live capture stream remains available, while animations,
  // compositor work and media callbacks no longer run at foreground rates
  // when the assistant is behind another window.
  sender.setBackgroundThrottling(true);
  if (monitoring !== true) {
    clearWindowSyncShortcut(sender);
    return false;
  }
  if (windowSyncShortcutOwner) return windowSyncShortcutOwner === sender;
  const registered = globalShortcut.register(WINDOW_SYNC_SHORTCUT, () => {
    if (!sender.isDestroyed()) sender.send("lcb:window-sync-shortcut");
  });
  if (registered) windowSyncShortcutOwner = sender;
  return registered;
});

ipcMain.handle("lcb:hunter-rates", async () => {
  const defaultsPath = path.join(PROJECT_ROOT, "config", "hunter-rates.json");
  const userConfigPath = path.join(app.getPath("userData"), "config", "hunter-rates.json");
  fs.mkdirSync(path.dirname(userConfigPath), { recursive: true });
  const defaults = JSON.parse(fs.readFileSync(defaultsPath, "utf8"));
  if (!fs.existsSync(userConfigPath)) fs.writeFileSync(userConfigPath, JSON.stringify(defaults, null, 2) + "\n", "utf8");
  try {
    const stored = JSON.parse(fs.readFileSync(userConfigPath, "utf8"));
    // Floor membership is shipped with the season data; keep user rates and
    // disabled entries while migrating any older floor pools.
    const { config, migrated } = mergeHunterRatesConfig(stored, defaults);
    if (migrated) fs.writeFileSync(userConfigPath, JSON.stringify(config, null, 2) + "\n", "utf8");
    return { config, path: userConfigPath, ...(migrated ? { warning: "已将旧版楼层池更新为当前赛季目录配置，保留原概率设置。" } : {}) };
  } catch (error) {
    const backupPath = `${userConfigPath}.invalid-${Date.now()}`;
    try { fs.copyFileSync(userConfigPath, backupPath); } catch {}
    fs.copyFileSync(defaultsPath, userConfigPath);
    return { config: JSON.parse(fs.readFileSync(defaultsPath, "utf8")), path: userConfigPath, warning: `概率配置无法解析，已恢复默认值。备份：${backupPath}` };
  }
});
ipcMain.handle("lcb:hunter-config", async () => readHunterConfig({
  defaultsPath: path.join(app.isPackaged ? process.resourcesPath : PROJECT_ROOT, "config", "hunter.json"),
  configDirectory: path.join(app.getPath("userData"), "config")
}));
ipcMain.handle("lcb:capture-window", async (_event, sourceId) => {
  if (typeof sourceId !== "string" || !/^(window|screen):/.test(sourceId)) throw new Error("无效的窗口或屏幕来源。");
  const sourceType = sourceId.startsWith("screen:") ? "screen" : "window";
  let sourceFound = false;
  for (const size of [1280, 960, 640]) {
    const sources = await desktopCapturer.getSources({
      types: [sourceType], thumbnailSize: { width: size, height: Math.round(size * 9 / 16) }, fetchWindowIcons: false
    });
    const source = sources.find((item) => item.id === sourceId);
    if (!source) continue;
    sourceFound = true;
    if (source.thumbnail.isEmpty()) continue;
    const image = thumbnailDataUrl(source.thumbnail);
    if (!image) continue;
    const dimensions = source.thumbnail.getSize();
    return { sourceId: source.id, title: source.name, image, width: dimensions.width, height: dimensions.height, capturedAt: new Date().toISOString() };
  }
  if (!sourceFound) throw new Error("所选窗口已关闭或已更换，请刷新窗口列表后重试。");
  throw new Error("窗口暂时没有可用画面，请确认窗口未关闭或最小化后重试。");
});

ipcMain.handle("lcb:capture-recognize-window", async (_event, payload) => {
  const sourceId = payload?.sourceId;
  if (typeof sourceId !== "string" || !/^(window|screen):/.test(sourceId)) throw new Error("无效的窗口或屏幕来源。");
  const sourceType = sourceId.startsWith("screen:") ? "screen" : "window";
  const totalStarted = performance.now();
  const captureStarted = performance.now();
  const sources = await desktopCapturer.getSources({ types: [sourceType], thumbnailSize: { width: 1280, height: 720 }, fetchWindowIcons: false });
  const source = sources.find((item) => item.id === sourceId);
  if (!source || source.thumbnail.isEmpty()) throw new Error("窗口不可用或暂时无法截取。");
  const captureMs = performance.now() - captureStarted;
  const size = source.thumbnail.getSize();
  const encodeStarted = performance.now();
  const image = thumbnailDataUrl(source.thumbnail);
  const encodeMs = performance.now() - encodeStarted;
  // Fixed-grid ROIs are defined in normalized 1280x720 coordinates. If a
  // platform returns an aspect-preserving thumbnail of another size, leave
  // recognition to the renderer's existing crop/normalization path.
  let recognition = null;
  let recognizeMs = 0;
  if (size.width === 1280 && size.height === 720 && payload?.recognitionRequest) {
    const recognizeStarted = performance.now();
    const { imageDataUrl: _ignoredImage, requestId: _ignoredRequestId, ...request } = payload.recognitionRequest;
    recognition = await runOcr({ ...request, imageDataUrl: image, normalizeFrame: true });
    recognizeMs = performance.now() - recognizeStarted;
  }
  return {
    sourceId: source.id, title: source.name, image,
    width: size.width, height: size.height, capturedAt: new Date().toISOString(),
    recognition,
    directRecognition: Boolean(recognition),
    timings: {
      captureMs: Math.round(captureMs * 100) / 100,
      encodeMs: Math.round(encodeMs * 100) / 100,
      recognizeMs: Math.round(recognizeMs * 100) / 100,
      totalMs: Math.round((performance.now() - totalStarted) * 100) / 100
    }
  };
});

function safeNodeTemplatePath(relativePath) {
  if (typeof relativePath !== "string") return null;
  const normalized = relativePath.replaceAll("\\", "/");
  const allowedPrefixes = ["assets/nodes/node_color/", "assets/recognition/player/", "assets/recognition/maa/blackflow/"];
  if (!allowedPrefixes.some((prefix) => normalized.startsWith(prefix))) return null;
  const allowedRoot = path.resolve(cvPaths().assetRoot);
  const candidate = path.resolve(allowedRoot, normalized.replace(/^assets\//, ""));
  if (!candidate.startsWith(`${allowedRoot}${path.sep}`) || !/\.(png|webp|jpe?g)$/i.test(candidate) || !fs.existsSync(candidate)) return null;
  return candidate;
}

function stopOrbMatcher(reason = "OpenCV matcher stopped") {
  if (cvMatcherProcess && !cvMatcherProcess.killed) cvMatcherProcess.kill();
  cvMatcherProcess = null; cvMatcherBuffer = "";
  for (const pending of cvMatcherPending.values()) {
    clearTimeout(pending.timeout);
    pending.resolve({ available: false, engine: "canvas-fallback", algorithm: CV_ALGORITHM, elapsedMs: 0, templateMatchMs: 0, matches: [], reason });
  }
  cvMatcherPending.clear();
}

function ensureOcrProcess() {
  if (ocrProcess && !ocrProcess.killed) return ocrProcess;
  const script = path.join(PROJECT_ROOT, "recognition", "native", "paddleocr_recognizer.py");
  const paths = cvPaths();
  const liveCvEnv = { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8",
    LCB_CV_THREADS: process.env.LCB_CV_THREADS || "2",
    LCB_OCR_THREADS: process.env.LCB_OCR_THREADS || "4",
    LCB_OCR_LOW_MEMORY: process.env.LCB_OCR_LOW_MEMORY || "1" };
  const python = path.join(PROJECT_ROOT, "desktop", "bin", ".build", "venv", "Scripts", "python.exe");
  // In development prefer the project venv + live Python source so code edits
  // and benchmarks do not accidentally exercise a stale packaged executable.
  // A bundled worker remains the fallback on a machine without that venv.
  const packagedWorker = app.isPackaged && fs.existsSync(paths.ocrBinary);
  const sourceWorker = !app.isPackaged && fs.existsSync(script)
    && (fs.existsSync(python) || !fs.existsSync(paths.ocrBinary));
  if (!packagedWorker && !sourceWorker && !fs.existsSync(paths.ocrBinary)) return null;
  const useBinary = packagedWorker || !sourceWorker;
  const assetRoot = packagedWorker ? path.join(process.resourcesPath, "cv", "assets") : paths.assetRoot;
  const modelRoot = path.join(assetRoot, "recognition", "ocr", "maa");
  const env = useBinary ? { ...liveCvEnv, LCB_ASSET_ROOT: assetRoot,
    LCB_PADDLEOCR_DET: path.join(modelRoot, "det", "inference.onnx"),
    LCB_PADDLEOCR_REC: path.join(modelRoot, "rec", "inference.onnx"),
    LCB_PADDLEOCR_KEYS: path.join(modelRoot, "rec", "keys.txt") } : liveCvEnv;
  const workerOptions = { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, cwd: assetRoot, env };
  const child = useBinary
    ? spawn(paths.ocrBinary, [], workerOptions)
    : spawn(fs.existsSync(python) ? python : "python", [script], workerOptions);
  ocrProcess = child; ocrBuffer = ""; ocrError = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    if (ocrProcess !== child) return;
    ocrBuffer += chunk; let newline = ocrBuffer.indexOf("\n");
    while (newline >= 0) { const line = ocrBuffer.slice(0, newline).trim(); ocrBuffer = ocrBuffer.slice(newline + 1); if (line) { try { const result = JSON.parse(line); const pending = ocrPending.get(result.requestId); if (pending) { clearTimeout(pending.timeout); ocrPending.delete(result.requestId); pending.resolve(result); } } catch {} } newline = ocrBuffer.indexOf("\n"); }
  });
  child.stderr.on("data", (chunk) => {
    if (ocrProcess === child) ocrError = (ocrError + chunk.toString()).slice(-4000);
  });
  const workerError = (error) => {
    if (ocrProcess === child) stopOcrProcess(`原生 OCR 进程失败：${ocrError.trim() || error.message}`);
  };
  child.once("error", workerError);
  child.stdin.on("error", workerError);
  child.once("close", () => { if (ocrProcess === child) stopOcrProcess(ocrError.trim() || "OCR sidecar exited"); });
  return child;
}

function stopOcrProcess(reason = "OCR sidecar stopped") {
  const child = ocrProcess;
  ocrProcess = null; ocrBuffer = "";
  if (child && child !== process && !child.killed) {
    try { child.stdin?.end(); } catch {}
    try { child.kill(); } catch {}
  }
  for (const [requestId, pending] of ocrPending) {
    clearTimeout(pending.timeout);
    ocrPending.delete(requestId);
    pending.resolve({ available: false, results: [], reason });
  }
  ocrError = "";
}

function runOcr(request) {
  return new Promise((resolve) => {
    const child = ensureOcrProcess(); if (!child) { resolve({ available: false, results: [], reason: "缺少随程序发布的 PaddleOCR 侧车。" }); return; }
    const requestId = ++ocrSequence;
    const timeout = setTimeout(() => {
      // A wedged OCR worker can retain decoded tensors and queued JSON
      // payloads indefinitely. Tear down the worker so the next request gets
      // a clean process/session instead of accumulating behind the stall.
      stopOcrProcess(`PaddleOCR 在 ${OCR_REQUEST_TIMEOUT_MS / 1000} 秒内未返回结果。`);
    }, OCR_REQUEST_TIMEOUT_MS);
    ocrPending.set(requestId, { resolve, timeout });
    try { child.stdin.write(`${JSON.stringify({ ...request, requestId })}\n`); }
    catch (error) { clearTimeout(timeout); ocrPending.delete(requestId); stopOcrProcess(error.message); resolve({ available: false, results: [], reason: error.message }); }
  });
}

ipcMain.handle("lcb:ocr-recognize", async (_event, request) => runOcr(request));
ipcMain.handle("lcb:prepare-recognition", () => {
  // Overlap process startup with choosing a screenshot or a capture source.
  // ONNX sessions are still loaded lazily by the first recognition request.
  ensureOcrProcess();
});
ipcMain.handle("lcb:bilibili-danmaku-start", async (event, roomValue) => {
  const roomId = String(roomValue ?? "").trim();
  if (!/^\d{1,12}$/.test(roomId)) throw new Error("请输入有效的 B 站直播间号。");
  if (bilibiliAbortController || bilibiliStarting) throw new Error("弹幕连接正在运行。");
  bilibiliStarting = true;
  const controller = new AbortController();
  bilibiliAbortController = controller;
  const send = (payload) => {
    if (!event.sender.isDestroyed()) event.sender.send("lcb:bilibili-danmaku", payload);
  };
  send({ type: "status", status: `正在连接直播间 ${roomId}`, connected: false, roomId });
  (async () => {
    try {
      const { connectBilibiliLiveWs } = await import("isomorphic-danmaku");
      const { parseBilibiliDanmaku } = await import(require("node:url").pathToFileURL(path.join(PROJECT_ROOT, "hunters", "thread-control.mjs")).href);
      for await (const message of connectBilibiliLiveWs({ roomId: Number(roomId), abort: controller })) {
        if (controller.signal.aborted) break;
        if (message?.cmd === "__CONNECTED__") {
          send({ type: "status", status: `已连接直播间 ${roomId}`, connected: true, roomId });
          continue;
        }
        if (message?.cmd === "__ERROR__") continue;
        const danmaku = parseBilibiliDanmaku(message);
        if (danmaku) send({ type: "message", ...danmaku });
      }
    } catch (error) {
      if (!controller.signal.aborted) send({ type: "status", status: `弹幕连接失败：${error?.message || error}`, connected: false, roomId });
    } finally {
      if (bilibiliAbortController === controller) bilibiliAbortController = null;
      bilibiliStarting = false;
      if (!controller.signal.aborted) send({ type: "status", status: "弹幕连接已结束", connected: false, roomId });
    }
  })();
  bilibiliStarting = false;
  return { started: true, roomId };
});
ipcMain.handle("lcb:bilibili-danmaku-stop", () => {
  bilibiliAbortController?.abort();
  bilibiliAbortController = null;
  bilibiliStarting = false;
  return { stopped: true };
});
ipcMain.handle("lcb:release-recognition-workers", () => {
  stopOcrProcess("Monitoring stopped");
  stopOrbMatcher("Monitoring stopped");
  return { released: true };
});

function ensureOrbMatcher() {
  if (cvMatcherProcess && !cvMatcherProcess.killed) return cvMatcherProcess;
  const paths = cvPaths(); const useBinary = fs.existsSync(paths.binary);
  if (!useBinary && (app.isPackaged || !fs.existsSync(paths.script))) return null;
  const command = useBinary ? paths.binary : (process.platform === "win32" ? "py" : "python3");
  const commandArgs = useBinary ? [] : (process.platform === "win32" ? ["-3", paths.script] : [paths.script]);
  const processHandle = spawn(command, commandArgs, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  processHandle.lcbRuntime = useBinary ? (app.isPackaged ? "bundled-sidecar" : "bundled-sidecar-development") : "python-development";
  cvMatcherProcess = processHandle; cvMatcherError = "";
  processHandle.stdout.setEncoding("utf8");
  processHandle.stdout.on("data", (chunk) => {
    cvMatcherBuffer += chunk;
    let newline = cvMatcherBuffer.indexOf("\n");
    while (newline >= 0) {
      const line = cvMatcherBuffer.slice(0, newline).trim(); cvMatcherBuffer = cvMatcherBuffer.slice(newline + 1);
      if (line) {
        try {
          const result = JSON.parse(line); const pending = cvMatcherPending.get(result.requestId);
          if (pending) { clearTimeout(pending.timeout); cvMatcherPending.delete(result.requestId); pending.resolve({ ...result, runtime: processHandle.lcbRuntime, algorithm: CV_ALGORITHM }); }
        } catch { /* Ignore malformed diagnostic output and keep the process alive. */ }
      }
      newline = cvMatcherBuffer.indexOf("\n");
    }
  });
  processHandle.stderr.on("data", (chunk) => { cvMatcherError = (cvMatcherError + chunk.toString()).slice(-4000); });
  processHandle.once("error", (error) => stopOrbMatcher(`OpenCV matcher unavailable: ${error.message}`));
  processHandle.once("close", () => { if (cvMatcherProcess === processHandle) stopOrbMatcher(cvMatcherError.trim() || "OpenCV matcher exited"); });
  return processHandle;
}

function runOrbMatcher(request) {
  return new Promise((resolve) => {
    const processHandle = ensureOrbMatcher();
    if (!processHandle) { resolve({ ...cvRuntimeStatus(), elapsedMs: 0, templateMatchMs: 0, matches: [] }); return; }
    const requestId = ++cvMatcherSequence;
    // stopOrbMatcher() resolves every outstanding request.  Do not remove the
    // timed-out entry before calling it: doing so left this Promise pending
    // forever and kept the renderer's recognition.busy flag set after one
    // stalled OpenCV request.  A single hung sidecar must be recoverable.
    const timeout = setTimeout(() => { stopOrbMatcher("OpenCV matcher timed out"); }, 8000);
    cvMatcherPending.set(requestId, { resolve, timeout });
    try { processHandle.stdin.write(`${JSON.stringify({ ...request, requestId })}\n`); }
    catch (error) { clearTimeout(timeout); cvMatcherPending.delete(requestId); stopOrbMatcher(error.message); resolve({ available: false, engine: "canvas-fallback", algorithm: CV_ALGORITHM, elapsedMs: 0, templateMatchMs: 0, matches: [], reason: error.message }); }
  });
}

ipcMain.handle("lcb:match-node-templates", async (_event, request) => {
  const started = Date.now();
  if (!request || typeof request.imageDataUrl !== "string" || request.imageDataUrl.length > 12 * 1024 * 1024) return { ...cvRuntimeStatus(), elapsedMs: Date.now() - started, templateMatchMs: 0, matches: [], reason: "Invalid image payload" };
  const templates = Array.isArray(request.templates) ? request.templates.slice(0, 40).map((template) => ({ ...template, absolutePath: safeNodeTemplatePath(template.path) })).filter((template) => template.absolutePath) : [];
  const candidates = Array.isArray(request.candidates) ? request.candidates.slice(0, 40).filter((candidate) => candidate && typeof candidate.id === "string" && candidate.roi && Number.isFinite(candidate.roi.x) && Number.isFinite(candidate.roi.y) && Number.isFinite(candidate.roi.width) && Number.isFinite(candidate.roi.height)) : [];
  if (!templates.length || !candidates.length) return { ...cvRuntimeStatus(), available: false, engine: "canvas-fallback", elapsedMs: Date.now() - started, templateMatchMs: 0, matches: [], reason: "No valid node templates or ROIs" };
  const result = await runOrbMatcher({ imageDataUrl: request.imageDataUrl, templates, candidates, maxFeatures: 800, playerOnly: Boolean(request.playerOnly), threshold: Number.isFinite(request.threshold) ? request.threshold : undefined });
  return { ...result, elapsedMs: Number(result.elapsedMs || Date.now() - started), templateMatchMs: Number(result.templateMatchMs || 0) };
});
ipcMain.handle("lcb:cv-runtime-status", () => cvRuntimeStatus());

const selectedAssetPaths = new Set();
const selectedAssetDirectories = new Set();
ipcMain.handle("lcb:choose-asset-files", async () => {
  const result = await dialog.showOpenDialog({ properties: ["openFile", "multiSelections"], filters: [{ name: "动画与图片", extensions: ["webm", "png", "webp", "jpg", "jpeg"] }] });
  if (result.canceled) return [];
  result.filePaths.forEach((file) => selectedAssetPaths.add(path.resolve(file)));
  return result.filePaths;
});
ipcMain.handle("lcb:choose-asset-directory", async () => {
  const result = await dialog.showOpenDialog({ properties: ["openDirectory", "createDirectory"] });
  if (result.canceled) return null;
  const selected = path.resolve(result.filePaths[0]); selectedAssetDirectories.add(selected); return selected;
});
const { userAssetStore, readJson, writeJson } = require("./user-assets.cjs");
const assetsForUser = () => userAssetStore(app.getPath("userData"), path.join(PROJECT_ROOT, "config", "assets.json"));
const shortcutFile = () => path.join(app.getPath("userData"), "shortcuts.json");
ipcMain.on("lcb:save-slot", (event, operation, edition, slot, record, expectedRevision) => {
  try {
    const address = server?.address();
    if (!address || new URL(event.senderFrame.url).origin !== `http://127.0.0.1:${address.port}`
      || !["full", "demo"].includes(edition) || !Number.isInteger(slot) || slot < 1 || slot > 3) {
      throw new Error("无效的存档请求。");
    }
    const file = path.join(app.getPath("userData"), "saves", edition, `slot-${slot}.json`);
    const existing = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
    if (operation === "read") {
      event.returnValue = { ok: true, value: existing };
      return;
    }
    if (operation !== "write" || (record !== null && (typeof record !== "string" || record.length > 8 * 1024 * 1024))) {
      throw new Error("无效的存档内容。");
    }
    let revision = null;
    try { revision = JSON.parse(existing)?.revision ?? null; }
    catch (error) { if (record !== null) throw error; }
    if (revision !== expectedRevision) throw new Error("该存档已在其他窗口更新，请重新载入。");
    if (record === null) fs.rmSync(file, { force: true });
    else writeJson(file, JSON.parse(record));
    event.returnValue = { ok: true };
  } catch (error) {
    event.returnValue = { ok: false, message: error.message };
  }
});
ipcMain.handle("lcb:get-shortcuts", () => readJson(shortcutFile(), null));
ipcMain.handle("lcb:set-shortcuts", (_event, keys) => {
  if (!keys || Object.keys(keys).length > 32 || !Object.entries(keys).every(([k,v]) => /^[a-z]+$/.test(k) && typeof v === "string" && v.length <= 32)) throw Error("无效快捷键设置。");
  writeJson(shortcutFile(), keys);
});
ipcMain.handle("lcb:process-assets", async (_event, request = {}) => {
  const files = Array.isArray(request.files) ? request.files : [];
  if (files.length > 1000) throw new Error("单次最多处理 1000 个文件，请分成几批导入。");
  if (!files.length) throw new Error("未选择素材文件。");
  const { pathToFileURL } = require("node:url");
  if (app.isPackaged) process.env.FFMPEG_PATH ||= path.join(process.resourcesPath, "ffmpeg.exe");
  const processor = await import(pathToFileURL(path.join(PROJECT_ROOT, "tools", "process-asset-outline.mjs")).href);
  const mode = request.mode === "import" ? "import" : "outline";
  const collection = request.collection === "hunters" ? "enemies" : "operators";
  const sourcePaths = files.map((file) => path.resolve(String(file)));
  if (sourcePaths.some((file) => !selectedAssetPaths.has(file))) throw new Error("素材列表已过期，请重新通过文件选择器选择。");
  if (sourcePaths.some((file) => !fs.existsSync(file))) throw new Error("所选素材已移动或删除，请重新选择。");
  if (mode !== "import") {
    const requestedDirectory = request.outputDirectory ? path.resolve(request.outputDirectory) : null;
    if (requestedDirectory && !selectedAssetDirectories.has(requestedDirectory)) throw new Error("输出目录未通过目录选择器确认。");
    const destinationRoot = requestedDirectory || path.dirname(sourcePaths[0]);
    const outputs = [];
    for (const source of sourcePaths) {
      const extension = path.extname(source);
      const target = path.join(destinationRoot, `${path.basename(source, extension)}_outlined_stable${extension.toLowerCase() === ".webm" ? ".webm" : ".png"}`);
      await processor.processAsset(source, target, { profile: "sprite-import", radius: request.radius }); outputs.push(target);
    }
    return { mode, outputs, importedIds: [], classified: [], replaced: 0, added: 0, manifestUpdated: false };
  }
  const store = assetsForUser();
  const manifest = store.manifest();
  const entities = manifest[collection];
  const { animationImportName, classifyOperatorAnimation, isRandomOperatorAnimation, planAnimationImports } =
    await import(pathToFileURL(path.join(PROJECT_ROOT, "ui", "animation-import.mjs")).href);
  const { planned, rejected } = planAnimationImports(sourcePaths, (source) => collection === "operators"
    ? classifyOperatorAnimation(source, manifest)
    : { id: processor.normalizeAssetId(request.assetId || "imported_asset"), characterName: request.displayName || request.assetId || "imported_asset", skinName: "默认", ...animationImportName(source) });
  if (!planned.length) throw new Error(rejected.join("；"));
  for (const item of planned) {
    item.existing = Boolean(entities[item.id]?.animations?.[item.key]);
    item.randomIdle = collection === "operators" && isRandomOperatorAnimation(item.key);
  }
  const outputs = await store.commit(collection, planned, (source, target) =>
    processor.processAsset(source, target, { profile: "sprite-import", radius: request.radius }));
  return { mode, outputs, importedId: planned[0].id, importedIds: [...new Set(planned.map((item) => item.id))], classified: planned.map(({ id, characterName, skinName, key }) => ({ id, characterName, skinName, key })), rejected, replaced: planned.filter((item) => item.existing).length, added: planned.filter((item) => !item.existing).length, manifestUpdated: true };
});

function startLocalServer() {
  server = http.createServer((request, response) => {
    const requestPath = decodeURIComponent((request.url || "/").split("?")[0]);
    const relativePath = requestPath === "/" ? "index.html" : requestPath.replace(/^\/+/, "");
    if (relativePath === "config/assets.json") {
      try {
        const data = JSON.stringify(assetsForUser().manifest());
        response.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        response.end(data);
      } catch { response.writeHead(500); response.end("Cannot read asset manifest"); }
      return;
    }
    const imported = relativePath.startsWith("assets/user-imports/") && assetsForUser().mediaPath(relativePath);
    const candidate = imported || path.resolve(PROJECT_ROOT, relativePath);
    if (!imported && candidate !== PROJECT_ROOT && !candidate.startsWith(`${PROJECT_ROOT}${path.sep}`)) { response.writeHead(403); response.end("Forbidden"); return; }
    fs.stat(candidate, (error, stat) => {
      if (error || !stat.isFile()) { response.writeHead(404); response.end("Not found"); return; }
      const extension = path.extname(candidate).toLowerCase();
      const contentType = MIME_TYPES[extension] || "application/octet-stream";
      const cacheControl = [".webm", ".png", ".jpg", ".jpeg", ".webp", ".svg", ".woff", ".woff2"].includes(extension)
        ? "public, max-age=31536000, immutable"
        : "no-store";
      const range = request.headers.range;
      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range);
        if (match) {
          const size = stat.size;
          const start = match[1] ? Math.min(Number(match[1]), size - 1) : 0;
          const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
          if (start <= end) {
            response.writeHead(206, { "Content-Type": contentType, "Cache-Control": cacheControl, "Accept-Ranges": "bytes", "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": end - start + 1 });
            fs.createReadStream(candidate, { start, end }).pipe(response);
            return;
          }
        }
      }
      response.writeHead(200, { "Content-Type": contentType, "Cache-Control": cacheControl, "Accept-Ranges": "bytes", "Content-Length": stat.size });
      fs.createReadStream(candidate).pipe(response);
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

async function createWindow() {
  const port = await startLocalServer();
  const window = new BrowserWindow({
    width: 1440, height: 900, minWidth: 960, minHeight: 640, backgroundColor: "#05070b",
    icon: path.join(PROJECT_ROOT, "assets", "ui", "lcb-icon.png"),
    webPreferences: { contextIsolation: true, sandbox: true, preload: path.join(__dirname, "preload.cjs") },
  });
  const contents = window.webContents;
  contents.setWindowOpenHandler(({ url }) => {
    if (url === FEEDBACK_FORM_URL) {
      shell.openExternal(url).catch(error => console.warn("Could not open the feedback form", error));
    }
    return { action: "deny" };
  });
  contents.on("destroyed", () => clearWindowSyncShortcut(contents));
  contents.on("render-process-gone", () => clearWindowSyncShortcut(contents));
  contents.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
    if (!isMainFrame || isSameDocument) return;
    clearWindowSyncShortcut(contents);
    contents.setBackgroundThrottling(true);
  });
  // OCR is started on the first recognition request. Keeping the ONNX worker
  // alive before monitoring begins made an idle application retain the full
  // model/runtime allocation even when recognition was never used.
  await window.loadURL(`http://127.0.0.1:${port}/`);
}

app.whenReady().then(createWindow);
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
app.on("before-quit", () => { bilibiliAbortController?.abort(); stopOrbMatcher("Application closing"); stopOcrProcess("Application closing"); if (server) server.close(); });
