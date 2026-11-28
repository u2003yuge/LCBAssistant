const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (error) { if (error.code === "ENOENT") return fallback; throw error; }
}
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    fs.writeFileSync(temp, JSON.stringify(value), "utf8");
    fs.renameSync(temp, file);
  } finally { fs.rmSync(temp, { force: true }); }
}

function userAssetStore(profile, basePath) {
  const directory = path.join(profile, "imported-animations");
  const index = path.join(directory, "index.json");
  const readOverlay = () => readJson(index, {});
  function manifest() {
    const base = JSON.parse(fs.readFileSync(basePath, "utf8"));
    const overlay = readOverlay();
    for (const collection of ["operators", "enemies"]) {
      for (const [id, data] of Object.entries(overlay[collection] || {})) {
        const original = base[collection][id];
        base[collection][id] = { ...original, ...data, animations: { ...original?.animations, ...data.animations } };
      }
    }
    return base;
  }
  function mediaPath(relative) {
    // Imported media URL components are generated UUIDs and file indices.
    const match = /^assets\/user-imports\/([a-f0-9-]{36})\/(\d+\.webm)$/.exec(relative);
    return match ? path.join(directory, match[1], match[2]) : null;
  }
  async function commit(collection, planned, encode) {
    const batch = randomUUID();
    const folder = path.join(directory, batch);
    fs.mkdirSync(folder, { recursive: true });
    const outputs = [];
    try {
      for (const [i, item] of planned.entries()) {
        if (!item.id || !item.key || [item.id,item.key].some(key => Object.hasOwn(Object.prototype,key) || key === "prototype")) throw Error("素材名称无效。");
        const target = path.join(folder, i + ".webm");
        await encode(item.source, target);
        outputs.push(target);
      }
      // Merge only after encoding. Synchronous read/rename keeps concurrent batches atomic.
      const overlay = readOverlay();
      const entries = overlay[collection] ||= {};
      for (const [i, item] of planned.entries()) {
        const entity = entries[item.id] ||= { animations: {} };
        entity.displayName = collection === "operators" ? item.characterName + " · " + item.skinName : item.characterName;
        if (collection === "operators") Object.assign(entity,{characterName:item.characterName,skinName:item.skinName});
        entity.animations[item.key] = { path: "user-imports/"+batch+"/"+i+".webm", mime: "video/webm",
          loop: ["default","idle","relax","sit","sleep"].includes(item.key), outlineProcessed: true };
      }
      writeJson(index, overlay);
      return outputs;
    } catch (error) { fs.rmSync(folder, { recursive: true, force: true }); throw error; }
  }
  return { manifest, mediaPath, commit };
}
module.exports = { userAssetStore, readJson, writeJson };
