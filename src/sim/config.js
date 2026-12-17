// 全部数值集中在这里。调平衡只改这个文件。
// 数值依据见「联机肉鸽塔防-设计文档.md」§3 §4 §5 §7 §10。

export const TICK_RATE = 20;
export const DT = 1 / TICK_RATE;

// ───────────────────────── 基地与阶段 ─────────────────────────

export const BASE_HP = 20;

/** 各阶段持续时间（秒）。draft 在单机不计时，联机时用 20s 窗口。 */
export const PHASE_TIME = {
  prep: 25,
  settle: 3,
  draft: 20,
};

// ───────────────────────── 经济 ─────────────────────────

export const ECON = {
  startGold: 300,
  /** 每波结算奖励 = waveBase + wave * wavePerWave */
  waveBase: 60,
  wavePerWave: 8,
  /** 利息：每波结算按存款比例发放，这是资源卡的价值来源 */
  interestRate: 0.1,
  interestCap: 60,
  sellRefund: 0.7,
  skipDraftGold: 40,
  rerollsPerRun: 2,
  reviveCostBase: 80,
  reviveCostStep: 40,
  /** 12 个塔位中，基础上限 8 个，「扩建」卡每次 +2 */
  baseSlotCap: 8,
};

// ───────────────────────── 英雄 ─────────────────────────
//
// 三名英雄（设计文档 §3.4）。**英雄是每名玩家自己的**，联机时每人选一个。
//
// 技能用 `kind` 区分结算方式（实现见 game.js 的 cast()）：
//   fireball    投掷弹道，命中后范围伤害（烈焰术士 Q）
//   firestorm   目标点持续区域（烈焰术士 W）
//   multishot   瞬间对射程内最多 N 个目标各射一箭（游侠 Q）
//   rain        目标点持续区域，物理伤害（游侠 W）
//   quake       以自己为中心的范围伤害 + 眩晕（守卫 Q）
//   roar        以自己为中心的增益区域，加速范围内自己的塔（守卫 W，不需要目标）
//
// `dmgType` 决定普攻伤害类型：魔法吃魔抗，物理吃护甲。
// `perLevel` 是每升一级的成长；`skillLevelGrowth` 让技能伤害随等级线性成长。

export const HEROES = {
  pyro: {
    id: 'pyro',
    name: '烈焰术士',
    role: '范围爆发',
    hp: 400,
    atk: 20,
    /** 次/秒 */
    rate: 1.0,
    range: 130,
    /** px/s */
    speed: 120,
    reviveTime: 30,
    levelCap: 15,
    perLevel: { hp: 40, atk: 3 },
    skillLevelGrowth: 0.08,
    dmgType: 'magic',
    /** 界面图标的强调色（袍子仍然用玩家配色） */
    color: '#D85A30',
    blurb: '火球 + 烈焰风暴，清小怪最快',
    abilities: {
      q: {
        id: 'q',
        name: '火球',
        kind: 'fireball',
        cd: 6,
        range: 260,
        radius: 80,
        dmg: 60,
        projSpeed: 420,
        desc: '向射程内最靠前的敌人投出火球，范围爆炸',
      },
      w: {
        id: 'w',
        name: '烈焰风暴',
        kind: 'firestorm',
        cd: 25,
        range: 240,
        radius: 110,
        dps: 45,
        dur: 4,
        desc: '在目标位置留下持续灼烧区域',
      },
      /**
       * 大招（0.14.0）：**只能手动点击释放**，不进自动施放（见 game.js 的 autoCast）。
       * `ult: true` 只给界面用——按钮更大、金色描边、冷却条更粗。
       */
      r: {
        id: 'r',
        name: '陨石雨',
        kind: 'meteorStorm',
        ult: true,
        cd: 100,
        range: 320,
        /** 一共砸几颗 */
        count: 3,
        /** 每颗的落点间隔（沿路径，px） */
        spread: 70,
        radius: 110,
        /**
         * 每颗的伤害 = 英雄基础攻击 × 这个倍率（不是固定值）。
         * 为什么用倍率：大招如果给固定值，它就成了「和 build 无关的白给的伤害」，
         * 纯经济流也能靠它补掉后期缺口，抽卡方向之间的差距会被抹平（0.14.0 实测：
         * 固定值时纯经济流 39.7% → 80.7%，几乎追平混搭）。挂在攻击力上之后，
         * 堆英雄的局拿得多、纯经济 / 纯塔防拿得少，大招才是「英雄的」大招。
         */
        dmgMul: 8,
        /** 三颗之间错开多久落地（秒），错开才有「雨」的感觉 */
        gap: 0.35,
        desc: '在目标位置沿路径连砸 3 颗陨石，范围魔法伤害',
      },
    },
  },

  ranger: {
    id: 'ranger',
    name: '游侠',
    role: '单体高 DPS',
    hp: 380,
    atk: 17,
    rate: 1.8,
    range: 150,
    speed: 135,
    reviveTime: 30,
    levelCap: 15,
    perLevel: { hp: 32, atk: 2.4 },
    skillLevelGrowth: 0.08,
    dmgType: 'phys',
    color: '#639922',
    blurb: '射程长、攻速快，适合点掉重甲与精英',
    abilities: {
      q: {
        id: 'q',
        name: '多重射击',
        kind: 'multishot',
        cd: 7,
        range: 240,
        /** 一轮打几个目标 */
        count: 5,
        /** 每箭 = 基础攻击 × 这个倍率 */
        dmgMul: 1.8,
        desc: '瞬间向射程内最多 5 个敌人各射一箭',
      },
      w: {
        id: 'w',
        name: '箭雨',
        kind: 'rain',
        cd: 20,
        range: 260,
        radius: 120,
        dps: 45,
        dur: 4,
        desc: '在目标位置降下箭雨，持续物理伤害',
      },
      r: {
        id: 'r',
        name: '箭雨风暴',
        kind: 'rain',
        ult: true,
        cd: 100,
        range: 340,
        radius: 240,
        /** 每秒伤害 = 英雄基础攻击 × 这个倍率（理由同烈焰术士大招的 dmgMul） */
        dpsMul: 7,
        dur: 5,
        desc: '在目标位置降下覆盖整个路口的大箭雨，持续物理伤害',
      },
    },
  },

  guardian: {
    id: 'guardian',
    name: '守卫',
    role: '控制 / 坦克',
    hp: 620,
    atk: 36,
    rate: 0.9,
    range: 120,
    speed: 100,
    reviveTime: 26,
    levelCap: 15,
    perLevel: { hp: 60, atk: 2.5 },
    skillLevelGrowth: 0.08,
    dmgType: 'phys',
    color: '#534AB7',
    blurb: '血厚、能晕人、能给塔加攻速，联机里最好用',
    abilities: {
      q: {
        id: 'q',
        name: '震地',
        kind: 'quake',
        cd: 8,
        range: 160,
        radius: 105,
        dmg: 95,
        stun: 1.5,
        desc: '以自己为中心震地，范围伤害并眩晕 1.5 秒',
      },
      w: {
        id: 'w',
        name: '战吼',
        kind: 'roar',
        cd: 20,
        radius: 200,
        rateMul: 1.7,
        dur: 8,
        desc: '8 秒内周围自己的塔攻速 +70%（不需要目标）',
      },
      r: {
        id: 'r',
        name: '天罚',
        kind: 'quake',
        ult: true,
        cd: 110,
        range: 200,
        radius: 210,
        /** 伤害 = 英雄基础攻击 × 这个倍率（理由同烈焰术士大招的 dmgMul） */
        dmgMul: 8,
        stun: 2.6,
        desc: '以自己为中心大范围重击，巨额伤害并眩晕 2.6 秒',
      },
    },
  },
};

export const HERO_ORDER = ['pyro', 'ranger', 'guardian'];

/**
 * 兼容别名：旧代码与旧断言都还在用 `HERO`（默认英雄）。
 * **新代码请用 `game.heroDef(pid)` / `HEROES[id]`**，不要再用这个别名。
 */
export const HERO = HEROES.pyro;

/** 指挥官光环半径 */
export const COMMANDER_RADIUS = 200;

// ───────────────────────── 塔 ─────────────────────────

export const TOWERS = {
  arrow: {
    id: 'arrow',
    name: '箭塔',
    cost: 100,
    dmg: 12,
    rate: 1.5,
    range: 160,
    dmgType: 'phys',
    canHitFlying: true,
    desc: '单体 · 可对空',
    color: '#378ADD',
  },
  cannon: {
    id: 'cannon',
    name: '炮塔',
    cost: 180,
    dmg: 40,
    rate: 0.5,
    range: 150,
    aoe: 60,
    dmgType: 'phys',
    canHitFlying: false,
    desc: '范围 · 不可对空',
    color: '#D85A30',
  },
  ice: {
    id: 'ice',
    name: '冰塔',
    cost: 140,
    dmg: 5,
    rate: 1.0,
    range: 140,
    slow: 0.4,
    slowDur: 2,
    dmgType: 'phys',
    canHitFlying: true,
    desc: '减速控制',
    color: '#85B7EB',
  },
  poison: {
    id: 'poison',
    name: '毒塔',
    cost: 150,
    dmg: 0,
    rate: 1.0,
    range: 130,
    poisonDps: 8,
    poisonDur: 4,
    poisonStacks: 3,
    dmgType: 'poison',
    canHitFlying: false,
    desc: '持续伤害 · 无视护甲',
    color: '#639922',
  },
  support: {
    id: 'support',
    name: '辅助塔',
    cost: 160,
    /** 不攻击，只提供光环与产金 */
    dmg: 0,
    rate: 0,
    /** 光环半径 */
    range: 170,
    dmgType: 'phys',
    canHitFlying: false,
    desc: '光环 · 周围塔攻速 +30% · 每波 +35 金币',
    color: '#EF9F27',
  },

  // ───────────────────────── 卡牌解锁的三座塔（0.17.0） ─────────────────────────
  //
  // 这三座塔**不在开局可建列表里**：抽到对应卡才出现在建塔菜单（见 TOWER_UNLOCK）。
  // 为什么用「解锁」而不是直接塞进基础塔池：基础 5 塔是每局都有的地基，
  // 再加 3 座会让每一局的塔阵长得一样；做成解锁卡之后，「这局要不要走狙击流」
  // 变成一次真实的选卡决策，而不是永远最优的默认选项。
  //
  // 三座塔都刻意**不是数值更强的箭塔**，而是换一种攻击方式：
  //   狙击塔 = 用金币与攻速换射程（塔位上限只有 8，稀缺资源是塔位而不是金币）
  //   电磁塔 = 用伤害换控制（电弧连锁瘫痪）
  //   传送陷阱 = 完全不输出，用「时间」换输出窗口

  /**
   * 狙击塔：超远射程 + 对 Boss 双倍。
   * 单价贵、攻速慢、单体，所以它买的不是 DPS 而是**覆盖**：
   * 射程 280 意味着同一条路上有 2–3 倍的路径长度落在射程内（塔位上限 8 才是紧约束）。
   */
  sniper: {
    id: 'sniper',
    name: '狙击塔',
    cost: 220,
    dmg: 50,
    /** 次/秒：2 秒一发，比炮塔还慢——这是它的代价 */
    rate: 0.5,
    range: 280,
    dmgType: 'phys',
    canHitFlying: true,
    /** 对 Boss 的伤害倍率（设计文档 §6.4：「对 Boss 伤害 ×2」） */
    bossMul: 2,
    desc: '超远射程 · 对 Boss ×2',
    color: '#8D8B83',
  },

  /**
   * 电磁塔：电弧连锁 + 瘫痪（= 眩晕，停移动）。
   *
   * 数值被 tools/balance.mjs 打回来两轮，都在压「控制覆盖」（`--unlock emp`，300 局 balanced，
   * 对照基线 55.7%）：
   *   dmg 9 / rate 0.9 / stun 0.45（≈40% 覆盖 × 4 目标 + 32 等效 DPS）→ +17.3
   *   dmg 6 / rate 0.6 / stun 0.40                                → +17.3
   *   dmg 5 / rate 0.5 / stun 0.30                                → -2.0（砍过头）
   *   dmg 5 / rate 0.6 / stun 0.30                                → **+7.3**（定稿）
   * 控制比伤害值钱得多：两次砍伤害几乎没用，砍 stun 时长 / 攻速立刻见效。
   * 定稿后等效 DPS ≈ 12（低于箭塔 18）、控制覆盖 ≈ 18% × 4，符合「用伤害换控制」。
   */
  emp: {
    id: 'emp',
    name: '电磁塔',
    cost: 210,
    dmg: 5,
    rate: 0.6,
    range: 155,
    dmgType: 'magic',
    canHitFlying: true,
    /** 一次攻击总共命中几个目标（含主目标） */
    chain: 4,
    /** 每次跳跃的最大距离 */
    jumpR: 110,
    /** 瘫痪时长（秒）。只停移动，不停近战——与冰塔的冻结完全一致 */
    stun: 0.3,
    desc: '电弧连锁 · 瘫痪 0.3 秒',
    color: '#7F77DD',
  },

  /**
   * 传送陷阱：不攻击，每 15 秒把范围内的地面敌人沿路径往回推。
   *
   * 设计文档 §6.4 写的是「送回路径前 30% 位置」。实现时改成**往回推路径长度的一定比例**：
   * 「送回绝对 30% 处」对已经走过 20% 的敌人反而是前进，且只影响一个目标，
   * 那张史诗卡会弱到没人愿意占一个塔位。按比例后推是同一句话更合理的读法。
   *
   * ⚠️ 数值被 balance.mjs 打回来两轮（`--unlock trap`，300 局 balanced，对照基线 55.7%）：
   *   1. 「推 30% + 范围内全部敌人 / 15 秒」→ **+17.3**，平均时长 6.6 → 15.9 分钟。
   *      原因：每次推送等于给每个敌人凭空加 `push / 速度` 秒存活时间，一推一片就是 2–3 倍时长。
   *   2. 「推 15% + 最靠前 3 个 / 15 秒」→ +13.6；「12% + 最靠前 2 个 / 15 秒」→ **+10.3**（定稿）。
   *      推送总量被 `maxTargets` 与 `push` 两个旋钮同时限制住，才不会再变成「时间挂机」。
   *      （史诗卡比稀有卡高一档是刻意的：它不输出，只在关键时刻买时间。）
   */
  trap: {
    id: 'trap',
    name: '传送陷阱',
    cost: 170,
    dmg: 0,
    rate: 0,
    range: 120,
    canHitFlying: false,
    dmgType: 'phys',
    /** 充能时间（秒） */
    cd: 15,
    /** 每次把敌人往回推多远（路径长度的比例） */
    push: 0.12,
    /** Boss 专用的比例：太重，只推 6%（见下方锁怪说明） */
    bossPush: 0.06,
    /** 一次最多推几个（按进度最靠前的算） */
    maxTargets: 2,
    desc: '每 15s 推回最靠前的 2 个敌人',
    color: '#5DCAA5',
  },

  // ─────────── 跨类配方塔（0.40.0 · §4.7）───────────
  // 判据：每条配方必须产生**新动词**，不允许是 A + B 的数值相加。
  // 它们**不进建塔菜单**（不在 BASE_TOWER_ORDER、也没有 TOWER_UNLOCK 卡），只能用两座源塔融出来。
  // 数值锚点 = 「两座源塔的等效战力之和 × 0.8」——塔从 2 变 1 总输出必然掉，锚点错了玩家就不敢融。
  /** 霜矢塔（箭 + 冰）：把控制绑在输出上 */
  frostarrow: {
    id: 'frostarrow',
    name: '霜矢塔',
    cost: 240,
    dmg: 11,
    rate: 1.5,
    range: 165,
    dmgType: 'phys',
    canHitFlying: true,
    /** 命中减速（P≥3 时上限从 40% 提到 50%） */
    slow: 0.3,
    slowDur: 1.5,
    crafted: true,
    sources: ['arrow', 'ice'],
    desc: '命中减速 30% × 1.5s · 可对空',
    color: '#5B8FD6',
  },
  /** 瘟疫炮（炮 + 毒）：毒从单体叠层变群体 */
  plaguecannon: {
    id: 'plaguecannon',
    name: '瘟疫炮',
    cost: 330,
    dmg: 32,
    rate: 0.5,
    range: 150,
    aoe: 60,
    dmgType: 'phys',
    canHitFlying: false,
    /** 爆炸范围内的怪各叠 1 层毒 */
    poisonDps: 5,
    poisonStacks: 3,
    poisonDur: 4,
    poisonOnAoe: true,
    crafted: true,
    sources: ['cannon', 'poison'],
    desc: '爆炸范围内全部中毒（5/s × 3 层）',
    color: '#7FA83A',
  },
  /** 攻城炮（狙击 + 炮）：一座塔覆盖两段路 */
  siege: {
    id: 'siege',
    name: '攻城炮',
    cost: 380,
    dmg: 45,
    rate: 0.4,
    range: 300,
    aoe: 45,
    dmgType: 'phys',
    canHitFlying: false,
    bossMul: 1.5,
    eliteMul: 1.5,
    crafted: true,
    sources: ['sniper', 'cannon'],
    desc: '超远射程 + 溅射 · 对 Boss / 精英 ×1.5',
    color: '#A8763E',
  },
  /** 超导塔（冰 + 电磁）：冻结范围化 + 易伤 */
  superconductor: {
    id: 'superconductor',
    name: '超导塔',
    cost: 350,
    dmg: 4,
    rate: 0.5,
    range: 165,
    aoe: 95,
    dmgType: 'magic',
    canHitFlying: true,
    /** 脉冲里所有敌人冻结这么久 */
    pulseFreeze: 0.5,
    /** 冻结期间的易伤倍率（+20%） */
    vuln: 0.2,
    crafted: true,
    sources: ['ice', 'emp'],
    desc: '脉冲冻结范围内全部 · 冻结期间受伤 +20%',
    color: '#4F9BD6',
  },
  /** 磁暴陷阱（陷阱 + 电磁）：推回 + 眩晕 */
  magtrap: {
    id: 'magtrap',
    name: '磁暴陷阱',
    cost: 340,
    dmg: 0,
    rate: 0,
    range: 130,
    dmgType: 'magic',
    canHitFlying: false,
    cd: 15,
    push: 0.12,
    bossPush: 0.06,
    maxTargets: 2,
    /** 被推回的怪瘫痪这么久 */
    pushStun: 1,
    crafted: true,
    sources: ['trap', 'emp'],
    desc: '推回最靠前的 2 个并瘫痪 1 秒',
    color: '#7F77DD',
  },
  /** 增幅形态（辅助 + 任意战斗塔）：光环从团队变「赌一座塔」 */
  amplifier: {
    id: 'amplifier',
    name: '增幅形态',
    cost: 340,
    dmg: 0,
    rate: 0,
    range: 120,
    dmgType: 'phys',
    canHitFlying: false,
    /** 只对 focusId 那座塔生效的攻速加成（普通辅助塔是 0.3） */
    aura: 0.6,
    goldPerWave: 20,
    crafted: true,
    sources: ['support'],
    desc: '辅助塔的光环变成只增幅一座塔（攻速 +60%）',
    color: '#B07AA8',
  },
};

/**
 * 跨类配方表（0.40.0 · §4.7）：`源塔A+源塔B → 配方塔`。
 *
 * 规则（与 §4.6 合起来只有三句话）：
 *   1. 同等级 + 同类型 → **同类融合**（可拆解）
 *   2. 同等级 + 不同类型 → **配方融合**（本节，**不可拆解**）
 *   3. 配方塔**只能同类融合，不能再配方** → 组合数封顶在 8 基础 + 6 配方 = 14 种塔
 *
 * 键的写法：两个源塔 id **按字母序**用 `+` 连起来（`recipeKey()` 会做归一化，
 * 免得「箭+冰」和「冰+箭」变成两条记录）。
 */
export const RECIPES = {
  'arrow+ice': 'frostarrow',
  'cannon+poison': 'plaguecannon',
  'cannon+sniper': 'siege',
  'emp+ice': 'superconductor',
  'emp+trap': 'magtrap',
};

/**
 * 「万能配方」（§4.7 的增幅形态）：辅助塔 + **任意战斗塔**。
 * 它比较特殊 —— **结果不是新塔**，而是给辅助塔加一个 `focusId`，光环从「团队」变「赌一座塔」。
 * 所以它不能进 `RECIPES`（键固定），要在 `recipeFor` 里单独判。
 */
export const AMPLIFIER_ID = 'amplifier';
/** 哪几种塔算「战斗塔」（能当增幅形态的材料） */
export function isCombatTower(type) {
  return !['support', 'amplifier'].includes(type);
}

/** 配方表归一化的键：两个塔 id 排序后拼接 */
export function recipeKey(a, b) {
  return [a, b].sort().join('+');
}

/**
 * 0.50.0：**所有配方开局就开**，不再靠「图纸卡」抽取解锁。
 * 用户反馈「融合塔的配方抽取去掉」—— 冰 + 电磁这类组合不该因为没抽到图纸就整局做不出来。
 * 5 条配方 + 增幅形态共 6 条。
 */
export const RECIPE_OPEN = ['frostarrow', 'plaguecannon', 'superconductor', 'siege', 'magtrap', 'amplifier'];

/** 开局就能建的基础塔（显示顺序 = 建塔菜单顺序） */
export const BASE_TOWER_ORDER = ['arrow', 'cannon', 'ice', 'poison', 'support'];

/** 全部塔（含卡牌解锁的）。美术画廊 / 数值表用这个，**建塔菜单不要直接用它**。 */
export const TOWER_ORDER = [
  ...BASE_TOWER_ORDER, 'sniper', 'emp', 'trap',
  // 配方塔（0.40.0）：只能融出来，不能建 —— 放在这里是为了美术画廊与数值表能遍历到
  'frostarrow', 'plaguecannon', 'siege', 'superconductor', 'magtrap',
];

/**
 * 卡牌解锁的塔 → 解锁它的卡 id。
 * 解锁状态**由 `owned` 派生**（`game.unlockedTowers`），不另存一份 mods 字段：
 * 一份数据只存一处，联机时 `owned` 本来就在快照里，不需要动协议。
 */
export const TOWER_UNLOCK = {
  sniper: 'sniper_tower',
  emp: 'emp_tower',
  trap: 'portal_trap',
};

/** 传送陷阱：同一敌人两次被传送之间的最短间隔（秒）。与陷阱充能一致，防止永久锁怪 */
export const TRAP_IMMUNE = 15;

/**
 * 辅助塔各等级的光环攻速加成与每波产金（1 级 / 2 级 / 3 级）。
 * 单独一张表而不是走 TOWER_LEVEL_MUL，因为辅助塔没有伤害。
 *
 * 数值经过 tools/balance.mjs 扫参确定：最初给的是 15% / 25 金币，
 * 结果 AI 建辅助塔反而比不建低 2–12 个百分点（塔位上限 8 才是紧约束，
 * 占一个塔位却不输出等于净亏）。提到 30% / 35 金币后，辅助塔才成为正收益选项。
 * 详见 docs/CHANGELOG.md 0.6.0 的「数值调整」。
 */
export const SUPPORT_LEVEL = {
  aura: [0.3, 0.4, 0.55, 0.65],
  gold: [35, 50, 80, 100],
};

/**
 * 塔的最高等级（0.19.0 从 3 提到 4）。
 *
 * 为什么加这一级：0.18.0 的审计查出「金币没有晚期出口」——塔位 8、等级 3 之后
 * 多出来的金币买不到任何战力，纯经济流因此常年垫底。第 4 级是**最后一级**，
 * 造价故意定得很贵（2.6× 基础价）而且**收益递减**（2.4× → 3.4×），
 * 所以它是「钱多到没处花时的选择」，而不是「所有人都该先升 4 级」。
 * 3 级质变在 4 级继续生效（代码里用 `>= 3` 判断），所以升 4 级不会丢特性。
 */
export const MAX_TOWER_LEVEL = 4;

/**
 * 塔的**有效阶位上限**（0.33.0 融合，设计文档 §4.6）。
 *
 * 两套等级必须分开：
 * `MAX_TOWER_LEVEL`（4）是金币升级上限，`TOWER_TIER_MAX`（6）是融合上限。
 */
export const TOWER_TIER_MAX = 6;

/**
 * 各（有效）等级伤害 / 毒伤倍率。1–4 级是金币升级用的，
 * 5–6 级**只能靠融合拿到**（§4.6 的 ①-b，数值是设计表里的建议值 `6.0×`，落地时已扫参）。
 */
export const TOWER_LEVEL_MUL = [1, 1.6, 2.4, 3.4, 4.6, 6.0];
/** 各（有效）等级射程倍率（5 / 6 级见设计文档 §4.6「射程建议」） */
export const TOWER_LEVEL_RANGE = [1, 1.08, 1.16, 1.22, 1.28, 1.34];

/**
 * 融合的「有效阶位」阈值（§4.6）：`P = 塔等级 + 融合层数`，封顶 6。
 *
 * 为什么把质变挂在 P 而不是等级上：等级只决定**数值倍率**（金币能买），
 * 融合层数决定**机制质变**（钱买不到）。两条轴互不干扰，
 * 所以「Lv1 + Lv1 → Lv2（P=3）」会**提前**拿到 3 级质变，
 * 而「Lv4 金币升满」不会顺带把超阶质变给你。
 */
export const FUSE_TIER = { lv3: 3, super: 5, ult: 6 };
/** P 的上限：等级 + 层数不可能超过它 */
export const FUSE_TIER_MAX = 6;

// ───────────────────────── 超阶 / 终极质变（0.44.0 · §4.6 的 ①-b） ─────────────────────────
//
// P≥5 = **超阶**、P=6 = **终极**。表里的字段名与 `towerStats()` 的输出同名 ——
// `towerStats` 在算完基础值之后按 P 覆盖一遍，所以「质变」不需要在每个攻击分支里写 if，
// 而是**变成一项数值**（暴击率、范围、冻结时长……）。只有真正的新行为（穿透 / 连射 / 光环增伤）
// 才额外给一个布尔标记，由攻击分支读。
//
// 数值来自 §4.6 的设计表（初始值），落地后由 `balance.mjs` 扫参。
export const TOWER_SUPER = {
  arrow: {
    p5: { critChance: 0.35, desc: '暴击率 20% → 35%' },
    p6: { critPierce: 1, desc: '暴击额外穿透 1 个目标' },
  },
  cannon: {
    p5: { aoeMul: 1.6, burnGround: true, desc: '爆炸范围 +60%，留 2 秒灼烧地面' },
    p6: { noFalloff: true, desc: '爆炸不衰减（边缘不再减半）' },
  },
  ice: {
    p5: { freezeChance: 0.4, desc: '冻结几率 25% → 40%' },
    p6: { freezeDur: 1.5, desc: '冻结时长 1 → 1.5 秒' },
  },
  poison: {
    p5: { extraStacks: 3, desc: '毒层上限 +3' },
    p6: { poisonBossFull: true, desc: '毒对 Boss 不再衰减' },
  },
  support: {
    p5: { aura: 0.75, desc: '光环 55% → 75%' },
    p6: { auraDmg: 0.1, desc: '光环内的塔伤害 +10%' },
  },
  sniper: {
    p5: { eliteMul: 1.5, pierce: true, desc: '穿甲 + 对精英 ×1.5' },
    p6: { quickShot: true, desc: '击杀后立刻再开一枪' },
  },
  emp: {
    p5: { chain: 6, desc: '连锁 4 → 6' },
    p6: { stun: 0.45, desc: '瘫痪 0.3 → 0.45 秒' },
  },
  trap: {
    p5: { rechargeMul: 0.6, desc: '充能 −40%' },
    p6: { pushTargets: 3, desc: '推回目标 2 → 3 个' },
  },
  // 配方塔（0.40 / 0.42 的五座）
  frostarrow: {
    p5: { freezeChance: 0.2, freezeDur: 0.8, desc: '命中 20% 几率冻结 0.8 秒' },
    p6: { critFreeze: true, desc: '暴击必定冻结' },
  },
  plaguecannon: {
    p5: { poisonCloud: 2, desc: '爆炸留 2 秒毒雾' },
    p6: { poisonOnShield: true, desc: '毒伤对护盾有效' },
  },
  siege: {
    p5: { aoeMul: 1.3, pierce: true, desc: '爆炸范围 +30% + 穿甲' },
    p6: { quickShot: true, desc: '击杀后 2 秒内攻速翻倍' },
  },
  superconductor: {
    p5: { vuln: 0.35, desc: '易伤 20% → 35%' },
    p6: { freezeNova: true, desc: '被冻结的敌人死亡时再冻结周围' },
  },
  magtrap: {
    p5: { rechargeMul: 0.75, pushTargets: 3, desc: '充能 −25% + 推 3 个' },
    p6: { pushDamage: 40, desc: '推回时对路径上的怪造成 40 魔法伤害' },
  },
};

/** 融合核心：Lv6 融合的材料（§4.6）。商店 / Boss 掉落 / 幕间整备 */
export const FUSION_CORE = { shopPrice: 520, name: '融合核心' };

// ───────────────────────── 遗物（0.46.0 · §6.7 的 ④-d） ─────────────────────────
//
// **卡牌改倍率，遗物改规则** —— 这才是「这局和上局不一样」的来源。
// 代码里用 `kind: 'artifact'`（旧商店的两件 `kind: 'relic'` 不动，UI 上叫「奇物」）。
//
// 规则：
//   · 每局**最多 2 个**（规则叠加会失控；2 个已经能产生体感差异）
//   · **只改规则不改数值**；不占塔位、不进牌库、不可出售 / 赠予
//   · 联机**全队共享**（`game.relics[]` 是 game 级状态，进快照）
//
// 每个遗物都自带**代价**（第三个字段）：没有代价的规则改写会变成无条件最优。
export const RELICS = {
  twin_pact: {
    id: 'twin_pact',
    name: '双生契约',
    rule: '每次融合结果额外 +1 级',
    cost: '塔位上限 −1',
    color: '#7F77DD',
  },
  master_salvage: {
    id: 'master_salvage',
    name: '拆解大师',
    rule: '拆解不再要求备战阶段（战斗中也能拆）',
    cost: '拆出来的第二座仍需空塔位',
    color: '#C99A2E',
  },
  greedy_eye: {
    id: 'greedy_eye',
    name: '贪婪之眼',
    rule: '利息不再有上限',
    cost: '每波开始时随机 1 座塔失效 8 秒',
    color: '#B08A1E',
  },
  fair_trade: {
    id: 'fair_trade',
    name: '等价交换',
    rule: '商店每波免费刷新一次',
    cost: '所有商品 +20%',
    color: '#5DCAA5',
  },
  book_of_dead: {
    id: 'book_of_dead',
    name: '亡者之书',
    rule: '漏怪不扣基地血，改扣 15 金币',
    cost: '金币不够才扣血',
    color: '#6B5B95',
  },
  catalyst: {
    id: 'catalyst',
    name: '催化剂',
    rule: '所有羁绊门槛 −1（forge 的 4 档变 3 档）',
    cost: '羁绊本身不加强',
    color: '#D85A30',
  },
  flawless: {
    id: 'flawless',
    name: '无瑕',
    rule: '建塔直接是 Lv2',
    cost: '不能再建 Lv1，造价 ×1.6',
    color: '#4F9BD6',
  },
  sandglass: {
    id: 'sandglass',
    name: '时之沙',
    rule: '备战阶段 +10 秒、选卡窗口 +5 秒',
    cost: '联机里要全队同意才延长（现在是单机 / 房主生效）',
    color: '#A8763E',
  },
};

/** 每局最多几个遗物（§6.7） */
export const RELIC_MAX = 2;
/** 商店「遗物匣」：600 金、每局 1 次、三选一 */
export const RELIC_BOX = { price: 600, choices: 3, runLimit: 1 };
/** 重铸（§6.8）：两张同稀有度 → 一张高一级的随机卡；消耗 1 次重随、每局 3 次 */
export const REFORGE = { max: 3, cost: 'reroll' };/** 稀有度阶梯（重铸用） */
export const RARITY_LADDER = ['common', 'rare', 'epic', 'legend'];

// ───────────────────────── Boss 掉落（0.48.0 · §7.5） ─────────────────────────
//
// §7.5 原话：「融合核心（§4.6 的 Lv6 材料）/ 一张传说卡 / 大量金币，联机按贡献分。风险 = 回报。」
//
// 为什么必须给得重：Boss 是「用一整波容错换来的」，只掉一点金币的话，玩家会宁可放它过去。
// 它同时补齐了融合核心与遗物的第三个来源（前两个是商店与幕间整备）。
export const BOSS_LOOT = {
  /** 每次击杀 Boss 进的共享金币 */
  gold: 260,
  /** 融合核心个数（拿不到就走折算金币） */
  cores: 1,
  /** 传说卡张数（没有可拿的传说卡时折算成金币） */
  legendCards: 1,
  /** 一张传说卡 / 一个融合核心折算多少金币 */
  legendGold: 300,
  coreGold: 200,
  /** 第 20 波（终局 Boss）额外掉一个遗物 */
  relicOnFinal: true,
};
/** 升级费用 = 造价 × 系数（升 2 / 3 / 4 级） */
export const TOWER_UPGRADE_COST = [0.8, 1.5, 2.6];

/** 3 级质变 */
export const TOWER_LV3 = {
  arrow: { critChance: 0.2, critMul: 2, desc: '20% 几率暴击（×2）' },
  cannon: { aoeMul: 1.3, desc: '爆炸范围 +30%' },
  ice: { freezeChance: 0.25, freezeDur: 1, desc: '25% 几率冻结 1 秒' },
  poison: { extraStacks: 1, desc: '毒层上限 +1' },
  support: { rangeMul: 1.3, desc: '光环范围 +30%' },
  // 解锁塔的 3 级质变同样是「定性变化」，不是纯数值
  sniper: { pierce: true, desc: '穿甲弹：无视护甲与魔抗' },
  emp: { chainExtra: 2, desc: '电弧额外跳 2 个目标' },
  trap: { cdMul: 0.75, desc: '充能时间 -25%' },
  // 配方塔的 3 级质变（0.40.0，按有效阶位 P≥3 生效）
  frostarrow: { slowCap: 0.5, desc: '减速上限 30% → 50%' },
  plaguecannon: { extraStacks: 1, desc: '毒层上限 +1' },
  siege: { aoeMul: 1.3, desc: '爆炸范围 +30%' },
  superconductor: { aoeMul: 1.2, desc: '脉冲范围 +20%' },
  magtrap: { cdMul: 0.75, desc: '充能时间 -25%' },
};

/**
 * 塔的专精分支（0.51.0 · §4.8）：8 座基础塔在 P≥3 时二选一，**替换**旧的固定 T3 质变。
 *
 * - 对象 key 顺序 = UI 的 A / B（每个塔第一项是 A，第二项是 B）。
 * - 只在 `TOWER_BRANCHES[type]` 且塔不是 crafted 时可用；选后本局永久锁定。
 * - 配方塔 + 增幅形态不在这张表里，继续沿用 TOWER_LV3。
 * - 数值是首版，必须用 balance.mjs --branch A|B|off / smart 逐塔扫参。
 */
export const TOWER_BRANCHES = {
  arrow: {
    volley: {
      id: 'volley', name: '连珠', desc: '每第 4 次攻击额外射 1 支 65% 伤害的箭（优先不同目标）',
      every: 4, extraDmg: 0.65,
    },
    pierce: {
      id: 'pierce', name: '穿甲', desc: '箭矢无视 35% 护甲；12% 暴击（×2），暴击额外穿透 1 个目标',
      armorPen: 0.35, critChance: 0.12, critMul: 2, critPierce: 1,
    },
  },
  cannon: {
    cluster: {
      id: 'cluster', name: '集束', desc: '爆炸分裂为 3 个 45% 伤害、半径 60% 的次级爆炸',
      shards: 3, shardDmg: 0.45, shardRadius: 0.6, shardOffset: 0.9,
    },
    heavy: {
      id: 'heavy', name: '重炮', desc: '爆炸半径 +12%，中心区域伤害 +15%',
      aoeMul: 1.12, centerMul: 1.15, centerRadius: 0.4,
    },
  },
  ice: {
    frostburst: {
      id: 'frostburst', name: '霜爆', desc: '15% 冻结 0.8 秒；冻结结束或冻结目标被击杀时，对 70px 内敌人施加 1.5 秒减速',
      freezeChance: 0.15, freezeDur: 0.8, burstRadius: 70, burstSlow: 0.3, burstDur: 1.5,
    },
    shatter: {
      id: 'shatter', name: '碎冰', desc: '15% 冻结 0.8 秒；对已减速 / 冻结目标伤害 +20%',
      freezeChance: 0.15, freezeDur: 0.8, controlledMul: 1.2,
    },
  },
  poison: {
    spread: {
      id: 'spread', name: '蔓延', desc: '毒层上限 +1（4 层）；达到 4 层后，击杀时把 2 层毒扩散到 90px 内 1 个敌人',
      extraStacks: 1, threshold: 4, radius: 90, layers: 2,
    },
    corrode: {
      id: 'corrode', name: '蚀甲', desc: '每层毒使目标护甲 -6%（最多 3 层，Boss / 精英减半）',
      perStack: 0.06, maxStacks: 3, eliteMul: 0.5,
    },
  },
  support: {
    wide: {
      id: 'wide', name: '广域', desc: '光环范围 +30%，光环攻速加成 -5%',
      rangeMul: 1.3, auraMul: 0.95,
    },
    focus: {
      id: 'focus', name: '强能', desc: '光环攻速加成 +10%，光环范围 -10%',
      auraMul: 1.1, rangeMul: 0.9,
    },
  },
  sniper: {
    execute: {
      id: 'execute', name: '处决', desc: '对生命低于 25% 的敌人伤害 ×1.85',
      threshold: 0.25, mul: 1.85,
    },
    mark: {
      id: 'mark', name: '标记', desc: '命中后标记 4 秒，使其受到全队伤害 +7%（不叠加）',
      dur: 4, vuln: 0.07,
    },
  },
  emp: {
    chain: {
      id: 'chain', name: '连锁', desc: '电弧连锁目标 +2',
      chainExtra: 2,
    },
    overload: {
      id: 'overload', name: '过载', desc: '对已瘫痪 / 被控目标伤害 +25%，瘫痪时间 +0.1 秒',
      controlledMul: 1.25, stunBonus: 0.1,
    },
  },
  trap: {
    farpush: {
      id: 'farpush', name: '远送', desc: '推回距离 +25%，充能时间 +5%',
      pushMul: 1.25, rechargeMul: 1.05,
    },
    recycle: {
      id: 'recycle', name: '回充', desc: '充能时间 -18%，推回距离 -15%',
      rechargeMul: 0.82, pushMul: 0.85,
    },
  },
};

/**
 * 配方塔专精变种（0.52.0 · §4.8.9）：5 张普通配方各 4 个变种（源 A 分支 × 源 B 分支）。
 *
 * - key = 按 `TOWERS[recipe].sources` 的规范顺序，把两个源塔的 `branch` 用 `+` 连接。
 *   例如霜矢塔 sources = ['arrow','ice'] → `volley+frostburst` / `volley+shatter` /
 *   `pierce+frostburst` / `pierce+shatter`（与融合时谁当目标无关，按源塔类型归一化）。
 * - **只有两座源塔都已选专精且各自 P≥3** 才形成变种；否则结果 `recipeVariant=null`（经典配方塔）。
 * - 变种不新增塔 id / 精灵：仍是原配方 `type`，叠加在经典配方塔（含旧固定 T3）之上，新增 1–2 条配方化效果。
 * - 增幅形态（`amplifier`）不在表里，保持经典，不参与变种。
 * - 数值首版，对每个变种用 `balance.mjs --recipe <type> --variant <key>` 扫参。
 */
export const RECIPE_VARIANTS = {
  frostarrow: {
    'volley+frostburst': {
      id: 'volley+frostburst', name: '霜爆连珠',
      desc: '每第 4 次攻击追加 1 支 40% 霜箭，并在主目标 65px 内造成 20% / 1s 减速',
      extraEvery: 4, extraMul: 0.4, burstRadius: 65, burstSlow: 0.2, burstDur: 1,
    },
    'volley+shatter': {
      id: 'volley+shatter', name: '冰棱连射',
      desc: '每第 4 次攻击追加 1 支 40% 冰箭；对已减速 / 冻结目标伤害 +15%',
      extraEvery: 4, extraMul: 0.4, controlledMul: 1.15,
    },
    'pierce+frostburst': {
      id: 'pierce+frostburst', name: '穿甲霜爆',
      desc: '无视 25% 护甲；命中时 12% 几率冻结目标 0.6s，并在其 55px 内造成 18% / 0.8s 减速',
      armorPen: 0.25, freezeChance: 0.12, freezeDur: 0.6, burstRadius: 55, burstSlow: 0.18, burstDur: 0.8,
    },
    'pierce+shatter': {
      id: 'pierce+shatter', name: '碎冰穿甲',
      desc: '无视 35% 护甲；对已减速 / 冻结目标伤害 +25%',
      armorPen: 0.35, controlledMul: 1.25,
    },
  },
  plaguecannon: {
    'cluster+spread': {
      id: 'cluster+spread', name: '集束瘟疫',
      desc: '爆炸分裂 2 个 35% 伤害、55% 半径的次级毒爆；毒达到 3 层后，击杀时向 80px 内 1 个敌人扩散 2 层',
      shards: 2, shardDmg: 0.35, shardRadius: 0.55, shardOffset: 0.9,
      spreadThreshold: 3, spreadRadius: 80, spreadLayers: 2,
    },
    'cluster+corrode': {
      id: 'cluster+corrode', name: '腐蚀集束',
      desc: '爆炸分裂 2 个 30% 伤害、55% 半径的次级毒爆；每层毒使目标护甲 -4%（Boss / 精英减半）',
      shards: 2, shardDmg: 0.3, shardRadius: 0.55, shardOffset: 0.9, corrodePerStack: 0.04,
    },
    'heavy+spread': {
      id: 'heavy+spread', name: '重疫扩散',
      desc: '爆炸范围 +10%，中心区域伤害 +15%；毒达到 3 层后，击杀时向 80px 内 1 个敌人扩散 2 层',
      aoeMul: 1.1, centerMul: 1.15, centerRadius: 0.4, spreadThreshold: 3, spreadRadius: 80, spreadLayers: 2,
    },
    'heavy+corrode': {
      id: 'heavy+corrode', name: '重炮蚀甲',
      desc: '爆炸范围 +15%，中心区域伤害 +18%；每层毒使目标护甲 -5%（Boss / 精英减半）',
      aoeMul: 1.15, centerMul: 1.18, centerRadius: 0.4, corrodePerStack: 0.05,
    },
  },
  siege: {
    'execute+cluster': {
      id: 'execute+cluster', name: '处决集束',
      desc: '对生命低于 25% 的目标伤害 ×1.35；爆炸分裂 2 个 35% 伤害、50% 半径的次级爆炸',
      executeThreshold: 0.25, executeMul: 1.35, shards: 2, shardDmg: 0.35, shardRadius: 0.5, shardOffset: 0.9,
    },
    'execute+heavy': {
      id: 'execute+heavy', name: '处决重炮',
      desc: '对生命低于 25% 的目标伤害 ×1.45；主爆炸中心区域伤害 +15%',
      executeThreshold: 0.25, executeMul: 1.45, centerMul: 1.15, centerRadius: 0.4,
    },
    'mark+cluster': {
      id: 'mark+cluster', name: '标记集束',
      desc: '主目标被标记 3 秒（全队伤害 +6%）；爆炸分裂 2 个 30% 伤害、50% 半径的次级爆炸',
      markDur: 3, markBonus: 0.06, shards: 2, shardDmg: 0.3, shardRadius: 0.5, shardOffset: 0.9,
    },
    'mark+heavy': {
      id: 'mark+heavy', name: '标记重炮',
      desc: '主目标被标记 4 秒（全队伤害 +7%）；爆炸范围 +10%，中心区域伤害 +10%',
      markDur: 4, markBonus: 0.07, aoeMul: 1.1, centerMul: 1.1, centerRadius: 0.4,
    },
  },
  superconductor: {
    'frostburst+chain': {
      id: 'frostburst+chain', name: '连锁霜爆',
      desc: '脉冲后电弧弹射 2 个目标（45% 伤害并瘫痪 0.25s）；被冻结目标死亡或解冻时，对 55px 内敌人造成 25% / 1s 减速',
      chainExtra: 2, chainMul: 0.45, chainStun: 0.25, chainJumpR: 110, burstRadius: 55, burstSlow: 0.25, burstDur: 1,
    },
    'frostburst+overload': {
      id: 'frostburst+overload', name: '过载霜爆',
      desc: '对已减速 / 冻结 / 瘫痪目标伤害 +20%；冻结结束时对 55px 内敌人造成 25% / 1s 减速',
      controlledMul: 1.2, burstRadius: 55, burstSlow: 0.25, burstDur: 1,
    },
    'shatter+chain': {
      id: 'shatter+chain', name: '碎冰链',
      desc: '对已减速 / 冻结 / 瘫痪目标伤害 +25%；脉冲后电弧弹射 2 个目标（40% 伤害并瘫痪 0.25s）',
      controlledMul: 1.25, chainExtra: 2, chainMul: 0.4, chainStun: 0.25, chainJumpR: 110,
    },
    'shatter+overload': {
      id: 'shatter+overload', name: '碎冰超载',
      desc: '对已减速 / 冻结 / 瘫痪目标伤害 +30%；脉冲冻结时间 +0.15s',
      controlledMul: 1.3, freezeBonus: 0.15,
    },
  },
  magtrap: {
    'farpush+chain': {
      id: 'farpush+chain', name: '连锁远送',
      desc: '推回距离 +10%；推回后电弧弹射最多 2 个附近敌人（16 魔法伤害并瘫痪 0.3s）',
      pushMul: 1.1, chainExtra: 2, chainDmg: 16, chainStun: 0.3, chainJumpR: 120,
    },
    'farpush+overload': {
      id: 'farpush+overload', name: '过载远送',
      desc: '推回距离 +12%；若目标在推回前已处于被控状态，瘫痪时间额外 +0.7s',
      pushMul: 1.12, overloadBonusStun: 0.7,
    },
    'recycle+chain': {
      id: 'recycle+chain', name: '回充连锁',
      desc: '充能时间 -12%；推回后电弧弹射最多 2 个附近敌人（14 魔法伤害并瘫痪 0.3s）',
      rechargeMul: 0.88, chainExtra: 2, chainDmg: 14, chainStun: 0.3, chainJumpR: 120,
    },
    'recycle+overload': {
      id: 'recycle+overload', name: '回充过载',
      desc: '充能时间 -15%；被推回的敌人瘫痪时间 +0.45s',
      rechargeMul: 0.85, pushStunBonus: 0.45,
    },
  },
};

/**
 * 塔卡的「工程折扣」（0.21.0）：每抽到一张塔防强化卡，建塔与升级费用 ×0.985。
 *
 * 为什么需要它：0.20.0 的基线里**纯塔防流是最弱的（39.0%）**，而且它的问题和经济流正好相反——
 * 塔卡给的全是**倍率**（伤害 +18% / 攻速 +10% / 射程 +12%），可它只赚到混搭 70% 的金币
 * （2984 对 4284），平均塔等级只有 2.3：**倍率没有本金可乘**。
 * 所以塔卡除了「让塔更强」，还要「让塔更便宜」——9 张塔卡约等于把造价压到 87%。
 *
 * 为什么是折扣而不是直接发钱（两种都实测过，见 CHANGELOG 0.21.0）：
 *   · 发钱（`TOWER_CARD_FUNDS`）对**混搭的加成比塔防还大**（+4.7 对 +4.3）——因为混搭也拿塔卡，
 *     而它本来就不缺钱。折扣是**乘在越拿越多的卡数上**的，所以对「塔卡拿得多的流派」才划算。
 *   · 折扣还顺带把 4 级塔（0.19.0 的金币出口）变得够得着，两个系统自然咬合。
 *
 * 走 `game.applyCardTo()` 统一结算（不写进 16 张卡的 `apply`），所以选卡 / 秘卷 / 赠卡 / `--grant` 一致。
 * ⚠️ 和「廉价建材」卡的 `mods.build.costMul` 是同一个字段，两者相乘。
 */
export const TOWER_CARD_COST_MUL = 0.985;

/** 卡牌「烈焰箭」附加的灼烧 */
export const ARROW_BURN = { dps: 8, dur: 3 };
/** 卡牌「冰霜炮弹」附加的减速 */
export const CANNON_SLOW = { factor: 0.3, dur: 1.5 };
/** 卡牌「剧毒冰刺」：冰塔命中叠 1 层毒 */
export const VENOM_ICE = { dps: 6, dur: 4 };
/** 卡牌「献祭光环」：英雄周围敌人每秒损失最大生命的比例（Boss 减半） */
export const SACRIFICE = { radius: 150, pct: 0.03 };
/** 卡牌「残影步」：移动后攻速加成窗口 */
export const AFTERIMAGE = { dur: 2, rateMul: 2 };
/** 卡牌「猎手」：对精英与 Boss 的伤害加成 */
export const HUNTER_BONUS = 0.3;
/** 卡牌「破甲之刃」：英雄伤害无视的护甲 / 魔抗比例 */
export const ARMOR_PEN = 0.5;
/** 卡牌「连杀奖励」：0.20.0 从 30 提到 70（一笔 30 金在后期等于没有，实测这张卡是死牌） */
export const KILLSTREAK = { window: 5, count: 5, gold: 50 };
/** 卡牌「滚雪球」 */
export const SNOWBALL = { waves: 3, minGold: 500, rate: 0.02 };
/** 卡牌「超载」：辅助塔光环倍率 */
export const OVERLOAD_MUL = 2;

// ───────────────────────── 英雄专属卡（0.12.0） ─────────────────────────
//
// 英雄专属卡（卡上 `heroOnly`）的数值放在这里，`apply` 只往 `mods.hero` 写开关 / 层数，
// 真正的结算在 game.js（cast / heroAttack / updateZones 里读）。
// 这样「卡改了什么」与「机制怎么算」分开，改数值不用碰逻辑。

export const HERO_CARD = {
  /** 游侠「霜矢」：箭雨附带减速 */
  rainSlow: { factor: 0.3, dur: 2 },
  /** 守卫「余震」：震地后留下的减速区域（半径跟随震地半径） */
  quakeCrater: { factor: 0.4, dur: 3 },
  /** 守卫「重锤」：普攻击晕几率与时长 */
  hammerStun: { chance: 0.25, dur: 0.6 },
};

// ───────────────────────── 协同标签 ─────────────────────────
//
// 标签是跨方向的（一张英雄卡可以带「烈焰」，一张塔防卡也可以），
// 这样「凑羁绊」才会逼玩家在三个方向之间做取舍，而不是只堆一个方向。
//
// 计数规则：**按不同的卡牌各算 1 张**，同一张卡叠 3 层只算 1 张。
// 否则「锐利箭矢 ×3」就能白嫖羁绊，羁绊会退化成数值卡的附赠品。
//
// 门槛统一 2 / 3：标准局只有 11 次选卡（10 波 + 1 次精英宝箱），
// 设计文档 §6.3 设想的 3 / 4 在这个体量下几乎不可能凑满，所以下调。
// 2 张是「顺手拿到的小奖励」，3 张是「有意识去凑的构筑」。

export const TAGS = {
  fire: { id: 'fire', name: '烈焰', color: '#D85A30' },
  ice: { id: 'ice', name: '霜冻', color: '#85B7EB' },
  poison: { id: 'poison', name: '剧毒', color: '#639922' },
  speed: { id: 'speed', name: '疾速', color: '#378ADD' },
  wealth: { id: 'wealth', name: '财富', color: '#854F0B' },
  guard: { id: 'guard', name: '守护', color: '#534AB7' },
  /** 第 7 个标签（0.42.0 · §6.3）：锻造卡专属，也是第一个有 4 档门槛的羁绊 */
  forge: { id: 'forge', name: '锻造', color: '#B07AA8' },
};

/** 羁绊效果的数值。apply 函数在 cards.js（那里才有 mods 的语义） */
export const SYNERGY_FX = {
  burnMul: 1.5,
  burnExplode: { dmg: 50, radius: 90 },
  slowBonus: 0.1,
  frostNova: { radius: 90, dur: 1 },
  poisonMul: 1.25,
  poisonStacks: 2,
  atkSpeed: 0.08,
  range: 0.1,
  interestCap: 30,
  interestRate: 0.05,
  heroHp: 0.2,
  heroDmgTaken: 0.75,
};

// ───────────────────────── 怪物 ─────────────────────────
// armor 减免物理伤害；magicResist 减免魔法与毒伤害。
// melee 为贴身时对英雄造成的每秒伤害（飞行怪为 0）。

export const MONSTERS = {
  grunt: {
    id: 'grunt', name: '小兵', hp: 40, speed: 60, bounty: 5, leak: 1, melee: 8, r: 9, color: '#888780',
  },
  runner: {
    id: 'runner', name: '快速兵', hp: 25, speed: 110, bounty: 6, leak: 1, melee: 6, r: 8, color: '#EF9F27',
  },
  armored: {
    id: 'armored', name: '重甲兵', hp: 150, speed: 40, bounty: 12, leak: 1, melee: 14, r: 12, armor: 0.6, color: '#5F5E5A',
  },
  resist: {
    id: 'resist', name: '抗魔兵', hp: 100, speed: 50, bounty: 12, leak: 1, melee: 10, r: 11, magicResist: 0.6, color: '#7F77DD',
  },
  flyer: {
    id: 'flyer', name: '飞行兵', hp: 60, speed: 70, bounty: 10, leak: 1, melee: 0, r: 9, flying: true, color: '#ED93B1',
  },
  healer: {
    id: 'healer', name: '治疗兵', hp: 80, speed: 50, bounty: 15, leak: 1, melee: 6, r: 10, heal: 15, healRadius: 100, color: '#5DCAA5',
  },
  splitter: {
    id: 'splitter', name: '分裂兵', hp: 90, speed: 55, bounty: 10, leak: 1, melee: 10, r: 11, split: 3, color: '#97C459',
  },
  bomber: {
    id: 'bomber', name: '自爆兵', hp: 50, speed: 80, bounty: 12, leak: 1, melee: 0, r: 9, blast: 90, blastStun: 3, color: '#E24B4A',
  },
  /**
   * 精英（0.49.9 从 320 降到 240）：只在第 9 波出现一只。0.49.6 把第 10 波 Boss 砍半后，
   * AI 300 局里第 9 波精英只有 **38% 被击杀 / 61.6% 漏过**，比 Boss（59.2% / 40.8%）还硬；
   * 降到 240 后精英 66.7% 击杀 / 33.0% 漏过；第 10 波 Boss 则回到 0.65 倍生命（击杀 44.4%）。
   */
  elite: {
    id: 'elite', name: '精英', hp: 240, speed: 45, bounty: 100, leak: 3, melee: 25, r: 15, armor: 0.3, regen: 0.01, elite: true, color: '#534AB7',
  },
  /**
   * 虫母召唤出来的幼虫（0.29.0）。
   * 单独一个类型而不是复用 grunt：它要比小兵小、快、几乎不值钱 ——
   * 否则「召唤」会变成一台刷钱机（6 只 × 每 15 秒 × boss 存活 60 秒）。
   */
  spawn: {
    id: 'spawn', name: '幼虫', hp: 9, speed: 34, bounty: 2, leak: 1, melee: 4, r: 6.5, color: '#86A84A',
  },
  /**
   * 骷髅（0.34.0，墓园规则）：被击杀的地面怪复活出来的残兵。
   *
   * 它的数值几乎无用 —— 真正决定强度的是「原怪 40% 的最大生命 + 位置在 85% 处」
   * （见 config 的 `MAP_RULES.graveyard`），出生时会被 `spawnSkeleton` 直接改写血量。
   * 赏金 0：复活怪能拿钱的话，墓园会变成刷钱机而不是防守压力。
   */
  skeleton: {
    id: 'skeleton', name: '骷髅', hp: 30, speed: 46, bounty: 0, leak: 1, melee: 5, r: 8, color: '#E6E0CC',
  },

  // ─────────── 结构向敌人（0.36.0 · §7.4）───────────
  // 判据：每只一个**动词**，针对塔阵结构而不是伤害类型。
  // ⚠️ 它们暂时不进 WAVES（波次编排属于 ③-c 的「考题」），但可以是精英词条里的召唤物 / 测试直接生成。
  /** 吞噬者：路过塔位时吞掉 Lv1–2 的塔（返还 50% 造价），自己获得等量生命 */
  eater: {
    id: 'eater', name: '吞噬者', hp: 120, speed: 55, bounty: 20, leak: 1, melee: 10, r: 12,
    eater: true, color: '#6B4E8E',
  },
  /** 沉默者：每 6 秒让射程内最近的一座塔失效 3 秒 —— 逼你把塔位分散 */
  silencer: {
    id: 'silencer', name: '沉默者', hp: 90, speed: 50, bounty: 18, leak: 1, melee: 8, r: 10,
    silencer: true, color: '#4E6B8E',
  },
  /** 窃贼：漏掉不扣血改扣 40 金币（不够才扣血）；被击杀双倍赏金 —— 优先击杀目标 */
  thief: {
    id: 'thief', name: '窃贼', hp: 80, speed: 90, bounty: 24, leak: 1, melee: 8, r: 9,
    thief: true, color: '#C9A227',
  },
  /** 护盾怪：护盾 = 30% 生命，**只有直接伤害能破盾**（毒 / 灼烧对护盾无效） */
  shielded: {
    id: 'shielded', name: '护盾怪', hp: 110, speed: 48, bounty: 16, leak: 1, melee: 12, r: 12,
    shield: 0.3, color: '#5D8AA8',
  },
  /**
   * 巨盾（0.49.0 · §7.4「反构筑」）：**身后 120px 内的怪免疫远程与 AOE**，必须先杀它。
   * 它自己很肉但走得慢 —— 压力来自「你不打它，后面那串就全打不动」。
   * `pierce` 的塔（狙击 3 级质变 / 攻城炮 P5）能穿透这条规则，这是设计文档点名的解法。
   */
  aegis: {
    id: 'aegis', name: '巨盾', hp: 260, speed: 34, bounty: 26, leak: 2, melee: 16, r: 15,
    aegis: true, color: '#8A8F98',
  },
  /**
   * 集群（0.49.0 · §7.4「反构筑」）：血量 1/4、一次涌 20 只、间隔 0.15 秒。
   * 它不需要任何新机制 —— 它就是一条**编排**，逼你带 AOE（单体叠层的毒塔在这里没用）。
   */
  swarm: {
    id: 'swarm', name: '集群', hp: 12, speed: 72, bounty: 3, leak: 1, melee: 4, r: 8,
    color: '#B07AA8',
  },
  /**
   * 停顿怪（0.49.0 · §7.4「节奏」）：每走 15% 路程停 2 秒（活靶子），
   * 但**停顿时周围 110px 的同伴加速 40%** —— 它是「爆发窗口 + 别让它停在怪堆里」的双面题。
   */
  pauser: {
    id: 'pauser', name: '停顿怪', hp: 150, speed: 46, bounty: 20, leak: 2, melee: 14, r: 13,
    pauser: true, color: '#C99A2E',
  },
  /**
   * 虚空行者的残影（0.37.0 · §7.5 的 P2）：瞬移后留在原地，**吸引塔的火力**。
   * 移动速度 0、不漏怪、无赏金 —— 它只是一个「有血量的假目标」，
   * 血量由 `enterPhase` 按本体的 30% 覆盖（`VOID_DECOY.hpFrac`）。
   */
  void_decoy: {
    id: 'void_decoy', name: '残影', hp: 100, speed: 0, bounty: 0, leak: 0, melee: 0, r: 18,
    color: '#7F77DD',
  },
  // ─────────── 地图专属 Boss（0.39.0 · §7.5）───────────
  // 血量与三只通用 Boss 同档（1400–1700），机制见各自的常量。挂法：MAP_DEFS[x].boss = "<id>"。
  /** 墓园 → 死灵法师：复活尸体 */
  necromancer: {
    id: 'necromancer', name: '死灵法师', hp: 1500, speed: 26, bounty: 520, leak: 10, melee: 40, r: 22,
    // ⚠️ 数字必须与 NECRO 常量一致（常量定义在 MONSTERS 之后，这里不能引用它）
    boss: true, reviveEvery: 14, color: '#6B5B95',
  },
  /** 沼泽 → 沼泽巨兽：免疫毒 + 回血光环 */
  bogbeast: {
    id: 'bogbeast', name: '沼泽巨兽', hp: 1700, speed: 24, bounty: 520, leak: 10, melee: 55, r: 24,
    boss: true, poisonImmune: true, healAura: true, color: '#4F7A3A',
  },
  /** 矿坑 → 钻地巨虫：直接从 30% 处钻出来 */
  burrower: {
    id: 'burrower', name: '钻地巨虫', hp: 1500, speed: 30, bounty: 520, leak: 10, melee: 45, r: 23,
    boss: true, burrow: 0.15, color: '#8A6A3D',
  },
  /** 税关 → 收税官：漏怪加速 + 漏怪双倍扣血 */
  taxman: {
    id: 'taxman', name: '收税官', hp: 1900, speed: 28, bounty: 540, leak: 10, melee: 40, r: 21,
    boss: true, taxman: true, color: '#B08A1E',
  },
  /** 迷雾 → 暗影：没被照明就锁不住 */
  shadow: {
    id: 'shadow', name: '暗影', hp: 1400, speed: 34, bounty: 520, leak: 10, melee: 40, r: 20,
    boss: true, needsLight: true, color: '#3E3A52',
  },
  /** 传送门 → 折跃者：每 8 秒把同伴一起往前传 5% */
  warper: {
    id: 'warper', name: '折跃者', hp: 1450, speed: 30, bounty: 520, leak: 10, melee: 40, r: 22,
    boss: true, warpEvery: 10, color: '#7A5BAE',
  },
  boss: {
    id: 'boss', name: '巨像', hp: 1600, speed: 28, bounty: 500, leak: 10, melee: 60, r: 22, boss: true,
    quakeEvery: 20, quakeDur: 3, quakeRate: 0.5, color: '#A32D2D',
  },
  /**
   * 虫母（0.29.0）：每 15s 召唤 2 只幼虫。
   * ⚠️ 设计文档写的是「6 个小兵」，实测 6 只把通关率打到 17%（幼虫也吃 HP_GROWTH，
   * 第 10 波一只就是 500 血，6 只一轮 = 白送一只 Boss 的血量，还会各漏 1 点基地血）。
   * 2 只 + 低血（9）才落回 63.0%，和巨像 66.0% 同一档 —— 数字化见 CHANGELOG 0.29.0。
   */
  brood: {
    id: 'brood', name: '虫母', hp: 1400, speed: 26, bounty: 520, leak: 10, melee: 45, r: 22, boss: true,
    summonEvery: 15, summonCount: 2, summonType: 'spawn', color: '#547A38',
  },
  /** 虚空行者（0.29.0）：免疫减速 + 每 10s 向前瞬移 15% 路径。塔的「慢慢磨」对它无效 */
  void: {
    id: 'void', name: '虚空行者', hp: 1400, speed: 32, bounty: 520, leak: 10, melee: 45, r: 20, boss: true,
    blinkEvery: 10, blinkPct: 0.15, slowImmune: true, color: '#57479E',
  },
};

/**
 * Boss 轮换顺序（0.29.0）。标准局第 10 波按 `seed` 取一个（换种子 = 换 Boss），
 * 无尽模式第 15 / 20 / 25 … 波按这个顺序循环，所以打得够深就能见到全部三只。
 */
export const BOSS_ORDER = ['boss', 'brood', 'void'];

/**
 * `--boss` 允许的全部 id：3 只通用 + 6 只地图专属（0.39.0）。
 * ⚠️ 这里**直接写字符串**而不是 `[...MAP_BOSSES]`：`MAP_BOSSES` 定义在下面的
 * Boss 阶段化一节（在 MONSTERS 之后），模块求值时还没初始化（TDZ）。
 * selftest 有一条断言保证两边一致。
 */
export const ALL_BOSSES = [
  'boss', 'brood', 'void',
  'necromancer', 'bogbeast', 'burrower', 'taxman', 'shadow', 'warper',
];

/** 怪物近战判定半径 */
export const MELEE_RADIUS = 24;

// ───────────────────────── 两幕结构（0.41.0 · 设计文档 §10.7） ─────────────────────────
//
// 标准局从 10 波变 **20 波两幕**。三个理由（§10.7）：
//   · 融合的回报周期是 4–6 波，10 波只够一代决策；
//   · 英雄等级上限 15 在 10 波里只用得到 10 级，后 5 级是死代码；
//   · 58 张卡的池子 9 次选卡只用 1/6。
//
// **第一幕的曲线 = 旧的 `HP_GROWTH`（0.47.0 从 1.38 调到 1.37，见 CHANGELOG ⑤-c）** —— 它是唯一的平衡基线。
// 第二幕用「幕间台阶 + 幕内 1.09」：直接沿用第一幕的 1.37 到第 20 波是第 1 波的数百倍，谁都打不动。
export const ACTS = [
  {
    id: 1,
    name: '第一幕',
    from: 1,
    to: 10,
    /** 幕内生命增长（= 旧的 HP_GROWTH；0.47.0 从 1.38 调到 1.37） */
    hpGrowth: 1.37,
    /**
     * 第一幕 Boss 的生命折扣（0.49.6 初值 0.5，0.49.9 回调到 0.65）：**单机**第 10 波 Boss 只有 0.65 倍基础生命。
     *
     * 数据：0.49.6 之前 AI 300 局里第 10 波 Boss 只有 **18.5% 被击杀、80% 漏进家**（第 15 / 20 波
     * 68% / 77%），所以初版砍到 0.5；但 0.5 时 Boss 击杀 59.2% 又被用户反馈「削得太狠，反而第 9 波精英更强」。
     * 0.49.9 回调到 **0.65**（44.4% 击杀 / 55.6% 漏过），同时把第 9 波精英生命 320 → 240。
     */
    bossHpMul: 0.65,
    /**
     * 第一幕 Boss 漏进家的伤害折扣（0.49.6）：**单机** 10 → 5。
     * Boss 漏过仍然痛（1/4 基地血），但不至于「一个没打死就掉一半」。
     * 第二幕 Boss 保持 10：那时玩家的资源与容错都够。
     */
    bossLeakMul: 0.5,
  },
  {
    id: 2,
    name: '第二幕',
    from: 11,
    to: 20,
    /** 幕内生命增长：初值 1.22（§10.7 给的区间 1.18–1.26，落地后扫参） */
    hpGrowth: 1.09,
    /**
     * 幕间台阶：第 11 波的生命 = 第 10 波 × 这个倍率。
     * 它同时承担「两幕之间难度跳一下」和「第二幕起点不至于比第一幕终点还软」。
     */
    stepMul: 0.60,
    /** 第二幕赏金 ×1.5（§10.7）：生命涨了，钱必须跟着涨，否则「打不动」= 「买不起」 */
    bountyMul: 1.5,
  },
];

/** 第 n 波属于第几幕（越界夹到最近的一幕） */
export function actOf(n) {
  for (const a of ACTS) if (n >= a.from && n <= a.to) return a;
  return n < ACTS[0].from ? ACTS[0] : ACTS[ACTS.length - 1];
}

/**
 * 幕间整备（§10.7）：第 10 波 Boss 之后、选卡之前给的东西。
 *
 * **只给「经济与上限类」**（用户拍板）：成本低、效果直接，且不额外增加平衡变量。
 * 不给传说卡四选一 / 地图规则选择 / 基地回血。
 */
export const INTERMISSION = {
  /** 塔位上限 +2（8 → 10） */
  slotCapAdd: 2,
  /** 英雄等级上限 +5（15 → 20） */
  heroCapAdd: 5,
  /** 送一个融合核心（§4.6 的 Lv6 材料；①-b 才真正用得上，这里先记着） */
  fusionCores: 1,
  /** 利息上限（第一幕是 ECON.interestCap，第二幕抬到 120） */
  interestCap: 120,
};

/**
 * 第二幕的考题波（0.41.0）：第 11–19 波继续用考题，但**换一条洗牌**（另一段随机流）——
 * 所以第二幕不会重复第一幕的顺序。第 15 波中盘 Boss、第 20 波终局 Boss。
 */
export const ACT2_EXAM_WAVES = { from: 11, to: 19 };
/** 第二幕的两只 Boss 波 */
export const ACT2_BOSS_WAVES = [15, 20];

// ───────────────────────── Boss 阶段化（0.37.0 · 设计文档 §7.5） ─────────────────────────
//
// 每只 Boss 三个阶段，**按剩余生命比例**切换（66% / 33%）。
// 设计意图：不让「一套爆发秒杀」跳过机制 —— 所以转阶段时
//   · **清空所有 debuff**（毒 / 灼烧 / 减速 / 眩晕都归零）
//   · **无敌 1 秒**（`invulnUntil`）
//   · 播放一次阶段演出（`phase` 事件），玩家必须看见「它变了」。
//
// 字段：
//   at[]          两个阈值（从 1 往 0 掉）
//   p2 / p3       该阶段的附加参数（只写和 P1 不同的那几个）
export const BOSS_PHASES = {
  /** 巨像：P2 震地顺带震晕塔，P3 狂暴（更快 + 震地更频繁） */
  boss: {
    at: [0.66, 0.33],
    p2: { towerStunCount: 2, towerStunDur: 8 },
    p3: { speedMul: 1.5, quakeEvery: 12 },
  },
  /** 虫母：P2 一次召 3 只且幼虫带毒，P3 产卵（一次 6 只，但本体停 4 秒 = 破绽窗口） */
  brood: {
    at: [0.66, 0.33],
    p2: { summonCount: 3, larvaPoison: { dps: 6, dur: 3 } },
    p3: { summonCount: 6, pauseDur: 4 },
  },
  /** 虚空行者：P2 瞬移后留残影吸引火力，P3 免疫所有控制 + 瞬移更快 */
  void: {
    at: [0.66, 0.33],
    p2: { decoy: true },
    p3: { blinkEvery: 6, controlImmune: true },
  },
};

/** 转阶段的无敌时长（秒） */
export const PHASE_INVULN = 1;

// ───────────────────────── 地图专属 Boss（0.39.0 · 设计文档 §7.5） ─────────────────────────
//
// 每张带规则的图有自己的 Boss，机制**和那张图的规则一一配对** ——
// 检验的是「这张图的打法你会不会」：墓园逼你后段防守、沼泽废掉毒、矿坑考塔位密度、……
//
// 挂法：`MAP_DEFS[x].boss = '<id>'`（`createMap` 复制到 `map.boss`），
// `Game.bossForWave()` 优先用它；没有 `boss` 的图（标准局 / 联机大图）仍然从 `BOSS_ORDER` 里按 seed 抽。
export const MAP_BOSSES = ['necromancer', 'bogbeast', 'burrower', 'taxman', 'shadow', 'warper'];

/** 死灵法师：每 12 秒复活路径上最近的 3 具尸体（骷髅，40% 血、无赏金） */
export const NECRO = { every: 14, count: 2, hpFrac: 0.35 };

/** 沼泽巨兽：回血光环（周围怪每秒回 2% 最大生命），自己免疫毒 */
export const BOG_AURA = { regen: 0.02, radius: 160 };

/** 钻地巨虫：从地下钻出，直接跳过路径的 30% */
export const BURROW = { skip: 0.15 };

/** 收税官：每漏一只怪自己加速 20%（封顶 2 倍），且漏怪扣双倍血 */
export const TAXMAN = { perLeakSpeed: 0.2, maxSpeedMul: 2, leakMul: 2 };

/** 折跃者：每 8 秒把路径上所有同伴一起往前传 5% */

export const WARPER = { every: 10, pct: 0.03 };

// ───────────────────────── 巨盾 / 停顿怪（0.49.0 · §7.4 的最后两只） ─────────────────────────
//
// §7.4 的敌人表里还剩三只：巨盾（反构筑）、集群（数量考）、停顿怪（节奏）。
// 集群不需要新机制（它就是「一次 20 只、血量 1/4」的编排）；另两只各要一条规则。

/** 巨盾：身后 120px 内的怪**免疫远程与 AOE**（必须先杀它）；`pierce` 的塔（狙击 3 级 / 攻城 P5）能穿透 */
export const AEGIS = { range: 120 };

/** 停顿怪：每走 15% 路程停 2 秒；停顿时周围 110px 的同伴加速 40% */
export const PAUSER = { every: 0.15, dur: 2, auraRadius: 110, auraSpeed: 0.4 };

/** 虚空行者的残影（P2）：有血量、会吸引塔的火力，但**没有赏金、不会漏怪** */
export const VOID_DECOY = {
  /** 血量 = 本体最大生命的这个比例 */
  hpFrac: 0.3,
  /** 存活时长（秒）：不消失的话它会把火力永久吸走 */
  dur: 12,
};

// ───────────────────────── 地图规则（0.34.0 · 设计文档 §10.6） ─────────────────────────
//
// 「换图 = 换打法」：几何只决定节奏，**规则决定这张图逼你出什么塔**。
// 判据（§10.6）是「每条规则必须让至少一种卡或塔从『可选』变成『必需』或『废牌』」。
//
// 三条硬规矩：
//   1. **标准局不加规则** —— 它是唯一的平衡基线（§10.3），规则只挂在其余图上。
//   2. **规则只改 `mods` / 事件，不改地图几何** —— 难度仍然由 `hpMul` 调（几何比倍率陡得多）。
//   3. **规则必须可被改写**（将来的遗物会有「本图规则失效」）—— 所以规则一律落到
//      `players[i].mods` 上或走 `game.hasRule()` 分支，绝不要把判定写死在地图几何里。
//
// 字段：
//   id / name / desc   标识与界面文案（地图卡片、波次预告都要显示）
//   apply(g)           开局时执行一次（改 mods）
//   其余字段           该规则自己的数值（由 game.js 在对应时机读）
export const MAP_RULES = {
  /**
   * 矿坑（0.34.0）：初始 6 个塔位，另外 4 个是岩壁，要花金币开凿。
   *
   * 它把「塔位」从**固定约束**变成**可投资资源**，和融合（§4.6 的「用输出换位子」）
   * 正好是一对：一个花钱买位子、一个用输出腾位子，玩家会自然比较两者的汇率。
   * 挂图：蛇径（只有 8 个塔位，最缺位子的那张图）。
   */
  mine: {
    id: 'mine',
    name: '矿坑',
    /**
     * 文案里**不要写死「4 个」**：每张图能藏几个岩壁由 `rockPerLane` 决定（蛇径只有 2 个），
     * 波次预告会按实际数量生成说明（`hud.js` 的 `ruleText`），这里只留一句通用描述给卡片 tooltip。
     */
    desc: '开局只给一部分塔位，其余岩壁要花金币开凿（越晚越贵）',
    /** 每路保留几个「天然」塔位，其余算岩壁。地图定义里用 `rockPerLane` 覆盖 */
    perLane: 6,
    /** 开凿费用递增（第 1 个 300、第 2 个 450 …）：越晚挖越贵，逼你早点决定 */
    costs: [300, 450, 600, 800],
  },

  /**
   * 税关（0.34.0）：路径中段设卡收费，漏怪扣双倍血。
   *
   * 「每只怪只收一次」是写死的（§10.6）：否则陷阱推回 + 墓园复活会变成无限刷钱机。
   * 挂图：交叉口（路径自交，收费站放在路口最自然）。
   */
  toll: {
    id: 'toll',
    name: '税关',
    desc: '路径中段收费（普通 2 / 精英 20 / Boss 免），漏怪扣双倍血',
    /** 收费点在路径的哪个比例上 */
    at: 0.5,
    normal: 2,
    elite: 20,
    boss: 0,
    /** 漏怪扣血倍率 */
    leakMul: 2,
  },

  /**
   * 沼泽（0.34.0）：减速 / 冻结 / 瘫痪效果减半，毒伤 +50%。
   *
   * 控制流（冰塔 / 电磁 / 霜冻羁绊）在这张图上直接废一半，毒流与爆发变强。
   * **传送陷阱不受影响**（推回 ≠ 减速）→ 它天然是这张图的反制手段。
   */
  swamp: {
    id: 'swamp',
    name: '沼泽',
    desc: '减速 / 冻结 / 瘫痪 ×0.5，毒伤 +50%',
    controlMul: 0.5,
    poisonMul: 1.5,
    apply(g) {
      for (const p of g.players) {
        p.mods.tower.controlMul *= this.controlMul;
        p.mods.tower.poisonDmgMul *= this.poisonMul;
      }
    },
  },

  /**
   * 墓园（0.34.0）：被击杀的地面怪 30% 概率在 85% 处复活成骷髅。
   *
   * 「杀得快反而吃亏」是这张图的核心：后段防守与陷阱推回的价值暴涨。
   * 骷髅的血是原怪的 40%、**没有赏金**（否则它就是刷钱机）。
   */
  graveyard: {
    id: 'graveyard',
    name: '墓园',
    desc: '被击杀的地面怪 30% 在路径 85% 处复活成骷髅（无赏金）',
    chance: 0.3,
    /** 复活位置（路径比例） */
    at: 0.85,
    /** 骷髅血量 = 原怪最大生命的这个比例 */
    hpFrac: 0.4,
    /** 骷髅类型（美术必须有 `m_skeleton`，否则静默不可见） */
    monster: 'skeleton',
  },
  /**
   * 迷雾（0.34.0，②-c）：只有**照明范围内**的地面怪能被塔锁定 —— 英雄周围 200px + 辅助塔光环半径，
   * 飞行怪不受影响。
   *
   * 它把辅助塔从「攻速光环」变成「眼睛」：塔位本身不再决定一切，**站位与照明覆盖**才是。
   * 英雄也会因此变成必需品（没英雄 = 没灯），这是这张图唯一一个能同时打到「塔阵结构」和「站位」的规则。
   * 传送陷阱不受影响（它不需要锁定目标，推范围内所有地面怪）。
   */
  fog: {
    id: 'fog',
    name: '迷雾',
    desc: '只有照明范围内的地面怪可被塔锁定（英雄 200px + 辅助塔光环），飞行怪不受影响',
    /** 英雄的照明半径（px） */
    heroLight: 200,
    /** 被照亮的怪画成正常亮度；没被照亮的压到多暗（渲染层用） */
    darkAlpha: 0.42,
  },

  /**
   * 传送门（0.34.0，②-c）：怪走到路径 40% 处时被瞬移到 65% 处（跳过中间 25%）。
   *
   * 它考的是**塔位分布**：门前门后都得有塔，否则那 25% 就是不设防的真空。狙击塔（超远射程）
   * 与合流位价值上升。**推回不跨门**（`gatePassed` 的怪被陷阱推回时停在 40% 处），
   * 否则「陷阱把怪推回门后」会让这只怪永远卡在两段之间刷拾取。
   */
  portal: {
    id: 'portal',
    name: '传送门',
    desc: '路径 40% 处瞬移到 65%（跳过 25% 路程），推回不跨门',
    from: 0.4,
    to: 0.65,
  },
};

/** 规则在界面上的显示顺序 */
export const MAP_RULE_ORDER = ['mine', 'toll', 'swamp', 'graveyard', 'fog', 'portal'];

// ───────────────────────── 词条 ─────────────────────────
//
// 词条是「挂在怪物身上的额外修正」，与怪物基础类型正交。
// 精英怪会从 ELITE_TRAIT_POOL 里随机挂 ELITE_TRAIT_COUNT 个，
// 让「该出什么塔」在每一局都变成真问题（见设计文档 §7.2）。
//
// 字段：
//   apply(m)  生成怪物时调用，直接改怪物实例

export const TRAITS = {
  bulwark: {
    id: 'bulwark',
    name: '坚甲',
    desc: '护甲 +30%',
    apply: (m) => {
      m.armor = Math.min(0.85, m.armor + 0.3);
    },
  },
  warded: {
    id: 'warded',
    name: '结界',
    desc: '魔抗 +30%',
    apply: (m) => {
      m.magicResist = Math.min(0.85, m.magicResist + 0.3);
    },
  },
  swift: {
    id: 'swift',
    name: '疾行',
    desc: '移动速度 +40%',
    apply: (m) => {
      m.speed *= 1.4;
    },
  },
  regen: {
    id: 'regen',
    name: '再生',
    desc: '每秒回复 2% 最大生命',
    apply: (m) => {
      m.regen = (m.regen || 0) + 0.02;
    },
  },
  frenzy_aura: {
    id: 'frenzy_aura',
    name: '狂暴',
    desc: '周围敌人移速 +20%',
    apply: () => {},
    auraSpeed: 0.2,
    auraRadius: 110,
  },
  control_immune: {
    id: 'control_immune',
    name: '免疫控制',
    desc: '免疫减速、冻结与眩晕',
    apply: (m) => {
      m.controlImmune = true;
    },
  },

  // ─────────── 行为词条（0.36.0 · §7.4）───────────
  //
  // 属性词条（上面 6 个）只改数值，玩家永远只需要「穿甲和魔法都带一点」；
  // **行为词条才让「该出什么塔」每局不同** —— 它们改的是「这只怪在场时会发生什么」。
  // 实现全部落在怪物实例的字段上，结算在 game.js 的对应时机读（见各条注释）。
  summon: {
    id: 'summon',
    name: '召唤',
    desc: '每 10 秒召唤 2 只幼虫',
    apply: (m) => {
      // 计时器在 updateMonsters 里，幼虫走常规 spawnMonster（所以吃所有倍率）
      m.summonEvery = 10;
      m.summonCount = 2;
      m.summonType = 'spawn';
    },
  },
  hidden: {
    id: 'hidden',
    name: '隐匿',
    desc: '只被射程 ≤160 的塔或英雄命中',
    apply: (m) => {
      m.hidden = true;
    },
  },
  inherit: {
    id: 'inherit',
    name: '传承',
    desc: '死亡时把 50% 生命传给最近的同伴',
    apply: (m) => {
      m.inherit = 0.5;
    },
  },
  reflect: {
    id: 'reflect',
    name: '反射',
    desc: '单次受伤超过 5% 最大生命时，让最近的塔攻速 −50%（3 秒）',
    apply: (m) => {
      m.reflect = true;
    },
  },
  greedy: {
    id: 'greedy',
    name: '贪婪',
    desc: '死亡时偷走 30 金币',
    apply: (m) => {
      m.stealGold = 30;
    },
  },
  shield_in: {
    id: 'shield_in',
    name: '入盾',
    desc: '进入射程时获得一次 20% 生命的护盾',
    apply: (m) => {
      m.shieldOnSight = 0.2;
    },
  },
};

/**
 * 精英怪可挂的词条池（0.36.0：6 个属性 + 6 个行为，混抽）。
 * 行为词条进池之后，第 9 波的精英会随机带上「召唤 / 隐匿 / 传承 / 反射 / 贪婪 / 入盾」——
 * 这是玩家**不等到 ③-c 的考题波**也能见到新机制的渠道。
 */
export const ELITE_TRAIT_POOL = [
  'bulwark', 'warded', 'swift', 'regen', 'frenzy_aura', 'control_immune',
  'summon', 'hidden', 'inherit', 'reflect', 'greedy', 'shield_in',
];
/** 每只精英挂几个词条 */
export const ELITE_TRAIT_COUNT = 2;

// ───────────────────────── 波次考题（0.38.0 · 设计文档 §7.6） ─────────────────────────
//
// 固定波次表 = 可以背板。考题化之后：**每波有一个标签，标签决定这波考什么**，
// 而标签本身是「种子 + 波次」派生的独立随机流（一次洗牌），所以每局顺序不同、但同一局可复现。
//
// 三条保护规则（§7.6 的「必须同时落地的保护措施」）：
//   1. **等效生命预算归一**：每个考题的模板按 `EXAM_HP_BUDGET` 缩放单只血量（`hpScale`），
//      让「一波的总生命」与原来的固定波次表相当 —— 否则随机化会把难度一起随机掉。
//   2. **独立随机流 + 按波缓存**：预告与实际出怪必须一致，看一眼预告不能扰动主 rng。
//   3. **6 个标签全用一遍、不重复**（洗牌而不是抽签）：防止「抽到一串简单题」。
//
// 字段：
//   name / tip   界面文案（波次预告必须写「本波考什么」）
//   groups       这一波的编排模板（count / interval / delay / traits）
//   aiOrder      balance.mjs 的 AI 该优先建的塔（**测量工具必须读考题**，否则测出来的是假难度）
export const EXAMS = {
  armor: {
    id: 'armor',
    name: '护甲考',
    tip: '重甲多：穿甲 / 魔法 / 毒 更有效，纯物理箭塔会被吃掉',
    groups: [
      { type: 'armored', count: 8, interval: 1.4, delay: 0 },
      { type: 'resist', count: 3, interval: 2.2, delay: 5 },
    ],
    aiOrder: ['poison', 'sniper'],
    hpCoef: 2.24,
  },
  air: {
    id: 'air',
    name: '对空考',
    tip: '飞行多：只有可对空的塔打得到（炮塔 / 毒塔 / 陷阱无效）',
    groups: [
      { type: 'flyer', count: 8, interval: 1.0, delay: 0 },
      { type: 'runner', count: 5, interval: 0.7, delay: 6 },
    ],
    aiOrder: ['arrow'],
    hpCoef: 1.33,
  },
  swarm: {
    id: 'swarm',
    name: '数量考',
    tip: '一次涌上一大群：单体塔会被淹，AOE / 炮塔是解',
    groups: [
      { type: 'grunt', count: 24, interval: 0.32, delay: 0 },
      /** 集群（0.49.0）：数量考 —— 一次 20 只、血量 1/4，逼你带 AOE */
      { type: 'swarm', count: 20, interval: 0.15, delay: 3 },
    ],
    aiOrder: ['cannon'],
    hpCoef: 3.60,
  },
  control: {
    id: 'control',
    name: '控制考',
    tip: '疾行快兵：没有减速 / 眩晕就会被一路冲到底',
    groups: [
      { type: 'runner', count: 12, interval: 0.55, delay: 0 },
      /** 停顿怪（0.49.0）：节奏考 —— 它停在怪堆里会给同伴加速 */
      { type: 'pauser', count: 2, interval: 3.0, delay: 4 },
    ],
    aiOrder: ['ice'],
    hpCoef: 2.40,
  },
  structure: {
    id: 'structure',
    name: '结构考',
    tip: '吞噬者与沉默者：塔位要分散、还要有优先击杀的手段',
    groups: [
      { type: 'armored', count: 4, interval: 1.8, delay: 0 },
      { type: 'silencer', count: 2, interval: 3.0, delay: 4 },
      /** 巨盾（0.49.0）：结构考 —— 不先杀它，它后面那串免疫远程 */
      { type: 'aegis', count: 2, interval: 3.0, delay: 6 },
      { type: 'eater', count: 1, interval: 0, delay: 9 },
    ],
    aiOrder: ['sniper', 'arrow'],
    hpCoef: 2.15,
  },
  econ: {
    id: 'econ',
    name: '经济考',
    tip: '窃贼：漏掉不扣血改偷钱，优先击杀才是省钱',
    groups: [
      { type: 'thief', count: 2, interval: 2.4, delay: 0 },
      { type: 'grunt', count: 10, interval: 0.9, delay: 4 },
    ],
    aiOrder: ['arrow', 'sniper'],
    hpCoef: 1.84,
  },
};

/** 考题的洗牌顺序（一局 6 波，每个标签各一次） */
export const EXAM_ORDER = ['armor', 'air', 'swarm', 'control', 'structure', 'econ'];

/**
 * 考题的出怪数量倍率（0.38.0 实测逼出来的）。
 *
 * **归一生命 ≠ 归一难度**：把「一波的总生命」对齐之后，考题波里的怪往往**更少**
 * （模板只有 7–24 只，原波次平均 20 只），于是**赏金也少了 33%** ——
 * 玩家在第 3–8 波发育不良，最后照样死在精英波 / Boss 波（实测混抽只有 **22%**）。
 * 所以数量要单独抬 1.5 倍，再用 `hpScale` 把生命压回去：
 * **数量决定收入与节奏，血量决定危险**，两者必须分开调。
 */
export const EXAM_COUNT_MUL = 1.5;

/**
 * 每个考题波的**通用骨架**（0.38.0 实测逼出来的第二条）。
 *
 * 第一版是「纯考题」：护甲波里只有重甲 + 小兵，对空波里只有飞行 —— 结果
 * **混抽通关率 22%**（固定波次表是 63.7%）。原因不是血量，是**特化**：
 * 固定波次表每一波都是混合怪，玩家的通用 8 塔阵总能覆盖一部分；纯考题波则是
 * 「撞上弱项就近乎全灭」，而且**两波**（撞两次）就输。
 *
 * 所以改成「通用骨架 + 考题主料」：每一波都有几只小兵 / 快速兵垫底（收入与节奏），
 * 考题的那一类占大头（这才是它考的东西）。这也是「考题」本来的意思 ——
 * 不是只有一道题，而是这道题占了 60%。
 */
export const EXAM_SKELETON = [
  { type: 'grunt', count: 6, interval: 0.9, delay: 0 },
  { type: 'runner', count: 3, interval: 0.7, delay: 5 },
];

/**
 * 考题只出现在这几波：**第 1–2 波固定基础**（给玩家发育），第 9 波精英、第 10 波 Boss 不动。
 * ⚠️ 区间长度必须等于 `EXAM_ORDER.length`，否则「每个标签各一次」不成立（selftest 有断言）。
 */
export const EXAM_WAVES = { from: 3, to: 8 };

/**
 * 「隐匿」词条（0.36.0）：只有射程 ≤ 这个值的塔能锁定它。
 * 设计意图：狙击塔（射程 280）打不到，逼你留一座近程塔或让英雄去点。
 */
export const HIDDEN_MAX_RANGE = 160;

/** 护盾机制（0.36.0）：护盾先吃伤害，**毒 / 灼烧打不动护盾** */
export const SHIELD = {
  /** 护盾怪从出生起就有 30% 最大生命的护盾 */
  monsterFrac: 0.3,
  /** 破盾时额外扣的「溢出伤害」比例：溢出不进血量（否则远程一发就能连盾带血秒） */
  overflowMul: 0.5,
};

/**
 * 结构向敌人（0.36.0 · §7.4）：每只一个动词，专门针对**塔阵结构**而不是伤害类型。
 *
 * 它们**暂时不进 WAVES**（§7.4 的 ③-a 只做怪与机制，波次编排是 ③-c）——
 * 可以用 `tools/map-preview.html?mon=eater,...` 或 selftest 直接生成来看行为。
 */
export const EATER = {
  /**
   * 吞塔的判定半径（怪物中心到塔位中心的距离）。
   * 必须**明显大于「塔位到路径的距离」**（geometric rule 要求 >40，实测 55–90）：
   * 34 的时候怪走在路上永远够不到塔，这条规则等于没实现（0.36.0 第一次自检就是这么红的）。
   */
  radius: 78,
  /**
   * 两次吞塔之间的最小间隔（秒）+ 每只最多吞几座。
   *
   * ⚠️ 0.36.0 的教训：第一版是「冷却 1.2 秒、不限次数」，结果一只吞噬者能在一次穿图中
   * 把 AI 的塔吃掉一半 —— balanced 66.0% → **21.3%**。**「路过就吞」必须加次数上限**，
   * 否则它不是压力，是把玩家这局的塔阵一笔勾销。
   */
  cooldown: 6,
  maxTowers: 1,
  /** 只吞 1–2 级的塔（避免高阶塔被秒的挫败感） */
  maxLevel: 2,
  /** 返还给玩家的造价比例 */
  refund: 0.6,
};
export const SILENCER = {
  every: 6,
  range: 160,
  /** 沉默时长（秒）：塔在这段时间里完全不开火 */
  dur: 3,
};
export const THIEF = {
  /** 漏掉时偷多少金币（不够才扣血） */
  steal: 40,
};

// ───────────────────────── 波次 ─────────────────────────

/**
 * 每波怪物生命倍率 = HP_GROWTH^(wave-1)
 * 平衡点由 tools/balance.mjs 扫参确定，见 docs/CHANGELOG.md 的「平衡扫描」记录。
 * 这条曲线很陡：1.36 时各策略 86%–99%，1.40 时降到 0%–49%，所以改动务必重跑模拟器。
 */
export const HP_GROWTH = 1.37;

/**
 * 10 波（第 1 章）：8 波普通 + 1 波精英 + 1 波 Boss。
 * 每组：type 怪物类型，count 数量，interval 间隔秒，delay 起始延迟秒。
 */
export const WAVES = [
  /* 1 */ [{ type: 'grunt', count: 8, interval: 1.0, delay: 0 }],
  /* 2 */ [
    { type: 'grunt', count: 10, interval: 0.9, delay: 0 },
    { type: 'runner', count: 4, interval: 0.7, delay: 6 },
  ],
  /* 3 */ [
    { type: 'grunt', count: 8, interval: 0.9, delay: 0 },
    { type: 'armored', count: 3, interval: 2.0, delay: 4 },
  ],
  /* 4 */ [
    { type: 'runner', count: 10, interval: 0.7, delay: 0 },
    { type: 'flyer', count: 5, interval: 1.2, delay: 5 },
  ],
  /* 5 */ [
    { type: 'grunt', count: 12, interval: 0.8, delay: 0 },
    { type: 'armored', count: 4, interval: 1.8, delay: 3 },
    { type: 'resist', count: 3, interval: 1.5, delay: 9 },
  ],
  /* 6 */ [
    { type: 'flyer', count: 8, interval: 1.0, delay: 0 },
    { type: 'healer', count: 3, interval: 2.5, delay: 3 },
    { type: 'grunt', count: 10, interval: 0.8, delay: 6 },
    /**
     * 0.36.0：结构向敌人**临时挂载**在这里（§7.4 的 ③-c「考题波次」会重写整张表）。
     * 目的只是让玩家先见到它们；数量刻意压得很低（一局 1 只吞噬者 / 2 只沉默者 / 2 只窃贼 / 2 只护盾怪），
     * 因为「塔被吃掉」这种事件一旦多了，挫败感不是线性的。
     */
    { type: 'shielded', count: 2, interval: 2.0, delay: 11 },
  ],
  /* 7 */ [
    { type: 'splitter', count: 6, interval: 1.6, delay: 0 },
    { type: 'armored', count: 5, interval: 1.8, delay: 4 },
    { type: 'runner', count: 6, interval: 0.6, delay: 10 },
    { type: 'eater', count: 1, interval: 0, delay: 12 },
  ],
  /* 8 */ [
    { type: 'bomber', count: 6, interval: 1.4, delay: 0 },
    { type: 'resist', count: 5, interval: 1.5, delay: 3 },
    { type: 'flyer', count: 6, interval: 1.0, delay: 8 },
  ],
  /* 9 精英波 */ [
    { type: 'armored', count: 6, interval: 1.6, delay: 0 },
    { type: 'healer', count: 2, interval: 3.0, delay: 4 },
    { type: 'elite', count: 1, interval: 0, delay: 6 },
  ],
  /* 10 Boss */ [
    { type: 'grunt', count: 12, interval: 1.0, delay: 0 },
    { type: 'boss', count: 1, interval: 0, delay: 8 },
    { type: 'runner', count: 6, interval: 0.8, delay: 14 },
  ],
];

// ───────────────────────── 稀有度 ─────────────────────────

export const RARITY = {
  common: { id: 'common', name: '普通', w: 60, color: '#5F5E5A' },
  rare: { id: 'rare', name: '稀有', w: 28, color: '#185FA5' },
  epic: { id: 'epic', name: '史诗', w: 10, color: '#534AB7' },
  legend: { id: 'legend', name: '传说', w: 2, color: '#854F0B' },
};

// ───────────────────────── 模式 ─────────────────────────
//
// standard 是**唯一平衡基线**：tools/balance.mjs 的所有数据都来自它，
// 无尽 / Plus 只在标准局数值上做倍率，不单独调卡（见设计文档 §13.1）。
//
// endless 已启用（0.16.0）：10 波之后由 `game.waveGroups()` 程序化续写，每 5 波一个 Boss，
// 怪物生命继续吃 `HP_GROWTH`，**数值不做额外慷慨**。它是「build 极限测试」，不是爽局。
// plus 仍然 enabled: false（Plus 地图没设计，见设计文档 §10.4）。
//
// 字段：
//   map           MAP_DEFS 的 key（见 src/sim/map.js）
//   waveCount     总波数；null = 用 WAVES.length
//   endless       无尽模式（10 波后继续，永不胜利）
//   draftChoices  每次选卡给几张
//   rerolls       每局重随次数
//   monsterHpMul  怪物总生命倍率
//   rarityBoost   各稀有度抽卡权重倍率
//   econ          覆盖 ECON 的字段；waveMul 是「每波结算奖励」的额外倍率

export const MODES = {
  standard: {
    id: 'standard',
    name: '标准局',
    blurb: '20 波两幕，守住就算通关',
    enabled: true,
    map: 'standard',
    waveCount: 20,
    endless: false,
    draftChoices: 3,
    rerolls: ECON.rerollsPerRun,
    monsterHpMul: 1,
    rarityBoost: { common: 1, rare: 1, epic: 1, legend: 1 },
    econ: {},
  },

  endless: {
    id: 'endless',
    name: '无尽',
    blurb: '10 波之后继续，看你能撑到第几波',
    enabled: true,
    map: 'standard',
    waveCount: null,
    endless: true,
    /** 无尽模式每几波补一个 Boss（设计文档 §10.4） */
    bossEvery: 5,
    draftChoices: 3,
    rerolls: ECON.rerollsPerRun,
    monsterHpMul: 1,
    rarityBoost: { common: 1, rare: 1, epic: 1, legend: 1 },
    econ: {},
  },

  plus: {
    id: 'plus',
    name: 'Plus',
    blurb: '两路出怪、中间一个家 + 4 选 1',
    enabled: true,
    /**
     * 地图：**模式专用**（0.22.0 第二版）。`MAP_DEFS.plus` 是「两路出怪、中间一个家」的
     * 960×1080 地图：两个出生门、上下两路各 1995px、合流到**唯一**一座中央城堡。
     *
     * ⚠️ 第一版直接复用了联机的 `coopMapDef(2)`，那是「两个人各守一路」的形状——
     * 画出来是**两个门 + 两个家**，单机一个人守两路时看起来就是错的（用户一眼就看出来了）。
     * 现在路数由地图决定（`laneCount = map.lanes.length`），所以这里必须指向一张真正的多路图。
     *
     * 为什么不是设计文档 §10.4 原写的 1440×810 + 2–3 路按权重分流：
     * 那需要新几何 + 新出怪编排 + 新平衡基线，而玩法差别很小。现在只在标准局几何的基础上
     * 把「出口」从右边缘折回中心，玩家认识的路还是那条路，变的是**家在哪**。
     */
    map: 'plus',
    /** 单机多路的入口：路数由地图决定，这里只是给界面 / 断言一个显式声明 */
    lanes: 2,
    waveCount: null,
    endless: false,
    /** 「爽」的地方：4 选 1 + 4 次重随 + 稀有度上浮 */
    draftChoices: 4,
    rerolls: 4,
    monsterHpMul: 0.88,
    rarityBoost: { common: 1, rare: 1.5, epic: 1.5, legend: 1.5 },
    econ: { startGold: 450, waveMul: 1.3, interestCap: 120, baseSlotCap: 16 },
  },
};

/** 已启用的模式，界面按这个顺序列 */
export const MODE_ORDER = Object.values(MODES)
  .filter((m) => m.enabled)
  .map((m) => m.id);

// ───────────────────────── 局外成长（阶段四，0.10.0） ─────────────────────────
//
// 设计依据见设计文档 §9。**这一版只做「星尘 + 两类永久解锁」**：
//   · 星尘：每局结算按「存活波数 / 击杀 / 无伤波次 / 是否通关」发放
//   · 起始金币 +20 × 5 级、重随次数 +1 × 3 级
//
// 为什么先做这两项：设计文档 §9 的五个解锁项里，
// 「新卡进牌库」要先给卡池分「初始 / 可解锁」（会改变抽卡池 = 改变平衡基线），
// 「新英雄」需要先有多英雄，「新地图」需要先有多地图 —— 都不适合放在这一版。
// 起始金币与重随次数是**只加不删**的线性增益，对既有平衡的影响可控（有断言 + 有扫参）。
//
// ⚠️ 局外成长**只在单机生效**：联机时服务器不持有玩家存档，
//    而共享金币池下「起始金币 +20」会变成全队 +20×N。联机只发星尘（按贡献占比），不带加成。
//    等以后有账号 / 服务器存档再做联机加成，见 HANDOFF §8「已知问题」。

export const META = {
  /**
   * 星尘结算公式（每局）：
   *   base + perWave × 到达波次 + perKill × 击杀 + perNoLeakWave × 无伤波次
   *   + (通关 ? winBonus : 0) + (无尽 && 波次 > 10 ? endlessPerWave × (波次 − 10) : 0)
   * 一次正常通关约 140 点，打到第 6 波失败约 45 点。
   *
   * 为什么给无尽模式单独一条「超出 10 波」的奖励（0.16.0）：无尽没有 winBonus，
   * 而它又必然比标准局打得久。不补的话「撑到 15 波」拿到的星尘反而比「标准局通关」少，
   * 等于告诉玩家「别玩无尽」。这条奖励让「越深越多」成立，同时不鼓励速死重开。
   */
  stardust: {
    base: 10,
    perWave: 3,
    perKill: 0.15,
    perNoLeakWave: 2,
    winBonus: 60,
    /** 无尽模式：超过第 10 波的每一波额外给这么多（约第 18 波追平标准局通关） */
    endlessPerWave: 5,
  },

  /**
   * 可解锁项。`prices` 是逐级价格，等级 = 已买次数（0 起）。
   * `apply` 在 Game 构造时通过 metaBonuses() 折成扁平加成，不改每局的 mods。
   */
  unlocks: {
    startGold: {
      id: 'startGold',
      name: '起始金币',
      desc: '每局开局多 20 金币',
      prices: [100, 150, 200, 250, 300],
      step: 20,
      /** 界面上怎么显示当前总值 */
      fmt: (lv) => `+${lv * 20} 金币`,
    },
    rerolls: {
      id: 'rerolls',
      name: '重随次数',
      desc: '每局多 1 次选卡重随',
      prices: [300, 450, 600],
      step: 1,
      fmt: (lv) => `+${lv} 次`,
    },
  },
};

/** 解锁项的显示顺序（界面用） */
export const META_ORDER = Object.keys(META.unlocks);

/** 存档格式版本：以后加字段 / 改公式时用它做迁移 */
export const PROFILE_VERSION = 1;

// ───────────────────────── 联机（阶段三） ─────────────────────────
//
// 联机不是「第四个模式」，而是标准局规则 + N 名玩家，**共用一张地图**（0.31.0 起）。
// 规则依据见设计文档 §8：
//   · 金币共享一个池子；**塔位也是共享的**（谁都能在任何空塔位建塔，先到先得）
//   · 英雄卡 → 个人；塔卡 → 只强化塔主的塔；资源卡 → 全队池子
//   · 共享池随**人数**放大：起始金币 / 每波结算 / 利息上限 ×N（每人一份资源）
//   · 基地血量 ×**路数**（每条路一份容错）
//   · 每条路都出完整一波（怪物总量 = 路数 × 单机）
//   · 资源卡数值**不缩放**：池子已经 ×N，同样的绝对值相对效果自然就是 1/N，
//     再 ÷N 会变成 1/N²（0.7.0 实测：2 人局人均收入少 21%，4 人局少 30%）
//
// ⚠️ 改这里的任何数值都必须重跑 tools/balance.mjs --coop <N>（默认是「人数 = 路数」的大图）。
//
// 0.31.0 的模型变化：以前「人数 = 路数」是硬规则，现在**人数和路数解耦**——
// 2 个人可以一起守一张单路图（标准局），也可以分开守一张两路大图。
// 所以难度不再只由人数决定，而由「每人分到多少条路」决定（见下面的 hpBase / hpExp）。

export const COOP = {
  /** 最大玩家数（地图路数另算，0.31.0 起两者解耦） */
  maxPlayers: 4,

  /**
   * 联机怪物生命倍率：按 `ratio = 玩家数 / 路数` 查表，线性插值。
   *
   * 为什么不是公式：这游戏的难度开关极陡（HP_GROWTH 1.36 → 86%、1.40 → 0%），
   * 而且队伍强度对人数是**超线性**的（每多一个人就多一套卡 + 一个英雄，但塔位是共享的），
   * 一条平滑指数曲线拟合不了实测：同一个指数下 2 人 76% / 3 人 45.5% / 4 人 76%。
   * 所以老老实实按「每人分到几条路」查表，测出来几个点就是几个点。
   *
   * ⚠️ 0.49.2 重扫（v2.1 的 20 波两幕 / 考题系数 / Boss 阶段化之后旧表全崩：
   *    2 人守 1 路 40.0% / 3 人守 1 路 23.3% / 4 人守 1 路 8.0%）：
   *    1.88 → **1.55**（2 人守 1 路 58.0–61.3%）
   *    2.52 → **1.80**（3 人守 1 路 55.8%）
   *    3.50 → **2.00**（4 人守 1 路 56.7%）
   * 扫参用 `balance.mjs --coop N --map standard --hpmul <值>`（见 CHANGELOG 0.49.2）。
   * ratio ≤ 1（人 <= 路）一律 1：几何难度已经写在地图的 hpMul 里，不该再叠。
   */
  hpByRatio: { 1: 1, 2: 1.55, 3: 1.8, 4: 2 },

  /** 掉线超过 offlineGrace 秒后、且**所有玩家都掉线**时，怪物生命 ×offlineHpMul（设计文档 §8.4） */
  offlineGrace: 60,
  offlineHpMul: 0.5,

  /** 联机选卡窗口（秒）。单机选卡不计时，联机超时自动选第一张（设计文档 §8.3 ③） */
  draftTime: 20,

  /**
   * 星尘按贡献分配的权重（设计文档 §13.2 待定项 3）。
   * score = damage×w.damage + kills×w.kills + goldSpent×w.goldSpent + leaks×w.leaks
   * 结算时按 score 占比分配星尘。leaks 为负：自己那路漏怪要扣分。
   */
  contrib: { damage: 0.001, kills: 2, goldSpent: 0.01, leaks: -5 },
};

/** 每名玩家的英雄配色（渲染层用）。索引 = 玩家 id。 */
export const PLAYER_COLORS = ['#D85A30', '#378ADD', '#639922', '#854F0B'];

// ───────────────────────── 商店（阶段四） ─────────────────────────
//
// 设计文档 §6.4 原写「黑市：解锁商店」。实现时**改成了「商店常驻 + 黑市升级货架」**，
// 两个理由：
//   1. 黑市是稀有卡。10 波只有 11 次选卡，抽不到它就等于整局没有商店——
//      一个这么大的系统只有不到一半的对局能见到，不值得做。
//   2. 「打折卡」是普通卡。如果商店要黑市才开，打折卡单独出现时就是一张死牌。
//
// 现在的规则：
//   · 每个**备战阶段**刷新一次货架，基础 3 格；只有备战阶段能买
//   · 「黑市」→ 4 格，并让进阶商品（残页 / 护符）进入商品池
//   · 「打折卡」→ 自己买的价格 ×0.75（只影响自己，不影响队友）
//   · 货架是**全队共享**的（金币都是共享池，没必要每人一套货架）；
//     每格本波限购 1 件，带 runLimit 的商品还按**买家**计每局次数
//
// 经济定位：商店是金币的**第三个出口**（另两个是建塔 / 攒利息吃复利）。
// 定价原则是「一件商品 ≈ 同等金币的塔」，所以买与不买是等价选择，不会变成无脑最优。
// ⚠️ 改商品价格或效果必须重跑 tools/balance.mjs（AI 会逛商店），
//    与 HP_GROWTH / COOP.hpMul 属于同一类「看数字不看感觉」的数值。

export const SHOP = {
  /** 基础货架格数 */
  baseSlots: 3,
  /** 「黑市」之后的货架格数 */
  premiumSlots: 4,
  /** 「打折卡」的价格乘数 */
  discountMul: 0.75,

  // ── 可重复购买的商品会通胀（0.19.0）：金币的第四个出口 ──
  //
  // 为什么需要它：0.18.0 的审计发现「纯经济流」永远是六个策略里最弱的（27.3%，对照混搭 55.7）。
  // 根因不是经济卡太弱，而是**金币没有晚期出口**——塔位 8、等级 3 堆满之后，
  // 多出来的金币买不到任何战力，而经济卡的全部价值就是「更多金币」。
  //
  // 三条规则一起做才有用（少一条都不成立）：
  //   · `alwaysItems: ['scroll_any']`：**常备**一张「重铸秘卷」（随机 1 张任意方向的卡），
  //     它不参与随机上架，永远在货架最后一行。没有这一条，出口就是「看运气」——
  //     实测 econ 一局只买得到 1–2 件，因为想要的东西不常上架。
  //   · `rampPerBuy`：同一件商品每买一次，下一次贵 50%（260 → 390 → 585 → 878 …）。
  //     固定价会让「有钱就买 20 张」变成唯一解；递增把「再买一张值不值」变成真实决策。
  //   · 三种方向秘卷 + 两种符文改成不限次数（`runLimit: 0`）：
  //     秘卷给**随机**的卡（可能开出塔卡 / 英雄卡 = 经济流最缺的乘区），
  //     符文给**确定**的乘区（全塔伤害 / 攻速 +8%），不可被运气坑。
  rampPerBuy: 0.5,
  /** 常备货（不参与随机上架，固定出现在货架最后）：金币的最终出口 */
  alwaysItems: ['scroll_any'],
};

/**
 * 商品池。
 *
 * 字段：
 *   id        唯一标识（存档 / 快照 / 每局限购都按它记）
 *   name      显示名
 *   kind      商品类型：scroll 随机卡 | gear 永久装备 | slot 塔位 | reroll 重随 | relic 进阶
 *   dir       仅 scroll 用：这个卷轴给哪个方向的卡
 *   rarities  仅 relic 用：只从这些稀有度里抽
 *   effect    结算方式，见 game.js 的 applyShopItem()
 *   price     基准价（打折卡再乘 discountMul）
 *   premium   是否需要「黑市」
 *   runLimit  每局每个玩家最多买几次（0 = 不限）
 *   w         出现在货架上的权重
 *   icon/color 界面图标（src/render/art.js 的精灵 key）
 */
export const SHOP_ITEMS = {
  scroll_hero: {
    id: 'scroll_hero',
    name: '英雄秘卷',
    kind: 'scroll',
    dir: 'hero',
    effect: 'card',
    price: 240,
    premium: false,
    runLimit: 0,
    w: 10,
    icon: 'i_scroll',
    color: '#D85A30',
    desc: '随机获得 1 张英雄强化，立即生效',
  },
  scroll_tower: {
    id: 'scroll_tower',
    name: '塔防秘卷',
    kind: 'scroll',
    dir: 'tower',
    effect: 'card',
    price: 240,
    premium: false,
    runLimit: 0,
    w: 10,
    icon: 'i_scroll',
    color: '#378ADD',
    desc: '随机获得 1 张塔防强化，立即生效',
  },
  scroll_econ: {
    id: 'scroll_econ',
    name: '财富秘卷',
    kind: 'scroll',
    dir: 'econ',
    effect: 'card',
    price: 200,
    premium: false,
    runLimit: 0,
    w: 10,
    icon: 'i_scroll',
    color: '#854F0B',
    desc: '随机获得 1 张资源强化，立即生效',
  },
  /**
   * 重铸秘卷（0.19.0）：**常备商品**，永远在货架最后一行，不参与随机上架。
   *
   * 它是「金币的最终出口」：任意方向随机 1 张卡，价格随购买次数递增（`SHOP.rampPerBuy`）。
   * 为什么方向随机（而不是让玩家挑）：挑方向等于给经济流一个自选乘区，
   * 那会让「攒钱 → 挑塔卡」变成无脑最优；随机则保留肉鸽的运气成分，
   * 但至少保证「有钱永远有东西可买」。
   */
  scroll_any: {
    id: 'scroll_any',
    name: '重铸秘卷',
    kind: 'scroll',
    dir: null,
    effect: 'card',
    price: 260,
    premium: false,
    runLimit: 0,
    w: 0,
    icon: 'i_scroll',
    color: '#534AB7',
    desc: '随机获得 1 张任意方向的强化；常备商品，越买越贵',
  },
  gear_power: {
    id: 'gear_power',
    name: '锋刃符文',
    kind: 'gear',
    effect: 'gear',
    field: 'dmgMul',
    mul: 1.08,
    price: 180,
    premium: false,
    /**
     * 0.19.0：每局限购 1 → **不限次数**（价格随购买次数递增，见 SHOP.rampKinds）。
     * 原因同秘卷：金币需要一个「能反复买、每次都有用」的出口，
     * 而「所有塔伤害 +8%」正好是经济流最缺的**乘区**（它买不到塔卡，但买得到这个）。
     */
    runLimit: 0,
    w: 8,
    icon: 'i_gear',
    color: '#A32D2D',
    desc: '所有塔伤害 +8%（永久，不占塔位；可重复购买，越买越贵）',
  },
  gear_speed: {
    id: 'gear_speed',
    name: '疾风齿轮',
    kind: 'gear',
    effect: 'gear',
    field: 'atkSpeedMul',
    mul: 1.08,
    price: 170,
    premium: false,
    /** 同「锋刃符文」：不限次数 + 价格递增（0.19.0） */
    runLimit: 0,
    w: 8,
    icon: 'i_gear',
    color: '#EF9F27',
    desc: '所有塔攻速 +8%（永久，不占塔位；可重复购买，越买越贵）',
  },
  /**
   * 融合核心（0.44.0 · §4.6 的 ①-b）：Lv6 融合的唯一材料。
   * 价格对标「一张史诗卡 + 一次升级」：Lv6 是整局最强的一格，不能便宜。
   */
  /**
   * 遗物匣（0.46.0 · §6.7）：600 金、每局 1 次、**三选一**。
   * 它是遗物的主要获取渠道（另外两个是幕间整备与第 20 波前的 Boss 掉落）。
   */
  relic_box: {
    id: 'relic_box',
    name: '遗物匣',
    kind: 'relicbox',
    effect: 'relicbox',
    price: 600,
    premium: false,
    runLimit: 1,
    w: 3,
    icon: 'i_relic',
    color: '#7F77DD',
    desc: '三选一：本局规则改写',
  },
  fusion_core: {
    id: 'fusion_core',
    name: '融合核心',
    kind: 'core',
    effect: 'core',
    add: 1,
    price: 520,
    premium: false,
    runLimit: 2,
    w: 4,
    icon: 'i_gear',
    color: '#7F77DD',
    desc: 'Lv6 融合的材料',
  },
  slot_deed: {
    id: 'slot_deed',
    name: '扩建图纸',
    kind: 'slot',
    effect: 'slot',
    add: 1,
    price: 200,
    premium: false,
    runLimit: 2,
    w: 6,
    icon: 'i_deed',
    color: '#5F5E5A',
    // 塔位是紧约束（辅助塔那一轮的教训），所以这张图后期很值；卡面只写效果，不写理由
    desc: '塔位上限 +1',
  },
  reroll_pass: {
    id: 'reroll_pass',
    name: '重随卷轴',
    kind: 'reroll',
    effect: 'reroll',
    add: 1,
    price: 110,
    premium: false,
    runLimit: 2,
    w: 6,
    icon: 'i_reroll',
    color: '#534AB7',
    desc: '选卡重随次数 +1',
  },
  relic_echo: {
    id: 'relic_echo',
    name: '回响残页',
    kind: 'relic',
    effect: 'card',
    rarities: ['epic', 'legend'],
    price: 380,
    premium: true,
    runLimit: 1,
    w: 5,
    icon: 'i_relic',
    color: '#534AB7',
    desc: '随机获得 1 张史诗或传说强化，立即生效',
  },
  relic_heart: {
    id: 'relic_heart',
    name: '龙心护符',
    kind: 'relic',
    effect: 'hero',
    hpMul: 1.15,
    atkMul: 1.1,
    price: 200,
    premium: true,
    runLimit: 1,
    w: 5,
    icon: 'i_relic',
    color: '#E24B4A',
    desc: '英雄生命 +15%、攻击 +10%（永久）',
  },
};

/** 商品池的固定顺序（抽货架时遍历用；不要依赖 Object.keys 的顺序语义以外的行为） */
export const SHOP_ORDER = Object.keys(SHOP_ITEMS);
