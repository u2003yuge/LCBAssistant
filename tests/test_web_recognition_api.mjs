import assert from "node:assert/strict";
import test from "node:test";
import { createWebRecognitionApi } from "../recognition/web-recognition-api.mjs";

function response(payload, ok = true, status = 200) {
  return { ok, status, json: async () => payload };
}

test("web recognition API mirrors native status and recognition routes", async () => {
  const calls = [];
  const api = createWebRecognitionApi({
    fetchImpl: async (path, options = {}) => {
      calls.push({ path, options });
      return response({ available: true, path });
    },
    mediaDevices: {}, documentRef: {}
  });
  assert.equal((await api.cvRuntimeStatus()).path, "/api/recognition/status");
  assert.equal((await api.recognizeText({ imageDataUrl: "data:image/png;base64,x" })).path,
    "/api/recognition/ocr");
  assert.equal((await api.matchNodeTemplates({ imageDataUrl: "data:image/png;base64,x" })).path,
    "/api/recognition/templates");
  assert.equal(calls[0].options.method, "GET");
  assert.equal(calls[1].options.method, "POST");
});

test("web recognition API exposes an explicit worker release route", async () => {
  let call;
  const api = createWebRecognitionApi({
    fetchImpl: async (path, options) => { call = { path, options }; return response({ released: true }); },
    mediaDevices: {}, documentRef: {}
  });
  assert.deepEqual(await api.releaseRecognitionWorkers(), { released: true });
  assert.equal(call.path, "/api/recognition/release");
  assert.deepEqual(JSON.parse(call.options.body), {});
});

test("web recognition reports a static server or the actual native worker failure", async () => {
  const payload = { imageDataUrl: "data:image/png;base64,frame" };
  const missing = createWebRecognitionApi({ fetchImpl: async () => response({}, false, 501) });
  assert.match((await missing.recognizeText(payload)).reason, /npm run preview/);
  const failed = createWebRecognitionApi({ fetchImpl: async () => response({ reason: "OCR worker exited" }, false, 503) });
  assert.deepEqual(await failed.recognizeText(payload), {
    available: false, engine: "canvas-fallback", runtime: "browser-static",
    algorithm: "Browser fallback", reason: "OCR worker exited"
  });
});

test("web capture reuses one authorized display stream and releases it", async () => {
  let mediaRequests = 0; let stopped = 0;
  const track = { stop: () => { stopped += 1; }, addEventListener: () => {} };
  const stream = { active: true, getTracks: () => [track], getVideoTracks: () => [track] };
  const video = { readyState: 4, videoWidth: 1920, videoHeight: 1080,
    play: async () => {}, pause: () => {}, srcObject: null };
  const draws = [];
  let canvasCreates = 0;
  const canvas = { width: 0, height: 0, getContext: () => ({
    fillStyle: "", fillRect: (...args) => draws.push(["fill", ...args]),
    drawImage: (...args) => draws.push(["draw", ...args])
  }), toDataURL: () => "data:image/png;base64,capture" };
  const api = createWebRecognitionApi({
    fetchImpl: async () => response({ available: true }),
    mediaDevices: { getDisplayMedia: async () => { mediaRequests += 1; return stream; } },
    documentRef: { createElement: (name) => { if (name === "canvas") canvasCreates += 1; return name === "video" ? video : canvas; } }
  });
  const sources = await api.listWindows();
  const first = await api.captureWindow(sources[0].id);
  const second = await api.captureWindow(sources[0].id);
  assert.equal(mediaRequests, 1);
  assert.equal(first.width, 1280); assert.equal(first.height, 720);
  assert.equal(second.image, "data:image/png;base64,capture");
  assert.equal(canvasCreates, 1);
  assert.equal(draws.filter((item) => item[0] === "draw").length, 2);
  api.stopCapture();
  assert.equal(stopped, 1);
});

test("desktop monitoring validates the source and captures one still only when requested", async () => {
  let sourceSelections = 0; let captures = 0;
  const frame = { sourceId: "window:game", title: "Game", image: "data:image/webp;base64,frame", width: 1280, height: 720 };
  const api = createWebRecognitionApi({
    fetchImpl: async () => response({ available: true }),
    mediaDevices: { getUserMedia: async () => { throw new Error("desktop video capture should never start"); } },
    desktopSourceSelector: async (sourceId) => {
      sourceSelections += 1;
      return { available: true, sourceId };
    },
    desktopSourceCapture: async (sourceId) => { captures += 1; return { ...frame, sourceId }; },
    documentRef: { createElement: () => { throw new Error("desktop still capture should not allocate a video or canvas"); } }
  });
  await api.startCapture("window:game");
  assert.equal(sourceSelections, 1);
  assert.equal(captures, 0, "connecting only validates the selected source");
  const first = await api.captureWindow("window:game", { requireConnected: true });
  const second = await api.captureWindow("window:game", { requireConnected: true });
  assert.equal(first.image, second.image);
  assert.equal(sourceSelections, 1);
  assert.equal(captures, 2, "each requested sync obtains exactly one still");
  api.stopCapture();
  await assert.rejects(api.captureWindow("window:game", { requireConnected: true }), /窗口画面暂不可用/);
});

test("desktop still capture keeps OCR and matcher requests on the native Electron bridge", async () => {
  const calls = [];
  const desktopApi = {
    cvRuntimeStatus: async () => { calls.push("status"); return { available: true, runtime: "desktop-native" }; },
    recognizeText: async (request) => { calls.push(["ocr", request]); return { available: true, results: [] }; },
    matchNodeTemplates: async (request) => { calls.push(["templates", request]); return { available: true, matches: [] }; },
    releaseRecognitionWorkers: async () => { calls.push("release"); return { released: true }; },
    prepareRecognition: () => { calls.push("prepare"); },
  };
  const fetchCalls = [];
  const api = createWebRecognitionApi({
    fetchImpl: async (path, options) => { fetchCalls.push({ path, options }); return response({}); },
    mediaDevices: {}, documentRef: {}, desktopApi,
  });
  assert.equal((await api.cvRuntimeStatus()).runtime, "desktop-native");
  assert.equal((await api.recognizeText({ imageDataUrl: "frame" })).available, true);
  assert.equal((await api.matchNodeTemplates({ imageDataUrl: "frame" })).available, true);
  assert.equal((await api.releaseRecognitionWorkers()).released, true);
  api.prepareRecognition();
  assert.deepEqual(calls.map((call) => Array.isArray(call) ? call[0] : call),
    ["status", "ocr", "templates", "release", "prepare"]);
  assert.deepEqual(fetchCalls, []);
});

test("desktop window picker lists Electron windows instead of the browser permission placeholder", async () => {
  let enumerations = 0;
  const sources = [
    { id: "window:game", kind: "window", title: "Game window" },
    { id: "screen:1", kind: "screen", title: "Display 1" },
  ];
  const api = createWebRecognitionApi({
    mediaDevices: { getDisplayMedia: async () => { throw new Error("do not request browser capture"); } },
    desktopApi: { listWindows: async () => { enumerations += 1; return sources; } },
    documentRef: {},
  });
  assert.deepEqual(await api.listWindows(), sources);
  assert.equal(enumerations, 1);
});

test("web direct capture sends the normalized frame through native OCR", async () => {
  const track = { stop: () => {}, addEventListener: () => {} };
  const video = { readyState: 4, videoWidth: 1280, videoHeight: 720,
    play: async () => {}, pause: () => {}, srcObject: null };
  const canvas = { width: 0, height: 0, getContext: () => ({ fillRect: () => {}, drawImage: () => {} }),
    toDataURL: () => "data:image/png;base64,frame" };
  let body;
  const api = createWebRecognitionApi({
    fetchImpl: async (_path, options) => { body = JSON.parse(options.body); return response({ available: true, results: [] }); },
    mediaDevices: { getDisplayMedia: async () => ({ active: true, getTracks: () => [track], getVideoTracks: () => [track] }) },
    documentRef: { createElement: (name) => name === "video" ? video : canvas }
  });
  const result = await api.captureAndRecognizeWindow("browser:display-capture", { recognizeConstruction: true });
  assert.equal(result.directRecognition, true);
  assert.equal(body.imageDataUrl, "data:image/png;base64,frame");
  assert.equal(body.normalizeFrame, true);
});

test("web direct capture returns an unavailable recognition without retry semantics", async () => {
  const track = { stop: () => {}, addEventListener: () => {} };
  const video = { readyState: 4, videoWidth: 1280, videoHeight: 720,
    play: async () => {}, pause: () => {}, srcObject: null };
  const canvas = { getContext: () => ({ fillRect: () => {}, drawImage: () => {} }),
    toDataURL: () => "data:image/png;base64,frame" };
  const api = createWebRecognitionApi({
    fetchImpl: async () => response({ available: false, reason: "offline" }),
    mediaDevices: { getDisplayMedia: async () => ({ active: true, getTracks: () => [track], getVideoTracks: () => [track] }) },
    documentRef: { createElement: (name) => name === "video" ? video : canvas }
  });
  const result = await api.captureAndRecognizeWindow("browser:display-capture", {});
  assert.equal(result.directRecognition, true);
  assert.equal(result.recognition.available, false);
});
