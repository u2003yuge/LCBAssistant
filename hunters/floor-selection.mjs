export function rollIntrusiveCall(pool, random = Math.random) {
  const special = pool.find((hunter) => hunter.id === "s");
  return special && pool.some((hunter) => hunter.id !== "s") && random() < .01 ? special : null;
}

export function rollHunterForFloor(definitions, config, floor, random = Math.random) {
  if (Number(floor) === 1) return null;
  const disabled = new Set((Array.isArray(config?.disabledHunterIds) ? config.disabledHunterIds : [])
    .map((id) => String(id).trim().toLowerCase()));
  const floorPool = config?.floorPools?.[String(floor)];
  const allowed = Array.isArray(floorPool) && floorPool.length
    ? new Set(floorPool.map((id) => String(id).toLowerCase())) : null;
  const available = definitions.filter((item) => item && !item.pendingName && !disabled.has(String(item.id).toLowerCase())
    && (!allowed || allowed.has(String(item.id).toLowerCase())));
  if (!available.length) return null;

  const rates = config?.floorRates?.[String(floor)] || config?.defaultRates || { C: 1 };
  const gradeOf = (item) => String(item.grade || item.code || "C").split("-")[0].toUpperCase();
  const rarities = ["C", "B", "A", "S"];
  const weightedRarities = rarities.filter((rarity) => Number.isFinite(Number(rates[rarity])) && Number(rates[rarity]) > 0
    && available.some((item) => gradeOf(item) === rarity));
  const totalWeight = weightedRarities.reduce((sum, rarity) => sum + Number(rates[rarity]), 0);
  let rarity = "C";
  if (totalWeight > 0) {
    let needle = Math.min(.999999999, Math.max(0, Number(random()) || 0)) * totalWeight;
    rarity = weightedRarities.at(-1) || "C";
    for (const candidate of weightedRarities) {
      needle -= Number(rates[candidate]);
      if (needle < 0) { rarity = candidate; break; }
    }
  }
  const byRarity = available.filter((item) => gradeOf(item) === rarity);
  const pool = byRarity.length ? byRarity : available;
  const index = Math.min(pool.length - 1, Math.floor(Math.min(.999999999, Math.max(0, Number(random()) || 0)) * pool.length));
  return { definition: pool[index], rarity: gradeOf(pool[index]) };
}

// A remembered hunter is valid only when it belongs to the current season's
// numbered source-folder pool.  This is intentionally separate from rolling:
// it is also used when restoring snapshots created by an older configuration.
export function hunterAllowedForFloor(id, config, floor) {
  const normalizedId = String(id || "").trim().toLowerCase();
  if (!normalizedId || Number(floor) === 1 || Number(floor) === 6) return Number(floor) === 6 ? normalizedId === "proto" : false;
  const pool = config?.floorPools?.[String(floor)];
  return Array.isArray(pool) && pool.length > 0
    && pool.some((candidate) => String(candidate).trim().toLowerCase() === normalizedId);
}
