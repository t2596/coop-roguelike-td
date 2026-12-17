// 无头 AI 对局模拟器：复用 src/sim 在 Node 里批量跑对局。
//
// 三个用途：
//   1. 验证 src/sim 不依赖 DOM（能跑通就说明逻辑层是干净的）
//   2. 平衡性：统计不同抽卡策略的通关率，找出明显失衡的卡
//   3. 回归测试：改完数值后跑一遍，确认没有把游戏改成必输或必赢
//
// 用法：
//   node tools/balance.mjs                 # 默认 100 局 × 5 策略
//   node tools/balance.mjs --runs 300
//   node tools/balance.mjs --seed 42
//   node tools/balance.mjs --verbose       # 打印单局过程
//   node tools/balance.mjs --coop 2        # 联机：2 人合作（1–4），只跑 balanced 策略
//   node tools/balance.mjs --coop 4 --runs 200
//   node tools/balance.mjs --coop 4 --map standard --runs 200   # 4 个人一起守单路图
//   node tools/balance.mjs --coop 2 --map coop3                # 2 个人守三路大图（更难）
//   node tools/balance.mjs --map serpent   # 换地图（standard / serpent / crossroads / gauntlet）
//   node tools/balance.mjs --only balanced --runs 150   # 只跑一个策略（调地图几何时快 6 倍）
//   node tools/balance.mjs --only balanced --runs 100 --recipe frostarrow --variant volley+frostburst
//        # 0.52.0 强制配方变种扫描（--variant classic 对照；只支持单机；默认 --fuse off）

import { Game } from '../src/sim/game.js';
import { CARD_BY_ID, SYNERGIES } from '../src/sim/cards.js';
import { TOWERS, TAGS, COOP, SHOP_ITEMS, HEROES, HERO_ORDER, TOWER_UNLOCK, MAX_TOWER_LEVEL, TOWER_TIER_MAX, FUSE_TIER, FUSE_TIER_MAX, EXAMS, EXAM_ORDER, ALL_BOSSES, MONSTERS, WAVES, ACTS, TOWER_BRANCHES, RECIPE_VARIANTS } from '../src/sim/config.js';
import { MAP_DEFS, COOP_GEO_HP } from '../src/sim/map.js';

const args = process.argv.slice(2);
function arg(name, def) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
}
const RUNS = Number(arg('runs', 100));
const SEED0 = Number(arg('seed', 1000));
const VERBOSE = args.includes('--verbose');
/** >0 时跑联机合作模拟（人数 = 路数），不走下面的单机流程 */
const COOP_N = Number(arg('coop', 0));
/**
 * 扫参用：临时覆盖 `COOP.hpByRatio[n]`（「N 人守 1 路」时的生命倍率），不改 config.js。例：--hpmul 2.1
 * 非整数 ratio（例如 3 人守 2 路 = 1.5）会在相邻两点之间插值，所以改一个点也会影响邻近场景。
 */
const HP_MUL_OVERRIDE = arg('hpmul', null);
/**
 * 用哪个英雄跑（0.11.0 多英雄）。默认 pyro —— 它的数值一行没改，
 * 所以不传 --hero 时的 6 策略通关率必须与 0.10.0 逐位相同（回归基线）。
 */
const HERO_ID = arg('hero', 'pyro');

/**
 * AI 是否优先拿「自己英雄的专属卡」（默认关）。
 * 关着时 AI 只按方向挑卡，看不到专属卡的存在 —— 这是刻意的：关掉才能让
 * pyro 的 6 策略通关率与旧版本逐位相同（回归基线）。
 * 想看专属卡的价值就加 `--exclusive on` 再跑一遍，两组对比即可。
 */
/**
 * 开局直接发这几张卡（逗号分隔 id），用来验收「这组卡到底有没有效果」。
 * 例：--grant volley,frost_arrow,rapid_shot --hero ranger
 *
 * ⚠️ 只看方向，不看大小：开局多发 3 张卡本身就能把通关率顶到 90%+（经济是指数放大的），
 * 所以**不要拿它的数字当平衡依据**。它只用来回答「这张卡是不是完全没用」。
 */
const GRANT = String(arg('grant', '')).split(',').filter(Boolean);

/**
 * 开局直接解锁某座塔（0.17.0，逗号分隔：sniper / emp / trap），不发卡、不给金币。
 *
 * 为什么要和 `--grant` 分开：解锁卡带「立即金币」，`--grant` 会把它也算进去，
 * 而开局多 200 金在复利下是巨大优势（实测 `--grant sniper_tower` 会给到 +34 点，
 * 其中塔本身只占 +5 左右）。所以：
 *   `--unlock sniper`  = 塔本身的强度
 *   `--grant sniper_tower` = 整张卡的价值（塔 + 金币）
 * 两个数都要看，混在一起就分不清是塔太强还是金币太多。
 */
const UNLOCK = String(arg('unlock', '')).split(',').filter(Boolean);
/**
 * 专精分支（0.51.0 · §4.8）：AI 默认选每座塔的 A 分支；B 对照 / smart 按考题选 / off 不选。
 * off 只用于量化「未选 / 选错专精损失多少」，不能当作默认基线。
 */
const BRANCH_MODE = String(arg('branch', 'A'));

/**
 * 配方塔变种强制入口（0.52.0 · §4.8.9）：
 *   --recipe <frostarrow|plaguecannon|siege|superconductor|magtrap>
 *   --variant <volley+frostburst|...|classic|auto>
 * 默认（不给 --variant）= 按当前 --branch 模式给源塔选专精；classic = 源塔不选专精（经典配方塔）。
 * 仅单机：AI 会自动解锁需要的源塔、升级到 P3，凑齐同等级的一对源塔后配方融合。
 */
const RECIPE_TYPE = arg('recipe', null);
const RECIPE_VARIANT = arg('variant', null);
let RECIPE_BRANCH_OVERRIDES = {};
let RECIPE_SKIP_TYPES = new Set();
if (RECIPE_TYPE) {
  if (COOP_N) throw new Error('--recipe 强制配方融合目前只支持单机（不要同时传 --coop）');
  if (!RECIPE_VARIANTS[RECIPE_TYPE]) {
    throw new Error(`--recipe 只能是 ${Object.keys(RECIPE_VARIANTS).join(' / ')}，收到 ${RECIPE_TYPE}`);
  }
  const sources = TOWERS[RECIPE_TYPE].sources;
  if (RECIPE_VARIANT === 'classic') {
    RECIPE_SKIP_TYPES = new Set(sources);
  } else if (RECIPE_VARIANT && RECIPE_VARIANT !== 'auto') {
    if (!RECIPE_VARIANTS[RECIPE_TYPE][RECIPE_VARIANT]) {
      throw new Error(`--variant 对 ${RECIPE_TYPE} 只能是 ${Object.keys(RECIPE_VARIANTS[RECIPE_TYPE]).join(' / ')} / classic / auto，收到 ${RECIPE_VARIANT}`);
    }
    const branches = RECIPE_VARIANT.split('+');
    sources.forEach((type, i) => {
      if (!TOWER_BRANCHES[type]?.[branches[i]]) {
        throw new Error(`--variant ${RECIPE_VARIANT} 与 ${RECIPE_TYPE} 的源塔顺序 ${sources.join('+')} 不匹配`);
      }
      RECIPE_BRANCH_OVERRIDES[type] = branches[i];
    });
  }
}

/**
 * AI 是否逛商店。默认开——商店是阶段四的核心系统，AI 不用它就等于没验证过。
 * `--shop off` 用来把「商店带来的变化」和「新增 2 张卡稀释卡池」分开归因。
 */
const USE_SHOP = arg('shop', 'on') !== 'off';

/** 建塔顺序：保证对空、对甲、对魔都有覆盖 */
const BUILD_ORDER = ['arrow', 'cannon', 'arrow', 'poison', 'ice', 'arrow', 'cannon', 'poison', 'arrow', 'ice', 'cannon', 'poison'];

/** 至少有几座塔之后才值得出辅助塔（太早出 = 160 金币零输出） */
const SUPPORT_MIN_TOWERS = 4;
/** 辅助塔至少要能罩住几座塔才建 */
const SUPPORT_MIN_COVER = 2;

/**
 * AI 的实际建塔顺序（0.17.0）：抽到解锁卡就把新塔插进第 3 位。
 *
 * 为什么必须插：不插的话「AI 从来不建新塔」，`--grant sniper_tower` 会显示
 * 「通关率毫无变化」——那是 AI 没建，不是卡没用。插在第 3 位意味着**一张解锁卡
 * 只占用 8 个塔位里的 1 个**，正好对应「玩家抽到一张开塔卡会试一座」的行为。
 */
function buildOrderFor(game, pid = 0) {
  const extra = game.unlockedTowers(pid).filter((t) => !BUILD_ORDER.includes(t));
  let out = BUILD_ORDER.slice();
  if (extra.length) out.splice(2, 0, ...extra);
  /**
   * 考题优先（0.38.0 · §7.6）：「AI 必须读考题标签调整出塔」——
   * 否则「对空考」里 AI 照样先堆炮塔，测出来的难度是**仪器的锅**，不是游戏的。
   * 只把「解锁了才有的塔」过滤掉（狙击塔没解锁时别硬塞）。
   */
  const exam = game.examFor ? game.examFor(game.wave) : null;
  if (exam && exam.aiOrder && exam.aiOrder.length) {
    const own = game.unlockedTowers(pid);
    const want = exam.aiOrder.filter((t) => own.includes(t));
    if (want.length) out = [...new Set([...want, ...out])];
  }
  return out;
}

/**
 * 塔位覆盖率打分：路径上落在 150px 内的采样点数量。
 * 地图是数据驱动的实例（见 CHANGELOG 0.5.0），所以按 map.id 缓存，
 * 不能像以前那样在模块加载时用模块级常量算一次。
 */
const slotScoreCache = new Map();
function slotScores(map) {
  const cached = slotScoreCache.get(map.id);
  if (cached) return cached;
  const out = [];
  for (const lane of map.lanes) {
    for (const s of lane.slots) {
      let n = 0;
      for (let d = 0; d <= lane.pathLen; d += 10) {
        const p = map.pointAt(lane.id, d);
        if (Math.hypot(p.x - s.x, p.y - s.y) <= 150) n++;
      }
      out.push({ id: s.id, score: n });
    }
  }
  // 分数相同按 id 升序，保证结果稳定可复现
  const sorted = out.sort((a, b) => b.score - a.score || a.id - b.id);
  slotScoreCache.set(map.id, sorted);
  return sorted;
}

function bestFreeSlot(game) {
  for (const s of slotScores(game.map)) {
    // 矿坑规则（0.34.0）：岩壁不是「空塔位」，要先开凿 —— 找不到就把它们跳过
    if (game.isRock && game.isRock(s.id)) continue;
    if (!game.towerAtSlot(s.id)) return game.map.slotById(s.id);
  }
  return null;
}

/**
 * 矿坑规则（0.34.0）的 AI：天然塔位用完之后，花钱开凿最便宜的一处岩壁。
 *
 * 时机是**刻意的**：只在「想建但没位置」时才挖，因为开凿（300–800）比一座塔还贵，
 * 早早挖出来只会拖慢发育。这也正好对应融合的反面 —— 一个花钱买位子、一个用输出换位子。
 */
function cheapestRock(game) {
  if (!game.isRock) return null;
  const rocks = game.map.slots.filter((s) => game.isRock(s.id));
  if (!rocks.length) return null;
  let best = null;
  for (const r of rocks) {
    const c = game.excavateCost(r.id);
    if (c !== null && (!best || c < best.cost)) best = { slot: r, cost: c };
  }
  return best;
}

function naturalSlots(game) {
  return game.map.slots.filter((s) => !s.rock).length;
}

/**
 * 辅助塔专用选位：能罩住最多已有塔的空塔位。
 * 辅助塔的价值来自光环，所以不能按「路径覆盖率」选——那是给输出塔用的。
 */
function bestSupportSlot(game) {
  let best = null;
  let bestN = 0;
  for (const s of game.map.slots) {
    if (game.towerAtSlot(s.id)) continue;
    if (game.isRock && game.isRock(s.id)) continue;
    let n = 0;
    for (const t of game.towers) {
      if (Math.hypot(t.x - s.x, t.y - s.y) <= TOWERS.support.range) n += 1;
    }
    if (n > bestN) {
      bestN = n;
      best = s;
    }
  }
  return bestN >= SUPPORT_MIN_COVER ? best : null;
}

/**
 * AI 会不会融合（0.33.0，§4.6 / §10.7 的硬要求：「AI 必须会融合，否则第二幕测出来的难度是假的」）。
 *
 *   off    不融合 —— 0.32.0 及以前的 AI 指纹，用来做对照
 *   late   塔位满了、而且有钱建下一座时才融（§4.6 的原话：「塔位有空时绝不融」）
 *   greedy 只要能融就融（含塔位还有空）—— 故意做的「坏策略」对照，
 *          用来验证「融合永远亏单体输出」这条设计意图是否真的成立
 *
 * 融合会改 AI 的塔阵，所以**指纹变了，基线数字必须重记**（§10.3）。
 */
/**
 * 锁定所有考题波为同一种标签（0.38.0）：用来给每个标签单独校准难度。
 * 例：--exam armor --only balanced --runs 150
 */
/**
 * 关掉「锻造卡替换制」（0.42.0）：用来做 A/B —— AI 不会配方融合，
 * 所以开着锻造卡时它拿到图纸就是废牌。`--forge off` 是干净基线。
 */
const FORGE_ON = arg('forge', 'on') !== 'off';

const EXAM_ID = arg('exam', null);
if (EXAM_ID && !EXAMS[EXAM_ID]) {
  throw new Error(`--exam 只能是 ${EXAM_ORDER.join(' / ')}，收到 ${EXAM_ID}`);
}

const FUSE_MODE = arg('fuse', RECIPE_TYPE ? 'off' : 'late');
if (!['off', 'late', 'greedy'].includes(FUSE_MODE)) {
  throw new Error(`--fuse 只能是 off / late / greedy，收到 ${FUSE_MODE}`);
}

/**
 * 找一对可以融的己方塔：同类型、同等级、且结果不超阶位上限。**优先融低级**（亏得少）。
 *
 * `gainOnly`：只接受「融合后有效阶位 P 会跨过质变线」的配对（P3 / 超阶 / 终极）。
 * 这条开关是实测逼出来的：无条件融低级的配对，在 Lv2（P2）+ Lv2 → Lv3（P4）时
 * 只是固定亏 25% 输出、什么也没换到（P4 没有新质变），白白拖低通关率。
 */
function fusePair(game, pid = 0, gainOnly = false) {
  const mine = game.towers.filter(
    (t) => t.owner === pid && t.level + 1 <= TOWER_TIER_MAX,
  );
  if (mine.length < 2) return null;
  const levels = [...new Set(mine.map((t) => t.level))].sort((a, b) => a - b);
  for (const lv of levels) {
    const group = mine.filter((t) => t.level === lv);
    for (const t of group) {
      const partner = group.find((x) => x !== t && x.type === t.type);
      if (!partner) continue;
      if (!gainOnly) return [t, partner];
      const pBefore = game.towerTier(t);
      const pAfter = Math.min(FUSE_TIER_MAX, game.fuseResultLevel(t) + (t.fused || 0) + 1);
      const crosses = [FUSE_TIER.lv3, FUSE_TIER.super, FUSE_TIER.ult].some(
        (line) => pBefore < line && pAfter >= line,
      );
      if (crosses) return [t, partner];
    }
  }
  return null;
}

/** greedy 模式：只看「能不能融」，完全不管塔位有没有空（对照用的坏策略） */
function greedyFuse(game, pid = 0) {
  let n = 0;
  while (n++ < 12) {
    const pair = fusePair(game, pid);
    if (!pair || !game.fuse(pair[0].id, pair[1].id, pid).ok) break;
  }
}

/**
 * 专精分支选择（0.51.0 · §4.8）：AI 不能「不选」——否则新系统在仪器里等于不存在。
 * A = 每塔第一项，B = 第二项，smart = 按本波考题挑（没有就退回 A）；off 仅作对照。
 */
function aiPickBranches(game, pid = game.viewPid) {
  const exam = game.examFor ? game.examFor(game.wave) : null;
  const examId = exam?.id || '';
  const smartMap = {
    armor:     { arrow: 'pierce', cannon: 'heavy', ice: 'shatter', poison: 'corrode', sniper: 'mark', emp: 'overload', support: 'focus', trap: 'recycle' },
    air:       { arrow: 'volley', cannon: 'cluster', ice: 'shatter', poison: 'spread', sniper: 'mark', emp: 'chain', support: 'wide', trap: 'recycle' },
    swarm:     { arrow: 'volley', cannon: 'cluster', ice: 'frostburst', poison: 'spread', sniper: 'mark', emp: 'chain', support: 'wide', trap: 'recycle' },
    control:   { arrow: 'volley', cannon: 'cluster', ice: 'frostburst', poison: 'spread', sniper: 'mark', emp: 'overload', support: 'wide', trap: 'farpush' },
    structure: { arrow: 'pierce', cannon: 'heavy', ice: 'shatter', poison: 'corrode', sniper: 'execute', emp: 'overload', support: 'focus', trap: 'farpush' },
    econ:      { arrow: 'pierce', cannon: 'heavy', ice: 'shatter', poison: 'corrode', sniper: 'execute', emp: 'overload', support: 'focus', trap: 'recycle' },
  };
  for (const t of game.towers) {
    if (t.owner !== pid || t.branch != null || !game.towerHasBranches(t)) continue;
    if (RECIPE_TYPE && RECIPE_SKIP_TYPES.has(t.type)) continue;
    if (game.towerTier(t) < FUSE_TIER.lv3) continue;
    const cfg = TOWER_BRANCHES[t.type];
    if (!cfg) continue;
    const keys = Object.keys(cfg);
    const override = RECIPE_TYPE ? RECIPE_BRANCH_OVERRIDES[t.type] : null;
    if (BRANCH_MODE === 'off' && !override) continue;
    let want = override || (BRANCH_MODE === 'B' ? keys[1] : keys[0]);
    if (!override && BRANCH_MODE === 'smart') {
      const smart = smartMap[examId]?.[t.type];
      if (smart && cfg[smart]) want = smart;
    }
    game.pickBranch(t.id, want, pid);
  }
}

/** 强制配方融合（0.52.0 · §4.8.9）：凑齐一对 P≥3 且同等级的源塔后融合一次；变种由源专精自动决定 */
function aiForceRecipe(game, pid = 0) {
  if (!RECIPE_TYPE) return;
  if (game.towers.some((t) => t.owner === pid && t.type === RECIPE_TYPE)) return;
  const [aType, bType] = TOWERS[RECIPE_TYPE].sources;
  const own = game.towers.filter((t) => t.owner === pid && !t.crafted);
  const as = own.filter((t) => t.type === aType && game.towerTier(t) >= FUSE_TIER.lv3);
  const bs = own.filter((t) => t.type === bType && game.towerTier(t) >= FUSE_TIER.lv3);
  for (const a of as) {
    const b = bs.find((x) => x.level === a.level);
    if (b && game.fuse(a.id, b.id, pid).ok) return;
  }
}

function aiPrep(game, strategy = 'balanced') {
  const reserve = game.wave <= 5 ? 250 : 0;
  const order = buildOrderFor(game, game.viewPid);

  // 辅助塔：等塔阵成型后优先补，且必须能罩住至少 SUPPORT_MIN_COVER 座塔。
  // 必须放在主建塔循环之前——主循环会把塔位一口气填到上限，之后就没有空位了。
  const hasSupport = game.towers.some((t) => t.type === 'support');
  if (
    !hasSupport &&
    game.towers.length >= SUPPORT_MIN_TOWERS &&
    game.towers.length < game.mods.build.slotCap
  ) {
    const slot = bestSupportSlot(game);
    if (slot && game.gold - game.buildCost('support') >= reserve) {
      game.build(slot.id, 'support');
    }
  }

  // greedy：只要能融就融（塔位还有空也融），这是对照用的坏策略
  if (FUSE_MODE === 'greedy') greedyFuse(game, game.viewPid);

  // 建塔 → （可选）融合腾位 → 再建塔。late 只在「塔位已满」时才动手，且**每次备战最多融一次**。
  //
  // ⚠️ 「最多一次」不是省事，是实测出来的：一开始写成「只要满了就融、融完再建、再融」，
  // 一局融了 16 次，通关率 62.7% → **52.0%**。原因是每次融合都固定亏 20–29% 单体输出，
  // 反复「建两座 → 融成一座 → 再建两座」等于把钱反复过一遍 20% 的手续费。
  // §4.6 的意图是「腾一个位子去建**新东西**」，一次备战腾一个位子就够，融第二对只是白亏。
  const buildToCap = () => {
    while (game.towers.length < game.mods.build.slotCap) {
      const type = order[game.towers.length % order.length];
      const slot = bestFreeSlot(game);
      if (!slot) break;
      if (game.gold - game.buildCost(type) < reserve) break;
      if (!game.build(slot.id, type).ok) break;
    }
  };
  buildToCap();
  // 矿坑（0.34.0）：天然塔位用完了、钱也够，就开凿一处岩壁再建
  if (game.hasRule && game.hasRule('mine') && game.towers.length >= naturalSlots(game)) {
    const rock = cheapestRock(game);
    if (rock && game.gold - rock.cost >= reserve + 100) {
      if (game.excavate(rock.slot.id).ok) buildToCap();
    }
  }
  if (FUSE_MODE === 'late' && game.towers.length >= game.mods.build.slotCap) {
    const nextType = order[game.towers.length % order.length];
    if (game.gold - game.buildCost(nextType) >= reserve) {
      const pair = fusePair(game, game.viewPid, true);
      if (pair && game.fuse(pair[0].id, pair[1].id).ok) buildToCap();
    }
  }

  // 塔阵先建好，再看商店：建塔与升级是硬需求，购物只花「剩下的钱」
  let guard = 0;
  while (guard++ < 30) {
    const cand = game.towers.filter((t) => t.level < MAX_TOWER_LEVEL).sort((a, b) => a.level - b.level)[0];
    if (!cand) break;
    const cost = game.upgradeCost(cand);
    if (game.gold - cost < reserve) break;
    if (!game.upgrade(cand.id).ok) break;
  }

  aiPickBranches(game, game.viewPid);
  aiForceRecipe(game, game.viewPid);
  aiShop(game, strategy);
}

/** 各策略的购物偏好（按优先级排列；买不到就跳下一种） */
const SHOP_PREF = {
  hero: ['scroll_hero', 'relic_heart', 'gear_power', 'gear_speed', 'scroll_any', 'reroll_pass'],
  tower: ['gear_power', 'gear_speed', 'slot_deed', 'scroll_tower', 'scroll_any', 'reroll_pass'],
  /**
   * 纯经济流的购物偏好（0.18.0 审计时修过，0.19.0 加了「重铸秘卷」）。
   *
   * 原先是 `['slot_deed','scroll_econ','reroll_pass','gear_power','scroll_tower']`：
   * `reroll_pass` 排在 `gear_power` 前面，可 AI **从来不用重随**（`aiDraft` 不调 `reroll()`），
   * 于是它每局花 ~110 金币买一张废纸；`scroll_econ` 又只会开出更多钱。
   * 实测这版偏好把 econ 的通关率压在 14.3%（对照 balanced 55.7），
   * 改成「钱能变成战力的顺序」后是 26.7% —— 差的这 12 个点全是**测量工具**的锅，不是数值的锅。
   *
   * `scroll_any`（0.19.0）放在最后一位：它是**兜底的钱包出口**，前面的东西买不起/卖光了才会买它。
   * 这条同时也是「经济流的金币该往哪花」的答案：先塔位、再乘区、最后把剩下的钱换成卡。
   */
  econ: ['slot_deed', 'gear_power', 'scroll_tower', 'gear_speed', 'scroll_hero', 'scroll_any', 'scroll_econ'],
  balanced: ['gear_power', 'gear_speed', 'slot_deed', 'scroll_tower', 'scroll_hero', 'scroll_any', 'scroll_econ'],
  random: ['scroll_tower', 'scroll_hero', 'gear_power', 'slot_deed', 'scroll_any', 'scroll_econ'],
  synergy: ['scroll_tower', 'scroll_hero', 'scroll_econ', 'gear_power', 'scroll_any', 'reroll_pass'],
};

/**
 * AI 逛商店：每波最多买 2 件，且不把金币花到 reserve 以下。
 * 只买偏好列表里的东西，所以「买了什么」本身也是平衡数据的一部分。
 */
function aiShop(game, strategy = 'balanced') {
  if (!USE_SHOP || game.phase !== 'prep' || !game.shop) return;
  const pref = SHOP_PREF[strategy] || SHOP_PREF.balanced;
  const reserve = game.wave <= 5 ? 250 : 0;
  for (let n = 0; n < 2; n++) {
    const items = game.shop.items;
    let idx = -1;
    for (const id of pref) {
      idx = items.findIndex((o) => o.id === id && o.stock > 0);
      if (idx >= 0) break;
    }
    if (idx < 0) return;
    const it = SHOP_ITEMS[items[idx].id];
    if (game.gold - game.shopPrice(it) < reserve) return;
    if (!game.buyShopItem(idx).ok) return;
  }
}

function aiHero(game) {
  const h = game.hero;
  if (h.dead) return;
  if (game.phase === 'combat') {
    const m = game.findTarget(h.x, h.y, 9999, true);
    if (m) game.moveHero(m.x, m.y - 45);
    game.cast('q');
    game.cast('w');
    // 大招（0.14.0）：AI 也放，否则「玩家会点大招」这件事在平衡数据里不存在。
    // 与 Q / W 一样是「好了就放」——它本来就不是手动决策的模型，只是个代理玩家。
    game.cast('r');
  }
}

const STRATEGY_PREF = {
  hero: ['hero', 'tower', 'econ'],
  tower: ['tower', 'hero', 'econ'],
  econ: ['econ', 'tower', 'hero'],
  balanced: ['econ', 'tower', 'hero'],
  random: null,
  synergy: null,
};

/**
 * 羁绊策略：优先拿「离下一档最近」的标签的卡。
 * 用来验证凑羁绊是不是无脑最优——如果它明显碾压 balanced，说明羁绊数值给多了。
 */
function synergyPick(game) {
  const opts = game.draft;
  let best = opts[0];
  let bestScore = -1;
  for (const id of opts) {
    const c = CARD_BY_ID[id];
    let score = 0;
    for (const t of c.tags) {
      const syn = SYNERGIES.find((s) => s.tag === t);
      if (!syn) continue;
      const have = game.tagCount[t] || 0;
      const next = syn.tiers.find((x) => x.need > have);
      // 差 1 张就能升档的标签优先级最高
      score = Math.max(score, next ? 10 - (next.need - have) : 3);
    }
    if (score > bestScore) {
      bestScore = score;
      best = id;
    }
  }
  return best;
}

function aiDraft(game, strategy, rngSeed) {
  const opts = game.draft;
  if (!opts || !opts.length) return;
  let pick = opts[0];
  if (strategy === 'random') {
    pick = opts[Math.floor((rngSeed * 7919 + game.tickCount) % opts.length)];
  } else if (strategy === 'synergy') {
    pick = synergyPick(game);
  } else {
    const pref = strategy === 'balanced' && game.wave > 3
      ? ['tower', 'hero', 'econ']
      : STRATEGY_PREF[strategy];
    for (const d of pref) {
      const id = opts.find((c) => CARD_BY_ID[c].dir === d);
      if (id) {
        pick = id;
        break;
      }
    }
  }
  // 0.50.0：图纸卡已整体去掉（配方全开），这里不再需要 AI 躲开 bp_* 的补丁。
  game.pickCard(pick);
}

/**
 * 跑哪张地图（0.13.0 多地图）。默认 standard —— 不传时与之前逐位相同。
 * 例：--map gauntlet --runs 300
 * ⚠️ 不同地图的通关率**不可直接比较**（路径长度 / 塔位数 / 覆盖率都不同，
 *    见 CHANGELOG 0.13.0 的「决策」），它只用来确认每张图都有可玩的难度。
 */
/**
 * 大招扫参（0.14.0）：在不改 config.js 的前提下临时改大招的冷却 / 伤害倍率。
 * 例：--ultcd 120 --ultdmg 0.7 → 三个英雄的大招冷却都改成 120 秒、伤害 ×0.7
 * 只用于找数值，定值之后要写回 config.js 的 HEROES[x].abilities.r。
 */
const ULT_CD = arg('ultcd', null);
const ULT_DMG = arg('ultdmg', null);
if (ULT_CD !== null || ULT_DMG !== null) {
  for (const id of HERO_ORDER) {
    const r = HEROES[id].abilities.r;
    if (!r) continue;
    if (ULT_CD !== null) r.cd = Number(ULT_CD);
    if (ULT_DMG !== null) {
      const mul = Number(ULT_DMG);
      // 大招的伤害挂在英雄攻击力上（dmgMul / dpsMul），不是固定值
      if (r.dmgMul) r.dmgMul = Number((r.dmgMul * mul).toFixed(2));
      if (r.dpsMul) r.dpsMul = Number((r.dpsMul * mul).toFixed(2));
      if (r.dmg) r.dmg = Math.round(r.dmg * mul);
      if (r.dps) r.dps = Math.round(r.dps * mul);
    }
  }
}

/**
 * 跑哪个模式（0.16.0）。默认 standard；0.22.0 起也认 plus。
 * 例：--mode endless --only balanced --runs 60
 *     --mode plus --runs 300            # 单机双路（路数由模式决定，`--map` 会被忽略）
 * 无尽没有通关率，看的是「撑到第几波」；Plus 有通关率，看的是「双路守不守得住」。
 */
const MODE_ID = arg('mode', 'standard');
const ENDLESS = MODE_ID === 'endless';

const MAP_ID = arg('map', 'standard');

/**
 * 强制这一局打哪只 Boss（0.29.0）。默认 null = 按 seed 抽（平衡基线用的就是这条）。
 * 例：--boss brood --only balanced --runs 150     # 单看虫母有多难
 *     --boss void  --only tower    --runs 150
 * 三只的「有效难度」差多少，只能这样一只一只量，不能看混在一起的通关率。
 */
const BOSS_ID = arg('boss', null);
if (BOSS_ID && !ALL_BOSSES.includes(BOSS_ID)) throw new Error(`--boss 只能是 ${ALL_BOSSES.join(' / ')}，收到 ${BOSS_ID}`);

/**
 * 临时整体缩放 Boss 基础生命（0.49.6 扫「第 10 波 Boss 是否过难」时加的）。
 * 例：--only balanced --runs 300 --bosshp 0.7
 * 只改本进程内的 `MONSTERS[id].hp`，定值后写回 `src/sim/config.js`。
 * ⚠️ 同时影响第 10 / 15 / 20 波的所有 Boss；要只调第一幕得另加波次系数。
 */
const BOSS_HP_MUL = arg('bosshp', null);
if (BOSS_HP_MUL !== null) {
  for (const id of ALL_BOSSES) MONSTERS[id].hp = Math.max(1, Math.round(MONSTERS[id].hp * Number(BOSS_HP_MUL)));
  console.log(`（--bosshp：Boss 基础生命 ×${BOSS_HP_MUL}）`);
}

/**
 * 只改第一幕 Boss 的生命折扣（0.49.6）。
 * 例：--only balanced --runs 300 --act1boss 0.6
 * 对应 `ACTS[0].bossHpMul`（生产默认 0.5）；第二幕 Boss 不受影响。
 */
const ACT1_BOSS = arg('act1boss', null);
if (ACT1_BOSS !== null) {
  ACTS[0].bossHpMul = Number(ACT1_BOSS);
  console.log(`（--act1boss：第一幕 Boss 生命 ×${ACT1_BOSS}）`);
}

/**
 * 临时改第 10 波的编排（0.49.6 扫「Boss 被小怪挡住」时加的）。
 *   --w10 solo    只有 Boss（与第 15 / 20 波的 Boss 波一致）
 *   --w10 light   4 只小兵 + Boss（保留一点波次感，但不再用 18 只小怪挡枪）
 * 只影响本进程的 WAVES[9]；定值后要写回 src/sim/config.js。
 */
const W10_MODE = arg('w10', null);
if (W10_MODE) {
  if (W10_MODE === 'solo') {
    WAVES[9] = [{ type: 'boss', count: 1, interval: 0, delay: 0 }];
  } else if (W10_MODE === 'light') {
    WAVES[9] = [
      { type: 'grunt', count: 4, interval: 1.2, delay: 0 },
      { type: 'boss', count: 1, interval: 0, delay: 4 },
    ];
  } else {
    throw new Error(`--w10 只支持 solo / light，收到 ${W10_MODE}`);
  }
  console.log(`（--w10：第 10 波编排切到 ${W10_MODE}）`);
}

/**
 * 临时缩放第 9 波精英的基础生命（0.49.9 扫「Boss 削完精英反而更强」时加的）。
 * 例：--only balanced --runs 300 --elitehp 0.75
 * 只改本进程内的 `MONSTERS.elite.hp`，定值后写回 `src/sim/config.js`。
 */
const ELITE_HP_MUL = arg('elitehp', null);
if (ELITE_HP_MUL !== null) {
  MONSTERS.elite.hp = Math.max(1, Math.round(MONSTERS.elite.hp * Number(ELITE_HP_MUL)));
  console.log(`（--elitehp：第 9 波精英基础生命 ×${ELITE_HP_MUL}）`);
}

/**
 * 从 JSON 文件读一张地图定义，注册成 `custom` 再跑（0.13.0 调地图几何时用）。
 * 例：--mapdef %TEMP%\map.json  →  等价于 --map custom
 * 只在开发时用：正式地图都写在 src/sim/map.js 的 MAP_DEFS 里。
 */
const MAPDEF_FILE = arg('mapdef', null);
if (MAPDEF_FILE) {
  const { readFileSync } = await import('node:fs');
  MAP_DEFS.custom = JSON.parse(readFileSync(MAPDEF_FILE, 'utf8'));
}
/**
 * 临时覆盖某张地图的 `hpMul`（0.14.0 加大招后重调地图难度时加的）。
 * 例：--map gauntlet --maphp 0.95
 * 只用于找数值，定值之后要写回 src/sim/map.js 的 MAP_DEFS[x].hpMul。
 */
const MAP_HP = arg('maphp', null);
if (MAP_HP !== null) {
  const target = MAPDEF_FILE ? 'custom' : MAP_ID;
  if (!MAP_DEFS[target]) throw new Error(`--maphp 找不到地图：${target}`);
  MAP_DEFS[target].hpMul = Number(MAP_HP);
}

/**
 * 临时覆盖**联机大图**（coop2/3/4）的几何生命倍率（0.49.2 联机曲线重扫时加的）。
 * 例：--coop 3 --coophp 1.3
 * `coopMapDef(n)` 生成的图不在 MAP_DEFS 里，所以 `--maphp` 够不着它们。
 * 只用于找数值，定值之后要写回 `src/sim/map.js` 的 `coopMapDef` 里。
 */
const COOP_HP = arg('coophp', null);
if (COOP_HP !== null) {
  COOP_GEO_HP.override = Number(COOP_HP);
  console.log(`（--coophp：联机大图几何生命倍率临时设为 ${COOP_HP}）`);
}

/**
 * 摘掉地图规则再跑（0.34.0，§10.6 的验收方法：「新图先摘掉规则跑一遍，
 * 确认难度变化确实来自规则」）。
 * 只影响本次进程内的地图定义，不改 src/。
 */
const NO_RULES = args.includes('--norules');
if (NO_RULES) {
  for (const id of Object.keys(MAP_DEFS)) delete MAP_DEFS[id].rules;
  console.log('（--norules：已摘掉所有地图规则）');
}

const MAP_RUN = MAPDEF_FILE ? 'custom' : MAP_ID;

function runOne(seed, strategy) {
  const game = new Game({ seed, hero: HERO_ID, map: MAP_RUN, mode: MODE_ID, boss: BOSS_ID, noForge: !FORGE_ON });
  if (EXAM_ID) game.forceExam(EXAM_ID);
  // --unlock：只解锁，不发卡、不给金币（测塔本身的强度）
  for (const tower of UNLOCK) {
    const cardId = TOWER_UNLOCK[tower];
    if (!cardId) throw new Error(`--unlock 里有未知塔：${tower}`);
    game.owned[cardId] = 1;
  }
  /** 强制配方融合（0.52.0）：自动解锁需要的源塔（狙击 / 电磁 / 陷阱），不改变金币与卡牌 */
  if (RECIPE_TYPE) {
    for (const srcType of TOWERS[RECIPE_TYPE].sources) {
      const cardId = TOWER_UNLOCK[srcType];
      if (cardId) game.owned[cardId] = 1;
    }
  }
  // --grant：开局直接发牌（验收单卡强度用，不影响默认基线）
  // 走 applyCardTo 而不是 c.apply()：塔卡的「建设经费」是在 applyCardTo 里统一发的（0.21.0），
  // 直接调 apply 会漏掉那笔钱，测出来的塔卡价值会偏低。
  for (const id of GRANT) {
    if (!CARD_BY_ID[id]) throw new Error(`--grant 里有未知卡：${id}`);
    game.applyCardTo(0, id);
  }
  if (GRANT.length) game.syncSynergy(0);
  let guard = 0;
  /**
   * 每波开始时的快照（--trace 用）：钱 / 基地血 / 塔数 / 等级和 / 累计漏怪。
   * 存在 game 上而不是返回值里，这样老的调用方一行都不用改。
   */
  game.waveLog = [];
  /**
   * Boss 诊断（0.49.6）：第 10 / 15 / 20 波分别记录击杀 / 漏过 / 漏血。
   * 用户反馈「第 10 波 Boss 必定掉血」，需要知道是第一幕 Boss 的问题，还是所有 Boss 都这样。
   */
  game.bossWaves = {
    10: { killed: 0, leaked: 0, dmg: 0 },
    15: { killed: 0, leaked: 0, dmg: 0 },
    20: { killed: 0, leaked: 0, dmg: 0 },
  };
  /** 第 9 波精英诊断（0.49.9）：只有一只精英，单独量它是否比第 10 波 Boss 还硬 */
  game.elite9 = { killed: 0, leaked: 0, dmg: 0 };
  let lastWave = 0;
  while (game.phase !== 'victory' && game.phase !== 'defeat' && guard++ < 200000) {
    if (game.phase === 'prep' && game.wave !== lastWave) {
      lastWave = game.wave;
      game.waveLog.push({
        wave: game.wave,
        gold: game.gold,
        hp: game.baseHp,
        towers: game.towers.length,
        levels: game.towers.reduce((a, t) => a + t.level, 0),
        leaks: game.stats.leaks,
      });
    }
    if (game.phase === 'prep') {
      aiPrep(game, strategy);
      game.readyUp();
    } else if (game.phase === 'draft') {
      aiDraft(game, strategy, seed);
    }
    aiHero(game);
    game.tick();
    // 事件在下一次 tick 前必须消费掉；这里读取 10 / 15 / 20 波的 Boss 结果。
    const bossWave = game.bossWaves[game.wave];
    if (bossWave) {
      for (const ev of game.events) {
        if (ev.t === 'death' && ev.boss) bossWave.killed += 1;
        else if (ev.t === 'leak' && ALL_BOSSES.includes(ev.monsterType)) {
          bossWave.leaked += 1;
          bossWave.dmg += ev.dmg || 0;
        }
      }
    }
    if (game.wave === 9) {
      for (const ev of game.events) {
        if (ev.t === 'death' && ev.monsterType === 'elite') game.elite9.killed += 1;
        else if (ev.t === 'leak' && ev.monsterType === 'elite') {
          game.elite9.leaked += 1;
          game.elite9.dmg += ev.dmg || 0;
        }
      }
    }
    game.events.length = 0;
    if (VERBOSE && game.tickCount % 100 === 0) {
      console.log(
        `  t=${game.time.toFixed(1)} wave=${game.wave} phase=${game.phase} gold=${game.gold} ` +
          `base=${game.baseHp} towers=${game.towers.length} monsters=${game.monsters.length}`,
      );
    }
  }
  /** 两幕诊断（0.47.0 · ⑤-c）：这一局有没有活过第一幕（第 10 波） */
  game.reachedAct2 = game.wave > 10 || game.result === 'victory' && game.wave >= 10;
  return game;
}
// ═══════════════════════════ 联机合作模拟（--coop N） ═══════════════════════════
//
// 联机和单机的差别只有三处，AI 相应调整：
//   1. 每人只能在自己那路建塔 / 升级 → 选位与升级都限定 lane / owner
//   2. 金币是共享池 → 轮流花，按波次轮换先后手，避免 0 号永远先花
//   3. 英雄默认守自己那路（跨路支援是玩家技巧，基线里不假设）
// 选卡沿用单机策略，只是把视角切到该玩家再调 aiDraft。

/**
 * 找一个空塔位：**先自己那一路，再其他路**（0.31.0 塔位全队共享）。
 *
 * ⚠️ 以前只在「自己那一路」找。共享地图之后 3/4 个人守 1 路时，多出来的玩家
 * 拿着钱却找不到空位 → 金币全烂在池子里，模拟出来的难度是假的
 * （实测同一套数值 3 人 47% / 4 人 69%，就是因为 4 人反而多一个「会升级自己塔」的人）。
 * 这是测量工具的 bug，不是游戏难度。
 */
function freeSlot(game, lane) {
  const scores = slotScores(game.map);
  for (const s of scores) {
    const slot = game.map.slotById(s.id);
    if (game.isRock && game.isRock(s.id)) continue;
    if (slot.lane === lane && !game.towerAtSlot(s.id)) return slot;
  }
  for (const s of scores) {
    if (game.isRock && game.isRock(s.id)) continue;
    if (!game.towerAtSlot(s.id)) return game.map.slotById(s.id);
  }
  return null;
}

function bestSupportSlotIn(game, pid) {
  const lane = game.players[pid].lane;
  let best = null;
  let bestN = 0;
  // 配置位时同样允许跨路（0.31.0）；仍然优先自己那一路
  for (const s of game.map.slots) {
    if (game.towerAtSlot(s.id)) continue;
    if (game.isRock && game.isRock(s.id)) continue;
    let n = 0;
    for (const t of game.towers) {
      if (t.owner === pid && Math.hypot(t.x - s.x, t.y - s.y) <= TOWERS.support.range) n += 1;
    }
    const bonus = s.lane === lane ? 0.25 : 0;
    if (n + bonus > bestN) {
      bestN = n + bonus;
      best = s;
    }
  }
  return bestN >= SUPPORT_MIN_COVER ? best : null;
}

function aiPrepFor(game, pid, strategy = 'balanced') {
  const prev = game.viewPid;
  game.viewPid = pid; // 兼容访问器（mods / canBuild 等）跟着视角走
  const p = game.players[pid];
  const reserve = game.wave <= 5 ? 250 : 0;
  const order = buildOrderFor(game, pid);

  const hasSupport = game.towers.some((t) => t.type === 'support' && t.owner === pid);
  if (!hasSupport && game.towerCountOf(pid) >= SUPPORT_MIN_TOWERS && game.towerCountOf(pid) < p.mods.build.slotCap) {
    const slot = bestSupportSlotIn(game, pid);
    if (slot && game.gold - game.buildCost('support') >= reserve) game.build(slot.id, 'support', pid);
  }

  // greedy：只要能融就融（对照用）
  if (FUSE_MODE === 'greedy') greedyFuse(game, pid);

  // 建塔 → （可选）融合腾位 → 再建塔；late 只在「自己的塔位已满」时动手，
  // 且每次备战最多融一次（理由见单机 aiPrep 的注释：反复融 = 反复交 20% 手续费）。
  const buildToCap = () => {
    while (game.towerCountOf(pid) < p.mods.build.slotCap) {
      const type = order[game.towerCountOf(pid) % order.length];
      const slot = freeSlot(game, p.lane);
      if (!slot) break;
      if (game.gold - game.buildCost(type) < reserve) break;
      if (!game.build(slot.id, type, pid).ok) break;
    }
  };
  buildToCap();
  // 矿坑（0.34.0）：与单机同一条规则（天然塔位用完再挖）
  if (game.hasRule && game.hasRule('mine') && game.towerCountOf(pid) >= naturalSlots(game)) {
    const rock = cheapestRock(game);
    if (rock && game.gold - rock.cost >= reserve + 100) {
      if (game.excavate(rock.slot.id, pid).ok) buildToCap();
    }
  }
  // ⚠️ 联机的「满」和单机不是同一件事：单机自己的 8 座上限 = 唯一的紧约束，
  // 而联机的地图有 12 路 × N 张塔位（coop2 = 24 个位子），自己的 8 座上限先撞上。
  // 这时融合只能把两座换成一座 + 再建一座（同样的金币、少 20% 输出），对**团队**是纯亏。
  // 真正值得融的时机是「地图上一个空位都没有」——那时腾位才是加产能。
  // 实测：按「自己的上限满了就融」写，联机 2/3/4 人从 68.7 / 67.7 / 70.0 掉到 67.0 / 63.7 / 65.0。
  const mapFull = !freeSlot(game, p.lane);
  if (FUSE_MODE === 'late' && mapFull && game.towerCountOf(pid) >= p.mods.build.slotCap) {
    const nextType = order[game.towerCountOf(pid) % order.length];
    if (game.gold - game.buildCost(nextType) >= reserve) {
      const pair = fusePair(game, pid, true);
      if (pair && game.fuse(pair[0].id, pair[1].id, pid).ok) buildToCap();
    }
  }
  // 商店放在升级之后：升级的每金币收益高于商品，真人也是「先升完再花剩下的」
  let guard = 0;
  while (guard++ < 30) {
    const cand = game.towers.filter((t) => t.owner === pid && t.level < MAX_TOWER_LEVEL).sort((a, b) => a.level - b.level)[0];
    if (!cand) break;
    const cost = game.upgradeCost(cand);
    if (game.gold - cost < reserve) break;
    if (!game.upgrade(cand.id, pid).ok) break;
  }
  aiPickBranches(game, pid);
  // 商店：货架全队共享，谁先逛谁买（viewPid 已切到 pid，价格与限购按他算）
  aiShop(game, strategy);
  game.viewPid = prev;
}

function aiHeroFor(game, pid) {
  const p = game.players[pid];
  const h = p.hero;
  if (h.dead || game.phase !== 'combat') return;
  const lane = game.map.lanes[p.lane];
  let best = null;
  let bestProg = -1;
  for (const m of game.monsters) {
    if (m.dead || m.lane !== p.lane) continue;
    const prog = m.dist / lane.pathLen;
    if (prog > bestProg) {
      best = m;
      bestProg = prog;
    }
  }
  if (best) game.moveHero(best.x, best.y - 45, pid);
  game.cast('q', pid);
  game.cast('w', pid);
  // 大招（0.18.0 补上）：单机的 aiHero 从 0.14.0 起就会放 R，联机这份一直漏着。
  // 结果联机 1–4 人常年比单机低 15 个点左右，被误读成「联机偏难」——其实是**测量工具少了一个按钮**。
  game.cast('r', pid);
}

function runCoop(seed, strategy, n, mapId) {
  const names = Array.from({ length: n }, (_, i) => `P${i + 1}`);
  const game = new Game({ seed, players: names, heroes: names.map(() => HERO_ID), boss: BOSS_ID, map: mapId });
  if (EXAM_ID) game.forceExam(EXAM_ID);
  let guard = 0;
  while (game.phase !== 'victory' && game.phase !== 'defeat' && guard++ < 400000) {
    if (game.phase === 'prep') {
      // 共享金币池：按波次轮换花销顺序
      for (let k = 0; k < n; k++) aiPrepFor(game, (k + game.wave) % n, strategy);
      for (let pid = 0; pid < n; pid++) game.readyUp(pid);
    } else if (game.phase === 'draft') {
      for (let pid = 0; pid < n; pid++) {
        if (game.players[pid].draftDone) continue;
        const prev = game.viewPid;
        game.viewPid = pid;
        aiDraft(game, strategy, seed + pid);
        game.viewPid = prev;
      }
    }
    for (let pid = 0; pid < n; pid++) aiHeroFor(game, pid);
    game.tick();
    game.events.length = 0;
    if (VERBOSE && game.tickCount % 200 === 0) {
      console.log(
        `  t=${game.time.toFixed(1)} wave=${game.wave} phase=${game.phase} gold=${game.gold} ` +
          `base=${game.baseHp} towers=${game.towers.length} monsters=${game.monsters.length}`,
      );
    }
  }
  return game;
}

function runCoopMain() {
  const n = COOP_N;
  const strategy = 'balanced';
  if (HP_MUL_OVERRIDE !== null) COOP.hpByRatio[COOP_N] = Number(HP_MUL_OVERRIDE);
  /**
   * 联机默认用「人数 = 路数」的多人大图（coop2/3/4），这样能和 0.29.0 的旧基线直接对比；
   * 想测「大家一起守一张单机图」就显式给 `--map standard` 之类。
   */
  const mapId = arg('map', `coop${Math.min(4, Math.max(2, n))}`);
  const probe = new Game({ seed: SEED0, players: Array.from({ length: n }, (_, i) => `P${i + 1}`), map: mapId });
  const t0 = Date.now();
  let wins = 0;
  let waveSum = 0;
  let hpSum = 0;
  let timeSum = 0;
  let goldSum = 0;
  let levelSum = 0;
  let towerSum = 0;
  let fuseSum = 0;
  const shareSum = new Array(n).fill(0);
  const usage = {};
  /** 两幕诊断（0.49.2）：联机同样有 20 波两幕，需要单独看「过第一幕 / 二幕条件通关」 */
  let reachedAct2 = 0;
  let wonAfterAct2 = 0;
  let act2Waves = 0;

  for (let i = 0; i < RUNS; i++) {
    const g = runCoop(SEED0 + i, strategy, n, mapId);
    const reached = g.wave > 10 || (g.result === 'victory' && g.wave >= 10);
    if (reached) {
      reachedAct2 += 1;
      act2Waves += Math.max(0, g.wave - 10);
      if (g.result === 'victory') wonAfterAct2 += 1;
    }
    if (g.result === 'victory') wins++;
    waveSum += g.wave;
    hpSum += g.baseHp;
    timeSum += g.time;
    goldSum += g.stats.goldEarned;
    towerSum += g.towers.length;
    fuseSum += g.stats.fuses || 0;
    levelSum += g.towers.reduce((a, t) => a + t.level, 0);
    for (const r of g.contribution()) shareSum[r.pid] += r.share;
    for (const t of g.towers) usage[t.type] = (usage[t.type] || 0) + 1;
  }

  console.log(
    `\n联机模拟：${RUNS} 局 × ${n} 人（${strategy} 策略），英雄 ${HERO_ID}，地图 ${mapId}（${probe.laneCount} 路），` +
      `怪物生命 ×${probe.coopHpMul.toFixed(2)}（地图 ×${probe.map.hpMul}），` +
      `基地 ${probe.baseHp} 血，融合 ${FUSE_MODE}，耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s\n`,
  );
  console.log(`通关率        ${((wins / RUNS) * 100).toFixed(1)}%`);
  console.log(`平均到达波次  ${(waveSum / RUNS).toFixed(2)} / ${probe.waveMax}`);
  console.log(`平均剩余基地  ${(hpSum / RUNS).toFixed(1)} / ${probe.baseHp}`);
  console.log(`平均时长      ${(timeSum / RUNS / 60).toFixed(1)} min`);
  console.log(
    `两幕诊断      过第一幕 ${((reachedAct2 / RUNS) * 100).toFixed(1)}%  过一幕后的通关率 ${
      reachedAct2 ? ((wonAfterAct2 / reachedAct2) * 100).toFixed(1) : '0.0'
    }%  第二幕平均多走 ${reachedAct2 ? (act2Waves / reachedAct2).toFixed(2) : '0.00'} 波`,
  );
  // 人均指标：判断「资源是否按人数线性放大」最直接的证据。
  // 如果联机设计是对的，这三行在 1/2/3/4 人之间应该基本持平。
  console.log(`\n人均累计收入  ${(goldSum / RUNS / n).toFixed(0)}`);
  console.log(`人均塔数      ${(towerSum / RUNS / n).toFixed(2)}`);
  console.log(`人均塔等级和  ${(levelSum / RUNS / n).toFixed(2)}`);
  console.log(`场均融合次数  ${(fuseSum / RUNS).toFixed(2)}`);
  console.log(`\n平均贡献占比  ${shareSum.map((s, i) => `P${i + 1} ${((s / RUNS) * 100).toFixed(1)}%`).join('　')}`);
  console.log('\n塔类型分布（全部局）：');
  for (const [k, v] of Object.entries(usage).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${TOWERS[k].name}  ${v}`);
  }
  console.log('\n参考：单机 balanced 300 局通关率见 --runs 300（0.49.1 实测 42.7%）。');
  console.log('联机人数越多每人分到的金币越少，但怪也更多路——目标是各人数通关率都在 45%–75%。');
  console.log('偏离太多：人数 = 路数时调 src/sim/map.js 的 coopMapDef 几何倍率（扫参用 --coophp）；');
  console.log('人数 ≠ 路数时调 src/sim/config.js 的 COOP.hpByRatio（扫参用 --hpmul）。\n');
}

// ═══════════════════════════ 单机主流程 ═══════════════════════════

function runSolo() {
/**
 * 只跑指定策略（逗号分隔）。调地图几何 / 单张卡时 6 个策略里只看 balanced 就够了，
 * 6 倍时间省下来能让「改一次跑一次」的循环快得多（0.13.0 调地图时加的）。
 * 例：--only balanced --runs 150 --map serpent
 */
const ONLY = String(arg('only', '')).split(',').filter(Boolean);
const STRATEGIES = ONLY.length ? ONLY : ['balanced', 'hero', 'tower', 'econ', 'random', 'synergy'];
for (const s of STRATEGIES) {
  if (!STRATEGY_PREF.hasOwnProperty(s)) throw new Error(`--only 里有未知策略：${s}`);
}
const t0 = Date.now();
const summary = [];

for (const strategy of STRATEGIES) {
  let wins = 0;
  let waveSum = 0;
  let hpSum = 0;
  let timeSum = 0;
  let killsSum = 0;
  /** Boss 诊断（0.49.6）：第 10 / 15 / 20 波的击杀 / 漏过 / 漏血 */
  const bossStats = {
    10: { runs: 0, killed: 0, leaked: 0, dmg: 0 },
    15: { runs: 0, killed: 0, leaked: 0, dmg: 0 },
    20: { runs: 0, killed: 0, leaked: 0, dmg: 0 },
  };
  const eliteStats = { runs: 0, killed: 0, leaked: 0, dmg: 0 };
  /** 两幕诊断（0.47.0 · ⑤-c）：活过第一幕的局数 / 其中的通关数 / 第二幕平均多走几波 */
  let reachedAct2 = 0;
  let wonAfterAct2 = 0;
  let act2Waves = 0;
  /** 诊断用（--stats）：钱到底赚了多少、花到哪去了、塔堆到什么程度 */
  const st = {
    earned: 0, spent: 0, towers: 0, levels: 0, shop: 0, leaks: 0, cards: 0, heroLv: 0, fuses: 0, shopItems: {},
  };
  /**
   * AI 指纹（0.18.0）：把前 N 局的「逐波状态」哈希成一个数。
   *
   * 为什么需要它：0.17.0 的基线审计发现，AI 的单个常数（`reserve`）就能让 balanced 的通关率
   * 在 37%–69% 之间摆动，而文档里从来没有记录过「这一版用的是哪个 AI」。
   * 于是「70.3 → 55.7」这种差异根本分不清是游戏变了还是测量工具变了。
   * 指纹覆盖 金币 / 基地血 / 塔数 / 等级和 —— 只要 AI 的任何决策、或 sim 的任何数值变了，指纹就变。
   * **跨版本比较通关率之前，先对一下指纹。**
   */
  let fp = 0x811c9dc5;
  const mix = (n) => {
    fp ^= n >>> 0;
    fp = Math.imul(fp, 0x01000193) >>> 0;
  };
  /** 无尽模式：只有「撑到第几波」有意义，所以把每局的波次都留着算中位数 / 最好成绩 */
  const waves = [];
  for (let i = 0; i < RUNS; i++) {
    const g = runOne(SEED0 + i, strategy);
    if (g.result === 'victory') wins++;
    /**
     * 两幕诊断（0.47.0 · §10.7 的 ⑤-c）：记录「有多少局活过了第一幕」以及
     * **第二幕的条件通关率** —— 第二幕太软 / 太硬，只有这个数看得出来。
     */
    if (g.reachedAct2) reachedAct2++;
    if (g.reachedAct2 && g.result === 'victory') wonAfterAct2++;
    act2Waves += Math.max(0, g.wave - 10);
    for (const w of [10, 15, 20]) {
      if (g.wave < w) continue;
      bossStats[w].runs += 1;
      bossStats[w].killed += g.bossWaves?.[w]?.killed || 0;
      bossStats[w].leaked += g.bossWaves?.[w]?.leaked || 0;
      bossStats[w].dmg += g.bossWaves?.[w]?.dmg || 0;
    }
    if (g.wave >= 9) {
      eliteStats.runs += 1;
      eliteStats.killed += g.elite9?.killed || 0;
      eliteStats.leaked += g.elite9?.leaked || 0;
      eliteStats.dmg += g.elite9?.dmg || 0;
    }
    waveSum += g.wave;
    hpSum += g.baseHp;
    timeSum += g.time;
    killsSum += g.stats.kills;
    waves.push(g.wave);
    for (const w of g.waveLog || []) {
      mix(w.wave);
      mix(Math.round(w.gold));
      mix(Math.round(w.hp * 10));
      mix(Math.round(w.towers * 10));
      mix(Math.round(w.levels * 10));
    }
    st.earned += g.stats.goldEarned;
    st.fuses += g.stats.fuses || 0;
    st.towers += g.towers.length;
    st.leaks += g.stats.leaks;
    for (const t of g.towers) st.levels += t.level;
    for (const p of g.players) {
      st.heroLv += p.hero.level;
      st.spent += p.stats.goldSpent;
      st.cards += p.stats.cardsPicked || 0;
      for (const [id, n] of Object.entries(p.shopBought || {})) {
        st.shop += n;
        st.shopItems[id] = (st.shopItems[id] || 0) + n;
      }
    }
  }
  waves.sort((a, b) => a - b);
  summary.push({
    strategy,
    winRate: (wins / RUNS) * 100,
    /** 两幕诊断（0.47.0 · ⑤-c）：过了第一幕的比例 / 过一幕之后的通关率 / 第二幕平均多走几波 */
    act2Rate: (reachedAct2 / RUNS) * 100,
    act2Win: reachedAct2 > 0 ? (wonAfterAct2 / reachedAct2) * 100 : 0,
    act2Waves: reachedAct2 > 0 ? act2Waves / reachedAct2 : 0,
    bossWaves: bossStats,
    elite9: eliteStats,
    avgWave: waveSum / RUNS,
    midWave: waves[Math.floor(waves.length / 2)] ?? 0,
    bestWave: waves[waves.length - 1] ?? 0,
    avgBaseHp: hpSum / RUNS,
    avgMinutes: timeSum / RUNS / 60,
    avgKills: killsSum / RUNS,
    stats: {
      earned: st.earned / RUNS,
      spent: st.spent / RUNS,
      towers: st.towers / RUNS,
      levels: st.levels / RUNS,
      shop: st.shop / RUNS,
      shopItems: st.shopItems,
      cards: st.cards / RUNS,
      heroLv: st.heroLv / RUNS,
      fuses: st.fuses / RUNS,
      fp: fp.toString(16).padStart(8, '0'),
      leaks: st.leaks / RUNS,
    },
  });
}

console.log(`\n模拟完成：${RUNS} 局 × ${STRATEGIES.length} 策略（英雄 ${HERO_ID}，地图 ${MAP_RUN}，模式 ${MODE_ID}，融合 ${FUSE_MODE}${BOSS_ID ? `，Boss ${BOSS_ID}` : ""}），耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s\n`);
if (ENDLESS) {
  console.log('策略        撑到波次(均/中/最好)  平均剩余基地  平均时长   平均击杀');
  for (const s of summary) {
    console.log(
      `${s.strategy.padEnd(11)} ${s.avgWave.toFixed(1).padStart(8)} / ${String(s.midWave).padStart(2)} / ${String(s.bestWave).padStart(3)}   ` +
        `${s.avgBaseHp.toFixed(1).padStart(10)}   ${s.avgMinutes.toFixed(1).padStart(6)}min   ${s.avgKills.toFixed(0).padStart(7)}`,
    );
  }
  console.log('\n无尽模式没有「通关率」：所有局都会在第 N 波被基地血量归零终结。');
  console.log('参考：balanced 平均 15–25 波算正常；低于 12 波说明第一波高潮来得太早，高于 35 波说明曲线太平。\n');
} else {
  console.log('策略        通关率    平均到达波次  平均剩余基地  平均时长   平均击杀');
  for (const s of summary) {
    console.log(
      `${s.strategy.padEnd(11)} ${s.winRate.toFixed(1).padStart(5)}%   ${s.avgWave.toFixed(2).padStart(10)}   ` +
        `${s.avgBaseHp.toFixed(1).padStart(10)}   ${s.avgMinutes.toFixed(1).padStart(6)}min   ${s.avgKills.toFixed(0).padStart(7)}`,
    );
  }
  console.log('\n参考区间：balanced 应该在 40%–75% 之间；单一极端策略明显更低。');
  console.log('全部为 0% 或全部为 100% 都说明数值失衡，先调 src/sim/config.js。\n');
  /**
   * 两幕诊断（0.47.0 · ⑤-c）：`通关率` 是「20 波全过」，它混了第一幕和第二幕两件事。
   * 这里把它拆开：**过了第 10 波的局里有多少通关** —— 这才是第二幕曲线的体检指标。
   */
  if (MODE_ID === 'standard' || MODE_ID === 'plus') {
    console.log('两幕诊断     过第一幕   过一幕后的通关率   第二幕平均多走');
    for (const s of summary) {
      console.log(
        `${s.strategy.padEnd(11)} ${s.act2Rate.toFixed(1).padStart(6)}%   ${s.act2Win.toFixed(1).padStart(13)}%   ${s.act2Waves.toFixed(2).padStart(10)} 波`,
      );
    }
    console.log('参考：过一幕后的通关率 55%–75% 算「第二幕有存在感但不劝退」；>85% 说明第二幕太软。\n');
    /**
     * 第 10 波 Boss 单独看（0.49.6）：它跟「过第一幕」不是同一件事 ——
     * 很多局是「过了第 10 波但 Boss 漏进家」，用户体感就是「Boss 打不死、必定掉血」。
     */
    console.log('Boss 诊断     到达该波的局   击杀率   漏过率   平均漏血/局');
    for (const s of summary) {
      for (const w of [10, 15, 20]) {
        const b = s.bossWaves[w];
        const n = b.runs || 0;
        console.log(
          `${(w === 10 ? s.strategy : '').padEnd(11)} 第 ${String(w).padStart(2)} 波 ${String(n).padStart(8)}   ` +
            `${n ? ((b.killed / n) * 100).toFixed(1).padStart(5) : '  0.0'}%   ` +
            `${n ? ((b.leaked / n) * 100).toFixed(1).padStart(5) : '  0.0'}%   ${(n ? b.dmg / n : 0).toFixed(2).padStart(10)}`,
        );
      }
    }
    console.log('参考：击杀率 < 60% 或漏过率 > 35% 说明 Boss 对当前玩家强度太硬（0.49.6 起因用户反馈加入这项诊断）。\n');
    /** 第 9 波精英（0.49.9）：用户反馈「第 10 波 Boss 削完反而第 9 波精英更强」 */
    console.log('第 9 波精英  到达 9 波的局   击杀率   漏过率   平均漏血/局');
    for (const s of summary) {
      const e = s.elite9 || {};
      const n = e.runs || 0;
      console.log(
        `${s.strategy.padEnd(11)} ${String(n).padStart(10)}   ` +
          `${n ? ((e.killed / n) * 100).toFixed(1).padStart(5) : '  0.0'}%   ` +
          `${n ? ((e.leaked / n) * 100).toFixed(1).padStart(5) : '  0.0'}%   ${(n ? e.dmg / n : 0).toFixed(2).padStart(10)}`,
      );
    }
    console.log('');
  }
}

// --stats：资源流向诊断（0.18.0 审基线漂移时加的）。
// 通关率只说「谁强谁弱」，说不清「为什么」；这张表把「赚了多少 / 花了多少 / 塔堆到几级 / 商店买了几件」摊开，
// 才能区分「钱不够」「钱花不出去」「花的钱没转化成战力」三种完全不同的病因。
if (args.includes('--stats')) {
  console.log('策略        累计收入  已花掉  塔数  等级和  融合  商店件  漏怪  卡数  英雄级  AI指纹');
  for (const s of summary) {
    const d = s.stats;
    console.log(
      `${s.strategy.padEnd(11)} ${d.earned.toFixed(0).padStart(8)} ${d.spent.toFixed(0).padStart(7)} ` +
        `${d.towers.toFixed(2).padStart(5)} ${d.levels.toFixed(2).padStart(7)} ${d.fuses.toFixed(2).padStart(5)} ` +
        `${d.shop.toFixed(2).padStart(7)} ` +
        `${d.leaks.toFixed(1).padStart(5)} ${d.cards.toFixed(1).padStart(5)} ${d.heroLv.toFixed(1).padStart(6)}  ${d.fp}`,
    );
  }
  console.log('');
  console.log('商店购买明细（件/局）：');
  const allIds = new Set();
  for (const s of summary) for (const id of Object.keys(s.stats.shopItems)) allIds.add(id);
  const cols = [...allIds];
  console.log(`策略        ${cols.map((c) => (SHOP_ITEMS[c] ? SHOP_ITEMS[c].name : c).padStart(8)).join('')}`);
  for (const s of summary) {
    console.log(
      s.strategy.padEnd(11) + cols.map((c) => ((s.stats.shopItems[c] || 0) / RUNS).toFixed(2).padStart(8)).join(''),
    );
  }
  console.log('');
}

// --trace：逐波均值（哪一波开始掉血 / 塔堆到几级）。审「为什么这个策略输」时比总通关率有用得多。
if (args.includes('--trace')) {
  const row = String(arg('trace', STRATEGIES[0]));
  const acc = new Map();
  for (let i = 0; i < RUNS; i++) {
    const g = runOne(SEED0 + i, row);
    for (const w of g.waveLog || []) {
      const a = acc.get(w.wave) || { n: 0, gold: 0, hp: 0, towers: 0, levels: 0, leaks: 0 };
      a.n += 1;
      a.gold += w.gold;
      a.hp += w.hp;
      a.towers += w.towers;
      a.levels += w.levels;
      a.leaks += w.leaks;
      acc.set(w.wave, a);
    }
  }
  console.log(`\n逐波均值（策略 ${row}，${RUNS} 局）：`);
  console.log('波次   到达局数   金币   基地血   塔数   等级和   累计漏怪');
  for (const [w, a] of [...acc.entries()].sort((x, y) => x[0] - y[0])) {
    console.log(
      `${String(w).padStart(3)} ${String(a.n).padStart(9)} ${(a.gold / a.n).toFixed(0).padStart(7)} ` +
        `${(a.hp / a.n).toFixed(1).padStart(7)} ${(a.towers / a.n).toFixed(2).padStart(6)} ` +
        `${(a.levels / a.n).toFixed(2).padStart(7)} ${(a.leaks / a.n).toFixed(1).padStart(9)}`,
    );
  }
  console.log('');
}

// 塔类型使用统计（辅助判断塔系是否都有存在价值）
const usage = {};
const shopUsage = {};
for (let i = 0; i < Math.min(RUNS, 30); i++) {
  const g = runOne(SEED0 + i, 'balanced');
  for (const t of g.towers) usage[t.type] = (usage[t.type] || 0) + 1;
  for (const p of g.players) {
    for (const [id, n] of Object.entries(p.shopBought || {})) shopUsage[id] = (shopUsage[id] || 0) + n;
  }
}
console.log('前 30 局 balanced 策略的塔类型分布：');
for (const [k, v] of Object.entries(usage).sort((a, b) => b[1] - a[1])) {
  console.log(`  ${TOWERS[k].name}  ${v}`);
}
// 商店使用率：全 0 说明 AI 根本不买（等于商店没被验证），
// 某件商品远高于其它说明定价过低。零/极高都要警惕。
console.log(`\n前 30 局 balanced 策略的商店购买（${USE_SHOP ? '已开启' : '已关闭 --shop off'}）：`);
const shopRows = Object.entries(shopUsage).sort((a, b) => b[1] - a[1]);
if (!shopRows.length) console.log('  （没有购买记录）');
for (const [id, v] of shopRows) {
  console.log(`  ${SHOP_ITEMS[id] ? SHOP_ITEMS[id].name : id}  ${(v / 30).toFixed(2)} 件/局`);
}
}

if (COOP_N > 0) runCoopMain();
else runSolo();
