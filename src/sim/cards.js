// 58 张卡牌（英雄 26 / 塔防 19 / 资源 13）。
// 设计文档 §6.4 的完整清单是 52 张，多出来的是多英雄之后补的 6 张英雄专属卡。
// 0.17.0 补齐了最后 3 张「需要新塔」的卡（狙击塔 / 电磁塔 / 传送陷阱），
// 它们只负责**解锁**新塔，不写任何 mods，详见文件里「新塔解锁」一节。
// 0.6.0 没做的「黑市 / 打折卡」已在 0.9.0 随商店系统一起补上（见文件末尾）。
// 详见 docs/CHANGELOG.md 0.6.0 / 0.9.0 / 0.17.0 的「未完成」。
//
// 字段说明：
//   id      唯一标识
//   name    显示名
//   dir     方向：hero | tower | econ（每次选卡三个方向各出 1 张）
//   rarity  稀有度：common | rare | epic | legend
//   max     最多可叠几层（默认 1）
//   tags    协同标签，凑够数量触发羁绊（见文件末尾的 SYNERGIES）。可为空数组
//   desc    卡面描述
//   apply   选中时调用。常规只改 game.mods；资源类卡允许额外给 game.gold 加一笔
//           「立即到手」的金币（否则纯经济流永远亏机会成本），但不得改其他状态。
//
// ── 联机作用域（阶段三，设计文档 §8.2）──
//   apply 收到的第一个参数是**某个玩家的作用域视图**，不是 Game 本身：
//     · mods.hero / mods.tower / mods.build / mods.draft / mods.shop → 该玩家自己的
//     · mods.econ → 全队共享池
//     · gold / stats → 全队共享池
//     · rerolls → 该玩家自己的
//   所以「塔卡只强化自己那路的塔」「英雄卡只对自己的英雄生效」是自动成立的。
//
//   资源卡的数值统一走 `g.econDiv(n)`，但它目前是**恒等函数**（0.7.0 起不再 ÷N）：
//   金币池已经按人数放大 N 倍，同样的绝对值在 N 人池子里的相对效果自然就是 1/N，
//   再 ÷N 会变成 1/N²——实测让 2 人局人均收入少 21%、4 人局少 30%，联机明显偏难。
//   详见 docs/CHANGELOG.md 0.7.0 的「决策」。保留这个包装是为了让「哪些数值进共享池」
//   一眼可辨，以后真要缩放也只改一处。
//   不进池子的个人资源（重随次数、选卡张数）同样不除。

import {
  HUNTER_BONUS,
  ARMOR_PEN,
  OVERLOAD_MUL,
  SYNERGY_FX,
  SHOP,
  HERO_CARD,
} from './config.js';

export const CARDS = [
  // ═══════════════ 英雄强化（20） ═══════════════
  {
    id: 'lifeblood',
    name: '浴血',
    dir: 'hero',
    rarity: 'common',
    max: 3,
    tags: ['guard'],
    desc: '英雄每次击杀回复 3% 最大生命',
    apply: (g) => {
      g.mods.hero.lifesteal += 0.03;
    },
  },
  {
    id: 'frenzy',
    name: '狂热',
    dir: 'hero',
    rarity: 'common',
    max: 3,
    tags: ['guard'],
    desc: '英雄生命低于 40% 时伤害 +35%',
    apply: (g) => {
      g.mods.hero.lowHpDmg += 0.35;
    },
  },
  {
    id: 'sharp',
    name: '锋锐',
    dir: 'hero',
    rarity: 'common',
    max: 3,
    tags: [],
    desc: '英雄攻击 +25%',
    apply: (g) => {
      g.mods.hero.atkMul *= 1.25;
    },
  },
  {
    id: 'vigor',
    name: '强健体魄',
    dir: 'hero',
    rarity: 'common',
    max: 3,
    tags: ['guard'],
    desc: '英雄生命 +30%',
    apply: (g) => {
      g.mods.hero.hpMul *= 1.3;
    },
  },
  {
    id: 'swift',
    name: '轻盈',
    dir: 'hero',
    rarity: 'common',
    max: 2,
    tags: ['speed'],
    desc: '英雄移动速度 +20%',
    apply: (g) => {
      g.mods.hero.speedMul *= 1.2;
    },
  },
  {
    id: 'hunter',
    name: '猎手',
    dir: 'hero',
    rarity: 'common',
    max: 3,
    tags: [],
    desc: '英雄对精英与 Boss 伤害 +30%',
    apply: (g) => {
      g.mods.hero.eliteDmg += HUNTER_BONUS;
    },
  },
  {
    id: 'armor_break',
    name: '破甲之刃',
    dir: 'hero',
    rarity: 'common',
    max: 2,
    tags: [],
    desc: '英雄伤害无视目标 50% 的护甲与魔抗',
    apply: (g) => {
      g.mods.hero.armorPen = Math.min(0.9, g.mods.hero.armorPen + ARMOR_PEN);
    },
  },
  {
    id: 'haste',
    name: '急速冷却',
    dir: 'hero',
    rarity: 'rare',
    max: 2,
    tags: ['ice'],
    desc: '英雄技能冷却 -30%',
    apply: (g) => {
      g.mods.hero.cdMul *= 0.7;
    },
  },
  {
    id: 'deadly',
    name: '致命一击',
    dir: 'hero',
    rarity: 'rare',
    max: 3,
    tags: [],
    desc: '英雄普攻 20% 几率造成 250% 伤害',
    apply: (g) => {
      g.mods.hero.critChance += 0.2;
    },
  },
  {
    id: 'greed_ring',
    name: '贪婪戒指',
    dir: 'hero',
    rarity: 'rare',
    max: 2,
    tags: ['wealth'],
    desc: '英雄参与击杀的赏金 +40%',
    apply: (g) => {
      g.mods.hero.killBountyMul *= 1.4;
    },
  },
  {
    id: 'split_fire',
    name: '分裂火球',
    dir: 'hero',
    rarity: 'rare',
    max: 1,
    tags: ['fire'],
    /** 只对烈焰术士有意义（其它英雄没有火球）——见 game.js 的 rollDraft 过滤 */
    heroOnly: 'pyro',
    desc: '火球爆炸后分裂为 3 个小火球，各造成 60% 伤害',
    apply: (g) => {
      g.mods.hero.splitFireball = true;
    },
  },
  {
    id: 'chain_bolt',
    name: '连锁闪电',
    dir: 'hero',
    rarity: 'rare',
    max: 1,
    tags: [],
    desc: '英雄每第 4 次普攻触发闪电链，弹跳 4 个目标，各造成 80% 伤害',
    apply: (g) => {
      g.mods.hero.chainLightning = true;
    },
  },
  {
    id: 'afterimage',
    name: '残影步',
    dir: 'hero',
    rarity: 'rare',
    max: 1,
    tags: ['speed'],
    desc: '英雄移动后 2 秒内攻速 +100%',
    apply: (g) => {
      g.mods.hero.afterimage = true;
    },
  },
  {
    id: 'hourglass',
    name: '时光沙漏',
    dir: 'hero',
    rarity: 'rare',
    max: 1,
    tags: ['guard'],
    desc: '英雄复活时间 -50%',
    apply: (g) => {
      g.mods.hero.reviveMul *= 0.5;
    },
  },
  {
    id: 'commander',
    name: '指挥官',
    dir: 'hero',
    rarity: 'epic',
    max: 1,
    tags: ['speed'],
    desc: '英雄周围 200 范围内的友方塔攻速 +20%',
    apply: (g) => {
      g.mods.hero.commanderAura += 0.2;
    },
  },
  {
    id: 'meteor',
    name: '陨石',
    dir: 'hero',
    rarity: 'epic',
    max: 1,
    tags: ['fire'],
    heroOnly: 'pyro',
    desc: '火球替换为陨石：延迟 1 秒，范围 ×2，伤害 ×2.2',
    apply: (g) => {
      g.mods.hero.meteor = true;
    },
  },
  {
    id: 'sacrifice',
    name: '献祭光环',
    dir: 'hero',
    rarity: 'epic',
    max: 1,
    tags: ['poison'],
    desc: '英雄周围 150 内的敌人每秒损失 3% 最大生命（Boss 减半）',
    apply: (g) => {
      g.mods.hero.sacrifice = true;
    },
  },
  {
    id: 'totem',
    name: '守护图腾',
    dir: 'hero',
    rarity: 'epic',
    max: 1,
    tags: ['guard'],
    desc: '每波首次致命伤害免死，并回复 50% 生命',
    apply: (g) => {
      g.mods.hero.totem = true;
    },
  },
  {
    id: 'clone',
    name: '召唤分身',
    dir: 'hero',
    rarity: 'legend',
    max: 1,
    tags: [],
    desc: '每 20 秒召唤一个继承 50% 攻击的分身，持续 15 秒',
    apply: (g) => {
      g.mods.hero.summon = true;
      g.mods.hero.cloneAtkMul = 0.5;
    },
  },
  {
    id: 'potential',
    name: '无尽潜能',
    dir: 'hero',
    rarity: 'legend',
    max: 1,
    tags: [],
    desc: '英雄等级上限 +5，且每级成长翻倍',
    apply: (g) => {
      g.mods.hero.levelCapBonus += 5;
      g.mods.hero.perLevelMul *= 2;
    },
  },

  // ═══════════════ 英雄专属卡（0.12.0） ═══════════════
  //
  // 带 `heroOnly` 的卡只会出现在对应英雄的选卡里（`rollDraft` / `rollScrollCard` 会过滤），
  // 所以别的英雄不会抽到「拿到手是废牌」的卡。
  // **每一项都只改 mods.hero 上的开关 / 层数**，怎么算在 game.js（cast / heroAttack / updateZones）。

  // ── 游侠：让「多目标」与「箭雨」两个技能有改造空间 ──
  {
    id: 'volley',
    name: '齐射',
    dir: 'hero',
    rarity: 'rare',
    max: 2,
    tags: ['speed'],
    heroOnly: 'ranger',
    desc: '多重射击额外多射 2 支箭（可叠 2 层）',
    apply: (g) => {
      g.mods.hero.multishotExtra += 2;
    },
  },
  {
    id: 'frost_arrow',
    name: '霜矢',
    dir: 'hero',
    rarity: 'rare',
    max: 1,
    tags: ['ice'],
    heroOnly: 'ranger',
    desc: `箭雨附带 ${Math.round(HERO_CARD.rainSlow.factor * 100)}% 减速，持续 ${HERO_CARD.rainSlow.dur} 秒`,
    apply: (g) => {
      g.mods.hero.rainSlow = true;
    },
  },
  {
    id: 'rapid_shot',
    name: '连射',
    dir: 'hero',
    rarity: 'epic',
    max: 1,
    tags: ['speed'],
    heroOnly: 'ranger',
    desc: '普攻有 30% 几率立刻再射一箭（等效攻速 +30%）',
    apply: (g) => {
      g.mods.hero.extraShotChance += 0.3;
    },
  },

  // ── 守卫：让「震地」与「战吼」不只是数值，而有定性变化 ──
  {
    id: 'aftershock',
    name: '余震',
    dir: 'hero',
    rarity: 'rare',
    max: 1,
    tags: ['guard'],
    heroOnly: 'guardian',
    desc: `震地后原地留下 ${HERO_CARD.quakeCrater.dur} 秒减速区域（${Math.round(HERO_CARD.quakeCrater.factor * 100)}%）`,
    apply: (g) => {
      g.mods.hero.quakeCrater = true;
    },
  },
  {
    id: 'war_cry',
    name: '怒吼',
    dir: 'hero',
    rarity: 'epic',
    max: 1,
    tags: ['guard'],
    heroOnly: 'guardian',
    desc: '战吼持续时间 +4 秒',
    apply: (g) => {
      g.mods.hero.roarDurExtra += 4;
    },
  },
  {
    id: 'hammer',
    name: '重锤',
    dir: 'hero',
    rarity: 'common',
    max: 2,
    tags: [],
    heroOnly: 'guardian',
    desc: `普攻 ${Math.round(HERO_CARD.hammerStun.chance * 100)}% 几率击晕 ${HERO_CARD.hammerStun.dur} 秒（可叠 2 层）`,
    apply: (g) => {
      g.mods.hero.stunChance += HERO_CARD.hammerStun.chance;
    },
  },

  // ═══════════════ 塔防强化（16） ═══════════════
  {
    id: 'sharp_arrow',
    name: '锐利箭矢',
    dir: 'tower',
    rarity: 'common',
    max: 3,
    tags: [],
    desc: '所有箭塔伤害 +18%',
    apply: (g) => {
      g.mods.tower.arrowDmgMul *= 1.18;
    },
  },
  {
    id: 'heavy_powder',
    name: '重型火药',
    dir: 'tower',
    rarity: 'common',
    max: 3,
    tags: ['fire'],
    desc: '所有炮塔爆炸范围 +25%',
    apply: (g) => {
      g.mods.tower.cannonRadiusMul *= 1.25;
    },
  },
  {
    id: 'deep_cold',
    name: '极寒',
    dir: 'tower',
    rarity: 'common',
    max: 3,
    tags: ['ice'],
    desc: '冰塔减速 +15%，持续时间 +1 秒',
    apply: (g) => {
      g.mods.tower.iceSlowBonus += 0.15;
      g.mods.tower.iceSlowDurBonus += 1;
    },
  },
  {
    id: 'expand',
    name: '扩建',
    dir: 'tower',
    rarity: 'common',
    max: 2,
    tags: [],
    desc: '塔位上限 +2',
    apply: (g) => {
      g.mods.build.slotCap += 2;
    },
  },
  {
    id: 'cheap_mat',
    name: '廉价建材',
    dir: 'tower',
    rarity: 'common',
    max: 2,
    tags: ['wealth'],
    desc: '建塔与升级费用 -12%',
    apply: (g) => {
      g.mods.build.costMul *= 0.88;
    },
  },
  {
    id: 'recycle',
    name: '拆解回收',
    dir: 'tower',
    rarity: 'common',
    max: 1,
    tags: ['wealth'],
    desc: '拆除塔返还 100% 金币（原为 70%）',
    apply: (g) => {
      g.mods.build.refund = 1;
    },
  },
  {
    id: 'haste_matrix',
    name: '攻速矩阵',
    dir: 'tower',
    rarity: 'rare',
    max: 3,
    tags: ['speed'],
    desc: '所有塔攻速 +10%',
    apply: (g) => {
      g.mods.tower.atkSpeedMul *= 1.1;
    },
  },
  {
    id: 'hawkeye',
    name: '鹰眼',
    dir: 'tower',
    rarity: 'rare',
    max: 2,
    tags: ['speed'],
    desc: '所有塔射程 +12%',
    apply: (g) => {
      g.mods.tower.rangeMul *= 1.12;
    },
  },
  {
    id: 'flame_arrow',
    name: '烈焰箭',
    dir: 'tower',
    rarity: 'rare',
    max: 1,
    tags: ['fire'],
    desc: '箭塔攻击附加灼烧：每秒 8 点魔法伤害，持续 3 秒',
    apply: (g) => {
      g.mods.tower.arrowBurn = true;
    },
  },
  {
    id: 'frost_shell',
    name: '冰霜炮弹',
    dir: 'tower',
    rarity: 'rare',
    max: 1,
    tags: ['ice'],
    desc: '炮塔命中附带 30% 减速，持续 1.5 秒',
    apply: (g) => {
      g.mods.tower.cannonSlow = true;
    },
  },
  {
    id: 'plague',
    name: '剧毒蔓延',
    dir: 'tower',
    rarity: 'rare',
    max: 1,
    tags: ['poison'],
    desc: '毒层上限 +2，且带毒敌人死亡时把毒传给周围敌人',
    apply: (g) => {
      g.mods.tower.poisonMaxStacks += 2;
      g.mods.tower.poisonSpread = true;
    },
  },
  {
    id: 'venom_ice',
    name: '剧毒冰刺',
    dir: 'tower',
    rarity: 'epic',
    max: 1,
    tags: ['ice', 'poison'],
    desc: '冰塔每次攻击叠加 1 层毒',
    apply: (g) => {
      g.mods.tower.venomIce = true;
    },
  },
  {
    id: 'double_shot',
    name: '双重射击',
    dir: 'tower',
    rarity: 'epic',
    max: 1,
    tags: [],
    desc: '箭塔每次攻击发射 2 支箭',
    apply: (g) => {
      g.mods.tower.arrowDouble = true;
    },
  },
  {
    id: 'resonance',
    name: '元素共鸣',
    dir: 'tower',
    rarity: 'epic',
    max: 1,
    tags: ['ice', 'poison'],
    desc: '同时被减速与中毒的敌人受到伤害 +25%',
    apply: (g) => {
      g.mods.tower.resonance = true;
      g.mods.tower.resonanceMul = 1.25;
    },
  },
  {
    id: 'architect',
    name: '建筑师',
    dir: 'tower',
    rarity: 'epic',
    max: 1,
    tags: [],
    desc: '备战阶段可免费移动一次已建成的塔',
    apply: (g) => {
      g.mods.build.architect = true;
    },
  },
  {
    id: 'overload',
    name: '超载',
    dir: 'tower',
    rarity: 'legend',
    max: 1,
    tags: ['speed'],
    desc: '辅助塔光环效果翻倍，且可作用于英雄',
    apply: (g) => {
      g.mods.tower.supportAuraMul *= OVERLOAD_MUL;
      g.mods.tower.supportAuraHero = true;
    },
  },

  // ═══════════════ 新塔解锁（0.17.0） ═══════════════
  //
  // 设计文档 §6.4 里最后剩的 3 张，都要新塔才成立，所以单独一轮（见 CHANGELOG 0.17.0）。
  //
  // 这三张卡**不写任何 mods**：解锁状态由 `owned` 派生（`game.unlockedTowers()`，
  // 表在 config.js 的 `TOWER_UNLOCK`）。为什么不按老规矩写 `mods.build.unlocked`：
  // 解锁是一份「已经拥有哪张卡」的纯函数，再存一份就会有两处真相（赠卡 / 商店秘卷 /
  // 联机快照都要同步），而 `owned` 本来就在快照里，派生反而更省事也更难错。
  //
  // 三张都不带羁绊标签：它们是「开塔」卡，不该顺带推进羁绊进度——
  // 否则「稀有卡」会变成「稀有卡 + 半个羁绊」，与明确带标签的塔卡不对等。
  //
  // ⚠️ **每张都立刻给一笔金币**，理由和 0.9.0 的商店卡同源：
  //    塔位上限只有 8，等到第 6 波之后塔阵就满了，这时抽到「解锁狙击塔」= 纯废牌。
  //    实测（300 局 balanced）：池子里多这 3 张卡（且不带金币）会让通关率从 58.0% 掉到 47.3%，
  //    就是因为 AI 有近一半的局在塔位满了之后才抽到它们；补上金币后回到 55.7%（与 58.0 在噪声内）。
  //    给的金币**刚好够建一座新塔**（造价 狙击 220 / 电磁 210 / 陷阱 170，
  //    所以给 220 / 210 / 220，都比造价略多一点点），
  //    于是这张卡永远是「现在就能用」：有空位就建新塔，没空位就把钱拿去升级。

  {
    id: 'sniper_tower',
    name: '狙击塔',
    dir: 'tower',
    rarity: 'rare',
    max: 1,
    tags: [],
    /** 解锁哪座塔（config.js 的 TOWER_UNLOCK 反向索引，这里只是给人看的标记） */
    unlockTower: 'sniper',
    desc: '解锁狙击塔（220 金币）：射程 280、攻速极慢、对 Boss 伤害 ×2；立即获得 220 金币',
    apply: (g) => {
      g.gold += g.econDiv(240);
      g.stats.goldEarned += g.econDiv(240);
    },
  },
  {
    id: 'emp_tower',
    name: '电磁塔',
    dir: 'tower',
    rarity: 'rare',
    max: 1,
    tags: [],
    unlockTower: 'emp',
    desc: '解锁电磁塔（210 金币）：电弧连锁 4 个目标、命中瘫痪 0.3 秒；立即获得 210 金币',
    apply: (g) => {
      g.gold += g.econDiv(210);
      g.stats.goldEarned += g.econDiv(210);
    },
  },
  {
    id: 'portal_trap',
    name: '传送陷阱',
    dir: 'tower',
    rarity: 'epic',
    max: 1,
    tags: [],
    unlockTower: 'trap',
    desc: '解锁传送陷阱（170 金币）：每 15 秒把最靠前的 2 个敌人推回 12% 路程；立即获得 220 金币',
    apply: (g) => {
      g.gold += g.econDiv(240);
      g.stats.goldEarned += g.econDiv(240);
    },
  },

  // ═══════════════ 资源获取（13） ═══════════════
  // 资源卡必须给「立即到手」的金币：只靠长期收益永远亏掉一张卡的机会成本。
  {
    id: 'vault',
    name: '金库',
    dir: 'econ',
    rarity: 'common',
    max: 2,
    tags: ['wealth'],
    desc: '立即获得 320 金币；利息上限 +85',
    apply: (g) => {
      g.gold += g.econDiv(320);
      g.stats.goldEarned += g.econDiv(320);
      g.mods.econ.interestCap += g.econDiv(85);
    },
  },
  {
    id: 'bounty_hunter',
    name: '赏金猎人',
    dir: 'econ',
    rarity: 'common',
    max: 3,
    tags: ['wealth'],
    desc: '击杀赏金 +40%',
    apply: (g) => {
      g.mods.econ.bountyMul *= 1 + g.econDiv(0.4);
    },
  },
  {
    id: 'loot',
    name: '战利品',
    dir: 'econ',
    rarity: 'common',
    max: 3,
    tags: ['wealth'],
    desc: '立即获得 240 金币；每波结算额外 +85 金币',
    apply: (g) => {
      g.gold += g.econDiv(240);
      g.stats.goldEarned += g.econDiv(240);
      g.mods.econ.waveBonus += g.econDiv(85);
    },
  },
  {
    id: 'reroll_pass',
    name: '重随许可',
    dir: 'econ',
    rarity: 'common',
    max: 2,
    tags: [],
    desc: '选卡重随次数 +2',
    // 个人资源，不进共享池，所以不 ÷N
    apply: (g) => {
      g.rerolls += 2;
    },
  },
  {
    id: 'compound',
    name: '复利',
    dir: 'econ',
    rarity: 'rare',
    max: 2,
    tags: ['wealth'],
    desc: '立即获得 240 金币；利息率 +16%',
    apply: (g) => {
      g.gold += g.econDiv(240);
      g.stats.goldEarned += g.econDiv(240);
      g.mods.econ.interestRate += g.econDiv(0.16);
    },
  },
  {
    id: 'flawless',
    name: '无伤奖励',
    dir: 'econ',
    rarity: 'rare',
    max: 2,
    tags: ['wealth'],
    desc: '本波无漏怪，结算额外 +150 金币',
    apply: (g) => {
      g.mods.econ.noLeakBonus += g.econDiv(150);
    },
  },
  {
    id: 'elite_bounty',
    name: '精英悬赏',
    dir: 'econ',
    rarity: 'rare',
    max: 2,
    tags: ['wealth'],
    desc: '击杀精英与 Boss 额外 +350 金币',
    apply: (g) => {
      g.mods.econ.eliteBounty += g.econDiv(350);
    },
  },
  {
    id: 'killstreak',
    name: '连杀奖励',
    dir: 'econ',
    rarity: 'rare',
    max: 1,
    tags: ['wealth'],
    desc: '英雄 5 秒内连杀 5 个敌人，额外 +50 金币',
    apply: (g) => {
      g.mods.econ.killstreak = true;
    },
  },
  {
    id: 'snowball',
    name: '滚雪球',
    dir: 'econ',
    rarity: 'epic',
    max: 1,
    tags: ['wealth'],
    desc: '每连续 3 波存款不低于 500，永久利息率 +2%',
    apply: (g) => {
      g.mods.econ.snowball = true;
    },
  },
  {
    id: 'perfectionist',
    name: '完美主义',
    dir: 'econ',
    rarity: 'epic',
    max: 1,
    tags: ['guard'],
    desc: '本波无漏怪，额外获得 1 次选卡机会（每局一次）',
    apply: (g) => {
      g.mods.econ.perfectionist = true;
    },
  },
  {
    id: 'fate_dice',
    name: '命运骰子',
    dir: 'econ',
    rarity: 'legend',
    max: 1,
    tags: [],
    desc: '选卡时出现 4 张而非 3 张',
    // 个人资源（只影响自己的选卡），不进共享池，所以不 ÷N
    apply: (g) => {
      g.mods.draft.extraChoices += 1;
    },
  },

  // ═══════════════ 商店相关（0.9.0，设计文档 §6.4「特殊货币 / 商店」） ═══════════════
  // 这两张卡原本是 52 张清单里「需要商店系统」的两张，随阶段四的商店一起补上。
  //
  // ⚠️ 它们**不再是「解锁商店」**：商店在每个备战阶段都开着（理由见 config.js 的 SHOP 注释）。
  //    黑市负责把货架变好（4 格 + 进阶商品），打折卡负责变便宜。
  //    这样两张卡单独抽到都不是死牌，也不会让「商店」这个大系统只有拿到稀有卡的人才见得到。
  //
  // 两张都带「立即到手的金币」，与其它资源卡的设计一致——单纯增益商店的话，
  // 玩家一旦这局不打算买东西，它们就是纯废牌（实测：不加金币会让 balanced 掉 11 个点）。
  {
    id: 'black_market',
    name: '黑市',
    dir: 'econ',
    rarity: 'rare',
    max: 1,
    tags: ['wealth'],
    desc: '立即获得 280 金币；商店货架 +1 格，并解锁进阶商品（回响残页 / 龙心护符）',
    apply: (g) => {
      g.gold += g.econDiv(280);
      g.stats.goldEarned += g.econDiv(280);
      g.mods.shop.premium = true;
      g.mods.shop.slots = Math.max(g.mods.shop.slots, SHOP.premiumSlots);
    },
  },
  {
    id: 'discount',
    name: '打折卡',
    dir: 'econ',
    rarity: 'common',
    max: 1,
    tags: ['wealth'],
    desc: '立即获得 240 金币；商店所有商品价格 -25%（只影响自己买的价格）',
    apply: (g) => {
      g.gold += g.econDiv(240);
      g.stats.goldEarned += g.econDiv(240);
      g.mods.shop.priceMul *= SHOP.discountMul;
    },
  },

  // ═══════════════ 0.43.0 卡池扩充（§10.7 的 ⑤-b：90+ 张） ═══════════════
  // 20 波有 19 次选卡，70 张的池子（其中 32 张 max:1）会被抽干到只剩 1–2 个方向。
  // 这一批的取向是「**接住第二幕的成长曲线**」：融合 / 配方 / 第二幕经济 / 迷雾与陷阱这些新系统的延展，
  // 而不是再堆一遍「+18% 伤害」。
  // —— 英雄（8）——
  {
    id: 'execute',
    name: '处决',
    dir: 'hero',
    rarity: 'rare',
    max: 1,
    tags: ['guard'],
    desc: '英雄对生命低于 25% 的敌人伤害 +40%',
    apply: (g) => {
      g.mods.hero.executeDmg += 0.5;
    },
  },
  {
    id: 'scout',
    name: '侦察',
    dir: 'hero',
    rarity: 'common',
    max: 2,
    tags: ['speed'],
    desc: '英雄的照明半径 +30%（迷雾图上能照亮更远的地面怪）',
    apply: (g) => {
      g.mods.hero.lightMul *= 1.4;
    },
  },
  {
    id: 'battle_focus',
    name: '战斗专注',
    dir: 'hero',
    rarity: 'common',
    max: 3,
    tags: [],
    desc: '英雄站定不动 2 秒后伤害 +12%（可叠 3 层）',
    apply: (g) => {
      g.mods.hero.standDmg += 0.18;
    },
  },
  {
    id: 'second_wind',
    name: '再起',
    dir: 'hero',
    rarity: 'rare',
    max: 2,
    tags: ['guard'],
    desc: '英雄复活后 4 秒内攻速 +40%',
    apply: (g) => {
      g.mods.hero.reviveHaste += 0.4;
    },
  },
  {
    id: 'ult_charge',
    name: '蓄能',
    dir: 'hero',
    rarity: 'rare',
    max: 2,
    tags: ['speed'],
    desc: '大招冷却 -20%',
    apply: (g) => {
      g.mods.hero.ultCdMul *= 0.8;
    },
  },
  {
    id: 'hurt_dmg',
    name: '血偿',
    dir: 'hero',
    rarity: 'epic',
    max: 1,
    tags: ['guard'],
    desc: '英雄受到伤害后 4 秒内伤害 +30%',
    apply: (g) => {
      g.mods.hero.hurtDmg += 0.3;
    },
  },
  {
    id: 'combo',
    name: '连击',
    dir: 'hero',
    rarity: 'rare',
    max: 3,
    tags: ['speed'],
    desc: '连续击杀（3 秒内）每层伤害 +3%，最多 5 层',
    apply: (g) => {
      g.mods.hero.comboDmg += 0.05;
    },
  },
  {
    id: 'slow_aura',
    name: '压制领域',
    dir: 'hero',
    rarity: 'epic',
    max: 1,
    tags: ['ice'],
    desc: '英雄周围 150 内的敌人移速 -15%',
    apply: (g) => {
      g.mods.hero.slowAura = true;
    },
  },
  // —— 塔防（10）——
  {
    id: 'siege_ammo',
    name: '破城弹',
    dir: 'tower',
    rarity: 'rare',
    max: 2,
    tags: [],
    desc: '所有塔对 Boss 与精英的伤害 +15%',
    apply: (g) => {
      g.mods.tower.bossDmg += 0.2;
    },
  },
  {
    id: 'fuse_amp',
    name: '铸石',
    dir: 'tower',
    rarity: 'common',
    max: 3,
    tags: ['forge'],
    desc: '融合塔（融合过至少 1 层）伤害 +8%',
    apply: (g) => {
      g.mods.tower.fusedDmgMul *= 1.12;
    },
  },
  {
    id: 'recipe_master',
    name: '配方式',
    dir: 'tower',
    rarity: 'rare',
    max: 1,
    tags: ['forge'],
    desc: '配方塔的攻速 +15%',
    apply: (g) => {
      g.mods.tower.recipeRateMul *= 1.15;
    },
  },
  {
    id: 'trap_chain',
    name: '连锁陷阱',
    dir: 'tower',
    rarity: 'epic',
    max: 1,
    tags: [],
    desc: '传送陷阱 / 磁暴陷阱一次多推 1 个敌人',
    apply: (g) => {
      g.mods.tower.trapExtraTargets += 1;
    },
  },
  {
    id: 'poison_bloom',
    name: '疫病绽放',
    dir: 'tower',
    rarity: 'epic',
    max: 1,
    tags: ['poison'],
    desc: '中毒的敌人死亡时，向周围 110 范围炸出 60% 的剩余毒伤',
    apply: (g) => {
      g.mods.tower.poisonBurst = { radius: 110, dmgFrac: 0.6 };
    },
  },
  {
    id: 'frost_core',
    name: '霜核',
    dir: 'tower',
    rarity: 'rare',
    max: 2,
    tags: ['ice'],
    desc: '所有减速效果 +8%',
    apply: (g) => {
      g.mods.tower.slowBonus += 0.1;
    },
  },
  {
    id: 'ice_shard',
    name: '冰棱',
    dir: 'tower',
    rarity: 'common',
    max: 3,
    tags: ['ice'],
    desc: '冻结 / 减速持续时间 +0.2 秒',
    apply: (g) => {
      g.mods.tower.iceSlowDurBonus += 0.3;
    },
  },
  {
    id: 'wide_aura',
    name: '广域光环',
    dir: 'tower',
    rarity: 'rare',
    max: 2,
    tags: [],
    desc: '辅助塔的光环半径 +15%',
    apply: (g) => {
      g.mods.tower.supportRangeMul *= 1.2;
    },
  },
  {
    id: 'arrow_volley',
    name: '齐射',
    dir: 'tower',
    rarity: 'epic',
    max: 1,
    tags: ['speed'],
    desc: '箭塔与霜矢塔每次攻击有 25% 几率追加一支 60% 伤害的箭',
    apply: (g) => {
      g.mods.tower.arrowVolley += 0.35;
    },
  },
  {
    id: 'emp_overload',
    name: '过载',
    dir: 'tower',
    rarity: 'rare',
    max: 2,
    tags: ['speed'],
    desc: '电磁塔电弧额外跳 1 个目标',
    apply: (g) => {
      g.mods.tower.chainExtra += 1;
    },
  },
  // —— 资源（6）——
  {
    id: 'bounty_up',
    name: '悬赏',
    dir: 'econ',
    rarity: 'common',
    max: 3,
    tags: ['wealth'],
    desc: '击杀赏金 +12%',
    apply: (g) => {
      g.mods.econ.bountyMul *= 1.18;
    },
  },
  {
    id: 'wave_bonus',
    name: '结算红利',
    dir: 'econ',
    rarity: 'common',
    max: 3,
    tags: ['wealth'],
    desc: '每波结算额外 +22 金币',
    apply: (g) => {
      g.mods.econ.waveBonus += 30;
    },
  },
  {
    id: 'interest_up',
    name: '高利',
    dir: 'econ',
    rarity: 'rare',
    max: 2,
    tags: ['wealth'],
    desc: '利息率 +4%',
    apply: (g) => {
      g.mods.econ.interestRate += g.econDiv(0.05);
    },
  },
  {
    id: 'late_game',
    name: '后期发力',
    dir: 'econ',
    rarity: 'rare',
    max: 2,
    tags: ['wealth'],
    desc: '第二幕（第 11 波起）每波结算额外 +45 金币',
    apply: (g) => {
      g.mods.econ.lateBonus += g.econDiv(45);
    },
  },
  {
    id: 'wholesale',
    name: '批发',
    dir: 'econ',
    rarity: 'rare',
    max: 2,
    tags: ['wealth'],
    desc: '商店价格 -10%',
    apply: (g) => {
      g.mods.shop.priceMul *= 0.88;
    },
  },
  {
    id: 'slot_deed2',
    name: '扩建许可',
    dir: 'econ',
    rarity: 'epic',
    max: 1,
    tags: [],
    desc: '塔位上限 +1',
    apply: (g) => {
      g.mods.build.slotCap += 1;
    },
  },

  // ═══════════════ 锻造卡（12 张，0.42.0 · §6.6） ═══════════════
  // 它们**不进三个方向**：`rollDraft` 会给每次选卡 25% 的概率把其中一张换掉（替换制），
  // 所以抽卡结构（3 选 1 / 重随 / 锁定 / 跳过）完全不变 —— 加第 4 个方向等于每次选卡质量 +33%。
  {
    id: 'bp_frostarrow',
    name: '霜矢图纸',
    dir: 'forge',
    rarity: 'rare',
    max: 1,
    tags: ['forge'],
    desc: '解锁配方：霜矢塔（箭 + 冰）',
    apply: () => {},
  },
  {
    id: 'bp_plaguecannon',
    name: '瘟疫图纸',
    dir: 'forge',
    rarity: 'rare',
    max: 1,
    tags: ['forge'],
    desc: '解锁配方：瘟疫炮（炮 + 毒）',
    apply: () => {},
  },
  {
    id: 'bp_superconductor',
    name: '超导图纸',
    dir: 'forge',
    rarity: 'rare',
    max: 1,
    tags: ['forge'],
    desc: '解锁配方：超导塔（冰 + 电磁）',
    apply: () => {},
  },
  {
    id: 'bp_siege',
    name: '攻城图纸',
    dir: 'forge',
    rarity: 'rare',
    max: 1,
    tags: ['forge'],
    desc: '解锁配方：攻城炮（狙击 + 炮）',
    apply: () => {},
  },
  {
    id: 'bp_magtrap',
    name: '磁暴图纸',
    dir: 'forge',
    rarity: 'epic',
    max: 1,
    tags: ['forge'],
    desc: '解锁配方：磁暴陷阱（陷阱 + 电磁）',
    apply: () => {},
  },
  {
    id: 'bp_amplifier',
    name: '增幅图纸',
    dir: 'forge',
    rarity: 'epic',
    max: 1,
    tags: ['forge'],
    desc: '解锁配方：增幅形态（辅助 + 任意战斗塔）',
    apply: () => {},
  },
  {
    id: 'quench',
    name: '淬火',
    dir: 'forge',
    rarity: 'common',
    max: 3,
    tags: ['forge'],
    desc: '每次融合后，参与融合的塔伤害 +10%（可叠 3 层）',
    apply: () => {},
  },
  {
    id: 'ember',
    name: '余烬',
    dir: 'forge',
    rarity: 'rare',
    max: 1,
    tags: ['forge'],
    desc: '每次融合返还两座塔累计造价的 25%',
    apply: () => {},
  },
  {
    id: 'refold',
    name: '回炉',
    dir: 'forge',
    rarity: 'epic',
    max: 1,
    tags: ['forge'],
    desc: '配方塔可以拆解回两座源塔（限备战阶段、塔位为空）',
    apply: () => {},
  },
  {
    id: 'forge_resonance',
    name: '锻体共鸣',
    dir: 'forge',
    rarity: 'rare',
    max: 1,
    tags: ['forge'],
    desc: '每拥有 1 座融合塔，全部塔伤害 +4%',
    apply: () => {},
  },
  {
    id: 'frost_mastery',
    name: '霜矢精通',
    dir: 'forge',
    rarity: 'rare',
    max: 1,
    tags: ['forge'],
    towerOnly: 'frostarrow',
    desc: '霜矢塔的减速上限提到 60%',
    apply: () => {},
  },
  {
    id: 'plague_mastery',
    name: '瘟疫精通',
    dir: 'forge',
    rarity: 'rare',
    max: 1,
    tags: ['forge'],
    towerOnly: 'plaguecannon',
    desc: '瘟疫炮的毒层上限 +2',
    apply: () => {},
  },
];

export const CARD_BY_ID = Object.fromEntries(CARDS.map((c) => [c.id, c]));

/** 三个方向的显示名 */
export const DIR_NAME = {
  hero: '英雄强化',
  tower: '塔防强化',
  econ: '资源获取',
};

export const DIR_ORDER = ['hero', 'tower', 'econ'];

// ═══════════════════════════ 协同羁绊 ═══════════════════════════
//
// 每张卡可带 0–2 个标签。拥有「不同卡牌」数量达到门槛时激活对应档位，
// 激活是永久的（卡牌不会被移除），apply 只改 game.mods，与卡牌同一套约束。
//
// 门槛统一 2 / 3 的理由见 config.js 的 TAGS 注释：
// 标准局只有 11 次选卡，设计文档 §6.3 设想的 3 / 4 凑不满。

export const SYNERGIES = [
  {
    tag: 'forge',
    /** 第一个有 4 档的羁绊：锻造卡少，凑 4 张要专门去拿，所以给得必须够狠（§6.3） */
    tiers: [
      {
        need: 2,
        desc: '同调：融合不再要求同等级（可差 1 级）',
        apply: () => {},
      },
      {
        need: 3,
        desc: '熔铸：配方融合的结果额外 +1 级',
        apply: () => {},
      },
      {
        need: 4,
        desc: '神铸：融合塔的质变门槛 P≥5 → P≥4',
        apply: () => {},
      },
    ],
  },
  {
    tag: 'fire',
    tiers: [
      {
        need: 2,
        desc: '灼烧伤害 +50%',
        apply: (g) => {
          g.mods.tower.burnMul *= SYNERGY_FX.burnMul;
        },
      },
      {
        need: 3,
        desc: '灼烧中的敌人死亡时爆炸，对周围造成 50 点魔法伤害',
        apply: (g) => {
          g.mods.tower.burnExplode = true;
        },
      },
    ],
  },
  {
    tag: 'ice',
    tiers: [
      {
        need: 2,
        desc: '所有减速效果 +10%',
        apply: (g) => {
          g.mods.tower.slowBonus += SYNERGY_FX.slowBonus;
        },
      },
      {
        need: 3,
        desc: '被减速的敌人死亡时冻结周围敌人 1 秒',
        apply: (g) => {
          g.mods.tower.frostNova = true;
        },
      },
    ],
  },
  {
    tag: 'poison',
    tiers: [
      {
        need: 2,
        desc: '毒伤 +25%',
        apply: (g) => {
          g.mods.tower.poisonDmgMul *= SYNERGY_FX.poisonMul;
        },
      },
      {
        need: 3,
        desc: '毒层上限 +2',
        apply: (g) => {
          g.mods.tower.poisonMaxStacks += SYNERGY_FX.poisonStacks;
        },
      },
    ],
  },
  {
    tag: 'speed',
    tiers: [
      {
        need: 2,
        desc: '全体塔攻速 +8%',
        apply: (g) => {
          g.mods.tower.atkSpeedMul *= 1 + SYNERGY_FX.atkSpeed;
        },
      },
      {
        need: 3,
        desc: '全体塔攻速再 +8%，射程 +10%',
        apply: (g) => {
          g.mods.tower.atkSpeedMul *= 1 + SYNERGY_FX.atkSpeed;
          g.mods.tower.rangeMul *= 1 + SYNERGY_FX.range;
        },
      },
    ],
  },
  {
    tag: 'wealth',
    tiers: [
      {
        need: 2,
        desc: '利息上限 +30',
        apply: (g) => {
          g.mods.econ.interestCap += g.econDiv(SYNERGY_FX.interestCap);
        },
      },
      {
        need: 3,
        desc: '利息率 +5%',
        apply: (g) => {
          g.mods.econ.interestRate += g.econDiv(SYNERGY_FX.interestRate);
        },
      },
    ],
  },
  {
    tag: 'guard',
    tiers: [
      {
        need: 2,
        desc: '英雄最大生命 +20%',
        apply: (g) => {
          g.mods.hero.hpMul *= 1 + SYNERGY_FX.heroHp;
        },
      },
      {
        need: 3,
        desc: '英雄受到的伤害 -25%',
        apply: (g) => {
          g.mods.hero.dmgTakenMul *= SYNERGY_FX.heroDmgTaken;
        },
      },
    ],
  },
];

export const SYNERGY_BY_TAG = Object.fromEntries(SYNERGIES.map((s) => [s.tag, s]));
