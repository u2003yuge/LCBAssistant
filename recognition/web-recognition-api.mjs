const WEB_SOURCE_ID = "browser:display-capture";

function unavailable(reason) {
  return { available: false, engine: "canvas-fallback", runtime: "browser-static",
    algorithm: "Browser fallback", reason };
}

async function jsonRequest(fetchImpl, path, payload, timeoutMs = 15000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(path, {
      method: payload === undefined ? "GET" : "POST",
      headers: payload === undefined ? undefined : { "Content-Type": "application/json" },
      body: payload === undefined ? undefined : JSON.stringify(payload),
      signal: controller.signal
    });
    if (!response.ok) {
      const failure = await response.json().catch(() => null);
      throw new Error(failure?.reason || (response.status === 404 || response.status === 501
        ? "当前网页由静态服务提供。请用 npm run preview 启动完整识别服务。"
        : `本地识别服务返回 ${response.status}`));
    }
    return await response.json();
  } finally { clearTimeout(timeout); }
}

/** Browser bridge for the same contract exposed by Electron's preload. */
export function createWebRecognitionApi({
  fetchImpl = globalThis.fetch?.bind(globalThis),
  mediaDevices = globalThis.navigator?.mediaDevices,
  documentRef = globalThis.document,
  desktopSourceSelector = null
} = {}) {
  let stream = null;
  let video = null;
  let activeSourceId = null;
  let captureGeneration = 0;
  // Reuse one normalized capture surface. Creating a 1280x720 canvas and
  // backing pixel buffer for every monitor tick causes avoidable GC churn.
  let captureCanvas = null;
  let captureContext = null;

  async function serverRequest(path, payload, timeoutMs) {
    if (!fetchImpl) return unavailable("当前浏览器没有 Fetch API。");
    try { return await jsonRequest(fetchImpl, path, payload, timeoutMs); }
    catch (error) { return unavailable(error.name === "AbortError" ? "本地识别服务响应超时。" : error.message); }
  }

  function stopCapture() {
    captureGeneration += 1;
    for (const track of stream?.getTracks?.() || []) track.stop();
    stream = null;
    if (video) { video.pause?.(); video.srcObject = null; video.removeAttribute?.("src"); video.load?.(); video.remove?.(); }
    activeSourceId = null;
    // Release the backing store when capture stops, while retaining no DOM
    // references. During capture the same canvas/context are reused per frame
    // to avoid allocating a 1280x720 surface on every tick.
    if (captureCanvas) { captureCanvas.width = 1; captureCanvas.height = 1; }
    captureCanvas = null; captureContext = null;
    video = null;
  }

  async function startCapture(sourceId, { onEnded } = {}) {
    if (stream?.active && video?.readyState >= 2 && activeSourceId === sourceId) return;
    stopCapture();
    const generation = captureGeneration;
    let incoming;
    if (desktopSourceSelector) {
      const selected = await desktopSourceSelector(sourceId);
      if (generation !== captureGeneration) throw new Error("窗口连接已取消。");
      const desktopId = typeof selected === "string" ? selected : selected?.sourceId;
      if (!desktopId) throw new Error(selected?.reason || "无法打开已选桌面捕获来源。");
      if (!mediaDevices?.getUserMedia) throw new Error("当前桌面运行环境不支持持续视频捕获。");
      // Chromium's Electron desktop source produces one stream for the whole
      // monitoring session. This avoids re-enumerating every window and
      // allocating a fresh NativeImage thumbnail for every sampled frame.
      incoming = await mediaDevices.getUserMedia({
        audio: false,
        video: { mandatory: {
          chromeMediaSource: "desktop",
          chromeMediaSourceId: desktopId,
          maxWidth: 1280,
          maxHeight: 720,
          maxFrameRate: 15
        } }
      });
    } else {
      if (sourceId !== WEB_SOURCE_ID) throw new Error("无效的浏览器捕获来源。");
      if (!mediaDevices?.getDisplayMedia) throw new Error("该浏览器不支持屏幕或窗口共享。");
      incoming = await mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15, max: 15 } }, audio: false });
    }
    if (generation !== captureGeneration) {
      for (const track of incoming.getTracks()) track.stop();
      throw new Error("窗口连接已取消。");
    }
    stream = incoming;
    const track = stream.getVideoTracks?.()[0];
    if (!track) { stopCapture(); throw new Error("未取得可读取的视频轨道。"); }
    track.addEventListener?.("ended", () => {
      if (generation !== captureGeneration) return;
      stopCapture();
      onEnded?.();
    }, { once: true });
    const captureVideo = documentRef.createElement("video");
    video = captureVideo;
    captureVideo.muted = true; captureVideo.playsInline = true; captureVideo.srcObject = stream;
    try {
      await captureVideo.play();
      if (generation !== captureGeneration) throw new Error("窗口连接已取消。");
      if (!captureVideo.videoWidth || !captureVideo.videoHeight) throw new Error("所选窗口没有可截图的画面。");
      activeSourceId = sourceId;
    } catch (error) {
      if (generation === captureGeneration) stopCapture();
      throw error;
    }
  }

  async function captureWindow(sourceId, { requireConnected = false } = {}) {
    if (!requireConnected) await startCapture(sourceId);
    if (!stream?.active || !(video?.readyState >= 2) || activeSourceId !== sourceId) {
      throw new Error("窗口画面暂不可用。");
    }
    if (!captureCanvas) {
      captureCanvas = documentRef.createElement("canvas");
      captureCanvas.width = 1280; captureCanvas.height = 720;
      captureContext = captureCanvas.getContext("2d", { alpha: false });
    }
    const canvas = captureCanvas;
    const context = captureContext;
    if (!context) throw new Error("浏览器无法创建截图画布。");
    context.fillStyle = "#000"; context.fillRect(0, 0, canvas.width, canvas.height);
    const scale = Math.min(canvas.width / video.videoWidth, canvas.height / video.videoHeight);
    const width = Math.round(video.videoWidth * scale); const height = Math.round(video.videoHeight * scale);
    const x = Math.floor((canvas.width - width) / 2); const y = Math.floor((canvas.height - height) / 2);
    context.drawImage(video, x, y, width, height);
    // Q95 WebP preserved the evaluated node/construction accuracy while
    // reducing the normalized 1280x720 transport payload by roughly 80%.
    const image = canvas.toDataURL("image/webp", .95);
    return { sourceId, title: sourceId === WEB_SOURCE_ID ? "浏览器共享画面" : "桌面实时视频流", image,
      width: canvas.width, height: canvas.height, capturedAt: new Date().toISOString() };
  }

  return Object.freeze({
    cvRuntimeStatus: () => serverRequest("/api/recognition/status"),
    recognizeText: (request) => serverRequest("/api/recognition/ocr", request, 65000),
    matchNodeTemplates: (request) => serverRequest("/api/recognition/templates", request),
    releaseRecognitionWorkers: () => serverRequest("/api/recognition/release", {}),
    listWindows: async () => mediaDevices?.getDisplayMedia
      ? [{ id: WEB_SOURCE_ID, title: "选择屏幕或程序窗口（浏览器授权）", thumbnail: "" }]
      : [],
    startCapture, captureWindow,
    captureAndRecognizeWindow: async (sourceId, recognitionRequest) => {
      const started = performance.now();
      const capture = await captureWindow(sourceId);
      const captureMs = performance.now() - started;
      const recognizeStarted = performance.now();
      const recognition = await serverRequest("/api/recognition/ocr", {
        ...recognitionRequest, imageDataUrl: capture.image, normalizeFrame: true
      }, 65000);
      return { ...capture, recognition, directRecognition: Boolean(recognition),
        timings: { captureMs: Math.round(captureMs * 100) / 100, encodeMs: 0,
          recognizeMs: Math.round((performance.now() - recognizeStarted) * 100) / 100,
          totalMs: Math.round((performance.now() - started) * 100) / 100 } };
    },
    stopCapture
  });
}
