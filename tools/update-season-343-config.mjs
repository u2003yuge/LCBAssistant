import { readFileSync, writeFileSync } from "node:fs";

const hunterPath = new URL("../config/hunter.json", import.meta.url);
const ratePath = new URL("../config/hunter-rates.json", import.meta.url);
const config = JSON.parse(readFileSync(hunterPath, "utf8"));
config.schemaVersion = 5;
config.description = "老缠杯#4黑流树海追猎赛季追猎者配置。grade 可填 S/A/B/C；名称不带等级编号。数字楼层候选池按敌人动作素材父文件夹生成；第一层安全，第六层固定三只猎犬。";
config.excludedHunterIds = ["a9", "c8"];
const hunters = config.hunters;
const add = {
  b1: ["B", "“邪魔的利刃”", "每回合沿路线移动1格；持续在自身周围8格的地块覆盖国度，玩家处于国度地块内时无法使用加工品进行移动"],
  zuba: ["C", "祖巴伊达姆，从往昔来", "每回合沿路线移动1格；祖拜尔在心中随机设定一个明日方舟干员为谜底，每回合玩家可提问并在行动力耗尽前猜测"],
  fang: ["C", "“老尖牙”", "每回合沿路线移动1格；每第3回合可以夺取玩家一件加工品"],
  beast: ["C", "“异兽”熔火蜗", "在玩家回合开始前抽取本回合行动。30% 概率徒步，沿道路移动一格；其余 70% 按权重抽取加工品。"],
  corpse: ["C", "裹骸死士", "每回合沿路线移动1格，初始同时出场3只；隐匿，位置对玩家不可见"],
  lorentz: ["A", "洛伦茨，扰动之谬", "不移动，出现在地图中央；向上发射一道激光，每回合顺时针旋转45度"],
  summoner: ["A", "“召毁者”", "不移动；在场上随机5个地块召唤隐藏的高能源石虫，玩家进入藏有高能源石虫的地块时视为被追猎"],
  "black-snake": ["A", "“不死的黑蛇”", "不移动；第1回合开始每3回合在最左一列地块召唤不息恶火，不息恶火每回合向右移动一列"],
  "death-will": ["A", "“死志的凝结”", "初始位置与玩家关于地图中心对称；之后每回合根据玩家当前步数的行列位移向量反向移动，保留地图空格位置；第3回合开始后额外生成一只猎犬proto，死志的凝结被追猎时视为玩家被追猎"],
  terminal: ["A", "“终始”", "不移动；第1回合开始每3回合在最上一行召唤信息洪流，信息洪流每回合向下移动一行"],
  mechanist: ["A", "“Mechanist”，机械之心/结构性原理", "机械师每回合沿路线移动1格<br/>第1回合开始后每2回合随机选择一个地块，下回合对其释放工程学十字星，玩家处于该地块同行或同列时视为被追猎<br/>结构性原理每回合沿路线移动0格<br/>每经过一回合移动格数+1"],
};
for (const [id, [grade, name, description]] of Object.entries(add)) {
  if (!hunters[id]) hunters[id] = { grade, name, displayName: name, description };
}
if (!hunters.s) hunters.s = { grade: "A", name: "“某种存在”", displayName: "“某种存在”", description: "无视地形持续以一定速度靠近玩家；当玩家处于战斗中时移动速度大幅降低，抵达玩家位置5秒后，视为玩家信息丢失，直接结束游戏；出场时会屏蔽主持人与解说员的声音。" };

// The animation folder is the canonical visible name. Derive it from the
// imported source paths so regenerating the season config cannot restore old
// rank-prefixed or hand-entered aliases.
const assetManifest = JSON.parse(readFileSync(new URL("../config/assets.json", import.meta.url), "utf8"));
function visitSourceAssets(value, visit) {
  if (!value || typeof value !== "object") return;
  if (typeof value.sourceAsset === "string") visit(value.sourceAsset.replaceAll("\\", "/"));
  Object.values(value).forEach((child) => visitSourceAssets(child, visit));
}
function sourceFolders(id) {
  const folders = new Set();
  visitSourceAssets(assetManifest.enemies?.[id], (source) => {
    const match = source.match(/^(?:[2-5]|论外)\/([^/]+)/);
    if (match) folders.add(match[1]);
  });
  return folders;
}
function sourceFloor(id) {
  let floor = null;
  visitSourceAssets(assetManifest.enemies?.[id], (source) => {
    const match = source.match(/^([2-5])\/[^/]+/);
    if (!floor && match) floor = match[1];
  });
  return floor;
}
for (const [id, entry] of Object.entries(hunters)) {
  const folder = sourceFolders(id).values().next().value;
  if (!folder) continue;
  entry.name = folder;
  entry.displayName = folder;
}
writeFileSync(hunterPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");

const rates = JSON.parse(readFileSync(ratePath, "utf8"));
rates.schemaVersion = 4;
rates.description = "候选池严格按敌人动作下的数字文件夹划分。第一层安全；第六层固定三只猎犬 proto。";
rates.disabledHunterIds = [];
rates.floorPools = Object.fromEntries(["2", "3", "4", "5"].map((floor) => [floor,
  Object.keys(hunters).filter((id) => !config.excludedHunterIds.includes(id)
    && (sourceFloor(id) === floor || id === "b5"))
]));
for (const [floor, ids] of Object.entries(rates.floorPools)) {
  if (!ids.length) throw new Error(`第 ${floor} 层没有从对应素材目录识别到候选追猎者`);
}
writeFileSync(ratePath, `${JSON.stringify(rates, null, 2)}\n`, "utf8");
