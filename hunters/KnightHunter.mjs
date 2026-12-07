import { HunterBase } from "./HunterBase.mjs";

export class KnightHunter extends HunterBase {
  get id() { return "knight"; }
  get code() { return "B-8"; }
  get name() { return "最后的骑士"; }
  get description() { return "每回合可跳至所在区域内周围距离1x2的8个位置"; }
  get color() { return "purple"; }
  movesThisTurn() { return 1; }

  visualStateForTurn({ phase = 1, mode = "01", plannedMoveCount = 0 } = {}) {
    return { phase, mode, plannedMoveCount, prelude: [], preludeBefore: [], preludeAfter: [] };
  }

  animationFor(action) {
    return ["idle", "attack", "move"].includes(action) ? "move_2" : action;
  }

  move(context = {}) {
    const moveBudget = Number.isFinite(Number(context.moveBudget))
      ? Math.floor(Number(context.moveBudget))
      : this.movesThisTurn();
    if (moveBudget < 1) return [];
    const nodes = Array.isArray(context.nodes) ? context.nodes : [];
    const position = this.position ?? context.hunter;
    const current = nodes.find((node) => node.id === position);
    if (!current) return [];

    const candidates = nodes.filter((node) => {
      if (node.id === position || node.mapLayer !== current.mapLayer) return false;
      const rowDelta = Math.abs(Number(node.row ?? 0) - Number(current.row ?? 0));
      const columnDelta = Math.abs(Number(node.column ?? 0) - Number(current.column ?? 0));
      return (rowDelta === 1 && columnDelta === 2) || (rowDelta === 2 && columnDelta === 1);
    });
    if (!candidates.length) return [];

    // The jump itself ignores map edges.  We still use the normal player
    // distance (when available) to choose the useful landing square.
    const coordinateDistance = (node) => this.coordinateDistance(context, node.id);
    const pathDistance = (node) => this.distanceToPlayer(context, node.id);
    const target = candidates.slice().sort((first, second) => (
      pathDistance(first) - pathDistance(second)
      || coordinateDistance(first) - coordinateDistance(second)
      || Number(first.row ?? 0) - Number(second.row ?? 0)
      || Number(first.column ?? 0) - Number(second.column ?? 0)
      || String(first.id).localeCompare(String(second.id))
    ))[0];

    return [{
      type: "move",
      from: position,
      to: target.id,
      mode: "knight",
      ignorePath: true,
      range: "knight",
      directions: 8,
      jump: true,
      consumeMove: true
    }];
  }
}
