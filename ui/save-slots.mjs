export const SAVE_SLOT_COUNT = 3;

export function createSaveSlots(edition, desktop = window.LCBDesktop) {
  const key = (slot) => {
    if (!Number.isInteger(slot) || slot < 1 || slot > SAVE_SLOT_COUNT) throw new Error("无效的存档槽。");
    return `lcb-assistant.saves.${edition}.v1.${slot}`;
  };
  const read = (slot) => desktop?.readSaveSlot
    ? desktop.readSaveSlot(edition, slot)
    : localStorage.getItem(key(slot));

  function load(slot) {
    const raw = read(slot);
    if (raw === null) return null;
    const record = JSON.parse(raw);
    if (record?.version !== 1 || typeof record.revision !== "string" || !record.session?.constructionId) {
      throw new Error("无法读取此存档。");
    }
    return record;
  }

  function write(slot, record, expectedRevision) {
    if (desktop?.writeSaveSlot) {
      desktop.writeSaveSlot(edition, slot, record && JSON.stringify(record), expectedRevision);
    } else {
      let existing;
      try { existing = load(slot); }
      catch (error) { if (record !== null || expectedRevision !== null || read(slot) === null) throw error; }
      if ((existing?.revision ?? null) !== expectedRevision) throw new Error("该存档已在其他窗口更新，请重新载入。");
      if (record) localStorage.setItem(key(slot), JSON.stringify(record));
      else localStorage.removeItem(key(slot));
    }
  }

  return { load, save(slot, session, expectedRevision = null) {
    const record = { version: 1, revision: crypto.randomUUID(), savedAt: Date.now(), session };
    write(slot, record, expectedRevision);
    return record;
  }, remove(slot, expectedRevision) { write(slot, null, expectedRevision); } };
}
