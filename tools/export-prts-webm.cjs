/*
 * Export enemy Spine animations from the PRTS model viewer.
 *
 * The viewer's experimental WEBM button records its WebGL canvas with
 * MediaRecorder.  That real-time path can drop frames when the renderer is
 * backgrounded, so this script drives the same public UI in Chrome and copies
 * the canvas on every animation frame into a deterministic VP8 WebM stream.
 */
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { app } = require("electron");
const puppeteer = require("puppeteer-core");

// Keep the Electron host itself responsive when this utility is launched via
// the Electron binary. The actual capture runs in a visible Chrome renderer
// with the same switches below passed directly to Puppeteer.
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");

const CAPTURE_DURATION_MS = 3000;
const WEBM_WRITER_ROOT = path.dirname(require.resolve("webm-writer/package.json"));
const WEBM_WRITER_SOURCES = ["ArrayBufferDataStream.js", "BlobBuffer.js", "WebMWriter.js"]
  .map((name) => fs.readFileSync(path.join(WEBM_WRITER_ROOT, name), "utf8"));

const ROOT = process.cwd();
const NAMES_FILE = fs.readdirSync(ROOT).find((name) => name.endsWith(".md")
  && fs.readFileSync(path.join(ROOT, name), "utf8").includes("C-1"));
const TARGET_IDS = new Set([
  "c2", "c3", "c4", "c5", "c6", "c7", "c8",
  "dice", "b3", "b4", "b5", "b6", "b7", "knight", "b9", "b10",
  "a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8", "a9", "a10",
]);
const CODE_TO_ID = new Map([
  ["C-2", "c2"], ["C-3", "c3"], ["C-4", "c4"], ["C-5", "c5"], ["C-6", "c6"], ["C-7", "c7"], ["C-8", "c8"],
  ["B-2", "dice"], ["B-3", "b3"], ["B-4", "b4"], ["B-5", "b5"], ["B-6", "b6"], ["B-7", "b7"], ["B-8", "knight"], ["B-9", "b9"], ["B-10", "b10"],
  ["A-1", "a1"], ["A-2", "a2"], ["A-3", "a3"], ["A-4", "a4"], ["A-5", "a5"], ["A-6", "a6"], ["A-7", "a7"], ["A-8", "a8"], ["A-9", "a9"], ["A-10", "a10"],
]);
const requestedAction = process.argv.find((arg) => arg.startsWith("--only-animation="))
  ?.slice("--only-animation=".length).trim();
const ACTIONS = requestedAction ? [requestedAction] : ["idle", "move", "attack", "die"];

function parseTargets() {
  const text = fs.readFileSync(path.join(ROOT, NAMES_FILE), "utf8");
  const result = [];
  for (const line of text.split(/\r?\n/)) {
    const code = line.match(/^-\s*((?:C|B|A)-\d+)\s*：/)?.[1];
    const id = CODE_TO_ID.get(code);
    if (!id || !TARGET_IDS.has(id)) continue;
    const links = [...line.matchAll(/\]\((https?:\/\/[^)]+)\)/g)].map((match) => match[1]);
    if (!links.length) continue;
    // Some hunter entries list multiple related models. Keep every link so a
    // companion can be exported explicitly (for example C-3's Withered
    // Knight), while the default target remains the first/primary model.
    const titles = links.map((link) => link.replace(/^https?:\/\/prts\.wiki\/w\//, ""));
    let title = titles[0];
    const quote = String.fromCodePoint(34);
    const leftQuote = String.fromCodePoint(0x201c);
    const rightQuote = String.fromCodePoint(0x201d);
    if (title.includes(quote)) {
      title = title.replace(quote, leftQuote).replace(quote, rightQuote);
    }
    result.push({ code, id, title, titles, links, url: `https://prts.wiki/w/${encodeURIComponent(title)}`, urls: titles.map((name) => `https://prts.wiki/w/${encodeURIComponent(name)}`) });
  }
  return result;
}

async function fetchModelConfig(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  const html = await response.text();
  const match = html.match(/id="SPINEDATA"[^>]*>([\s\S]*?)<\/span>/);
  if (!match) throw new Error(`SPINEDATA missing: ${url}`);
  return JSON.parse(match[1]);
}

function firstModel(config) {
  const skinGroup = Object.keys(config.skin || {})[0];
  const models = config.skin?.[skinGroup] || {};
  const modelGroup = Object.keys(models)[0];
  const model = models[modelGroup];
  if (!skinGroup || !modelGroup || !model?.file) throw new Error(`model missing: ${config.name || "unknown"}`);
  return { skinGroup, modelGroup, file: model.file, skin: model.skin };
}

async function execute(page, expression) {
  return page.evaluate(expression);
}

async function waitFor(page, expression, timeout = 60000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try {
      if (await execute(page, expression)) return;
    } catch {
      // The page can be between navigations while its renderer is rebuilding.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`timeout waiting for ${expression}`);
}

async function readAnimationOptions(window, config, model) {
  await execute(window, "document.querySelectorAll('#spine-root .n-base-selection')[2]?.click()");
  await new Promise((resolve) => setTimeout(resolve, 150));
  // Naive UI virtualizes long lists.  Scroll through every rendered window and
  // collect the option labels; the common action names are normally visible in
  // the first window, while this also handles models with many skills.
  const labels = await execute(window, `(async () => {
    const menu = document.querySelector('.n-base-select-menu');
    if (!menu) return [];
    const scroller = menu.querySelector('.n-scrollbar-container') || menu.querySelector('.n-virtual-list');
    const found = new Set();
    const collect = () => menu.querySelectorAll('.n-base-select-option__content').forEach((node) => found.add(node.innerText.trim()));
    collect();
    if (scroller) {
      const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      for (let position = 0; position <= max; position += Math.max(80, scroller.clientHeight - 20)) {
        scroller.scrollTop = position;
        scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
        // Naive UI virtualizes the options.  Give Vue one frame to render the
        // newly visible window before collecting its labels; otherwise actions
        // near the end of the list (such as B-6 Start) are silently omitted.
        await new Promise((resolve) => requestAnimationFrame(resolve));
        collect();
      }
      scroller.scrollTop = 0;
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    return [...found];
  })()`);
  await execute(window, "document.body.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))");
  const visibleOptions = labels || [];
  // The PRTS selector is virtualized and can omit entries that are outside
  // its rendered window.  SpineApi is exposed by the same page and provides
  // the authoritative animation table, including hidden actions such as
  // B-6's Start and Start_02.
  const runtimeOptions = await execute(window, `(async () => {
    try {
      if (!window.SpineApi) return [];
      const canvas = document.createElement('canvas');
      canvas.width = 1000;
      canvas.height = 1000;
      const api = new window.SpineApi(canvas);
      const loaded = await api.load(
        'lcb-animation-options-probe',
        ${JSON.stringify(`${config.prefix}${model.file}.skel`)},
        ${JSON.stringify(`${config.prefix}${model.file}.atlas`)},
        { x: -500, y: -200, scale: 1 },
        ${JSON.stringify(model.skin)}
      );
      return loaded?.skeleton?.data?.animations?.map((animation) => animation.name) || [];
    } catch (error) {
      console.warn('failed to read Spine animation table', error);
      return [];
    }
  })()`);
  return runtimeOptions?.length ? runtimeOptions : visibleOptions;
}

function animationCandidates(options, action) {
  const normalized = options.map((name) => ({ name, key: String(name).toLowerCase().replace(/[ -]/g, "_") }));
  // When an explicit animation name is requested (for example B_Idle or
  // Revive_Begin), prefer the exact Spine animation instead of falling back
  // to the generic idle/move/attack heuristics below.  This keeps
  // --only-animation deterministic for secondary animation sets.
  const requestedKey = String(action).toLowerCase().replace(/[ -]/g, "_");
  const exact = normalized.filter((item) => item.key === requestedKey).map((item) => item.name);
  if (exact.length) return exact;
  const ranked = (score) => normalized
    .map((item) => ({ ...item, score: score(item.key) }))
    .filter((item) => Number.isFinite(item.score))
    .sort((a, b) => a.score - b.score || a.key.localeCompare(b.key))
    .map((item) => item.name);
  if (action === "idle") return ranked((key) => key === "idle" ? 0 : /_idle$/.test(key) ? 1 : /idle$/.test(key) ? 2 : key.includes("idle") ? 4 : key === "default" ? 10 : /_default$/.test(key) ? 11 : ["wait", "stand"].includes(key) ? 12 : Infinity) || options.slice();
  if (action === "move") return ranked((key) => key === "move" ? 0 : /_move$/.test(key) ? 1 : /move$/.test(key) ? 2 : /_run$/.test(key) ? 3 : /_walk$/.test(key) ? 4 : /move_(loop)$/.test(key) ? 5 : /move_(begin|end)$/.test(key) ? 6 : key.includes("move") ? 8 : ["walk", "run"].includes(key) ? 10 : Infinity) || options.slice();
  if (action === "attack") return ranked((key) => key === "attack" ? 0 : /_attack$/.test(key) ? 1 : /attack\d+$/.test(key) ? 2 : /attack/.test(key) ? 4 : key === "atk" ? 5 : /skill[_-]?1$/.test(key) ? 8 : key.startsWith("skill") ? 9 : key === "default" || /_default$/.test(key) ? 20 : Infinity) || options.slice();
  if (action === "die") return ranked((key) => key === "die" ? 0 : /_die$/.test(key) ? 1 : /die$/.test(key) ? 2 : /die_end$/.test(key) ? 3 : /die_(begin|loop)$/.test(key) ? 4 : key.includes("die") ? 6 : ["death", "dead"].includes(key) ? 7 : key === "idle" ? 20 : key === "default" ? 21 : Infinity) || options.slice();
  if (action.toLowerCase() === "start") return ranked((key) => key === "start" ? 0 : /_start$/.test(key) ? 1 : /start$/.test(key) ? 2 : key.includes("start") ? 4 : Infinity) || options.slice();
  return options.slice();
}

function chooseAnimation(options, action) {
  return animationCandidates(options, action)[0] || options[0];
}

function validWebm(file) {
  try {
    const bytes = fs.readFileSync(file);
    return bytes.length > 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
  } catch {
    return false;
  }
}

async function selectAnimation(window, name, optionIndex = 0) {
  await execute(window, "document.querySelectorAll('#spine-root .n-base-selection')[2]?.click()");
  await new Promise((resolve) => setTimeout(resolve, 100));
  const selected = await execute(window, `(async () => {
    const wanted = ${JSON.stringify(name)};
    const menu = document.querySelector('.n-base-select-menu');
    if (!menu) return false;
    const scroller = menu.querySelector('.n-scrollbar-container') || menu.querySelector('.n-virtual-list');
    const find = () => [...menu.querySelectorAll('.n-base-select-option__content')].find((node) => node.innerText.trim() === wanted);
    let option = find();
    if (!option && scroller) {
      const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      const step = Math.max(80, scroller.clientHeight - 20);
      const positions = [];
      for (let position = 0; position <= max; position += step) positions.push(position);
      if (!positions.includes(max)) positions.push(max);
      for (const position of positions) {
        if (option) break;
        scroller.scrollTop = position;
        scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
        // Wait for Naive UI's virtual list to replace the rendered options.
        await new Promise((resolve) => requestAnimationFrame(resolve));
        await new Promise((resolve) => setTimeout(resolve, 30));
        option = find();
      }
    }
    if (!option) {
      return false;
    }
    option.closest('.n-base-select-option').click();
    return true;
  })()`);
  if (!selected) throw new Error(`animation option not visible: ${name}`);
  await new Promise((resolve) => setTimeout(resolve, 250));
}

async function recordCanvasForDuration(window, output, durationMs = CAPTURE_DURATION_MS) {
  const encoded = await execute(window, `window.__lcbRecordCanvas && window.__lcbRecordCanvas(${Math.max(1000, Number(durationMs) || CAPTURE_DURATION_MS)})`);
  if (typeof encoded !== "string" || !encoded.length) throw new Error(`canvas recording returned no data: ${output}`);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, Buffer.from(encoded, "base64"));
  return validWebm(output);
}

async function main() {
  const targets = parseTargets();
  const companionMode = process.argv.includes("--c3-partner");
  const b10IndexArgument = process.argv.find((arg) => arg.startsWith("--b10-index="));
  const b10Index = b10IndexArgument ? Number(b10IndexArgument.split("=")[1]) : null;
  const a2IndexArgument = process.argv.find((arg) => arg.startsWith("--a2-index="));
  const a2Index = a2IndexArgument ? Number(a2IndexArgument.split("=")[1]) : null;
  const requested = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
  let filtered = requested.length ? targets.filter((target) => requested.includes(target.id) || requested.includes(target.code)) : targets;
  if (companionMode) {
    const primary = targets.find((target) => target.id === "c3");
    if (!primary?.urls?.[1]) throw new Error("C-3 companion link missing from names file");
    filtered = [{ ...primary, id: "c3/partner", title: primary.titles[1], url: primary.urls[1], code: "C-3 partner" }];
  }
  if (b10Index !== null) {
    const primary = targets.find((target) => target.id === "b10");
    const directory = new Map([[1, "guan"], [2, "zhang"]]).get(b10Index);
    if (!directory || !primary?.urls?.[b10Index]) {
      throw new Error("--b10-index must be 1 (Wenheng Lord) or 2 (Huan Lord)");
    }
    filtered = [{
      ...primary,
      id: `b10/${directory}`,
      title: primary.titles[b10Index],
      url: primary.urls[b10Index],
      code: `B-10 ${directory}`,
    }];
  }
  if (a2Index !== null) {
    const primary = targets.find((target) => target.id === "a2");
    if (a2Index !== 1 || !primary?.urls?.[a2Index]) {
      throw new Error("--a2-index must be 1 (Lugasargus, King of Calendars)");
    }
    filtered = [{
      ...primary,
      id: "a2/partner",
      title: primary.titles[a2Index],
      url: primary.urls[a2Index],
      code: "A-2 partner",
    }];
  }
  if (!filtered.length) throw new Error("no matching targets");

  const browser = await puppeteer.launch({
    executablePath: process.env.LCB_CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
    headless: false,
    defaultViewport: { width: 1100, height: 1100 },
    userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), "lcb-prts-export-")),
    args: [
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-popup-blocking",
      "--disable-renderer-backgrounding",
      "--disable-backgrounding-occluded-windows",
      "--disable-background-timer-throttling",
      "--disable-features=CalculateNativeWinOcclusion",
    ],
  });
  const page = (await browser.pages())[0] || await browser.newPage();
  await page.bringToFront();

  try {
    for (const target of filtered) {
      const config = await fetchModelConfig(target.url);
      const model = firstModel(config);
      console.log(`\n${target.code} ${target.id}: ${config.name || target.title} (${model.file})`);
      await page.goto(target.url, { waitUntil: "domcontentloaded", timeout: 90000 });
      await waitFor(page, "Boolean(document.querySelector('#spine-root button'))");
      await execute(page, "document.querySelector('#spine-root button')?.click()");
      await waitFor(page, "Boolean(document.querySelector('#spine-root canvas') && document.querySelectorAll('#spine-root .n-base-selection').length >= 3)");
      await waitFor(page, "Boolean(document.querySelectorAll('#spine-root .n-select')[2]?.innerText.trim())");
      await execute(page, `${WEBM_WRITER_SOURCES.join("\n")}; true`);
      await execute(page, `window.__lcbRecordCanvas = async (duration) => {
        const source = document.querySelector('#spine-root canvas');
        if (!source || !window.WebMWriter) throw new Error('canvas writer unavailable');
        const capture = document.createElement('canvas');
        capture.width = source.width || 1000;
        capture.height = source.height || 1000;
        const context = capture.getContext('2d', { alpha: true });
        const frameDuration = 1000 / 60;
        const totalFrames = Math.max(1, Math.ceil((Number(duration) || ${CAPTURE_DURATION_MS}) / frameDuration));
        // WebMWriter.addFrame() synchronously calls canvas.toDataURL() (twice
        // for transparent video), which is expensive enough to starve PRTS's
        // Spine render loop if done during capture. Freeze each canvas image
        // first, yielding after every rAF, then encode the frozen frames after
        // the animation has been sampled.
        const frames = [];
        for (let index = 0; index < totalFrames; index += 1) {
          // PRTS uses a WebGL canvas without preserveDrawingBuffer.  Copy it
          // from the rAF callback while the current backbuffer is still valid;
          // a later timer callback would see a transparent/empty canvas.
          await new Promise((resolve) => requestAnimationFrame(resolve));
          context.clearRect(0, 0, capture.width, capture.height);
          context.drawImage(source, 0, 0, capture.width, capture.height);
          frames.push(await createImageBitmap(capture));
        }
        const writer = new WebMWriter({ quality: 0.95, alphaQuality: 0.95, frameRate: 60, transparent: true });
        const encoded = document.createElement('canvas');
        encoded.width = capture.width;
        encoded.height = capture.height;
        const encodedContext = encoded.getContext('2d', { alpha: true });
        for (const frame of frames) {
          encodedContext.clearRect(0, 0, encoded.width, encoded.height);
          encodedContext.drawImage(frame, 0, 0, encoded.width, encoded.height);
          writer.addFrame(encoded);
          frame.close?.();
        }
        const blob = await writer.complete();
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let binary = '';
        for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
        return btoa(binary);
      }; true`);
      const options = await readAnimationOptions(page, config, model);
      if (!options.length) throw new Error(`no animations: ${target.code}`);
      console.log(`  animations: ${options.join(', ')}`);
      const chosen = {};
      for (const action of ACTIONS) {
        const candidates = animationCandidates(options, action);
        if (!candidates.length && action.toLowerCase() === "start") {
          throw new Error(`animation option not found: ${action} (${target.code}); available: ${options.join(', ')}`);
        }
        const candidateList = candidates.length ? candidates : options.slice();
        chosen[action] = candidateList[0];
        const outputName = String(action).toLowerCase().replace(/[^a-z0-9_-]+/g, "_");
        const output = path.join(ROOT, "assets", "enemies", target.id, `${outputName}.webm`);
        if (validWebm(output) && !process.argv.includes("--overwrite")) {
          console.log(`  ${action}: exists (${chosen[action]})`);
          continue;
        }
        let exported = false;
        for (const candidate of candidateList) {
          chosen[action] = candidate;
          await selectAnimation(page, candidate, options.indexOf(candidate));
          exported = await recordCanvasForDuration(page, output, CAPTURE_DURATION_MS);
          if (validWebm(output)) { exported = true; break; }
          console.log(`  ${action}: ${candidate} produced an empty clip; trying fallback`);
        }
        if (!exported) {
          // Some Spine models expose a zero-duration setup pose. Capture the
          // selected canvas again so the project still has a valid fallback.
          const fallback = candidateList[0];
          chosen[action] = fallback;
          await selectAnimation(page, fallback, options.indexOf(fallback));
          exported = await recordCanvasForDuration(page, output, CAPTURE_DURATION_MS);
        }
        if (!exported) throw new Error(`no usable ${action} animation for ${target.code}`);
        console.log(`  ${action}: ${chosen[action]} -> ${output}`);
      }
      console.log(`  mapping: ${JSON.stringify(chosen)}`);
    }
  } finally {
    await browser.close();
  }
}

app.whenReady().then(() => main().then(() => app.quit()).catch((error) => {
  console.error(error.stack || error.message || error);
  app.exit(1);
}));
