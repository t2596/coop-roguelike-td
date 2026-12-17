// 游戏核心：状态机 + 20 tick/s 推进 + 全部指令方法。
//
// 铁律（见 docs/HANDOFF.md §3）：
//   1. 本文件不得 import 任何 DOM / Canvas 相关内容，必须能在 Node 里直接运行。
//   2. 所有随机走 rng.js，禁止 Math.random()。
//   3. 外界只能通过指令方法修改状态，指令内部做合法性校验（阶段三起由服务器调用）。
//
// ── 阶段三：多玩家（设计文档 §8）──
//   · 人数 = 路数。每名玩家一个英雄、守一路、有一套自己的卡牌 build。
//   · 金币是一个共享池子；基地血量共享；波次节奏共享。
//   · 卡牌作用域：英雄卡 → 个人；塔卡 → 只强化自己那路的塔；资源卡 → 全队池子且数值 ÷N。
//   · 所有指令都带一个「发起者 pid」，服务器权威模式下由服务器填，客户端不能伪造。
//
// ── 兼容层（为什么还留着 hero / mods / draft 这些字段）──
//   单机与测试（tools/selftest.mjs、balance.mjs）大量直接读写 game.hero / game.mods /
//   game.draft。它们现在是对「当前视角玩家 viewPid」的转发访问器：
//   单机 viewPid 恒为 0，所以旧代码与旧断言逐位不变；联机客户端把 viewPid 设成自己的 pid。
//   **sim 内部一律用 this.players[i]，不要用兼容访问器**——否则多玩家下会串号。

import {
  DT,
  ECON,
  BASE_HP,
  PHASE_TIME,
  HP_GROWTH,
  HERO,
  HEROES,
  HERO_ORDER,
  COMMANDER_RADIUS,
  TOWERS,
  TOWER_ORDER,
  BASE_TOWER_ORDER,
  TOWER_UNLOCK,
  TOWER_LEVEL_MUL,
  TOWER_LEVEL_RANGE,
  TOWER_UPGRADE_COST,
  MAX_TOWER_LEVEL,
  TOWER_TIER_MAX,
  FUSE_TIER,
  TOWER_SUPER,
  RELICS,
  BOSS_LOOT,
  RELIC_MAX,
  RELIC_BOX,
  REFORGE,
  RARITY_LADDER,
  FUSION_CORE,
  FUSE_TIER_MAX,
  TOWER_CARD_COST_MUL,
  TOWER_LV3,
  TOWER_BRANCHES,
  RECIPE_VARIANTS,
  TRAP_IMMUNE,
  SUPPORT_LEVEL,
  ARROW_BURN,
  CANNON_SLOW,
  VENOM_ICE,
  SACRIFICE,
  AFTERIMAGE,
  KILLSTREAK,
  SNOWBALL,
  SYNERGY_FX,
  HERO_CARD,
  MONSTERS,
  BOSS_ORDER,
  MELEE_RADIUS,
  TRAITS,
  ELITE_TRAIT_POOL,
  ELITE_TRAIT_COUNT,
  WAVES,
  RARITY,
  MODES,
  COOP,
  SHOP,
  SHOP_ITEMS,
  SHOP_ORDER,
  MAP_RULES,
  ACTS,
  actOf,
  INTERMISSION,
  ACT2_EXAM_WAVES,
  ACT2_BOSS_WAVES,
  RECIPES,
  recipeKey,
  RECIPE_OPEN,
  AMPLIFIER_ID,
  isCombatTower,
  BOSS_PHASES,
  ALL_BOSSES,
  NECRO,
  BOG_AURA,
  TAXMAN,
  WARPER,
  AEGIS,
  PAUSER,
  EXAMS,
  EXAM_ORDER,
  EXAM_COUNT_MUL,
  EXAM_SKELETON,
  EXAM_WAVES,
  PHASE_INVULN,
  VOID_DECOY,
  HIDDEN_MAX_RANGE,
  SHIELD,
  EATER,
  SILENCER,
  THIEF,
} from './config.js';
import { createMap, coopMapDef, resolveMapDef, dist2, MAP_DEFS } from './map.js';
import { CARDS, CARD_BY_ID, DIR_ORDER, SYNERGIES } from './cards.js';
import { makeRng } from './rng.js';

const ok = () => ({ ok: true });
const fail = (reason) => ({ ok: false, reason });

/**
 * 跨人融合的卡牌合并规则（0.49.7 · §4.7）：
 * - 乘区（dmgMul / atkSpeedMul / rangeMul / ...）按「额外部分相加」：1 + (A−1) + (B−1)。
 *   两边各 +50% → +100%，而不是 ×2.25；这是最容易向玩家解释的「两份图纸都生效」。
 * - 加法区（毒层数 / 连锁 / Boss 伤 / 减速加成 / ...）直接相加。
 * - 布尔（毒扩散 / 灼烧爆炸 / ...）取或；`poisonBurst` 这类对象取拥有者的那份，避免叠两次。
 * - `controlMul` 是**地图规则**（沼泽 0.5），不是玩家卡，跳过。
 */
const TOWER_MOD_ADD = new Set([
  'iceSlowBonus',
  'iceSlowDurBonus',
  'poisonMaxStacks',
  'bossDmg',
  'trapExtraTargets',
  'chainExtra',
  'arrowVolley',
  'slowBonus',
]);
const TOWER_MOD_SKIP = new Set(['controlMul']);

/**
 * 把编排表里的「占位 Boss」（`type: 'boss'`）换成这一波真正的 Boss（0.29.0）。
 * `WAVES` 是共享常量、不能就地改，所以每次派生时复制一份。
 */
function withBoss(groups, type) {
  return groups.map((g) => (g.type === 'boss' ? { ...g, type } : g));
}

/**
 * 解析模式：默认 standard；未启用的模式直接抛错，
 * 避免「参数写了但玩法没实现」时被误当成能玩。
 */
function resolveMode(modeId) {
  const id = modeId || 'standard';
  const mode = MODES[id];
  if (!mode) throw new Error(`未知模式：${id}`);
  if (!mode.enabled) throw new Error(`模式「${mode.name}」尚未实现（enabled: false）`);
  return mode;
}

/**
 * 共享金币池随人数放大（设计文档 §8.2）。
 * 每路都出完整一波 → 赏金收入天然 ×N；起始金币、每波结算奖励、利息上限跟着 ×N，
 * 经济卡再 ÷N，三类卡的相对价值就和单机一致。1 人局原样返回。
 */
function scaleEcon(econ, n) {
  if (n <= 1) return econ;
  return {
    ...econ,
    startGold: econ.startGold * n,
    waveBase: econ.waveBase * n,
    wavePerWave: econ.wavePerWave * n,
    interestCap: econ.interestCap * n,
  };
}

/**
 * 联机怪物生命倍率（0.31.0）：按 `ratio = 玩家数 / 路数` 在 `COOP.hpByRatio` 里插值。
 * ratio ≤ 1（人 ≤ 路）返回 1 —— 那种情况下的难度由地图自己的 `hpMul` 表达。
 * 表只有 1–4 的整数点，非整数（例如 3 人守 2 路 → 1.5）就在相邻两点之间线性插值。
 */
function coopHpFor(ratio) {
  const key = Math.max(1, Math.min(4, ratio));
  const lo = Math.floor(key);
  const hi = Math.min(4, lo + 1);
  const a = COOP.hpByRatio[lo] ?? 1;
  const b = COOP.hpByRatio[hi] ?? a;
  return a + (b - a) * (key - lo);
}

/** 个人 mods：英雄卡改 hero，塔卡改 tower / build，命运骰子改 draft */
function makePlayerMods(econ) {
  return {
    hero: {
      atkMul: 1,
      hpMul: 1,
      speedMul: 1,
      cdMul: 1,
      critChance: 0,
      critMul: 2.5,
      lifesteal: 0,
      lowHpDmg: 0,
      killBountyMul: 1,
      splitFireball: false,
      chainLightning: false,
      meteor: false,
      commanderAura: 0,
      summon: false,
      cloneAtkMul: 0.5,
      // —— 0.6.0 新增 ——
      /** 「猎手」：对精英与 Boss 的伤害加成 */
      eliteDmg: 0,
      /** 「破甲之刃」：英雄伤害无视的护甲 / 魔抗比例 */
      armorPen: 0,
      /** 「残影步」：移动后攻速加成 */
      afterimage: false,
      /** 「时光沙漏」：复活时间倍率 */
      reviveMul: 1,
      /** 「献祭光环」 */
      sacrifice: false,
      /** 「守护图腾」：每波免死一次 */
      totem: false,
      /** 「无尽潜能」：等级上限 +N 与每级成长倍率 */
      levelCapBonus: 0,
      perLevelMul: 1,
      // —— 0.43.0 卡池扩充（§10.7 的 ⑤-b）——
      /** 对残血目标（<25%）的伤害加成（处决） */
      executeDmg: 0,
      /** 照明半径倍率（侦察，迷雾图） */
      lightMul: 1,
      /** 站定加伤（战斗专注） */
      standDmg: 0,
      /** 复活后攻速（再起） */
      reviveHaste: 0,
      /** 大招冷却倍率（蓄能） */
      ultCdMul: 1,
      /** 受伤后加伤（血偿） */
      hurtDmg: 0,
      /** 连击加伤（连击） */
      comboDmg: 0,
      /** 压制领域：英雄周围敌人减速 */
      slowAura: false,
      /** 「守护」羁绊 III：英雄承伤倍率 */
      dmgTakenMul: 1,
      // —— 0.12.0 英雄专属卡（只有对应英雄能抽到，见 cards.js 的 heroOnly）——
      /** 游侠「齐射」：多重射击额外箭数 */
      multishotExtra: 0,
      /** 游侠「霜矢」：箭雨附带减速 */
      rainSlow: false,
      /** 游侠「箭幕」类卡：箭雨范围倍率 / 持续加时 */
      rainRadiusMul: 1,
      rainDurExtra: 0,
      /** 游侠「连射」：普攻额外射一箭的几率 */
      extraShotChance: 0,
      /** 守卫「余震」：震地后留下减速区域 */
      quakeCrater: false,
      /** 守卫「怒吼」：战吼持续加时 */
      roarDurExtra: 0,
      /** 守卫「重锤」：普攻击晕几率 */
      stunChance: 0,
    },
    tower: {
      arrowDmgMul: 1,
      cannonRadiusMul: 1,
      iceSlowBonus: 0,
      iceSlowDurBonus: 0,
      atkSpeedMul: 1,
      rangeMul: 1,
      /** 0.9.0「锋刃符文」：所有塔的伤害倍率（不含毒塔的毒伤，毒伤走 poisonDmgMul） */
      dmgMul: 1,
      arrowBurn: false,
      cannonSlow: false,
      poisonMaxStacks: 0,
      poisonSpread: false,
      arrowDouble: false,
      resonance: false,
      resonanceMul: 1.4,
      // —— 0.6.0 新增 ——
      /** 「烈焰」羁绊 I：灼烧伤害倍率 */
      burnMul: 1,
      /** 「烈焰」羁绊 II：灼烧中的敌人死亡爆炸 */
      burnExplode: false,
      /** 「霜冻」羁绊 I：全局减速加成（对冰塔与冰霜炮弹都生效） */
      slowBonus: 0,
      /** 「霜冻」羁绊 II：被减速敌人死亡冻结周围 */
      frostNova: false,
      /** 「剧毒」羁绊 I：毒伤倍率 */
      poisonDmgMul: 1,
      /** 「剧毒冰刺」：冰塔命中叠毒 */
      venomIce: false,
      /** 「超载」：辅助塔光环倍率与是否作用于英雄 */
      supportAuraMul: 1,
      supportAuraHero: false,
      // —— 0.43.0 卡池扩充（§10.7 的 ⑤-b）：8 个新 mod 字段 ——
      /** 对 Boss / 精英的塔伤加成（破城弹） */
      bossDmg: 0,
      /** 融合塔（fused > 0）的伤害倍率（铸石） */
      fusedDmgMul: 1,
      /** 配方塔（crafted）的攻速倍率（配方式） */
      recipeRateMul: 1,
      /** 陷阱类一次多推几个（连锁陷阱） */
      trapExtraTargets: 0,
      /** 毒目标死亡时的爆散（疫病绽放）：{ radius, dmgFrac } */
      poisonBurst: null,
      /** 辅助塔光环半径倍率（广域光环） */
      supportRangeMul: 1,
      /** 箭塔追加一击的概率（齐射） */
      arrowVolley: 0,
      /** 电磁塔电弧额外跳几个（过载） */
      chainExtra: 0,
      // —— 0.34.0 地图规则（§10.6）——
      /**
       * 控制强度倍率：乘在**减速比例**与**眩晕 / 冻结时长**上（沼泽 = 0.5）。
       * 走 mods 而不是写死在地图里，是为了让将来的遗物能「让本图规则失效」。
       */
      controlMul: 1,
    },
    build: {
      slotCap: econ.baseSlotCap,
      costMul: 1,
      refund: econ.sellRefund,
      // —— 0.6.0 新增 ——
      /** 「建筑师」：备战阶段可免费移动塔 */
      architect: false,
    },
    draft: {
      /** 「命运骰子」：每次选卡多给几张 */
      extraChoices: 0,
    },
    // —— 0.9.0 商店 ——
    // 「黑市」改 slots / premium，「打折卡」改 priceMul。
    // 货架是全队共享的，所以 slots 取全队最大值、premium 任一人解锁即可（见 SHOP 注释）。
    shop: {
      premium: false,
      slots: SHOP.baseSlots,
      priceMul: 1,
    },
  };
}

/** 全队共享的经济 mods（资源卡改这里）。联机时数值已 ÷N。 */
function makeEconMods(econ) {
  return {
    interestRate: econ.interestRate,
    interestCap: econ.interestCap,
    bountyMul: 1,
    waveBonus: 0,
    noLeakBonus: 0,
    /** 后期发力（0.43.0）：第二幕起每波结算额外金币 */
    lateBonus: 0,
    eliteBounty: 0,
    // —— 0.6.0 新增 ——
    /** 「连杀奖励」 */
    killstreak: false,
    /** 「滚雪球」 */
    snowball: false,
    /** 「完美主义」 */
    perfectionist: false,
  };
}

/**
 * 技能 id → 英雄身上那条冷却字段（0.14.0 加大招时抽出来的）。
 * 以前写成 `id === 'q' ? 'qCd' : 'wCd'`，加第三技能必然漏一个分支。
 */
const ABILITY_CD_FIELD = { q: 'qCd', w: 'wCd', r: 'rCd' };

function makeHero(def, spawn) {
  return {
    /** 用的是哪名英雄（HEROES 的 key）。渲染 / 界面 / 技能结算都按它查表 */
    heroId: def.id,
    x: spawn.x,
    y: spawn.y,
    tx: spawn.x,
    ty: spawn.y,
    moving: false,
    level: 1,
    hp: def.hp,
    dead: false,
    reviveTimer: 0,
    reviveCount: 0,
    cd: 0,
    qCd: 0,
    wCd: 0,
    /**
     * 大招冷却（0.14.0）。三个技能各有一条冷却，用 `ABILITY_CD_FIELD` 映射字段名，
     * 不要再写成 `id === 'q' ? ... : ...` —— 加第三技能时那种写法一定会漏。
     */
    rCd: 0,
    attackCount: 0,
    summonTimer: 0,
    lastHitAt: -99,
    /** 「残影步」：最近一次处于移动状态的时刻 */
    lastMoveAt: -99,
    /** 「守护图腾」：本波是否已用过免死 */
    totemUsed: false,
    /**
     * 中毒（0.37.0）：虫母 P2 的幼虫近战带毒，英雄是**全游戏第一个会中毒的单位**。
     * 每帧在 `updateHero` 里按 dps 扣血；`poisonUntil` 到期自然结束。
     */
    poisonDps: 0,
    poisonUntil: 0,
    /** 「连杀奖励」：连杀计数与窗口截止时刻 */
    streak: 0,
    streakUntil: 0,
  };
}

/** 个人贡献记账（设计文档 §8.2「贡献记账」）。只影响结算时星尘怎么分，不改玩法。 */
function makePlayerStats() {
  return {
    damage: 0,
    kills: 0,
    heroKills: 0,
    towerKills: 0,
    goldSpent: 0,
    goldEarned: 0,
    leaks: 0,
    cardsPicked: 0,
    heroDowns: 0,
    revives: 0,
  };
}

function makePlayer(id, name, lane, map, econ, mode, bonusRerolls = 0, heroId = 'pyro') {
  const heroDef = HEROES[heroId] || HEROES.pyro;
  /**
   * 英雄出生点（0.31.0）：多人共守一路时，所有人会挤在同一个 `heroSpawn` 上，
   * 所以按 pid 摊开成一个小方阵（0 号原位，1/2/3 号依次错开 24px）。
   * 单人局 pid = 0 → 零偏移，单机行为与之前逐位相同。
   */
  const spawn0 = map.lanes[lane].heroSpawn;
  const heroSpawn = {
    x: spawn0.x + (id % 2) * 24,
    y: spawn0.y + Math.floor(id / 2) * 26,
  };
  return {
    id,
    name,
    /** 这名玩家选的英雄（HEROES 的 key）。对局中不会变。 */
    heroId: heroDef.id,
    /** 「home lane」：只决定英雄出生点与界面显示。**0.31.0 起建塔不再受它限制**（塔位全队共享）。 */
    lane,
    /** 是否在线。掉线后英雄原地不动，该路仍由塔防守。 */
    online: true,
    offlineAt: -1,
    mods: makePlayerMods(econ),
    /** 已拥有卡牌：cardId -> 层数 */
    owned: {},
    /** 协同标签计数（不同卡牌各算 1）与已激活的羁绊档位 */
    tagCount: {},
    synergyTier: {},
    /** 锁定的卡牌 id：下次选卡（含重随）必定出现在选项里 */
    locked: null,
    /** 局外成长给的额外重随（metaBonuses 的 extraRerolls） */
    rerolls: mode.rerolls + bonusRerolls,
    /** 本轮选卡选项（联机时每人各抽各的） */
    draft: null,
    /** 精英掉落的额外选卡次数 */
    pendingDrafts: 0,
    /** 本轮选卡是否已完成 */
    draftDone: false,
    /** 备战阶段是否已点「准备就绪」 */
    ready: false,
    /** 「建筑师」每个备战阶段可用一次 */
    architectUsed: false,
    /**
     * 技能自动施放（0.14.0）。**默认开**：手机上不想一边盯塔位一边点技能。
     * 只管 Q / W；大招（r）永远手动——它是要玩家自己决定时机的。
     */
    autoCast: true,
    /** 商店每局限购计数：itemId -> 该玩家已买次数（货架本身是全队共享的） */
    shopBought: {},
    hero: makeHero(heroDef, heroSpawn),
    stats: makePlayerStats(),
    /** 卡牌 apply 用的作用域视图，惰性创建 */
    view: null,
  };
}

/**
 * 卡牌 apply 收到的作用域视图：个人 mods + 全队 econ / gold。
 * 这样 47 张卡的 apply 一行都不用改，就自动满足联机作用域规则。
 */
function makeView(game, p) {
  const mods = {
    hero: p.mods.hero,
    tower: p.mods.tower,
    build: p.mods.build,
    draft: p.mods.draft,
    shop: p.mods.shop,
    econ: game.econMods,
  };
  return {
    mods,
    get gold() {
      return game.gold;
    },
    set gold(v) {
      game.gold = v;
    },
    get stats() {
      return game.stats;
    },
    get rerolls() {
      return p.rerolls;
    },
    set rerolls(v) {
      p.rerolls = v;
    },
    get owned() {
      return p.owned;
    },
    econDiv: (n) => game.econDiv(n),
  };
}

export class Game {
  /**
   * @param {{seed?: number, mode?: string, players?: number|string[],
   *          heroes?: string[], hero?: string, meta?: object, map?: string, boss?: string}} opts
   *   players 玩家数（1–4，人数 = 路数）或玩家名数组。默认 1（单机）。
   *   hero / heroes 每名玩家选的英雄（HEROES 的 key）。非法 / 缺省时退回 pyro。
   *   map 单机地图（MAP_DEFS 的 key，0.13.0）。缺省用 mode.map；联机时忽略。
   *   meta 局外成长的扁平加成（`src/meta/profile.js` 的 metaBonuses() 返回值）。
   *        **不传就是原样**，所以 balance.mjs / 服务器 / 老测试都不受影响。
   *   boss 强制某一只 Boss（`BOSS_ORDER` 的 key，0.29.0）。只给 balance.mjs 的 `--boss` 用；
   *        不传就按 seed 取，**所以服务器 / 单机 / 副本按同一个 seed 永远抽到同一只**。
   */
  constructor(opts = {}) {
    this.seed = (opts.seed ?? 1) >>> 0;
    /** 
oForge：关掉锻造卡替换制（0.42.0），只给 alance.mjs --forge off 做 A/B 用 */
    this.forgeDisabled = !!opts.noForge;
    /** @type {string|null} 强制的 Boss（null = 按 seed 取） */
    this.forcedBoss = ALL_BOSSES.includes(opts.boss) ? opts.boss : null;
    this.mode = resolveMode(opts.mode);
    /**
     * 局外成长加成。只有单机开局会传（联机时服务器不持有玩家存档）。
     * 只认两个字段：起始金币、额外重随次数。
     */
    this.meta = opts.meta
      ? {
          startGoldBonus: Math.max(0, Number(opts.meta.startGoldBonus) || 0),
          extraRerolls: Math.max(0, Math.floor(Number(opts.meta.extraRerolls) || 0)),
        }
      : null;

    const names = Array.isArray(opts.players)
      ? opts.players
      : Array.from({ length: opts.players ?? 1 }, (_, i) => `玩家 ${i + 1}`);
    if (names.length < 1 || names.length > COOP.maxPlayers) {
      throw new Error(`玩家数必须在 1–${COOP.maxPlayers} 之间（当前 ${names.length}）`);
    }
    this.playerCount = names.length;
    /** 玩家名（reset 时用来重建玩家） */
    this.playerNames = names.map((n, i) => String(n || `玩家 ${i + 1}`));
    /**
     * 每名玩家的英雄（HEROES 的 key）。非法 id 一律退回 pyro，
     * 这样存档 / 消息里塞垃圾也不会让对局起不来。
     */
    const heroes = Array.isArray(opts.heroes)
      ? opts.heroes
      : names.map(() => opts.hero || 'pyro');
    this.heroIds = names.map((_, i) => (HEROES[heroes[i]] ? heroes[i] : 'pyro'));

    /**
     * 地图实例。渲染层从 game.map 读，不要 import map.js 的常量。
     *
     * **0.31.0：联机也是「一张地图、所有人一起守」**，人数和路数解耦：
     *   · `opts.map` 可以是单机图（standard / serpent / crossroads / gauntlet）
     *     也可以是多人专用大图（coop2 / coop3 / coop4，多路同时来怪）；
     *   · 非法 / 未传 → 退回 `mode.map`（标准局就是 standard）。
     * 单机多路模式（Plus）仍然强制用模式自己的地图（`mode.map`），忽略 `opts.map`。
     */
    const forcedMap = this.playerCount === 1 && this.mode.lanes > 1 ? this.mode.map : null;
    const wanted = forcedMap || opts.map;
    const def = resolveMapDef(wanted);
    this.mapId = def ? def.id : this.mode.map;
    this.map = createMap(def || this.mode.map);
    /**
     * 路数 = **地图的路数**（和人数无关了）。
     *   · 单机：地图就是 1 路（Plus 是 2 路）
     *   · 联机：常见 1 路（4 个人守同一条路），选了大图就 2–4 路
     * 「经济按人数放大、基地血按路数放大」——每名玩家一份资源，每条路一份容错。
     */
    this.laneCount = this.map.lanes.length;

    /**
     * 联机怪物生命倍率（0.31.0）：按「每人分到几条路」(ratio = 人数 / 路数) 查表插值。
     * 1 人恒为 1；ratio ≤ 1（人 ≤ 路）也是 1 —— 几何难度写在地图的 hpMul 里。
     */
    const ratio = this.playerCount / this.laneCount;
    this.coopHpMul = this.playerCount <= 1 ? 1 : coopHpFor(ratio);

    /**
     * 模式覆盖后的经济参数，按「要覆盖几份」放大 = `max(人数, 路数)`（0.31.0）。
     * 直觉：每个人带一份预算，每条路也需要一份预算，取两者较大值 ——
     *   · 单机 1 人 1 路 → ×1（标准局基线）
     *   · 单机 Plus 1 人 2 路 → ×2（一个人要守两条路）
     *   · 4 人共守 1 路 → ×4（四个人抢同一条路的塔位，钱得够）
     *   · 2 人各守 1 路（2 路图）→ ×2
     */
    this.econ = scaleEcon({ ...ECON, ...this.mode.econ }, Math.max(this.playerCount, this.laneCount));
    // 局外成长：起始金币按「每人一份」加（联机共享池下就是 ×N，但联机目前不传 meta）
    if (this.meta?.startGoldBonus) {
      this.econ.startGold += this.meta.startGoldBonus * this.playerCount;
    }

    /**
     * 总波数。`0` 表示**没有上限**（无尽模式）：界面看到它就用「第 N 波」而不是「N / 10」，
     * 结算也不会进入 victory。除此之外没有别的地方依赖它的取值。
     */
    this.waveMax = this.mode.endless ? 0 : this.mode.waveCount ?? WAVES.length;
    /**
     * 当前视角玩家。单机恒为 0；联机客户端设成自己的 pid。
     * 只影响兼容访问器（hero / mods / draft …）与指令的默认发起者。
     */
    this.viewPid = 0;
    this.reset();
  }

  reset() {
    this.rng = makeRng(this.seed);
    /**
     * 这一局的 Boss（0.29.0）。用 seed 派生的**独立**随机流选，不消耗主 rng ——
     * 否则「本局是哪只 Boss」会扰动整局随机序列（和精英词条同一个理由）。
     * 副本 / 服务器拿同一个 seed 会算出同一只，所以预告和实际出怪永远一致。
     */
    this.bossType =
      this.forcedBoss ||
      BOSS_ORDER[Math.floor(makeRng((this.seed ^ 0x9e3779b9) >>> 0).next() * BOSS_ORDER.length) % BOSS_ORDER.length];
    /** 全队共享的经济 mods */
    this.econMods = makeEconMods(this.econ);

    this.players = [];
    for (let i = 0; i < this.playerCount; i++) {
      const name = this.playerNames?.[i] ?? `玩家 ${i + 1}`;
      this.players.push(
        makePlayer(
          i,
          name,
          /**
           * 0.31.0：路数可能少于人数（4 个人守 1 路），所以「home lane」按取模分配 ——
           * 只用来决定英雄出生点和界面上的「第几路」，**不再限制建塔位置**。
           */
          i % this.laneCount,
          this.map,
          this.econ,
          this.mode,
          this.meta?.extraRerolls || 0,
          this.heroIds?.[i] || 'pyro',
        ),
      );
    }

    this.tickCount = 0;
    this.time = 0;

    /**
     * 地图规则（0.34.0，§10.6）：`map.rules` 里的 id → `MAP_RULES` 的条目。
     * **标准局没有规则**（`rules: []`），所以它的数值与旧版逐位相同。
     */
    this.applyMapRules();

    this.phase = 'prep';
    this.phaseTimer = PHASE_TIME.prep;
    this.wave = 1;
    /** 共享金币池 */
    this.gold = this.econ.startGold;
    /** 共享基地血量：按**路数**放大（每条路一份容错，和几个玩家无关；0.31.0 改） */
    this.baseHp = BASE_HP * this.laneCount;

    /** 每波词条缓存：wave -> { monsterType: [traitId] }。按波缓存以保证预告与实际一致 */
    this.traitCache = new Map();
    /** 考题（0.38.0）：洗牌顺序按 seed 派生，reset 时清掉缓存重新算（seed 不变 → 结果不变） */
    this._examOrder = null;
    this._examBudget = null;
    /**
     * 尸体（0.39.0）：地面怪死掉时记一条，给「死灵法师」复活用。
     * 只留最近 12 条 —— 它是给 Boss 找材料的，不是一局的击杀日志。
     */
    this.corpses = [];
  /** 跨人融合请求队列（0.45.0 · §4.7 末）：[{ id, from, to, myId, theirId, recipe, until, state }] */
    this.fuseReq = [];
    /** 遗物（0.46.0 · §6.7）：全队共享，最多 RELIC_MAX 个 */
    this.relics = [];
    /** 遗物匣的三选一（界面渲染用） */
    this.pendingRelic = null;
    /** 幕间整备只给一次（0.41.0） */
    this.intermissionDone = false;
    /** 「滚雪球」连续达标波数 */
    this.snowballStreak = 0;
    /** 「完美主义」每局只能用一次 */
    this.perfectionistUsed = false;

    /**
     * 商店货架：{ wave, items: [{ id, stock }] }。
     * 每个备战阶段刷新一次（reset 与 nextPrep 各调一次 beginShop），只在备战阶段能买。
     */
    this.shop = { wave: 0, items: [] };
    this.beginShop();

    /** @type {any[]} */ this.towers = [];
    /** @type {any[]} */ this.monsters = [];
    /** @type {any[]} */ this.projectiles = [];
    /** @type {any[]} */ this.zones = [];
    /** @type {any[]} */ this.clones = [];
    /** @type {any[]} */ this.spawnQueue = [];
    /** @type {any[]} */ this.events = [];

    this.spawnClock = 0;
    this.waveLeaks = 0;
    this.lastSettle = null;
    this.result = null;
    this.nextId = 1;

    /** 全队汇总统计 */
    this.stats = {
      kills: 0,
      leaks: 0,
      goldEarned: 0,
      noLeakWaves: 0,
      damage: 0,
      cardsPicked: 0,
      /** 融合次数（0.33.0，§4.6）。只用于结算展示与测试断言 */
      fuses: 0,
    };
  }

  emit(e) {
    this.events.push(e);
  }

  // ═══════════════════════════ 地图规则（0.34.0 · §10.6） ═══════════════════════════

  /** 这张图有没有某条规则 */
  hasRule(id) {
    return this.map.rules.includes(id);
  }

  /**
   * 把 `map.rules` 落到状态上。**只调一次**（reset 里，玩家建好之后——规则可能改 mods）。
   *
   * 两条纪律：
   *   · 规则改 `mods`（而不是写死分支）→ 遗物「本图规则失效」将来能直接反转它；
   *   · 规则不改几何、不改 hpMul → 难度仍然只由 `hpMul` 负责调（§10.6 第 4 条）。
   */
  applyMapRules() {
    this.rules = this.map.rules
      .map((id) => MAP_RULES[id])
      .filter(Boolean);
    /** 已开凿的岩壁塔位 id（矿坑规则）。**这是运行时状态，必须进快照** */
    this.excavated = [];
    for (const r of this.rules) r.apply?.(this);
  }

  /** 这个塔位是不是还没开凿的岩壁 */
  isRock(slotId) {
    const slot = this.map.slotById(slotId);
    return !!(slot && slot.rock && !this.excavated.includes(slotId));
  }

  /** 开凿某个岩壁塔位的费用（按它是本张图的第几个岩壁递增）；不是岩壁返回 null */
  excavateCost(slotId) {
    const rule = MAP_RULES.mine;
    const rocks = this.map.slots.filter((s) => s.rock).map((s) => s.id);
    const i = rocks.indexOf(slotId);
    if (i < 0) return null;
    if (this.excavated.includes(slotId)) return null;
    return rule.costs[Math.min(i, rule.costs.length - 1)];
  }

  /** 还有几个岩壁没开凿（界面用） */
  get rocksLeft() {
    return this.map.slots.filter((s) => s.rock && !this.excavated.includes(s.id)).length;
  }

  /**
   * 开凿一个岩壁塔位（矿坑规则）：花金币把它变成可用塔位。
   * 和建塔同一个阶段限制（备战 / 战斗），并且钱从共享池出。
   */
  excavate(slotId, pid = this.viewPid) {
    if (!this.hasRule('mine')) return fail('这张图没有矿坑规则');
    if (!this.canBuild) return fail('当前阶段不能开凿');
    if (!this.isRock(slotId)) return fail('这个塔位不是岩壁');
    const p = this.players[pid];
    if (!p) return fail('玩家不存在');
    const cost = this.excavateCost(slotId);
    if (this.gold < cost) return fail('金币不足');
    this.gold -= cost;
    p.stats.goldSpent += cost;
    this.excavated.push(slotId);
    const slot = this.map.slotById(slotId);
    this.emit({ t: 'excavate', x: slot.x, y: slot.y, cost, pid });
    return ok();
  }

  // ═══════════════════════════ 玩家与兼容访问器 ═══════════════════════════

  /** 当前视角玩家 */
  get me() {
    return this.players[this.viewPid] || this.players[0];
  }

  /** 某玩家的卡牌作用域视图（惰性创建并缓存） */
  viewOf(pid) {
    const p = this.players[pid];
    if (!p) throw new Error(`没有玩家 ${pid}`);
    if (!p.view) p.view = makeView(this, p);
    return p.view;
  }

  /**
   * 资源卡数值的作用域缩放。
   *
   * ⚠️ 0.7.0 起**恒等**（不做 ÷N）。原因见 CHANGELOG 0.7.0「决策」：
   *   金币池已经按人数放大 N 倍（scaleEcon），同样的绝对值在 N 人池子里的
   *   相对效果自然就是 1/N——再 ÷N 就成了 1/N²，实测让 2 人局人均收入少 21%、
   *   4 人局少 30%，联机明显偏难。保留这个方法是为了让卡面数值与实际一致、
   *   也方便以后真要缩放时只改一处。
   */
  econDiv(n) {
    return n;
  }

  /**
   * 掉线补偿（0.31.0 改）：共享地图之后没有「某一路的人」了，
   * 所以改成「**所有人都掉线**超过宽限期」才把怪物生命压到 0.5 ——
   * 一个人掉线时其他人还能补位，不该因此变简单。
   */
  laneHpMul() {
    if (this.playerCount <= 1) return 1;
    const anyOnline = this.players.some((p) => p.online);
    if (anyOnline) return 1;
    const offSince = Math.min(...this.players.map((p) => (p.offlineAt >= 0 ? p.offlineAt : this.time)));
    return this.time - offSince >= COOP.offlineGrace ? COOP.offlineHpMul : 1;
  }

  // —— 以下是「当前视角玩家」的转发访问器，仅供单机 / 测试 / 渲染 / 界面使用 ——
  get hero() {
    return this.me.hero;
  }
  set hero(v) {
    this.me.hero = v;
  }
  get mods() {
    return this.viewOf(this.me.id).mods;
  }
  get owned() {
    return this.me.owned;
  }
  set owned(v) {
    this.me.owned = v;
  }
  get tagCount() {
    return this.me.tagCount;
  }
  set tagCount(v) {
    this.me.tagCount = v;
  }
  get synergyTier() {
    return this.me.synergyTier;
  }
  set synergyTier(v) {
    this.me.synergyTier = v;
  }
  get locked() {
    return this.me.locked;
  }
  set locked(v) {
    this.me.locked = v;
  }
  get rerolls() {
    return this.me.rerolls;
  }
  set rerolls(v) {
    this.me.rerolls = v;
  }
  get draft() {
    return this.me.draft;
  }
  set draft(v) {
    this.me.draft = v;
  }
  get pendingDrafts() {
    return this.me.pendingDrafts;
  }
  set pendingDrafts(v) {
    this.me.pendingDrafts = v;
  }
  get architectUsed() {
    return this.me.architectUsed;
  }
  set architectUsed(v) {
    this.me.architectUsed = v;
  }

  // ═══════════════════════════ 派生属性 ═══════════════════════════

  /** 基地血量上限：按人数放大（每路 20 点容错，与单机等价） */
  get baseHpMax() {
    return BASE_HP * this.laneCount;
  }

  /** 某玩家用的英雄定义（HEROES 的条目）。所有英雄相关的派生属性都从这里取。 */
  heroDef(pid = this.viewPid) {
    const p = this.players[pid];
    return HEROES[p?.heroId] || HEROES.pyro;
  }

  heroMaxHp(pid = this.viewPid) {
    const p = this.players[pid];
    const h = p.hero;
    const def = this.heroDef(pid);
    const per = def.perLevel.hp * p.mods.hero.perLevelMul;
    return Math.round((def.hp + (h.level - 1) * per) * p.mods.hero.hpMul);
  }

  heroAtk(pid = this.viewPid) {
    const p = this.players[pid];
    const h = p.hero;
    const def = this.heroDef(pid);
    const per = def.perLevel.atk * p.mods.hero.perLevelMul;
    const base = def.atk + (h.level - 1) * per;
    const low = !h.dead && h.hp < this.heroMaxHp(pid) * 0.4;
    return base * p.mods.hero.atkMul * (low ? 1 + p.mods.hero.lowHpDmg : 1);
  }

  /** 英雄等级上限（「无尽潜能」+5） */
  heroLevelCap(pid = this.viewPid) {
    return this.heroDef(pid).levelCap + this.players[pid].mods.hero.levelCapBonus;
  }

  /** 英雄每秒攻击次数。残影步 / 超载都会加成 */
  heroRate(pid = this.viewPid) {
    const p = this.players[pid];
    const h = p.hero;
    const mh = p.mods.hero;
    let rate = this.heroDef(pid).rate;
    if (mh.afterimage && this.time - h.lastMoveAt < AFTERIMAGE.dur) {
      rate *= AFTERIMAGE.rateMul;
    }
    // 「超载」开关在 mods.tower 上（它是塔防卡），别读成 mods.hero
    if (p.mods.tower.supportAuraHero) {
      rate *= 1 + this.supportAuraAt(h.x, h.y, null, pid);
    }
    /** 再起（0.43.0）：复活后 4 秒攻速加成 */
    if (this.time < (h.reviveHasteUntil || 0)) rate *= 1 + (p.mods.hero.reviveHaste || 0);
    return rate;
  }

  /** 技能威力倍率，随等级成长 */
  skillPower(pid = this.viewPid) {
    const p = this.players[pid];
    return p.mods.hero.atkMul * (1 + (p.hero.level - 1) * this.heroDef(pid).skillLevelGrowth);
  }

  /**
   * 塔的**有效阶位 P = 等级 + 融合层数**（0.33.0，设计文档 §4.6），封顶 6。
   *
   * 等级只决定数值倍率（`TOWER_LEVEL_MUL`），P 决定机制质变（3 级 / 超阶 / 终极）。
   * 所以「两座 Lv1 融成 Lv2（层数 1）」立刻拿到 P=3 的 3 级质变，而金币升到 Lv4 的塔
   * 如果没融合过，P 仍是 4 —— 质变永远是「融出来的」，不是「买到的」。
   */
  towerTier(t) {
    return Math.min(FUSE_TIER_MAX, (t.level || 1) + (t.fused || 0));
  }

  /** 基础塔（8 座）才有专精分支；配方塔与增幅形态走旧的固定质变 */
  towerHasBranches(t) {
    return !!(t && TOWER_BRANCHES[t.type] && !t.crafted);
  }

  /** 该塔当前吃到的 3 级质变（P≥3 起一直生效，升 4 级不会丢） */
  towerLv3Perk(t) {
    // 0.51.0：基础塔的固定 T3 被专精分支替换；只有未选 / P<3 时没有 T3 效果
    if (this.towerHasBranches(t)) return null;
    return this.towerTier(t) >= FUSE_TIER.lv3 ? TOWER_LV3[t.type] || null : null;
  }

  /** 已选定且已激活（P≥3）的专精；未选 / 未激活返回 null */
  towerBranch(t) {
    if (!this.towerHasBranches(t) || !t.branch) return null;
    if (this.towerTier(t) < FUSE_TIER.lv3) return null;
    return TOWER_BRANCHES[t.type]?.[t.branch] || null;
  }

  /**
   * 配方塔专精变种（0.52.0 · §4.8.9）：只有带了有效 `recipeVariant` 的配方塔才有。
   * 经典配方塔（变种为 null）返回 null；变种效果叠加在经典配方塔 + 旧固定 T3 之上。
   */
  towerVariant(t) {
    if (!t || !t.crafted || !t.recipeVariant) return null;
    return RECIPE_VARIANTS[t.type]?.[t.recipeVariant] || null;
  }

  /**
   * 按规范源顺序（`TOWERS[recipe].sources`）计算变种配置。
   * 源塔快照必须有对应 type、已选 branch，且 P = level + fused ≥ 3；否则不形成变种（返回 null）。
   * 传入的两座源塔顺序任意 —— 融合时谁当目标不影响结果，按类型归一化。
   */
  recipeVariantForSources(recipeType, sources) {
    const order = TOWERS[recipeType]?.sources;
    if (!Array.isArray(order) || order.length !== 2 || !RECIPE_VARIANTS[recipeType]) return null;
    if (!Array.isArray(sources) || sources.length !== 2) return null;
    const picked = [];
    for (const type of order) {
      const src = sources.find((s) => s && s.type === type);
      if (!src || !src.branch) return null;
      if ((src.level || 1) + (src.fused || 0) < FUSE_TIER.lv3) return null;
      if (!TOWER_BRANCHES[type]?.[src.branch]) return null;
      picked.push(src.branch);
    }
    return RECIPE_VARIANTS[recipeType][picked.join('+')] || null;
  }

  /** 融合预览（HUD / 测试用）：用两座活塔计算将形成的变种；没有则 null（经典 / 未形成） */
  recipeVariantPreview(recipeType, a, b) {
    if (!a || !b) return null;
    const snap = (t) => ({
      type: t.type,
      level: t.level,
      fused: t.fused ?? 0,
      branch: !t.crafted && TOWER_BRANCHES[t.type] ? t.branch ?? null : null,
    });
    return this.recipeVariantForSources(recipeType, [snap(a), snap(b)]);
  }

  /**
   * 超阶质变的门槛（§4.6）：默认 P≥5，**forge 羁绊「神铸」（4 张）把它降到 P≥4**。
   * 这是 forge 4 档的全部意义 —— 它让「两座 Lv3 融出的 Lv4（P4）」也能拿到超阶质变。
   */
  superTierNeed(t) {
    const pid = t.owner ?? 0;
    let forge = this.players[pid]?.synergyTier?.forge ?? 0;
    /** 跨人融合（0.49.7）：队友的 forge 羁绊也算 —— 两张图纸的协同都生效 */
    if (t.crossFrom != null) forge = Math.max(forge, this.players[t.crossFrom]?.synergyTier?.forge ?? 0);
    return forge >= 4 ? FUSE_TIER.super - 1 : FUSE_TIER.super;
  }

  /** 当前生效的超阶（P≥5）/ 终极（P=6）参数；没有就返回空对象 */
  towerTierPerks(t) {
    const need = this.superTierNeed(t);
    const p = this.towerTier(t);
    const cfg = TOWER_SUPER[t.type];
    if (!cfg) return { p5: null, p6: null };
    /**
     * ⚠️ 超阶 / 终极额外要求**塔等级 ≥ MAX_TOWER_LEVEL**（0.45.0 的修正）。
     *
     * 为什么：`P = level + fused` 这条算式（§4.6 的 ①-a）在「两次融合」时会让一座 **Lv3** 的塔
     * 拿到 P5 —— 4 座 Lv1 的投入（≈260 金）就能换到超阶质变，比金币升级便宜太多。
     * 加一条「等级也得上去」的门槛，既保住「Lv1+Lv1 → Lv2 提前拿 P3」，又堵住「Lv3 拿超阶」。
     * 效果：Lv3+Lv3 → Lv4（P6）时超阶与终极**一起**到（§4.6 表里写的「超阶质变提前」）。
     */
    const lvOk = t.level >= MAX_TOWER_LEVEL;
    return {
      p5: lvOk && p >= need ? cfg.p5 : null,
      p6: lvOk && p >= FUSE_TIER.ult ? cfg.p6 : null,
    };
  }

  /**
   * 拆解（0.45.0 · §4.6 第 6 条 / §6.6 的「回炉」）：把一座融合塔拆回两座。
   *
   * 两条分支：
   *   · **同类融合出来的塔**：免费，拆回两座**低一级**的同类型塔（等级−1、层数−1）。
   *   · **配方塔**：需要选过「回炉」卡，拆回两座**源塔**（等级不变）。
   * 共同限制：**只在备战阶段**、**必须有空塔位**（否则拆出来的一座没地方放）。
   * 这两条都是为了防「战斗中拆解救命」和「拆完发现放不下」。
   */
  dismantle(towerId, pid = this.viewPid) {
    /** 「拆解大师」（0.46.0）：不再要求备战阶段（空塔位仍然要） */
    if (this.phase !== 'prep' && !this.hasRelic('master_salvage')) return fail('只能在备战阶段拆解');
    const t = this.towers.find((x) => x.id === towerId);
    if (!t) return fail('塔不存在');
    if (t.owner !== pid) return fail('只能拆自己的塔');
    const slot = this.map.slots.find((s) => !this.towerAtSlot(s.id) && !this.isRock(s.id));
    if (!slot) return fail('需要一个空塔位才能拆解');
    const p = this.players[pid];

    /** 配方塔：拆回两座源塔（需要「回炉」） */
    if (t.crafted) {
      if (!p.owned?.refold) return fail('配方塔要用「回炉」才能拆解');
      const from = t.recipeFrom;
      if (!Array.isArray(from) || from.length !== 2) return fail('这座塔没有记录来源，拆不了');
      const half = Math.round(t.invested / 2);
      /**
       * 0.51.0：优先按融合时存下的 `recipeSources` 还原两座源塔的等级 / 融合层数 / 原专精；
       * 旧状态没有这个字段时退回旧的「类型 + 当前等级、无专精」行为。
       */
      const sources =
        Array.isArray(t.recipeSources) && t.recipeSources.length === 2
          ? t.recipeSources
          : [
              { type: from[0], level: Math.max(1, t.level), fused: 0, branch: null },
              { type: from[1], level: Math.max(1, t.level), fused: 0, branch: null },
            ];
      const [a, b] = sources;
      t.type = a.type;
      t.level = Math.max(1, a.level ?? t.level);
      t.fused = a.fused ?? 0;
      t.branch = a.branch ?? null;
      t.branchCount = 0;
      t.crafted = false;
      t.recipeFrom = null;
      t.recipeSources = null;
      t.recipeVariant = null;
      t.variantCount = 0;
      t.focusId = null;
      t.crossFrom = null;
      t.invested = half;
      this.addTower(b.type, slot.id, Math.max(1, b.level ?? t.level), half, pid, {
        fused: b.fused ?? 0,
        branch: b.branch ?? null,
      });
      this.emit({ t: 'dismantle', x: t.x, y: t.y, pid });
      return ok();
    }

    /** 同类融合出来的塔：拆回两座低一级的同类型塔 */
    if (!((t.fused || 0) > 0 && t.level > 1)) return fail('这座塔没有可拆解的融合');
    const half = Math.round(t.invested / 2);
    t.level -= 1;
    t.fused = Math.max(0, (t.fused || 0) - 1);
    t.invested = half;
    // 0.51.0：拆出的两座都保留目标塔原来的专精；已丢失的材料塔专精不会回来
    this.addTower(t.type, slot.id, t.level, half, pid, { branch: t.branch ?? null });
    this.emit({ t: 'dismantle', x: t.x, y: t.y, pid });
    return ok();
  }

  /**
   * 联机跨人融合（0.45.0 · §4.7 末）：「借队友的塔融一下」。
   *
   * 规则都是文档定死的：
   *   · 0.50.0：**允许同类型**（包括已经融合过的塔）跨人融合 —— 结果升 1 级、融合层 +1；也允许配方融合；
   *   · 结果塔**归发起者**；被吞的那座按造价 **70%** 折成金币进**共享池**；
   *   · 对方获得「协锻」：本局商店 9 折（把外部性一次性买断）；
   *   · 对方 30 秒不响应 = 自动拒绝。
   */
  requestFuse(myTowerId, theirTowerId, pid = this.viewPid) {
    if (!this.canBuild) return fail('当前阶段不能融合');
    const mine = this.towers.find((x) => x.id === myTowerId);
    const theirs = this.towers.find((x) => x.id === theirTowerId);
    if (!mine || !theirs) return fail('塔不存在');
    if (mine.owner !== pid) return fail('只能用你自己的塔发起融合');
    if (theirs.owner === pid) return fail('那是你自己的塔，直接融合就行');
    if (mine.level !== theirs.level) return fail('两座塔需要同等级');
    const same = mine.type === theirs.type;
    let recipe = null;
    if (same) {
      if (this.fuseResultLevel(mine) === 0) return fail('已到阶位上限，不能再融合');
      if (Math.max(mine.level, theirs.level) + 1 >= FUSE_TIER.ult && (this.players[pid]?.fusionCores || 0) <= 0) {
        return fail('Lv6 融合需要「融合核心」');
      }
    } else {
      recipe = this.recipeFor(mine.type, theirs.type, pid);
      if (!recipe) return fail('这两座塔不能配方融合');
    }
    if (this.fuseReq.some((r) => r.state === 'pending' && r.from === pid && r.myId === myTowerId)) {
      return fail('这座塔已经在请求融合了');
    }
    const req = {
      id: this.nextId++,
      from: pid,
      to: theirs.owner,
      myId: myTowerId,
      theirId: theirTowerId,
      recipe,
      mode: same ? 'same' : 'recipe',
      until: this.time + 30,
      state: 'pending',
    };
    this.fuseReq.push(req);
    this.emit({ t: 'fuseReq', x: theirs.x, y: theirs.y, pid: theirs.owner, from: pid, recipe, mode: same ? 'same' : 'recipe' });
    return ok({ id: req.id });
  }

  /** 对方回应跨人融合请求（`accept` 为假 = 拒绝） */
  respondFuse(reqId, accept, pid = this.viewPid) {
    const req = this.fuseReq.find((r) => r.id === reqId && r.state === 'pending');
    if (!req) return fail('请求不存在或已过期');
    if (req.to !== pid) return fail('这个请求不是发给你的');
    if (this.time > req.until) {
      req.state = 'expired';
      return fail('请求已超时');
    }
    if (!accept) {
      req.state = 'rejected';
      this.emit({ t: 'fuseReply', x: 0, y: 0, ok: false, pid: req.from });
      return ok();
    }
    const mine = this.towers.find((x) => x.id === req.myId);
    const theirs = this.towers.find((x) => x.id === req.theirId);
    if (!mine || !theirs) {
      req.state = 'rejected';
      return fail('塔已经不存在了');
    }
    const p = this.players[req.from];
    const same = req.mode === 'same' || mine.type === theirs.type;
    /**
     * 同类跨人融合（0.50.0）：和本机 `fuse` 的同类分支同一套规则 —— 结果升 1 级、融合层 +1；
     * Lv6 要吃发起者的融合核心。配方融合（不同类型）仍走原来的「换形态、等级不变」。
     */
    if (same) {
      if (this.fuseResultLevel(mine) === 0) {
        req.state = 'rejected';
        return fail('已到阶位上限，不能再融合');
      }
      if (Math.max(mine.level, theirs.level) + 1 >= FUSE_TIER.ult && (p?.fusionCores || 0) <= 0) {
        req.state = 'rejected';
        return fail('Lv6 融合需要「融合核心」');
      }
    }
    /**
     * 结果留在**发起者**的塔位（他保住了自己的位置），被吞的那座消失并折金币。
     * 这样「塔位归属」不需要新规则 —— 只是发起者的一座塔换了形态 / 升了级。
     */
    const refund = Math.round(theirs.invested * 0.7);
    const i = this.towers.indexOf(theirs);
    if (same) {
      if (Math.max(mine.level, theirs.level) + 1 >= FUSE_TIER.ult) p.fusionCores -= 1;
      mine.level = Math.min(
        FUSE_TIER_MAX,
        Math.max(mine.level, theirs.level) + 1 + (this.hasRelic('twin_pact') ? 1 : 0),
      );
      mine.fused = (mine.fused || 0) + 1;
      const quench = p?.owned?.quench || 0;
      if (quench) mine.forgeDmgMul = (mine.forgeDmgMul || 1) * (1 + 0.1 * quench);
    } else {
      const from = [mine.type, theirs.type];
      /** 0.51.0：配方融合保存双方源塔快照，供拆解还原原专精 / 等级 / 融合层数 */
      const recipeSources = [
        { type: mine.type, level: mine.level, fused: mine.fused ?? 0, branch: mine.branch ?? null },
        { type: theirs.type, level: theirs.level, fused: theirs.fused ?? 0, branch: theirs.branch ?? null },
      ];
      const recipeVariant = this.recipeVariantForSources(req.recipe, recipeSources);
      /** 配方塔不能再配方；但同类型已融合的塔走上面的 same 分支，所以这里只处理新形态 */
      mine.type = req.recipe;
      mine.crafted = true;
      mine.recipeFrom = from;
      mine.recipeSources = recipeSources;
      mine.branch = null;
      mine.branchCount = 0;
      mine.recipeVariant = recipeVariant?.id ?? null;
      mine.variantCount = 0;
    }
    /** 0.49.7：记住队友，塔的卡牌加成为「拥有者 + 队友」的合并（见 towerMods） */
    mine.crossFrom = req.to;
    mine.invested += theirs.invested;
    this.towers.splice(i, 1);
    this.gold += refund;
    this.stats.goldEarned += refund;
    const helper = this.players[req.to];
    if (helper) {
      helper.stats.goldEarned += refund;
      /** 「协锻」：本局商店 9 折 */
      helper.mods.shop.priceMul *= 0.9;
      helper.stats.assists = (helper.stats.assists || 0) + 1;
    }
    req.state = 'accepted';
    this.stats.fuses = (this.stats.fuses || 0) + 1;
    this.emit({
      t: 'fuse', x: mine.x, y: mine.y, x2: theirs.x, y2: theirs.y, towerType: mine.type,
      level: mine.level, fused: mine.fused || 0, tier: this.towerTier(mine), pid: req.from,
      crafted: same ? mine.crafted : req.recipe, cross: req.to,
    });
    return ok();
  }

  /** 跨人融合请求的 30 秒超时（在 tick 里推进） */
  updateFuseReq() {
    if (!this.fuseReq.length) return;
    for (const r of this.fuseReq) {
      if (r.state === 'pending' && this.time > r.until) r.state = 'expired';
    }
    // 只留最近的几条，别让数组无限增长
    if (this.fuseReq.length > 8) this.fuseReq = this.fuseReq.slice(-8);
  }

  /**
   * 遗物（0.46.0 · §6.7 的 ④-d）：**规则级**改动，全队共享。
   *
   * 一次性效果（塔位 −1 / 价格 ×1.2 / 建塔 Lv2）在这里落地；
   * 持续效果（利息无上限 / 漏怪扣钱 / 羁绊门槛 −1 / 备战加时）由各自的代码路径读 `hasRelic()`。
   */
  grantRelic(id) {
    if (!RELICS[id]) return fail('未知遗物');
    if (this.relics.length >= RELIC_MAX) return fail(`每局最多 ${RELIC_MAX} 个遗物`);
    if (this.relics.includes(id)) return fail('已经有这个遗物了');
    this.relics.push(id);
    switch (id) {
      case 'twin_pact':
        for (const p of this.players) p.mods.build.slotCap = Math.max(1, p.mods.build.slotCap - 1);
        break;
      case 'fair_trade':
        for (const p of this.players) p.mods.shop.priceMul *= 1.2;
        break;
      case 'flawless':
        this.econMods.towerCostMul = (this.econMods.towerCostMul || 1) * 1.6;
        break;
      default:
        break;
    }
    this.emit({ t: 'relic', id, name: RELICS[id].name });
    return ok();
  }

  /** 全队共享的遗物判定 */
  hasRelic(id) {
    return this.relics.includes(id);
  }

  /**
   * 巨盾（0.49.0 · §7.4）：目标身后 120px 内如果有一只**活着的巨盾**，它免疫远程与 AOE。
   *
   * 「身后」= **更靠近基地**（`dist` 更大）—— 玩家必须先把巨盾解决掉，否则它后面那一串打不动。
   * `pierce` 的塔（狙击 3 级 / 攻城炮 P5）无视这条规则，这是文档点名的解法。
   */
  aegisBlocks(m) {
    if (!m || m.dead) return false;
    if (!this.monsters.some((a) => !a.dead && MONSTERS[a.type]?.aegis)) return false;
    for (const a of this.monsters) {
      if (a.dead || !MONSTERS[a.type]?.aegis) continue;
      if (a.lane !== m.lane) continue;
      if (a.dist <= m.dist) continue; // 只有「更靠前」的巨盾才护得住
      if (dist2(a.x, a.y, m.x, m.y) <= AEGIS.range * AEGIS.range) return true;
    }
    return false;
  }

  /**
   * Boss 掉落（0.48.0 · §7.5）：「融合核心 / 一张传说卡 / 大量金币，联机按贡献分。风险 = 回报。」
   *
   * 金币进**共享池**（本来就是全队的）；融合核心与传说卡归**击杀者** —— 这就是「按贡献分」：
   * 谁打死的谁拿卡，而钱全队一起花。第 20 波的终局 Boss 额外掉一个遗物（§6.7 的第三个来源）。
   */
  dropBossLoot(m, pid = this.viewPid) {
    const p = this.players[pid] || this.players[0];
    if (!p) return;
    const loot = { gold: BOSS_LOOT.gold, cores: 0, cards: [], converted: 0, relic: false };

    /** 融合核心 */
    for (let i = 0; i < BOSS_LOOT.cores; i++) {
      p.fusionCores = (p.fusionCores || 0) + 1;
      loot.cores += 1;
    }

    /** 一张传说卡：优先传奇卡里还能叠的；没有就折算成金币（不能让 Boss 掉个空） */
    for (let i = 0; i < BOSS_LOOT.legendCards; i++) {
      const pool = CARDS.filter(
        (c) => c.rarity === 'legend' && (p.owned[c.id] || 0) < c.max && (!c.heroOnly || c.heroOnly === p.heroId),
      );
      if (!pool.length) {
        loot.converted += BOSS_LOOT.legendGold;
        continue;
      }
      const pick = this.rng.weighted(pool.map((c) => ({ w: this.rarityWeight(c), c }))).c;
      this.applyCardTo(pid, pick.id);
      loot.cards.push(pick.id);
    }

    const total = loot.gold + loot.converted;
    this.gold += total;
    this.stats.goldEarned += total;
    p.stats.goldEarned += total;

    /** 终局 Boss 额外掉一个遗物（三选一，全队共享） */
    if (BOSS_LOOT.relicOnFinal && this.wave >= this.waveMax && this.relics.length < RELIC_MAX) {
      this.openRelicBox();
      loot.relic = true;
    }

    this.lastLoot = { ...loot, wave: this.wave, pid };
    this.emit({ t: 'loot', x: m.x, y: m.y, ...loot, pid });
  }

  /** 商店「遗物匣」：开出三选一（`pendingRelic` 由界面渲染，选完调 `pickRelic`） */
  openRelicBox() {
    if (this.relics.length >= RELIC_MAX) return fail(`每局最多 ${RELIC_MAX} 个遗物`);
    const pool = Object.keys(RELICS).filter((id) => !this.relics.includes(id));
    if (!pool.length) return fail('没有可选的遗物了');
    const picked = [];
    const r = makeRng((this.seed ^ (this.tickCount + 0x9e3779b9)) >>> 0);
    const rest = [...pool];
    for (let i = 0; i < RELIC_BOX.choices && rest.length; i++) {
      picked.push(rest.splice(Math.floor(r.next() * rest.length), 1)[0]);
    }
    this.pendingRelic = picked;
    return ok({ choices: picked });
  }

  /** 从「遗物匣」的三选一里挑一个 */
  pickRelic(id) {
    if (!this.pendingRelic || !this.pendingRelic.includes(id)) return fail('这个遗物不在本次选项里');
    this.pendingRelic = null;
    return this.grantRelic(id);
  }

  /**
   * 卡重铸（0.46.0 · §6.8）：两张**同稀有度**的已拥有卡 → 1 张**高一级**的随机卡。
   *
   * 代价是**1 次重随**、每局最多 3 次。为什么是「随机高一级」而不是自选：
   * 自选会让它变成「不占选卡次数的定向补卡」，随机才保留肉鸽的运气成分（与秘卷同理）。
   */
  reforge(cardIdA, cardIdB, pid = this.viewPid) {
    const p = this.players[pid];
    if (!p) return fail('玩家不存在');
    if (this.phase !== 'prep' && this.phase !== 'draft') return fail('只能在备战 / 选卡阶段重铸');
    if (cardIdA === cardIdB) return fail('需要两张不同的卡');
    const a = CARD_BY_ID[cardIdA];
    const b = CARD_BY_ID[cardIdB];
    if (!a || !b) return fail('未知卡牌');
    if (!p.owned[cardIdA] || !p.owned[cardIdB]) return fail('只能重铸已拥有的卡');
    if (a.rarity !== b.rarity) return fail('两张卡必须同稀有度');
    const idx = RARITY_LADDER.indexOf(a.rarity);
    if (idx < 0 || idx >= RARITY_LADDER.length - 1) return fail('传说卡不能再重铸');
    if ((p.reforges || 0) >= REFORGE.max) return fail(`每局最多重铸 ${REFORGE.max} 次`);
    if (p.rerolls <= 0) return fail('重铸要消耗 1 次重随');
    const pool = CARDS.filter(
      (c) => c.rarity === RARITY_LADDER[idx + 1] && (p.owned[c.id] || 0) < c.max && (!c.heroOnly || c.heroOnly === p.heroId) && c.dir !== 'forge',
    );
    if (!pool.length) return fail('没有可重铸出来的卡');
    p.rerolls -= 1;
    p.reforges = (p.reforges || 0) + 1;
    p.owned[cardIdA] -= 1;
    p.owned[cardIdB] -= 1;
    if (p.owned[cardIdA] <= 0) delete p.owned[cardIdA];
    if (p.owned[cardIdB] <= 0) delete p.owned[cardIdB];
    const pick = this.rng.weighted(pool.map((c) => ({ w: this.rarityWeight(c), c }))).c;
    this.applyCardTo(pid, pick.id);
    this.emit({ t: 'reforge', id: pick.id, pid });
    return ok({ card: pick.id });
  }

  /**
   * 直接摆一座塔（拆解 / 跨人融合用）。**不扣钱** —— 钱已经在 `invested` 里记过了。
   * opts 用于配方拆解还原源塔的 fused / branch / recipeSources（0.51.0）。
   */
  addTower(type, slotId, level, invested, pid, opts = {}) {
    const slot = this.map.slotById(slotId);
    if (!slot) return null;
    const t = {
      id: this.nextId++,
      slot: slotId,
      lane: slot.lane,
      owner: pid,
      type,
      x: slot.x,
      y: slot.y,
      level,
      fused: opts.fused ?? 0,
      branch: opts.branch ?? null,
      branchCount: 0,
      recipeSources: opts.recipeSources ?? null,
      recipeVariant: opts.recipeVariant ?? null,
      variantCount: 0,
      cd: 0,
      invested,
      stunUntil: 0,
      quakeUntil: 0,
      quakeRate: 1,
    };
    this.towers.push(t);
    return t;
  }

  /**
   * 跨人融合塔的**卡牌合并**（0.49.7）：拥有者 + 队友的 `mods.tower`。
   * 普通塔直接返回拥有者的 mods（同一个对象，不分配）。
   * 合并规则见文件顶部 `TOWER_MOD_ADD` 的注释。
   */
  towerMods(t) {
    const owner = t.owner ?? 0;
    const base = this.players[owner]?.mods.tower || {};
    const helperPid = t.crossFrom;
    if (helperPid == null || helperPid === owner) return base;
    const other = this.players[helperPid]?.mods.tower;
    if (!other) return base;
    const out = { ...base };
    for (const [k, v] of Object.entries(other)) {
      if (TOWER_MOD_SKIP.has(k)) continue;
      const a = out[k];
      if (typeof v === 'boolean') out[k] = !!a || v;
      else if (typeof v === 'number') {
        out[k] = TOWER_MOD_ADD.has(k) ? (a || 0) + v : 1 + ((a ?? 1) - 1) + (v - 1);
      } else if (v && typeof v === 'object') {
        // 疫病绽放这类对象卡：拥有者已经有时不叠加（避免双倍爆炸）
        if (!out[k]) out[k] = v;
      }
    }
    return out;
  }

  /** 跨人融合塔的 `owned` 并集：拥有者的卡 + 队友的卡（用于霜矢精通 / 神铸共鸣这类布尔判定） */
  towerOwned(t) {
    const owner = this.players[t.owner ?? 0]?.owned || {};
    const helperPid = t.crossFrom;
    if (helperPid == null || helperPid === t.owner) return owner;
    return { ...owner, ...(this.players[helperPid]?.owned || {}) };
  }

  towerStats(t) {
    const def = TOWERS[t.type];
    const lv = t.level - 1;
    const mt = this.towerMods(t);
    // 3 级质变按**有效阶位**判定（0.33.0：融合能让它提前到来）
    const lv3 = this.towerLv3Perk(t);
    const br = this.towerBranch(t);
    /** 配方塔专精变种（0.52.0）：叠加在经典配方塔 + 旧固定 T3 之上 */
    const rv = this.towerVariant(t);
    /**
     * 锻造卡的塔伤加成（0.42.0 · §6.6）：
     * · 淬火：这座塔每次融合后 +10%（叠在塔自己身上，`forgeDmgMul`）
     * · 共鸣：每拥有 1 座融合塔，全塔 +4%
     */
    const own = this.towerOwned(t);
    let forgeMul = (t.forgeDmgMul || 1) * ((t.fused || 0) > 0 ? mt.fusedDmgMul || 1 : 1);
    if (own.forge_resonance) {
      let fusedN = 0;
      const owners = t.crossFrom == null ? [t.owner ?? 0] : [t.owner ?? 0, t.crossFrom];
      for (const x of this.towers) if (owners.includes(x.owner) && (x.fused || 0) > 0) fusedN += 1;
      forgeMul *= 1 + 0.04 * fusedN;
    }
    const st = {
      dmg: def.dmg * TOWER_LEVEL_MUL[lv] * (t.type === 'arrow' ? mt.arrowDmgMul : 1) * mt.dmgMul * forgeMul,
      rate: def.rate * (TOWERS[t.type]?.crafted ? mt.recipeRateMul || 1 : 1),
      range: def.range * TOWER_LEVEL_RANGE[lv] * mt.rangeMul,
      aoe: def.aoe
        ? def.aoe * (lv3?.aoeMul ?? 1) * (br?.aoeMul ?? 1) * mt.cannonRadiusMul
        : 0,
      slow: def.slow
        ? Math.min(
            // 霜矢塔的「P≥3 减速上限 50%」是**封顶值**（§4.7）：没到 P3 只能到 40%。
            // 锻造卡「霜矢精通」再把它抬到 60%（§6.6）。
            def.id === 'frostarrow' ? Math.max(lv3?.slowCap ?? 0.4, own.frost_mastery ? 0.6 : 0) : 0.8,
            def.slow + lv * 0.05 + mt.iceSlowBonus,
          )
        : 0,
      slowDur: def.slowDur ? def.slowDur + mt.iceSlowDurBonus : 0,
      /** 对 Boss / 精英的伤害倍率（攻城炮用；其它塔 0 = 没有加成） */
      bossMul: def.bossMul || 0,
      eliteMul: def.eliteMul || 0,
      // 毒伤倍率在 applyPoison 里统一乘，这里不要重复乘
      poisonDps: def.poisonDps ? def.poisonDps * TOWER_LEVEL_MUL[lv] : 0,
      poisonStacks: def.poisonStacks
        ? def.poisonStacks +
          (lv3?.extraStacks ?? 0) +
          (br?.extraStacks ?? 0) +
          mt.poisonMaxStacks +
          (def.id === 'plaguecannon' && own.plague_mastery ? 2 : 0)
        : 0,
      // —— 辅助塔专用 ——
      aura: 0,
      goldPerWave: 0,
      // —— 电磁塔专用（0.17.0）——
      /** 一次攻击总共命中几个目标（含主目标），3 级质变再加 2 */
      chain: def.chain ? def.chain + (lv3?.chainExtra ?? 0) + (br?.chainExtra ?? 0) + (def.id === 'emp' ? mt.chainExtra || 0 : 0) : 0,
      /** 电弧跳跃半径 */
      jumpR: def.jumpR ?? 0,
      /** 瘫痪时长（秒）。只停移动，与冰塔冻结同义 */
      stun: def.stun ?? 0,
      // —— 狙击塔专用（0.17.0）——
      /** 3 级质变：穿甲弹，无视护甲与魔抗 */
      pierce: !!lv3?.pierce,
      // —— 传送陷阱专用（0.17.0）——
      /** 每次往回推的路径比例（每级 +15%，见 config.js 的 TOWERS.trap） */
      push: def.push ? def.push * (1 + 0.15 * lv) * (br?.pushMul ?? 1) : 0,
      /** 充能时间（秒）；3 级质变 -25% */
      recharge: def.cd ? def.cd * (lv3?.cdMul ?? 1) * (br?.rechargeMul ?? 1) : 0,
      /** 超导塔（0.42.0 · §4.7）：脉冲冻结时长 + 冻结期间易伤 */
      pulseFreeze: def.pulseFreeze ?? 0,
      vuln: def.vuln ?? 0,
      /** 磁暴陷阱（0.42.0）：被推回的怪瘫痪多久、一次推几个 */
      pushStun: def.pushStun ?? 0,
      pushTargets: def.maxTargets ?? 0,
      /**
       * 质变参数（3 级就位，超阶 / 终极在函数末尾覆盖）。
       * **攻击分支统一读 `st.*`，不要再直接读 `TOWER_LV3`** —— 否则超阶改不动它们。
       */
      critChance: lv3?.critChance ?? br?.critChance ?? 0,
      critMul: lv3?.critMul ?? br?.critMul ?? TOWER_LV3.arrow.critMul,
      critPierce: 0,
      armorPen: br?.armorPen ?? 0,
      freezeChance: lv3?.freezeChance ?? br?.freezeChance ?? 0,
      freezeDur: lv3?.freezeDur ?? br?.freezeDur ?? 0,
    };
    if (t.type === 'support') {
      // 辅助塔的光环表只有 4 档（1–4 级），融合把 P 顶到 5/6 时取最后一档，
      // 超阶加成（§4.6 的 ①-b）再单独叠，不要在这里越界读数组。
      st.aura = SUPPORT_LEVEL.aura[Math.min(lv, SUPPORT_LEVEL.aura.length - 1)] * mt.supportAuraMul;
      st.goldPerWave = SUPPORT_LEVEL.gold[Math.min(lv, SUPPORT_LEVEL.gold.length - 1)];
      st.range = def.range * (lv3?.rangeMul ?? 1) * mt.rangeMul * (mt.supportRangeMul || 1);
      if (br) {
        st.aura *= br.auraMul ?? 1;
        st.range *= br.rangeMul ?? 1;
      }
      /**
       * 增幅形态（0.42.0 · §4.7）：**光环从「团队」变「赌一座塔」** ——
       * 攻速 +60%（普通辅助塔 +30%），但半径 170 → 120、只对 `focusId` 生效、产金 35 → 20。
       * 押注是有代价的。
       */
      if (t.focusId) {
        st.aura = 0.6;
        st.goldPerWave = 20;
        st.range = 120 * mt.rangeMul;
      }
    }

    /**
     * 超阶（P≥5）/ 终极（P=6）质变（0.44.0 · §4.6 的 ①-b）。
     *
     * 表里的字段名与 `st` 同名 → **直接覆盖**，所以「质变」不需要在每个攻击分支里写 if。
     * 少数真正的新行为（穿透、连射、光环增伤、毒雾……）只是给个布尔标记，由攻击分支读。
     * 注意 `aoeMul` / `rechargeMul` / `aura` 这类**乘法项**要单独处理，不能直接覆盖。
     */
    const perks = this.towerTierPerks(t);
    for (const p of [perks.p5, perks.p6]) {
      if (!p) continue;
      if (p.aoeMul) st.aoe = (def.aoe || 0) * p.aoeMul * (br?.aoeMul ?? 1) * mt.cannonRadiusMul;
      if (p.rechargeMul) st.recharge *= p.rechargeMul;
      if (p.aura !== undefined) st.aura = p.aura * (br?.auraMul ?? 1);
      if (p.critChance !== undefined) st.critChance = p.critChance;
      if (p.freezeChance !== undefined) st.freezeChance = p.freezeChance;
      if (p.freezeDur !== undefined) st.freezeDur = p.freezeDur;
      if (p.extraStacks !== undefined) st.poisonStacks = def.poisonStacks + p.extraStacks + mt.poisonMaxStacks;
      if (p.chain !== undefined) st.chain = p.chain;
      if (p.stun !== undefined) st.stun = p.stun;
      if (p.pushTargets !== undefined) st.pushTargets = p.pushTargets;
      if (p.eliteMul !== undefined) st.eliteMul = Math.max(st.eliteMul || 0, p.eliteMul);
      if (p.vuln !== undefined) st.vuln = p.vuln;
      if (p.pierce) st.pierce = true;
      // 布尔 / 新行为标记：原样带上，攻击分支按需读
      for (const k of ['critPierce', 'burnGround', 'noFalloff', 'poisonBossFull', 'auraDmg', 'quickShot', 'critFreeze', 'poisonCloud', 'poisonOnShield', 'freezeNova', 'pushDamage']) {
        if (p[k]) st[k] = p[k];
      }
    }
    if (rv) {
      if (rv.aoeMul) st.aoe *= rv.aoeMul;
      if (rv.pushMul) st.push *= rv.pushMul;
      if (rv.rechargeMul) st.recharge *= rv.rechargeMul;
    }
    return st;
  }

  /**
   * 某点受到的辅助塔光环攻速加成（取范围内最强的一座，不叠加）。
   * 只算**同一名玩家**的辅助塔：塔卡与光环都不跨路。
   * @param {object|null} self 排除的塔（自己不吃自己的光环）
   * @param {number} pid 吃光环的玩家
   */
  supportAuraAt(x, y, self, pid = this.viewPid) {
    let best = 0;
    for (const s of this.towers) {
      if (s.type !== 'support' || s === self) continue;
      if (s.owner !== pid) continue;
      if (this.time < s.stunUntil) continue;
      const st = this.towerStats(s);
      /**
       * 增幅形态（0.42.0）：带着 `focusId` 的辅助塔**只增幅那一座塔** ——
       * 所以只有 `self` 正好是它盯的那座时才生效。
       */
      if (s.focusId) {
        if (!self || self.id !== s.focusId) continue;
        if (dist2(x, y, s.x, s.y) <= st.range * st.range) best = Math.max(best, st.aura);
        continue;
      }
      if (dist2(x, y, s.x, s.y) <= st.range * st.range) best = Math.max(best, st.aura);
    }
    return best;
  }

  /**
   * 某玩家现在能建哪几种塔（0.17.0）。
   *
   * 基础 5 塔人人都有；狙击 / 电磁 / 传送陷阱要先抽到对应的解锁卡。
   * **由 `owned` 派生**，不另存字段：`owned` 是选卡 / 赠卡 / 商店秘卷唯一会写的地方，
   * 也是联机快照里本来就有的一份数据，所以解锁状态不会漏同步。
   * 返回顺序 = config.js 的 TOWER_ORDER 顺序（= 建塔菜单与数字键 1–8 的顺序）。
   */
  unlockedTowers(pid = this.viewPid) {
    const owned = this.players[pid]?.owned;
    return TOWER_ORDER.filter(
      (type) => BASE_TOWER_ORDER.includes(type) || (owned && owned[TOWER_UNLOCK[type]] > 0),
    );
  }

  buildCost(type, pid = this.viewPid) {
    /** 「无瑕」遗物（0.46.0）：建塔直接 Lv2，代价是造价 ×1.6 */
    const relicMul = this.econMods.towerCostMul || 1;
    return Math.round(TOWERS[type].cost * this.players[pid].mods.build.costMul * relicMul);
  }

  upgradeCost(t) {
    if (t.level >= MAX_TOWER_LEVEL) return null;
    const costMul = this.players[t.owner ?? 0].mods.build.costMul;
    return Math.round(TOWERS[t.type].cost * TOWER_UPGRADE_COST[t.level - 1] * costMul);
  }

  sellValue(t) {
    return Math.round(t.invested * this.players[t.owner ?? 0].mods.build.refund);
  }

  towerAtSlot(slotId) {
    return this.towers.find((t) => t.slot === slotId) || null;
  }

  /** 某玩家已建了几座塔（塔位上限是按人算的） */
  towerCountOf(pid) {
    let n = 0;
    for (const t of this.towers) if (t.owner === pid) n++;
    return n;
  }

  /** 当前能否建塔 / 升级 / 出售 */
  get canBuild() {
    return this.phase === 'prep' || this.phase === 'combat';
  }

  // ═══════════════════════════ 指令 ═══════════════════════════
  //
  // 每个指令的最后一个参数都是发起者 pid（默认 = 当前视角玩家）。
  // 服务器权威模式下由服务器根据连接身份填入，客户端无法伪造。

  build(slotId, type, pid = this.viewPid) {
    if (!this.canBuild) return fail('当前阶段不能建塔');
    const p = this.players[pid];
    if (!p) return fail('玩家不存在');
    const slot = this.map.slotById(slotId);
    if (!slot) return fail('塔位不存在');
    // 0.31.0：联机改成「共享一张地图」后，**塔位是全队共享的** —— 谁都能在任何空塔位建塔，
    // 先到先得。以前那条「只能在自己那一路建塔」的规则（会逼玩家各守一条道）已经删掉。
    if (!TOWERS[type]) return fail('未知的塔类型');
    // 解锁塔：没抽到对应的卡就不能建（服务器也会走这条校验，客户端藏按钮只是提前提示）
    if (!this.unlockedTowers(pid).includes(type)) return fail(`还没有解锁「${TOWERS[type].name}」`);
    if (this.towerAtSlot(slotId)) return fail('该塔位已被占用');
    // 矿坑规则（0.34.0）：岩壁塔位要先花金币开凿
    if (this.isRock(slotId)) return fail('这个塔位是岩壁，要先开凿');
    if (this.towerCountOf(pid) >= p.mods.build.slotCap) {
      return fail(`塔位已达上限（${p.mods.build.slotCap}）`);
    }
    const cost = this.buildCost(type, pid);
    if (this.gold < cost) return fail('金币不足');
    this.gold -= cost;
    p.stats.goldSpent += cost;
    const t = {
      id: this.nextId++,
      slot: slotId,
      lane: slot.lane,
      /** 塔主。塔卡只对塔主的塔生效。 */
      owner: pid,
      type,
      x: slot.x,
      y: slot.y,
      level: this.hasRelic('flawless') ? 2 : 1,
      /** 融合层数（0.33.0）。P = level + fused；见 towerTier */
      fused: 0,
      /** 专精（0.51.0）：选定后本局锁定；P<3 时暂不激活 */
      branch: null,
      branchCount: 0,
      recipeSources: null,
      recipeVariant: null,
      variantCount: 0,
      cd: 0,
      invested: cost,
      stunUntil: 0,
      quakeUntil: 0,
      quakeRate: 1,
      aimX: slot.x,
      aimY: slot.y,
      builtAt: this.time,
    };
    this.towers.push(t);
    this.emit({ t: 'build', x: t.x, y: t.y, towerType: type, pid });
    return ok();
  }

  upgrade(towerId, pid = this.viewPid) {
    if (!this.canBuild) return fail('当前阶段不能升级');
    const t = this.towers.find((x) => x.id === towerId);
    if (!t) return fail('塔不存在');
    if (t.owner !== pid) return fail('不能操作别人的塔');
    const cost = this.upgradeCost(t);
    if (cost === null) return fail('已满级');
    if (this.gold < cost) return fail('金币不足');
    this.gold -= cost;
    this.players[pid].stats.goldSpent += cost;
    t.level += 1;
    t.invested += cost;
    this.emit({ t: 'upgrade', x: t.x, y: t.y, level: t.level, pid });
    return ok();
  }

  /**
   * 选择专精分支（0.51.0 · §4.8）：只在备战阶段、P≥3、尚未选择时可选。
   * 选定后本局永久锁定；拆解保留 / 还原原专精，不提供重选。
   */
  pickBranch(towerId, branchId, pid = this.viewPid) {
    if (this.phase !== 'prep') return fail('只能在备战阶段选择专精');
    const t = this.towers.find((x) => x.id === towerId);
    if (!t) return fail('塔不存在');
    if (t.owner !== pid) return fail('只能选择自己塔的专精');
    if (!this.towerHasBranches(t)) return fail('这座塔没有专精分支');
    if (this.towerTier(t) < FUSE_TIER.lv3) return fail('达到 P3 才能选择专精');
    if (t.branch != null) return fail('专精已锁定，本局不能重选');
    const cfg = TOWER_BRANCHES[t.type]?.[branchId];
    if (!cfg) return fail('未知的专精分支');
    t.branch = branchId;
    t.branchCount = 0;
    this.emit({ t: 'branch', x: t.x, y: t.y, towerType: t.type, branch: branchId, pid });
    return ok({ branch: branchId });
  }

  sell(towerId, pid = this.viewPid) {
    if (!this.canBuild) return fail('当前阶段不能出售');
    const i = this.towers.findIndex((x) => x.id === towerId);
    if (i < 0) return fail('塔不存在');
    const t = this.towers[i];
    if (t.owner !== pid) return fail('不能操作别人的塔');
    const value = this.sellValue(t);
    this.gold += value;
    this.towers.splice(i, 1);
    this.emit({ t: 'sell', x: t.x, y: t.y, value, pid });
    return ok();
  }

  // ═══════════════════════════ 融合（0.33.0 · 设计文档 §4.6 的 ①-a） ═══════════════════════════

  /**
   * 可以和 `t` 融合的己方塔（**同类型 + 同等级 + 同一个主人**）。
   *
   * 返回的是「材料塔」：点中的那座是**结果塔**，材料塔会消失、塔位腾出来。
   * UI 直接用它渲染融合按钮，balance.mjs 的 AI 也用它找配对——两边永远同一套判定。
   */
  fusePartners(t, pid = this.viewPid) {
    if (!t || t.owner !== pid) return [];
    // 到阶位上限的塔没有材料可言：否则 UI 会画出一个点了必失败的按钮，
    // 预览还会读到 TOWER_LEVEL_MUL[-1] → NaN（0.33.0 的边界情况）
    if (this.fuseResultLevel(t) === 0) return [];
    return this.towers.filter(
      (x) => x !== t && x.owner === pid && x.type === t.type && x.level === t.level,
    );
  }

  /** 这次融合的结果等级；到顶 / 不是自己的塔时返回 0 */
  fuseResultLevel(t) {
    if (!t) return 0;
    if (t.level + 1 > TOWER_TIER_MAX) return 0;
    return t.level + 1;
  }

  /**
   * 跨类配方（0.40.0 · §4.7；0.42.0 起**按人解锁**）：两座**不同类型**的塔能融出哪座配方塔。
   *
   * 三条限制：
   *   · 配方塔**不能再配方**（只能同类融合）—— 否则组合数会爆炸；
   *   · 配方**全部开局开放**（0.50.0 去掉图纸卡抽取）；
   *   · 两座塔同等级 —— 除非 forge 羁绊「同调」（可差 1 级，§6.3）。
   *   · **特例**：辅助塔 + 任意战斗塔 → 增幅形态（`AMPLIFIER_ID`）。它不换类型，只给辅助塔加 `focusId`。
   */
  recipeFor(a, b, pid = this.viewPid) {
    if (!a || !b || a === b) return null;
    // 配方塔不能再当配方源（增幅形态是「辅助塔的形态」，它的 type 仍是 support，所以不会被这条挡住）
    if (TOWERS[a]?.crafted || TOWERS[b]?.crafted) return null;
    const own = this.recipeSet(pid);
    if (own.has(AMPLIFIER_ID)) {
      const hasSupport = a === 'support' || b === 'support';
      const combat = [a, b].find((x) => isCombatTower(x));
      if (hasSupport && combat) return AMPLIFIER_ID;
    }
    const id = RECIPES[recipeKey(a, b)];
    return id && own.has(id) ? id : null;
  }

  /** 这名玩家可用的配方集合（0.50.0 起全开；保留这个入口给 UI / 测试） */
  recipeSet() {
    return new Set(RECIPE_OPEN);
  }

  /**
   * 可以**配方融合**进 `t` 的己方塔（不同类型、同等级、能配对）。
   * 与 `fusePartners` 分开是因为 UI 要把两类按钮写清楚（一个「同类融合」、一个「配方融合」），
   * 而且配方融合**不可拆解**，玩家必须知道自己在做哪一种。
   */
  recipePartners(t, pid = this.viewPid) {
    if (!t || t.owner !== pid) return [];
    const out = [];
    const across = this.canFuseAcrossLevels(pid);
    for (const x of this.towers) {
      if (x === t || x.owner !== pid) continue;
      if (across ? Math.abs(x.level - t.level) > 1 : x.level !== t.level) continue;
      const id = this.recipeFor(t.type, x.type, pid);
      if (id) out.push({ tower: x, recipe: id });
    }
    return out;
  }

  /** forge 羁绊「同调」（2 张）：融合不再要求同等级，可差 1 级 */
  canFuseAcrossLevels(pid = this.viewPid) {
    return (this.players[pid]?.synergyTier?.forge ?? 0) >= 2;
  }

  /** forge 羁绊「熔铸」（3 张）：配方融合的结果额外 +1 级 */
  forgeRecipeBonus(pid = this.viewPid) {
    return (this.players[pid]?.synergyTier?.forge ?? 0) >= 3 ? 1 : 0;
  }

  /**
   * 融合预览（UI 与 AI 共用）：融合前的总倍率 → 融合后的倍率、亏损比例、能腾出的塔位、
   * 会不会提前拿到质变。**必须把亏损写出来**（§4.6）：
   * 不写的话玩家会以为融合是纯增益，然后抱怨「我的输出怎么掉了」。
   */
  fusePreview(t) {
    const lv = t.level - 1;
    const before = TOWER_LEVEL_MUL[Math.min(lv, TOWER_LEVEL_MUL.length - 1)] * 2;
    const afterLv = Math.min(this.fuseResultLevel(t) - 1, TOWER_LEVEL_MUL.length - 1);
    const after = TOWER_LEVEL_MUL[afterLv];
    const pBefore = this.towerTier(t);
    const pAfter = Math.min(FUSE_TIER_MAX, this.fuseResultLevel(t) + (t.fused || 0) + 1);
    return {
      level: this.fuseResultLevel(t),
      before,
      after,
      /** 负数 = 亏，例如 Lv1+Lv1 → Lv2 是 -20% */
      loss: after / before - 1,
      /** 融合后会不会跨过 3 级质变线（§4.6 的「质变提前」） */
      perkUp: pBefore < FUSE_TIER.lv3 && pAfter >= FUSE_TIER.lv3,
      tierBefore: pBefore,
      tierAfter: pAfter,
      /** 辅助塔没有伤害，预览走光环数值 */
      support: t.type === 'support'
        ? {
            before: SUPPORT_LEVEL.aura[Math.min(lv, SUPPORT_LEVEL.aura.length - 1)] * 2,
            after: SUPPORT_LEVEL.aura[Math.min(afterLv, SUPPORT_LEVEL.aura.length - 1)],
          }
        : null,
    };
  }

  /**
   * 同类融合（§4.6）：两座同类型、同等级的己方塔 → 结果塔等级 +1、融合层数 +1，
   * 材料塔消失、**腾出一个塔位**。**免费**——成本已经用两座塔付过了。
   *
   * 亏单体输出、买塔位和「提前拿质变」，这就是融合的全部设计意图
   * （Lv1+Lv1 → Lv2 亏 20%，Lv3+Lv3 → Lv4 亏 29%：塔位有空时绝不该融）。
   *
   * @param towerId 结果塔（点中的那座）
   * @param otherId 材料塔（会被吞掉的那座）
   */
  fuse(towerId, otherId, pid = this.viewPid) {
    if (!this.canBuild) return fail('当前阶段不能融合');
    if (towerId === otherId) return fail('不能和自己融合');
    const t = this.towers.find((x) => x.id === towerId);
    const s = this.towers.find((x) => x.id === otherId);
    if (!t || !s) return fail('塔不存在');
    if (t.owner !== pid || s.owner !== pid) return fail('只能融合自己的塔');
    if (t.level !== s.level && !(this.canFuseAcrossLevels(pid) && Math.abs(t.level - s.level) <= 1)) {
      return fail('融合需要两座同等级的塔');
    }

    /**
     * 融合的「副产品」（0.42.0 · §6.6 的锻造卡）：淬火（每层 +10% 伤害）、余烬（返还 25% 造价）。
     * 都在**这一座塔**身上结算，所以联机里各人吃各人的卡。
     */
    const p = this.players[pid];
    const quench = p.owned?.quench || 0;
    if (p.owned?.ember) {
      const refund = Math.round((t.invested + s.invested) * 0.25);
      this.gold += refund;
      p.stats.goldEarned += refund;
      this.emit({ t: 'gold', x: t.x, y: t.y, amount: refund });
    }

    /**
     * 配方融合（0.40.0 · §4.7）：**不同类型** → 结果塔变成配方塔。
     * 与同类融合的区别：**不变等级、不加融合层**（配方是换形态，不是升级），而且**不可拆解**。
     * **特例**：增幅形态不换类型 —— 它给辅助塔加 `focusId`，光环从「团队」变「赌一座塔」。
     */
    if (t.type !== s.type) {
      const recipe = this.recipeFor(t.type, s.type, pid);
      if (!recipe) return fail('这两座塔不能配方融合');
      const i = this.towers.indexOf(s);
      const from = [t.type, s.type];
      /**
       * 0.51.0：先快照两座源塔的等级 / 融合层 / 专精，再改结果塔。
       * 基础塔阶段配方塔本身 `branch = null`（源专精暂不生效，等 §4.8.9 变种）；
       * 但 `recipeSources` 必须留下 —— 配方拆解要按它还原两座源塔的原专精。
       */
      const recipeSources = [
        { type: t.type, level: t.level, fused: t.fused ?? 0, branch: t.branch ?? null },
        { type: s.type, level: s.level, fused: s.fused ?? 0, branch: s.branch ?? null },
      ];
      const recipeVariant = recipe === AMPLIFIER_ID ? null : this.recipeVariantForSources(recipe, recipeSources);
      if (recipe === AMPLIFIER_ID) {
        /**
         * 增幅形态：辅助塔盯住**自己最近的另一座己方塔**（材料塔要被吞掉，不能盯它）。
         * 找不到就**拒绝**这次融合 —— 否则玩家白丢一座战斗塔。
         */
        const target = this.towers
          .filter((x) => x !== t && x !== s && x.owner === pid)
          .sort((a, b) => dist2(a.x, a.y, t.x, t.y) - dist2(b.x, b.y, t.x, t.y))[0];
        if (!target) return fail('增幅形态需要旁边还有另一座塔可以增幅');
        t.focusId = target.id;
        t.crafted = AMPLIFIER_ID;
      } else {
        t.type = recipe;
        t.crafted = true;
        // forge 羁绊「熔铸」：配方融合的结果额外 +1 级
        /** 「双生契约」（0.46.0）：配方融合额外 +1 级 */
        const bonus = this.forgeRecipeBonus(pid) + (this.hasRelic('twin_pact') ? 1 : 0);
        if (bonus) t.level = Math.min(MAX_TOWER_LEVEL + 2, t.level + bonus);
      }
      // 记下来源：拆解（0.45.0 的「回炉」）要把这两座原样还回去
      t.recipeFrom = from;
      t.recipeSources = recipeSources;
      t.branch = null;
      t.branchCount = 0;
      t.recipeVariant = recipeVariant?.id ?? null;
      t.variantCount = 0;
      t.invested += s.invested;
      if (quench) t.forgeDmgMul = (t.forgeDmgMul || 1) * (1 + 0.1 * quench);
      this.towers.splice(i, 1);
      this.stats.fuses = (this.stats.fuses || 0) + 1;
      this.emit({
        t: 'fuse', x: t.x, y: t.y, x2: s.x, y2: s.y, towerType: t.type,
        level: t.level, fused: t.fused || 0, tier: this.towerTier(t), pid,
        crafted: recipe, from, variant: t.recipeVariant,
      });
      return ok();
    }

    if (this.fuseResultLevel(t) === 0) return fail('已到阶位上限，不能再融合');
    /**
     * Lv6 需要**融合核心**（§4.6 的 ①-b）：它是「超阶链的最后一格」，不能只靠钱和塔位堆出来。
     * 来源：商店（`FUSION_CORE.shopPrice`）/ 幕间整备。
     */
    if (Math.max(t.level, s.level) + 1 >= FUSE_TIER.ult) {
      if ((p.fusionCores || 0) <= 0) return fail('Lv6 融合需要「融合核心」');
      p.fusionCores -= 1;
    }
    const i = this.towers.indexOf(s);
    /** 「双生契约」（0.46.0）：每次融合结果额外 +1 级 */
    t.level = Math.min(FUSE_TIER_MAX, Math.max(t.level, s.level) + 1 + (this.hasRelic('twin_pact') ? 1 : 0));
    t.fused = (t.fused || 0) + 1;
    // 两座的投入都算在结果塔身上：出售时按累计投入返还，融合不该让玩家亏钱（§4.6）
    t.invested += s.invested;
    if (quench) t.forgeDmgMul = (t.forgeDmgMul || 1) * (1 + 0.1 * quench);
    this.towers.splice(i, 1);
    this.stats.fuses = (this.stats.fuses || 0) + 1;
    this.emit({
      t: 'fuse', x: t.x, y: t.y, x2: s.x, y2: s.y, towerType: t.type,
      level: t.level, fused: t.fused, tier: this.towerTier(t), pid,
    });
    return ok();
  }

  /** 「建筑师」：备战阶段免费把一座已建成的塔挪到空塔位（每个备战阶段一次） */
  moveTower(towerId, slotId, pid = this.viewPid) {
    if (this.phase !== 'prep') return fail('只能在备战阶段移动塔');
    const p = this.players[pid];
    if (!p) return fail('玩家不存在');
    if (!p.mods.build.architect) return fail('需要「建筑师」卡');
    if (p.architectUsed) return fail('本回合已移动过塔');
    const t = this.towers.find((x) => x.id === towerId);
    if (!t) return fail('塔不存在');
    if (t.owner !== pid) return fail('不能操作别人的塔');
    const slot = this.map.slotById(slotId);
    if (!slot) return fail('塔位不存在');
    if (this.towerAtSlot(slotId)) return fail('该塔位已被占用');
    if (this.isRock(slotId)) return fail('这个塔位是岩壁，要先开凿');
    t.slot = slotId;
    t.lane = slot.lane;
    t.x = slot.x;
    t.y = slot.y;
    t.aimX = slot.x;
    t.aimY = slot.y;
    p.architectUsed = true;
    this.emit({ t: 'move', x: t.x, y: t.y, towerType: t.type, pid });
    return ok();
  }

  moveHero(x, y, pid = this.viewPid) {
    if (this.phase === 'draft' || this.phase === 'victory' || this.phase === 'defeat') {
      return fail('当前阶段不能移动英雄');
    }
    const h = this.players[pid].hero;
    if (h.dead) return fail('英雄已倒地');
    const p = this.map.clamp(x, y);
    h.tx = p.x;
    h.ty = p.y;
    return ok();
  }

  /** 提前结束备战。联机时所有人点就绪才开战。 */
  readyUp(pid = this.viewPid) {
    if (this.phase !== 'prep') return fail('不在备战阶段');
    const p = this.players[pid];
    if (!p) return fail('玩家不存在');
    p.ready = true;
    if (this.players.every((x) => x.ready)) this.phaseTimer = 0;
    return ok();
  }

  /**
   * 放技能。**按英雄的 `abilities[x].kind` 结算**，不是按 q / w 硬编码——
   * 三个英雄的 Q / W 机制完全不同（见 config.js 的 HEROES 注释）。
   * `roar` 这类自增益不需要目标，其余都需要射程内有敌人。
   */
  cast(abilityId, pid = this.viewPid) {
    if (this.phase !== 'combat' && this.phase !== 'prep') return fail('当前阶段不能放技能');
    const p = this.players[pid];
    if (!p) return fail('玩家不存在');
    const h = p.hero;
    if (h.dead) return fail('英雄已倒地');
    const ab = this.heroDef(pid).abilities[abilityId];
    if (!ab) return fail('未知技能');
    const cdField = ABILITY_CD_FIELD[abilityId];
    if (!cdField) return fail('未知技能');
    if (h[cdField] > 0) return fail(`${ab.name}冷却中`);
    const mh = p.mods.hero;

    // 自增益：不需要目标
    if (ab.kind === 'roar') {
      h[cdField] = ab.cd * mh.cdMul * (abilityId === 'r' ? mh.ultCdMul || 1 : 1);
      this.zones.push({
        id: this.nextId++,
        kind: 'roar',
        owner: pid,
        x: h.x,
        y: h.y,
        radius: ab.radius,
        rateMul: ab.rateMul,
        until: this.time + ab.dur + mh.roarDurExtra,
      });
      this.emit({ t: 'roar', x: h.x, y: h.y, radius: ab.radius, pid });
      return ok();
    }

    const target = this.findTarget(h.x, h.y, ab.range, true);
    if (!target) return fail('技能范围内没有敌人');
    /** 「蓄能」（0.43.0）：只压大招的冷却，Q / W 不受影响 */
    h[cdField] = ab.cd * mh.cdMul * (abilityId === 'r' ? mh.ultCdMul || 1 : 1);

    switch (ab.kind) {
      // ── 烈焰术士 Q：火球（「陨石」卡把它换成延迟区域）──
      case 'fireball': {
        if (mh.meteor) {
          this.zones.push({
            id: this.nextId++,
            kind: 'meteor',
            owner: pid,
            x: target.x,
            y: target.y,
            radius: ab.radius * 2,
            dmg: ab.dmg * 2.2,
            until: this.time + 1.0,
          });
          this.emit({ t: 'meteorCast', x: target.x, y: target.y, radius: ab.radius * 2, pid });
        } else {
          this.projectiles.push({
            id: this.nextId++,
            kind: 'fireball',
            owner: pid,
            x: h.x,
            y: h.y,
            tx: target.x,
            ty: target.y,
            speed: ab.projSpeed,
            dmg: ab.dmg,
            radius: ab.radius,
            split: mh.splitFireball,
          });
          this.emit({ t: 'cast', ability: 'q', x: h.x, y: h.y, pid });
        }
        break;
      }

      // ── 烈焰术士 W / 游侠 W：目标点持续区域 ──
      case 'firestorm':
      case 'rain': {
        const rain = ab.kind === 'rain';
        // 大招（箭雨风暴）的 dps 挂在攻击力上，普通 W 是固定值
        const dps = ab.dpsMul ? this.heroBaseAtk(pid) * ab.dpsMul : ab.dps;
        this.zones.push({
          id: this.nextId++,
          kind: ab.kind,
          owner: pid,
          x: target.x,
          y: target.y,
          radius: ab.radius * (rain ? mh.rainRadiusMul : 1),
          dps,
          until: this.time + ab.dur + (rain ? mh.rainDurExtra : 0),
          /** 游侠「霜矢」：区域里持续减速 */
          slow: rain && mh.rainSlow ? HERO_CARD.rainSlow : null,
        });
        this.emit({ t: 'cast', ability: abilityId, x: target.x, y: target.y, radius: ab.radius, pid });
        break;
      }

      // ── 游侠 Q：对射程内最靠前的 N 个敌人各射一箭 ──
      //
      // 为什么是「分散打 N 个」而不是「集中打同一个」：两种都试过，集中版对单体的爆发
      // 太容易锁死整条路的队首（打死就转火下一个），实测联机 4 人局从 73% 冲到 97%，
      // 单人却也掉到 40%（对小怪是过量伤害）。分散版两个模式都在 50%–75% 区间内。
      case 'multishot': {
        const dmg = this.heroBaseAtk(pid) * ab.dmgMul * this.skillPower(pid);
        const count = ab.count + mh.multishotExtra;
        const hits = this.targetsByProgress(h.x, h.y, ab.range, true, count);
        for (const m of hits) {
          this.emit({ t: 'tracer', x1: h.x, y1: h.y, x2: m.x, y2: m.y, kind: 'arrow' });
          this.dealDamage(m, dmg, this.heroDef(pid).dmgType, 'hero', pid);
        }
        this.emit({ t: 'cast', ability: abilityId, x: h.x, y: h.y, pid });
        break;
      }

      // ── 守卫 Q：范围伤害 + 眩晕 ──
      case 'quake': {
        this.emit({ t: 'quake', x: h.x, y: h.y, radius: ab.radius, pid });
        const r2 = ab.radius * ab.radius;
        // 大招（天罚）的伤害挂在攻击力上，普通 Q 是固定值
        const dmg = (ab.dmgMul ? this.heroBaseAtk(pid) * ab.dmgMul : ab.dmg) * this.skillPower(pid);
        for (const m of [...this.monsters]) {
          if (m.dead) continue;
          if (dist2(m.x, m.y, h.x, h.y) > r2) continue;
          this.dealDamage(m, dmg, 'phys', 'hero', pid);
          if (!m.dead && !m.controlImmune) {
            this.applyStun(m, ab.stun, 'bash');
          }
        }
        // 「余震」：震完在原地留一块减速区域
        if (mh.quakeCrater) {
          this.zones.push({
            id: this.nextId++,
            kind: 'crater',
            owner: pid,
            x: h.x,
            y: h.y,
            radius: ab.radius,
            slow: HERO_CARD.quakeCrater,
            until: this.time + HERO_CARD.quakeCrater.dur,
          });
        }
        break;
      }

      // ── 烈焰术士大招：沿路径连砸 N 颗陨石（每个落点复用 updateZones 的 meteor 结算）──
      case 'meteorStorm': {
        const count = ab.count || 3;
        // 伤害挂在攻击力上（见 config.js 的 dmgMul 注释）；power 由 updateZones 再乘一次
        const dmg = this.heroBaseAtk(pid) * (ab.dmgMul || 8);
        for (let i = 0; i < count; i++) {
          // 落点沿**目标所在那一路**往前摊开，不然三颗会砸在同一个点上
          const at = this.map.pointAt(target.lane, target.dist + i * (ab.spread || 0));
          this.zones.push({
            id: this.nextId++,
            kind: 'meteor',
            owner: pid,
            x: at.x,
            y: at.y,
            radius: ab.radius,
            dmg,
            until: this.time + 0.55 + i * (ab.gap || 0),
          });
        }
        this.emit({ t: 'cast', ability: abilityId, x: target.x, y: target.y, radius: ab.radius, pid });
        break;
      }

      default:
        break;
    }
    return ok();
  }

  /**
   * 开 / 关**技能自动施放**（0.14.0）。随时可切（包括战斗中途）。
   * 每名玩家各自一个开关：联机时队友的自动施放不影响你。
   */
  setAutoCast(on, pid = this.viewPid) {
    const p = this.players[pid];
    if (!p) return fail('玩家不存在');
    p.autoCast = !!on;
    return ok();
  }

  /**
   * 自动施放的一帧：替玩家按下 Q / W。
   *
   * 三条刻意的限制：
   *   · **大招（r）不自动放** —— 它是「你自己决定什么时候打」，自动了就失去意义
   *   · 只在**战斗**阶段放（cast 自己也会拦，但这里先拦省一次无谓调用）
   *   · **掉线的玩家不放**（联机时掉线就该少一份输出，不能靠自动施放白赚）
   *
   * 规则做得「不聪明」是故意的：它只是省手，不是 AI。要让它会挑时机，
   * 它就变成「替玩家思考」，难度和平衡都会被悄悄改掉。
   */
  autoCastStep(pid) {
    const p = this.players[pid];
    if (!p || !p.autoCast || !p.online) return;
    if (this.phase !== 'combat' || p.hero.dead) return;
    const h = p.hero;
    const def = this.heroDef(pid);
    for (const id of ['q', 'w']) {
      const ab = def.abilities[id];
      if (!ab) continue;
      const cdField = ABILITY_CD_FIELD[id];
      if (h[cdField] > 0) continue;
      // 战吼不需要目标，但也别在没敌人时空放
      const inRange = ab.kind === 'roar'
        ? !!this.findTarget(h.x, h.y, ab.radius, true)
        : !!this.findTarget(h.x, h.y, ab.range, true);
      if (!inRange) continue;
      this.cast(id, pid);
    }
  }

  /**
   * 技能伤害要用的「基础攻击」：不含「狂热」这类低血加成（技能不该二次吃），
   * 但保留等级成长与 atkMul。
   */
  heroBaseAtk(pid = this.viewPid) {
    const p = this.players[pid];
    const def = this.heroDef(pid);
    const per = def.perLevel.atk * p.mods.hero.perLevelMul;
    return (def.atk + (p.hero.level - 1) * per) * p.mods.hero.atkMul;
  }

  /** 射程内按「离基地更近」排序，取前 n 个（多重射击 / 群伤类用） */
  targetsByProgress(x, y, range, canHitFlying, n) {
    const r2 = range * range;
    const out = [];
    for (const m of this.monsters) {
      if (m.dead) continue;
      if (m.flying && !canHitFlying) continue;
      if (dist2(x, y, m.x, m.y) > r2) continue;
      out.push(m);
    }
    out.sort((a, b) => b.dist / this.map.lanes[b.lane].pathLen - a.dist / this.map.lanes[a.lane].pathLen);
    return out.slice(0, n);
  }

  /** 花钱让倒地的英雄立即复活 */
  reviveHero(pid = this.viewPid) {
    const p = this.players[pid];
    if (!p) return fail('玩家不存在');
    if (!p.hero.dead) return fail('英雄未倒地');
    const cost = this.reviveCost(pid);
    if (this.gold < cost) return fail('金币不足');
    this.gold -= cost;
    p.stats.goldSpent += cost;
    this.doRevive(p);
    return ok();
  }

  reviveCost(pid = this.viewPid) {
    return this.econ.reviveCostBase + this.econ.reviveCostStep * this.players[pid].hero.reviveCount;
  }

  /**
   * 把一张卡应用到某个玩家身上。**选卡与商店秘卷共用这一条路径**，
   * 否则「买的卡不算羁绊 / 不加生命上限」这类不一致迟早会出现。
   * 只负责「卡生效 + 记账 + 羁绊」，不推进阶段（推进由 pickCard 的 afterDraft 负责）。
   */
  applyCardTo(pid, cardId) {
    const p = this.players[pid];
    const card = CARD_BY_ID[cardId];
    if (!p || !card) return false;
    const before = this.heroMaxHp(pid);
    card.apply(this.viewOf(pid));
    // 塔卡的「工程折扣」（0.21.0）：塔卡给倍率，可塔防流没钱建塔——所以让塔卡同时把造价压下来。
    // 放在这里而不是 16 张卡的 apply 里，是为了选卡 / 秘卷 / 赠卡 / --grant 全部一致。
    if (card.dir === 'tower' && !card.unlockTower && TOWER_CARD_COST_MUL < 1) {
      p.mods.build.costMul *= TOWER_CARD_COST_MUL;
    }
    p.owned[cardId] = (p.owned[cardId] || 0) + 1;
    this.stats.cardsPicked += 1;
    p.stats.cardsPicked += 1;
    const after = this.heroMaxHp(pid);
    if (!p.hero.dead && before > 0 && after !== before) {
      p.hero.hp = Math.min(after, (p.hero.hp * after) / before);
    }
    this.emit({ t: 'card', id: cardId, pid });
    this.syncSynergy(pid);
    return true;
  }

  pickCard(cardId, pid = this.viewPid) {
    const p = this.players[pid];
    if (!p) return fail('玩家不存在');
    if (this.phase !== 'draft' || !p.draft) return fail('不在选卡阶段');
    if (!p.draft.includes(cardId)) return fail('该卡不在本次选项中');
    if (!CARD_BY_ID[cardId]) return fail('未知卡牌');
    this.applyCardTo(pid, cardId);
    if (p.locked === cardId) p.locked = null;
    this.afterDraft(pid);
    return ok();
  }

  /**
   * 锁定一张本次选项里的卡：它会一直出现在后续每一次 rollDraft 的结果里
   * （包括本轮重随和下一波选卡），直到被选走或叠满。
   * 传 null 取消锁定。同时只能锁 1 张，锁另一张会顶掉前一张。
   */
  lockCard(cardId, pid = this.viewPid) {
    const p = this.players[pid];
    if (!p) return fail('玩家不存在');
    if (this.phase !== 'draft' || !p.draft) return fail('不在选卡阶段');
    if (cardId === null) {
      p.locked = null;
      return ok();
    }
    if (!p.draft.includes(cardId)) return fail('该卡不在本次选项中');
    p.locked = cardId;
    return ok();
  }

  /** 重算标签计数，激活新达成的羁绊档位。卡牌不会被移除，所以只会单向激活。 */
  syncSynergy(pid = this.viewPid) {
    const p = this.players[pid];
    const counts = {};
    for (const id of Object.keys(p.owned)) {
      if (p.owned[id] <= 0) continue;
      const c = CARD_BY_ID[id];
      if (!c || !c.tags) continue;
      for (const t of c.tags) counts[t] = (counts[t] || 0) + 1;
    }
    p.tagCount = counts;
    for (const syn of SYNERGIES) {
      const n = counts[syn.tag] || 0;
      let tier = 0;
      // 「催化剂」（0.46.0）：所有羁绊门槛 −1
      const needShift = this.hasRelic('catalyst') ? 1 : 0;
      for (let i = 0; i < syn.tiers.length; i++) if (n >= Math.max(1, syn.tiers[i].need - needShift)) tier = i + 1;
      const prev = p.synergyTier[syn.tag] || 0;
      if (tier > prev) {
        for (let i = prev; i < tier; i++) syn.tiers[i].apply(this.viewOf(pid));
        p.synergyTier[syn.tag] = tier;
        this.emit({ t: 'synergy', tag: syn.tag, tier, desc: syn.tiers[tier - 1].desc, pid });
      }
    }
  }

  reroll(pid = this.viewPid) {
    const p = this.players[pid];
    if (!p) return fail('玩家不存在');
    if (this.phase !== 'draft') return fail('不在选卡阶段');
    if (!p.draft) return fail('不在选卡阶段');
    if (p.rerolls <= 0) return fail('没有重随次数');
    p.rerolls -= 1;
    p.draft = this.rollDraft(pid);
    return ok();
  }

  skipDraft(pid = this.viewPid) {
    const p = this.players[pid];
    if (!p) return fail('玩家不存在');
    if (this.phase !== 'draft' || !p.draft) return fail('不在选卡阶段');
    this.gold += this.econ.skipDraftGold;
    this.stats.goldEarned += this.econ.skipDraftGold;
    this.afterDraft(pid);
    return ok();
  }

  /**
   * 赠卡（设计文档 §8.3 ①）：把本次选项里的一张卡送给队友。
   * 赠卡会**消耗自己这一轮的选卡机会**——这就是「我出卡、你出钱」的定价。
   * 队友必须还没选完；卡会直接进入队友的选项列表。
   */
  giveCard(cardId, toPid, pid = this.viewPid) {
    if (this.phase !== 'draft') return fail('不在选卡阶段');
    const p = this.players[pid];
    const q = this.players[toPid];
    if (!p || !q) return fail('玩家不存在');
    if (pid === toPid) return fail('不能送给自己');
    if (!p.draft || p.draftDone) return fail('你已经选完了');
    if (!q.draft || q.draftDone) return fail('队友已经选完了');
    if (!p.draft.includes(cardId)) return fail('该卡不在你的选项中');
    if (!q.draft.includes(cardId)) q.draft = [...q.draft, cardId];
    this.emit({ t: 'gift', from: pid, to: toPid, id: cardId });
    // 赠卡视同完成一次选卡：还有精英宝箱的额外次数就继续抽
    this.afterDraft(pid);
    return ok();
  }

  /** 服务器专用：标记玩家在线 / 掉线。掉线后该路怪物生命在宽限期后 ×0.5。 */
  setOnline(pid, online) {
    const p = this.players[pid];
    if (!p) return fail('玩家不存在');
    if (p.online === online) return ok();
    p.online = online;
    p.offlineAt = online ? -1 : this.time;
    this.emit({ t: online ? 'rejoin' : 'leave', pid });
    return ok();
  }

  /** 个人贡献与星尘分配占比（设计文档 §8.2「贡献记账」） */
  contribution() {
    const w = COOP.contrib;
    const rows = this.players.map((p) => {
      const s = p.stats;
      const score =
        s.damage * w.damage + s.kills * w.kills + s.goldSpent * w.goldSpent + s.leaks * w.leaks;
      return { pid: p.id, name: p.name, lane: p.lane, score, ...s };
    });
    const total = rows.reduce((a, r) => a + Math.max(0, r.score), 0);
    for (const r of rows) r.share = total > 0 ? Math.max(0, r.score) / total : 1 / rows.length;
    return rows;
  }

  // ═══════════════════════════ 商店（阶段四，0.9.0） ═══════════════════════════
  //
  // 规则与定价见 config.js 的 SHOP / SHOP_ITEMS 注释。三条约束：
  //   1. 货架用**独立随机流**（种子 + 波次派生），不消耗主 rng。
  //      否则「看一眼商店」就会扰动整局抽卡序列——和 waveTraits 是同一个坑。
  //   2. 只有备战阶段能买，且**所有校验都在扣钱之前**（含「这个方向还有没有卡」）。
  //   3. 效果只落到既有状态（mods / gold / owned / rerolls），不引入并行状态机。

  /** 队伍货架格数：取所有玩家里最大的（黑市开的是同一个货架，所以是全队收益） */
  shopSlots() {
    let n = SHOP.baseSlots;
    for (const p of this.players) n = Math.max(n, p.mods.shop.slots);
    return n;
  }

  /** 是否已解锁进阶商品（任一玩家有「黑市」即可） */
  shopPremium() {
    return this.players.some((p) => p.mods.shop.premium);
  }

  /** 这件商品现在还能不能进货架 */
  shopEligible(id) {
    const item = SHOP_ITEMS[id];
    if (!item) return false;
    if (item.premium && !this.shopPremium()) return false;
    // 所有玩家都买满了每局限购 → 这件不再进货架
    if (item.runLimit > 0) {
      const anyLeft = this.players.some((p) => (p.shopBought[id] || 0) < item.runLimit);
      if (!anyLeft) return false;
    }
    return true;
  }

  /**
   * 刷新本波货架。货架内容只由「种子 + 波次 + 当前限购状态」决定，
   * 用**派生随机流**算，不读也不写主 rng（所以不会扰动整局抽卡序列）。
   * 没有买过东西时对同一波重复调用是幂等的（selftest 有断言）。
   * 调用时机：reset（第 1 波）与 nextPrep（每波开始）。
   */
  beginShop() {
    const slots = this.shopSlots();
    const r = makeRng((this.seed ^ Math.imul(this.wave, 0x9e3779b1) ^ 0x51f7a3d5) >>> 0);
    // 常备商品（0.19.0）不参与随机上架，固定追加在最后：它是金币的最终出口，
    // 不能靠运气——「有钱但货架上没东西可买」是最难受的状态。
    const always = (SHOP.alwaysItems || []).filter((id) => this.shopEligible(id));
    const avail = SHOP_ORDER.filter((id) => !always.includes(id) && this.shopEligible(id));
    const picked = [];
    while (picked.length < slots && avail.length) {
      const it = r.weighted(avail.map((id) => ({ w: SHOP_ITEMS[id].w, id })));
      picked.push(it.id);
      avail.splice(avail.indexOf(it.id), 1);
    }
    this.shop = { wave: this.wave, items: [...picked, ...always].map((id) => ({ id, stock: 1 })) };
  }

  /** 某玩家看到的售价（打折卡只影响自己，不影响队友）；界面显示也用这个 */
  shopPrice(item, pid = this.viewPid) {
    const p = this.players[pid];
    const mul = p ? p.mods.shop.priceMul : 1;
    // 可重复购买的商品会通胀（0.19.0）：同一件每买一次，下一次 +50%
    const bought = p?.shopBought?.[item.id] || 0;
    const ramp = item.runLimit === 0 ? 1 + SHOP.rampPerBuy * bought : 1;
    return Math.max(1, Math.round(item.price * ramp * mul));
  }

  /**
   * 按稀有度权重抽一张「该玩家还没叠满」的卡（商店秘卷用）。
   * 用主 rng：这是玩家的一次真实指令，不是「预览」，所以应当参与确定性序列。
   * @param {string|null} dir 限定方向（null = 不限）
   * @param {string[]|null} rarities 限定稀有度（null = 不限）
   * @returns {string|null} 没有可拿的卡时返回 null
   */
  rollScrollCard(pid, dir = null, rarities = null) {
    const p = this.players[pid];
    const pool = CARDS.filter((c) => {
      if ((p.owned[c.id] || 0) >= c.max) return false;
      // 英雄专属卡也不该被别的英雄从秘卷里抽到
      if (c.heroOnly && c.heroOnly !== p.heroId) return false;
      if (dir && c.dir !== dir) return false;
      if (rarities && !rarities.includes(c.rarity)) return false;
      return true;
    });
    if (!pool.length) return null;
    return this.rng.weighted(pool.map((c) => ({ w: this.rarityWeight(c), c }))).c.id;
  }

  /** 商品效果落地。card 类由调用方先抽好 cardId 再传进来 */
  applyShopItem(item, pid, cardId = null) {
    const p = this.players[pid];
    if (cardId) {
      this.applyCardTo(pid, cardId);
      return;
    }
    switch (item.effect) {
      case 'gear':
        p.mods.tower[item.field] *= item.mul;
        break;
      case 'slot':
        p.mods.build.slotCap += item.add;
        break;
      case 'reroll':
        p.rerolls += item.add;
        break;
      case 'hero':
        p.mods.hero.hpMul *= item.hpMul;
        p.mods.hero.atkMul *= item.atkMul;
        if (!p.hero.dead) p.hero.hp = this.heroMaxHp(pid);
        break;
      /** 融合核心（0.44.0 · §4.6 的 ①-b）：Lv6 融合的材料 */
      case 'core':
        p.fusionCores = (p.fusionCores || 0) + (item.add || 1);
        break;
      /** 遗物匣（0.46.0 · §6.7）：开出三选一，选完调 `pickRelic` */
      case 'relicbox':
        this.openRelicBox();
        break;
      default:
        break;
    }
  }

  /**
   * 买货架上第 index 件商品。货架是全队共享的，所以每件只有 1 份库存。
   * 校验顺序：阶段 → 库存 → 限购 → 金币 → 效果可落地，全部通过才扣钱。
   */
  buyShopItem(index, pid = this.viewPid) {
    if (this.phase !== 'prep') return fail('只能在备战阶段购物');
    const p = this.players[pid];
    if (!p) return fail('玩家不存在');
    const offer = this.shop?.items?.[index];
    if (!offer) return fail('货架上没有这件商品');
    if (offer.stock <= 0) return fail('这件已经卖光了');
    const item = SHOP_ITEMS[offer.id];
    if (!item) return fail('未知商品');
    if (item.premium && !this.shopPremium()) return fail('需要「黑市」才能买进阶商品');
    const bought = p.shopBought[item.id] || 0;
    if (item.runLimit > 0 && bought >= item.runLimit) return fail(`这件每局最多买 ${item.runLimit} 次`);
    const price = this.shopPrice(item, pid);
    if (this.gold < price) return fail('金币不足');

    // 卷轴类先抽卡：抽不到（该方向已叠满）就不扣钱
    let cardId = null;
    if (item.effect === 'card') {
      cardId = this.rollScrollCard(pid, item.dir ?? null, item.rarities ?? null);
      if (!cardId) return fail('已经没有可以拿的卡了');
    }

    this.gold -= price;
    p.stats.goldSpent += price;
    p.shopBought[item.id] = bought + 1;
    offer.stock -= 1;
    this.applyShopItem(item, pid, cardId);
    this.emit({ t: 'buy', item: item.id, card: cardId, price, pid });
    return ok();
  }

  // ═══════════════════════════ 主循环 ═══════════════════════════

  /** 推进一个逻辑帧（DT = 0.05s） */
  tick() {
    if (this.phase === 'victory' || this.phase === 'defeat') return;
    this.tickCount += 1;
    this.time += DT;

    switch (this.phase) {
      case 'prep':
        for (const p of this.players) this.updateHero(p);
        this.updateClones();
        /** 跨人融合请求的 30 秒超时（0.45.0） */
        this.updateFuseReq();
        this.phaseTimer -= DT;
        if (this.phaseTimer <= 0) this.startCombat();
        break;
      case 'combat':
        this.updateSpawns();
        for (const p of this.players) this.updateHero(p);
        // 自动施放放在英雄更新之后、塔与投射物之前：这一帧放出去的技能同一帧就能结算
        for (const p of this.players) this.autoCastStep(p.id);
        this.updateClones();
        this.updateTowers();
        this.updateProjectiles();
        this.updateZones();
        this.updateMonsters();
        if (this.phase === 'combat' && this.spawnQueue.length === 0 && this.monsters.length === 0) {
          /**
           * 幕间整备（0.41.0）：第 10 波（第一幕 Boss）打完、结算之前给一次。
           * 放在 `endWave` 之前，是因为它送的塔位 / 英雄上限要立刻体现在这次结算的数值里
           * （辅助塔产金按新塔位算、下一波的备战也按新上限）。
           */
          if (this.wave === ACTS[0].to && !this.intermissionDone) {
            this.intermissionDone = true;
            this.applyIntermission();
          }
          this.endWave();
        }
        break;
      case 'settle':
        this.phaseTimer -= DT;
        if (this.phaseTimer <= 0) {
          // 无尽模式永远不结算成「胜利」—— 它只有「被打崩」这一种结局（0.16.0）
          if (!this.mode.endless && this.wave >= this.waveMax) {
            this.phase = 'victory';
            this.result = 'victory';
            this.emit({ t: 'victory' });
          } else {
            this.beginDraft();
          }
        }
        break;
      case 'draft':
        // 单机选卡不计时；联机是 20s 窗口，超时自动选（设计文档 §8.3 ③）
        if (this.playerCount > 1) {
          this.phaseTimer -= DT;
          if (this.phaseTimer <= 0) this.autoDraft();
        }
        break;
      default:
        break;
    }
  }

  // ═══════════════════════════ 阶段流转 ═══════════════════════════

  /**
   * 第 n 波的怪物编排。
   *
   * 标准局直接读 `WAVES` 表；**无尽模式（0.16.0）在 10 波之后程序化续写**：
   * 循环复用 WAVES 的编排当模板（保证近战 / 远程 / 飞行 / 重甲 / 治疗的手调配比还在），
   * 数量随波次缓慢上涨，每 `bossEvery` 波补一个 Boss，怪物生命继续吃 `HP_GROWTH`。
   *
   * 为什么是「循环模板 + 数量微涨」而不是从头生成：模板的配比是手调过的，程序化重排只会更差；
   * 而无尽的难度本来就主要由 `HP_GROWTH` 的指数曲线给——第 11 波的小兵血量已经是第 1 波的 25 倍。
   * 所以这里只负责「别让第 11 波忽然变得比第 10 波简单」。
   */
  /**
   * 一局的考题顺序（0.38.0 · §7.6）：**一次洗牌**，不是每波抽签。
   *
   * 为什么洗牌：抽签会出现「一串简单题」（比如连续 4 波数量考），一局就白送了。
   * 洗牌保证 6 波里 6 个标签各出现一次 —— 难度波动的来源只剩「顺序」。
   * 随机流用 `seed ^ 常量` 派生，不消耗主 rng（和 bossType / 精英词条同一套做法）。
   */
  examOrder() {
    if (this._examOrder) return this._examOrder;
    const r = makeRng((this.seed ^ 0x85ebca6b) >>> 0);
    const pool = [...EXAM_ORDER];
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(r.next() * (i + 1));
      const t = pool[i];
      pool[i] = pool[j];
      pool[j] = t;
    }
    this._examOrder = pool;
    return pool;
  }

  /** 第 n 波考什么；不在考题区间 / 非标准局返回 null（副本用同一个 seed，算出来一定一致） */
  examFor(n) {
    if (this._forceExam) return EXAMS[this._forceExam] || null;
    // 第一幕（3–8 波）用洗牌 A
    if (n >= EXAM_WAVES.from && n <= EXAM_WAVES.to) {
      const order = this.examOrder();
      const id = order[n - EXAM_WAVES.from];
      return id ? EXAMS[id] || null : null;
    }
    // 第二幕（11–19 波）：**换一条洗牌**（另一段随机流），所以两幕的考题顺序不同
    if (n >= ACT2_EXAM_WAVES.from && n <= ACT2_EXAM_WAVES.to) {
      const order = this.examOrder2();
      const id = order[(n - ACT2_EXAM_WAVES.from) % order.length];
      return id ? EXAMS[id] || null : null;
    }
    // 无尽模式打到 20 波以后：继续按第二幕的洗牌循环
    if (this.mode.endless && n > ACTS[ACTS.length - 1].to) {
      const order = this.examOrder2();
      const id = order[(n - ACT2_EXAM_WAVES.from) % order.length];
      return id ? EXAMS[id] || null : null;
    }
    return null;
  }

  /** 第二幕的洗牌（和第一幕用不同的盐，避免两幕顺序一样） */
  examOrder2() {
    if (this._examOrder2) return this._examOrder2;
    const r = makeRng((this.seed ^ 0x27d4eb2f) >>> 0);
    const pool = [...EXAM_ORDER];
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(r.next() * (i + 1));
      const t = pool[i];
      pool[i] = pool[j];
      pool[j] = t;
    }
    this._examOrder2 = pool;
    return pool;
  }

  /**
   * 扫参 / 测试用：把所有考题波都锁定成同一个标签（`balance.mjs --exam <id>`）。
   * 传非法 id 等于取消强制。**只在工具里用**，服务器不会调用它。
   */
  forceExam(id) {
    this._forceExam = EXAMS[id] ? id : null;
    return !!this._forceExam;
  }

  /**
   * 等效生命预算（§7.6 的保护措施 1）：**原来固定波次表第 3–8 波的平均总生命**。
   *
   * 考题的模板按它缩放单只血量（`hpScale`），所以「这一波有多硬」仍然只由
   * `HP_GROWTH` 决定，考题只决定「它长什么样、考什么」。不归一的话，
   * 数量考（24 只小兵）与对空考（8 只飞行）的实际生命会差 3 倍，难度就跟着标签随机了。
   */
  examBudget() {
    if (this._examBudget) return this._examBudget;
    let sum = 0;
    let n = 0;
    for (let w = EXAM_WAVES.from; w <= EXAM_WAVES.to; w++) {
      let hp = 0;
      for (const g of WAVES[w - 1] || []) hp += (MONSTERS[g.type]?.hp || 0) * g.count;
      sum += hp;
      n += 1;
    }
    this._examBudget = n ? sum / n : 1;
    return this._examBudget;
  }

  /**
   * 把考题模板变成一波编排：单只血量缩放，使总生命 = `examBudget()`。
   *
   * ⚠️ **生命预算归一 ≠ 难度归一**（0.38.0 实测）：同样是 1100 点生命，
   * 「4 只重甲 + 8 小兵」（慢、肉）比「24 只小兵」（快、脆）好打得多 ——
   * 前者给塔的开火时间多一倍。所以每个标签还要一个 `hpCoef` 单独校准（见 EXAMS 的注释）。
   */
  examGroups(exam) {
    const coef = Number(exam.hpCoef) > 0 ? Number(exam.hpCoef) : 1;
    /**
     * 0.38.0：**通用骨架 + 考题主料**（见 config 的 `EXAM_SKELETON` 注释）。
     * 骨架让每一波都有「能打的怪」（收入与节奏），主料决定这一波考什么。
     */
    const merged = [...EXAM_SKELETON, ...exam.groups];
    // 数量先乘 EXAM_COUNT_MUL（收入 / 节奏），再按总生命除回去（危险）—— 两个轴分开调
    const scaled = merged.map((g) => ({
      ...g,
      count: Math.max(1, Math.round(g.count * EXAM_COUNT_MUL)),
    }));
    let raw = 0;
    for (const g of scaled) raw += (MONSTERS[g.type]?.hp || 0) * g.count;
    const k = (raw > 0 ? this.examBudget() / raw : 1) * coef;
    return scaled.map((g) => ({ ...g, hpScale: k }));
  }

  waveGroups(n) {
    if (n <= WAVES.length) {
      const exam = this.examFor(n);
      const base = exam ? this.examGroups(exam) : WAVES[n - 1] || [];
      return withBoss(base, this.bossForWave(n));
    }
    /**
     * 第二幕（0.41.0 · §10.7）：第 11–19 波继续走考题，第 15 / 20 波是 Boss 波。
     * 与第一幕的区别只有一个：**血量曲线换了**（见 `waveHpMul`），编排结构完全一样。
     */
    if (n <= 20) {
      if (ACT2_BOSS_WAVES.includes(n)) {
        /**
         * 0.50.1：第 20 波是整局终局，不能只有一只 Boss。先来 52 只满血杂兵（密集出怪 + 治疗兵），
         * Boss 第 14 秒登场 —— 所有小怪在 10.2 秒前出完，Boss 最后出场但场上仍有小怪可形成合围压力。
         */
        if (n === 20) {
          return withBoss(
            [
              { type: 'grunt', count: 16, interval: 0.45, delay: 0, hpScale: 1 },
              { type: 'runner', count: 12, interval: 0.35, delay: 1.5, hpScale: 1 },
              { type: 'armored', count: 5, interval: 0.8, delay: 3, hpScale: 1 },
              { type: 'flyer', count: 8, interval: 0.6, delay: 4.5, hpScale: 1 },
              { type: 'bomber', count: 5, interval: 0.75, delay: 6, hpScale: 1 },
              { type: 'healer', count: 2, interval: 1.5, delay: 8, hpScale: 1 },
              { type: 'resist', count: 4, interval: 0.9, delay: 7.5, hpScale: 1 },
              { type: 'boss', count: 1, interval: 0, delay: 14 },
            ],
            this.bossForWave(n),
          );
        }
        return withBoss(
          [{ type: 'boss', count: 1, interval: 0, delay: 6 }],
          this.bossForWave(n),
        );
      }
      const exam = this.examFor(n);
      // 第二幕的考题波：骨架 + 主料，**数量不随波次涨**（涨的是血量，见 waveHpMul）
      const grow = 1 + (n - ACT2_EXAM_WAVES.from) * 0.06;
      const base = exam ? this.examGroups(exam).map((g) => ({ ...g, count: Math.max(1, Math.round(g.count * grow)) })) : [];
      return withBoss(base, this.bossForWave(n));
    }
    if (!this.mode.endless) return [];
    /**
     * 无尽模式 > 20 波：继续用第二幕的考题，数量随波次线性上涨；每 `bossEvery` 波补一只 Boss。
     */
    const extra = n - 20;
    const grow = 1 + extra * 0.1;
    const exam = this.examFor(n);
    const out = exam
      ? this.examGroups(exam).map((g) => ({ ...g, count: Math.max(1, Math.round(g.count * grow)) }))
      : [];
    const every = this.mode.bossEvery || 5;
    if (n % every === 0) out.push({ type: 'boss', count: Math.max(1, Math.floor(n / 10)), interval: 4, delay: 8 });
    return withBoss(out, this.bossForWave(n));
  }

  /**
   * 第 n 波该出哪一只 Boss（0.29.0）。
   *
   * 标准局整局固定 `bossType`（seed 决定 → 「再来一局」换种子就换一只）；
   * 无尽模式每 `bossEvery` 波按 `BOSS_ORDER` 循环，所以打得够深三只都会遇到。
   * 注意：这里的返回值必须**只依赖 seed / 波次 / 模式**，副本才能和服务器算出同一只。
   */
  bossForWave(n) {
    if (this.forcedBoss) return this.forcedBoss;
    // 第一幕第 10 波：规则图打自己的 Boss，其余按 seed 抽
    if (n <= 10) return this.map.boss || this.bossType;
    /**
     * 两幕结构（0.41.0）：一局会见到**三只不同的 Boss** ——
     * 第 10 波（第一幕终局）、第 15 波（中盘）、第 20 波（终局）。
     * 后两只是从 `BOSS_ORDER` 里按 `bossType` 顺延取的，所以同一 seed 的一局固定。
     */
    const idx = Math.max(0, BOSS_ORDER.indexOf(this.bossType));
    if (n <= 20) return BOSS_ORDER[(idx + (n <= 15 ? 1 : 2)) % BOSS_ORDER.length];
    // 无尽 > 20 波：继续每 5 波轮换（从「第 10 波那只」往后数，保证三只都会出现）
    const every = this.mode.bossEvery || 5;
    return BOSS_ORDER[(idx + Math.floor((n - 10) / every)) % BOSS_ORDER.length];
  }

  /**
   * 第 n 波的怪物生命倍率（0.41.0 · §10.7 的两幕曲线）。
   *
   * 第一幕：`HP_GROWTH^(n-1)`，**与旧版逐位相同**（基线不能被碰）。
   * 第二幕：`第一幕第 10 波 × stepMul × 1.22^(n-11)` —— 幕间跳一步，幕内平缓。
   * 直接把 1.38 用到第 20 波是 454 倍，玩家同期只成长 8.5 倍，必输。
   */
  /** 第 n 波的赏金倍率（0.41.0 · §10.7）：第二幕 ×1.5 */
  waveBountyMul(n) {
    return actOf(n).bountyMul || 1;
  }

  waveHpMul(n) {
    const a1 = ACTS[0];
    if (n <= a1.to) return Math.pow(a1.hpGrowth, n - 1);
    const a2 = ACTS[1] || a1;
    const base = Math.pow(a1.hpGrowth, a1.to - 1) * (a2.stepMul || 1);
    return base * Math.pow(a2.hpGrowth, n - (a2.from || a1.to + 1));
  }

  /**
   * 第 n 波精英怪的词条：{ monsterType: [traitId] }。
   * 用独立的随机流（种子 + 波次派生），不消耗主 rng —— 否则预告会扰动整局随机序列。
   * 结果按波缓存，保证「提前一波预告」与实际出怪完全一致。
   */
  waveTraits(n) {
    if (this.traitCache.has(n)) return this.traitCache.get(n);
    const out = {};
    const r = makeRng((this.seed ^ Math.imul(n, 0x9e3779b1)) >>> 0);
    for (const g of this.waveGroups(n)) {
      const def = MONSTERS[g.type];
      if (!def.elite || out[g.type]) continue;
      const pool = [...ELITE_TRAIT_POOL];
      const picked = [];
      for (let i = 0; i < ELITE_TRAIT_COUNT && pool.length; i++) {
        const idx = Math.floor(r.next() * pool.length);
        picked.push(pool.splice(idx, 1)[0]);
      }
      out[g.type] = picked;
    }
    this.traitCache.set(n, out);
    return out;
  }

  startCombat() {
    this.phase = 'combat';
    this.phaseTimer = 0;
    this.spawnClock = 0;
    this.waveLeaks = 0;
    const groups = this.waveGroups(this.wave);
    const traits = this.waveTraits(this.wave);
    const q = [];
    // 每路都出完整一波：人数 = 路数，每人守一路（设计文档 §8.1）。
    // 怪物总生命 = N × 单机，再乘 COOP.hpMul[N] 补偿「人越多越简单」。
    for (let lane = 0; lane < this.map.lanes.length; lane++) {
      for (const g of groups) {
        for (let i = 0; i < g.count; i++) {
          q.push({
            t: (g.delay || 0) + i * (g.interval || 0),
            type: g.type,
            lane,
            /** 出怪词条：考题模板自带的（如控制考的「疾行」）优先，其次是精英词条 */
            traits: g.traits || traits[g.type] || null,
            /** 考题的等效生命归一（0.38.0）：单只血量倍率，1 = 原始 */
            hpScale: g.hpScale ?? 1,
          });
        }
      }
    }
    q.sort((a, b) => a.t - b.t);
    this.spawnQueue = q;
    this.emit({ t: 'waveStart', wave: this.wave });
  }

  endWave() {
    const noLeak = this.waveLeaks === 0;
    const ec = this.econ;
    const me = this.econMods;
    const waveReward =
      Math.round((ec.waveBase + this.wave * ec.wavePerWave) * (ec.waveMul ?? 1)) +
      me.waveBonus;
    /** 「贪婪之眼」（0.46.0）：利息不再有上限 */
    const rawInterest = Math.floor(this.gold * me.interestRate);
    const interest = this.hasRelic('greedy_eye') ? rawInterest : Math.min(rawInterest, me.interestCap);
    const flawless = noLeak ? me.noLeakBonus : 0;

    // 辅助塔产金
    let supportGold = 0;
    for (const t of this.towers) {
      if (t.type === 'support') supportGold += this.towerStats(t).goldPerWave;
    }

    /** 后期发力（0.43.0）：第二幕起每波结算额外金币 */
    const late = actOf(this.wave).id === 2 ? me.lateBonus : 0;
    const total = waveReward + interest + flawless + supportGold + late;
    this.gold += total;
    this.stats.goldEarned += total;
    if (noLeak) this.stats.noLeakWaves += 1;

    // 「滚雪球」：连续 N 波存款达标 → 永久利息率提升（存款门槛随共享池放大）
    let snowball = 0;
    if (me.snowball) {
      if (this.gold >= SNOWBALL.minGold * this.playerCount) {
        this.snowballStreak += 1;
        if (this.snowballStreak >= SNOWBALL.waves) {
          this.snowballStreak = 0;
          const inc = this.econDiv(SNOWBALL.rate);
          me.interestRate += inc;
          snowball = inc;
        }
      } else {
        this.snowballStreak = 0;
      }
    }

    // 「完美主义」：无漏怪额外选一次卡（每局一次，全队每人各一次）
    let bonusDraft = false;
    if (noLeak && me.perfectionist && !this.perfectionistUsed) {
      this.perfectionistUsed = true;
      for (const p of this.players) p.pendingDrafts += 1;
      bonusDraft = true;
    }

    // 英雄升级并回满，结束倒地
    for (const p of this.players) {
      const h = p.hero;
      h.level = Math.min(this.heroLevelCap(p.id), h.level + 1);
      h.dead = false;
      h.reviveTimer = 0;
      h.hp = this.heroMaxHp(p.id);
      h.totemUsed = false;
      h.streak = 0;
      p.architectUsed = false;
    }
    this.clones.length = 0;

    this.lastSettle = {
      wave: this.wave,
      waveReward,
      interest,
      flawless,
      supportGold,
      snowball,
      bonusDraft,
      noLeak,
      total,
      gold: this.gold,
    };
    this.phase = 'settle';
    this.phaseTimer = PHASE_TIME.settle;
    this.emit({ t: 'settle', ...this.lastSettle });
  }

  /**
   * 幕间整备（0.41.0 · §10.7）：第 10 波 Boss 结算时给一次。
   *
   * **只给「经济与上限类」**（用户拍板）：塔位 +2、英雄等级上限 +5、商店刷新、融合核心。
   * 三项都直接影响「第二幕怎么打」，但都不引入新的平衡变量（不是传说法卡、不是地图规则）。
   */
  applyIntermission() {
    const cfg = INTERMISSION;
    for (const p of this.players) {
      p.mods.build.slotCap += cfg.slotCapAdd;
      p.mods.hero.levelCapBonus += cfg.heroCapAdd;
      p.fusionCores = (p.fusionCores || 0) + cfg.fusionCores;
    }
    /** 幕间整备送 1 个遗物（0.46.0 · §6.7）：三选一 */
    if (this.relics.length < RELIC_MAX) this.openRelicBox();
    /** 利息上限 120（§10.7）：第二幕的钱更多，利息封顶要跟着抬，否则存钱流直接失效 */
    this.econMods.interestCap = Math.max(this.econMods.interestCap, cfg.interestCap);
    // 商店免费刷新一次（不算重随）
    this.beginShop();
    this.emit({
      t: 'intermission',
      wave: this.wave,
      slotCap: this.players[0]?.mods.build.slotCap || 0,
      heroCap: this.heroLevelCap(0),
    });
  }

  beginDraft() {
    this.phase = 'draft';
    /** 「时之沙」（0.46.0）：选卡窗口 +5 秒 */
    const sand = this.hasRelic('sandglass') ? 5 : 0;
    this.phaseTimer = (this.playerCount > 1 ? COOP.draftTime : PHASE_TIME.draft) + sand;
    for (const p of this.players) {
      p.draft = this.rollDraft(p.id);
      p.draftDone = false;
      this.emit({ t: 'draft', pid: p.id, options: p.draft });
    }
  }

  /** 联机选卡超时：没选的人自动拿第一张（设计文档 §8.3 ③） */
  autoDraft() {
    for (const p of this.players) {
      if (this.phase !== 'draft') break;
      if (p.draftDone || !p.draft) continue;
      const id = p.draft[0];
      if (id) this.pickCard(id, p.id);
      else this.skipDraft(p.id);
    }
  }

  /** 卡的抽中权重 = 稀有度基础权重 × 模式倍率（标准局倍率全为 1） */
  rarityWeight(card) {
    return RARITY[card.rarity].w * (this.mode.rarityBoost[card.rarity] ?? 1);
  }

  /**
   * 三个方向各出 1 张；某方向抽空时从其他方向补位。
   * 锁定的卡优先占一个位置（见 lockCard）。联机时每名玩家抽自己的。
   */
  rollDraft(pid = this.viewPid) {
    const p = this.players[pid];
    const want = this.mode.draftChoices + p.mods.draft.extraChoices;
    // 英雄专属卡不会发给别的英雄（否则「陨石」对游侠就是一张废牌）；
    // 图纸 / 精通这类 `towerOnly` 卡（0.42.0）**只有融出那座塔之后**才可能出现（§6.6）
    const eligible = (c) =>
      (p.owned[c.id] || 0) < c.max &&
      (!c.heroOnly || c.heroOnly === p.heroId) &&
      (!c.towerOnly || this.towers.some((t) => (t.owner ?? 0) === pid && t.type === c.towerOnly));
    const out = [];

    if (p.locked) {
      const c = CARD_BY_ID[p.locked];
      if (c && eligible(c)) out.push(c.id);
      else p.locked = null;
    }

    for (const dir of DIR_ORDER) {
      if (out.length >= want) break;
      if (out.some((id) => CARD_BY_ID[id].dir === dir)) continue;
      const pool = CARDS.filter((c) => c.dir === dir && eligible(c) && !out.includes(c.id));
      if (!pool.length) continue;
      out.push(this.rng.weighted(pool.map((c) => ({ w: this.rarityWeight(c), c }))).c.id);
    }
    while (out.length < want) {
      const pool = CARDS.filter((c) => eligible(c) && !out.includes(c.id) && c.dir !== 'forge');
      if (!pool.length) break;
      out.push(this.rng.weighted(pool.map((c) => ({ w: this.rarityWeight(c), c }))).c.id);
    }

    /**
     * 锻造卡「替换制」（0.42.0 · §6.6）：**25% 概率**把三张里的一张换成锻造卡，
     * 优先替换「已持有层数最多」的那张 —— 已经叠满的方向再给一张也是废牌。
     *
     * 为什么不做第 4 个方向：选卡仍是 3 选 1，加一个方向等于每次选卡质量 +33%，
     * 会直接动平衡基线（§6.1）。替换制只改「这一张是什么」，不改结构。
     */
    if (!this.forgeDisabled && out.length && this.rng.next() < 0.25) {
      const pool = CARDS.filter((c) => c.dir === 'forge' && eligible(c) && !out.includes(c.id));
      if (pool.length) {
        // 锁定的那张**不能被替换**（否则锁定就废了）
        let worst = -1;
        for (let i = 0; i < out.length; i++) {
          if (out[i] === p.locked) continue;
          if (worst < 0 || (p.owned[out[i]] || 0) > (p.owned[out[worst]] || 0)) worst = i;
        }
        if (worst >= 0) {
          out[worst] = this.rng.weighted(pool.map((c) => ({ w: this.rarityWeight(c), c }))).c.id;
        }
      }
    }
    return out;
  }

  /**
   * 某玩家完成一次选卡（选 / 跳 / 赠）。
   * 还有额外选卡次数（精英宝箱 / 完美主义）就再抽一轮；否则标记完成。
   * 所有人都完成才进下一波备战。
   */
  afterDraft(pid) {
    const p = this.players[pid];
    if (p.pendingDrafts > 0) {
      p.pendingDrafts -= 1;
      p.draft = this.rollDraft(pid);
      this.emit({ t: 'draft', pid, options: p.draft, bonus: true });
      return;
    }
    p.draft = null;
    p.draftDone = true;
    if (this.players.every((x) => x.draftDone)) this.nextPrep();
  }

  nextPrep() {
    this.wave += 1;
    this.phase = 'prep';
    /** 「时之沙」（0.46.0）：备战 +10 秒 */
    this.phaseTimer = PHASE_TIME.prep + (this.hasRelic('sandglass') ? 10 : 0);
    for (const p of this.players) {
      p.ready = false;
      p.draftDone = false;
    }
    // 每波备战刷新货架（第 1 波在 reset 里刷）
    this.beginShop();
    this.emit({ t: 'prepStart', wave: this.wave });
  }

  // ═══════════════════════════ 生成 ═══════════════════════════

  /**
   * @param {string} type 怪物类型
   * @param {number} dist 在路径上已走的距离
   * @param {number} hpScale 额外生命倍率
   * @param {number} lane 走哪一路（默认第 0 路）
   * @param {string[]|null} traits 挂哪些词条（见 config.js 的 TRAITS）
   */
  spawnMonster(type, dist = 0, hpScale = 1, lane = 0, traits = null) {
    const def = MONSTERS[type];
    /**
     * 第一幕 Boss 折扣（0.49.6）：**只对单机第 10 波的 Boss** 生效（生命 ×0.5 / 漏怪伤害 ×0.5）。
     * 第 15 / 20 波、联机（人数 > 1）与其它沙盒里的 Boss 保持原始数值 ——
     * 联机的难度由 `coopHpMul` / 地图 `hpMul` 单独负责，不能再叠一层折扣（否则 2/3/4 人直接 84–88%）。
     * 数据：第 10 波 Boss 只有 18.5% 被击杀、80% 漏进家；第 15 / 20 波是 68% / 77% ——
     * 不是 Boss 整体太强，是第一幕玩家战力接不住同档 Boss。
     */
    const bossTune = def.boss && this.wave === 10 && this.playerCount === 1 ? ACTS[0] : null;
    const bossHpMul = bossTune?.bossHpMul ?? 1;
    const hpMul =
      this.waveHpMul(this.wave) *
      hpScale *
      this.mode.monsterHpMul *
      this.coopHpMul *
      // 地图难度调节器（0.13.0）：几何对通关率的影响是刀刃式的（见 CHANGELOG 0.13.0），
      // 所以每张地图自己带一个生命倍率把难度拉回目标带。
      // 0.31.0 起联机大图（coop2/3/4）也带 hpMul（它们从 COOP.hpMul 表下沉过来的几何难度）。
      this.map.hpMul *
      this.laneHpMul();
    /**
     * 钻地巨虫（0.39.0）：**从地下钻出来**，直接跳过路径的 30%。
     * 放在算坐标之前改 `dist`，所以出生点就是 30% 处 —— 它不会「先冒头再瞬移」。
     */
    if (def.burrow) dist = this.map.lanes[lane].pathLen * def.burrow;
    const p = this.map.pointAt(lane, dist);
    const m = {
      id: this.nextId++,
      type,
      lane,
      hp: def.hp * hpMul * bossHpMul,
      maxHp: def.hp * hpMul * bossHpMul,
      dist,
      x: p.x,
      y: p.y,
      dirX: p.dirX,
      dirY: p.dirY,
      speed: def.speed,
      armor: def.armor || 0,
      magicResist: def.magicResist || 0,
      flying: !!def.flying,
      bounty: def.bounty,
      /** 第一幕 Boss 漏怪伤害折扣（0.49.6）；非第 10 波 Boss / 第二幕回退 1 */
      leak: def.boss ? Math.max(1, Math.round(def.leak * (bossTune?.bossLeakMul ?? 1))) : def.leak,
      melee: def.melee || 0,
      r: def.r,
      /** 出生时刻（0.30.0）：渲染层用它做「冒出来」的入场缩放，也随快照发给客户端 */
      bornAt: this.time,
      slowUntil: 0,
      slowFactor: 0,
      stunUntil: 0,
      /** 眩晕来源（0.32.0）：'ice' / 'shock' / 'bash'，只给渲染层换外观用 */
      stunKind: '',
      poisonStacks: 0,
      poisonDps: 0,
      poisonUntil: 0,
      /** 毒是谁挂的（贡献记账 + 毒伤倍率归属） */
      poisonOwner: 0,
      burnUntil: 0,
      burnDps: 0,
      /** 灼烧是谁挂的 */
      burnOwner: 0,
      quakeTimer: def.quakeEvery || 0,
      /** 震地间隔 / 瞬移间隔：放在实例上，P3 才能改（0.37.0 的「狂暴 / 瞬移更快」） */
      quakeEvery: def.quakeEvery || 0,
      blinkEvery: def.blinkEvery || 0,
      /** 虫母的召唤计时（0.29.0）；「召唤」词条也用它（0.36.0） */
      summonTimer: def.summonEvery || 0,
      /** 召唤参数：默认来自怪物定义，「召唤」词条会覆盖（见 TRAITS.summon） */
      summonEvery: def.summonEvery || 0,
      summonCount: def.summonCount || 0,
      summonType: def.summonType || '',
      /** 虚空行者的瞬移计时（0.29.0） */
      blinkTimer: def.blinkEvery || 0,
      /** 免疫减速（虚空行者）：applySlow 里直接返回 */
      slowImmune: !!def.slowImmune,
      regen: def.regen || 0,
      split: def.split || 0,
      controlImmune: false,
      /** 税关规则（0.34.0）：这只怪是否已经交过路费（每只只收一次） */
      tollPaid: false,
      /** 传送门规则（0.34.0）：是否已经穿过那道门（每只只触发一次） */
      gatePassed: false,
      // ─── Boss 阶段化（0.37.0 · §7.5）───
      /** 当前阶段（1 / 2 / 3）；非 Boss 恒为 1 */
      phase: 1,
      /** 转阶段的无敌到期时间 */
      invulnUntil: 0,
      /** 基础速度：P3 狂暴要乘在它上面，不能直接改 def（def 是共享常量） */
      baseSpeed: def.speed,
      /** 残影的到期时间（`despawnAt` 到了就消失，不给赏金也不算漏怪） */
      despawnAt: 0,
      /** 虚空行者 P2：瞬移后留残影 */
      hasDecoy: false,
      /** 虫母 P2 的幼虫：近战带毒（打在英雄身上的 DoT） */
      poisonTouch: null,
      /** 虫母 P2 之后，幼虫是否带毒（母体自己的字段，召唤时传给幼虫） */
      larvaPoison: null,
      // ─── 地图专属 Boss（0.39.0 · §7.5）───
      /** 死灵法师：复活计时 */
      reviveTimer: def.reviveEvery || 0,
      /** 折跃者：群体传送计时 */
      warpTimer: def.warpEvery || 0,
      /** 收税官：已经因为漏怪加速了几层 */
      leakStacks: 0,
      /** 暗影：没被照明就锁不住（配合迷雾规则的 isLit） */
      needsLight: !!def.needsLight,
      /** 沼泽巨兽：免疫毒 */
      poisonImmune: !!def.poisonImmune,
      // ─── 结构向敌人 / 行为词条（0.36.0）───
      /** 护盾（护盾怪出生自带 30%；「入盾」词条进射程时再加 20%） */
      shield: def.shield ? def.hp * hpMul * def.shield : 0,
      /** 「隐匿」：只有射程 ≤ HIDDEN_MAX_RANGE 的塔能锁定 */
      hidden: false,
      /** 「反射」：单次受伤 > 5% 最大生命时压制最近的塔 */
      reflect: false,
      /** 「传承」：死亡时把 50% 生命传给最近的同伴 */
      inherit: 0,
      /** 「贪婪」：死亡时偷走 30 金币 */
      stealGold: 0,
      /** 「入盾」：进射程时一次护盾（比例） */
      shieldOnSight: 0,
      /** 「入盾」是否已经触发过 */
      sighted: false,
      /** 吞噬者的吞塔冷却 / 沉默者的沉默计时 */
      eatCd: 0,
      /** 已经吞了几座塔（`EATER.maxTowers` 封顶，见 config 的注释） */
      ateCount: 0,
      silenceTimer: def.silencer ? SILENCER.every : 0,
      /** 窃贼：漏掉时改扣金币（不够才扣血） */
      stealOnLeak: def.thief ? THIEF.steal : 0,
      /** 传送陷阱的免疫到期时间（0.17.0）：见 fireTrap 的防锁怪注释 */
      warpImmuneUntil: 0,
      traits: traits ? [...traits] : [],
      dead: false,
    };
    for (const id of m.traits) {
      const tr = TRAITS[id];
      if (tr) tr.apply(m);
    }
    /**
     * 词条可能在 apply 里改掉召唤参数（「召唤」词条），所以计时器要在**词条之后**对齐一次。
     * 虫母自己的 `summonEvery` 也是 15，所以这条对齐对它是无操作。
     */
    if (m.summonEvery > 0 && m.summonTimer <= 0) m.summonTimer = m.summonEvery;
    this.monsters.push(m);
    return m;
  }

  updateSpawns() {
    if (!this.spawnQueue.length) return;
    this.spawnClock += DT;
    while (this.spawnQueue.length && this.spawnQueue[0].t <= this.spawnClock) {
      const s = this.spawnQueue.shift();
      this.spawnMonster(s.type, 0, s.hpScale ?? 1, s.lane ?? 0, s.traits ?? null);
    }
  }

  // ═══════════════════════════ 索敌与伤害 ═══════════════════════════

  /**
   * 射程内最靠前（离基地最近）的目标。
   * @param {boolean} canHitFlying 是否能打飞行怪
   *
   * 多路地图里各路长度可能不同，所以按 `dist / pathLen` 的**进度**比较先后，
   * 否则塔会优先打路更长的那一路（CHANGELOG 0.5.0 留下的待办，阶段三已修）。
   * 单路下 pathLen 是常数，排序结果与旧实现完全一致。
   */
  /**
   * Boss 阶段化（0.37.0 · §7.5）：按生命比例 66% / 33% 切三个阶段。
   *
   * 转阶段时**清空所有 debuff + 无敌 1 秒**：不然一套毒 / 冰冻流会在阶段边界上
   * 「直接把下一阶段也跳过去」，机制就只剩血条了。
   */
  updateBossPhase(m, def) {
    if (!def.boss) return;
    const cfg = BOSS_PHASES[m.type];
    if (!cfg) return;
    const frac = m.hp / m.maxHp;
    const want = frac <= cfg.at[1] ? 3 : frac <= cfg.at[0] ? 2 : 1;
    if (want <= m.phase) return;
    m.phase = want;
    // 清 debuff
    m.slowFactor = 0;
    m.slowUntil = 0;
    m.stunUntil = 0;
    m.poisonStacks = 0;
    m.poisonDps = 0;
    m.poisonUntil = 0;
    m.burnDps = 0;
    m.burnUntil = 0;
    /** 专精附加状态（0.51.0）：阶段转换清空霜爆待触发与标记 */
    m.freezeBurst = null;
    m.freezeBurstAt = 0;
    m.markUntil = 0;
    m.markBonus = 0;
    m.invulnUntil = this.time + PHASE_INVULN;
    this.emit({ t: 'phase', x: m.x, y: m.y, phase: want, bossType: m.type });

    const p = cfg[want === 2 ? 'p2' : 'p3'];
    if (!p) return;
    if (p.speedMul) m.speed = m.baseSpeed * p.speedMul;
    if (p.quakeEvery) m.quakeEvery = p.quakeEvery;
    if (p.summonCount) m.summonCount = p.summonCount;
    if (p.blinkEvery) m.blinkEvery = p.blinkEvery;
    if (p.controlImmune) m.controlImmune = true;
    if (p.decoy) m.hasDecoy = true;
    if (p.larvaPoison) m.larvaPoison = p.larvaPoison;
    if (p.pauseDur) {
      // 虫母产卵：一次 6 只，但本体停 4 秒 —— 这是留给玩家的**破绽窗口**
      m.stunUntil = this.time + p.pauseDur;
      for (let i = 0; i < (m.summonCount || 4); i++) {
        this.pendingSummons = this.pendingSummons || [];
        this.pendingSummons.push({
          type: m.summonType,
          dist: Math.max(0, m.dist - 20 - i * 10),
          lane: m.lane,
          poison: m.larvaPoison || null,
        });
      }
      this.emit({ t: 'summon', x: m.x, y: m.y, boss: true });
    }
  }

  /**
   * 某只怪是否「被照明」（0.34.0 迷雾规则）。
   *
   * 光源只有两种：**活着的英雄周围 200px** 与**辅助塔的光环范围**（不分主人 —— 灯是全队的）。
   * 飞行怪永远算看得见（它们在天上，雾在地面）。
   * 没有这条规则时恒返回 true，所以标准局 / 其它图的索敌一行都不用改。
   */
  isLit(m) {
    if (!this.hasRule('fog')) return true;
    if (m.flying) return true;
    // 侦察（0.43.0）：英雄的照明半径倍率
    const r = MAP_RULES.fog.heroLight;
    for (const p of this.players) {
      const h = p.hero;
      if (h.dead) continue;
      const hr = r * (p.mods.hero.lightMul || 1);
      if (dist2(h.x, h.y, m.x, m.y) <= hr * hr) return true;
    }
    for (const t of this.towers) {
      if (t.type !== 'support') continue;
      // 被震晕的辅助塔不发光：这是「震地」在迷雾图上的额外价值，也让状态一致
      if (this.time < t.stunUntil) continue;
      const st = this.towerStats(t);
      if (dist2(t.x, t.y, m.x, m.y) <= st.range * st.range) return true;
    }
    return false;
  }

  /**
   * 塔的索敌（0.34.0 迷雾规则）：与 `findTarget` 同源，但额外要求目标「被照明」。
   * **只有塔需要照明** —— 英雄自己就是光源，所以技能索敌仍然走 `findTarget`。
   */
  findTowerTarget(x, y, range, canHitFlying, exclude = null) {
    /** 「隐匿」词条（0.36.0）：射程超过阈值的塔锁不住它 —— 狙击塔在这条词条面前会失效 */
    const blindToHidden = range > HIDDEN_MAX_RANGE;
    if (!this.hasRule('fog')) {
      if (!blindToHidden) return this.findTarget(x, y, range, canHitFlying, exclude);
      const r2 = range * range;
      let best = null;
      let bestProg = -1;
      for (const m of this.monsters) {
        if (m.dead || m === exclude || m.hidden) continue;
        if (m.flying && !canHitFlying) continue;
        if (dist2(x, y, m.x, m.y) > r2) continue;
        const prog = m.dist / this.map.lanes[m.lane].pathLen;
        if (prog > bestProg) { best = m; bestProg = prog; }
      }
      return best;
    }
    const r2 = range * range;
    let best = null;
    let bestProg = -1;
    for (const m of this.monsters) {
      if (m.dead || m === exclude) continue;
      if (m.flying && !canHitFlying) continue;
      if (blindToHidden && m.hidden) continue;
      /** 暗影（0.39.0）：没被照明就锁不住 —— 它只在迷雾图上出现，但判定复用 `isLit` */
      if (m.needsLight && !this.isLit(m)) continue;
      if (!this.isLit(m)) continue;
      if (dist2(x, y, m.x, m.y) > r2) continue;
      const prog = m.dist / this.map.lanes[m.lane].pathLen;
      if (prog > bestProg) {
        best = m;
        bestProg = prog;
      }
    }
    return best;
  }

  findTarget(x, y, range, canHitFlying, exclude = null) {
    const r2 = range * range;
    let best = null;
    let bestProg = -1;
    for (const m of this.monsters) {
      if (m.dead || m === exclude) continue;
      if (m.flying && !canHitFlying) continue;
      if (dist2(x, y, m.x, m.y) > r2) continue;
      const prog = m.dist / this.map.lanes[m.lane].pathLen;
      if (prog > bestProg) {
        best = m;
        bestProg = prog;
      }
    }
    return best;
  }

  /**
   * 距某点最近、且不在 exclude 里的敌人（电磁塔的电弧跳跃用，0.17.0）。
   * 与 findTarget 的区别：findTarget 挑「离基地最近」的，电弧跳跃要挑「离上一个目标最近」的。
   */
  nearestMonster(from, exclude, radius, canHitFlying, needLight = false) {
    const r2 = radius * radius;
    let best = null;
    let bestD = Infinity;
    for (const m of this.monsters) {
      if (m.dead || exclude.includes(m)) continue;
      if (m.flying && !canHitFlying) continue;
      // 「隐匿」词条（0.36.0）：EMP 的跳跃半径也算「射程」，所以跳不中隐匿怪
      if (radius > HIDDEN_MAX_RANGE && m.hidden) continue;
      // 迷雾规则（0.34.0）：电弧的每一跳也要有照明，否则 EMP 会变成这张图的免费解法
      if (needLight && !this.isLit(m)) continue;
      const d = dist2(m.x, m.y, from.x, from.y);
      if (d > r2 || d >= bestD) continue;
      bestD = d;
      best = m;
    }
    return best;
  }

  /**
   * @param {'phys'|'magic'|'poison'|'true'} type phys 受护甲减免；magic / poison 受魔抗减免；
   *        true 无视一切抗性（献祭光环这类「按最大生命扣血」用）
   * @param {'hero'|'tower'|'dot'|'zone'} src 伤害来源，影响赏金归属与吸血
   * @param {number} pid 伤害归属的玩家（贡献记账 + 该玩家的英雄 / 塔 mods）
   */
  dealDamage(m, amount, type, src, pid = this.viewPid, opts = null) {
    if (m.dead || amount <= 0) return 0;
    /** Boss 转阶段的 1 秒无敌（0.37.0）：防止爆发流把阶段机制整个跳过 */
    if (this.time < m.invulnUntil) return 0;
    /**
     * 巨盾（0.49.0 · §7.4）：塔的远程 / AOE 打在「被巨盾罩住的怪」身上是 0。
     * 英雄伤害不受影响（近战与技能），`pierce` 的塔通过 `opts.ignoreAegis` 穿透。
     */
    if (src === 'tower' && !opts?.ignoreAegis && this.aegisBlocks(m)) return 0;
    const p = this.players[pid];
    let d = amount;
    /**
     * 超导塔的易伤（0.42.0 · §4.7）：冻结 / 被脉冲命中期间受到的所有伤害 +20%。
     * 放在抗性之前 —「易伤」应该是**乘在最终伤害上**的，而不是只放大某一类。
     */
    if (this.time < (m.vulnUntil || 0)) d *= 1 + (m.vuln || 0);
    /** 标记（0.51.0）：全队伤害 +10%，不叠加；Boss 转阶段清掉 */
    if (this.time < (m.markUntil || 0)) d *= 1 + (m.markBonus || 0.1);
    if (type !== 'true') {
      // 「破甲之刃」：英雄伤害无视一部分抗性
      const pen = Math.min(1, (src === 'hero' ? p.mods.hero.armorPen : 0) + (opts?.armorPen || 0));
      if (type === 'phys') {
        let armor = m.armor || 0;
        /** 蚀甲（0.51.0）：每层毒按配置降低护甲（最多 3 层；Boss / 精英减半） */
        if (m.corrodePerStack && (m.poisonStacks || 0) > 0 && this.time < (m.poisonUntil || 0)) {
          const def = MONSTERS[m.type];
          const scale = def?.boss || def?.elite ? 0.5 : 1;
          armor *= 1 - Math.min(0.3, m.poisonStacks * m.corrodePerStack * scale);
        }
        d *= 1 - armor * (1 - pen);
      } else {
        d *= 1 - m.magicResist * (1 - pen);
      }
    }
    if (src === 'hero' && p.mods.hero.eliteDmg > 0) {
      const def = MONSTERS[m.type];
      if (def.elite || def.boss) d *= 1 + p.mods.hero.eliteDmg;
    }
    /** 跨人融合塔（0.49.7）会把合并后的 mods 通过 opts 传进来；没有则回退塔主 */
    const tm = opts?.mods || p.mods.tower;
    if (tm.resonance && this.time < m.slowUntil && m.poisonStacks > 0) {
      d *= tm.resonanceMul;
    }
    /**
     * 护盾（0.36.0）：护盾先吃伤害，而且**毒 / 灼烧打不动护盾**（§7.4 的「反构筑」），
     * 所以毒流必须配一套直接伤害，不能单走。溢出伤害只按 `SHIELD.overflowMul` 进血量 ——
     * 否则一发狙击就能「连盾带血」秒掉护盾怪，护盾就白设计了。
     */
    if (m.shield > 0) {
      if (src === 'dot') {
        // 持续伤害被护盾完全挡下（也不掉盾）：这是「毒对盾无效」的准确含义
        return 0;
      }
      const absorbed = Math.min(m.shield, d);
      m.shield -= absorbed;
      d -= absorbed;
      if (d > 0) d *= SHIELD.overflowMul;
      if (absorbed >= 0 && m.shield <= 0) this.emit({ t: 'shieldBreak', x: m.x, y: m.y });
    }
    m.hp -= d;
    this.stats.damage += d;
    p.stats.damage += d;
    /**
     * 「反射」行为词条（0.36.0）：单次受伤超过 5% 最大生命时，让最近的塔攻速 −50% 持续 3 秒。
     * 复用巨像震地的 `quakeUntil / quakeRate` 字段 —— 它本来就是「塔被压制」的通用状态。
     */
    if (m.reflect && amount > m.maxHp * 0.05) {
      let best = null;
      let bd = Infinity;
      for (const t of this.towers) {
        const dd = dist2(t.x, t.y, m.x, m.y);
        if (dd < bd) {
          bd = dd;
          best = t;
        }
      }
      if (best) {
        best.quakeUntil = this.time + 3;
        best.quakeRate = 0.5;
        this.emit({ t: 'reflect', x: best.x, y: best.y, tx: m.x, ty: m.y });
      }
    }
    if (m.hp <= 0) this.killMonster(m, src, pid);
    return d;
  }

  killMonster(m, src, pid = this.viewPid) {
    if (m.dead) return;
    /** 霜爆（0.51.0）：冻结中的目标被击杀也触发范围减速 */
    if (m.freezeBurst) this.triggerFreezeBurst(m);
    m.dead = true;
    m.hp = 0;
    this.stats.kills += 1;

    /**
     * 蔓延（0.51.0）：毒达到 4 层后，目标死亡时把 2 层毒扩散给 90px 内最近的 1 个敌人。
     * 只扩散一次，不消耗原目标的毒层；目标没有可扩散对象就无事发生。
     */
    if (
      m.poisonSpreadBranch &&
      (m.poisonStacks || 0) >= (m.poisonSpreadThreshold || 4) &&
      (m.poisonDps || 0) > 0 &&
      this.time < (m.poisonUntil || 0)
    ) {
      const radius = m.poisonSpreadRadius || 90;
      const o = this.nearestMonster(m, [m], radius, false, false);
      if (o) {
        this.emit({ t: 'boom', x: m.x, y: m.y, r: radius, kind: 'poison' });
        for (let i = 0; i < (m.poisonSpreadLayers || 2); i++) {
          this.applyPoison(
            o,
            m.poisonDps || 0,
            m.poisonMaxStacks || 4,
            4,
            m.poisonOwner ?? pid,
            m.poisonMods || null,
          );
        }
      }
    }

    /**
     * 「疫病绽放」（0.43.0）：**中毒的目标死亡时**，把剩余毒伤按比例炸给周围的怪。
     * 它把「毒塔只能单体叠层」变成「毒会传染」—— 和 §4.7 瘟疫炮的方向一致，但走的是卡牌路线。
     */
    const burst = m.poisonBurst || this.players[pid]?.mods.tower.poisonBurst;
    if (burst && (m.poisonStacks || 0) > 0) {
      const r2 = burst.radius * burst.radius;
      const dmg = burst.dmgFrac * (m.poisonDps || 0) * (m.poisonStacks || 0);
      if (dmg > 0) {
        this.emit({ t: 'boom', x: m.x, y: m.y, r: burst.radius, kind: 'poison' });
        for (const o of this.monsters) {
          if (o.dead || o === m) continue;
          if (dist2(o.x, o.y, m.x, m.y) > r2) continue;
          this.dealDamage(o, dmg, 'magic', 'tower', pid, { mods: m.poisonMods || this.players[pid]?.mods.tower });
        }
      }
    }

    const p = this.players[pid];
    p.stats.kills += 1;
    if (src === 'hero') p.stats.heroKills += 1;
    else if (src === 'tower') p.stats.towerKills += 1;

    // 第二幕赏金 ×1.5（0.41.0 · §10.7）：生命涨了钱必须跟着涨，否则「打不动」其实是「买不起」
    let bounty = m.bounty * this.econMods.bountyMul * this.waveBountyMul(this.wave);
    if (src === 'hero') bounty *= p.mods.hero.killBountyMul;
    const def = MONSTERS[m.type];
    if (def.elite || def.boss) bounty += this.econMods.eliteBounty;
    bounty = Math.round(bounty);
    this.gold += bounty;
    this.stats.goldEarned += bounty;
    p.stats.goldEarned += bounty;
    this.emit({ t: 'gold', x: m.x, y: m.y, amount: bounty });

    const h = p.hero;
    if (src === 'hero' && p.mods.hero.lifesteal > 0 && !h.dead) {
      h.hp = Math.min(this.heroMaxHp(pid), h.hp + this.heroMaxHp(pid) * p.mods.hero.lifesteal);
    }

    // 「连杀奖励」：英雄在窗口内连杀到指定数量
    if (src === 'hero' && this.econMods.killstreak) {
      if (this.time > h.streakUntil) h.streak = 0;
      h.streak += 1;
      h.streakUntil = this.time + KILLSTREAK.window;
      if (h.streak >= KILLSTREAK.count) {
        h.streak = 0;
        const bonus = this.econDiv(KILLSTREAK.gold);
        this.gold += bonus;
        this.stats.goldEarned += bonus;
        p.stats.goldEarned += bonus;
        this.emit({ t: 'gold', x: h.x, y: h.y - 20, amount: bonus, streak: true });
      }
    }

    /** Boss 掉落（0.48.0 · §7.5）：必须在 m.dead 之后、其它分叉之前结算 */
    if (MONSTERS[m.type]?.boss) this.dropBossLoot(m, pid);

    if (m.split > 0) {
      for (let i = 0; i < m.split; i++) {
        this.spawnMonster('grunt', Math.max(0, m.dist - i * 5), 1, m.lane);
      }
    }

    /**
     * 记一具尸体（0.39.0）：地面怪才会留下尸体，给「死灵法师」的复活用。
     * 骷髅本身不留尸体（否则死灵法师可以无限复读）。
     */
    if (!m.flying && m.type !== 'skeleton' && m.type !== 'void_decoy') {
      this.corpses.push({ dist: m.dist, lane: m.lane, maxHp: m.maxHp });
      if (this.corpses.length > 12) this.corpses.shift();
    }

    /**
     * 「传承」行为词条（0.36.0）：死亡时把 50% 生命传给最近的同伴。
     * 只传 `hp`，不传 `maxHp` —— 否则击杀会变成「把一只怪喂成另一只怪」，越打越硬。
     */
    if (m.inherit > 0) {
      let best = null;
      let bd = Infinity;
      for (const o of this.monsters) {
        if (o.dead || o === m) continue;
        const dd = dist2(o.x, o.y, m.x, m.y);
        if (dd < bd) {
          bd = dd;
          best = o;
        }
      }
      if (best) {
        const give = m.maxHp * m.inherit;
        best.hp = Math.min(best.maxHp, best.hp + give);
        this.emit({ t: 'inherit', x: m.x, y: m.y, tx: best.x, ty: best.y });
      }
    }

    /**
     * 「贪婪」行为词条（0.36.0）：死亡时偷走 30 金币（从共享池扣，不会扣成负数）。
     * 和窃贼（`stealGold` 字段）共用同一套账：这里只管「死的时候偷」。
     */
    if (m.stealGold > 0) {
      const loss = Math.min(this.gold, m.stealGold);
      this.gold -= loss;
      if (loss > 0) this.emit({ t: 'steal', x: m.x, y: m.y, amount: loss });
    }

    // 「烈焰」羁绊 II：灼烧中的敌人死亡时爆炸
    if ((m.burnExplode || p.mods.tower.burnExplode) && this.time < m.burnUntil) {
      const fx = SYNERGY_FX.burnExplode;
      const r2 = fx.radius * fx.radius;
      this.emit({ t: 'boom', x: m.x, y: m.y, r: fx.radius, kind: 'fire' });
      for (const o of this.monsters) {
        if (o.dead || o === m) continue;
        if (dist2(o.x, o.y, m.x, m.y) > r2) continue;
        this.dealDamage(o, fx.dmg, 'magic', 'tower', pid, { mods: m.burnMods || p.mods.tower });
      }
    }

    // 「霜冻」羁绊 II：被减速的敌人死亡时冻结周围
    if ((m.frostNova || p.mods.tower.frostNova) && this.time < m.slowUntil) {
      const fx = SYNERGY_FX.frostNova;
      const r2 = fx.radius * fx.radius;
      this.emit({ t: 'freeze', x: m.x, y: m.y, r: fx.radius });
      for (const o of this.monsters) {
        if (o.dead || o === m || o.controlImmune) continue;
        if (dist2(o.x, o.y, m.x, m.y) > r2) continue;
        this.applyStun(o, fx.dur, 'ice', pid);
      }
    }

    if (def.blast) {
      const r2 = def.blast * def.blast;
      for (const t of this.towers) {
        if (dist2(t.x, t.y, m.x, m.y) <= r2) t.stunUntil = this.time + def.blastStun;
      }
      this.emit({ t: 'boom', x: m.x, y: m.y, r: def.blast, kind: 'bomb' });
    }

    if (def.elite) {
      // 精英宝箱：击杀者多一次选卡
      p.pendingDrafts += 1;
      this.emit({ t: 'chest', x: m.x, y: m.y, pid });
    }

    if (m.poisonStacks > 0 && (m.poisonSpread || p.mods.tower.poisonSpread)) {
      const r2 = 100 * 100;
      for (const o of this.monsters) {
        if (o.dead || o === m) continue;
        if (dist2(o.x, o.y, m.x, m.y) > r2) continue;
        o.poisonStacks = Math.max(o.poisonStacks, m.poisonStacks);
        o.poisonDps = Math.max(o.poisonDps, m.poisonDps);
        o.poisonUntil = Math.max(o.poisonUntil, this.time + 4);
        o.poisonOwner = pid;
      }
    }

    /**
     * 墓园（0.34.0，§10.6）：被击杀的**地面**怪有 30% 概率在路径 85% 处复活成骷髅。
     *
     * 三个必须写死的细节：
     *   · 骷髅**不能再复活**（否则 A 死变 B、B 死变 A，无限循环）；
     *   · 血量 = 原怪的 40% 最大生命、**赏金 0**（有赏金就是刷钱机）；
     *   · 飞行怪不复活（墓园埋的是地面上的东西，而且飞行怪本来就绕过地形）。
     * 骷髅立刻进场，所以「杀得快」在后段反而会堆出一小波 —— 这是这张图的考题。
     */
    if (this.hasRule('graveyard') && !m.flying && !def.boss) {
      const gy = MAP_RULES.graveyard;
      if (m.type !== gy.monster && this.rng.chance(gy.chance)) {
        const lane = this.map.lanes[m.lane];
        const sk = this.spawnMonster(gy.monster, lane.pathLen * gy.at, 1, m.lane);
        sk.hp = sk.maxHp = Math.max(1, m.maxHp * gy.hpFrac);
        sk.bounty = 0;
        this.emit({ t: 'raise', x: sk.x, y: sk.y });
      }
    }

    this.emit({ t: 'death', x: m.x, y: m.y, r: m.r, monsterType: m.type, boss: !!def.boss });
  }

  /**
   * 施加眩晕 / 冻结（0.32.0）。
   * 之前所有来源都只写 `stunUntil`，渲染层只能一律画成「冰壳」——
   * 电磁塔的瘫痪、英雄的震地看起来都像被冰住了。
   * 现在多记一个 `stunKind`（纯表现字段，不影响任何数值），渲染层按来源换外观：
   *   'ice'   冰塔冻结 / 霜冻羁绊
   *   'shock' 电磁塔瘫痪
   *   'bash'  英雄震地 / 重锤
   * 规则：**新到期时间不早于旧的才覆盖来源**，否则短眩晕会把长冰冻的外观改掉。
   */
  /** 是否处于被控状态（减速 / 冻结 / 瘫痪）——过载、碎冰共用 */
  isControlled(m) {
    return this.time < (m.stunUntil || 0) || this.time < (m.slowUntil || 0);
  }

  /** 霜爆（0.51.0）：冻结结束或冻结目标死亡时，给周围敌人施加减速 */
  /** 范围减速（0.52.0：配方变种霜爆 / 超导霜爆共用；不叠加，取 applySlow 规则） */
  chillAt(x, y, radius, factor, dur, pid = 0, mods = null) {
    const r2 = radius * radius;
    this.emit({ t: 'freeze', x, y, r: radius });
    for (const m of this.monsters) {
      if (m.dead) continue;
      if (dist2(m.x, m.y, x, y) > r2) continue;
      this.applySlow(m, factor, dur, pid, mods);
    }
  }

  triggerFreezeBurst(m) {
    const fb = m.freezeBurst;
    if (!fb) return;
    m.freezeBurst = null;
    m.freezeBurstAt = 0;
    const r2 = (fb.radius || 70) ** 2;
    this.emit({ t: 'freeze', x: m.x, y: m.y, r: fb.radius || 70 });
    for (const o of this.monsters) {
      if (o.dead || o === m) continue;
      if (dist2(o.x, o.y, m.x, m.y) > r2) continue;
      this.applySlow(o, fb.slow ?? 0.3, fb.dur ?? 1.5, fb.pid ?? 0, fb.mods || null);
    }
  }

  applyStun(m, dur, kind, pid = this.viewPid) {
    // 沼泽规则（0.34.0）：冻结 / 瘫痪时长减半。**英雄的震地（bash）不算**——
    // 规则针对的是塔的控制流，英雄技能不该被地图砍。
    const scale = kind === 'bash' ? 1 : (this.players[pid]?.mods.tower.controlMul ?? 1);
    const until = this.time + dur * scale;
    if (until >= m.stunUntil) {
      m.stunUntil = until;
      m.stunKind = kind;
    }
  }

  applySlow(m, factor, dur, pid = this.viewPid, mods = null) {
    if (m.dead || m.controlImmune) return;
    // 虚空行者免疫减速（0.29.0）：「用冰塔把它磨死」这条解法对它无效
    if (m.slowImmune) return;
    // 「霜冻」羁绊 I：所有减速效果额外加成（封顶 80%）
    // 沼泽规则（0.34.0）：减速**比例**再乘 controlMul（0.5）——注意先加羁绊再乘规则，
    // 这样「霜冻 + 沼泽」仍然是「沼泽里控制弱」，而不是被羁绊抵消掉。
    const mt = mods || this.players[pid]?.mods.tower || {};
    const f = Math.min(0.8, (factor + mt.slowBonus) * mt.controlMul);
    /** 「霜冻」羁绊 II 是击杀判定；跨人融合时把触发资格记在怪身上，由击杀者结算 */
    if (mt.frostNova) m.frostNova = true;
    if (this.time >= m.slowUntil || f >= m.slowFactor) {
      m.slowFactor = f;
      m.slowUntil = this.time + dur;
    }
  }

  applyPoison(m, dps, maxStacks, dur, pid = this.viewPid, mods = null) {
    if (m.dead) return;
    /** 沼泽巨兽（0.39.0）：免疫毒 —— 沼泽图本来就鼓励毒流，它的 Boss 就是来废掉这条捷径的 */
    if (m.poisonImmune) return;
    const mt = mods || this.players[pid]?.mods.tower || {};
    m.poisonStacks = Math.min(maxStacks, m.poisonStacks + 1);
    m.poisonDps = dps * (mt.poisonDmgMul || 1);
    m.poisonUntil = this.time + dur;
    m.poisonOwner = pid;
    m.poisonMods = mt;
    /** 跨人融合的毒卡：把「扩散 / 疫病绽放」记在怪身上，击杀时不再只看击杀者 */
    if (mt.poisonSpread) m.poisonSpread = true;
    if (mt.poisonBurst) m.poisonBurst = mt.poisonBurst;
  }

  // ═══════════════════════════ 英雄 ═══════════════════════════

  updateHero(p) {
    const h = p.hero;
    if (h.dead) {
      h.reviveTimer -= DT;
      if (h.reviveTimer <= 0) this.doRevive(p);
      return;
    }
    const mh = p.mods.hero;

    /**
     * 英雄中毒（0.37.0，虫母 P2 的带毒幼虫）：每帧扣血，倒地照常走 `heroDown`。
     * 放在移动之前结算，这样「毒死」和「被打死」走的是同一条倒下流程。
     */
    if (h.poisonUntil > this.time) {
      h.hp -= h.poisonDps * DT;
      if (h.hp <= 0) {
        this.heroDown(p);
        return;
      }
    }

    const dx = h.tx - h.x;
    const dy = h.ty - h.y;
    const d = Math.hypot(dx, dy);
    const step = this.heroDef(p.id).speed * mh.speedMul * DT;
    if (d > 1) {
      const s = Math.min(d, step);
      h.x += (dx / d) * s;
      h.y += (dy / d) * s;
      h.moving = d > step;
      if (h.moving) h.lastMoveAt = this.time;
    } else {
      h.moving = false;
    }

    h.qCd = Math.max(0, h.qCd - DT);
    h.wCd = Math.max(0, h.wCd - DT);
    h.rCd = Math.max(0, h.rCd - DT);

    // 「献祭光环」：周围敌人每秒损失一定比例的最大生命
    if (mh.sacrifice) {
      const r2 = SACRIFICE.radius * SACRIFICE.radius;
      for (const m of this.monsters) {
        if (m.dead) continue;
        if (dist2(m.x, m.y, h.x, h.y) > r2) continue;
        const k = MONSTERS[m.type].boss ? 0.5 : 1;
        this.dealDamage(m, m.maxHp * SACRIFICE.pct * k * DT, 'true', 'hero', p.id);
      }
    }

    h.cd -= DT;
    if (h.cd <= 0) {
      const t = this.findTarget(h.x, h.y, this.heroDef(p.id).range, true);
      if (t) {
        h.cd = 1 / this.heroRate(p.id);
        this.heroAttack(p, t);
      } else {
        h.cd = 0;
      }
    }

    if (mh.summon) {
      h.summonTimer -= DT;
      if (h.summonTimer <= 0) {
        h.summonTimer = 20;
        this.clones.push({
          id: this.nextId++,
          owner: p.id,
          x: h.x + (this.rng.next() - 0.5) * 60,
          y: h.y + (this.rng.next() - 0.5) * 60,
          cd: 0,
          until: this.time + 15,
        });
        this.emit({ t: 'summon', x: h.x, y: h.y, pid: p.id });
      }
    }
  }

  heroAttack(p, t) {
    const h = p.hero;
    const mh = p.mods.hero;
    let dmg = this.heroAtk(p.id);
    // 「处决」（0.43.0）：对残血目标加伤
    if (mh.executeDmg > 0 && t.hp < t.maxHp * 0.25) dmg *= 1 + mh.executeDmg;
    const crit = mh.critChance > 0 && this.rng.chance(mh.critChance);
    if (crit) dmg *= mh.critMul;
    this.emit({ t: 'tracer', x1: h.x, y1: h.y, x2: t.x, y2: t.y, kind: 'hero', crit });
    this.dealDamage(t, dmg, this.heroDef(p.id).dmgType, 'hero', p.id);
    // 「连射」：普攻有几率立刻再来一箭（目标死了就顺势打下一个最靠前的）
    if (mh.extraShotChance > 0 && this.rng.chance(mh.extraShotChance)) {
      const t2 = t.dead ? this.findTarget(h.x, h.y, this.heroDef(p.id).range, true) : t;
      if (t2) {
        this.emit({ t: 'tracer', x1: h.x, y1: h.y, x2: t2.x, y2: t2.y, kind: 'hero' });
        this.dealDamage(t2, this.heroAtk(p.id), this.heroDef(p.id).dmgType, 'hero', p.id);
      }
    }
    // 「重锤」：普攻有几率击晕（概率随层数叠加，各自独立判定一次）
    if (mh.stunChance > 0 && !t.dead && !t.controlImmune && this.rng.chance(mh.stunChance)) {
      this.applyStun(t, HERO_CARD.hammerStun.dur, 'bash');
      this.emit({ t: 'stun', kind: 'bash', x: t.x, y: t.y });
    }
    h.attackCount += 1;
    if (mh.chainLightning && h.attackCount % 4 === 0) {
      this.chainLightning(p, t, dmg * 0.8, 4);
    }
  }

  chainLightning(p, first, dmg, jumps) {
    const hit = new Set([first.id]);
    let cur = first;
    const r2 = 180 * 180;
    for (let i = 0; i < jumps; i++) {
      let best = null;
      let bd = r2;
      for (const m of this.monsters) {
        if (m.dead || hit.has(m.id)) continue;
        const d = dist2(cur.x, cur.y, m.x, m.y);
        if (d < bd) {
          bd = d;
          best = m;
        }
      }
      if (!best) break;
      hit.add(best.id);
      this.emit({ t: 'tracer', x1: cur.x, y1: cur.y, x2: best.x, y2: best.y, kind: 'chain' });
      this.dealDamage(best, dmg, this.heroDef(p.id).dmgType, 'hero', p.id);
      cur = best;
    }
  }

  updateClones() {
    if (!this.clones.length) return;
    for (const c of this.clones) {
      if (this.time >= c.until) {
        c.done = true;
        continue;
      }
      c.cd -= DT;
      if (c.cd > 0) continue;
      const t = this.findTarget(c.x, c.y, this.heroDef(c.owner ?? 0).range, true);
      if (!t) {
        c.cd = 0;
        continue;
      }
      const p = this.players[c.owner ?? 0];
      c.cd = 1 / this.heroDef(c.owner ?? 0).rate;
      this.emit({ t: 'tracer', x1: c.x, y1: c.y, x2: t.x, y2: t.y, kind: 'clone' });
      this.dealDamage(t, this.heroAtk(p.id) * p.mods.hero.cloneAtkMul, this.heroDef(p.id).dmgType, 'hero', p.id);
    }
    this.clones = this.clones.filter((c) => !c.done);
  }

  heroDown(p = this.me) {
    const h = p.hero;
    if (h.dead) return;
    // 「守护图腾」：每波首次致命伤害免死并回复 50% 生命
    if (p.mods.hero.totem && !h.totemUsed) {
      h.totemUsed = true;
      h.hp = this.heroMaxHp(p.id) * 0.5;
      this.emit({ t: 'totem', x: h.x, y: h.y, pid: p.id });
      return;
    }
    h.dead = true;
    h.hp = 0;
    h.moving = false;
    h.reviveTimer = this.heroDef(p.id).reviveTime * p.mods.hero.reviveMul;
    p.stats.heroDowns += 1;
    this.emit({ t: 'heroDown', x: h.x, y: h.y, pid: p.id });
  }

  doRevive(p = this.me) {
    const h = p.hero;
    h.dead = false;
    h.reviveTimer = 0;
    h.hp = this.heroMaxHp(p.id);
    h.reviveCount += 1;
    p.stats.revives += 1;
    /** 再起（0.43.0）：复活后的短时间内攻速加成 */
    h.reviveHasteUntil = this.time + 4;
    this.emit({ t: 'heroRevive', x: h.x, y: h.y, pid: p.id });
  }

  // ═══════════════════════════ 塔 ═══════════════════════════

  updateTowers() {
    const auraR2 = COMMANDER_RADIUS * COMMANDER_RADIUS;

    for (const t of this.towers) {
      if (this.time < t.stunUntil) continue;
      // 辅助塔不攻击，只提供光环（产金在 endWave 结算）
      if (t.type === 'support') continue;

      const owner = this.players[t.owner ?? 0];
      const mt = this.towerMods(t);
      let rateMul = mt.atkSpeedMul;
      if (this.time < t.quakeUntil) rateMul *= t.quakeRate;
      // 「指挥官」：英雄卡，只加速自己的塔
      const h = owner.hero;
      const aura = owner.mods.hero.commanderAura;
      if (aura > 0 && !h.dead && dist2(t.x, t.y, h.x, h.y) <= auraR2) rateMul *= 1 + aura;
      const sup = this.supportAuraAt(t.x, t.y, t, t.owner ?? 0);
      if (sup > 0) rateMul *= 1 + sup;
      // 「战吼」（守卫 W）：范围内自己的塔攻速 ×rateMul
      const roar = this.roarMul(t.x, t.y, t.owner ?? 0);
      if (roar > 1) rateMul *= roar;

      t.cd -= DT * rateMul;
      if (t.cd > 0) continue;

      const def = TOWERS[t.type];
      const st = this.towerStats(t);

      // 传送陷阱（0.17.0）：没有目标也照常空转，所以「充能」和「开火」要分开写。
      // 它一样吃攻速类加成（辅助塔 / 战吼 / 攻速矩阵），这是它唯一的数值成长路线。
      // 传送陷阱与磁暴陷阱（0.42.0）同一条路径：不索敌、不输出，只推回
      if (t.type === 'trap' || t.type === 'magtrap') {
        if (this.fireTrap(t, st)) t.cd = st.recharge;
        else t.cd = 0;
        continue;
      }

      const target = this.findTowerTarget(t.x, t.y, st.range, def.canHitFlying);
      if (!target) {
        t.cd = 0;
        continue;
      }
      t.cd = 1 / def.rate;
      t.aimX = target.x;
      t.aimY = target.y;
      this.towerAttack(t, st, def, target);
    }
  }

  towerAttack(t, st, def, target) {
    const pid = t.owner ?? 0;
    const mt = this.towerMods(t);
    const br = this.towerBranch(t);

    /**
     * 配方塔（0.40.0 · §4.7）：每条配方一个**动词**，不是 A + B 的数值相加。
     * 放在最前面，和上面三座基础塔的分支并列 —— 它们的行为与源塔不同，不能复用分支。
     */
    if (t.type === 'frostarrow') {
      // 霜矢塔：把控制绑在输出上（箭的射速 + 冰的减速）
      const rv = this.towerVariant(t);
      let dmg = st.dmg;
      /** 变种：对已减速 / 冻结目标增伤（碎冰系） */
      if (rv?.controlledMul && this.isControlled(target)) dmg *= rv.controlledMul;
      const hitOpts = { mods: mt, armorPen: rv?.armorPen || 0 };
      this.emit({ t: 'tracer', x1: t.x, y1: t.y, x2: target.x, y2: target.y, kind: 'ice' });
      this.dealDamage(target, dmg, 'phys', 'tower', pid, hitOpts);
      if (!target.dead) this.applySlow(target, st.slow, st.slowDur, pid, mt);
      let extraFired = false;
      /**
       * 连珠系变种：每第 4 次追加 1 支配方化冰箭（40% 伤害，也减速）。
       * 用 `variantCount` 与基础箭塔的连珠计数分开，互不污染。
       */
      if (rv?.extraEvery) {
        t.variantCount = (t.variantCount || 0) + 1;
        if (t.variantCount % rv.extraEvery === 0) {
          extraFired = true;
          const extra = this.findTowerTarget(t.x, t.y, st.range, def.canHitFlying, target) || target;
          let edmg = st.dmg * (rv.extraMul || 0.4);
          if (rv.controlledMul && this.isControlled(extra)) edmg *= rv.controlledMul;
          this.emit({ t: 'tracer', x1: t.x, y1: t.y, x2: extra.x, y2: extra.y, kind: 'ice' });
          this.dealDamage(extra, edmg, 'phys', 'tower', pid, hitOpts);
          if (!extra.dead) this.applySlow(extra, st.slow, st.slowDur, pid, mt);
        }
      }
      if (rv?.burstRadius) {
        let burst = false;
        if (rv.extraEvery) {
          // 霜爆连珠：追加箭的那一次，在主目标周围爆一圈小减速
          burst = extraFired;
        } else if (rv.freezeChance) {
          // 穿甲霜爆：命中时概率冻结，冻结瞬间在目标周围爆一圈小减速
          if (!target.dead && !target.controlImmune && this.rng.chance(rv.freezeChance)) {
            this.applyStun(target, rv.freezeDur || 0.6, 'ice', pid);
            this.emit({ t: 'freeze', x: target.x, y: target.y });
            burst = true;
          }
        }
        if (burst) {
          this.chillAt(target.x, target.y, rv.burstRadius, rv.burstSlow ?? 0.2, rv.burstDur ?? 1, pid, mt);
        }
      }
      return;
    }
    if (t.type === 'plaguecannon') {
      // 瘟疫炮：毒从「单体叠层」变「群体」—— 爆炸范围内每只都挂一层
      const rv = this.towerVariant(t);
      const aoe = st.aoe; // towerStats 已乘上变种的 aoeMul
      const blast = (cx, cy, radius, mul, isMain) => {
        const r2 = radius * radius;
        const centerR2 = (radius * (rv?.centerRadius ?? 0.4)) ** 2;
        for (const m of this.monsters) {
          if (m.dead || m.flying) continue;
          if (dist2(m.x, m.y, cx, cy) > r2) continue;
          let dmg = st.dmg * mul;
          if (isMain && rv?.centerMul && dist2(m.x, m.y, cx, cy) <= centerR2) dmg *= rv.centerMul;
          this.dealDamage(m, dmg, 'phys', 'tower', pid, { mods: mt });
          if (m.dead) continue;
          this.applyPoison(m, st.poisonDps, st.poisonStacks, def.poisonDur, pid, mt);
          if (rv?.corrodePerStack) {
            m.corrodePerStack = Math.max(m.corrodePerStack || 0, rv.corrodePerStack);
          }
          if (rv?.spreadThreshold) {
            m.poisonSpreadBranch = true;
            m.poisonSpreadThreshold = rv.spreadThreshold;
            m.poisonSpreadRadius = rv.spreadRadius || 80;
            m.poisonSpreadLayers = rv.spreadLayers || 2;
            m.poisonMaxStacks = Math.max(m.poisonMaxStacks || 0, st.poisonStacks);
          }
        }
      };
      this.emit({ t: 'tracer', x1: t.x, y1: t.y, x2: target.x, y2: target.y, kind: 'shell' });
      this.emit({ t: 'boom', x: target.x, y: target.y, r: aoe, kind: 'poison' });
      blast(target.x, target.y, aoe, 1, true);
      /** 集束系变种：主爆后分裂次级毒爆（每个次级爆炸也造成伤害并叠毒） */
      if (rv?.shards) {
        const sr = aoe * (rv.shardRadius || 0.55);
        const off = aoe * (rv.shardOffset || 0.9);
        const n = rv.shards;
        for (let i = 0; i < n; i++) {
          const a = (i * Math.PI * 2) / n - Math.PI / 2 + (t.id || 0) * 0.37;
          const ox = target.x + Math.cos(a) * off;
          const oy = target.y + Math.sin(a) * off;
          this.emit({ t: 'boom', x: ox, y: oy, r: sr, kind: 'poison' });
          blast(ox, oy, sr, rv.shardDmg || 0.3, false);
        }
      }
      return;
    }
    /**
     * 超导塔（0.42.0 · §4.7）：把冰塔的「单体冻结」变成**范围冻结**，并给冻结中的敌人挂易伤。
     * 它自己伤害很低（4）—— 它的价值是「让别人的伤害变大」，这是全新的一类塔。
     */
    if (t.type === 'superconductor') {
      const rv = this.towerVariant(t);
      const freezeDur = st.pulseFreeze + (rv?.freezeBonus || 0);
      const r2 = st.aoe * st.aoe;
      this.emit({ t: 'pulse', x: t.x, y: t.y, r: st.aoe, kind: 'ice' });
      const hit = [];
      for (const m of this.monsters) {
        if (m.dead) continue;
        if (m.flying && !st.canHitFlying) continue;
        if (dist2(m.x, m.y, t.x, t.y) > r2) continue;
        let dmg = st.dmg;
        /** 过载 / 碎冰系变种：对已处于减速 / 冻结 / 瘫痪的目标增伤 */
        if (rv?.controlledMul && this.isControlled(m)) dmg *= rv.controlledMul;
        this.dealDamage(m, dmg, 'magic', 'tower', pid, { mods: mt });
        if (m.dead) continue;
        hit.push(m);
        if (freezeDur > 0) this.applyStun(m, freezeDur, 'ice', pid);
        /** 冻结期间受伤 +20%：记在怪身上，`dealDamage` 读它 */
        if (st.vuln > 0) {
          m.vuln = Math.max(m.vuln || 0, st.vuln);
          m.vulnUntil = Math.max(m.vulnUntil || 0, this.time + Math.max(0.5, freezeDur));
        }
        /** 霜爆系变种：冻结结束 / 冻结目标被击杀时触发范围减速（复用霜爆机制） */
        if (rv?.burstRadius) {
          m.freezeBurst = {
            pid,
            mods: mt,
            radius: rv.burstRadius,
            slow: rv.burstSlow ?? 0.25,
            dur: rv.burstDur ?? 1,
          };
          m.freezeBurstAt = m.stunUntil;
        }
      }
      /** 连锁系变种：脉冲后电弧向后弹射 `chainExtra` 个目标 */
      if (rv?.chainExtra > 0) {
        const excluded = [...hit];
        let from = hit[0] || target;
        for (let i = 0; i < rv.chainExtra; i++) {
          const next = this.nearestMonster(from, excluded, rv.chainJumpR || 110, !!def.canHitFlying, true);
          if (!next) break;
          excluded.push(next);
          this.emit({ t: 'tracer', x1: from.x, y1: from.y, x2: next.x, y2: next.y, kind: 'arc' });
          const dmg = st.dmg * (rv.chainMul || 0.4);
          this.dealDamage(next, dmg, 'magic', 'tower', pid, { mods: mt });
          if (!next.dead && !next.controlImmune) {
            this.applyStun(next, rv.chainStun || 0.25, 'shock', pid);
            this.emit({ t: 'stun', kind: 'shock', x: next.x, y: next.y });
          }
          from = next;
        }
      }
      return;
    }

    if (t.type === 'siege') {
      const rv = this.towerVariant(t);
      const aoe = st.aoe; // towerStats 已乘上变种的 aoeMul
      const md = MONSTERS[target.type];
      let dmg = st.dmg;
      /** 「破城弹」（0.43.0）：对 Boss / 精英的塔伤加成（攻城炮与狙击塔都吃） */
      const bossAmp = 1 + (mt.bossDmg || 0);
      if (md.boss) dmg *= (st.bossMul || 1) * bossAmp;
      else if (md.elite) dmg *= (st.eliteMul || 1) * bossAmp;
      /** 处决系变种：对残血主目标增伤（乘在 Boss / 精英加成之后） */
      if (rv?.executeThreshold && target.hp <= target.maxHp * rv.executeThreshold) {
        dmg *= rv.executeMul || 1;
      }
      this.emit({ t: 'tracer', x1: t.x, y1: t.y, x2: target.x, y2: target.y, kind: 'sniper', boss: !!md.boss });
      this.emit({ t: 'boom', x: target.x, y: target.y, r: aoe, kind: 'shell' });
      const r2 = aoe * aoe;
      const centerR2 = (aoe * (rv?.centerRadius ?? 0.4)) ** 2;
      const hitOpts = { ignoreAegis: !!st.pierce, mods: mt };
      for (const m of this.monsters) {
        if (m.dead || m.flying) continue;
        if (dist2(m.x, m.y, target.x, target.y) > r2) continue;
        // 攻城炮 P5 的「穿甲」也能穿透巨盾（§7.4 点名的解法）。
        let d = dmg;
        if (rv?.centerMul && dist2(m.x, m.y, target.x, target.y) <= centerR2) d *= rv.centerMul;
        this.dealDamage(m, d, 'phys', 'tower', pid, hitOpts);
      }
      /** 集束系变种：主爆后分裂次级爆炸（不触发处决 / 标记，只按主爆伤害的百分比） */
      if (rv?.shards) {
        const sr = aoe * (rv.shardRadius || 0.5);
        const off = aoe * (rv.shardOffset || 0.9);
        const n = rv.shards;
        for (let i = 0; i < n; i++) {
          const a = (i * Math.PI * 2) / n - Math.PI / 2 + (t.id || 0) * 0.37;
          const ox = target.x + Math.cos(a) * off;
          const oy = target.y + Math.sin(a) * off;
          this.emit({ t: 'boom', x: ox, y: oy, r: sr, kind: 'shell' });
          const sr2 = sr * sr;
          for (const m of this.monsters) {
            if (m.dead || m.flying) continue;
            if (dist2(m.x, m.y, ox, oy) > sr2) continue;
            this.dealDamage(m, dmg * (rv.shardDmg || 0.3), 'phys', 'tower', pid, hitOpts);
          }
        }
      }
      /** 标记系变种：主目标被标记，全队对其伤害提升（不叠加） */
      if (rv?.markDur && !target.dead) {
        target.markUntil = Math.max(target.markUntil || 0, this.time + rv.markDur);
        target.markBonus = Math.max(target.markBonus || 0, rv.markBonus || 0.06);
      }
      return;
    }

    if (t.type === 'arrow') {
      const targets = [target];
      if (mt.arrowDouble) {
        const second = this.findTowerTarget(t.x, t.y, st.range, def.canHitFlying, target);
        if (second) targets.push(second);
      }
      /** 「齐射」（0.43.0）：一定概率追加一支 60% 伤害的箭（在下面统一结算） */
      const volley = mt.arrowVolley > 0 && this.rng.chance(mt.arrowVolley);
      const applyArrowBurn = (tg) => {
        if (!mt.arrowBurn || tg.dead) return;
        tg.burnDps = Math.max(tg.burnDps, ARROW_BURN.dps * TOWER_LEVEL_MUL[t.level - 1] * mt.burnMul);
        tg.burnUntil = Math.max(tg.burnUntil, this.time + ARROW_BURN.dur);
        tg.burnOwner = pid;
        tg.burnMods = mt;
        if (mt.burnExplode) tg.burnExplode = true;
      };
      const hitOpts = { mods: mt, armorPen: st.armorPen || 0 };
      for (const tg of targets) {
        let dmg = st.dmg;
        // 质变按有效阶位判定（0.33.0：融合出来的 Lv2 也能暴击）
        const crit = this.rng.chance(st.critChance || 0);
        if (crit) dmg *= st.critMul;
        this.emit({ t: 'tracer', x1: t.x, y1: t.y, x2: tg.x, y2: tg.y, kind: 'arrow', crit });
        this.dealDamage(tg, dmg, 'phys', 'tower', pid, hitOpts);
        applyArrowBurn(tg);
        /**
         * 穿甲（0.51.0）：暴击额外穿透 1 个目标；超阶 P6 的 critPierce 也在这里统一结算。
         * 穿透箭不再额外判定暴击，避免一条链无限触发。
         */
        const extraPierce = Math.min(
          2,
          (br?.id === 'pierce' ? br.critPierce || 1 : 0) + (st.critPierce || 0),
        );
        if (crit && extraPierce > 0) {
          for (let k = 0; k < extraPierce; k++) {
            const extra = this.findTowerTarget(t.x, t.y, st.range, def.canHitFlying, tg);
            if (!extra) break;
            this.emit({ t: 'tracer', x1: t.x, y1: t.y, x2: extra.x, y2: extra.y, kind: 'arrow', crit: true });
            this.dealDamage(extra, dmg, 'phys', 'tower', pid, hitOpts);
            applyArrowBurn(extra);
          }
        }
      }
      /** 连珠（0.51.0）：每第 4 次攻击追加 1 支 65% 伤害的箭，优先打不同目标 */
      if (br?.id === 'volley') {
        t.branchCount = (t.branchCount || 0) + 1;
        if (t.branchCount % (br.every || 4) === 0) {
          const extra = this.findTowerTarget(t.x, t.y, st.range, def.canHitFlying, target) || target;
          const extraDmg = st.dmg * (br.extraDmg || 0.65);
          this.emit({ t: 'tracer', x1: t.x, y1: t.y, x2: extra.x, y2: extra.y, kind: 'arrow', crit: false });
          this.dealDamage(extra, extraDmg, 'phys', 'tower', pid, hitOpts);
          applyArrowBurn(extra);
        }
      }
      /** 「齐射」（0.43.0）：追加一击，60% 伤害 */
      if (volley && !target.dead) {
        this.emit({ t: 'tracer', x1: t.x, y1: t.y, x2: target.x, y2: target.y, kind: 'arrow' });
        this.dealDamage(target, st.dmg * 0.6, 'phys', 'tower', pid, hitOpts);
      }
      return;
    }

    if (t.type === 'sniper') {
      // 狙击塔（0.17.0）：单体 · 超远 · 对 Boss 双倍；3 级固定穿甲已被专精分支替换
      const isBoss = !!MONSTERS[target.type].boss;
      let dmg = isBoss ? st.dmg * def.bossMul : st.dmg;
      /** 处决（0.51.0）：对生命低于 25% 的敌人 ×2 */
      if (br?.id === 'execute' && target.hp <= target.maxHp * (br.threshold || 0.25)) {
        dmg *= br.mul || 2;
      }
      this.emit({
        t: 'tracer',
        x1: t.x,
        y1: t.y,
        x2: target.x,
        y2: target.y,
        kind: 'sniper',
        boss: isBoss,
      });
      this.dealDamage(target, dmg, st.pierce ? 'true' : 'phys', 'tower', pid, { ignoreAegis: !!st.pierce, mods: mt });
      /** 标记（0.51.0）：命中后 4 秒内受到的伤害 +10%，全队生效、不叠加 */
      if (br?.id === 'mark' && !target.dead) {
        target.markUntil = Math.max(target.markUntil || 0, this.time + (br.dur || 4));
        target.markBonus = Math.max(target.markBonus || 0, br.vuln || 0.1);
      }
      return;
    }

    if (t.type === 'emp') {
      // 电磁塔（0.17.0）：电弧连锁。先把整条链找出来，再逐个结算——
      // 否则第一个目标被电死之后，跳跃就断在「已经死掉的点」上。
      const chained = [target];
      for (let i = 1; i < st.chain; i++) {
        const next = this.nearestMonster(chained[i - 1], chained, st.jumpR, def.canHitFlying, true);
        if (!next) break;
        chained.push(next);
      }
      let fx = t.x;
      let fy = t.y;
      for (const m of chained) {
        let dmg = st.dmg;
        /** 过载（0.51.0）：对已瘫痪 / 被控（减速也算）目标 +40% */
        if (br?.id === 'overload' && this.isControlled(m)) dmg *= br.controlledMul || 1.4;
        this.emit({ t: 'tracer', x1: fx, y1: fy, x2: m.x, y2: m.y, kind: 'arc' });
        this.dealDamage(m, dmg, 'magic', 'tower', pid, { mods: mt });
        // 瘫痪 = 停移动，与冰塔冻结完全同义（不打断近战），见 config.js 的 emp.stun
        if (!m.dead && !m.controlImmune) {
          this.applyStun(m, st.stun + (br?.id === 'overload' ? br.stunBonus || 0.15 : 0), 'shock', pid);
          this.emit({ t: 'stun', kind: 'shock', x: m.x, y: m.y });
        }
        fx = m.x;
        fy = m.y;
      }
      return;
    }

    if (t.type === 'cannon') {
      this.emit({ t: 'tracer', x1: t.x, y1: t.y, x2: target.x, y2: target.y, kind: 'shell' });
      this.emit({ t: 'boom', x: target.x, y: target.y, r: st.aoe, kind: 'shell' });
      const r2 = st.aoe * st.aoe;
      const centerR2 = (st.aoe * (br?.centerRadius ?? 0.5)) ** 2;
      for (const m of this.monsters) {
        if (m.dead || m.flying) continue;
        if (dist2(m.x, m.y, target.x, target.y) > r2) continue;
        let dmg = st.dmg;
        /** 重炮（0.51.0）：爆炸中心区域 +35% 伤害 */
        if (br?.id === 'heavy' && dist2(m.x, m.y, target.x, target.y) <= centerR2) {
          dmg *= br.centerMul || 1.35;
        }
        this.dealDamage(m, dmg, 'phys', 'tower', pid, { mods: mt });
        if (mt.cannonSlow) this.applySlow(m, CANNON_SLOW.factor, CANNON_SLOW.dur, pid, mt);
      }
      /** 集束（0.51.0）：主爆后分裂 3 个 55% 伤害、半径 65% 的次级爆炸 */
      if (br?.id === 'cluster') {
        const sr = st.aoe * (br.shardRadius || 0.65);
        const sr2 = sr * sr;
        const off = st.aoe * (br.shardOffset || 0.95);
        const n = br.shards || 3;
        for (let i = 0; i < n; i++) {
          const a = (i * Math.PI * 2) / n - Math.PI / 2 + (t.id || 0) * 0.37;
          const ox = target.x + Math.cos(a) * off;
          const oy = target.y + Math.sin(a) * off;
          this.emit({ t: 'boom', x: ox, y: oy, r: sr, kind: 'shell' });
          for (const m of this.monsters) {
            if (m.dead || m.flying) continue;
            if (dist2(m.x, m.y, ox, oy) > sr2) continue;
            this.dealDamage(m, st.dmg * (br.shardDmg || 0.55), 'phys', 'tower', pid, { mods: mt });
            if (mt.cannonSlow) this.applySlow(m, CANNON_SLOW.factor, CANNON_SLOW.dur, pid, mt);
          }
        }
      }
      return;
    }

    if (t.type === 'ice') {
      this.emit({ t: 'tracer', x1: t.x, y1: t.y, x2: target.x, y2: target.y, kind: 'ice' });
      let dmg = st.dmg;
      /** 碎冰（0.51.0）：对已经减速 / 冻结的目标 +35% 伤害 */
      if (br?.id === 'shatter' && this.isControlled(target)) dmg *= br.controlledMul || 1.35;
      this.dealDamage(target, dmg, 'phys', 'tower', pid, { mods: mt });
      this.applySlow(target, st.slow, st.slowDur, pid, mt);
      // 「剧毒冰刺」：冰塔命中叠 1 层毒
      if (mt.venomIce && !target.dead) {
        const cap = TOWERS.poison.poisonStacks + mt.poisonMaxStacks + (this.towerLv3Perk(t)?.extraStacks ?? 0);
        this.applyPoison(target, VENOM_ICE.dps, cap, VENOM_ICE.dur, pid, mt);
      }
      if (
        (st.freezeChance || 0) > 0 &&
        !target.dead &&
        !target.controlImmune &&
        this.rng.chance(st.freezeChance)
      ) {
        this.applyStun(target, st.freezeDur || 1, 'ice', pid);
        /** 霜爆（0.51.0）：冻结结束时（或冻结目标被击杀时）爆出范围减速 */
        if (br?.id === 'frostburst') {
          target.freezeBurst = {
            pid,
            mods: mt,
            radius: br.burstRadius || 70,
            slow: br.burstSlow || 0.3,
            dur: br.burstDur || 1.5,
          };
          target.freezeBurstAt = target.stunUntil;
        }
        this.emit({ t: 'freeze', x: target.x, y: target.y, r: br?.id === 'frostburst' ? br.burstRadius : undefined });
      }
      return;
    }

    if (t.type === 'poison') {
      this.emit({ t: 'tracer', x1: t.x, y1: t.y, x2: target.x, y2: target.y, kind: 'poison' });
      this.applyPoison(target, st.poisonDps, st.poisonStacks, def.poisonDur, pid, mt);
      if (!target.dead && br?.id === 'spread') {
        /** 蔓延（0.51.0）：击杀时若达到 4 层，向附近 1 个敌人扩散 2 层 */
        target.poisonSpreadBranch = true;
        target.poisonSpreadThreshold = br.threshold || 4;
        target.poisonSpreadRadius = br.radius || 90;
        target.poisonSpreadLayers = br.layers || 2;
        target.poisonMaxStacks = Math.max(target.poisonMaxStacks || 0, st.poisonStacks);
      }
      if (!target.dead && br?.id === 'corrode') {
        target.corrodePerStack = Math.max(target.corrodePerStack || 0, br.perStack || 0.1);
      }
      return;
    }
  }

  /**
   * 传送陷阱（0.17.0）：把范围内所有地面敌人沿路径往回推。
   *
   * 与其它塔的区别：它可能**一次命中一片**，而且没有目标时不该进冷却，
   * 所以独立成一个方法而不是塞进 towerAttack（那个方法的契约是「打一个目标」）。
   *
   * @returns 是否真的推到了至少一个敌人（没推到就不进充能）
   */
  fireTrap(t, st) {
    const rv = this.towerVariant(t);
    const pathLen = this.map.lanes[t.lane].pathLen;
    const r2 = st.range * st.range;
    const hits = [];
    for (const m of this.monsters) {
      if (m.dead || m.flying) continue;
      if (m.dist <= 0) continue;
      if (dist2(m.x, m.y, t.x, t.y) > r2) continue;
      // 同一敌人 TRAP_IMMUNE 秒内只吃一次传送。没有这条时，慢速怪（尤其是 Boss）
      // 会陷入「推进程 → 被推回去 → 15 秒后又进范围」的死循环，等于永久锁血。
      if (this.time < m.warpImmuneUntil) continue;
      hits.push(m);
    }
    if (!hits.length) return false;
    // 只推最靠前的 maxTargets 个：一推一片等于给整波怪同时续命，
    // 实测会把一局从 6.6 分钟拉到 15.9 分钟（见 config.js 的 TOWERS.trap 注释）。
    hits.sort((a, b) => b.dist - a.dist);
    const pushMax = (st.pushTargets || TOWERS.trap.maxTargets) + (this.towerMods(t).trapExtraTargets || 0);
    const pushed = [];
    for (const m of hits.slice(0, pushMax)) {
      /** 过载远送（0.52.0）：在推回前判断它是否已被其他塔控住 */
      const wasControlled = this.isControlled(m);
      const back = pathLen * (MONSTERS[m.type].boss ? TOWERS.trap.bossPush : st.push);
      const x0 = m.x;
      const y0 = m.y;
      m.dist = Math.max(0, m.dist - back);
      /**
       * 传送门规则（0.34.0）：**推回不跨门**。
       * 已经过门的怪被推回时停在 40% 处 —— 否则它会回到门前、再被瞬移一次，
       * 等于用陷阱给这只怪无限续命（和 `TRAP_IMMUNE` 想防的是同一类死循环）。
       */
      if (this.hasRule('portal') && m.gatePassed) {
        m.dist = Math.max(m.dist, pathLen * MAP_RULES.portal.from);
      }
      const p = this.map.pointAt(m.lane, m.dist);
      m.x = p.x;
      m.y = p.y;
      m.dirX = p.dirX;
      m.dirY = p.dirY;
      m.warpImmuneUntil = this.time + TRAP_IMMUNE;
      pushed.push(m);
      /** 磁暴陷阱（0.42.0 · §4.7）：被推回的怪额外**瘫痪**一段时间 —— 推回不是目的，买时间才是 */
      const stunDur = (st.pushStun || 0) +
        (rv?.pushStunBonus || 0) +
        (rv?.overloadBonusStun && wasControlled ? rv.overloadBonusStun : 0);
      if (stunDur > 0) {
        this.applyStun(m, stunDur, 'shock', t.owner ?? 0);
        this.emit({ t: 'stun', kind: 'shock', x: m.x, y: m.y });
      }
      this.emit({ t: 'warp', x: x0, y: y0, tx: p.x, ty: p.y });
    }
    /** 连锁系变种：推回后电弧弹射到附近未被推回的敌人 */
    if (rv?.chainExtra > 0) {
      const excluded = [...pushed];
      let from = t;
      const pid = t.owner ?? 0;
      const mt = this.towerMods(t);
      for (let i = 0; i < rv.chainExtra; i++) {
        const next = this.nearestMonster(from, excluded, rv.chainJumpR || 120, false, false);
        if (!next) break;
        excluded.push(next);
        this.emit({ t: 'tracer', x1: from.x, y1: from.y, x2: next.x, y2: next.y, kind: 'arc' });
        this.dealDamage(next, rv.chainDmg || 0, 'magic', 'tower', pid, { mods: mt });
        if (!next.dead) {
          this.applyStun(next, rv.chainStun || 0.25, 'shock', pid);
          this.emit({ t: 'stun', kind: 'shock', x: next.x, y: next.y });
        }
        from = next;
      }
    }
    return true;
  }

  // ═══════════════════════════ 弹道与区域 ═══════════════════════════

  updateProjectiles() {
    if (!this.projectiles.length) return;
    for (const p of this.projectiles) {
      const dx = p.tx - p.x;
      const dy = p.ty - p.y;
      const d = Math.hypot(dx, dy);
      const step = p.speed * DT;
      if (d <= step) {
        p.x = p.tx;
        p.y = p.ty;
        this.resolveProjectile(p);
        p.done = true;
      } else {
        p.x += (dx / d) * step;
        p.y += (dy / d) * step;
      }
    }
    this.projectiles = this.projectiles.filter((p) => !p.done);
  }

  resolveProjectile(p) {
    const pid = p.owner ?? 0;
    const power = this.skillPower(pid);
    this.emit({ t: 'boom', x: p.x, y: p.y, r: p.radius, kind: 'fire' });
    const r2 = p.radius * p.radius;
    for (const m of this.monsters) {
      if (m.dead) continue;
      if (dist2(m.x, m.y, p.x, p.y) > r2) continue;
      this.dealDamage(m, p.dmg * power, 'magic', 'hero', pid);
    }
    if (!p.split) return;
    // 分裂火球：朝附近最多 3 个敌人各扔一个小火球
    const near = this.monsters
      .filter((m) => !m.dead && dist2(m.x, m.y, p.x, p.y) <= 180 * 180)
      .slice(0, 3);
    for (const m of near) {
      this.projectiles.push({
        id: this.nextId++,
        kind: 'fireball',
        owner: pid,
        small: true,
        x: p.x,
        y: p.y,
        tx: m.x,
        ty: m.y,
        speed: p.speed,
        dmg: p.dmg * 0.6,
        radius: p.radius * 0.6,
        split: false,
      });
    }
  }

  updateZones() {
    if (!this.zones.length) return;
    for (const z of this.zones) {
      const pid = z.owner ?? 0;
      const power = this.skillPower(pid);
      if (this.time >= z.until) {
        z.done = true;
        if (z.kind === 'meteor') {
          this.emit({ t: 'boom', x: z.x, y: z.y, r: z.radius, kind: 'meteor' });
          const r2 = z.radius * z.radius;
          for (const m of this.monsters) {
            if (m.dead) continue;
            if (dist2(m.x, m.y, z.x, z.y) > r2) continue;
            this.dealDamage(m, z.dmg * power, 'magic', 'hero', pid);
          }
        }
        continue;
      }
      if (z.kind === 'firestorm' || z.kind === 'rain') {
        // 烈焰风暴是魔法伤害，箭雨是物理伤害（吃护甲、不吃魔抗）
        const type = z.kind === 'rain' ? 'phys' : 'magic';
        const r2 = z.radius * z.radius;
        for (const m of this.monsters) {
          if (m.dead) continue;
          if (dist2(m.x, m.y, z.x, z.y) > r2) continue;
          this.dealDamage(m, z.dps * power * DT, type, 'hero', pid);
          // 「霜矢」：区域里持续减速（每帧刷新，离开区域自然过期）
          if (z.slow && !m.dead) this.applySlow(m, z.slow.factor, z.slow.dur, pid);
        }
      } else if (z.kind === 'crater') {
        // 「余震」：只有减速，没有伤害
        const r2 = z.radius * z.radius;
        for (const m of this.monsters) {
          if (m.dead) continue;
          if (dist2(m.x, m.y, z.x, z.y) > r2) continue;
          this.applySlow(m, z.slow.factor, z.slow.dur, pid);
        }
      } else if (z.kind === 'field') {
        /**
         * 通用伤害区域（0.44.0 的超阶质变）：灼烧地面 / 毒雾都走这一条。
         * `poison` 为真时改叠毒（而不是直接扣血），这样「瘟疫炮 P5 的毒雾」不用再写一套。
         */
        const r2 = z.radius * z.radius;
        for (const m of this.monsters) {
          if (m.dead) continue;
          if (dist2(m.x, m.y, z.x, z.y) > r2) continue;
          if (z.poison) this.applyPoison(m, z.dps, z.stacks || 1, z.poisonDur || 1, pid);
          else this.dealDamage(m, z.dps * DT, z.dmgType || 'magic', 'tower', pid);
        }
      }
      // roar 没有每帧效果：它是「范围内自己的塔攻速 ×rateMul」，由 updateTowers 读
    }
    this.zones = this.zones.filter((z) => !z.done);
  }

  /**
   * 某座塔额外吃的「战吼」攻速倍率（取范围内最强的一个，不叠加）。
   * 只算**同一个玩家**的战吼——增益不跨路（和辅助塔光环同一条规则）。
   */
  roarMul(x, y, pid = this.viewPid) {
    let best = 1;
    for (const z of this.zones) {
      if (z.kind !== 'roar' || z.owner !== pid) continue;
      if (dist2(x, y, z.x, z.y) > z.radius * z.radius) continue;
      best = Math.max(best, z.rateMul || 1);
    }
    return best;
  }

  // ═══════════════════════════ 怪物 ═══════════════════════════

  updateMonsters() {
    const meleeR2 = MELEE_RADIUS * MELEE_RADIUS;

    /**
     * 本帧召唤出来的幼虫（0.29.0）。
     * **不能边遍历 monsters 边 push**：那会让新怪在这一帧里也被更新一次
     * （走一小步、被索敌、甚至当帧漏掉），行为会变得难以解释。收集完再统一生成。
     */
    // 转阶段（enterPhase）也会往这里 push 幼虫，所以队列挂在实例上：enterPhase 在遍历中调用，const 数组它拿不到
    this.pendingSummons = this.pendingSummons || [];
    const pendingSummons = this.pendingSummons;

    // 「狂暴」词条：带该词条的怪物给周围敌人加速（先收集，避免循环里反复扫）
    const hasteSrc = this.monsters.filter((m) => !m.dead && m.traits.includes('frenzy_aura'));
    const hasteFx = TRAITS.frenzy_aura;
    const hasteR2 = hasteFx.auraRadius * hasteFx.auraRadius;

    for (const m of this.monsters) {
      if (m.dead) continue;
      const def = MONSTERS[m.type];

      // 持续伤害（毒 / 灼烧都记在挂它的人名下）
      if (m.poisonStacks > 0 && this.time < m.poisonUntil) {
      this.dealDamage(m, m.poisonDps * m.poisonStacks * DT, 'poison', 'dot', m.poisonOwner ?? 0, m.poisonMods ? { mods: m.poisonMods } : null);
        if (m.dead) continue;
      }
      if (this.time < m.burnUntil) {
      this.dealDamage(m, m.burnDps * DT, 'magic', 'dot', m.burnOwner ?? 0, m.burnMods ? { mods: m.burnMods } : null);
        if (m.dead) continue;
      }
      /** 霜爆（0.51.0）：冻结自然结束时触发范围减速（击杀在 killMonster 里触发） */
      if (m.freezeBurstAt && this.time >= m.freezeBurstAt) this.triggerFreezeBurst(m);
      if (m.regen) m.hp = Math.min(m.maxHp, m.hp + m.maxHp * m.regen * DT);

      /**
       * Boss 阶段化（0.37.0）：先判阶段再跑它的机制 —— 这样转阶段当帧就生效，
       * 而且清 debuff 时不会把这一帧刚施加的毒又算一遍。
       */
      this.updateBossPhase(m, def);

      /** 残影到期（0.37.0）：直接消失，不给赏金、不算漏怪 */
      if (m.despawnAt && this.time >= m.despawnAt) {
        m.dead = true;
        this.emit({ t: 'decoyFade', x: m.x, y: m.y });
        continue;
      }

      // 治疗光环
      if (def.heal) {
        const r2 = def.healRadius * def.healRadius;
        for (const o of this.monsters) {
          if (o.dead) continue;
          if (dist2(o.x, o.y, m.x, m.y) > r2) continue;
          o.hp = Math.min(o.maxHp, o.hp + def.heal * DT);
        }
      }

      /**
       * 沼泽巨兽的回血光环（0.39.0）：周围怪每秒回 2% 最大生命。
       * 按**百分比**回血，所以它越到后期越硬 —— 逼玩家先杀它，而不是先清小怪。
       */
      if (def.healAura) {
        const r2 = BOG_AURA.radius * BOG_AURA.radius;
        for (const o of this.monsters) {
          if (o.dead || o === m) continue;
          if (dist2(o.x, o.y, m.x, m.y) > r2) continue;
          o.hp = Math.min(o.maxHp, o.hp + o.maxHp * BOG_AURA.regen * DT);
        }
      }

      /**
       * 死灵法师（0.39.0）：每 12 秒复活路径上最近的 3 具尸体。
       * 尸体由 `killMonster` 记在 `this.corpses` 里（地面怪才有），复活成 40% 血的骷髅。
       */
      if (def.reviveEvery) {
        m.reviveTimer -= DT;
        if (m.reviveTimer <= 0) {
          m.reviveTimer = def.reviveEvery;
          const mine = this.corpses
            .filter((c) => c.lane === m.lane)
            .sort((a, b) => Math.abs(a.dist - m.dist) - Math.abs(b.dist - m.dist))
            .slice(0, NECRO.count);
          if (mine.length) {
            for (const c of mine) {
              const sk = this.spawnMonster('skeleton', c.dist, 1, c.lane);
              sk.hp = sk.maxHp = Math.max(1, c.maxHp * NECRO.hpFrac);
              sk.bounty = 0;
              this.emit({ t: 'raise', x: sk.x, y: sk.y });
            }
            this.corpses = this.corpses.filter((c) => !mine.includes(c));
          }
        }
      }

      /**
       * 折跃者（0.39.0）：每 8 秒把**路径上所有同伴**一起往前传 5%。
       * 它考的是「你清怪的速度」：如果它带着十几只小兵一起跑，最后 35% 会突然涌入。
       */
      if (def.warpEvery) {
        m.warpTimer -= DT;
        if (m.warpTimer <= 0) {
          m.warpTimer = def.warpEvery;
          for (const o of this.monsters) {
            if (o.dead) continue;
            const len = this.map.lanes[o.lane].pathLen;
            const from = { x: o.x, y: o.y };
            o.dist = Math.min(len * 0.99, o.dist + len * WARPER.pct);
            const to = this.map.pointAt(o.lane, o.dist);
            this.emit({ t: 'warp', x: from.x, y: from.y, tx: to.x, ty: to.y });
          }
        }
      }

      // Boss 震地
      if (m.quakeEvery) {
        m.quakeTimer -= DT;
        if (m.quakeTimer <= 0) {
          m.quakeTimer = m.quakeEvery;
          for (const t of this.towers) {
            t.quakeUntil = this.time + (def.quakeDur || 0);
            t.quakeRate = def.quakeRate || 0.5;
          }
          this.emit({ t: 'quake', x: m.x, y: m.y });
          /**
           * 巨像 P2（0.37.0）：震地时**额外**随机震晕 1–2 座塔 8 秒。
           * 用 `this.rng` 而不是 Math.random —— 联机 / 回放必须一致。
           */
          if (m.phase >= 2 && BOSS_PHASES.boss.p2) {
            const p2 = BOSS_PHASES.boss.p2;
            const n = 1 + Math.floor(this.rng.next() * p2.towerStunCount);
            const pool = this.towers.slice();
            for (let i = 0; i < n && pool.length; i++) {
              const t = pool.splice(Math.floor(this.rng.next() * pool.length), 1)[0];
              t.stunUntil = Math.max(t.stunUntil, this.time + p2.towerStunDur);
              this.emit({ t: 'silence', x: t.x, y: t.y, crushed: true });
            }
          }
        }
      }

      // 虫母：定期召唤幼虫（0.29.0）。召唤位置在它身后，所以它们得把整条路再走一遍 ——
      // 压力来自「清不完」，不是「直接糊基地一脸」。
      //
      // 0.36.0：改成读**怪物实例**上的 `summonEvery / summonCount / summonType`，
      // 这样「召唤」行为词条（普通怪也能下崽）与虫母共用同一套逻辑，不用写第二份。
      if (m.summonEvery > 0) {
        m.summonTimer -= DT;
        if (m.summonTimer <= 0) {
          m.summonTimer = m.summonEvery;
          for (let i = 0; i < m.summonCount; i++) {
            pendingSummons.push({
              type: m.summonType,
              // 落在母体身后一串：幼虫比它快，会慢慢追上来变成先锋，
              // 但刚出生时不会凭空糊在基地脸上
              dist: Math.max(0, m.dist - 20 - i * 10),
              lane: m.lane,
              // 虫母 P2 的幼虫带毒（0.37.0）
              poison: m.larvaPoison || null,
            });
          }
          this.emit({ t: 'summon', x: m.x, y: m.y, boss: !!def.boss });
        }
      }

      /**
       * 吞噬者（0.36.0，§7.4「反塔位」）：路过塔位时吞掉 **Lv1–Lv2** 的塔，
       * 返还 50% 造价，自己获得等量生命。
       * **每只最多吞 `EATER.maxTowers` 座、间隔 `EATER.cooldown` 秒** —— 第一版没有次数上限，
       * 结果一只吞噬者一次穿图就能吃掉半个塔阵（balanced 66% → 21%），见 config 的注释。
       */
      if (def.eater) {
        m.eatCd -= DT;
        if (m.eatCd <= 0 && m.ateCount < EATER.maxTowers) {
          for (const t of this.towers) {
            if (t.level > EATER.maxLevel) continue;
            if (dist2(t.x, t.y, m.x, m.y) > EATER.radius * EATER.radius) continue;
            const refund = Math.round(t.invested * EATER.refund);
            this.gold += refund;
            const owner = this.players[t.owner ?? 0];
            if (owner) owner.stats.goldEarned += refund;
            // 「获得等量生命」= 拿到多少金币就长多少血（上限不影响，这是它的续航）
            m.maxHp += refund;
            m.hp += refund;
            this.towers.splice(this.towers.indexOf(t), 1);
            m.eatCd = EATER.cooldown;
            m.ateCount += 1;
            this.emit({ t: 'eaten', x: t.x, y: t.y, amount: refund, towerType: t.type });
            break;
          }
        }
      }

      /**
       * 沉默者（0.36.0，§7.4「反塔位」）：每 6 秒让 `SILENCER.range` 内**最近的一座塔**失效 3 秒。
       * 复用塔的 `stunUntil`（自爆兵早就用它表达「塔被打瘫」），所以辅助塔光环、索敌、开火一起停。
       */
      if (def.silencer) {
        m.silenceTimer -= DT;
        if (m.silenceTimer <= 0) {
          m.silenceTimer = SILENCER.every;
          let best = null;
          let bd = SILENCER.range * SILENCER.range;
          for (const t of this.towers) {
            const dd = dist2(t.x, t.y, m.x, m.y);
            if (dd < bd) {
              bd = dd;
              best = t;
            }
          }
          if (best) {
            best.stunUntil = Math.max(best.stunUntil, this.time + SILENCER.dur);
            this.emit({ t: 'silence', x: best.x, y: best.y });
          }
        }
      }

      /**
       * 「入盾」行为词条（0.36.0）：**进入任意塔的射程时**获得一次 20% 最大生命的护盾。
       * 「一次」用 `sighted` 记住，所以它不是持续回盾，只是让这只怪多扛一轮爆发。
       */
      if (m.shieldOnSight > 0 && !m.sighted) {
        for (const t of this.towers) {
          if (this.time < t.stunUntil) continue;
          const st = this.towerStats(t);
          if (dist2(t.x, t.y, m.x, m.y) > st.range * st.range) continue;
          m.sighted = true;
          m.shield += m.maxHp * m.shieldOnSight;
          this.emit({ t: 'shieldUp', x: m.x, y: m.y });
          break;
        }
      }

      // 虚空行者：定期向前瞬移一段（0.29.0）。
      // 只改 dist，位置在这一帧末尾统一按 dist 重算 —— 免得出现「画在旧位置、判定在新位置」。
      if (m.blinkEvery) {
        m.blinkTimer -= DT;
        if (m.blinkTimer <= 0) {
          m.blinkTimer = m.blinkEvery;
          const len = this.map.lanes[m.lane].pathLen;
          const from = { x: m.x, y: m.y };
          const d0 = m.dist;
          m.dist = Math.min(len * 0.99, m.dist + len * (def.blinkPct || 0.15));
          const to = this.map.pointAt(m.lane, m.dist);
          // 残影采样点（0.30.0）：沿**路径**插值，不是直线 —— 地图是蛇形的，
          // 直线插值会让残影从草地中间穿过去，看着像瞬移到了地图外。
          const trail = [];
          for (let i = 1; i <= 3; i++) {
            const q = this.map.pointAt(m.lane, d0 + (m.dist - d0) * (i / 4));
            trail.push({ x: q.x, y: q.y });
          }
          this.emit({ t: 'blink', x: from.x, y: from.y, tx: to.x, ty: to.y, trail });
          /**
           * 虚空行者 P2（0.37.0）：瞬移后**在起跳点留一个残影**（30% 血量，会吸引塔的火力）。
           * 它 12 秒后自己消散，所以「打残影」只是浪费输出窗口，不是永久惩罚。
           */
          if (m.hasDecoy) {
            const d = this.spawnMonster('void_decoy', d0, 1, m.lane);
            d.hp = d.maxHp = Math.max(1, m.maxHp * VOID_DECOY.hpFrac);
            d.despawnAt = this.time + VOID_DECOY.dur;
            this.emit({ t: 'decoy', x: d.x, y: d.y });
          }
        }
      }

      // 贴身攻击英雄（多英雄：谁在近战范围内就打谁）
      let heroFell = false;
      if (m.melee > 0) {
        for (const p of this.players) {
          const h = p.hero;
          if (h.dead) continue;
          if (dist2(m.x, m.y, h.x, h.y) > meleeR2) continue;
          h.hp -= m.melee * DT * p.mods.hero.dmgTakenMul;
          h.lastHitAt = this.time;
          /** 带毒幼虫（0.37.0）：近战同时给英雄挂一层 DoT */
          if (m.poisonTouch) {
            h.poisonDps = Math.max(h.poisonDps, m.poisonTouch.dps);
            h.poisonUntil = Math.max(h.poisonUntil, this.time + m.poisonTouch.dur);
          }
          if (h.hp <= 0) {
            this.heroDown(p);
            // 「守护图腾」免死时英雄没死，不能中断循环
            if (h.dead) {
              heroFell = true;
              break;
            }
          }
        }
      }
      if (heroFell) break;

      /**
       * 停顿怪（0.49.0 · §7.4）：每走 15% 路程停 2 秒（活靶子），
       * 但**停顿时周围 110px 的同伴加速 40%** —— 所以「让它停在怪堆里」是有代价的。
       */
      if (def.pauser && m.dist >= (m.pauseAt || 0)) {
        m.pauseAt = (m.pauseAt || 0) + this.map.lanes[m.lane].pathLen * PAUSER.every;
        m.stunUntil = Math.max(m.stunUntil, this.time + PAUSER.dur);
        this.emit({ t: 'stun', kind: 'shock', x: m.x, y: m.y });
        const pr2 = PAUSER.auraRadius * PAUSER.auraRadius;
        for (const o of this.monsters) {
          if (o.dead || o === m) continue;
          if (dist2(o.x, o.y, m.x, m.y) > pr2) continue;
          o.hasteUntil = this.time + PAUSER.dur;
          o.hasteMul = PAUSER.auraSpeed;
        }
      }

      // 移动
      if (this.time >= m.stunUntil) {
        let f = this.time < m.slowUntil ? 1 - m.slowFactor : 1;
        if (f === 1 && hasteSrc.length) {
          for (const s of hasteSrc) {
            if (s === m || s.dead) continue;
            if (dist2(s.x, s.y, m.x, m.y) <= hasteR2) {
              f *= 1 + hasteFx.auraSpeed;
              break;
            }
          }
        }
        /** 停顿怪的加速光环（0.49.0）：停顿时周围同伴 +40% */
        if (this.time < (m.hasteUntil || 0)) f *= 1 + (m.hasteMul || 0);
        m.dist += m.speed * f * DT;
      }
      const lane = this.map.lanes[m.lane];
      /**
       * 传送门（0.34.0，§10.6）：走到 40% 处被瞬移到 65%，跳过中间 25%。
       *
       * 只改 `dist`（坐标在下面统一按 dist 重算），并且**每只怪只触发一次**（`gatePassed`）——
       * 否则被陷阱推回门外之后会反复传送，变成一台「无限续命机」。
       */
      if (this.hasRule('portal') && !m.gatePassed && m.dist >= lane.pathLen * MAP_RULES.portal.from) {
        m.gatePassed = true;
        const from = { x: m.x, y: m.y };
        m.dist = lane.pathLen * MAP_RULES.portal.to;
        const to = this.map.pointAt(m.lane, m.dist);
        this.emit({ t: 'warp', x: from.x, y: from.y, tx: to.x, ty: to.y, gate: true });
      }
      /**
       * 税关（0.34.0，§10.6）：路径中段收一次费。
       *
       * **每只怪只收一次**（`m.tollPaid` 写死）：否则传送陷阱把怪推回去、
       * 或者墓园把它复活，都会变成无限刷钱机。
       */
      if (this.hasRule('toll') && !m.tollPaid && m.dist >= lane.pathLen * MAP_RULES.toll.at) {
        m.tollPaid = true;
        const td = MONSTERS[m.type];
        const toll = td.boss ? MAP_RULES.toll.boss : td.elite ? MAP_RULES.toll.elite : MAP_RULES.toll.normal;
        if (toll > 0) {
          this.gold += toll;
          this.stats.goldEarned += toll;
          this.emit({ t: 'gold', x: m.x, y: m.y, amount: toll });
        }
      }
      const p = this.map.pointAt(m.lane, m.dist);
      m.x = p.x;
      m.y = p.y;
      m.dirX = p.dirX;
      m.dirY = p.dirY;

      // 漏怪：共享基地血量，扣在守这一路的人头上（贡献记账）
      if (m.dist >= lane.pathLen) {
        m.dead = true;
        /**
         * 窃贼（0.36.0，§7.4「反经济」）：漏掉**不扣基地血，改扣 40 金币**；金币不够才扣血。
         * 它是「优先级目标」：击杀双倍赏金（见 MONSTERS.thief.bounty），留着不打就一直偷钱。
         */
        let stolen = 0;
        let bloodOnly = false;
        if (m.stealOnLeak > 0 && this.gold >= m.stealOnLeak) {
          stolen = m.stealOnLeak;
          this.gold -= stolen;
          this.emit({ t: 'steal', x: m.x, y: m.y, amount: stolen });
        } else if (m.stealOnLeak > 0) {
          // 金币不够：把剩下的钱掏空，然后**才**扣血
          stolen = this.gold;
          this.gold = 0;
          if (stolen > 0) this.emit({ t: 'steal', x: m.x, y: m.y, amount: stolen });
          bloodOnly = true;
        }
        // 税关（0.34.0）：漏怪扣双倍血 —— 这张图的取舍是「放行换钱，还是死守」
        const taxAlive = this.monsters.some((x) => !x.dead && MONSTERS[x.type]?.taxman);
        const leakDmg =
          (bloodOnly || m.stealOnLeak === 0)
            ? m.leak *
              (this.hasRule('toll') ? MAP_RULES.toll.leakMul : 1) *
              (taxAlive ? TAXMAN.leakMul : 1)
            : 0;
        /**
         * 「亡者之书」（0.46.0）：漏怪**不扣基地血、改扣 15 金币**；金币不够才扣血。
         * 它是「把血量压力换成经济压力」的规则改写 —— 和税关的「放行换钱」是同一类取舍。
         */
        if (this.hasRelic('book_of_dead') && leakDmg > 0 && this.gold >= 15) {
          this.gold -= 15;
          this.emit({ t: 'steal', x: m.x, y: m.y, amount: 15 });
        } else {
          this.baseHp -= leakDmg;
        }
        /**
         * 收税官（0.39.0）：每漏一只怪自己加速 20%（封顶 2 倍）。
         * 它是「漏怪」的代价 —— 放着小怪不管，Boss 会越跑越快。
         */
        if (taxAlive) {
          for (const boss of this.monsters) {
            if (boss.dead || !MONSTERS[boss.type]?.taxman) continue;
            boss.leakStacks += 1;
            boss.speed = Math.min(
              boss.baseSpeed * TAXMAN.maxSpeedMul,
              boss.baseSpeed * (1 + TAXMAN.perLeakSpeed * boss.leakStacks),
            );
          }
        }
        this.waveLeaks += 1;
        this.stats.leaks += 1;
        // 漏怪：共享基地血量，按贡献记账。
        // 0.31.0：共享地图之后「哪一路漏的」不再对应某一名玩家（4 个人守 1 路），
        // 所以路数少于人数时按怪物 id 轮流记，避免漏怪全压在 0 号头上（结算星尘按贡献分）。
        const pin =
          this.laneCount < this.playerCount ? m.id % this.playerCount : Math.min(m.lane, this.playerCount - 1);
        const owner = this.players[pin] || this.players[0];
        if (owner) owner.stats.leaks += 1;
        this.emit({ t: 'leak', x: m.x, y: m.y, dmg: leakDmg, monsterType: m.type, lane: m.lane });
        if (this.baseHp <= 0) {
          this.baseHp = 0;
          this.phase = 'defeat';
          this.result = 'defeat';
          this.emit({ t: 'defeat' });
          break;
        }
      }
    }

    this.monsters = this.monsters.filter((m) => !m.dead);

    // 虫母的幼虫（0.29.0）：等遍历结束才塞进 monsters。
    // 走 spawnMonster 的常规路径 → 一样吃 HP_GROWTH / 地图倍率 / 联机倍率，数值不会被绕过。
    // 每只补一个 `hatch` 事件（0.30.0）：蛋壳破开的碎光，让「凭空出现」变成「刚孵出来」。
    for (const s of pendingSummons) {
      const m = this.spawnMonster(s.type, s.dist, 1, s.lane);
      // 虫母 P2 的幼虫带毒（0.37.0）：近战打到英雄时给一层 DoT
      if (s.poison) m.poisonTouch = s.poison;
      this.emit({ t: 'hatch', x: m.x, y: m.y });
    }
    this.pendingSummons = [];
  }
}
