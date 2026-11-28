const SLOT_PATTERN = /^(?:f\d+-)?r(\d+)[-:]?c(\d+)$/i;

export function tokenizeCommand(source) {
  const tokens = [];
  let token = "";
  let quote = null;
  let escaped = false;
  for (const character of String(source ?? "").trim()) {
    if (escaped) { token += character; escaped = false; continue; }
    if (character === "\\") { escaped = true; continue; }
    if (quote) {
      if (character === quote) quote = null;
      else token += character;
      continue;
    }
    if (character === '"' || character === "'") { quote = character; continue; }
    if (/\s/.test(character)) {
      if (token) { tokens.push(token); token = ""; }
      continue;
    }
    token += character;
  }
  if (escaped) token += "\\";
  if (quote) throw new Error("引号没有闭合。");
  if (token) tokens.push(token);
  return tokens;
}

export function normalizeSlot(value, map) {
  const source = String(value ?? "").trim();
  const direct = map?.nodes?.find((node) => node.id.toLowerCase() === source.toLowerCase());
  if (direct) return direct.id;
  const match = source.match(SLOT_PATTERN);
  if (!match) return null;
  const row = Number(match[1]);
  const column = Number(match[2]);
  return map?.nodes?.find((node) => node.row === row && node.column === column)?.id || null;
}

export function createCommandRegistry(definitions) {
  const commands = new Map();
  for (const definition of definitions) {
    if (!definition?.name || typeof definition.run !== "function") throw new TypeError("Invalid command definition");
    commands.set(definition.name.toLowerCase(), definition);
    for (const alias of definition.aliases || []) commands.set(String(alias).toLowerCase(), definition);
  }
  return {
    definitions: [...definitions],
    resolve(name) { return commands.get(String(name || "").toLowerCase()) || null; },
    async execute(source, context = {}) {
      const tokens = tokenizeCommand(source);
      if (!tokens.length) return { ok: true, message: "", command: null };
      const definition = commands.get(tokens[0].toLowerCase());
      if (!definition) return { ok: false, message: `未知指令：${tokens[0]}。输入 help 查看可用指令。`, command: tokens[0] };
      try {
        const result = await definition.run(tokens.slice(1), context);
        if (result && typeof result === "object" && "ok" in result) return { command: definition.name, ...result };
        return { ok: true, message: String(result ?? "完成。"), command: definition.name };
      } catch (error) {
        return { ok: false, message: error?.message || String(error), command: definition.name };
      }
    }
  };
}

export const MAP_NODE_TYPES = Object.freeze([
  "empty", "battle", "battle_normal", "battle_elite", "battle_boss", "final",
  "door", "portal", "event", "shop", "secret_shop", "rest", "light", "wish",
  "loss_gain", "wonderland", "emergency_aid", "resident", "scout", "fate",
  "unknown_fierce", "unknown_occult", "unknown", "duel", "exit_path"
]);

