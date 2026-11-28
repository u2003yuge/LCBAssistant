import { HunterBase } from "./HunterBase.mjs";
import { pathBetween, mimicArtifactMoveCommands } from "./AdvancedHunters.mjs";
import { BEAST_ARTIFACT_IDS, rollBeastArtifact } from "./artifact-random.mjs";
import { gridRangeNodes } from "./grid-ranges.mjs";

function nodesOf(context) { return Array.isArray(context.nodes) ? context.nodes : []; }
function memoryOf(context) { return context.memory && typeof context.memory === "object" ? context.memory : {}; }
function randomOf(context) { return typeof context.random === "function" ? context.random : Math.random; }
function moveAlongRoute(context, from, target, budget = 1, unitId = "primary") {
  const path = pathBetween(context, from, target);
  if (path.length < 2) return [];
  const commands = new HunterBase(from).move({ ...context, hunter: from, path, moveBudget: budget });
  return unitId === "primary" ? commands : commands.map((command) => ({ ...command, unitId }));
}

class BladeHunter extends HunterBase {
  get profile() { return ROSTER_HUNTER_PROFILES[0]; }
  get id() { return this.profile.id; }
  get code() { return this.profile.code; }
  get name() { return this.profile.name; }
  get description() { return this.profile.description; }
  get color() { return "red"; }
  move(context = {}) {
    const memory = memoryOf(context);
    const routeMoves = moveAlongRoute(context, this.position, context.player, 1);
    const move = routeMoves.at(-1);
    const centerNodeId = move && move.mode !== "portal" ? this.twistedDestination(context, move.to) || move.to : move?.to || this.position;
    const nodeIds = gridRangeNodes(nodesOf(context), centerNodeId, 8, { includeCenter: false }).map((node) => node.id);
    memory.kingdomCenter = centerNodeId;
    memory.kingdomNodes = nodeIds;
    return [...routeMoves, { type: "effect", effect: "kingdom", nodeIds, centerNodeId, itemMovement: "forbidden" }];
  }
}

class BeastHunter extends HunterBase {
  get profile() { return ROSTER_HUNTER_PROFILES[1]; }
  get id() { return this.profile.id; }
  get code() { return this.profile.code; }
  get name() { return this.profile.name; }
  get description() { return this.profile.description; }
  get color() { return "red"; }
  move(context = {}) {
    const memory = memoryOf(context);
    const artifact = BEAST_ARTIFACT_IDS.includes(context.mimicArtifact)
      ? context.mimicArtifact : rollBeastArtifact(randomOf(context), context.artifactWeights);
    if (!artifact) return [];
    memory.lastRandomArtifact = artifact;
    memory.lastRandomArtifactOffered = !context.mimicArtifact;
    return mimicArtifactMoveCommands(context, this.position, artifact, "primary", this.name)
      .map((command) => command.type === "move" && !context.mimicArtifact ? { ...command, random: true } : command);
  }
}

export const ROSTER_HUNTER_PROFILES = Object.freeze([
  { id: "b1", code: "B-1", name: "“邪魔的利刃”", description: "每回合沿路线移动1格；以自身为中心封印周围8格。光环内禁用加工品，徒步可沿道路经过连续空地" },
  { id: "beast", code: "B-12", name: "“异兽”熔火蜗", description: "每回合可使用随机加工品进行移动" },
]);
export const ROSTER_HUNTER_CLASSES = Object.freeze([BladeHunter, BeastHunter]);
