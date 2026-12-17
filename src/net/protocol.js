// 联机协议（阶段三）：指令白名单 + 快照序列化 / 反序列化。
//
// 这个文件**同时被 Node 服务器和浏览器加载**，所以和 src/sim 一样不得碰 DOM。
//
// 模型：服务器权威。
//   · 客户端只发指令（build / cast / pickCard …），服务器校验后调用 Game 的同名方法，
//     并把发起者 pid 强制填成该连接对应的座位号——客户端无法伪造身份。
//   · 服务器每 SNAPSHOT_EVERY 个 tick 广播一次快照；客户端把它灌进本地的「副本 Game」，
//     渲染层和界面层照旧读 game.*，一行都不用改。
//   · 副本 Game 从不 tick，所以客户端拿到的是只读视图，改它只能骗自己。
//
// 为什么客户端不自己算：一旦客户端能算，就能改。塔防是确定性模拟，
// 服务器跑一份逻辑、所有人看同一份快照，是最省事也最防作弊的做法。

/** 协议版本。客户端与服务器不一致时服务器直接拒绝。 */
// v2（0.9.0）：新增 buyShopItem 指令 + 快照里的 shop / players[].shopBought 字段。
// v3（0.11.0）：init 新增 heroes（每名玩家的英雄），大厅 seats 新增 hero。
// 快照与指令都变了，所以必须升版本——旧客户端连新服务器会被干净地拒绝，
// 而不是拿着「少一个字段」的副本继续跑（那种不一致最难查）。
/**
 * 协议版本。
 * v10（0.37.0）：Boss 阶段化（§7.5）——monsters[] 多了 phase 与 invulnUntil。
 *   phase 决定血条上的阶段标与「P2/P3」小字，invulnUntil 决定那层金色无敌罩；
 *   两者都是副本算不出来的（副本不 tick），所以必须随快照走。
 * v9（0.34.0）：地图规则（§10.6）——快照新增 `excavated`（矿坑规则已开凿的岩壁塔位 id）。
 *   岩壁**位置**是地图定义的属性（两边同一份 map.js），所以不用同步；只有「挖了几个」
 *   是运行时状态，必须同步，否则客户端会把已开凿的塔位画成石头、点上去报错。
 * v8（0.33.0）：同类融合（§4.6）——`towers[]` 多了 `fused`（融合层数）。
 *   这个字段不是纯表现：有效阶位 P = 等级 + 层数决定 3 级质变是否生效，
 *   副本必须拿到它，否则客户端算出来的塔属性会和服务器不一致（界面会撒谎）。
 * v7（0.32.0）：monsters[] 多了 `stunKind`（眩晕来源：ice / shock / bash）。
 *   纯表现字段——渲染层要按来源画不同的眩晕外观（冰壳 / 电弧 / 转星星）。
 * v6（0.31.0）：联机改成「所有人共用一张地图」——`init` 带 `map`，大厅消息也带 `map`；
 *   客户端建副本时必须用同一张图，否则塔位 id 与路数全对不上。
 * v5（0.30.0）：monsters[] 多了 `bornAt` / `summonTimer` / `blinkTimer`。
 *   前两个给「出场缩放」「召唤前的卵囊发光」用，后一个给「瞬移前的塌缩预告」用。
 *   都是纯表现/预告字段，服务端仍是唯一权威，客户端只读。
 */
/** v17（0.52.0）：塔快照新增 recipeVariant（配方塔变种）；协议随 0.51.0 的 v16 连续升级 */
export const PROTOCOL_VERSION = 17;

/** 服务器逻辑帧率（tick/s），与 sim 的 DT 对应 */
export const TICK_RATE = 20;

/** 每几个 tick 广播一次快照。2 = 10Hz；客户端靠渲染层沿路径外推补帧。 */
export const SNAPSHOT_EVERY = 2;

/**
 * 客户端可发送的指令白名单：名字 → 参数个数。
 * 不在表里的指令一律拒绝（服务器不会因为客户端说了什么就多开一个入口）。
 * 注意：`setOnline` / `reset` 这类服务器专用方法故意不在表里。
 */
export const COMMANDS = {
  build: 2, //      [slotId, type]
  upgrade: 1, //    [towerId]
  sell: 1, //       [towerId]
  /** 同类融合（0.33.0）：[结果塔 id, 材料塔 id] */
  fuse: 2,
  /** 矿坑规则（0.34.0）：[岩壁塔位 id] */
  excavate: 1,
  /** 拆解（0.45.0）：[塔 id] */
  dismantle: 1,
  /** 选择专精分支（0.51.0）：[塔 id, branchId]；选定后本局锁定 */
  pickBranch: 2,
  /** 跨人融合（0.45.0）：[我的塔 id, 队友的塔 id] */
  requestFuse: 2,
  /** 跨人融合回应（0.45.0）：[请求 id, 是否同意] */
  respondFuse: 2,
  /** 从遗物匣里挑一个（0.46.0）：[遗物 id] */
  pickRelic: 1,
  /** 卡重铸（0.46.0）：[卡 A, 卡 B] */
  reforge: 2,
  moveTower: 2, //  [towerId, slotId]
  moveHero: 2, //   [x, y]
  readyUp: 0,
  cast: 1, //       [abilityId]
  reviveHero: 0,
  pickCard: 1, //   [cardId]
  lockCard: 1, //   [cardId | null]
  reroll: 0,
  skipDraft: 0,
  giveCard: 2, //   [cardId, toPid]
  buyShopItem: 1, // [货架下标]
  /**
   * 技能自动施放开关（0.14.0）。参数用 **0 / 1**，不用布尔：
   * validateCommand 只放行 number / string / null（布尔会被当成非法类型拒掉）。
   */
  setAutoCast: 1, // [0 | 1]
};

/** 校验一条指令的形状。返回 null 表示合法，否则返回拒绝原因。 */
export function validateCommand(name, args) {
  if (!Object.prototype.hasOwnProperty.call(COMMANDS, name)) return `未知指令：${name}`;
  const want = COMMANDS[name];
  if (!Array.isArray(args) || args.length !== want) {
    return `指令 ${name} 需要 ${want} 个参数，收到 ${Array.isArray(args) ? args.length : '非数组'}`;
  }
  for (const a of args) {
    const t = typeof a;
    if (t !== 'number' && t !== 'string' && a !== null) return `指令 ${name} 的参数类型非法`;
    if (t === 'number' && !Number.isFinite(a)) return `指令 ${name} 的参数不是有限数`;
  }
  return null;
}

// ═══════════════════════════ 快照 ═══════════════════════════

/** 怪物只发渲染要用的字段（坐标由渲染层按 dist 外推），省带宽 */
function packMonster(m) {
  return {
    id: m.id,
    type: m.type,
    lane: m.lane,
    dist: m.dist,
    hp: m.hp,
    maxHp: m.maxHp,
    speed: m.speed,
    flying: m.flying,
    slowUntil: m.slowUntil,
    slowFactor: m.slowFactor,
    stunUntil: m.stunUntil,
    /** 0.32.0：眩晕来源（ice / shock / bash），只给渲染层换外观用 */
    stunKind: m.stunKind ?? '',
    /** 0.30.0：出生时刻（入场缩放）/ 召唤计时 / 瞬移计时（Boss 的「要放招了」预告） */
    bornAt: m.bornAt ?? 0,
    summonTimer: m.summonTimer ?? 0,
    blinkTimer: m.blinkTimer ?? 0,
    poisonStacks: m.poisonStacks,
    poisonUntil: m.poisonUntil,
    burnUntil: m.burnUntil,
    /** Boss 阶段化（0.37.0）：阶段与转阶段无敌，渲染层要画血条刻度 / 无敌罩 */
    phase: m.phase ?? 1,
    invulnUntil: m.invulnUntil ?? 0,
    traits: m.traits,
  };
}

function packTower(t) {
  return {
    id: t.id,
    slot: t.slot,
    lane: t.lane,
    owner: t.owner,
    type: t.type,
    x: t.x,
    y: t.y,
    level: t.level,
    /** 融合层数（0.33.0）：有效阶位 P = level + fused，决定 3 级质变 */
    fused: t.fused ?? 0,
    /** 配方塔标记 + 来源（0.45.0）：拆解 / 「配方」徽标要读 */
    crafted: t.crafted || false,
    recipeFrom: t.recipeFrom || null,
    /** 专精（0.51.0）：选定后本局锁定；P<3 时保存但不激活 */
    branch: t.branch || null,
    /** 配方融合时快照的两座源塔（等级 / 融合层数 / 原专精），供拆解还原 */
    recipeSources: t.recipeSources || null,
    /** 配方塔专精变种 key（0.52.0）：null = 经典配方塔 / 未形成变种 */
    recipeVariant: t.recipeVariant || null,
    /** 跨人融合的队友（0.49.7）：客户端重算塔属性时要合并两人的塔卡 */
    crossFrom: t.crossFrom ?? null,
    /** 增幅形态盯住的那座塔（0.42.0） */
    focusId: t.focusId ?? null,
    invested: t.invested,
    stunUntil: t.stunUntil,
    quakeUntil: t.quakeUntil,
  };
}

function packPlayer(p) {
  return {
    id: p.id,
    name: p.name,
    lane: p.lane,
    /** 英雄 id：副本虽然能从 init.heroes 知道，但放进快照能防止两边不一致 */
    heroId: p.heroId,
    online: p.online,
    ready: p.ready,
    draftDone: p.draftDone,
    rerolls: p.rerolls,
    locked: p.locked,
    draft: p.draft,
    pendingDrafts: p.pendingDrafts,
    architectUsed: p.architectUsed,
    /** 技能自动施放（0.14.0）：客户端要显示开关状态 */
    autoCast: p.autoCast,
    /** 商店每局限购计数（itemId -> 已买次数） */
    shopBought: p.shopBought,
    owned: p.owned,
    tagCount: p.tagCount,
    synergyTier: p.synergyTier,
    mods: p.mods,
    hero: p.hero,
    stats: p.stats,
  };
}

/**
 * 把服务器上的 Game 打成一份可 JSON 序列化的快照。
 * @param {import('../sim/game.js').Game} game
 * @param {any[]} events 本次要带给客户端的一次性表现事件
 */
export function buildSnapshot(game, events = []) {
  return {
    t: 'snap',
    tick: game.tickCount,
    time: game.time,
    phase: game.phase,
    phaseTimer: game.phaseTimer,
    wave: game.wave,
    waveMax: game.waveMax,
    gold: game.gold,
    baseHp: game.baseHp,
    result: game.result,
    lastSettle: game.lastSettle,
    /** 商店货架（全队共享，所以放在顶层而不是每个玩家身上） */
    shop: game.shop,
    econMods: game.econMods,
    stats: game.stats,
    nextId: game.nextId,
    /** 矿坑规则（0.34.0）：已开凿的岩壁塔位 id（岩壁位置是地图定义的属性，不用同步） */
    excavated: game.excavated || [],
    /** 遗物（0.46.0 · §6.7）：**全队共享**的规则改写，副本要画出来 */
    relics: game.relics || [],
    /** 遗物匣的三选一（0.46.0）：界面要渲染这个选择 */
    pendingRelic: game.pendingRelic || null,
    /** Boss 掉落（0.48.0 · §7.5）：最后一次掉落的明细，界面要弹提示 */
    lastLoot: game.lastLoot || null,
    /** 跨人融合请求队列（0.45.0）：谁在等谁同意 */
    fuseReq: (game.fuseReq || []).filter((r) => r.state === 'pending'),
    players: game.players.map(packPlayer),
    towers: game.towers.map(packTower),
    monsters: game.monsters.map(packMonster),
    projectiles: game.projectiles.map((p) => ({
      id: p.id,
      x: p.x,
      y: p.y,
      tx: p.tx,
      ty: p.ty,
      speed: p.speed,
      small: !!p.small,
    })),
    zones: game.zones.map((z) => ({
      id: z.id,
      kind: z.kind,
      x: z.x,
      y: z.y,
      radius: z.radius,
      until: z.until,
    })),
    clones: game.clones.map((c) => ({ id: c.id, x: c.x, y: c.y })),
    events,
  };
}

/**
 * 把快照灌进客户端的副本 Game。只覆盖状态，不调用任何指令方法。
 *
 * ⚠️ mods 必须**原地合并**而不是整体替换：卡牌作用域视图（player.view）持有
 *    mods 各子对象的引用，整体替换会让副本上的派生计算（英雄血上限、塔属性）读到旧值。
 */
export function applySnapshot(replica, snap) {
  replica.tickCount = snap.tick;
  replica.time = snap.time;
  replica.phase = snap.phase;
  replica.phaseTimer = snap.phaseTimer;
  replica.wave = snap.wave;
  replica.waveMax = snap.waveMax;
  replica.gold = snap.gold;
  replica.baseHp = snap.baseHp;
  replica.result = snap.result;
  replica.lastSettle = snap.lastSettle;
  replica.nextId = snap.nextId;
  /** 矿坑规则（0.34.0）：已开凿的岩壁；老快照没有这条时按「一个都没挖」处理 */
  replica.excavated = Array.isArray(snap.excavated) ? [...snap.excavated] : [];
  /** 遗物 / 遗物匣 / 跨人融合队列（0.46.0 · 0.45.0） */
  replica.relics = Array.isArray(snap.relics) ? [...snap.relics] : [];
  replica.pendingRelic = snap.pendingRelic || null;
  replica.lastLoot = snap.lastLoot || null;
  replica.fuseReq = Array.isArray(snap.fuseReq) ? snap.fuseReq.map((r) => ({ ...r })) : [];
  // 商店货架：整体替换即可（没有别处持有它的引用）
  if (snap.shop) replica.shop = snap.shop;

  Object.assign(replica.econMods, snap.econMods);
  Object.assign(replica.stats, snap.stats);

  for (const sp of snap.players) {
    const p = replica.players[sp.id];
    if (!p) continue;
    p.name = sp.name;
    p.lane = sp.lane;
    if (sp.heroId) p.heroId = sp.heroId;
    p.online = sp.online;
    p.ready = sp.ready;
    p.draftDone = sp.draftDone;
    p.rerolls = sp.rerolls;
    p.locked = sp.locked;
    p.draft = sp.draft;
    p.pendingDrafts = sp.pendingDrafts;
    p.architectUsed = sp.architectUsed;
    /** 老快照没有这个字段时保持副本原值（默认就是 true） */
    if (typeof sp.autoCast === 'boolean') p.autoCast = sp.autoCast;
    p.shopBought = sp.shopBought || {};
    p.owned = sp.owned;
    p.tagCount = sp.tagCount;
    p.synergyTier = sp.synergyTier;
    p.hero = sp.hero;
    p.stats = sp.stats;
    for (const k of ['hero', 'tower', 'build', 'draft', 'shop']) {
      if (sp.mods && sp.mods[k]) Object.assign(p.mods[k], sp.mods[k]);
    }
  }

  replica.towers = snap.towers.map((t) => ({ ...t }));
  replica.monsters = snap.monsters.map((m) => ({ ...m, dead: false }));
  replica.projectiles = snap.projectiles.map((p) => ({ ...p }));
  replica.zones = snap.zones.map((z) => ({ ...z }));
  replica.clones = snap.clones.map((c) => ({ ...c }));

  if (snap.events && snap.events.length) {
    for (const e of snap.events) replica.events.push(e);
  }
}
