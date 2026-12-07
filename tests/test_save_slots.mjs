import assert from "node:assert/strict";
import test from "node:test";
import { createSaveSlots, SAVE_SLOT_COUNT } from "../ui/save-slots.mjs";

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
}

test("save slots keep three independent sessions and update each slot with a revision", () => {
  const localStorage = memoryStorage();
  const saves = createSaveSlots("full", null);
  globalThis.localStorage = localStorage;
  globalThis.crypto ||= { randomUUID: () => Math.random().toString(36).slice(2) };

  try {
    assert.equal(SAVE_SLOT_COUNT, 3);
    assert.equal(saves.load(1), null);
    const first = saves.save(1, { constructionId: "1a", player: "I-2" });
    const second = saves.save(2, { constructionId: "3b", player: "III-5" });
    assert.deepEqual(saves.load(1).session, { constructionId: "1a", player: "I-2" });
    assert.deepEqual(saves.load(2).session, { constructionId: "3b", player: "III-5" });
    assert.equal(saves.load(3), null);

    const update = saves.save(1, { constructionId: "2a", player: "II-4" }, first.revision);
    assert.notEqual(update.revision, first.revision);
    assert.deepEqual(saves.load(1).session, { constructionId: "2a", player: "II-4" });
    assert.deepEqual(saves.load(2).session, { constructionId: "3b", player: "III-5" });
    assert.throws(() => saves.save(1, {}, first.revision), /其他窗口更新/);
    assert.throws(() => saves.load(4), /存档槽/);

    saves.remove(2, second.revision);
    assert.equal(saves.load(2), null);
  } finally {
    delete globalThis.localStorage;
  }
});

test("desktop save slots use the private persistence bridge", () => {
  const calls = [];
  const desktop = {
    readSaveSlot: (...args) => { calls.push(["read", ...args]); return null; },
    writeSaveSlot: (...args) => calls.push(["write", ...args]),
  };
  const saves = createSaveSlots("demo", desktop);
  assert.equal(saves.load(1), null);
  const record = saves.save(1, { constructionId: "1a" });
  assert.equal(calls[0][0], "read");
  assert.equal(calls[0][1], "demo");
  assert.equal(calls[1][0], "write");
  assert.equal(calls[1][1], "demo");
  assert.equal(calls[1][2], 1);
  assert.equal(JSON.parse(calls[1][3]).revision, record.revision);
});
