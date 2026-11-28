function mergeHunterRatesConfig(stored, defaults) {
  const currentPools = JSON.stringify(stored?.floorPools || {}) === JSON.stringify(defaults?.floorPools || {});
  const currentSchema = Number(stored?.schemaVersion) >= Number(defaults?.schemaVersion);
  if (currentPools && currentSchema) return { config: stored, migrated: false };
  return {
    config: {
      ...defaults,
      defaultRates: stored?.defaultRates && typeof stored.defaultRates === "object" ? stored.defaultRates : defaults.defaultRates,
      floorRates: stored?.floorRates && typeof stored.floorRates === "object" ? stored.floorRates : defaults.floorRates,
      disabledHunterIds: Array.isArray(stored?.disabledHunterIds) ? stored.disabledHunterIds : defaults.disabledHunterIds,
      floorPools: defaults.floorPools,
      schemaVersion: defaults.schemaVersion,
    },
    migrated: true,
  };
}

module.exports = { mergeHunterRatesConfig };
