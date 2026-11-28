import { HunterBase } from "./HunterBase.mjs";

export class ProtoHunter extends HunterBase {
  get id() { return "proto"; }
  get code() { return "proto"; }
  get name() { return "猎犬proto"; }
  get description() { return "线性追逐 · 每次 1 格"; }
  get color() { return "red"; }
  movesThisTurn() { return 1; }

  move(context = {}) {
    const commands = super.move(context);
    if (Number(context.floor) !== 6 || !context.pathToPlayer) return commands;

    for (const unit of context.units || []) {
      if (unit.role !== "fixed-floor-six" || !unit.position || unit.alive === false || unit.stationary) continue;
      const path = context.pathToPlayer(unit.position);
      for (const move of super.move({ ...context, hunter: unit.position, path })) {
        commands.push({ ...move, unitId: unit.unitId });
      }
    }
    return commands;
  }
}
