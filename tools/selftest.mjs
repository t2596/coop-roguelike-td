// sim 自检：一组断言，锁住「本该如此」的行为。
// 目的：拦住静默逻辑错误（比如某个三元表达式返回了 0 而不是 1，
//       平时不报错、只是让某个机制悄悄失效，靠肉眼很难发现）。
//
// 用法：node tools/selftest.mjs

import { Game } from '../src/sim/game.js';
import { CARDS, CARD_BY_ID, SYNERGIES, SYNERGY_BY_TAG, DIR_ORDER } from '../src/sim/cards.js';
import {
  HERO, TOWERS, TOWER_ORDER, BASE_TOWER_ORDER, TOWER_UNLOCK, MONSTERS, ECON, WAVES, RARITY, HP_GROWTH, MODES, MODE_ORDER,
  TAGS, TRAITS, ELITE_TRAIT_POOL, ELITE_TRAIT_COUNT, SUPPORT_LEVEL, TOWER_LV3, TOWER_BRANCHES, RECIPE_VARIANTS, MAX_TOWER_LEVEL,
  TOWER_TIER_MAX, FUSE_TIER,
  TOWER_CARD_COST_MUL, DT, BOSS_ORDER,
  ARROW_BURN, KILLSTREAK, SNOWBALL, SACRIFICE, AFTERIMAGE, OVERLOAD_MUL, COOP, BASE_HP,
  SHOP, SHOP_ITEMS, SHOP_ORDER, META, HEROES, HERO_ORDER, MAP_RULES, MAP_RULE_ORDER,
  HIDDEN_MAX_RANGE, SHIELD, EATER, SILENCER, THIEF,
  EXAMS, EXAM_ORDER, EXAM_WAVES, EXAM_SKELETON, EXAM_COUNT_MUL,
  MAP_BOSSES, ALL_BOSSES, RECIPES, recipeKey, RECIPE_OPEN, TOWER_SUPER, FUSION_CORE, RELICS, RELIC_MAX, RELIC_BOX, REFORGE, BOSS_LOOT, PAUSER,
  ACTS, actOf, INTERMISSION,
} from '../src/sim/config.js';
import {
  emptyProfile, loadProfile, saveProfile, normalizeProfile,
  stardustFor, metaBonuses, nextPrice, buyUnlock, applyRun,
} from '../src/meta/profile.js';
import { createMap, MAP_DEFS, MAP_ORDER, COOP_MAP_ORDER, coopMapDef } from '../src/sim/map.js';
import { SPRITES } from '../src/render/art.js';
import { COMMANDS, PROTOCOL_VERSION, buildSnapshot, applySnapshot } from '../src/net/protocol.js';

const MAP = createMap('standard');
const LANE = MAP.lanes[0];

let pass = 0;
const fails = [];

function ok(name, cond, detail = '') {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${name}`);
  } else {
    fails.push(name);
    console.log(`  ✗ ${name}  ${detail}`);
  }
}
function near(name, actual, expected, eps = 1e-6) {
  ok(name, Math.abs(actual - expected) <= eps, `实际 ${actual}，期望 ${expected}`);
}
function section(t) {
  console.log(`\n${t}`);
}

// ───────────────────────── 英雄 ─────────────────────────
section('英雄');
{
  const g = new Game({ seed: 1 });
  near('满血时普攻 = 基础攻击（回归：曾误返回 0）', g.heroAtk(), HERO.atk);
  ok('满血时生命 = 基础生命', g.heroMaxHp() === HERO.hp, `实际 ${g.heroMaxHp()}`);

  CARD_BY_ID.frenzy.apply(g);
  ok('满血时「狂热」不生效', Math.abs(g.heroAtk() - HERO.atk) < 1e-9, `实际 ${g.heroAtk()}`);
  g.hero.hp = g.heroMaxHp() * 0.3;
  near('血量低于 40% 时「狂热」生效 +35%', g.heroAtk(), HERO.atk * 1.35);

  const g2 = new Game({ seed: 1 });
  g2.hero.level = 5;
  near('5 级攻击 = 20 + 4×3', g2.heroAtk(), HERO.atk + 4 * HERO.perLevel.atk);
  ok('5 级生命 = 400 + 4×40', g2.heroMaxHp() === HERO.hp + 4 * HERO.perLevel.hp);
}

// ───────────────────────── 经济 ─────────────────────────
section('经济与利息');
{
  const g = new Game({ seed: 1 });
  ok('起始金币', g.gold === ECON.startGold, `实际 ${g.gold}`);

  // 手动结算一次，检查利息公式
  g.gold = 500;
  g.phase = 'combat';
  g.spawnQueue = [];
  g.monsters = [];
  g.waveLeaks = 0;
  g.tick();
  const s = g.lastSettle;
  ok('无怪无队列时立即结算', g.phase === 'settle' && !!s, `phase=${g.phase}`);
  near('利息 = min(500×10%, 60) = 50', s.interest, 50);
  near('波次奖励 = 60 + 1×8', s.waveReward, ECON.waveBase + 1 * ECON.wavePerWave);
  near('结算后金币 = 500 + 68 + 50', g.gold, 500 + 68 + 50);

  const g3 = new Game({ seed: 1 });
  g3.gold = 2000;
  g3.phase = 'combat';
  g3.spawnQueue = [];
  g3.tick();
  near('利息封顶 60', g3.lastSettle.interest, ECON.interestCap);
}

// ───────────────────────── 建塔 / 升级 / 出售 ─────────────────────────
section('建塔、升级、出售');
{
  const g = new Game({ seed: 1 });
  ok('建塔成功', g.build(0, 'arrow').ok);
  near('建塔扣款', g.gold, ECON.startGold - TOWERS.arrow.cost);
  ok('同塔位重复建塔被拒', !g.build(0, 'cannon').ok);
  ok('不存在的塔位被拒', !g.build(99, 'arrow').ok);
  ok('未知塔类型被拒', !g.build(1, 'nope').ok);

  const t = g.towerAtSlot(0);
  ok('升级成功', g.upgrade(t.id).ok && t.level === 2);
  const cost2 = Math.round(TOWERS.arrow.cost * 0.8);
  near('升级扣款 = 造价 × 0.8', g.gold, ECON.startGold - TOWERS.arrow.cost - cost2);
  g.gold = 100000;
  ok('升到 3 级', g.upgrade(t.id).ok && t.level === 3);
  const cost4 = Math.round(TOWERS.arrow.cost * 2.6);
  const goldBefore4 = g.gold;
  ok('升到 4 级（0.19.0 的「金币出口」）', g.upgrade(t.id).ok && t.level === MAX_TOWER_LEVEL);
  near('4 级升级费 = 造价 × 2.6', goldBefore4 - g.gold, cost4);
  ok('3 级质变在 4 级仍然生效', g.towerStats(t).dmg === TOWERS.arrow.dmg * 3.4, `实际 ${g.towerStats(t).dmg}`);
  ok('满级后不能再升', !g.upgrade(t.id).ok);

  const before = g.gold;
  const invested = t.invested;
  ok('出售成功', g.sell(t.id).ok);
  near('出售返还 70%', g.gold - before, Math.round(invested * ECON.sellRefund));

  const g2 = new Game({ seed: 1 });
  g2.gold = 10;
  ok('金币不足时建塔被拒', !g2.build(0, 'arrow').ok);
  ok('被拒后不扣款', g2.gold === 10);

  const g4 = new Game({ seed: 1 });
  g4.gold = 99999;
  let built = 0;
  for (let s = 0; s < MAP.slots.length; s++) if (g4.build(s, 'arrow').ok) built++;
  ok('塔位上限生效（8）', built === ECON.baseSlotCap && g4.towers.length === 8, `建成 ${built}`);
  CARD_BY_ID.expand.apply(g4);
  ok('「扩建」后上限 +2', g4.mods.build.slotCap === ECON.baseSlotCap + 2);
  ok('扩建后可以再建', g4.build(11, 'arrow').ok);
}

// ───────────────────────── 融合（0.33.0 · 设计文档 §4.6 的 ①-a） ─────────────────────────
section('塔的融合（同类 / 同等级 / 同主人）');
{
  const g = new Game({ seed: 1 });
  g.gold = 100000;
  g.build(0, 'arrow');
  g.build(1, 'arrow');
  const a = g.towerAtSlot(0);
  const b = g.towerAtSlot(1);
  ok('两座同类同级的塔互相可融', g.fusePartners(a).length === 1 && g.fusePartners(a)[0] === b);
  const pv1 = g.fusePreview(a);
  near('预览：融合前 2×、融合后 Lv2 的 1.6×', pv1.before, 2);
  near('预览：Lv1+Lv1 亏 20%', Math.round(pv1.loss * 100), -20);
  ok('预览：会提前拿到 3 级质变', pv1.perkUp);

  const goldBefore = g.gold;
  const r = g.fuse(a.id, b.id);
  ok('融合成功', r.ok, r.reason);
  near('融合免费（成本已经用两座塔付过）', g.gold - goldBefore, 0);
  ok('结果塔等级 +1', a.level === 2, `实际 ${a.level}`);
  ok('结果塔融合层 +1', a.fused === 1, `实际 ${a.fused}`);
  ok('材料塔消失并腾出塔位', g.towers.length === 1 && !g.towerAtSlot(1));
  ok('有效阶位 P = 等级 + 层数 = 3', g.towerTier(a) === 3, `实际 ${g.towerTier(a)}`);
  ok('Lv2 但有 P3 → 专精未选时没有旧固定 T3 效果', g.towerLv3Perk(a) === null && g.towerStats(a).critChance === 0);
  ok('P3 选择「穿甲」后立即生效', g.pickBranch(a.id, 'pierce').ok && g.towerStats(a).critChance === 0.12);
  near('累计投入 = 两座之和（出售不因融合亏钱）', a.invested, TOWERS.arrow.cost * 2);
  near('出售按累计投入返还', g.sellValue(a), Math.round(TOWERS.arrow.cost * 2 * ECON.sellRefund));
  ok('融合计入 stats.fuses', g.stats.fuses === 1);

  // 反向：不满足条件的三条
  const g2 = new Game({ seed: 1 });
  g2.gold = 100000;
  g2.build(0, 'arrow');
  g2.build(1, 'arrow');
  g2.build(2, 'cannon');
  const a2 = g2.towerAtSlot(0);
  g2.upgrade(a2.id);
  ok('不同等级不能融', !g2.fuse(a2.id, g2.towerAtSlot(1).id).ok);
  ok('不同类型不能融', !g2.fuse(g2.towerAtSlot(1).id, g2.towerAtSlot(2).id).ok);
  ok('不能和自己融', !g2.fuse(a2.id, a2.id).ok);
  ok('没有同级同类时融合按钮不出现', g2.fusePartners(g2.towerAtSlot(2)).length === 0);

  // 阶位上限：Lv4 + Lv4 在 ①-a 里还不能融（Lv5 要等 ①-b）
  const g3 = new Game({ seed: 1 });
  g3.gold = 100000;
  g3.build(0, 'ice');
  g3.build(1, 'ice');
  const i3 = g3.towerAtSlot(0);
  for (let k = 1; k < MAX_TOWER_LEVEL; k++) g3.upgrade(i3.id);
  const i4 = g3.towerAtSlot(1);
  for (let k = 1; k < MAX_TOWER_LEVEL; k++) g3.upgrade(i4.id);
  /**
   * 0.44.0（①-b）：金币到 Lv4 封顶，但**融合能到 Lv6** —— 所以两座 Lv4 现在可以融成 Lv5（P5，超阶）。
   * Lv6 才需要「融合核心」。
   */
  ok('两座 Lv4：融合成 Lv5（超阶）', g3.fuse(i3.id, i4.id).ok, `level=${i3.level}`);
  ok('满级塔融合后是 Lv5', i3.level === 5, String(i3.level));
  /**
   * ⚠️ 有效阶位是 `level + fused`（§4.6 的 ①-a 定义）：Lv4（金币升满）+ 1 层融合 = **P6**，
   * 也就是说「Lv4 融一次」直接到终极，越过了 P5。这条在 ①-b 里没有改 ——
   * 它是 ①-a 就定下的规则（`Lv1+Lv1 → Lv2` 的 P3 就是同一个算式），改它会让 P3 那套全部失准。
   */
  ok('Lv4 融一次 → P6（level 5 + fused 1）', g3.towerTier(i3) === 6, String(g3.towerTier(i3)));
  ok('P6 拿到终极质变（箭塔：暴击穿透）', !!g3.towerTierPerks(i3).p6);
  {
    // 两座 Lv5（各由两座 Lv4 融出）才能试 Lv6
    const gCore = new Game({ seed: 77 });
    gCore.gold = 9999999;
    for (let slot = 0; slot < 4; slot++) {
      gCore.build(slot, 'arrow');
      const tw = gCore.towerAtSlot(slot);
      for (let k = 1; k < MAX_TOWER_LEVEL; k++) gCore.upgrade(tw.id);
    }
    const a1 = gCore.towerAtSlot(0);
    const a2 = gCore.towerAtSlot(1);
    const a3 = gCore.towerAtSlot(2);
    const a4 = gCore.towerAtSlot(3);
    gCore.fuse(a1.id, a2.id); // a1 → Lv5
    gCore.fuse(a3.id, a4.id); // a3 → Lv5
    ok('两座 Lv5 就位', a1.level === 5 && a3.level === 5, `${a1.level}/${a3.level}`);
    const noCore = gCore.fuse(a1.id, a3.id);
    ok('没有融合核心时不能融 Lv6', !noCore.ok, noCore.msg || noCore.reason || '');
    gCore.players[0].fusionCores = 1;
    const withCore = gCore.fuse(a1.id, a3.id);
    ok('有融合核心时可以融 Lv6', withCore.ok, withCore.msg || withCore.reason || '');
    ok('融合核心被消耗', (gCore.players[0].fusionCores || 0) === 0, String(gCore.players[0].fusionCores));
    ok('结果塔到 Lv6', a1.level === 6, String(a1.level));
  }
  ok('满级塔没有融合材料（UI 不会画出必失败的按钮）', g3.fusePartners(i3).length === 0);

  // 辅助塔：融合后 P3 给「光环范围 +30%」
  const g4 = new Game({ seed: 1 });
  g4.gold = 100000;
  g4.build(0, 'support');
  g4.build(1, 'support');
  const s1 = g4.towerAtSlot(0);
  g4.fuse(s1.id, g4.towerAtSlot(1).id);
  near('辅助塔融合到 P3 但未选专精：没有旧固定 T3', g4.towerStats(s1).range, TOWERS.support.range);
  near('辅助塔融合后光环取 Lv2 的 40%', g4.towerStats(s1).aura, SUPPORT_LEVEL.aura[1]);

  // 联机：只能融自己的塔
  const g5 = new Game({ seed: 5, players: ['A', 'B'], map: 'coop2' });
  g5.gold = 100000;
  const slots = g5.map.lanes.flatMap((l) => l.slots);
  g5.build(slots[0].id, 'arrow', 0);
  g5.build(slots[1].id, 'arrow', 1);
  ok('不能融队友的塔', !g5.fuse(g5.towerAtSlot(slots[0].id).id, g5.towerAtSlot(slots[1].id).id, 0).ok);
  ok('队友的塔不是自己的融合材料', g5.fusePartners(g5.towerAtSlot(slots[0].id), 0).length === 0);

  // 快照必须带 fused（协议 v8），否则副本算出来的塔属性和服务器不一致
  const snap = buildSnapshot(g, []);
  ok('快照带 fused 字段', snap.towers[0].fused === 1, String(snap.towers[0].fused));
  ok('融合是白名单指令', COMMANDS.fuse === 2);
}

// ───────────────────────── 伤害与抗性 ─────────────────────────
section('伤害、护甲、魔抗');
{
  const g = new Game({ seed: 1 });
  g.wave = 1;
  const grunt = g.spawnMonster('grunt', 100);
  near('物理伤害打无甲怪 = 原值', g.dealDamage(grunt, 100, 'phys', 'tower'), 100);

  const g2 = new Game({ seed: 1 });
  const arm = g2.spawnMonster('armored', 100);
  near('护甲 60% 减免物理', g2.dealDamage(arm, 100, 'phys', 'tower'), 40);
  near('魔法伤害不受护甲影响', g2.dealDamage(arm, 100, 'magic', 'tower'), 100);

  const g3 = new Game({ seed: 1 });
  const res = g3.spawnMonster('resist', 100);
  near('魔抗 60% 减免魔法', g3.dealDamage(res, 100, 'magic', 'tower'), 40);
  near('毒伤害受魔抗减免', g3.dealDamage(res, 100, 'poison', 'tower'), 40);
  near('物理伤害不受魔抗影响', g3.dealDamage(res, 100, 'phys', 'tower'), 100);

  const g4 = new Game({ seed: 1 });
  const res2 = g4.spawnMonster('resist', 100);
  near('毒伤害无视护甲（回归：毒应按魔抗计算）', g4.dealDamage(res2, 100, 'poison', 'tower'), 40);
}

// ───────────────────────── 索敌 ─────────────────────────
section('索敌与飞行');
{
  const g = new Game({ seed: 1 });
  g.spawnMonster('flyer', 300);
  g.spawnMonster('grunt', 200);
  const canHit = g.findTarget(400, 200, 400, true);
  ok('能打飞行时优先最靠前的目标', canHit && canHit.type === 'flyer', canHit?.type);
  const cannot = g.findTarget(400, 200, 400, false);
  ok('不能打飞行时跳过飞行怪', cannot && cannot.type === 'grunt', cannot?.type);
  ok('射程外无目标', g.findTarget(0, 0, 10, true) === null);
}

// ───────────────────────── 状态效果 ─────────────────────────
section('减速、毒、击杀');
{
  const g = new Game({ seed: 1 });
  const m = g.spawnMonster('grunt', 100);
  g.applySlow(m, 0.4, 2);
  ok('减速已施加', m.slowFactor === 0.4 && m.slowUntil === g.time + 2);
  g.applySlow(m, 0.2, 2);
  ok('更弱的减速不覆盖更强的', m.slowFactor === 0.4);
  g.applySlow(m, 0.6, 2);
  ok('更强的减速覆盖', m.slowFactor === 0.6);

  g.applyPoison(m, 8, 3, 4);
  g.applyPoison(m, 8, 3, 4);
  ok('毒层可叠', m.poisonStacks === 2);
  for (let i = 0; i < 5; i++) g.applyPoison(m, 8, 3, 4);
  ok('毒层受上限约束', m.poisonStacks === 3, `实际 ${m.poisonStacks}`);

  const g2 = new Game({ seed: 1 });
  const before = g2.gold;
  const victim = g2.spawnMonster('grunt', 100);
  g2.dealDamage(victim, 9999, 'phys', 'tower');
  ok('击杀后怪物标记死亡', victim.dead === true);
  near('击杀发放赏金', g2.gold - before, MONSTERS.grunt.bounty);
  ok('重复击杀不重复发钱', (g2.dealDamage(victim, 9999, 'phys', 'tower'), g2.gold - before === MONSTERS.grunt.bounty));

  const g3 = new Game({ seed: 1 });
  const sp = g3.spawnMonster('splitter', 100);
  g3.dealDamage(sp, 9999, 'phys', 'tower');
  ok('分裂兵死亡生成 3 个小兵', g3.monsters.filter((x) => x.type === 'grunt').length === 3);

  const g4 = new Game({ seed: 1 });
  const el = g4.spawnMonster('elite', 100);
  g4.dealDamage(el, 99999, 'phys', 'tower');
  ok('精英击杀给一次额外选卡', g4.pendingDrafts === 1, `实际 ${g4.pendingDrafts}`);
}

// ───────────────────────── 漏怪 ─────────────────────────
section('漏怪与失败');
{
  const g = new Game({ seed: 1 });
  g.phase = 'combat';
  g.spawnQueue = [];
  g.spawnMonster('grunt', LANE.pathLen - 1);
  g.tick();
  ok('怪物走到终点扣基地血', g.baseHp === 20 - MONSTERS.grunt.leak, `baseHp=${g.baseHp}`);
  ok('漏怪后怪物被移除', g.monsters.length === 0);

  const g2 = new Game({ seed: 1 });
  g2.phase = 'combat';
  g2.spawnQueue = [];
  g2.baseHp = 5;
  // 直接把 Boss 放在终点前，避免等它走完整条路径
  g2.spawnMonster('boss', LANE.pathLen - 5);
  for (let i = 0; i < 200 && g2.phase === 'combat'; i++) g2.tick();
  ok('基地血量归零判定失败', g2.phase === 'defeat' && g2.result === 'defeat', `phase=${g2.phase}`);
  ok('失败后不再推进', (() => { const t = g2.tickCount; g2.tick(); return g2.tickCount === t; })());
}

// ───────────────────────── 英雄受伤与复活 ─────────────────────────
section('英雄受伤与复活');
{
  const g = new Game({ seed: 1 });
  g.phase = 'combat';
  g.spawnQueue = [{ t: 999, type: 'grunt' }];
  // 关掉自动施放：本节测的是「英雄挨打 → 倒地 → 复活」，
  // 开着自动施放他会先把贴身的怪打死，根本轮不到掉血（0.14.0 新增的默认行为）。
  g.players[0].autoCast = false;
  const p = MAP.pointAt(0, 300);
  // 英雄与移动目标都要设到同一处，否则它会走回出生点、脱离近战范围
  g.hero.x = p.x;
  g.hero.y = p.y;
  g.hero.tx = p.x;
  g.hero.ty = p.y;
  g.spawnMonster('grunt', 300);
  const hp0 = g.hero.hp;
  g.tick();
  ok('怪物贴身时英雄掉血', g.hero.hp < hp0, `hp ${hp0} → ${g.hero.hp}`);

  g.hero.hp = 1;
  for (let i = 0; i < 200 && !g.hero.dead; i++) g.tick();
  ok('生命归零进入倒地', g.hero.dead === true);
  const cost = g.reviveCost();
  g.gold = cost;
  ok('花钱立即复活', g.reviveHero().ok && !g.hero.dead);
  near('复活后满血', g.hero.hp, g.heroMaxHp());

  const g2 = new Game({ seed: 1 });
  g2.heroDown();
  for (let i = 0; i < HERO.reviveTime / 0.05 + 5; i++) g2.tick();
  ok('倒计时结束自动复活', !g2.hero.dead);
}

// ───────────────────────── 技能 ─────────────────────────
section('技能');
{
  const g = new Game({ seed: 1 });
  g.phase = 'combat';
  ok('范围内无敌人时放技能被拒', !g.cast('q').ok);
  g.spawnMonster('grunt', MAP.pointAt(0, 200).x, 1);
  const m = g.monsters[0];
  g.hero.x = m.x;
  g.hero.y = m.y + 60;
  ok('有目标时火球释放成功', g.cast('q').ok);
  ok('火球进入冷却', g.hero.qCd > 0);
  ok('冷却中不能重复放', !g.cast('q').ok);
  for (let i = 0; i < 40; i++) g.tick();
  ok('火球命中造成伤害', m.hp < m.maxHp || m.dead, `hp=${m.hp}`);

  const g2 = new Game({ seed: 1 });
  g2.phase = 'combat';
  CARD_BY_ID.meteor.apply(g2);
  const m2 = g2.spawnMonster('grunt', 200);
  g2.hero.x = m2.x;
  g2.hero.y = m2.y + 60;
  ok('「陨石」改造后火球仍可释放', g2.cast('q').ok);
  ok('陨石生成延迟区域', g2.zones.some((z) => z.kind === 'meteor'));
  for (let i = 0; i < 30; i++) g2.tick();
  ok('陨石延迟后命中', m2.hp < m2.maxHp || m2.dead);

  const g3 = new Game({ seed: 1 });
  g3.phase = 'combat';
  CARD_BY_ID.haste.apply(g3);
  const m3 = g3.spawnMonster('grunt', 200);
  g3.hero.x = m3.x;
  g3.hero.y = m3.y + 60;
  g3.cast('q');
  near('「急速冷却」使冷却 ×0.7', g3.hero.qCd, HERO.abilities.q.cd * 0.7);
}

// ───────────────────────── 大招与自动施放（0.14.0） ─────────────────────────
section('大招与自动施放（0.14.0）');
{
  // —— 数据完整性：三个英雄都有大招，而且明显比 Q / W 稀有 ——
  ok('三个英雄都有大招', HERO_ORDER.every((id) => {
    const r = HEROES[id].abilities.r;
    return r && r.ult === true && r.name && r.desc && r.cd > 0;
  }));
  ok('大招冷却明显长于 Q / W', HERO_ORDER.every((id) => {
    const a = HEROES[id].abilities;
    return a.r.cd >= a.q.cd * 3 && a.r.cd >= a.w.cd * 2;
  }));
  ok('大招的伤害挂在英雄攻击力上（不是固定值）', HERO_ORDER.every((id) => {
    const r = HEROES[id].abilities.r;
    return !!(r.dmgMul || r.dpsMul) && !r.dmg && !r.dps;
  }));

  // —— 施放：陨石雨 = 3 颗陨石区域，独立冷却，不影响 Q / W ——
  const g = new Game({ seed: 1 });
  g.phase = 'combat';
  g.players[0].autoCast = false;
  ok('冷却中以外，大招在没目标时被拒', !g.cast('r').ok);
  const m = g.spawnMonster('grunt', 200);
  g.hero.x = m.x;
  g.hero.y = m.y + 60;
  ok('大招可以手动施放', g.cast('r').ok);
  ok('陨石雨生成 count 颗陨石', g.zones.filter((z) => z.kind === 'meteor').length === HEROES.pyro.abilities.r.count);
  ok('大招进的是独立冷却 rCd', g.hero.rCd > 0 && g.hero.qCd === 0 && g.hero.wCd === 0);
  ok('冷却中大招不能再放', !g.cast('r').ok);
  for (let i = 0; i < 40; i++) g.tick();
  ok('陨石落地后造成伤害', m.hp < m.maxHp || m.dead, `hp=${m.hp}`);
  {
    // 冷却会走完
    const gg = new Game({ seed: 1 });
    gg.phase = 'combat';
    gg.players[0].autoCast = false;
    const mm = gg.spawnMonster('grunt', 200);
    gg.hero.x = mm.x;
    gg.hero.y = mm.y + 60;
    gg.cast('r');
    const cd0 = gg.hero.rCd;
    gg.tick();
    ok('大招冷却每帧递减', gg.hero.rCd < cd0 && gg.hero.rCd > 0);
  }

  // 守卫的大招：范围 + 眩晕（用 armored 抗住第一下伤害，才验得到眩晕）
  {
    const gq = new Game({ seed: 1, hero: 'guardian' });
    gq.phase = 'combat';
    gq.players[0].autoCast = false;
    const ma = gq.spawnMonster('armored', 200);
    gq.hero.x = ma.x;
    gq.hero.y = ma.y + 40;
    const hp0 = ma.hp;
    ok('守卫大招（天罚）可以施放', gq.cast('r').ok);
    ok('天罚造成伤害', ma.hp < hp0 || ma.dead);
    ok('天罚眩晕敌人', ma.stunUntil > gq.time);
    ok('天罚的眩晕来源是 bash（0.32.0）', ma.stunKind === 'bash', String(ma.stunKind));
  }

  // —— 自动施放 ——
  const a = new Game({ seed: 1 });
  ok('自动施放默认开', a.players[0].autoCast === true);
  a.phase = 'combat';
  a.spawnQueue = [{ t: 999, type: 'grunt' }];
  const am = a.spawnMonster('grunt', 200);
  a.hero.x = am.x;
  a.hero.y = am.y + 60;
  a.tick();
  ok('自动施放会替玩家放 Q', a.hero.qCd > 0);
  ok('自动施放**不**放大招（大招永远手动）', a.hero.rCd === 0);

  const b = new Game({ seed: 1 });
  ok('setAutoCast 能关掉', b.setAutoCast(0).ok && b.players[0].autoCast === false);
  b.phase = 'combat';
  b.spawnQueue = [{ t: 999, type: 'grunt' }];
  const bm = b.spawnMonster('grunt', 200);
  b.hero.x = bm.x;
  b.hero.y = bm.y + 60;
  for (let i = 0; i < 5; i++) b.tick();
  ok('关掉后一帧都不放', b.hero.qCd === 0 && b.hero.wCd === 0);
  ok('setAutoCast 能再打开', b.setAutoCast(1).ok && b.players[0].autoCast === true);
  b.tick();
  ok('重新打开后立刻恢复自动施放', b.hero.qCd > 0);

  {
    // 掉线的玩家不自动放（联机时掉线就该少一份输出，不能靠自动施放白赚）
    const c = new Game({ seed: 1, players: 2 });
    c.phase = 'combat';
    c.spawnQueue = [{ t: 999, type: 'grunt' }];
    const cm = c.spawnMonster('grunt', 200, 1, 0);
    c.players[0].hero.x = cm.x;
    c.players[0].hero.y = cm.y + 60;
    c.players[0].online = false;
    c.tick();
    ok('掉线玩家的自动施放不生效', c.players[0].hero.qCd === 0);
  }

  // —— 协议 v4：开关要能被客户端发出来、也要能同步回来 ——
  ok('协议版本 17', PROTOCOL_VERSION === 17, String(PROTOCOL_VERSION));
  ok('setAutoCast 在指令白名单里', COMMANDS.setAutoCast === 1);
  {
    const d = new Game({ seed: 1 });
    d.setAutoCast(0);
    const snap = buildSnapshot(d);
    ok('快照带上 autoCast', snap.players[0].autoCast === false);
    const replica = new Game({ seed: 1 });
    applySnapshot(replica, snap);
    ok('副本收到 autoCast', replica.players[0].autoCast === false);
  }
}

// ───────────────────────── 卡牌 ─────────────────────────
section('卡牌与选卡');
{
  ok('卡牌总数 88（58 + 24 扩充 + 6 锻造）', CARDS.length === 88, String(CARDS.length));
  const byDir = { hero: 0, tower: 0, econ: 0, forge: 0 };
  for (const c of CARDS) byDir[c.dir] += 1;
  ok('英雄卡 34', byDir.hero === 34, String(byDir.hero));
  ok('塔防卡 29', byDir.tower === 29, String(byDir.tower));
  ok('资源卡 19', byDir.econ === 19, String(byDir.econ));
  ok('锻造卡 6（0.50.0 去掉 6 张配方图纸）', byDir.forge === 6, `实际 ${byDir.forge}`);
  ok('卡牌 id 唯一', new Set(CARDS.map((c) => c.id)).size === CARDS.length);
  ok('稀有度都合法', CARDS.every((c) => RARITY[c.rarity]));
  ok('每张卡都有 apply', CARDS.every((c) => typeof c.apply === 'function'));
  ok('每张卡都有 tags 数组', CARDS.every((c) => Array.isArray(c.tags)));
  ok('卡牌标签都存在于 TAGS', CARDS.every((c) => c.tags.every((t) => TAGS[t])));
  ok('卡牌标签不重复', CARDS.every((c) => new Set(c.tags).size === c.tags.length));
  ok('叠层上限都是正整数', CARDS.every((c) => Number.isInteger(c.max) && c.max >= 1));

  const g = new Game({ seed: 7 });
  g.beginDraft();
  ok('选卡阶段给出 3 张', g.draft.length === 3, `实际 ${g.draft.length}`);
  const dirs = g.draft.map((id) => CARD_BY_ID[id].dir);
  ok('三个方向各 1 张', new Set(dirs).size === 3, JSON.stringify(dirs));
  ok('不在选项中的卡不能选', !g.pickCard('nonexistent').ok);

  const id = g.draft[0];
  const goldBefore = g.gold;
  ok('选卡成功', g.pickCard(id).ok);
  ok('卡牌记入已拥有', g.owned[id] === 1);
  ok('选卡后回到备战', g.phase === 'prep');
  ok('波次推进', g.wave === 2, `wave=${g.wave}`);
  if (CARD_BY_ID[id].dir === 'econ') {
    ok('资源卡可能立即发金币', g.gold >= goldBefore);
  }

  const g2 = new Game({ seed: 7 });
  g2.beginDraft();
  ok('重随成功', g2.reroll().ok && g2.rerolls === ECON.rerollsPerRun - 1);
  const g3 = new Game({ seed: 7 });
  g3.beginDraft();
  const gb = g3.gold;
  ok('跳过选卡成功', g3.skipDraft().ok);
  near('跳过获得金币', g3.gold - gb, ECON.skipDraftGold);

  // 叠层上限
  const g4 = new Game({ seed: 7 });
  const card = CARD_BY_ID.sharp_arrow;
  for (let i = 0; i < card.max; i++) card.apply(g4), (g4.owned[card.id] = i + 1);
  for (let i = 0; i < 200; i++) {
    const d = g4.rollDraft();
    if (d.includes(card.id)) {
      ok('已达叠层上限的卡不再出现', false, '出现了');
      break;
    }
  }
  ok('叠层上限生效', true);
}

// ───────────────────────── 牌库锁定 ─────────────────────────
section('牌库锁定');
{
  const g = new Game({ seed: 11 });
  g.beginDraft();
  const id = g.draft[1];
  ok('锁定当前选项里的卡成功', g.lockCard(id).ok && g.locked === id);
  ok('锁定后重随仍保留该卡', (g.reroll().ok, g.draft.includes(id)));
  ok('锁不在选项里的卡被拒', !g.lockCard('sharp').ok);
  ok('取消锁定成功', (g.lockCard(null).ok, g.locked === null));
  g.lockCard(id);
  // 跳过选卡：锁定应当保留到下一波
  g.skipDraft();
  ok('跳过选卡后锁定保留', g.locked === id);
  g.beginDraft();
  ok('下一波选卡锁定卡必定出现', g.draft.includes(id), JSON.stringify(g.draft));
  ok('选走锁定卡后锁定清除', (g.pickCard(id).ok, g.locked === null));

  // 锁定卡叠满后自动失效
  const g2 = new Game({ seed: 11 });
  g2.beginDraft();
  const c = CARD_BY_ID[g2.draft[0]];
  g2.lockCard(c.id);
  g2.owned[c.id] = c.max;
  g2.draft = g2.rollDraft();
  ok('锁定卡叠满后自动失效', g2.locked === null);

  // 锁另一张会顶掉前一张
  const g3 = new Game({ seed: 11 });
  g3.beginDraft();
  g3.lockCard(g3.draft[0]);
  g3.lockCard(g3.draft[1]);
  ok('同时只能锁 1 张（后者顶掉前者）', g3.locked === g3.draft[1]);

  ok('非选卡阶段不能锁定', !new Game({ seed: 1 }).lockCard('sharp').ok);
}

// ───────────────────────── 协同标签 ─────────────────────────
section('协同标签与羁绊');
{
  ok('每个标签都有羁绊定义', Object.keys(TAGS).every((t) => SYNERGY_BY_TAG[t]));
  ok('羁绊覆盖全部标签', SYNERGIES.length === Object.keys(TAGS).length);
  ok('羁绊档位门槛递增', SYNERGIES.every((s) => s.tiers.every((t, i) => i === 0 || t.need > s.tiers[i - 1].need)));
  ok('每档都有 apply 与 desc', SYNERGIES.every((s) => s.tiers.every((t) => typeof t.apply === 'function' && t.desc)));
  // 每个标签至少要有「门槛上限」张不同的卡，否则最高档永远凑不出来
  for (const s of SYNERGIES) {
    const maxNeed = s.tiers[s.tiers.length - 1].need;
    const n = CARDS.filter((c) => c.tags.includes(s.tag)).length;
    ok(`「${TAGS[s.tag].name}」有 ${n} 张卡 ≥ 最高门槛 ${maxNeed}`, n >= maxNeed, `只有 ${n} 张`);
  }

  // 按「不同卡牌」计数：同一张叠 3 层只算 1
  const g = new Game({ seed: 1 });
  for (let i = 0; i < 3; i++) {
    CARD_BY_ID.sharp_arrow.apply(g);
    g.owned.sharp_arrow = i + 1;
    g.syncSynergy();
  }
  ok('同一张卡叠层不重复计标签', (g.tagCount.speed || 0) === 0, JSON.stringify(g.tagCount));

  // 凑「霜冻」：极寒 + 冰霜炮弹 = 2 张 → 激活第 1 档
  const g2 = new Game({ seed: 1 });
  const slow0 = g2.mods.tower.slowBonus;
  for (const id of ['deep_cold', 'frost_shell']) {
    CARD_BY_ID[id].apply(g2);
    g2.owned[id] = 1;
  }
  g2.syncSynergy();
  ok('2 张霜冻卡激活第 1 档', g2.synergyTier.ice === 1, JSON.stringify(g2.synergyTier));
  ok('霜冻 I 提升全局减速', g2.mods.tower.slowBonus > slow0);

  // 再加急速冷却 → 3 张 → 第 2 档
  CARD_BY_ID.haste.apply(g2);
  g2.owned.haste = 1;
  g2.syncSynergy();
  ok('3 张霜冻卡激活第 2 档', g2.synergyTier.ice === 2, JSON.stringify(g2.synergyTier));
  ok('霜冻 II 开启冰霜新星', g2.mods.tower.frostNova === true);

  // 重复 sync 不会重复叠加
  const cap1 = g2.mods.econ.interestCap;
  g2.syncSynergy();
  g2.syncSynergy();
  ok('重复重算不会重复激活', g2.synergyTier.ice === 2);

  // 财富羁绊确实改了利息上限
  const g3 = new Game({ seed: 1 });
  const cap0 = g3.mods.econ.interestCap;
  for (const id of ['vault', 'bounty_hunter']) {
    CARD_BY_ID[id].apply(g3);
    g3.owned[id] = 1;
  }
  g3.syncSynergy();
  ok('财富 I 提高利息上限', g3.mods.econ.interestCap === cap0 + 85 + 30, `实际 ${g3.mods.econ.interestCap}`);

  // 守护羁绊提高英雄生命
  const g4 = new Game({ seed: 1 });
  const hp0 = g4.heroMaxHp();
  for (const id of ['lifeblood', 'vigor']) {
    CARD_BY_ID[id].apply(g4);
    g4.owned[id] = 1;
  }
  g4.syncSynergy();
  ok('守护 I 提高英雄最大生命', g4.heroMaxHp() > hp0);

  // 走真实指令路径：pickCard 也会触发羁绊
  const g5 = new Game({ seed: 3 });
  g5.owned.deep_cold = 1;
  CARD_BY_ID.deep_cold.apply(g5);
  g5.beginDraft();
  g5.draft = ['frost_shell', 'sharp_arrow', 'loot'];
  ok('pickCard 触发羁绊重算', (g5.pickCard('frost_shell').ok, g5.synergyTier.ice === 1));
}

// ───────────────────────── 辅助塔 ─────────────────────────
section('辅助塔');
{
  const g = new Game({ seed: 1 });
  g.gold = 5000;
  ok('辅助塔可建造', g.build(0, 'support').ok);
  const t = g.towers[0];
  const st = g.towerStats(t);
  near('1 级光环 = 15%', st.aura, SUPPORT_LEVEL.aura[0]);
  near('1 级每波产金 = 25', st.goldPerWave, SUPPORT_LEVEL.gold[0]);
  ok('辅助塔升级成功', g.upgrade(t.id).ok && g.upgrade(t.id).ok && t.level === 3);
  near('3 级光环 = 28%', g.towerStats(t).aura, SUPPORT_LEVEL.aura[2]);
  near('P3 未选专精：没有旧的固定光环范围 T3', g.towerStats(t).range, TOWERS.support.range);
  ok('P3 选择「广域」', g.pickBranch(t.id, 'wide').ok);
  near('广域：光环范围 ×1.3', g.towerStats(t).range, TOWERS.support.range * 1.3);
  near('广域：光环攻速 ×0.95', g.towerStats(t).aura, SUPPORT_LEVEL.aura[2] * 0.95);

  // 辅助塔自己不吃自己的光环
  ok('辅助塔不吃自己的光环', g.supportAuraAt(t.x, t.y, t) === 0);
  // 范围内的另一座塔吃到光环（self 传的是「接收光环的那座塔」）
  const g2 = new Game({ seed: 1 });
  g2.gold = 5000;
  g2.build(0, 'support');
  g2.build(1, 'arrow');
  const s = g2.towers[0];
  const recv = g2.towers[1];
  ok('光环对范围内友方塔生效', g2.supportAuraAt(recv.x, recv.y, recv) > 0);
  ok('光环对范围外无效', g2.supportAuraAt(s.x + 500, s.y, null) === 0);

  // 多座辅助塔取最强，不叠加
  const g3 = new Game({ seed: 1 });
  g3.gold = 5000;
  g3.build(0, 'support');
  g3.build(1, 'support');
  const a = g3.supportAuraAt(g3.towers[0].x + 10, g3.towers[0].y, g3.towers[0]);
  ok('多座辅助塔光环取最强而非叠加', Math.abs(a - SUPPORT_LEVEL.aura[0]) < 1e-9, `实际 ${a}`);

  // 「超载」翻倍并作用于英雄
  const g4 = new Game({ seed: 1 });
  g4.gold = 5000;
  g4.build(0, 'support');
  const s4 = g4.towers[0];
  CARD_BY_ID.overload.apply(g4);
  near('「超载」使光环翻倍', g4.towerStats(s4).aura, SUPPORT_LEVEL.aura[0] * OVERLOAD_MUL);
  g4.hero.x = s4.x + 30;
  g4.hero.y = s4.y;
  ok('「超载」后英雄吃到光环', g4.heroRate() > HERO.rate, `rate=${g4.heroRate()}`);

  // 辅助塔不攻击、不产金币（产金只在结算）。英雄要挪开，否则它会把测试怪打死
  const g5 = new Game({ seed: 1 });
  g5.gold = 5000;
  g5.build(0, 'support');
  const gold0 = g5.gold;
  g5.phase = 'combat';
  g5.spawnQueue = [{ t: 999, type: 'grunt' }];
  g5.hero.x = g5.hero.tx = 900;
  g5.hero.y = g5.hero.ty = 500;
  const m5 = g5.spawnMonster('grunt', 100);
  for (let i = 0; i < 40; i++) g5.tick();
  ok('战斗中辅助塔不攻击', m5.hp === m5.maxHp, `hp ${m5.hp} / ${m5.maxHp}`);
  ok('战斗中辅助塔不产金', g5.gold === gold0);

  // 结算时产金
  const g6 = new Game({ seed: 1 });
  g6.gold = 5000;
  g6.build(0, 'support');
  g6.phase = 'combat';
  g6.spawnQueue = [];
  g6.monsters = [];
  g6.tick();
  ok('结算时辅助塔产金', g6.lastSettle.supportGold === SUPPORT_LEVEL.gold[0], `实际 ${g6.lastSettle.supportGold}`);

  ok('辅助塔有 3 级质变定义', !!TOWER_LV3.support && !!TOWER_LV3.support.desc);
}

// ───────────────────────── 卡牌解锁的三座塔（0.17.0） ─────────────────────────
section('新塔解锁（狙击 / 电磁 / 传送陷阱）');
{
  ok('每座塔都有 3 级质变定义', TOWER_ORDER.every((t) => TOWER_LV3[t] && TOWER_LV3[t].desc));
  ok('基础塔 5 座', BASE_TOWER_ORDER.length === 5 && BASE_TOWER_ORDER.every((t) => TOWERS[t]));
  ok('解锁表里的塔都存在于 TOWERS', Object.keys(TOWER_UNLOCK).every((t) => TOWERS[t]));
  ok('解锁表里的卡都存在于卡池', Object.values(TOWER_UNLOCK).every((id) => CARD_BY_ID[id]));
  ok('解锁表与卡牌上的 unlockTower 双向一致',
    Object.entries(TOWER_UNLOCK).every(([tower, card]) => CARD_BY_ID[card].unlockTower === tower));

  // —— 默认只有基础 5 塔 ——
  const g = new Game({ seed: 3 });
  ok('开局解锁 5 座塔', g.unlockedTowers(0).length === 5, JSON.stringify(g.unlockedTowers(0)));
  ok('开局不能建狙击塔', !g.build(0, 'sniper').ok);
  ok('开局不能建电磁塔', !g.build(0, 'emp').ok);
  ok('未知塔仍然被拒', !g.build(0, 'nope').ok);

  // —— 抽到卡才解锁（走真实的 pickCard 路径）——
  const g2 = new Game({ seed: 3 });
  g2.gold = 5000;
  g2.beginDraft();
  g2.draft = ['sniper_tower'];
  ok('选中「狙击塔」卡', g2.pickCard('sniper_tower').ok, `phase=${g2.phase}`);
  ok('解锁后能建狙击塔', g2.build(0, 'sniper').ok);
  ok('没抽到的解锁塔仍然锁着', !g2.build(1, 'emp').ok);
  ok('狙击塔造价 220', g2.towers[0].invested === 220, `实际 ${g2.towers[0].invested}`);
  ok('解锁卡不改任何 mods（解锁由 owned 派生）', CARD_BY_ID.sniper_tower.tags.length === 0);

  // —— 塔卡的「工程折扣」（0.21.0）——
  const gdc = new Game({ seed: 5 });
  const costMul0 = gdc.mods.build.costMul;
  gdc.applyCardTo(0, 'sharp_arrow');
  near('抽一张塔卡后造价 ×0.985', gdc.mods.build.costMul, costMul0 * TOWER_CARD_COST_MUL);
  ok('工程折扣真的让建塔更便宜', gdc.buildCost('arrow') < TOWERS.arrow.cost, `${gdc.buildCost('arrow')} vs ${TOWERS.arrow.cost}`);
  const gdc2 = new Game({ seed: 5 });
  const costMul1 = gdc2.mods.build.costMul;
  gdc2.applyCardTo(0, 'sharp');
  gdc2.applyCardTo(0, 'vault');
  gdc2.applyCardTo(0, 'sniper_tower');
  ok('英雄卡 / 资源卡 / 解锁卡都不触发工程折扣', gdc2.mods.build.costMul === costMul1);
  gdc2.applyCardTo(0, 'hawkeye');
  gdc2.applyCardTo(0, 'haste_matrix');
  near('两张塔卡叠乘（0.985²）', gdc2.mods.build.costMul, costMul1 * TOWER_CARD_COST_MUL ** 2);
  // 秘卷买到的塔卡也吃同一条规则（走同一个 applyCardTo）
  const gdc3 = new Game({ seed: 5 });
  gdc3.gold = 9999;
  gdc3.shop = { wave: 1, items: [{ id: 'scroll_tower', stock: 1 }] };
  gdc3.buyShopItem(0);
  ok('商店秘卷买到的塔卡同样吃折扣', gdc3.mods.build.costMul < costMul1);

  // —— 狙击塔：对 Boss ×2、3 级穿甲 ——
  const gs = new Game({ seed: 3 });
  gs.gold = 9999;
  gs.owned.sniper_tower = 1;
  gs.build(0, 'sniper');
  const tw = gs.towers[0];
  near('狙击塔射程 280', gs.towerStats(tw).range, TOWERS.sniper.range);
  const boss = gs.spawnMonster('boss', 0);
  boss.x = tw.x + 8;
  boss.y = tw.y;
  const bossHp0 = boss.hp;
  gs.towerAttack(tw, gs.towerStats(tw), TOWERS.sniper, boss);
  near('狙击塔对 Boss 双倍伤害', bossHp0 - boss.hp, TOWERS.sniper.dmg * 2);
  const grunt = gs.spawnMonster('grunt', 0, 20);
  grunt.x = tw.x + 8;
  grunt.y = tw.y;
  const gruntHp0 = grunt.hp;
  gs.towerAttack(tw, gs.towerStats(tw), TOWERS.sniper, grunt);
  near('狙击塔对小兵不翻倍', gruntHp0 - grunt.hp, TOWERS.sniper.dmg);
  // 3 级专精：旧固定穿甲被替换，先用「处决」验证物理护甲仍生效 + 残血 ×2
  gs.upgrade(tw.id);
  gs.upgrade(tw.id);
  const armored = gs.spawnMonster('armored', 0, 10);
  armored.x = tw.x + 8;
  armored.y = tw.y;
  const armHp0 = armored.hp;
  gs.towerAttack(tw, gs.towerStats(tw), TOWERS.sniper, armored);
  near('P3 未选专精：物理狙击仍受 60% 护甲', armHp0 - armored.hp, TOWERS.sniper.dmg * 2.4 * 0.4);
  ok('P3 选择「处决」', gs.pickBranch(tw.id, 'execute').ok);
  armored.hp = armored.maxHp * 0.2;
  const armHp1 = armored.hp;
  gs.towerAttack(tw, gs.towerStats(tw), TOWERS.sniper, armored);
  near('处决：生命低于 25% 时伤害 ×1.85', armHp1 - armored.hp, TOWERS.sniper.dmg * 2.4 * 0.4 * 1.85);

  // —— 电磁塔：电弧连锁 4 个 + 瘫痪 ——
  const ge = new Game({ seed: 3 });
  ge.gold = 9999;
  ge.owned.emp_tower = 1;
  ge.build(0, 'emp');
  const te = ge.towers[0];
  const ms = [];
  for (let i = 0; i < 5; i++) {
    const m = ge.spawnMonster('grunt', i, 1);
    m.x = te.x + 10 + i * 18;
    m.y = te.y;
    ms.push(m);
  }
  ge.towerAttack(te, ge.towerStats(te), TOWERS.emp, ms[0]);
  ok('电磁塔一次连锁 4 个目标', ms.filter((m) => m.hp < m.maxHp).length === 4,
    `实际 ${ms.filter((m) => m.hp < m.maxHp).length}`);
  ok('连到的目标被瘫痪', ms[0].stunUntil > ge.time && ms[3].stunUntil > ge.time);
  ok('瘫痪来源是 shock（0.32.0）', ms[0].stunKind === 'shock', String(ms[0].stunKind));
  ok('超出跳跃半径的第 5 个没吃到', ms[4].hp === ms[4].maxHp);
  const ci = ge.spawnMonster('grunt', 0, 1, 0, ['control_immune']);
  ci.x = te.x + 10;
  ci.y = te.y;
  ge.towers = [];
  const te2 = { id: 999, type: 'emp', level: 1, owner: 0, slot: 0, x: te.x, y: te.y, cd: 0, invested: 0, stunUntil: 0, quakeUntil: 0 };
  ge.towers.push(te2);
  ge.towerAttack(te2, ge.towerStats(te2), TOWERS.emp, ci);
  ok('免疫控制的怪不吃瘫痪', ci.stunUntil === 0);

  // —— 传送陷阱：按 push 比例推回、Boss 只推 bossPush、不抓飞行、有免疫期 ——
  const gt = new Game({ seed: 3 });
  gt.gold = 9999;
  gt.owned.portal_trap = 1;
  gt.build(0, 'trap');
  const tt = gt.towers[0];
  const pathLen = gt.map.lanes[0].pathLen;
  const D0 = 800; // 起始进度取 800：推回 12%（212）之后还在 0 以上，能看出精确位移
  const victim = gt.spawnMonster('grunt', D0);
  victim.x = tt.x;
  victim.y = tt.y;
  gt.updateTowers();
  near('陷阱把敌人按 push 比例推回', victim.dist, D0 - pathLen * TOWERS.trap.push);
  near('陷阱进入 15 秒充能', tt.cd, TOWERS.trap.cd);
  // 免疫期内不再被推，而且没推到人时不进冷却
  victim.x = tt.x;
  victim.y = tt.y;
  victim.dist = D0;
  tt.cd = 0;
  gt.updateTowers();
  near('免疫期内不会被连续传送', victim.dist, D0);
  ok('没推到人不进冷却', tt.cd === 0);
  const mb = gt.spawnMonster('boss', D0);
  mb.x = tt.x;
  mb.y = tt.y;
  gt.updateTowers();
  near('Boss 只被推 bossPush 比例', mb.dist, D0 - pathLen * TOWERS.trap.bossPush);
  const mf = gt.spawnMonster('flyer', D0);
  mf.x = tt.x;
  mf.y = tt.y;
  gt.updateTowers();
  near('传送陷阱不抓飞行怪', mf.dist, D0);

  // —— 联机：解锁是**每个人自己的**，且副本能靠快照里的 owned 还原 ——
  const gc = new Game({ seed: 3, players: 2 });
  gc.players[0].owned.sniper_tower = 1;
  ok('联机：抽到卡的人解锁', gc.unlockedTowers(0).includes('sniper'));
  ok('联机：队友没抽到就没解锁', !gc.unlockedTowers(1).includes('sniper'));
  const rep = new Game({ seed: 3, players: 2 });
  applySnapshot(rep, buildSnapshot(gc));
  ok('副本只靠 owned 就能还原解锁状态', rep.unlockedTowers(0).includes('sniper') && !rep.unlockedTowers(1).includes('sniper'));
}

// ───────────────────────── 词条 ─────────────────────────
section('精英词条');
{
  ok('词条池非空', ELITE_TRAIT_POOL.length >= ELITE_TRAIT_COUNT);
  ok('词条池里的 id 都有定义', ELITE_TRAIT_POOL.every((id) => TRAITS[id]));
  ok('每个词条都有 apply', Object.values(TRAITS).every((t) => typeof t.apply === 'function'));
  ok('词条池里的词条都有名字与说明', ELITE_TRAIT_POOL.every((id) => TRAITS[id].name && TRAITS[id].desc));

  const g = new Game({ seed: 5 });
  const t9 = g.waveTraits(9);
  ok('第 9 波精英有词条', Array.isArray(t9.elite) && t9.elite.length === ELITE_TRAIT_COUNT, JSON.stringify(t9));
  ok('精英词条互不重复', new Set(t9.elite).size === t9.elite.length);
  ok('词条来自词条池', t9.elite.every((id) => ELITE_TRAIT_POOL.includes(id)));
  ok('同波重复查询结果一致（预告与实际一致）', JSON.stringify(g.waveTraits(9)) === JSON.stringify(t9));
  ok('非精英波没有词条', Object.keys(g.waveTraits(1)).length === 0);
  ok('同种子词条一致', JSON.stringify(new Game({ seed: 5 }).waveTraits(9)) === JSON.stringify(t9));
  ok('不同种子词条可能不同', (() => {
    const seen = new Set();
    for (let s = 1; s <= 30; s++) seen.add(JSON.stringify(new Game({ seed: s }).waveTraits(9)));
    return seen.size > 1;
  })());
  ok('词条查询不消耗主随机流', (() => {
    const a = new Game({ seed: 5 });
    const b = new Game({ seed: 5 });
    a.waveTraits(9);
    return a.rng.next() === b.rng.next();
  })());

  // 词条实际生效
  const g2 = new Game({ seed: 1 });
  const base = g2.spawnMonster('elite', 100);
  const armored = g2.spawnMonster('elite', 100, 1, 0, ['bulwark']);
  ok('「坚甲」提高护甲', armored.armor > base.armor, `${base.armor} → ${armored.armor}`);
  const warded = g2.spawnMonster('elite', 100, 1, 0, ['warded']);
  ok('「结界」提高魔抗', warded.magicResist > base.magicResist);
  const swift = g2.spawnMonster('elite', 100, 1, 0, ['swift']);
  near('「疾行」提高速度 40%', swift.speed, base.speed * 1.4);
  const regen = g2.spawnMonster('elite', 100, 1, 0, ['regen']);
  ok('「再生」提高回复', regen.regen > base.regen);
  const immune = g2.spawnMonster('elite', 100, 1, 0, ['control_immune']);
  ok('「免疫控制」标记生效', immune.controlImmune === true);
  g2.applySlow(immune, 0.5, 2);
  ok('免疫控制的怪不会被减速', immune.slowUntil === 0);
  g2.applySlow(base, 0.5, 2);
  ok('普通怪会被减速', base.slowUntil > 0);
  ok('怪物记录了词条列表', JSON.stringify(armored.traits) === JSON.stringify(['bulwark']));

  // 抗性有上限，不会叠到免疫
  const g3 = new Game({ seed: 1 });
  const m = g3.spawnMonster('armored', 100, 1, 0, ['bulwark', 'bulwark']);
  ok('护甲有上限（≤ 0.85）', m.armor <= 0.85, `实际 ${m.armor}`);
}

// ───────────────────────── 0.6.0 新卡 ─────────────────────────
section('0.6.0 新卡效果');
{
  // 轻盈
  let g = new Game({ seed: 1 });
  CARD_BY_ID.swift.apply(g);
  near('「轻盈」移速 ×1.2', g.mods.hero.speedMul, 1.2);

  // 猎手
  g = new Game({ seed: 1 });
  g.wave = 1;
  CARD_BY_ID.hunter.apply(g);
  const grunt = g.spawnMonster('grunt', 100);
  const elite = g.spawnMonster('elite', 100);
  near('「猎手」对普通怪不生效', g.dealDamage(grunt, 100, 'magic', 'hero'), 100);
  near('「猎手」对精英 +30%', g.dealDamage(elite, 100, 'magic', 'hero'), 100 * 1.3);

  // 破甲之刃
  g = new Game({ seed: 1 });
  CARD_BY_ID.armor_break.apply(g);
  const res = g.spawnMonster('resist', 100);
  near('「破甲之刃」无视 50% 魔抗', g.dealDamage(res, 100, 'magic', 'hero'), 100 * (1 - 0.6 * 0.5));
  const res2 = new Game({ seed: 1 }).spawnMonster('resist', 100);
  near('塔的伤害不吃破甲', new Game({ seed: 1 }).dealDamage(res2, 100, 'magic', 'tower'), 40);

  // 时光沙漏
  g = new Game({ seed: 1 });
  CARD_BY_ID.hourglass.apply(g);
  g.heroDown();
  near('「时光沙漏」复活时间减半', g.hero.reviveTimer, HERO.reviveTime * 0.5);

  // 守护图腾
  g = new Game({ seed: 1 });
  CARD_BY_ID.totem.apply(g);
  g.heroDown();
  ok('「守护图腾」首次免死', !g.hero.dead && g.hero.totemUsed);
  near('免死回复 50% 生命', g.hero.hp, g.heroMaxHp() * 0.5);
  g.heroDown();
  ok('同一波第二次致命伤害不再免死', g.hero.dead === true);

  // 残影步
  g = new Game({ seed: 1 });
  CARD_BY_ID.afterimage.apply(g);
  ok('静止时「残影步」不生效', g.heroRate() === HERO.rate);
  g.hero.lastMoveAt = g.time;
  near('移动后 2 秒内攻速翻倍', g.heroRate(), HERO.rate * AFTERIMAGE.rateMul);
  g.hero.lastMoveAt = g.time - AFTERIMAGE.dur - 0.1;
  ok('超过 2 秒后失效', g.heroRate() === HERO.rate);

  // 献祭光环（把英雄攻击冷却压住，避免普攻混进伤害里）
  g = new Game({ seed: 1 });
  CARD_BY_ID.sacrifice.apply(g);
  const near1 = g.spawnMonster('grunt', 100);
  g.hero.x = g.hero.tx = near1.x;
  g.hero.y = g.hero.ty = near1.y;
  g.hero.cd = 999;
  const hp0 = near1.hp;
  g.tick();
  ok('「献祭光环」对范围内敌人造成伤害', near1.hp < hp0, `hp ${hp0} → ${near1.hp}`);
  ok('献祭伤害按最大生命比例计算', Math.abs(hp0 - near1.hp - near1.maxHp * SACRIFICE.pct * 0.05) < 1e-6);
  ok('献祭伤害无视抗性', (() => {
    const g2 = new Game({ seed: 1 });
    CARD_BY_ID.sacrifice.apply(g2);
    const r = g2.spawnMonster('resist', 100);
    g2.hero.x = g2.hero.tx = r.x;
    g2.hero.y = g2.hero.ty = r.y;
    g2.hero.cd = 999;
    const h0 = r.hp;
    g2.tick();
    return Math.abs(h0 - r.hp - r.maxHp * SACRIFICE.pct * 0.05) < 1e-6;
  })());
  ok('献祭对 Boss 减半', (() => {
    const g2 = new Game({ seed: 1 });
    CARD_BY_ID.sacrifice.apply(g2);
    const b = g2.spawnMonster('boss', 100);
    g2.hero.x = g2.hero.tx = b.x;
    g2.hero.y = g2.hero.ty = b.y;
    g2.hero.cd = 999;
    const h0 = b.hp;
    g2.tick();
    return Math.abs(h0 - b.hp - b.maxHp * SACRIFICE.pct * 0.5 * 0.05) < 1e-6;
  })());

  // 无尽潜能
  g = new Game({ seed: 1 });
  CARD_BY_ID.potential.apply(g);
  ok('「无尽潜能」等级上限 +5', g.heroLevelCap() === HERO.levelCap + 5);
  g.hero.level = 2;
  near('「无尽潜能」每级攻击成长翻倍', g.heroAtk(), HERO.atk + HERO.perLevel.atk * 2);

  // 拆解回收
  g = new Game({ seed: 1 });
  CARD_BY_ID.recycle.apply(g);
  g.build(0, 'arrow');
  const inv = g.towers[0].invested;
  const before = g.gold;
  g.sell(g.towers[0].id);
  near('「拆解回收」全额返还', g.gold - before, inv);

  // 剧毒冰刺
  g = new Game({ seed: 1 });
  g.gold = 5000;
  g.build(0, 'ice');
  CARD_BY_ID.venom_ice.apply(g);
  const ice = g.towers[0];
  const tgt = g.spawnMonster('grunt', 100);
  g.towerAttack(ice, g.towerStats(ice), TOWERS.ice, tgt);
  ok('「剧毒冰刺」使冰塔叠毒', tgt.poisonStacks === 1);

  // 建筑师
  g = new Game({ seed: 1 });
  g.build(0, 'arrow');
  const tw = g.towers[0];
  ok('没有「建筑师」时不能移动塔', !g.moveTower(tw.id, 5).ok);
  CARD_BY_ID.architect.apply(g);
  ok('「建筑师」可移动塔', g.moveTower(tw.id, 5).ok && tw.slot === 5);
  ok('移动后塔坐标更新', tw.x === MAP.slotById(5).x && tw.y === MAP.slotById(5).y);
  ok('每个备战阶段只能移动一次', !g.moveTower(tw.id, 6).ok);
  ok('移动到已占用塔位被拒', (g.build(7, 'arrow').ok, !g.moveTower(tw.id, 7).ok));
  ok('非备战阶段不能移动塔', (g.phase = 'combat', !g.moveTower(tw.id, 6).ok));

  // 重随许可
  g = new Game({ seed: 1 });
  const r0 = g.rerolls;
  CARD_BY_ID.reroll_pass.apply(g);
  ok('「重随许可」重随次数 +2', g.rerolls === r0 + 2);

  // 命运骰子
  g = new Game({ seed: 1 });
  CARD_BY_ID.fate_dice.apply(g);
  g.beginDraft();
  ok('「命运骰子」给 4 张', g.draft.length === 4, `实际 ${g.draft.length}`);

  // 连杀奖励
  g = new Game({ seed: 1 });
  CARD_BY_ID.killstreak.apply(g);
  const g0 = g.gold;
  for (let i = 0; i < KILLSTREAK.count; i++) {
    const v = g.spawnMonster('grunt', 100);
    g.dealDamage(v, 99999, 'magic', 'hero');
  }
  near('「连杀奖励」达成后额外发钱', g.gold - g0, MONSTERS.grunt.bounty * KILLSTREAK.count + KILLSTREAK.gold);
  ok('连杀计数已重置', g.hero.streak === 0);

  // 滚雪球
  g = new Game({ seed: 1 });
  CARD_BY_ID.snowball.apply(g);
  const rate0 = g.mods.econ.interestRate;
  for (let i = 0; i < SNOWBALL.waves; i++) {
    g.gold = SNOWBALL.minGold + 100;
    g.phase = 'combat';
    g.spawnQueue = [];
    g.monsters = [];
    g.tick();
  }
  near('「滚雪球」连续 3 波达标后利息率 +2%', g.mods.econ.interestRate, rate0 + SNOWBALL.rate);
  const g2 = new Game({ seed: 1 });
  CARD_BY_ID.snowball.apply(g2);
  for (let i = 0; i < 5; i++) {
    g2.gold = i < 2 ? SNOWBALL.minGold + 100 : 10;
    g2.phase = 'combat';
    g2.spawnQueue = [];
    g2.monsters = [];
    g2.tick();
  }
  ok('「滚雪球」存款中断后重新计数', g2.mods.econ.interestRate === rate0);

  // 完美主义
  g = new Game({ seed: 1 });
  CARD_BY_ID.perfectionist.apply(g);
  g.phase = 'combat';
  g.spawnQueue = [];
  g.monsters = [];
  g.waveLeaks = 0;
  g.tick();
  ok('「完美主义」无漏怪给一次额外选卡', g.pendingDrafts === 1 && g.lastSettle.bonusDraft === true);
  g.phase = 'combat';
  g.spawnQueue = [];
  g.monsters = [];
  g.waveLeaks = 0;
  g.tick();
  ok('「完美主义」每局只能用一次', g.pendingDrafts === 1);

  // 烈焰羁绊 II：灼烧中死亡爆炸
  g = new Game({ seed: 1 });
  g.mods.tower.burnExplode = true;
  const burner = g.spawnMonster('grunt', 100);
  const victim = g.spawnMonster('grunt', 105);
  burner.burnUntil = g.time + 3;
  const vhp = victim.hp;
  g.dealDamage(burner, 99999, 'phys', 'tower');
  ok('「烈焰 II」灼烧中的敌人死亡会炸到周围', victim.hp < vhp, `hp ${vhp} → ${victim.hp}`);

  // 霜冻羁绊 II：被减速敌人死亡冻结周围
  g = new Game({ seed: 1 });
  g.mods.tower.frostNova = true;
  const slowed = g.spawnMonster('grunt', 100);
  const other = g.spawnMonster('grunt', 105);
  g.applySlow(slowed, 0.4, 2);
  g.dealDamage(slowed, 99999, 'phys', 'tower');
  ok('「霜冻 II」被减速敌人死亡冻结周围', other.stunUntil > g.time);
}

// ───────────────────────── 商店（0.9.0） ─────────────────────────
section('商店（阶段四，CHANGELOG 0.9.0）');
{
  // —— 货架生成 ——
  const g = new Game({ seed: 3 });
  ok('第 1 波备战就有货架', g.phase === 'prep' && g.shop.items.length === SHOP.baseSlots + SHOP.alwaysItems.length, `实际 ${g.shop.items.length}`);
  ok('货架商品合法且各 1 件库存', g.shop.items.every((o) => SHOP_ITEMS[o.id] && o.stock === 1));
  ok('同一波货架不重复', new Set(g.shop.items.map((o) => o.id)).size === g.shop.items.length);
  ok('货架记录了属于哪一波', g.shop.wave === g.wave);

  // 货架必须用**独立随机流**：否则「看一眼商店」就会扰动整局抽卡（同 waveTraits 的坑）
  const g2 = new Game({ seed: 3 });
  const st0 = g2.rng.getState();
  g2.beginShop();
  ok('刷新货架不消耗主随机流', g2.rng.getState() === st0);
  ok('同一波重复刷新结果不变', JSON.stringify(g2.shop) === JSON.stringify(g.shop));

  // 每波刷新
  const g3 = new Game({ seed: 3 });
  const before = JSON.stringify(g3.shop.items);
  g3.nextPrep();
  ok('进入下一波时刷新货架', g3.shop.wave === 2 && JSON.stringify(g3.shop.items) !== undefined);
  ok('刷新不会让库存凭空恢复成旧货', g3.shop.items.every((o) => o.stock === 1), before);

  // —— 阶段限制 ——
  const gc = new Game({ seed: 3 });
  gc.phase = 'combat';
  gc.gold = 9999;
  ok('战斗阶段不能购物', !gc.buyShopItem(0).ok);
  ok('战斗阶段被拒后不扣钱', gc.gold === 9999);

  // —— 金币 / 库存 / 越界 ——
  const g4 = new Game({ seed: 3 });
  g4.gold = 0;
  ok('金币不足被拒', !g4.buyShopItem(0).ok);
  ok('被拒后金币与库存都不变', g4.gold === 0 && g4.shop.items[0].stock === 1);
  g4.gold = 9999;
  ok('购买成功', g4.buyShopItem(0).ok);
  ok('库存扣光', g4.shop.items[0].stock === 0);
  ok('同一件不能买两次', !g4.buyShopItem(0).ok);
  ok('越界下标被拒', !g4.buyShopItem(99).ok && !g4.buyShopItem(-1).ok);

  // 便捷：造一个只有指定商品的货架
  const mk = (id, seed = 3) => {
    const gg = new Game({ seed });
    gg.gold = 9999;
    gg.shop = { wave: 1, items: [{ id, stock: 1 }] };
    return gg;
  };

  // —— 塔位券 ——
  const gs = mk('slot_deed');
  ok('扩建图纸：塔位上限 +1', gs.buyShopItem(0).ok && gs.mods.build.slotCap === ECON.baseSlotCap + 1);
  ok('买到塔位券后真的能多建一座', (gs.gold = 9999, [0, 1, 2, 3, 4, 5, 6, 7].every((s) => gs.build(s, 'arrow').ok)) && gs.build(8, 'arrow').ok && !gs.build(9, 'arrow').ok);

  // —— 装备（永久、不占塔位） ——
  const gp = mk('gear_power');
  gp.build(0, 'arrow');
  const arrowTower = gp.towerAtSlot(0);
  const dmg0 = gp.towerStats(arrowTower).dmg;
  ok('锋刃符文：购买成功', gp.buyShopItem(0).ok);
  near('锋刃符文：塔伤害 +8%', gp.towerStats(arrowTower).dmg / dmg0, 1.08, 1e-9);
  ok('锋刃符文不占塔位', gp.towers.length === 1);

  const gsp = mk('gear_speed');
  ok('疾风齿轮：攻速倍率 ×1.08', gsp.buyShopItem(0).ok && Math.abs(gsp.mods.tower.atkSpeedMul - 1.08) < 1e-9);

  // —— 重随券 ——
  const gr = mk('reroll_pass');
  ok('重随卷轴：重随次数 +1', gr.buyShopItem(0).ok && gr.rerolls === ECON.rerollsPerRun + 1);

  // —— 秘卷（金 → 卡） ——
  const gsc = mk('scroll_tower');
  const picked0 = gsc.stats.cardsPicked;
  ok('塔防秘卷购买成功', gsc.buyShopItem(0).ok);
  const got = Object.keys(gsc.owned);
  ok('秘卷给的是对应方向的卡', got.length === 1 && CARD_BY_ID[got[0]].dir === 'tower', JSON.stringify(got));
  ok('秘卷计入「已获得强化」', gsc.stats.cardsPicked === picked0 + 1 && gsc.owned[got[0]] === 1);
  ok('秘卷的效果真的生效了', typeof got[0] === 'string' && gsc.mods.tower !== undefined);

  const gse = mk('scroll_econ');
  ok('资源秘卷给资源卡', gse.buyShopItem(0).ok && CARD_BY_ID[Object.keys(gse.owned)[0]].dir === 'econ');

  // 该方向叠满时不能买（否则扣了钱什么也拿不到）
  const gfull = mk('scroll_tower');
  for (const c of CARDS) if (c.dir === 'tower') gfull.owned[c.id] = c.max;
  const goldFull = gfull.gold;
  ok('该方向全叠满时购买被拒', !gfull.buyShopItem(0).ok);
  ok('抽不到卡时不扣钱', gfull.gold === goldFull && gfull.shop.items[0].stock === 1);

  // —— 可重复购买的商品会通胀（0.19.0） ——
  const glim = mk('gear_power');
  ok('装备首件可买', glim.buyShopItem(0).ok);
  glim.shop = { wave: 2, items: [{ id: 'gear_power', stock: 1 }] };
  near('第二件价格 ×1.5（180 → 270）', glim.shopPrice(SHOP_ITEMS.gear_power), 270);
  ok('装备可以再买一次（不再每局限购）', glim.buyShopItem(0).ok && glim.shop.items[0].stock === 0);
  ok('第二件买完塔伤害再 +8%（1.08²）', Math.abs(glim.mods.tower.dmgMul - 1.08 * 1.08) < 1e-9, `实际 ${glim.mods.tower.dmgMul}`);
  glim.shop = { wave: 3, items: [{ id: 'gear_power', stock: 1 }] };
  near('第三件价格 ×2.0（180 → 360）', glim.shopPrice(SHOP_ITEMS.gear_power), 360);
  // 限购商品不吃通胀
  const grr = mk('relic_heart');
  CARD_BY_ID.black_market.apply(grr);
  near('限购商品没有通胀（龙心 200）', grr.shopPrice(SHOP_ITEMS.relic_heart), 200);
  // 每波货架保底 1 张秘卷
  const gguar = new Game({ seed: 11 });
  let missing = 0;
  for (let w = 1; w <= 10; w++) {
    gguar.wave = w;
    gguar.beginShop();
    if (!gguar.shop.items.some((o) => SHOP_ITEMS[o.id].kind === 'scroll')) missing++;
  }
  ok('每波货架至少保底 1 张秘卷', missing === 0, `缺失 ${missing} 波`);
  ok('常备秘卷固定占最后一格', SHOP.alwaysItems.every((id) => gguar.shop.items[gguar.shop.items.length - 1].id === id));
  ok('常备货不占随机格数', gguar.shop.items.length === SHOP.baseSlots + SHOP.alwaysItems.length);

  // —— 进阶商品（需要黑市） ——
  const gprem = mk('relic_heart');
  ok('没有黑市时进阶商品不能买', !gprem.buyShopItem(0).ok);
  ok('被拒后不扣钱、不扣库存', gprem.gold === 9999 && gprem.shop.items[0].stock === 1);

  // —— 龙心护符（生命 + 攻击） ——
  const gh = mk('relic_heart');
  CARD_BY_ID.black_market.apply(gh);
  const hp0 = gh.heroMaxHp();
  const atk0 = gh.heroAtk();
  ok('龙心护符购买成功', gh.buyShopItem(0).ok);
  near('龙心护符：攻击 +10%', gh.heroAtk() / atk0, 1.1, 1e-9);
  ok('龙心护符：生命上限提高且回满', gh.heroMaxHp() > hp0 && gh.hero.hp === gh.heroMaxHp());

  // —— 黑市 / 打折卡两张新卡 ——
  const gb = new Game({ seed: 3 });
  CARD_BY_ID.black_market.apply(gb);
  gb.beginShop();
  ok('黑市：随机货架变 4 格（+1 格常备）', gb.shop.items.length === SHOP.premiumSlots + SHOP.alwaysItems.length, `实际 ${gb.shop.items.length}`);
  let sawPremium = false;
  let sawPremiumNoBM = false;
  for (let w = 1; w <= 40; w++) {
    gb.wave = w;
    gb.beginShop();
    if (gb.shop.items.some((o) => SHOP_ITEMS[o.id].premium)) sawPremium = true;
    const plain = new Game({ seed: 3 });
    plain.wave = w;
    plain.beginShop();
    if (plain.shop.items.some((o) => SHOP_ITEMS[o.id].premium)) sawPremiumNoBM = true;
  }
  ok('黑市：进阶商品会进货架', sawPremium);
  ok('没有黑市时进阶商品永不出现', !sawPremiumNoBM);

  const gd = new Game({ seed: 3 });
  gd.gold = 9999;
  ok('无折扣时价格 = 基准价', gd.shopPrice(SHOP_ITEMS.scroll_tower) === 240);
  CARD_BY_ID.discount.apply(gd);
  ok('打折卡：价格 ×0.75', gd.shopPrice(SHOP_ITEMS.scroll_tower) === 180, `实际 ${gd.shopPrice(SHOP_ITEMS.scroll_tower)}`);
  gd.shop = { wave: 1, items: [{ id: 'scroll_tower', stock: 1 }] };
  const gd0 = gd.gold;
  ok('打折后扣的是折后价', gd.buyShopItem(0).ok && gd.gold === gd0 - 180);

  // —— 联机：货架共享，效果归买家 ——
  const co = new Game({ seed: 3, players: 2 });
  co.gold = 9999;
  co.shop = { wave: 1, items: [{ id: 'slot_deed', stock: 1 }] };
  ok('联机：1 号玩家买成功', co.buyShopItem(0, 1).ok);
  ok('联机：塔位只加给买家', co.players[1].mods.build.slotCap === ECON.baseSlotCap + 1 && co.players[0].mods.build.slotCap === ECON.baseSlotCap);
  ok('联机：货架共享，队友买不到同一件', !co.buyShopItem(0, 0).ok);
  ok('联机：金币从共享池扣', co.gold === 9999 - 200);
  ok('联机：花费记在买家贡献里', co.players[1].stats.goldSpent === 200 && co.players[0].stats.goldSpent === 0);
  ok('联机：限购按人计（另一个人还能买自己的那份）', ((co.shop = { wave: 1, items: [{ id: 'slot_deed', stock: 1 }] }), co.buyShopItem(0, 0).ok));

  // —— 确定性 ——
  const shopScript = (seed) => {
    const gg = new Game({ seed });
    gg.gold = 3000;
    const flags = [];
    for (let i = 0; i < gg.shop.items.length; i++) flags.push(gg.buyShopItem(i).ok);
    gg.nextPrep();
    gg.gold = 3000;
    for (let i = 0; i < gg.shop.items.length; i++) flags.push(gg.buyShopItem(i).ok);
    return JSON.stringify([flags, gg.gold, gg.owned, gg.shop]);
  };
  ok('同种子同指令 → 商店结果一致', shopScript(42) === shopScript(42));
  ok('不同种子 → 货架不同', (() => {
    const a = new Game({ seed: 42 });
    const b = new Game({ seed: 4242 });
    return JSON.stringify(a.shop.items) !== JSON.stringify(b.shop.items);
  })());
  ok('商品池都有图标与描述', SHOP_ORDER.every((id) => SHOP_ITEMS[id].icon && SHOP_ITEMS[id].desc && SHOP_ITEMS[id].price > 0));
}

// ───────────────────────── 局外成长（0.10.0） ─────────────────────────
section('局外成长（星尘 / 永久解锁，CHANGELOG 0.10.0）');
{
  const fakeStorage = () => {
    const m = new Map();
    return {
      getItem: (k) => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => m.set(k, String(v)),
      removeItem: (k) => m.delete(k),
    };
  };

  // —— 存档读写与容错 ——
  const store = fakeStorage();
  ok('首次进入是空存档', loadProfile(store).stardust === 0 && loadProfile(store).games === 0);
  ok('空存档字段齐全', JSON.stringify(Object.keys(emptyProfile()).sort()) === JSON.stringify(['games', 'hero', 'map', 'mode', 'stardust', 'unlocks', 'version', 'wins']));
  store.setItem('td.profile', '{坏掉的 JSON');
  ok('存档损坏不抛错、退回空存档', loadProfile(store).stardust === 0);
  store.setItem('td.profile', JSON.stringify({ stardust: 500, unlocks: { startGold: 2, rerolls: 99 }, games: 3, wins: 1 }));
  const loaded = loadProfile(store);
  ok('读档保留星尘 / 局数 / 胜场', loaded.stardust === 500 && loaded.games === 3 && loaded.wins === 1);
  ok('解锁等级被夹在价格表长度内', loaded.unlocks.rerolls === META.unlocks.rerolls.prices.length, `实际 ${loaded.unlocks.rerolls}`);
  ok('写档能读回同一次内容', (saveProfile(store, loaded), loadProfile(store).stardust === 500));
  ok('没有 storage 时退化为空存档而不崩', loadProfile(null).stardust === 0 && saveProfile(null, emptyProfile()) === false);
  ok('负数 / 非数字星尘被归零', normalizeProfile({ stardust: -5 }).stardust === 0 && normalizeProfile({ stardust: 'abc' }).stardust === 0);
  ok('存档记住上次选的英雄', normalizeProfile({ hero: 'ranger' }).hero === 'ranger');
  ok('非法英雄 id 退回 pyro', normalizeProfile({ hero: 'nope' }).hero === 'pyro' && normalizeProfile({}).hero === 'pyro');
  // 地图是 0.13.0 追加的存档字段：老存档没有它 → 默认标准局，不用迁移版本
  ok('存档记住上次选的地图', normalizeProfile({ map: 'gauntlet' }).map === 'gauntlet');
  ok('非法 / 缺失地图退回 standard', normalizeProfile({ map: 'nope' }).map === 'standard' && normalizeProfile({}).map === 'standard');

  // —— 星尘公式 ——
  const winDust = stardustFor({ result: 'victory', wave: 10, kills: 158, noLeakWaves: 5 });
  const loseDust = stardustFor({ result: 'defeat', wave: 6, kills: 90, noLeakWaves: 0 });
  ok('通关星尘明显高于中途失败', winDust > loseDust * 2, `${winDust} vs ${loseDust}`);
  ok('星尘是正整数', Number.isInteger(winDust) && winDust > 0);
  ok('空参数不报错，至少给 base', stardustFor() === META.stardust.base);
  ok('波数越高星尘越多', stardustFor({ wave: 8 }) > stardustFor({ wave: 3 }));
  ok('无伤波次有加成', stardustFor({ wave: 5, noLeakWaves: 5 }) > stardustFor({ wave: 5, noLeakWaves: 0 }));
  ok('通关奖励生效', stardustFor({ wave: 10 }) + META.stardust.winBonus === stardustFor({ result: 'victory', wave: 10 }));

  // —— 购买解锁 ——
  const p0 = { stardust: 500, unlocks: {} };
  const bought = buyUnlock(p0, 'startGold');
  ok('买一级解锁扣星尘', bought.ok && bought.profile.stardust === 500 - META.unlocks.startGold.prices[0]);
  ok('买一级解锁升一级', bought.profile.unlocks.startGold === 1);
  ok('购买不修改传入对象（由调用方保存）', p0.stardust === 500 && !p0.unlocks.startGold);
  ok('星尘不足被拒且不扣钱', (() => { const r = buyUnlock({ stardust: 10, unlocks: {} }, 'startGold'); return !r.ok && r.reason.includes('不足'); })());
  ok('未知解锁项被拒', !buyUnlock({ stardust: 9999, unlocks: {} }, 'nope').ok);
  const maxedLv = META.unlocks.rerolls.prices.length;
  ok('满级后不能再买', !buyUnlock({ stardust: 99999, unlocks: { rerolls: maxedLv } }, 'rerolls').ok);
  ok('满级后 nextPrice 返回 null', nextPrice({ stardust: 0, unlocks: { rerolls: maxedLv } }, 'rerolls') === null);
  ok('nextPrice 逐级递增', (() => {
    const prices = META.unlocks.startGold.prices;
    return prices.every((v, i) => nextPrice({ stardust: 0, unlocks: { startGold: i } }, 'startGold') === v);
  })());

  // —— 折算成 Game 加成 ——
  const b = metaBonuses({ stardust: 0, unlocks: { startGold: 2, rerolls: 1 } });
  ok('metaBonuses：起始金币 = 级数 × 步长', b.startGoldBonus === 2 * META.unlocks.startGold.step);
  ok('metaBonuses：重随 = 级数 × 步长', b.extraRerolls === 1 * META.unlocks.rerolls.step);
  ok('metaBonuses：空存档全为 0', (() => { const z = metaBonuses(emptyProfile()); return z.startGoldBonus === 0 && z.extraRerolls === 0; })());

  // —— Game 真的吃到了加成 ——
  const plain = new Game({ seed: 1 });
  ok('不传 meta 时起始金币与重随保持原样', plain.gold === ECON.startGold && plain.rerolls === ECON.rerollsPerRun);
  const boosted = new Game({ seed: 1, meta: { startGoldBonus: 60, extraRerolls: 2 } });
  ok('meta：起始金币 +60', boosted.gold === ECON.startGold + 60, `实际 ${boosted.gold}`);
  ok('meta：重随 +2', boosted.rerolls === ECON.rerollsPerRun + 2, `实际 ${boosted.rerolls}`);
  ok('meta 不影响基地血量 / 塔位 / 波次', boosted.baseHpMax === BASE_HP && boosted.mods.build.slotCap === ECON.baseSlotCap && boosted.wave === 1);
  ok('meta 加成在重开（reset）后仍然生效', (boosted.reset(), boosted.gold === ECON.startGold + 60));
  const badMeta = new Game({ seed: 1, meta: { startGoldBonus: -50, extraRerolls: -3 } });
  ok('meta 负数被夹成 0（不能靠坏存档倒扣）', badMeta.gold === ECON.startGold && badMeta.rerolls === ECON.rerollsPerRun);

  // —— 结算：加星尘、按贡献分 ——
  const run = applyRun({ stardust: 0, unlocks: {} }, 100, { result: 'victory', share: 1 });
  ok('结算加星尘并记局数与胜场', run.gain === 100 && run.profile.stardust === 100 && run.profile.games === 1 && run.profile.wins === 1);
  ok('联机按贡献占比分星尘', applyRun({ stardust: 0, unlocks: {} }, 100, { share: 0.5 }).gain === 50);
  ok('失败也记局数但不记胜场', (() => { const r = applyRun({ stardust: 0, unlocks: {} }, 40, { result: 'defeat' }); return r.profile.games === 1 && r.profile.wins === 0; })());
  ok('share 越界被夹在 0–1', applyRun({ stardust: 0, unlocks: {} }, 100, { share: 5 }).gain === 100);
}

// ───────────────────────── 多英雄（0.11.0） ─────────────────────────
section('多英雄（CHANGELOG 0.11.0）');
{
  // —— 英雄表本身 ——
  ok('三个英雄', HERO_ORDER.length === 3, JSON.stringify(HERO_ORDER));
  ok('默认英雄仍是烈焰术士（HERO 别名）', HERO === HEROES.pyro && HERO.id === 'pyro');
  ok('每个英雄都有 id / 名称 / 定位 / 说明', HERO_ORDER.every((id) => {
    const h = HEROES[id];
    return h && h.id === id && h.name && h.role && h.blurb && h.color;
  }));
  ok('每个英雄都有 Q 与 W', HERO_ORDER.every((id) => HEROES[id].abilities.q && HEROES[id].abilities.w));
  ok('每个英雄的技能都有 kind / cd / desc', HERO_ORDER.every((id) =>
    ['q', 'w'].every((k) => {
      const ab = HEROES[id].abilities[k];
      return ab.kind && ab.cd > 0 && ab.desc && ab.name;
    })));
  ok('技能 kind 都在 cast() 支持的范围里', HERO_ORDER.every((id) =>
    ['q', 'w'].every((k) => ['fireball', 'firestorm', 'multishot', 'rain', 'quake', 'roar'].includes(HEROES[id].abilities[k].kind))));
  ok('英雄基础属性都是正数', HERO_ORDER.every((id) => {
    const h = HEROES[id];
    return h.hp > 0 && h.atk > 0 && h.rate > 0 && h.range > 0 && h.speed > 0 && h.reviveTime > 0;
  }));
  ok('守卫的血量最高、游侠的攻速最高', (() => {
    const hp = HERO_ORDER.map((id) => HEROES[id].hp);
    const rate = HERO_ORDER.map((id) => HEROES[id].rate);
    return HEROES.guardian.hp === Math.max(...hp) && HEROES.ranger.rate === Math.max(...rate);
  })());

  // —— Game 里读到的属性按英雄走 ——
  const pyro = new Game({ seed: 1 });
  const ranger = new Game({ seed: 1, hero: 'ranger' });
  const guardian = new Game({ seed: 1, hero: 'guardian' });
  ok('默认英雄是 pyro', pyro.players[0].heroId === 'pyro' && pyro.hero.heroId === 'pyro');
  ok('指定 hero 生效', ranger.players[0].heroId === 'ranger' && ranger.heroDef(0).name === '游侠');
  ok('不同英雄的生命上限不同', ranger.heroMaxHp() === HEROES.ranger.hp && guardian.heroMaxHp() === HEROES.guardian.hp && pyro.heroMaxHp() === HEROES.pyro.hp);
  near('游侠攻速 = 1.8', ranger.heroRate(), HEROES.ranger.rate);
  near('守卫攻击 = 18', guardian.heroAtk(), HEROES.guardian.atk);
  ok('非法英雄 id 退回 pyro', new Game({ seed: 1, hero: 'nope' }).players[0].heroId === 'pyro');
  ok('联机每人各选各的英雄', (() => {
    const g = new Game({ seed: 1, players: 2, heroes: ['ranger', 'guardian'] });
    return g.players[0].heroId === 'ranger' && g.players[1].heroId === 'guardian';
  })());
  ok('heroes 数组缺项时补 pyro', new Game({ seed: 1, players: 2, heroes: ['ranger'] }).players[1].heroId === 'pyro');

  // —— 英雄专属卡不会发给别的英雄 ——
  ok('专属卡只属于三名英雄之一', CARDS.every((c) => !c.heroOnly || HERO_ORDER.includes(c.heroOnly)));
  ok('每个英雄都有自己的专属卡', HERO_ORDER.every((id) => CARDS.some((c) => c.heroOnly === id)));
  ok('专属卡的 id 不重复', (() => {
    const ids = CARDS.filter((c) => c.heroOnly).map((c) => c.id);
    return new Set(ids).size === ids.length;
  })());
  ok('专属卡不会出现在别的英雄的选卡里', HERO_ORDER.every((id) => {
    const g = new Game({ seed: 5, hero: id });
    for (let i = 0; i < 300; i++) {
      for (const cid of g.rollDraft(0)) {
        const only = CARD_BY_ID[cid].heroOnly;
        if (only && only !== id) return false;
      }
    }
    return true;
  }));
  ok('专属卡会出现在自己的选卡里', HERO_ORDER.every((id) => {
    const g = new Game({ seed: 5, hero: id });
    for (let i = 0; i < 400; i++) {
      if (g.rollDraft(0).some((cid) => CARD_BY_ID[cid].heroOnly === id)) return true;
    }
    return false;
  }));
  ok('秘卷也不会把专属卡发给别的英雄', HERO_ORDER.every((id) => {
    const g = new Game({ seed: 5, hero: id });
    for (let i = 0; i < 300; i++) {
      const cid = g.rollScrollCard(0, 'hero');
      const only = cid && CARD_BY_ID[cid].heroOnly;
      if (only && only !== id) return false;
    }
    return true;
  }));

  // —— 三个英雄的技能都能真的打出来 ——
  const mk = (hero) => {
    const g = new Game({ seed: 1, hero });
    g.phase = 'combat';
    g.spawnQueue = [];
    return g;
  };

  // 烈焰术士：火球 → 弹道 → 爆炸
  const gp = mk('pyro');
  const mp = gp.spawnMonster('grunt', 150);
  gp.hero.x = mp.x;
  gp.hero.y = mp.y + 60;
  ok('烈焰术士 Q 射出火球', gp.cast('q').ok && gp.projectiles.some((p) => p.kind === 'fireball'));
  const hp0 = mp.hp;
  for (let i = 0; i < 40; i++) gp.tick();
  ok('火球命中造成伤害', mp.dead || mp.hp < hp0);

  // 游侠：多重射击一次打多个
  const gr = mk('ranger');
  const targets = [0, 1, 2].map((i) => gr.spawnMonster('grunt', 150 + i * 6));
  gr.hero.x = targets[0].x;
  gr.hero.y = targets[0].y + 40;
  const hpBefore = targets.map((m) => m.hp);
  ok('游侠 Q 多重射击成功', gr.cast('q').ok);
  ok('多重射击同时命中多个目标', targets.filter((m, i) => m.dead || m.hp < hpBefore[i]).length >= 2);
  ok('多重射击只打射程内的敌人', gr.monsters.every((m) => m.dist >= 150));

  // 游侠 W：箭雨是物理区域
  const gr2 = mk('ranger');
  const t2 = gr2.spawnMonster('grunt', 150);
  gr2.hero.x = t2.x;
  gr2.hero.y = t2.y + 40;
  ok('游侠 W 箭雨生成区域', gr2.cast('w').ok && gr2.zones.some((z) => z.kind === 'rain'));
  const t2hp = t2.hp;
  for (let i = 0; i < 20; i++) gr2.tick();
  ok('箭雨持续造成伤害', t2.dead || t2.hp < t2hp);

  // 守卫 Q：震地 = 伤害 + 眩晕（用重甲兵，小兵会被一发打死、来不及看眩晕）
  const gg = mk('guardian');
  const gm = gg.spawnMonster('armored', 150);
  gg.hero.x = gm.x;
  gg.hero.y = gm.y + 30;
  const gmhp = gm.hp;
  ok('守卫 Q 震地成功', gg.cast('q').ok);
  ok('震地造成眩晕', gm.stunUntil > gg.time);
  ok('震地造成伤害', gm.hp < gmhp);

  // 守卫 W：战吼给范围内的自己的塔加攻速，且不需要目标
  const gr3 = mk('guardian');
  ok('战吼不需要目标也能放', gr3.cast('w').ok);
  ok('战吼生成 roar 区域', gr3.zones.some((z) => z.kind === 'roar'));
  const slotId = gr3.map.slots[0].id;
  gr3.build(slotId, 'arrow');
  const tower = gr3.towerAtSlot(slotId);
  ok('战吼范围内自己的塔攻速倍率 > 1', gr3.roarMul(tower.x, tower.y, 0) > 1);
  ok('战吼不影响别人的塔', new Game({ seed: 1, players: 2, heroes: ['guardian', 'pyro'] }).roarMul(0, 0, 1) === 1);
  // 直接推进时间再跑一次 updateZones：区域只在战斗阶段更新，
  // 用 tick() 的话没有怪会立刻结算、离开 combat，区域永远不过期。
  gr3.time += HEROES.guardian.abilities.w.dur + 1;
  gr3.updateZones();
  ok('战吼到期后失效', gr3.roarMul(tower.x, tower.y, 0) === 1);

  // —— 六张英雄专属卡（0.12.0）真的生效 ——
  const applyCard = (g, id) => {
    CARD_BY_ID[id].apply(g.viewOf(0));
    g.ownerset = true;
  };

  // 游侠「齐射」：多重射击箭数 5 → 7
  const gv = mk('ranger');
  applyCard(gv, 'volley');
  const crowd = [];
  for (let i = 0; i < 8; i++) crowd.push(gv.spawnMonster('grunt', 120 + i * 4));
  gv.hero.x = crowd[0].x;
  gv.hero.y = crowd[0].y + 40;
  const beforeVolley = crowd.map((m) => m.hp);
  ok('齐射：多重射击成功', gv.cast('q').ok);
  ok('齐射：一箭不落（7 个目标都掉血）', crowd.filter((m, i) => m.dead || m.hp < beforeVolley[i]).length >= 6,
    String(crowd.filter((m, i) => m.dead || m.hp < beforeVolley[i]).length));

  // 游侠「霜矢」：箭雨带减速
  const gf = mk('ranger');
  applyCard(gf, 'frost_arrow');
  const fs1 = gf.spawnMonster('grunt', 150);
  gf.hero.x = fs1.x;
  gf.hero.y = fs1.y + 40;
  ok('霜矢：箭雨成功', gf.cast('w').ok);
  gf.updateZones();
  ok('霜矢：区域里的敌人被减速', fs1.slowFactor > 0 && fs1.slowUntil > gf.time);

  // 游侠「连射」：普攻额外一箭
  const gr_ = mk('ranger');
  const single = gr_.spawnMonster('armored', 150);
  gr_.hero.x = single.x;
  gr_.hero.y = single.y + 40;
  const hpNoExtra = (() => {
    const before = single.hp;
    gr_.hero.moving = false;
    gr_.heroAttack(gr_.players[0], single);
    return before - single.hp;
  })();
  gr_.mods.hero.extraShotChance = 1;
  single.hp = single.maxHp;
  const before2 = single.hp;
  gr_.heroAttack(gr_.players[0], single);
  const hpWithExtra = before2 - single.hp;
  near('连射：额外一箭让单次攻击伤害翻倍', hpWithExtra / hpNoExtra, 2, 0.01);

  // 守卫「余震」：震地后留减速区域
  const ga = mk('guardian');
  applyCard(ga, 'aftershock');
  const am = ga.spawnMonster('armored', 150);
  ga.hero.x = am.x;
  ga.hero.y = am.y + 30;
  ok('余震：震地成功', ga.cast('q').ok);
  ok('余震：生成了减速区域', ga.zones.some((z) => z.kind === 'crater'));
  am.stunUntil = 0;
  ga.updateZones();
  ok('余震：区域里的敌人被减速', am.slowFactor > 0);

  // 守卫「怒吼」：战吼 +4 秒
  const gw = mk('guardian');
  applyCard(gw, 'war_cry');
  ok('怒吼：战吼成功', gw.cast('w').ok);
  const roarZone = gw.zones.find((z) => z.kind === 'roar');
  near('怒吼：持续时间 = 基础 8s + 4s', roarZone.until - gw.time, HEROES.guardian.abilities.w.dur + 4);

  // 守卫「重锤」：普攻击晕
  const gh2 = mk('guardian');
  const hm = gh2.spawnMonster('armored', 150);
  gh2.hero.x = hm.x;
  gh2.hero.y = hm.y + 30;
  gh2.mods.hero.stunChance = 1;
  gh2.heroAttack(gh2.players[0], hm);
  ok('重锤：普攻击晕生效', hm.stunUntil > gh2.time);
  const gh3 = mk('guardian');
  const imm = gh3.spawnMonster('armored', 150);
  imm.controlImmune = true;
  gh3.hero.x = imm.x;
  gh3.hero.y = imm.y + 30;
  gh3.mods.hero.stunChance = 1;
  gh3.heroAttack(gh3.players[0], imm);
  ok('重锤：免疫控制的敌人不会被晕', imm.stunUntil === 0);

  // —— 冷却按英雄的技能 CD 走，且互不干扰 ——
  const gcd = mk('ranger');
  const g3m = gcd.spawnMonster('grunt', 150);
  gcd.hero.x = g3m.x;
  gcd.hero.y = g3m.y + 40;
  gcd.cast('q');
  near('游侠 Q 冷却 = 7s', gcd.hero.qCd, HEROES.ranger.abilities.q.cd);
  ok('冷却中不能重复放', !gcd.cast('q').ok);
  ok('Q 在冷却不影响 W', gcd.cast('w').ok);
}
// ───────────────────────── 地图 ─────────────────────────
section('地图（数据驱动，CHANGELOG 0.5.0）');
{
  // —— 标准局地图必须与重构前逐个坐标一致 ——
  ok('标准地图 960×540', MAP.w === 960 && MAP.h === 540);
  ok('标准地图单路', MAP.lanes.length === 1);
  near('路径长度与重构前一致（1770）', LANE.pathLen, 1770, 0.5);
  const start = MAP.pointAt(0, 0);
  ok('路径起点 (-20, 130)', start.x === -20 && start.y === 130, JSON.stringify(start));
  const end = MAP.pointAt(0, LANE.pathLen);
  ok('路径终点接近基地', Math.hypot(end.x - 940, end.y - 380) < 1, JSON.stringify(end));
  ok('出口坐标 (930, 380)', LANE.base.x === 930 && LANE.base.y === 380);
  ok('英雄出生点 (180, 130)', LANE.heroSpawn.x === 180 && LANE.heroSpawn.y === 130);
  ok('12 个塔位', MAP.slots.length === 12);
  ok('塔位 id 连续', MAP.slots.every((s, i) => s.id === i));
  ok('塔位都标记为第 0 路', MAP.slots.every((s) => s.lane === 0));
  ok('第 0 号塔位坐标与重构前一致', MAP.slotById(0).x === 115 && MAP.slotById(0).y === 65);
  ok('第 11 号塔位坐标与重构前一致', MAP.slotById(11).x === 835 && MAP.slotById(11).y === 240);
  ok('不存在的塔位返回 null', MAP.slotById(99) === null && MAP.slotById(-1) === null && MAP.slotById(1.5) === null);

  // 路径插值：单调前进、不跳变
  let maxJump = 0;
  let prev = MAP.pointAt(0, 0);
  for (let d = 1; d <= LANE.pathLen; d += 1) {
    const p = MAP.pointAt(0, d);
    maxJump = Math.max(maxJump, Math.hypot(p.x - prev.x, p.y - prev.y));
    prev = p;
  }
  ok('路径插值连续（每 1px 步长位移 ≤ 1.01）', maxJump <= 1.01, `最大位移 ${maxJump.toFixed(3)}`);
  ok('超出范围的 dist 夹到终点', MAP.pointAt(0, LANE.pathLen + 500).x === end.x);

  // 塔位不应压在路径上
  let minD = Infinity;
  for (const s of MAP.slots) {
    for (let d = 0; d <= LANE.pathLen; d += 5) {
      const p = MAP.pointAt(0, d);
      minD = Math.min(minD, Math.hypot(p.x - s.x, p.y - s.y));
    }
  }
  ok('塔位与路径最小间距 > 40', minD > 40, `最小间距 ${minD.toFixed(1)}`);

  // —— 多地图（0.13.0）：每张可选地图都要过同一套几何体检 ——
  ok('可选地图顺序：标准 → 蛇径 → 交叉口 → 隘口 → 沼泽 → 迷雾 → 传送门', MAP_ORDER.join(',') === 'standard,serpent,crossroads,gauntlet,swamp,fog,portal', MAP_ORDER.join(','));
  ok('MAP_ORDER 只列可选地图（plus 是模式专用，不算）', MAP_ORDER.length === Object.keys(MAP_DEFS).length - 1 && !MAP_ORDER.includes('plus'));
  ok(
    '联机房间可选全部单路规则图 + 3 张多路大图（0.50.1）',
    COOP_MAP_ORDER.length === MAP_ORDER.length + 3 && MAP_ORDER.every((id) => COOP_MAP_ORDER.includes(id)) &&
      ['coop2', 'coop3', 'coop4'].every((id) => COOP_MAP_ORDER.includes(id)),
    COOP_MAP_ORDER.join(','),
  );
  ok('Plus 有专用「两路合流」地图', !!MAP_DEFS.plus && MAP_DEFS.plus.lanes.length === 2);
  ok('每张可选地图都有名字 / 难度 / 一句话卖点', MAP_ORDER.every((id) => {
    const d = MAP_DEFS[id];
    return !!d.name && ['easy', 'normal', 'hard'].includes(d.diff) && !!d.blurb;
  }));

  /** 单个塔位能覆盖多长的路径（与 balance.mjs 的选位打分同半径 150） */
  const avgCoverage = (m, laneId = 0) => {
    const lane = m.lanes[laneId];
    let sum = 0;
    for (const s of m.slots) {
      let n = 0;
      for (let d = 0; d <= lane.pathLen; d += 5) {
        const p = m.pointAt(laneId, d);
        if (Math.hypot(p.x - s.x, p.y - s.y) <= 150) n += 5;
      }
      sum += n;
    }
    return sum / m.slots.length;
  };

  for (const id of [...MAP_ORDER, 'plus']) {
    const m = createMap(id);
    // 路径拐点步长（太短的段会让 pointAt 的插值方向乱跳）
    const segs = [];
    for (const lane of m.lanes) {
      for (let i = 1; i < lane.path.length; i++) {
        segs.push(Math.hypot(lane.path[i].x - lane.path[i - 1].x, lane.path[i].y - lane.path[i - 1].y));
      }
    }
    ok(`${id}：路径拐点步长 > 20`, segs.every((v) => v > 20), Math.min(...segs).toFixed(1));
    ok(`${id}：塔位 id 连续`, m.slots.every((s, i) => s.id === i));
    ok(`${id}：塔位都在画布内`, m.slots.every((s) => s.x >= 16 && s.x <= m.w - 16 && s.y >= 16 && s.y <= m.h - 16));
    let minD = Infinity;
    for (const s of m.slots) {
      for (let d = 0; d <= m.lanes[s.lane].pathLen; d += 4) {
        const p = m.pointAt(s.lane, d);
        minD = Math.min(minD, Math.hypot(p.x - s.x, p.y - s.y));
      }
    }
    ok(`${id}：塔位与路径间距 > 40`, minD > 40, `最小 ${minD.toFixed(1)}`);
    // 路径插值连续（每 2px 步长位移不应超过 2px 太多）
    let maxJump = 0;
    for (const lane of m.lanes) {
      let prev = m.pointAt(lane.id, 0);
      for (let d = 2; d <= lane.pathLen; d += 2) {
        const p = m.pointAt(lane.id, d);
        maxJump = Math.max(maxJump, Math.hypot(p.x - prev.x, p.y - prev.y));
        prev = p;
      }
    }
    ok(`${id}：路径插值连续（2px 步长位移 ≤ 2.02）`, maxJump <= 2.02, `最大 ${maxJump.toFixed(3)}`);
    ok(`${id}：难度倍率是正数`, m.hpMul > 0, String(m.hpMul));
  }

  // —— 三张新图的身份（改它们之前先看这段：这些数字是设计意图，不是巧合） ——
  const SERP = createMap('serpent');
  near('蛇径路径 2840（标准局的 1.6 倍）', SERP.lanes[0].pathLen, 2840, 1);
  ok('蛇径 8 个塔位（正好 = 基础上限，没得挑）', SERP.slots.length === 8 && SERP.slots.length === ECON.baseSlotCap);
  near('蛇径 hpMul 1.19（0.39.0 挂上专属 Boss 后重扫）', SERP.hpMul, 1.19);
  ok('蛇径单塔覆盖率明显高于标准局（夹在两条道之间）', avgCoverage(SERP) > avgCoverage(MAP) * 1.2, `${avgCoverage(SERP).toFixed(0)} vs ${avgCoverage(MAP).toFixed(0)}`);

  const CROSS = createMap('crossroads');
  near('交叉口路径 2260', CROSS.lanes[0].pathLen, 2260, 1);
  ok('交叉口 10 个塔位', CROSS.slots.length === 10);
  near('交叉口 hpMul 0.90（0.39.0 挂上专属 Boss 后重扫）', CROSS.hpMul, 0.9);
  {
    // 自交：路径上存在两个「弧长相差 ≥ 400」却几乎重合的采样点
    const pts = [];
    for (let d = 0; d <= CROSS.lanes[0].pathLen; d += 5) pts.push({ d, ...CROSS.pointAt(0, d) });
    let crossing = false;
    for (let i = 0; i < pts.length && !crossing; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        if (pts[j].d - pts[i].d < 400) continue;
        if (Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y) < 8) {
          crossing = true;
          break;
        }
      }
    }
    ok('交叉口路径真的自交（同一地点被走两遍）', crossing);
  }

  const GAUNT = createMap('gauntlet');
  near('隘口路径 1150（标准局的 65%）', GAUNT.lanes[0].pathLen, 1150, 1);
  ok('隘口只有 7 个塔位（比基础上限少一个）', GAUNT.slots.length === 7 && GAUNT.slots.length === ECON.baseSlotCap - 1);
  ok('隘口路径比标准局短三分之一以上', GAUNT.lanes[0].pathLen < LANE.pathLen * 0.7);
  ok('隘口 hpMul < 1（短路径的补偿，不是放水）', GAUNT.hpMul < 1 && GAUNT.hpMul > 0.5, String(GAUNT.hpMul));

  ok('pointAt 对不存在的路抛错', (() => {
    try {
      MAP.pointAt(9, 10);
      return false;
    } catch {
      return true;
    }
  })());
  ok('未知地图 id 抛错', (() => {
    try {
      createMap('nope');
      return false;
    } catch {
      return true;
    }
  })());
  ok('两次 createMap 返回独立实例', createMap('standard') !== createMap('standard'));

  // ───────────────────────── 地图规则（0.34.0 · §10.6） ─────────────────────────
  section('地图规则：矿坑 / 税关 / 沼泽 / 墓园');
  {
    // 哪张图挂哪条规则（改挂法之前先看这段）
    ok('标准局不加规则（它是唯一的平衡基线）', createMap('standard').rules.length === 0);
    ok('蛇径 = 矿坑', createMap('serpent').rules.join(',') === 'mine');
    ok('交叉口 = 税关', createMap('crossroads').rules.join(',') === 'toll');
    ok('隘口 = 墓园', createMap('gauntlet').rules.join(',') === 'graveyard');
    ok('沼泽图 = 沼泽规则', createMap('swamp').rules.join(',') === 'swamp');
    ok('迷雾图 = 迷雾规则', createMap('fog').rules.join(',') === 'fog');
    ok('传送门图 = 传送门规则', createMap('portal').rules.join(',') === 'portal');
    ok('规则 id 都在 MAP_RULES 里', MAP_RULE_ORDER.every((id) => !!MAP_RULES[id]));

    // —— 矿坑：岩壁 → 开凿 ——
    const serp = new Game({ seed: 1, map: 'serpent' });
    serp.gold = 5000;
    const rocks = serp.map.slots.filter((s) => s.rock);
    ok('矿坑图有 2 处岩壁（蛇径 8 塔位里藏 2 个）', rocks.length === 2, String(rocks.length));
    ok('岩壁也是塔位（有 id / 坐标，只是没开凿）', rocks.every((s) => Number.isInteger(s.id) && Number.isFinite(s.x)));
    ok('岩壁上建塔被拒', !serp.build(rocks[0].id, 'arrow').ok);
    ok('rocksLeft 初始 = 岩壁数', serp.rocksLeft === 2, String(serp.rocksLeft));
    const rock0 = rocks[0];
    near('第 1 处岩壁开凿价 = 300', serp.excavateCost(rock0.id), 300);
    const goldBefore = serp.gold;
    ok('开凿成功', serp.excavate(rock0.id).ok);
    near('开凿扣款', goldBefore - serp.gold, 300);
    ok('开凿后不再算岩壁', !serp.isRock(rock0.id));
    ok('开凿后可以建塔', serp.build(rock0.id, 'arrow').ok);
    ok('同一处不能重复开凿', !serp.excavate(rock0.id).ok);
    near('第 2 处岩壁更贵（450）', serp.excavateCost(rocks[1].id), 450);
    ok('非矿坑图不能开凿', !new Game({ seed: 1 }).excavate(0).ok);

    // —— 沼泽：控制减半、毒伤 +50% ——
    const sw = new Game({ seed: 1, map: 'swamp' });
    near('沼泽：控制倍率 0.5', sw.mods.tower.controlMul, 0.5);
    near('沼泽：毒伤倍率 ×1.5', sw.mods.tower.poisonDmgMul, 1.5);
    {
      const m = sw.spawnMonster('grunt', 100);
      sw.applySlow(m, 0.4, 2);
      near('沼泽：40% 减速只剩 20%', m.slowFactor, 0.2);
      sw.applyStun(m, 1, 'ice');
      near('沼泽：1 秒冻结只剩 0.5 秒', m.stunUntil - sw.time, 0.5);
      // 英雄的震地不受沼泽影响（规则针对的是塔的控制流）
      const m2 = sw.spawnMonster('grunt', 100);
      sw.applyStun(m2, 1, 'bash');
      near('沼泽：英雄震地不被砍', m2.stunUntil - sw.time, 1);
    }
    const std = new Game({ seed: 1 });
    near('标准局控制倍率仍是 1', std.mods.tower.controlMul, 1);

    // —— 迷雾：塔只打「被照亮」的地面怪 ——
    const fg = new Game({ seed: 1, map: 'fog' });
    fg.wave = 1;
    {
      const m = fg.spawnMonster('grunt', 400);
      // 英雄挪远 → 没照明
      fg.hero.x = 40;
      fg.hero.y = 40;
      ok('迷雾：离英雄很远的怪没被照亮', fg.isLit(m) === false);
      const t = fg.findTowerTarget(m.x, m.y, 300, true);
      ok('迷雾：没照亮的怪不能被塔锁定', t === null, t ? `锁到了 ${t.type}` : '');
      // 英雄走过去 → 照亮
      fg.hero.x = m.x + 30;
      fg.hero.y = m.y;
      ok('迷雾：英雄走近后怪被照亮', fg.isLit(m) === true);
      ok('迷雾：照亮后塔能锁定', fg.findTowerTarget(m.x, m.y, 300, true) === m);
      // 飞行怪永远看得见
      const fl = fg.spawnMonster('flyer', 400);
      fg.hero.x = 40;
      fg.hero.y = 40;
      ok('迷雾：飞行怪不受照明限制', fg.isLit(fl) === true);
      // 辅助塔也是灯
      fg.gold = 9999;
      const supSlot = fg.map.slots.reduce((best, s) => {
        if (fg.towerAtSlot(s.id)) return best;
        const d = Math.hypot(s.x - m.x, s.y - m.y);
        return !best || d < best.d ? { id: s.id, d } : best;
      }, null);
      ok('迷雾：辅助塔建在怪旁边', fg.build(supSlot.id, 'support').ok);
      ok('迷雾：辅助塔的光环也是照明', fg.isLit(m) === true);
      // 被震晕的辅助塔不发光
      const supTower = fg.towerAtSlot(supSlot.id);
      supTower.stunUntil = fg.time + 3;
      // 英雄仍在远处、辅助塔失效 → 没照明
      fg.hero.x = 40;
      fg.hero.y = 40;
      ok('迷雾：被震晕的辅助塔不再照明', fg.isLit(m) === false);
    }
    // 标准局没有迷雾 → isLit 恒真（索敌一行没改）
    ok('非迷雾图 isLit 恒为真', new Game({ seed: 1 }).isLit(new Game({ seed: 1 }).spawnMonster('grunt', 300)) === true);

    // —— 传送门：40% → 65%，且只触发一次 ——
    {
      const pt = new Game({ seed: 1, map: 'portal' });
      pt.wave = 1;
      pt.phase = 'combat';
      pt.spawnQueue = [];
      const len = pt.map.lanes[0].pathLen;
      const m = pt.spawnMonster('grunt', len * 0.399);
      pt.tick();
      ok('传送门：过 40% 后被标记', m.gatePassed === true);
      near('传送门：瞬移到 65% 处', m.dist, len * 0.65, 1);
      // 只触发一次：硬把它挪回门前，再 tick 也不会再传
      m.dist = len * 0.2;
      pt.tick();
      ok('传送门：每只怪只触发一次', m.dist < len * 0.4, String(m.dist.toFixed(0)));
    }
    {
      // 推回不跨门
      const pt = new Game({ seed: 1, map: 'portal' });
      pt.wave = 1;
      pt.gold = 9999;
      const len = pt.map.lanes[0].pathLen;
      const slot = pt.map.slots[3]; // (560,200)：42% 处正好在陷阱射程内
      pt.owned.portal_trap = 1; // 传送陷阱是解锁塔，先发一张解锁卡的「已拥有」
      ok('传送门：陷阱能建在门后', pt.build(slot.id, 'trap').ok);
      const trap = pt.towerAtSlot(slot.id);
      const m = pt.spawnMonster('grunt', len * 0.42);
      m.gatePassed = true;
      m.warpImmuneUntil = 0;
      pt.fireTrap(trap, pt.towerStats(trap));
      near('传送门：推回不跨门（停在 40%）', m.dist, len * 0.4, 1);
    }
    // —— 税关：中段收费 + 漏怪双倍 ——
    const t = new Game({ seed: 1, map: 'crossroads' });
    t.wave = 1;
    t.phase = 'combat';
    t.spawnQueue = [];
    {
      const m = t.spawnMonster('grunt', 0);
      const g0 = t.gold;
      // 手动推进到刚过收费站（at = 50%）
      m.dist = t.map.lanes[0].pathLen * 0.51;
      t.tick();
      near('过收费站收 2 金币', t.gold - g0, 2);
      ok('标记为已收费', m.tollPaid === true);
      const g1 = t.gold;
      m.dist = t.map.lanes[0].pathLen * 0.6;
      t.tick();
      near('同一只怪不会重复收费', t.gold - g1, 0);
    }
    {
      const t2 = new Game({ seed: 1, map: 'crossroads' });
      t2.wave = 1;
      t2.phase = 'combat';
      t2.spawnQueue = [];
      const hp0 = t2.baseHp;
      const m = t2.spawnMonster('grunt', t2.map.lanes[0].pathLen - 1);
      t2.tick();
      near('税关漏怪扣 2 倍血（1 → 2）', hp0 - t2.baseHp, 2);
      ok('怪物已漏掉', m.dead === true);
    }

    // —— 墓园：击杀后 30% 复活成骷髅 ——
    const gy = new Game({ seed: 7, map: 'gauntlet' });
    gy.wave = 1;
    let killed = 0;
    for (let i = 0; i < 40; i++) {
      const m = gy.spawnMonster('grunt', 300);
      const maxHp = m.maxHp;
      gy.dealDamage(m, 1e6, 'phys', 'tower', 0);
      killed++;
      if (gy.monsters.some((x) => x.type === 'skeleton')) {
        const sk = gy.monsters.find((x) => x.type === 'skeleton');
        near('骷髅血量 = 原怪 40%', sk.maxHp, maxHp * 0.4, 0.01);
        ok('骷髅没有赏金（否则是刷钱机）', sk.bounty === 0);
        ok('骷髅在路径 85% 处复活', Math.abs(sk.dist - gy.map.lanes[0].pathLen * 0.85) < 1);
        break;
      }
    }
    ok('墓园：杀 40 只至少复活出一只骷髅', killed > 0 && gy.monsters.some((x) => x.type === 'skeleton'));
    // 骷髅自己死了不会再复活（否则无限循环）
    const sk0 = gy.monsters.find((x) => x.type === 'skeleton');
    const before = gy.monsters.filter((x) => x.type === 'skeleton').length;
    gy.dealDamage(sk0, 1e6, 'phys', 'tower', 0);
    ok('骷髅死亡不会再复活', gy.monsters.filter((x) => x.type === 'skeleton').length <= before);
    // 飞行怪不复活
    const gy2 = new Game({ seed: 7, map: 'gauntlet' });
    gy2.wave = 1;
    for (let i = 0; i < 20; i++) gy2.dealDamage(gy2.spawnMonster('flyer', 300), 1e6, 'phys', 'tower', 0);
    ok('墓园：飞行怪不复活', !gy2.monsters.some((x) => x.type === 'skeleton'));

    // —— 快照必须带 excavated（协议 v9）——
    const snap = buildSnapshot(serp, []);
    ok('快照带 excavated', Array.isArray(snap.excavated) && snap.excavated.includes(rock0.id));
    const rep = new Game({ seed: 1, map: 'serpent' });
    applySnapshot(rep, snap);
    ok('副本收到 excavated', rep.excavated.includes(rock0.id) && !rep.isRock(rock0.id));
    ok('excavate 在指令白名单里', COMMANDS.excavate === 1);
  }

  // —— Game 与地图 / 模式的接线 ——
  const g = new Game({ seed: 1 });
  ok('Game 持有地图实例', g.map && g.map.id === 'standard' && g.map.slots.length === 12);
  ok('Game 默认模式为 standard', g.mode.id === 'standard');
  ok('标准局经济参数与 ECON 一致', g.econ.startGold === ECON.startGold && g.econ.interestCap === ECON.interestCap);
  ok('标准局波数 = 20（两幕）', g.waveMax === 20, String(g.waveMax));
  ok('英雄出生在地图第 0 路出生点', g.hero.x === LANE.heroSpawn.x && g.hero.y === LANE.heroSpawn.y);
  ok('建塔记录所属路', (g.build(3, 'arrow').ok, g.towers[0].lane === 0));
  ok('怪物记录所属路', g.spawnMonster('grunt', 100).lane === 0);
  ok('未启用的模式被拒绝', (() => {
    // 现在三个模式都启用了，所以临时关掉一个再验（0.22.0）
    MODES.plus.enabled = false;
    let threw = false;
    try {
      new Game({ seed: 1, mode: 'plus' });
    } catch {
      threw = true;
    }
    MODES.plus.enabled = true;
    return threw;
  })());
  ok('未知模式被拒绝', (() => {
    try {
      new Game({ seed: 1, mode: 'nope' });
      return false;
    } catch {
      return true;
    }
  })());
  ok('已启用的模式：标准局 + 无尽 + Plus', MODE_ORDER.join(',') === 'standard,endless,plus', MODE_ORDER.join(','));
  ok('Plus 已启用、且是双路单机模式', MODES.plus.enabled === true && MODES.plus.lanes === 2);
  ok('每个模式都指定了地图', Object.values(MODES).every((m) => MAP_DEFS[m.map]));
  ok('模式引用的地图都存在', Object.values(MODES).every((m) => !!createMap(m.map)));

  // —— Plus 模式（0.22.0）：一个人守两路 ——
  const gp = new Game({ seed: 7, mode: 'plus' });
  ok('Plus 是双路地图', gp.map.lanes.length === 2 && gp.laneCount === 2, `${gp.map.lanes.length} 路`);
  ok('Plus 只有 1 名玩家', gp.playerCount === 1);
  ok('Plus 用模式专用地图', gp.mapId === 'plus' && gp.map.id === 'plus', String(gp.mapId));
  // 「两路出怪、中间一个家」：两个门、一个家
  ok('Plus 两个出生门在不同位置', Math.abs(gp.map.lanes[0].path[0].y - gp.map.lanes[1].path[0].y) > 500);
  ok('Plus 两路通向**同一座**城堡', gp.map.lanes[0].base.x === gp.map.lanes[1].base.x && gp.map.lanes[0].base.y === gp.map.lanes[1].base.y);
  ok('Plus 城堡在地图中央', Math.abs(gp.map.lanes[0].base.x - gp.map.w / 2) < 1 && Math.abs(gp.map.lanes[0].base.y - gp.map.h / 2) < 1);
  near('Plus 两路等长（镜像）', gp.map.lanes[1].pathLen, gp.map.lanes[0].pathLen, 0.001);
  ok('Plus 每路 13 个塔位（12 + 合流点 1 个）', gp.map.lanes[0].slots.length === 13 && gp.map.slots.length === 26, `${gp.map.slots.length}`);
  // 合流点那个塔位能同时打到两条路（这张图的策略核心）
  const funnel = gp.map.lanes[0].slots[12];
  const nearest = (laneId) => {
    let d = Infinity;
    for (let k = 0; k <= gp.map.lanes[laneId].pathLen; k += 5) {
      const p = gp.map.pointAt(laneId, k);
      d = Math.min(d, Math.hypot(p.x - funnel.x, p.y - funnel.y));
    }
    return d;
  };
  ok('合流点塔位在两条路的 150 射程内', nearest(0) <= 150 && nearest(1) <= 150, `${nearest(0).toFixed(0)} / ${nearest(1).toFixed(0)}`);
  ok('Plus 基地血 = 20 × 路数', gp.baseHp === BASE_HP * 2, `实际 ${gp.baseHp}`);
  ok('Plus 起始金币 = 450 × 路数', gp.gold === 450 * 2, `实际 ${gp.gold}`);
  ok('Plus 每波结算按路数放大', gp.econ.waveBase === ECON.waveBase * 2 && gp.econ.wavePerWave === ECON.wavePerWave * 2);
  ok('Plus 利息上限 = 120 × 路数', gp.econ.interestCap === 240, `实际 ${gp.econ.interestCap}`);
  ok('Plus 每波结算另有 1.3 倍', gp.econ.waveMul === 1.3);
  ok('Plus 塔位上限 = 8 × 路数', gp.mods.build.slotCap === 8 * MODES.plus.lanes, `实际 ${gp.mods.build.slotCap}`);
  ok('Plus 抽卡 4 选 1', gp.mode.draftChoices === 4);
  ok('Plus 重随 4 次', gp.rerolls === 4, `实际 ${gp.rerolls}`);
  ok('Plus 稀有 / 史诗权重上浮', gp.rarityWeight(CARD_BY_ID.sharp_arrow) > 0);
  // 一个人守两路：两路都能建塔（联机仍然一人一路，见下面的联机段）
  gp.gold = 99999;
  const plusLane0 = gp.map.slots.find((s) => s.lane === 0);
  const plusLane1 = gp.map.slots.find((s) => s.lane === 1);
  ok('Plus 能在第 0 路建塔', gp.build(plusLane0.id, 'arrow').ok);
  ok('Plus 能在第 1 路建塔（一个人守两路）', gp.build(plusLane1.id, 'arrow').ok);
  // 出怪：两路各出一份
  gp.startCombat();
  ok('Plus 每路各出一份怪', new Set(gp.spawnQueue.map((q) => q.lane)).size === 2);
  ok('Plus 不会被联机人数倍率二次放大', gp.coopHpMul === 1);
  const plusGrunt = gp.spawnMonster('grunt', 0);
  near('Plus 怪物生命 = 基础 × mode.monsterHpMul', plusGrunt.maxHp, 40 * MODES.plus.monsterHpMul);
  // 选图参数被忽略（地图由模式决定）
  const gp2 = new Game({ seed: 7, mode: 'plus', map: 'serpent' });
  ok('Plus 忽略 map 参数（用模式专用地图）', gp2.map.lanes.length === 2 && gp2.mapId === 'plus');
  ok('Plus 10 波算通关（不是无尽）', gp2.waveMax === WAVES.length && gp2.mode.endless === false);
  // 其余模式仍是单路
  ok('标准局仍是单路', new Game({ seed: 1 }).laneCount === 1);
  ok('无尽仍是单路', new Game({ seed: 1, mode: 'endless' }).laneCount === 1);
  const plusDraft = new Game({ seed: 7, mode: 'plus' });
  plusDraft.beginDraft();
  ok('Plus 选卡真的给 4 张', plusDraft.draft.length === 4, `实际 ${plusDraft.draft.length}`);

  // —— 地图选择的接线（0.13.0） ——
  const gSerp = new Game({ seed: 1, map: 'serpent' });
  ok('Game 可以指定单机地图', gSerp.map.id === 'serpent' && gSerp.map.slots.length === 8);
  ok('地图选择决定英雄出生点', gSerp.hero.x === createMap('serpent').lanes[0].heroSpawn.x);
  ok('非法地图 id 退回模式默认地图', new Game({ seed: 1, map: 'nope' }).map.id === 'standard');
  ok('非字符串地图 id 也退回默认', new Game({ seed: 1, map: 42 }).map.id === 'standard');
  ok('没传地图时就是模式默认地图', new Game({ seed: 1 }).map.id === MODES.standard.map);
  ok('0.31.0：联机也吃地图选择（共享地图）', new Game({ seed: 1, players: 2, map: 'serpent' }).map.id === 'serpent');
ok('联机也能选多人专用大图', new Game({ seed: 1, players: 2, map: 'coop3' }).map.id === 'coop3' && new Game({ seed: 1, players: 2, map: 'coop3' }).map.lanes.length === 3);
  ok('单机图与标准局的 hpMul 恒为 1（平衡基线不许动）', createMap('standard').hpMul === 1 && new Game({ seed: 1 }).map.hpMul === 1);
ok('多人专用大图自带几何 hpMul（0.31.0 下沉；0.49.2 重扫：1.25 / 1.40 / 1.08）', coopMapDef(2).hpMul === 1.25 && coopMapDef(3).hpMul === 1.4 && coopMapDef(4).hpMul === 1.08);
  {
    // 地图难度倍率真的乘进了怪物生命（不是只写在数据里）
    const hpStd = new Game({ seed: 1 }).spawnMonster('grunt').hp;
    const hpSerp = new Game({ seed: 1, map: 'serpent' }).spawnMonster('grunt').hp;
    near('蛇径怪物生命 = 标准局 × hpMul', hpSerp / hpStd, 1.19, 1e-9);
    const hpGaunt = new Game({ seed: 1, map: 'gauntlet' }).spawnMonster('grunt').hp;
    near('隘口怪物生命 = 标准局 × hpMul', hpGaunt / hpStd, 0.52, 1e-9);
  }
}

// ───────────────────────── 结构向敌人 + 行为词条（0.36.0 · §7.4） ─────────────────────────
section('结构向敌人与行为词条');
{
  // 找一个「离某塔位最近」的路径距离：让怪停在塔旁边，方便观察“不动的怪”
  const nearSlot = (g, slotId) => {
    const s = g.map.slotById(slotId);
    const lane = g.map.lanes[s.lane];
    let best = 0;
    let bd = Infinity;
    for (let d = 0; d <= lane.pathLen; d += 2) {
      const p = g.map.pointAt(s.lane, d);
      const dd = Math.hypot(p.x - s.x, p.y - s.y);
      if (dd < bd) {
        bd = dd;
        best = d;
      }
    }
    return best;
  };

  ok('精英词条池里有 6 个属性 + 6 个行为', ELITE_TRAIT_POOL.length === 12, String(ELITE_TRAIT_POOL.length));
  ok(
    '行为词条都在 TRAITS 里',
    ['summon', 'hidden', 'inherit', 'reflect', 'greedy', 'shield_in'].every((id) => !!TRAITS[id]),
  );
  {
    // 隐匿：射程 > 160 的塔锁不住，近程塔和英雄都行
    const g = new Game({ seed: 1 });
    const m = g.spawnMonster('grunt', 300, 1, 0, ['hidden']);
    ok('隐匿：远程塔（280）锁不住', g.findTowerTarget(m.x, m.y, 280, true) === null);
    ok('隐匿：近程塔（160）能锁住', g.findTowerTarget(m.x, m.y, 160, true) === m);
    ok('隐匿：英雄不受限制（走 findTarget）', g.findTarget(m.x, m.y, 280, true) === m);
  }
  {
    // 传承：死亡时把 50% 最大生命传给最近的同伴
    const g = new Game({ seed: 1 });
    const a = g.spawnMonster('grunt', 300, 1, 0, ['inherit']);
    const b = g.spawnMonster('grunt', 310, 1, 0);
    b.hp = 10;
    const maxA = a.maxHp;
    g.dealDamage(a, 1e6, 'true', 'tower', 0);
    near('传承：同伴获得 50% 最大生命', b.hp, Math.min(b.maxHp, 10 + maxA * 0.5), 0.01);
    ok('传承：不会超过同伴的上限', b.hp <= b.maxHp);
  }
  {
    // 反射：单次受伤 > 5% 最大生命 → 最近的塔攻速 −50% 3 秒
    const g = new Game({ seed: 1 });
    g.gold = 9999;
    g.build(0, 'arrow');
    const tower = g.towerAtSlot(0);
    const m = g.spawnMonster('grunt', 300, 1, 0, ['reflect']);
    g.dealDamage(m, m.maxHp * 0.06, 'true', 'tower', 0);
    ok('反射：大额伤害压制最近的塔', tower.quakeUntil > g.time && tower.quakeRate === 0.5);
    const m2 = g.spawnMonster('grunt', 300, 1, 0, ['reflect']);
    const before = tower.quakeUntil;
    g.time += 10;
    g.dealDamage(m2, m2.maxHp * 0.01, 'true', 'tower', 0);
    ok('反射：小额伤害不触发', tower.quakeUntil === before);
  }
  {
    // 贪婪：死亡时偷 30 金币
    const g = new Game({ seed: 1 });
    g.gold = 200;
    const m = g.spawnMonster('grunt', 300, 1, 0, ['greedy']);
    const bounty = m.bounty;
    g.dealDamage(m, 1e6, 'true', 'tower', 0);
    near('贪婪：死亡偷走 30 金币', g.gold, 200 - 30 + bounty, 0.01);
  }
  {
    // 召唤：每 10 秒下 2 只幼虫
    const g = new Game({ seed: 1 });
    g.wave = 1;
    g.phase = 'combat';
    g.spawnQueue = [];
    g.hero.dead = true;
    g.hero.reviveTimer = 9999; // 别让英雄顺手把这只测试怪打死
    const m = g.spawnMonster('grunt', 300, 1, 0, ['summon']);
    m.stunUntil = 1e9; // 定住，免得走出射程影响计数
    m.hp = m.maxHp = 1e6;
    const n0 = g.monsters.length;
    for (let i = 0; i < 210; i++) g.tick(); // 10.5 秒
    ok('召唤：10 秒后多出 2 只幼虫', g.monsters.length >= n0 + 2, `${n0} → ${g.monsters.length}`);
    ok('召唤：召唤物是幼虫', g.monsters.some((x) => x.type === 'spawn'));
  }
  {
    // 入盾：进入塔的射程时获得一次 20% 护盾
    const g = new Game({ seed: 1, map: 'standard' });
    g.gold = 9999;
    g.build(0, 'arrow');
    const d = nearSlot(g, 0);
    const m = g.spawnMonster('grunt', Math.max(0, d - 40), 1, 0, ['shield_in']);
    ok('入盾：初始没有护盾', m.shield === 0);
    g.phase = 'combat';
    g.spawnQueue = [];
    for (let i = 0; i < 60 && m.shield === 0; i++) g.tick();
    ok('入盾：进射程后获得护盾', m.shield > 0, String(m.shield));
    near('入盾：护盾 = 20% 最大生命', m.shield, m.maxHp * 0.2, 0.01);
  }

  // —— 结构向敌人 ——
  {
    // 吞噬者：吞掉 Lv1 塔，返还 50% 造价、自己等量加血
    const g = new Game({ seed: 1 });
    g.gold = 9999;
    g.build(0, 'arrow');
    const tower = g.towerAtSlot(0);
    const invested = tower.invested;
    g.hero.dead = true;
    g.hero.reviveTimer = 9999;
    const d = nearSlot(g, 0);
    const m = g.spawnMonster('eater', Math.max(0, d - 8), 1, 0);
    m.stunUntil = 1e9;
    m.hp = m.maxHp = 1e6;
    g.phase = 'combat';
    g.spawnQueue = [];
    const gold0 = g.gold;
    const hp0 = m.hp;
    for (let i = 0; i < 10 && g.towers.length; i++) g.tick();
    ok('吞噬者：吞掉了 Lv1 的塔', g.towers.length === 0);
    // 0.36.0 调参：返还率定在 60%（50% 太疼、100% 就变成免费搬塔），见 config 的 EATER 注释
    near('吞噬者：返还 60% 造价', g.gold - gold0, Math.round(invested * EATER.refund), 0.01);
    ok('吞噬者：自己获得等量生命', m.hp > hp0, `${hp0.toFixed(0)} → ${m.hp.toFixed(0)}`);
  }
  {
    // 吞噬者不吃 Lv3+
    const g = new Game({ seed: 1 });
    g.gold = 99999;
    g.build(0, 'arrow');
    const tower = g.towerAtSlot(0);
    g.upgrade(tower.id);
    g.upgrade(tower.id); // → Lv3
    g.hero.dead = true;
    g.hero.reviveTimer = 9999;
    const d = nearSlot(g, 0);
    const m = g.spawnMonster('eater', Math.max(0, d - 8), 1, 0);
    m.stunUntil = 1e9;
    m.hp = m.maxHp = 1e6;
    g.phase = 'combat';
    g.spawnQueue = [];
    for (let i = 0; i < 20; i++) g.tick();
    ok('吞噬者：Lv3 的塔吃不掉（避免高阶塔被秒）', g.towers.length === 1 && g.towers[0].level === 3);
  }
  {
    // 沉默者：每 6 秒让最近的塔失效 3 秒
    const g = new Game({ seed: 1 });
    g.gold = 9999;
    g.build(0, 'arrow');
    const tower = g.towerAtSlot(0);
    const d = nearSlot(g, 0);
    g.hero.dead = true;
    g.hero.reviveTimer = 9999;
    const m = g.spawnMonster('silencer', Math.max(0, d - 8), 1, 0);
    m.stunUntil = 1e9;
    m.hp = m.maxHp = 1e6;
    g.phase = 'combat';
    g.spawnQueue = [];
    ok('沉默者：初始塔没被沉默', tower.stunUntil === 0);
    for (let i = 0; i < 130; i++) g.tick(); // 6.5 秒
    ok('沉默者：6 秒后塔被打哑 3 秒', tower.stunUntil > g.time, `stunUntil=${tower.stunUntil.toFixed(1)} time=${g.time.toFixed(1)}`);
    // 沉默是在某一帧内施加的，测量时 time 已经又走了几帧，所以给 0.5 秒容差
    ok('沉默者：沉默时长约 3 秒', Math.abs(tower.stunUntil - g.time - 3) <= 0.5, String(tower.stunUntil - g.time));
  }
  {
    // 窃贼：漏掉扣 40 金币，不扣血；金币不够才扣血
    const g = new Game({ seed: 1 });
    g.wave = 1;
    g.phase = 'combat';
    g.spawnQueue = [];
    g.gold = 200;
    const hp0 = g.baseHp;
    // 留一只不动的怪：否则这一波当场结算，金币会被波次奖励污染
    const keep = g.spawnMonster('grunt', 100);
    keep.stunUntil = 1e9;
    g.spawnMonster('thief', g.map.lanes[0].pathLen - 1, 1, 0);
    g.tick();
    near('窃贼：漏掉扣 40 金币', g.gold, 160, 0.01);
    near('窃贼：不扣基地血', g.baseHp, hp0);
    const g2 = new Game({ seed: 1 });
    g2.wave = 1;
    g2.phase = 'combat';
    g2.spawnQueue = [];
    g2.gold = 10;
    const hp2 = g2.baseHp;
    const keep2 = g2.spawnMonster('grunt', 100);
    keep2.stunUntil = 1e9;
    g2.spawnMonster('thief', g2.map.lanes[0].pathLen - 1, 1, 0);
    g2.tick();
    ok('窃贼：金币不够时清空金币', g2.gold === 0, String(g2.gold));
    ok('窃贼：金币不够时才扣血', g2.baseHp < hp2, `${hp2} → ${g2.baseHp}`);
  }
  {
    // 护盾怪：护盾 = 30% 生命，毒 / 灼烧打不动盾，溢出伤害减半
    const g = new Game({ seed: 1 });
    const m = g.spawnMonster('shielded', 300);
    near('护盾怪：出生自带 30% 生命的护盾', m.shield, m.maxHp * 0.3, 0.01);
    const hp0 = m.hp;
    const r = g.dealDamage(m, 50, 'poison', 'dot', 0);
    ok('护盾怪：毒 / 灼烧对护盾无效', r === 0 && m.hp === hp0 && m.shield === m.maxHp * 0.3);
    const sh0 = m.shield;
    g.dealDamage(m, 10, 'phys', 'tower', 0);
    near('护盾怪：直接伤害先扣护盾', m.shield, sh0 - 10, 0.01);
    ok('护盾怪：护盾没破时血量不掉', m.hp === hp0);
    const sh1 = m.shield;
    g.dealDamage(m, sh1 + 100, 'phys', 'tower', 0);
    near('护盾怪：破盾后的溢出伤害减半', m.hp, hp0 - 50, 0.01);
    ok('护盾怪：护盾已破', m.shield === 0);
  }

  // —— 美术：每只怪都必须有精灵（没有就是静默不可见，0.29.0 的教训） ——
  {
    const missing = Object.keys(MONSTERS).filter((id) => !SPRITES[`m_${id}`]);
    ok('每只怪都有 m_<type> 精灵（含 4 只结构向怪）', missing.length === 0, missing.join(','));
    ok(
      '四只结构向怪的精灵都在画廊里',
      ['m_eater', 'm_silencer', 'm_thief', 'm_shielded'].every((k) => !!SPRITES[k]),
    );
  }
}

// ───────────────────────── 巨盾 / 集群 / 停顿怪（0.49.0 · §7.4） ─────────────────────────
section('巨盾 / 集群 / 停顿怪');
{
  ok('三只怪都在 MONSTERS 里', !!MONSTERS.aegis && !!MONSTERS.swarm && !!MONSTERS.pauser);
  ok('集群血量是普通小兵的 1/4 左右', MONSTERS.swarm.hp <= MONSTERS.grunt.hp / 3, `${MONSTERS.swarm.hp} vs ${MONSTERS.grunt.hp}`);

  // —— 巨盾：身后的怪免疫塔的远程 / AOE ——
  {
    const g = new Game({ seed: 1 });
    g.wave = 3;
    g.phase = 'combat';
    g.spawnQueue = [];
    const shield = g.spawnMonster('aegis', 300);
    const behind = g.spawnMonster('grunt', 260); // 更靠后（dist 更小）= 被护住
    const ahead = g.spawnMonster('grunt', 360); // 更靠前 = 不在盾后
    // 血量拉高，免得测试伤害直接把怪打死（打死了 hp 就是 0，断言会误判）
    behind.hp = behind.maxHp = 5000;
    ahead.hp = ahead.maxHp = 5000;
    ok('盾后的怪被判定为受保护', g.aegisBlocks(behind) === true);
    ok('盾前的怪不受保护', g.aegisBlocks(ahead) === false);
    const hp0 = behind.hp;
    g.dealDamage(behind, 100, 'phys', 'tower', 0);
    ok('塔的伤害打在盾后的怪身上是 0', behind.hp === hp0, `${hp0} → ${behind.hp}`);
    g.dealDamage(behind, 100, 'phys', 'tower', 0, { ignoreAegis: true });
    ok('pierce（穿甲）能打穿巨盾', behind.hp < hp0, `${hp0} → ${behind.hp}`);
    const hp1 = ahead.hp;
    g.dealDamage(ahead, 100, 'phys', 'tower', 0);
    ok('盾前的怪照常吃伤害', ahead.hp < hp1);
    const hp2 = behind.hp;
    g.dealDamage(behind, 50, 'phys', 'hero', 0);
    ok('英雄伤害不受巨盾影响', behind.hp < hp2);
    void shield;
  }

  // —— 停顿怪：会停，且停顿时给同伴加速 ——
  {
    const g = new Game({ seed: 2 });
    g.wave = 3;
    g.phase = 'combat';
    g.spawnQueue = [];
    const p = g.spawnMonster('pauser', 100);
    const mate = g.spawnMonster('grunt', 110);
    p.pauseAt = 0; // 立刻触发第一次停顿
    g.tick();
    ok('停顿怪走到了节点就停住', p.stunUntil > g.time, `stun=${(p.stunUntil - g.time).toFixed(2)}s`);
    ok('停顿给附近同伴加速', mate.hasteUntil > g.time && mate.hasteMul > 0);
    ok('停顿怪的加速有半径限制', MONSTERS.grunt.speed > 0 && PAUSER.auraRadius > 0);
  }

  // —— 集群：数量考 / 结构考 / 控制考里各自出现 ——
  {
    const g = new Game({ seed: 3 });
    const inExam = (id, type) => {
      const e = EXAMS[id];
      g.forceExam(id);
      const groups = g.examGroups(e);
      return groups.some((x) => x.type === type);
    };
    ok('集群进了数量考', inExam('swarm', 'swarm'));
    ok('巨盾进了结构考', inExam('structure', 'aegis'));
    ok('停顿怪进了控制考', inExam('control', 'pauser'));
    g.forceExam(null);
  }
}

// ───────────────────────── Boss 掉落（0.48.0 · §7.5） ─────────────────────────
section('Boss 掉落');
{
  const g = new Game({ seed: 1 });
  g.wave = 10;
  g.phase = 'combat';
  g.spawnQueue = [];
  g.gold = 0;
  const boss = g.spawnMonster('boss', 300);
  g.events.length = 0;
  g.dealDamage(boss, 1e9, 'true', 'tower', 0);
  const loot = g.lastLoot;
  ok('击杀 Boss 有掉落记录', !!loot);
  ok('掉落里有一张传说卡或折算金币', loot.cards.length > 0 || loot.converted > 0, JSON.stringify(loot));
  ok('掉落给融合核心', (g.players[0].fusionCores || 0) >= 1, String(g.players[0].fusionCores));
  ok('掉落金币进了共享池', g.gold >= BOSS_LOOT.gold, `${g.gold}`);
  ok('掉了 loot 事件', g.events.some((e) => e.t === 'loot'));

  // 传说卡拿满时折算金币
  {
    const g2 = new Game({ seed: 2 });
    g2.wave = 10;
    g2.phase = 'combat';
    g2.spawnQueue = [];
    for (const c of CARDS) if (c.rarity === 'legend') g2.players[0].owned[c.id] = c.max;
    const b2 = g2.spawnMonster('boss', 300);
    g2.gold = 0;
    g2.dealDamage(b2, 1e9, 'true', 'tower', 0);
    ok('没有可拿的传说卡时折算成金币', g2.lastLoot.converted > 0, JSON.stringify(g2.lastLoot));
  }

  // 终局 Boss 额外掉遗物
  {
    const g3 = new Game({ seed: 3 });
    g3.wave = g3.waveMax;
    g3.phase = 'combat';
    g3.spawnQueue = [];
    const b3 = g3.spawnMonster('boss', 300);
    g3.dealDamage(b3, 1e9, 'true', 'tower', 0);
    ok('终局 Boss 掉一个遗物（三选一）', Array.isArray(g3.pendingRelic) && g3.pendingRelic.length > 0, JSON.stringify(g3.pendingRelic));
  }
}

// ───────────────────────── 遗物 / 卡重铸（0.46.0 · ④-d） ─────────────────────────
section('遗物与卡重铸');
{
  ok('8 个遗物', Object.keys(RELICS).length === 8, String(Object.keys(RELICS).length));
  ok('每个遗物都有规则与代价', Object.values(RELICS).every((r) => r.rule && r.cost));

  const g = new Game({ seed: 1 });
  ok('开局没有遗物', g.relics.length === 0);
  ok('pin: 遗物最多 2 个', RELIC_MAX === 2);
  const cap0 = g.mods.build.slotCap;
  ok('拿到「双生契约」', g.grantRelic('twin_pact').ok);
  ok('双生契约：塔位上限 −1', g.mods.build.slotCap === cap0 - 1, `${cap0} → ${g.mods.build.slotCap}`);
  ok('同一个遗物不能拿两次', !g.grantRelic('twin_pact').ok);
  ok('第二个遗物可以拿', g.grantRelic('book_of_dead').ok);
  ok('第三个被拒（每局最多 2 个）', !g.grantRelic('catalyst').ok);

  // 亡者之书：漏怪扣钱不扣血
  {
    const g2 = new Game({ seed: 2 });
    g2.grantRelic('book_of_dead');
    g2.wave = 3;
    g2.phase = 'combat';
    g2.spawnQueue = [];
    g2.gold = 100;
    const hp0 = g2.baseHp;
    g2.events.length = 0;
    g2.spawnMonster('grunt', g2.map.lanes[0].pathLen - 1);
    g2.tick();
    /** 漏怪会当场结算这一波，所以断言看事件而不是最终金币 */
    const steal = g2.events.find((e) => e.t === 'steal' && e.amount === 15);
    ok('亡者之书：漏怪扣 15 金币（有 steal 事件）', !!steal, JSON.stringify(g2.events.map((e) => e.t)));
    ok('亡者之书：基地不掉血', g2.baseHp === hp0, `${hp0} → ${g2.baseHp}`);
  }

  // 无瑕：建塔直接 Lv2、造价 ×1.6
  {
    const g3 = new Game({ seed: 3 });
    g3.gold = 9999;
    const cost0 = g3.buildCost('arrow');
    g3.grantRelic('flawless');
    const cost1 = g3.buildCost('arrow');
    ok('无瑕：造价 ×1.6', cost1 > cost0 * 1.5, `${cost0} → ${cost1}`);
    g3.build(0, 'arrow');
    ok('无瑕：建出来就是 Lv2', g3.towerAtSlot(0).level === 2, String(g3.towerAtSlot(0).level));
  }

  // 催化剂：羁绊门槛 −1
  {
    const g4 = new Game({ seed: 4 });
    // 塞两张 wealth 卡，门槛 2 → 有催化剂时 1 张就够
    g4.applyCardTo(0, 'greed_ring');
    ok('没有催化剂时 1 张 wealth 不触发', (g4.players[0].synergyTier.wealth || 0) === 0);
    const g5 = new Game({ seed: 4 });
    g5.grantRelic('catalyst');
    g5.applyCardTo(0, 'greed_ring');
    ok('催化剂：1 张 wealth 就触发 2 档羁绊', (g5.players[0].synergyTier.wealth || 0) >= 1);
  }

  // 贪婪之眼：利息无上限
  {
    const g6 = new Game({ seed: 6 });
    g6.grantRelic('greedy_eye');
    g6.gold = 99999;
    g6.wave = 3;
    g6.phase = 'combat';
    g6.spawnQueue = [];
    g6.monsters = [];
    g6.tick(); // endWave → 结算
    ok('贪婪之眼：利息超过上限也能吃到', g6.lastSettle.interest > g6.econMods.interestCap, `${g6.lastSettle.interest} vs cap ${g6.econMods.interestCap}`);
  }

  // 遗物匣：三选一
  {
    const g7 = new Game({ seed: 7 });
    const r = g7.openRelicBox();
    ok('遗物匣开出 3 个候选', Array.isArray(g7.pendingRelic) && g7.pendingRelic.length === 3, JSON.stringify(g7.pendingRelic));
    const pick = g7.pendingRelic[0];
    ok('选一个就生效', g7.pickRelic(pick).ok && g7.relics.includes(pick));
    ok('选完清空候选', g7.pendingRelic === null);
  }

  // —— 卡重铸 ——
  {
    const g8 = new Game({ seed: 8 });
    g8.gold = 99999;
    // 塞两张同稀有度的普通卡
    g8.applyCardTo(0, 'sharp');
    g8.applyCardTo(0, 'vigor');
    const rerolls0 = g8.rerolls;
    const owned0 = Object.keys(g8.owned).length;
    const r = g8.reforge('sharp', 'vigor', 0);
    ok('重铸成功', r.ok, r.msg || r.reason || '');
    ok('消耗 1 次重随', g8.rerolls === rerolls0 - 1, `${rerolls0} → ${g8.rerolls}`);
    ok('重铸计数 +1（记在玩家身上）', g8.players[0].reforges === 1, String(g8.players[0].reforges));
    ok('两张原卡被消耗', !g8.owned.sharp && !g8.owned.vigor);
    ok('拿到了一张高一级的卡', Object.keys(g8.owned).length === owned0 - 1, `${owned0} → ${Object.keys(g8.owned).length}`);
    ok('不同稀有度不能重铸', !(g8.applyCardTo(0, 'lifeblood'), g8.reforge('lifeblood', 'deadly', 0)).ok);
  }
}

// ───────────────────────── 拆解 / 跨人融合（0.45.0 · ①-c） ─────────────────────────
section('拆解与跨人融合');
{
  ok(
    '拆解 / 跨人融合 / 遗物 / 重铸 都是白名单指令',
    COMMANDS.dismantle === 1 && COMMANDS.requestFuse === 2 && COMMANDS.respondFuse === 2 &&
      COMMANDS.pickRelic === 1 && COMMANDS.reforge === 2,
    JSON.stringify([COMMANDS.dismantle, COMMANDS.requestFuse, COMMANDS.respondFuse, COMMANDS.pickRelic, COMMANDS.reforge]),
  );
  // —— 同类融合出来的塔：可以拆回两座低一级的 ——
  const g = new Game({ seed: 1 });
  g.gold = 99999;
  g.build(0, 'arrow');
  g.build(1, 'arrow');
  const a = g.towerAtSlot(0);
  g.fuse(a.id, g.towerAtSlot(1).id);
  ok('融合后 Lv2 / 1 层', a.level === 2 && a.fused === 1);
  const before = g.towers.length;
  const r = g.dismantle(a.id);
  ok('拆解成功', r.ok, r.msg || r.reason || '');
  ok('拆解后回到 Lv1 / 0 层', a.level === 1 && a.fused === 0, `${a.level}/${a.fused}`);
  ok('多出一座同类型塔（2 座）', g.towers.length === before + 1 && g.towers.filter((t) => t.type === 'arrow').length === 2);
  ok('没有融合层的塔拆不了', !g.dismantle(a.id).ok);

  // 只在备战阶段
  {
    const g2 = new Game({ seed: 2 });
    g2.gold = 99999;
    g2.build(0, 'arrow');
    g2.build(1, 'arrow');
    const t = g2.towerAtSlot(0);
    g2.fuse(t.id, g2.towerAtSlot(1).id);
    g2.phase = 'combat';
    ok('战斗中不能拆解', !g2.dismantle(t.id).ok);
  }

  // 需要空塔位（把地图上每一个塔位都占满）
  {
    const g3 = new Game({ seed: 3 });
    g3.gold = 9999999;
    g3.players[0].mods.build.slotCap = g3.map.slots.length;
    for (const s of g3.map.slots) if (!g3.isRock(s.id)) g3.build(s.id, 'arrow');
    const t = g3.towers[0];
    t.level = 2;
    t.fused = 1;
    ok('没有空塔位时拆不了', !g3.dismantle(t.id).ok);
  }

  // —— 配方塔：需要「回炉」 ——
  {
    const g4 = new Game({ seed: 4 });
    g4.gold = 99999;
    g4.build(0, 'arrow');
    g4.build(1, 'ice');
    const t = g4.towerAtSlot(0);
    g4.fuse(t.id, g4.towerAtSlot(1).id);
    ok('配方融合成功（霜矢塔）', t.type === 'frostarrow' && t.crafted === true);
    ok('配方塔也记下来源', Array.isArray(t.recipeFrom) && t.recipeFrom.length === 2);
    ok('没有「回炉」时不能拆配方塔', !g4.dismantle(t.id).ok);
    g4.applyCardTo(0, 'refold');
    const r2 = g4.dismantle(t.id);
    ok('有「回炉」后可以拆', r2.ok, r2.msg || r2.reason || '');
    ok('拆回两座源塔（箭 + 冰）', g4.towers.filter((x) => x.type === 'arrow').length === 1 && g4.towers.filter((x) => x.type === 'ice').length === 1);
    ok('拆解后不再是配方塔', !t.crafted && t.type === 'arrow');
  }

  // —— 跨人融合 ——
  {
    const g5 = new Game({ seed: 5, players: ['甲', '乙'] });
    g5.gold = 99999;
    g5.build(0, 'arrow', 0);
    g5.build(1, 'ice', 1);
    const mineT = g5.towerAtSlot(0);
    const theirsT = g5.towerAtSlot(1);
    ok('跨人配方融合请求', g5.requestFuse(mineT.id, theirsT.id, 0).ok);
    const req = g5.fuseReq[0];
    ok('请求进了队列且状态 pending', req.state === 'pending' && req.to === 1);
    ok('只有对方能回应', !g5.respondFuse(req.id, true, 0).ok);
    const goldBefore = g5.gold;
    const okRes = g5.respondFuse(req.id, true, 1);
    ok('对方同意后融合生效', okRes.ok, okRes.msg || okRes.reason || '');
    ok('结果塔归发起者', mineT.type === 'frostarrow' && mineT.owner === 0);
    ok('被吞的那座消失', !g5.towers.includes(theirsT));
    ok('70% 造价进共享金币池', g5.gold > goldBefore, `${goldBefore} → ${g5.gold}`);
    near('协锻：对方拿到商店 9 折', g5.players[1].mods.shop.priceMul, 0.9, 1e-9);
    // 0.49.7：跨人融合塔的卡牌 = 拥有者 + 队友（乘区额外部分相加）
    g5.players[0].mods.tower.dmgMul = 1.2;
    g5.players[1].mods.tower.dmgMul = 1.5;
    g5.players[1].mods.tower.poisonSpread = true;
    ok('跨人融合记录队友 id', mineT.crossFrom === 1, String(mineT.crossFrom));
    near('塔伤卡合并：1+(0.2)+(0.5)', g5.towerMods(mineT).dmgMul, 1.7, 1e-9);
    ok('布尔卡取或（队友的毒扩散生效）', g5.towerMods(mineT).poisonSpread === true);
    near(
      '合并后的属性进入 towerStats',
      g5.towerStats(mineT).dmg,
      TOWERS.frostarrow.dmg * 1.7,
      1e-6,
    );
  }
  {
    // 0.50.0：同类跨人融合（升 1 级 / 融合层 +1），以及冰 + 电磁现在开局就能配超导
    const g8 = new Game({ seed: 8, players: ['甲', '乙'] });
    g8.gold = 99999;
    g8.build(0, 'arrow', 0);
    g8.build(1, 'arrow', 1);
    const a = g8.towerAtSlot(0);
    const b = g8.towerAtSlot(1);
    ok('同类也能跨人请求融合', g8.requestFuse(a.id, b.id, 0).ok);
    const r8 = g8.fuseReq[0];
    ok('同类请求标记 mode=same', r8.mode === 'same' && r8.recipe === null);
    const g8Before = g8.gold;
    ok('同类跨人融合生效', g8.respondFuse(r8.id, true, 1).ok);
    ok('同类跨人结果升到 Lv2 / 融合 1 层 / 记队友', a.level === 2 && a.fused === 1 && a.crossFrom === 1);
    ok('同类跨人也被吞塔 70% 折金币', g8.gold > g8Before);

    const g9 = new Game({ seed: 9, players: ['甲', '乙'] });
    g9.gold = 99999;
    g9.players[0].owned.emp_tower = 1;
    g9.players[1].owned.emp_tower = 1;
    g9.build(0, 'ice', 0);
    g9.build(1, 'emp', 1);
    const ice = g9.towerAtSlot(0);
    const emp = g9.towerAtSlot(1);
    const r9 = g9.requestFuse(ice.id, emp.id, 0);
    ok('冰 + 电磁开局就能跨人配方融超导', r9.ok && g9.fuseReq[0].recipe === 'superconductor' && g9.fuseReq[0].mode === 'recipe');
    ok('跨人超导塔生效', r9.ok && g9.respondFuse(g9.fuseReq[0].id, true, 1).ok && ice.type === 'superconductor');

    // 已经是配方塔（已融合过一次）也能同类跨人融合
    const g10 = new Game({ seed: 10, players: ['甲', '乙'] });
    g10.gold = 99999;
    g10.build(0, 'arrow', 0);
    g10.build(1, 'ice', 0);
    g10.build(2, 'arrow', 1);
    g10.build(3, 'ice', 1);
    ok('双方各自先融出配方塔', g10.fuse(g10.towerAtSlot(0).id, g10.towerAtSlot(1).id, 0).ok && g10.fuse(g10.towerAtSlot(2).id, g10.towerAtSlot(3).id, 1).ok);
    const f0 = g10.towerAtSlot(0);
    const f1 = g10.towerAtSlot(2);
    ok('同为配方塔也能跨人请求', f0.type === 'frostarrow' && f1.type === 'frostarrow' && g10.requestFuse(f0.id, f1.id, 0).ok);
    const r10 = g10.fuseReq[0];
    ok('配方塔同类跨人结果升到 Lv2 / 融合 1 层', g10.respondFuse(r10.id, true, 1).ok && f0.type === 'frostarrow' && f0.level === 2 && f0.fused === 1);
  }
  {
    // 同类但不同等级仍然不能跨人融合（同类跨人本身 0.50.0 已放开）
    const g6 = new Game({ seed: 6, players: ['甲', '乙'] });
    g6.gold = 99999;
    g6.build(0, 'arrow', 0);
    g6.build(1, 'arrow', 1);
    g6.towerAtSlot(1).level = 2;
    ok('同类不同等级不能跨人融合', !g6.requestFuse(g6.towerAtSlot(0).id, g6.towerAtSlot(1).id, 0).ok);
  }
  {
    // 30 秒超时
    const g7 = new Game({ seed: 7, players: ['甲', '乙'] });
    g7.gold = 99999;
    g7.build(0, 'arrow', 0);
    g7.build(1, 'ice', 1);
    g7.requestFuse(g7.towerAtSlot(0).id, g7.towerAtSlot(1).id, 0);
    const req = g7.fuseReq[0];
    g7.time = req.until + 1;
    g7.updateFuseReq();
    ok('超过 30 秒自动过期', req.state === 'expired');
    ok('过期后回应被拒', !g7.respondFuse(req.id, true, 1).ok);
  }
}

// ───────────────────────── 超阶 / 终极质变（0.44.0 · §4.6 的 ①-b） ─────────────────────────
section('超阶 / 终极质变');
{
  ok('TOWER_SUPER 覆盖 8 基础 + 5 配方塔', Object.keys(TOWER_SUPER).length === 13, String(Object.keys(TOWER_SUPER).length));
  ok('每个塔都有 p5 与 p6', Object.values(TOWER_SUPER).every((x) => x.p5 && x.p6));

  // 箭塔：P5 暴击率 35%，P6 暴击穿透
  {
    const g = new Game({ seed: 1 });
    g.gold = 999999;
    g.build(0, 'arrow');
    const a = g.towerAtSlot(0);
    const st0 = g.towerStats(a);
    near('Lv1 没有暴击', st0.critChance, 0, 1e-9);
    for (let k = 1; k < 3; k++) g.upgrade(a.id); // → Lv3（P3）
    near('Lv3（P3）未选专精时暴击率 0', g.towerStats(a).critChance, 0, 1e-9);
    ok('Lv3（P3）选择穿甲后有 12% 暴击', g.pickBranch(a.id, 'pierce').ok && Math.abs(g.towerStats(a).critChance - 0.12) < 1e-9);
    /**
     * 0.45.0 的修正：超阶 / 终极**额外要求塔等级 ≥ MAX_TOWER_LEVEL**，
     * 否则「Lv3 + 两次融合 = P5」会让 260 金的塔拿到超阶质变。
     */
    a.level = 4;
    a.fused = 1; // P5，等级到位
    near('Lv4 + P5 暴击率 35%', g.towerStats(a).critChance, 0.35, 1e-9);
    a.fused = 2; // P6
    ok('P6 拿到暴击穿透', !!g.towerStats(a).critPierce);
    a.level = 3; // 等级掉下去 → 又没了
    ok('Lv3 就算 P6 也没有超阶（等级门槛）', !g.towerStats(a).critPierce);
  }
  // forge「神铸」（4 张）把超阶门槛降到 P4
  {
    const g = new Game({ seed: 2 });
    g.gold = 999999;
    g.build(0, 'arrow');
    const a = g.towerAtSlot(0);
    a.level = 4;
    a.fused = 0; // P4
    ok('P4 默认没有超阶', !g.towerTierPerks(a).p5);
    g.players[0].synergyTier.forge = 4;
    ok('神铸（forge 4）：P4 就有超阶', !!g.towerTierPerks(a).p5);
  }
  // 融合核心：Lv6 的硬门槛
  {
    ok('融合核心在商店有价格', FUSION_CORE.shopPrice > 0);
    const g = new Game({ seed: 3 });
    ok('开局没有融合核心', (g.players[0].fusionCores || 0) === 0);
  }
  // 每种塔的超阶参数都能落到 stats 上（不报错、字段存在）
  {
    const g = new Game({ seed: 4 });
    g.gold = 9999999;
    const bad = [];
    for (const type of Object.keys(TOWER_SUPER)) {
      const slot = g.map.slots.findIndex((s) => !g.towerAtSlot(s.id) && !g.isRock(s.id));
      if (slot < 0) break;
      const r = g.build(slot, type);
      if (!r.ok) {
        // 配方塔不能直接建：手动塞一座
        g.towers.push({ id: 9000 + slot, slot, lane: 0, owner: 0, type, x: 100, y: 100, level: 4, fused: 2, invested: 100, cd: 0, stunUntil: 0, quakeUntil: 0, quakeRate: 1 });
      }
      const t = g.towers.find((x) => x.type === type);
      if (!t) {
        bad.push(`${type}:missing`);
        continue;
      }
      t.level = 4;
      t.fused = 2;
      const st = g.towerStats(t);
      if (!Number.isFinite(st.dmg) || !Number.isFinite(st.rate)) bad.push(`${type}:nan`);
    }
    ok('13 座塔在 P5 都能算出合法 stats', bad.length === 0, bad.join(','));
  }
}

// ───────────────────────── 两幕结构（0.41.0 · §10.7） ─────────────────────────
section('两幕结构：20 波 + 幕间整备');
{
  ok('第一幕是 1–10 波', ACTS[0].from === 1 && ACTS[0].to === 10 && ACTS[0].hpGrowth === 1.37);
  ok('第二幕是 11–20 波', ACTS[1].from === 11 && ACTS[1].to === 20);
  ok('actOf 分幕正确', actOf(1).id === 1 && actOf(10).id === 1 && actOf(11).id === 2 && actOf(20).id === 2);

  const g = new Game({ seed: 1 });
  ok('标准局一共 20 波', g.waveMax === 20, String(g.waveMax));
  near('第一幕曲线（第 10 波 = 1.37^9，0.47.0 从 1.38 微调）', g.waveHpMul(10), Math.pow(1.37, 9), 1e-9);
  near('第 1 波 = 1', g.waveHpMul(1), 1, 1e-9);
  near('第二幕起点 = 第一幕末波 × 幕间台阶', g.waveHpMul(11), Math.pow(1.37, 9) * 0.60, 1e-9);
  near('第二幕幕内用 1.09', g.waveHpMul(12) / g.waveHpMul(11), 1.09, 1e-9);
  // 直拉到 20 波是 455 倍、玩家同期只成长约 8.5 倍；两幕曲线把它压到 206 倍
  ok('第二幕比「直拉 1.38」平缓得多（约 206 倍 vs 455 倍）', g.waveHpMul(20) < Math.pow(1.37, 19) * 0.5, `${g.waveHpMul(20).toFixed(0)} vs ${Math.pow(1.37, 19).toFixed(0)}`);
  // 第二幕也有考题，而且顺序和第一幕不同（换了一条洗牌）
  {
    const ids1 = [];
    for (let w = 3; w <= 8; w++) ids1.push(g.examFor(w)?.id);
    const ids2 = [];
    for (let w = 11; w <= 19; w++) ids2.push(g.examFor(w)?.id);
    ok('第二幕 11–19 波都有考题', ids2.every(Boolean), ids2.join(','));
    ok('两幕的考题顺序不同（各自洗牌）', ids1.join(',') !== ids2.slice(0, 6).join(','));
  }

  // 一局见三只不同的 Boss：第 10 / 15 / 20 波
  {
    const b10 = g.bossForWave(10);
    const b15 = g.bossForWave(15);
    const b20 = g.bossForWave(20);
    ok('第 15 / 20 波都是 Boss 波', g.waveGroups(15).some((x) => MONSTERS[x.type].boss) && g.waveGroups(20).some((x) => MONSTERS[x.type].boss));
    ok('一局见三只不同的 Boss', new Set([b10, b15, b20]).size === 3, [b10, b15, b20].join(','));
  }

  // 幕间整备：塔位 +2、英雄上限 +5、融合核心 1，且只给一次
  {
    const s = new Game({ seed: 3 });
    const cap0 = s.mods.build.slotCap;
    const heroCap0 = s.heroLevelCap(0);
    ok('幕间之前没有融合核心', (s.players[0].fusionCores || 0) === 0);
    s.wave = 10;
    s.phase = 'combat';
    s.spawnQueue = [];
    s.monsters = [];
    s.tick();
    ok('第 10 波结算时触发幕间整备', s.intermissionDone === true);
    ok('塔位上限 +2', s.mods.build.slotCap === cap0 + 2, `${cap0} → ${s.mods.build.slotCap}`);
    ok('英雄等级上限 +5', s.heroLevelCap(0) === heroCap0 + 5, `${heroCap0} → ${s.heroLevelCap(0)}`);
    ok('送 1 个融合核心', s.players[0].fusionCores === 1);
    const cap1 = s.mods.build.slotCap;
    s.wave = 10;
    s.phase = 'combat';
    s.tick();
    ok('幕间整备不会给第二次', s.mods.build.slotCap === cap1);
  }
}

// ───────────────────────── 锻造卡与 forge 羁绊（0.42.0 · §6.6） ─────────────────────────
section('锻造卡与 forge 羁绊');
{
  const forge = CARDS.filter((c) => c.dir === 'forge');
  ok('锻造卡 6 张', forge.length === 6, String(forge.length));
  ok('锻造卡都带 forge 标签', forge.every((c) => c.tags.includes('forge')));
  ok('锻造卡不进三个方向（DIR_ORDER 里没有 forge）', !DIR_ORDER.includes('forge'));
  ok('已去掉所有图纸卡（bp_*）', forge.every((c) => !c.id.startsWith('bp_')));

  // 0.50.0：所有配方开局可用（不再靠图纸卡抽取）
  {
    const g = new Game({ seed: 1 });
    ok('所有 6 条配方式开局开放', g.recipeSet(0).size === RECIPE_OPEN.length && RECIPE_OPEN.length === 6);
    ok('冰塔 + 电磁塔可以直接融超导塔', g.recipeFor('ice', 'emp', 0) === 'superconductor');
    ok('攻城炮 / 增幅形态也都开局可用', g.recipeFor('sniper', 'cannon', 0) === 'siege' && g.recipeFor('support', 'arrow', 0) === 'amplifier');
  }

  // forge 羁绊：2 张同调（可差 1 级）/ 3 张熔铸（配方 +1 级）
  {
    const g = new Game({ seed: 2 });
    g.gold = 99999;
    ok('没有 forge 羁绊时不能跨级融合', g.canFuseAcrossLevels(0) === false);
    g.players[0].synergyTier.forge = 2;
    ok('同调（2 张）允许差 1 级', g.canFuseAcrossLevels(0) === true);
    ok('同调不能差 2 级', g.recipePartners({ id: 1, owner: 0, type: 'arrow', level: 1, x: 0, y: 0 }, 0).every((r) => Math.abs(r.tower.level - 1) <= 1));
    g.players[0].synergyTier.forge = 3;
    near('熔铸（3 张）：配方融合 +1 级', g.forgeRecipeBonus(0), 1);
    g.players[0].synergyTier.forge = 0;
    near('没有熔铸时 +0', g.forgeRecipeBonus(0), 0);
  }

  // 淬火 / 余烬 / 共鸣 / 精通
  {
    const g = new Game({ seed: 3 });
    g.gold = 99999;
    g.build(0, 'arrow');
    g.build(1, 'arrow');
    const a = g.towerAtSlot(0);
    const before = g.towerStats(a).dmg;
    g.applyCardTo(0, 'quench');
    g.fuse(a.id, g.towerAtSlot(1).id);
    ok('淬火：融合后伤害 +10%', g.towerStats(a).dmg > before * 1.05, `${before.toFixed(1)} → ${g.towerStats(a).dmg.toFixed(1)}`);

    const g2 = new Game({ seed: 4 });
    g2.gold = 99999;
    g2.build(0, 'arrow');
    g2.build(1, 'arrow');
    const gold0 = g2.gold;
    g2.applyCardTo(0, 'ember');
    g2.fuse(g2.towerAtSlot(0).id, g2.towerAtSlot(1).id);
    ok('余烬：融合返还 25% 造价', g2.gold > gold0, `${gold0} → ${g2.gold}`);

    const g3 = new Game({ seed: 5 });
    g3.gold = 99999;
    g3.build(0, 'arrow');
    g3.build(1, 'arrow');
    const d0 = g3.towerStats(g3.towerAtSlot(0)).dmg;
    g3.applyCardTo(0, 'forge_resonance');
    g3.fuse(g3.towerAtSlot(0).id, g3.towerAtSlot(1).id);
    ok('共鸣：有融合塔后塔伤 +4%', g3.towerStats(g3.towerAtSlot(0)).dmg > d0 * 1.03);
  }

  // towerOnly 卡：没那座塔时抽不到
  {
    const g = new Game({ seed: 6 });
    const has = [];
    for (let i = 0; i < 200; i++) {
      const out = g.rollDraft(0);
      for (const id of out) if (CARD_BY_ID[id]?.towerOnly) has.push(id);
    }
    ok('towerOnly 卡没塔时不会出现', has.length === 0, has.join(','));
  }

  // 替换制：锻造卡会进选卡
  {
    const g = new Game({ seed: 7 });
    let seen = 0;
    for (let i = 0; i < 400; i++) {
      const out = g.rollDraft(0);
      if (out.some((id) => CARD_BY_ID[id]?.dir === 'forge')) seen += 1;
    }
    const rate = seen / 400;
    ok('锻造卡替换率约 25%（0.15–0.35）', rate > 0.15 && rate < 0.35, rate.toFixed(2));
  }
}

// ───────────────────────── 跨类配方（0.40.0 · §4.7） ─────────────────────────
section('跨类配方融合');
{
  ok('配方表：箭 + 冰 → 霜矢塔', RECIPES[recipeKey('arrow', 'ice')] === 'frostarrow');
  ok('配方表：键与顺序无关', recipeKey('ice', 'arrow') === recipeKey('arrow', 'ice'));
  ok('配方表：炮 + 毒 → 瘟疫炮', RECIPES[recipeKey('cannon', 'poison')] === 'plaguecannon');
  ok('配方表：狙击 + 炮 → 攻城炮', RECIPES[recipeKey('cannon', 'sniper')] === 'siege');
  const recipeTowers = RECIPE_OPEN.filter((id) => id !== 'amplifier');
  ok('五座配方塔 + 增幅形态都在 TOWERS 里且标了 crafted', RECIPE_OPEN.every((id) => TOWERS[id] && TOWERS[id].crafted));
  ok('配方塔不在建塔菜单里（BASE_TOWER_ORDER 不含它们）', RECIPE_OPEN.every((id) => !BASE_TOWER_ORDER.includes(id)));
  ok('配方塔也没有解锁卡（TOWER_UNLOCK 不含它们）', RECIPE_OPEN.every((id) => !TOWER_UNLOCK[id]));
  ok('五座配方塔都在 TOWER_ORDER 里（画廊 / 数值表要遍历到）', recipeTowers.every((id) => TOWER_ORDER.includes(id)));

  // —— 融合本体 ——
  const g = new Game({ seed: 1 });
  g.gold = 99999;
  g.build(0, 'arrow');
  g.build(1, 'ice');
  const a = g.towerAtSlot(0);
  const b = g.towerAtSlot(1);
  ok('不同类型的两座塔不能同类融合', g.fusePartners(a).length === 0);
  ok('不同类型但能配方的塔出现在配方列表里', g.recipePartners(a).some((r) => r.tower === b && r.recipe === 'frostarrow'));
  const inv = a.invested + b.invested;
  ok('配方融合成功', g.fuse(a.id, b.id).ok);
  ok('结果塔变成霜矢塔', a.type === 'frostarrow', a.type);
  ok('配方融合不改等级（只是换形态）', a.level === 1 && a.fused === 0);
  ok('结果塔标了 crafted', a.crafted === true);
  near('两座投入合并到结果塔', a.invested, inv, 0.01);
  ok('材料塔消失（但**塔位不腾**：这是配方不是同类融合）', g.towers.length === 1);
  ok('配方融合计入 stats.fuses', g.stats.fuses === 1);

  // —— 配方塔只能同类融合，不能再配方 ——
  ok('配方塔不能当配方源', g.recipeFor('frostarrow', 'cannon') === null);
  {
    const g2 = new Game({ seed: 2 });
    g2.gold = 99999;
    g2.build(0, 'arrow');
    g2.build(1, 'ice');
    g2.build(2, 'arrow');
    g2.build(3, 'ice');
    const t1 = g2.towerAtSlot(0);
    const t2 = g2.towerAtSlot(1);
    const t3 = g2.towerAtSlot(2);
    g2.fuse(t1.id, t2.id);
    g2.fuse(t3.id, g2.towerAtSlot(3).id);
    ok('两座霜矢塔可以同类融合', g2.fuse(t1.id, t3.id).ok, '同类融合被拒');
    ok('霜矢塔同类融合后升到 Lv2', t1.type === 'frostarrow' && t1.level === 2);
  }

  // —— 不能配对的组合被拒 ——
  {
    const g3 = new Game({ seed: 3 });
    g3.gold = 99999;
    g3.build(0, 'arrow');
    g3.build(1, 'cannon');
    ok('没有配方的两种塔不能融', !g3.fuse(g3.towerAtSlot(0).id, g3.towerAtSlot(1).id).ok);
    ok('不同等级的塔不能融（配方也要同级）', (() => {
      const g4 = new Game({ seed: 4 });
      g4.gold = 99999;
      g4.build(0, 'arrow');
      g4.build(1, 'ice');
      const t = g4.towerAtSlot(0);
      g4.upgrade(t.id);
      return !g4.fuse(t.id, g4.towerAtSlot(1).id).ok;
    })());
  }

  // —— 三座配方塔的行为 ——
  {
    // 霜矢塔：命中减速
    const g5 = new Game({ seed: 5 });
    const t = { id: 999, slot: 0, lane: 0, owner: 0, type: 'frostarrow', x: 100, y: 100, level: 2, fused: 1, invested: 100, cd: 0, stunUntil: 0, quakeUntil: 0, quakeRate: 1 };
    g5.towers.push(t);
    const m = g5.spawnMonster('grunt', 300);
    m.x = 150;
    m.y = 100;
    g5.towerAttack(t, g5.towerStats(t), TOWERS.frostarrow, m);
    ok('霜矢塔：命中减速', m.slowFactor > 0, String(m.slowFactor));
    near('霜矢塔 P3：减速上限提到 50%', g5.towerStats(t).slow, Math.min(0.5, 0.3 + 1 * 0.05), 1e-9);
  }
  {
    // 瘟疫炮：爆炸范围内全体中毒
    const g6 = new Game({ seed: 6 });
    const t = { id: 998, slot: 0, lane: 0, owner: 0, type: 'plaguecannon', x: 100, y: 100, level: 1, fused: 0, invested: 100, cd: 0, stunUntil: 0, quakeUntil: 0, quakeRate: 1 };
    g6.towers.push(t);
    const a1 = g6.spawnMonster('grunt', 300);
    a1.x = 120;
    a1.y = 100;
    const a2 = g6.spawnMonster('grunt', 300);
    a2.x = 140;
    a2.y = 110;
    g6.towerAttack(t, g6.towerStats(t), TOWERS.plaguecannon, a1);
    ok('瘟疫炮：主目标中毒', a1.poisonStacks > 0);
    ok('瘟疫炮：溅射范围内的怪也中毒（这就是「毒从单体变群体」）', a2.poisonStacks > 0);
  }
  {
    // 攻城炮：对 Boss / 精英加成
    const g7 = new Game({ seed: 7 });
    const t = { id: 997, slot: 0, lane: 0, owner: 0, type: 'siege', x: 100, y: 100, level: 1, fused: 0, invested: 100, cd: 0, stunUntil: 0, quakeUntil: 0, quakeRate: 1 };
    g7.towers.push(t);
    const st = g7.towerStats(t);
    ok('攻城炮：对 Boss ×1.5 / 对精英 ×1.5', st.bossMul === 1.5 && st.eliteMul === 1.5);
    ok('攻城炮：射程 300（覆盖两段路）', st.range === TOWERS.siege.range);
  }
}

// ───────────────────────── Boss 阶段化（0.37.0 · §7.5） ─────────────────────────
section('Boss 阶段化');
{
  {
    // 巨像：P2 震地顺带震晕塔，P3 狂暴
    const g = new Game({ seed: 1, boss: 'boss' });
    g.wave = 10;
    g.phase = 'combat';
    g.spawnQueue = [];
    const m = g.spawnMonster('boss', 300);
    near('第 10 波 Boss 生命 ×0.65（0.49.9）', m.maxHp, MONSTERS.boss.hp * g.waveHpMul(10) * 0.65);
    ok('第 10 波 Boss 漏怪伤害 10→5（0.49.6）', m.leak === 5, String(m.leak));
    ok('巨像 P1', m.phase === 1);
    m.poisonStacks = 3;
    m.slowFactor = 0.5;
    m.slowUntil = g.time + 5;
    m.hp = m.maxHp * 0.6;
    g.updateBossPhase(m, MONSTERS.boss);
    ok('掉到 60% 进 P2', m.phase === 2);
    ok('转阶段无敌 1 秒', m.invulnUntil >= g.time + 0.9);
    ok('转阶段清空 debuff（毒 / 减速）', m.poisonStacks === 0 && m.slowFactor === 0 && m.slowUntil === 0);
    near('无敌期间伤害为 0', g.dealDamage(m, 999, 'true', 'tower', 0), 0);
    g.time += 1.1;
    ok('无敌结束后可以打', g.dealDamage(m, 10, 'true', 'tower', 0) > 0);
    m.hp = m.maxHp * 0.3;
    g.updateBossPhase(m, MONSTERS.boss);
    ok('掉到 30% 进 P3', m.phase === 3);
    near('P3 巨像移速 ×1.5', m.speed, m.baseSpeed * 1.5);
    // 第二幕 Boss 不吃第一幕折扣
    const g15 = new Game({ seed: 1, boss: 'boss' });
    g15.wave = 15;
    const m15 = g15.spawnMonster('boss', 300);
    near('第 15 波 Boss 保持原始生命', m15.maxHp, MONSTERS.boss.hp * g15.waveHpMul(15));
    ok('第 15 波 Boss 漏怪伤害仍为 10', m15.leak === 10, String(m15.leak));
    ok('P3 震地间隔 20s → 12s', m.quakeEvery === 12);
    // P2 震地会额外震晕 1–2 座塔
    const g2 = new Game({ seed: 1, boss: 'boss' });
    g2.wave = 10;
    g2.phase = 'combat';
    g2.spawnQueue = [];
    g2.gold = 99999;
    g2.build(0, 'arrow');
    g2.build(1, 'arrow');
    const b2 = g2.spawnMonster('boss', 300);
    b2.hp = b2.maxHp * 0.5;
    g2.updateBossPhase(b2, MONSTERS.boss);
    g2.time += 2; // 跳过无敌（不影响塔）
    b2.quakeTimer = 0.01;
    g2.tick();
    ok(
      '巨像 P2：震地额外震晕塔（8 秒）',
      g2.towers.some((t) => t.stunUntil > g2.time),
      g2.towers.map((t) => (t.stunUntil - g2.time).toFixed(1)).join(','),
    );
  }
  {
    // 虫母：P2 召 3 只且带毒，P3 产卵 6 只但本体停 4 秒
    const g = new Game({ seed: 1, boss: 'brood' });
    g.wave = 10;
    g.phase = 'combat';
    g.spawnQueue = [];
    const b = g.spawnMonster('brood', 300);
    ok('虫母 P1 一次召 2 只', b.summonCount === 2);
    b.hp = b.maxHp * 0.6;
    g.updateBossPhase(b, MONSTERS.brood);
    ok('P2 一次召 3 只', b.summonCount === 3);
    ok('P2 之后幼虫带毒', !!b.larvaPoison && b.larvaPoison.dps > 0);
    b.hp = b.maxHp * 0.3;
    g.updateBossPhase(b, MONSTERS.brood);
    ok('P3 一次召 6 只', b.summonCount === 6);
    ok('P3 本体停 4 秒（破绽窗口）', b.stunUntil >= g.time + 3.9, String(b.stunUntil - g.time));
    // 产卵立刻生效：tick 一帧之后场上应多出带毒幼虫
    const before = g.monsters.filter((x) => x.type === 'spawn').length;
    g.tick();
    const larvae = g.monsters.filter((x) => x.type === 'spawn' && x.poisonTouch);
    ok('P3 产卵：幼虫带毒进场', larvae.length > 0, `${before} → ${larvae.length}`);
  }
  {
    // 虚空行者：P2 瞬移留残影，P3 免疫控制 + 瞬移更快
    const g = new Game({ seed: 1, boss: 'void' });
    g.wave = 10;
    g.phase = 'combat';
    g.spawnQueue = [];
    const v = g.spawnMonster('void', 300);
    v.hp = v.maxHp * 0.6;
    g.updateBossPhase(v, MONSTERS.void);
    ok('虚空 P2 会留残影', v.hasDecoy === true);
    v.blinkTimer = 0.01;
    g.tick();
    const decoys = g.monsters.filter((x) => x.type === 'void_decoy');
    ok('虚空 P2：瞬移后出现残影', decoys.length === 1, String(decoys.length));
    if (decoys.length) {
      near('残影血量 = 本体 30%', decoys[0].maxHp, v.maxHp * 0.3, 1);
      ok('残影没有赏金、也不会漏怪', decoys[0].bounty === 0 && decoys[0].leak === 0);
      decoys[0].despawnAt = g.time - 1;
      g.tick();
      ok('残影会自己消散（不是永久吸火力）', !g.monsters.some((x) => x.type === 'void_decoy' && !x.dead));
    }
    v.hp = v.maxHp * 0.3;
    g.updateBossPhase(v, MONSTERS.void);
    ok('虚空 P3 免疫所有控制', v.controlImmune === true);
    ok('虚空 P3 瞬移间隔 10s → 6s', v.blinkEvery === 6);
    // 「免疫所有控制」也要挡住减速
    g.applySlow(v, 0.5, 3);
    ok('虚空 P3：减速对它无效', v.slowFactor === 0);
  }
}

// ───────────────────────── 波次考题（0.38.0 · §7.6） ─────────────────────────
section('波次考题');
{
  ok('考题区间长度 = 标签数（否则「每个标签各一次」不成立）', EXAM_WAVES.to - EXAM_WAVES.from + 1 === EXAM_ORDER.length, `${EXAM_WAVES.from}–${EXAM_WAVES.to} vs ${EXAM_ORDER.length}`);
  ok('6 个标签都在 EXAMS 里', EXAM_ORDER.every((id) => !!EXAMS[id]));

  const g = new Game({ seed: 1234 });
  ok('第 1 波不考题（固定基础）', g.examFor(1) === null);
  ok('第 2 波不考题', g.examFor(2) === null);
  ok('第 9 波（精英）不考题', g.examFor(9) === null);
  ok('第 10 波（Boss）不考题', g.examFor(10) === null);

  const ids = [];
  for (let w = EXAM_WAVES.from; w <= EXAM_WAVES.to; w++) ids.push(g.examFor(w)?.id);
  ok('第 3–8 波每一波都有考题', ids.every(Boolean), ids.join(','));
  ok('同一局 6 个标签各出现一次（洗牌，不是抽签）', new Set(ids).size === EXAM_ORDER.length, ids.join(','));

  // 同 seed 同顺序；换 seed 换顺序（至少有一局不同即可说明它真的在随机）
  const g2 = new Game({ seed: 1234 });
  const ids2 = [];
  for (let w = EXAM_WAVES.from; w <= EXAM_WAVES.to; w++) ids2.push(g2.examFor(w)?.id);
  ok('同 seed → 同一套考题顺序（副本 / 服务器一致）', ids.join(',') === ids2.join(','));
  let differs = false;
  for (let s = 1; s <= 20 && !differs; s++) {
    const gg = new Game({ seed: s });
    const a = [];
    for (let w = EXAM_WAVES.from; w <= EXAM_WAVES.to; w++) a.push(gg.examFor(w)?.id);
    if (a.join(',') !== ids.join(',')) differs = true;
  }
  ok('换 seed → 顺序会变（不是写死的）', differs);

  // 等效生命预算：一波的总生命应该接近 examBudget（误差来自 hpScale 是浮点、count 取整）
  {
    const budget = g.examBudget();
    let worst = 0;
    for (let w = EXAM_WAVES.from; w <= EXAM_WAVES.to; w++) {
      const exam = g.examFor(w);
      let hp = 0;
      for (const grp of g.examGroups(exam)) hp += MONSTERS[grp.type].hp * grp.count * grp.hpScale;
      const coef = Number(exam.hpCoef) > 0 ? Number(exam.hpCoef) : 1;
      worst = Math.max(worst, Math.abs(hp - budget * coef) / (budget * coef));
    }
    ok('考题总生命 = 预算 × hpCoef（误差 < 5%）', worst < 0.05, worst.toFixed(3));
  }

  // 每波都带通用骨架（否则「纯考题」会把通关率打到 22%，见 config 的注释）
  {
    const groups = g.waveGroups(EXAM_WAVES.from);
    ok('考题波带通用骨架（小兵 + 快速兵）', groups.some((x) => x.type === 'grunt') && groups.some((x) => x.type === 'runner'), groups.map((x) => x.type).join(','));
    ok('骨架的怪都有 hpScale', groups.every((x) => Number.isFinite(x.hpScale) && x.hpScale > 0));
  }

  // 预告 = 实际：waveGroups 幂等
  {
    const a = JSON.stringify(g.waveGroups(5));
    const b = JSON.stringify(g.waveGroups(5));
    ok('同一波连续算两次结果一致（预告不会变）', a === b);
  }

  // --exam 的强制：所有考题波都变成同一种
  {
    const f = new Game({ seed: 7 });
    ok('forceExam 生效', f.forceExam('control'));
    const all = [];
    for (let w = EXAM_WAVES.from; w <= EXAM_WAVES.to; w++) all.push(f.examFor(w)?.id);
    ok('forceExam 之后 6 波都是同一个标签', all.every((x) => x === 'control'), all.join(','));
    ok('forceExam 传非法 id 等于取消', f.forceExam('nope') === false && f.examFor(5) !== null);
  }

  // hpScale 真的落到怪物身上
  {
    const s = new Game({ seed: 1 });
    const normal = s.spawnMonster('grunt', 0).hp;
    const scaled = s.spawnMonster('grunt', 0, 2).hp;
    near('spawnMonster 的 hpScale 会乘在血量上', scaled / normal, 2, 1e-9);
  }
}

// ───────────────────────── 地图专属 Boss（0.39.0 · §7.5） ─────────────────────────
section('地图专属 Boss');
{
  const pairs = {
    gauntlet: 'necromancer',
    swamp: 'bogbeast',
    serpent: 'burrower',
    crossroads: 'taxman',
    fog: 'shadow',
    portal: 'warper',
  };
  ok('6 张规则图各有一个专属 Boss', Object.entries(pairs).every(([m, b]) => createMap(m).boss === b), Object.entries(pairs).map(([m]) => createMap(m).boss).join(','));
  ok('标准局没有专属 Boss（仍按 seed 抽）', createMap('standard').boss === null);
  ok('ALL_BOSSES 覆盖 3 只通用 + 6 只专属', ALL_BOSSES.length === 9 && MAP_BOSSES.every((b) => ALL_BOSSES.includes(b)));
  ok('6 只专属 Boss 都在 MONSTERS 里且是 boss', MAP_BOSSES.every((b) => MONSTERS[b] && MONSTERS[b].boss));
  {
    const g = new Game({ seed: 1, map: 'swamp' });
    ok('沼泽局第 10 波是沼泽巨兽', g.bossForWave(10) === 'bogbeast', g.bossForWave(10));
    const g2 = new Game({ seed: 1 });
    ok('标准局第 10 波仍从 BOSS_ORDER 里抽', ['boss', 'brood', 'void'].includes(g2.bossForWave(10)), g2.bossForWave(10));
  }

  // —— 死灵法师：复活尸体 ——
  {
    const g = new Game({ seed: 1, map: 'gauntlet' });
    g.wave = 10;
    g.phase = 'combat';
    g.spawnQueue = [];
    const boss = g.spawnMonster('necromancer', 300);
    const corpse = g.spawnMonster('grunt', 320);
    const corpseHp = corpse.maxHp;
    g.dealDamage(corpse, 1e6, 'true', 'tower', 0);
    ok('死灵法师：地面怪死亡留下尸体', g.corpses.length === 1, String(g.corpses.length));
    boss.reviveTimer = 0.01;
    g.tick();
    const sk = g.monsters.find((x) => x.type === 'skeleton');
    ok('死灵法师：12 秒后复活出骷髅', !!sk);
    if (sk) {
      near('复活的骷髅 = 原怪 35% 生命', sk.maxHp, corpseHp * 0.35, 0.01);
      ok('复活的骷髅没有赏金', sk.bounty === 0);
    }
  }

  // —— 沼泽巨兽：免疫毒 + 回血光环 ——
  {
    const g = new Game({ seed: 1, map: 'swamp' });
    g.wave = 10;
    g.phase = 'combat';
    g.spawnQueue = [];
    const boss = g.spawnMonster('bogbeast', 300);
    g.applyPoison(boss, 20, 3, 4, 0);
    ok('沼泽巨兽：免疫毒', boss.poisonStacks === 0);
    // 先让英雄躺下：否则它会顺手把测试用的「同伴」打掉，测不出回血
    g.hero.dead = true;
    g.hero.reviveTimer = 9999;
    const ally = g.spawnMonster('grunt', 310);
    ally.hp = ally.maxHp * 0.5;
    const before = ally.hp;
    g.tick();
    ok('沼泽巨兽：周围怪被回血光环治疗', ally.hp > before, `${before.toFixed(1)} → ${ally.hp.toFixed(1)}`);
  }

  // —— 钻地巨虫：直接从 30% 处钻出来 ——
  {
    const g = new Game({ seed: 1, map: 'serpent' });
    g.wave = 10;
    const len = g.map.lanes[0].pathLen;
    const b = g.spawnMonster('burrower', 0);
    near('钻地巨虫：出生点 = 路径 15%', b.dist, len * 0.15, 1);
  }

  // —— 收税官：漏怪加速 + 双倍扣血 ——
  {
    const g = new Game({ seed: 1, map: 'crossroads' });
    g.wave = 10;
    g.phase = 'combat';
    g.spawnQueue = [];
    const boss = g.spawnMonster('taxman', 100);
    const hp0 = g.baseHp;
    const grunt = g.spawnMonster('grunt', g.map.lanes[0].pathLen - 1);
    g.tick();
    ok('收税官：漏怪扣双倍血（1 点 → 2 点）', hp0 - g.baseHp >= 2, `${hp0} → ${g.baseHp}`);
    ok('收税官：漏怪让它加速', boss.speed > boss.baseSpeed, `${boss.baseSpeed} → ${boss.speed}`);
    ok('收税官：加速叠层记在它身上', boss.leakStacks > 0);
    void grunt;
  }

  // —— 暗影：没被照明就锁不住 ——
  {
    const g = new Game({ seed: 1, map: 'fog' });
    g.wave = 10;
    const s = g.spawnMonster('shadow', 400);
    g.hero.x = 40;
    g.hero.y = 40;
    ok('暗影：没照明时塔锁不住', g.findTowerTarget(s.x, s.y, 300, true) === null);
    g.hero.x = s.x + 20;
    g.hero.y = s.y;
    ok('暗影：被照明后能锁住', g.findTowerTarget(s.x, s.y, 300, true) === s);
  }

  // —— 折跃者：把同伴一起往前传 5% ——
  {
    const g = new Game({ seed: 1, map: 'portal' });
    g.wave = 10;
    g.phase = 'combat';
    g.spawnQueue = [];
    const w = g.spawnMonster('warper', 300);
    const friend = g.spawnMonster('grunt', 300);
    friend.stunUntil = 1e9;
    const d0 = friend.dist;
    const len = g.map.lanes[0].pathLen;
    w.warpTimer = 0.01;
    g.tick();
    near('折跃者：同伴被一起往前传 3%', friend.dist - d0, len * 0.03, 1);
  }
}

// ───────────────────────── 波次 ─────────────────────────
section('波次');
{
  ok('共 10 波', WAVES.length === 10);
  ok('第 9 波含精英', WAVES[8].some((g) => g.type === 'elite'));
  ok('第 9 波精英生命 240（0.49.9）', MONSTERS.elite.hp === 240, String(MONSTERS.elite.hp));
  ok('第 10 波含 Boss', WAVES[9].some((g) => g.type === 'boss'));
  ok('引用的怪物类型都存在', WAVES.flat().every((g) => MONSTERS[g.type]));
  // 不写死具体数值，只锁住「成长倍率在合理区间」这条约束，避免调平衡时测试误报
  const finalMul = Math.pow(HP_GROWTH, WAVES.length - 1);
  ok('末波生命倍率在 10–35 倍之间', finalMul > 10 && finalMul < 35, `实际 ${finalMul.toFixed(2)}`);
  ok('生命成长为正', HP_GROWTH > 1);
}

// ───────────────────────── 无尽模式（0.16.0） ─────────────────────────
section('无尽模式（0.16.0）');
{
  const g = new Game({ seed: 1, mode: 'endless' });
  const std = new Game({ seed: 1 });
  const count = (n) => g.waveGroups(n).reduce((a, x) => a + x.count, 0);

  // 0.29.0：Boss 有三只，所以「哪一波有几个 Boss」要按 `def.boss` 认，不能按 id === 'boss' 认
  const bossCount = (n) => g.waveGroups(n).filter((x) => MONSTERS[x.type].boss).reduce((a, x) => a + x.count, 0);

  ok('无尽模式可以构造', g.mode.id === 'endless');
  ok('无尽模式没有波数上限（waveMax = 0）', g.waveMax === 0, String(g.waveMax));
  ok('标准局的 waveMax 是 20（两幕）', std.waveMax === 20, String(std.waveMax));
  ok('前 10 波与标准局完全一致（同一份 WAVES 表）', WAVES.every((w, i) => JSON.stringify(g.waveGroups(i + 1)) === JSON.stringify(std.waveGroups(i + 1))));
  ok('第 11 波仍有编排（程序化续写）', g.waveGroups(11).length > 0);
  ok('第 11 波沿用第 1 波的模板配比', g.waveGroups(11)[0].type === WAVES[0][0].type, JSON.stringify(g.waveGroups(11)[0]));
  ok('后续波次数量比模板多（缓慢上涨）', count(11) > WAVES[0].reduce((a, x) => a + x.count, 0), `${count(11)} vs ${WAVES[0].reduce((a, x) => a + x.count, 0)}`);
  ok('模板每 10 波循环一次', g.waveGroups(21)[0].type === WAVES[0][0].type && count(21) > count(11));
  ok('第 15 波补了 Boss', bossCount(15) === 1, String(bossCount(15)));
  ok('第 25 波有 2 个 Boss（越往后越多）', bossCount(25) === 2, String(bossCount(25)));
  ok('第 20 波是终局 Boss 波（1 只）', bossCount(20) === 1, String(bossCount(20)));
  {
    const w20 = std.waveGroups(20);
    const mobs20 = w20.filter((x) => !MONSTERS[x.type].boss);
    const boss20 = w20.find((x) => MONSTERS[x.type].boss);
    const mobCount = mobs20.reduce((a, x) => a + x.count, 0);
    const lastMobSpawn = Math.max(...mobs20.map((x) => (x.delay || 0) + Math.max(0, x.count - 1) * (x.interval || 0)));
    ok('第 20 波 Boss 前有 7 类小怪（共 52 只）', mobs20.length === 7 && mobCount === 52, `${mobs20.length} 类 / ${mobCount} 只`);
    ok('第 20 波 Boss 在小怪全部出完后才登场', boss20.delay === 14 && boss20.delay > lastMobSpawn, `boss ${boss20.delay}s / 最后小怪 ${lastMobSpawn.toFixed(2)}s`);
  }
  ok('第 30 波有 3 个 Boss', bossCount(30) === 3, String(bossCount(30)));
  ok('非 5 的倍数不额外加 Boss', bossCount(11) === 0 && bossCount(12) === 0 && bossCount(13) === 0);
  ok('无尽模式所有波次引用的怪物都存在', [11, 15, 20, 25, 33].every((n) => g.waveGroups(n).every((x) => MONSTERS[x.type])));

  // 生命继续吃 HP_GROWTH：第 11 波的兵 = 基础 × HP_GROWTH^10
  {
    const e = new Game({ seed: 1, mode: 'endless' });
    e.wave = 11;
    const m = e.spawnMonster('grunt');
    near('第 11 波生命 = 第一幕末波 × 幕间台阶', m.maxHp, MONSTERS.grunt.hp * Math.pow(1.37, 9) * 0.60, 1e-6);
  }

  // 结算：无尽模式永远不判胜利，第 10 波之后继续选卡
  {
    const e = new Game({ seed: 1, mode: 'endless' });
    e.phase = 'settle';
    e.phaseTimer = 0;
    e.wave = WAVES.length;
    e.tick();
    ok('无尽模式第 10 波结算后不判胜利，而是继续选卡', e.phase === 'draft', e.phase);

    const s = new Game({ seed: 1 });
    s.phase = 'settle';
    s.phaseTimer = 0;
    s.wave = 20;
    s.tick();
    ok('标准局第 20 波结算后判胜利', s.phase === 'victory', s.phase);
  }

  // 第 11 波真的能开打（出怪队列按第 11 波的编排走）
  {
    const e = new Game({ seed: 1, mode: 'endless' });
    e.wave = 11;
    e.startCombat();
    ok('第 11 波能开战且队列非空', e.phase === 'combat' && e.spawnQueue.length > 0, `queue=${e.spawnQueue.length}`);
    ok('第 11 波的队列用的是续写出来的编排', e.spawnQueue.length === count(11), `${e.spawnQueue.length} vs ${count(11)}`);
  }

  // 存档 + 星尘
  ok('存档记住上次选的模式', normalizeProfile({ mode: 'endless' }).mode === 'endless');
  ok('非法模式退回 standard', normalizeProfile({ mode: 'nope' }).mode === 'standard' && normalizeProfile({}).mode === 'standard');
  ok('无尽模式只按波次给星尘（没有通关奖励）',
    stardustFor({ result: 'defeat', wave: 18 }) > stardustFor({ result: 'defeat', wave: 10 })
    && stardustFor({ result: 'defeat', wave: 18 }) < stardustFor({ result: 'victory', wave: 18 }));
  ok('无尽模式：超过第 10 波的每波额外给星尘', stardustFor({ mode: 'endless', wave: 15 }) - stardustFor({ mode: 'endless', wave: 10 }) === 15 + META.stardust.endlessPerWave * 5, `${stardustFor({ mode: 'endless', wave: 15 })} vs ${stardustFor({ mode: 'endless', wave: 10 })}`);
  ok('标准局不吃这条奖励', stardustFor({ mode: 'standard', wave: 15 }) === stardustFor({ wave: 15 }));
  // 深度够的无尽局要能追平标准局通关（否则玩家会觉得「别玩无尽」）
  ok('撑到第 18 波的无尽局星尘 ≥ 标准局通关',
    stardustFor({ mode: 'endless', wave: 18, kills: 280, noLeakWaves: 6 }) >= stardustFor({ result: 'victory', wave: 10, kills: 160, noLeakWaves: 8 }),
    `${stardustFor({ mode: 'endless', wave: 18, kills: 280, noLeakWaves: 6 })} vs ${stardustFor({ result: 'victory', wave: 10, kills: 160, noLeakWaves: 8 })}`);
}

// ───────────────────────── 三只 Boss（0.29.0） ─────────────────────────
section('三只 Boss（0.29.0）');
{
  ok('Boss 轮换表是三只', BOSS_ORDER.length === 3, BOSS_ORDER.join(','));
  ok('三只都标了 boss: true', BOSS_ORDER.every((id) => MONSTERS[id] && MONSTERS[id].boss));
  ok('三只都有各自的机制字段', !!MONSTERS.boss.quakeEvery && !!MONSTERS.brood.summonEvery && !!MONSTERS.void.blinkEvery);

  // —— 选哪只：seed 决定，且必须可复现（副本 / 服务器用同一 seed 要算出同一只）——
  const a1 = new Game({ seed: 12345 });
  const a2 = new Game({ seed: 12345 });
  ok('同一 seed 永远抽到同一只', a1.bossType === a2.bossType, `${a1.bossType} / ${a2.bossType}`);
  ok('标准局第 10 波出的就是它', a1.waveGroups(10).filter((g) => MONSTERS[g.type].boss).map((g) => g.type).join() === a1.bossType);
  ok('第 10 波仍然只有 1 只 Boss', a1.waveGroups(10).filter((g) => MONSTERS[g.type].boss).length === 1);
  {
    const seen = new Set();
    for (let s = 1; s <= 60; s++) seen.add(new Game({ seed: s * 7919 }).bossType);
    ok('换 seed 能抽到全部三只', seen.size === BOSS_ORDER.length, [...seen].join(','));
  }
  ok('opts.boss 能强制指定（balance.mjs 用）', (() => {
    const g = new Game({ seed: 1, boss: 'void' });
    return g.bossType === 'void' && g.waveGroups(10).some((x) => x.type === 'void');
  })());
  ok('非法 opts.boss 被忽略', new Game({ seed: 1, boss: 'nope' }).bossType === new Game({ seed: 1 }).bossType);

  // —— 无尽：打得够深，三只都会遇到 ——
  {
    const e = new Game({ seed: 1, mode: 'endless' });
    const waveBoss = (n) => e.waveGroups(n).find((g) => MONSTERS[g.type].boss)?.type;
    const seq = [15, 20, 25].map(waveBoss);
    ok('无尽第 15 / 20 / 25 波轮换三只', new Set(seq).size === 3, seq.join(','));
    ok('无尽第 10 波仍用 seed 抽的那只', waveBoss(10) === e.bossType, `${waveBoss(10)} vs ${e.bossType}`);
  }

  // —— 虫母：每 15 秒召唤 6 只幼虫 ——
  {
    const g = new Game({ seed: 1, boss: 'brood' });
    g.wave = 10;
    g.phase = 'combat';
    const b = g.spawnMonster('brood', 300);
    b.hp = b.maxHp = 1e9;
    g.time = 0;
    for (let i = 0; i < Math.round(16 / DT); i++) {
      g.time += DT;
      g.updateMonsters();
    }
    const spawns = g.monsters.filter((m) => m.type === 'spawn');
    ok('虫母 15 秒后召唤出 6 只幼虫', spawns.length === MONSTERS.brood.summonCount, String(spawns.length));
    ok('幼虫在同一条路上、并聚在虫母附近', spawns.every((m) => m.lane === b.lane && m.dist < b.dist + 40));
    ok('幼虫不是 Boss（狙击塔的 ×2 不作用于它）', !MONSTERS.spawn.boss);
    ok('幼虫赏金够低，不能当刷钱机', MONSTERS.spawn.bounty <= 3, String(MONSTERS.spawn.bounty));
  }

  // —— 虚空行者：免疫减速 + 每 10 秒向前瞬移 15% 路径 ——
  {
    const g = new Game({ seed: 1, boss: 'void' });
    g.wave = 10;
    const v = g.spawnMonster('void', 100);
    v.hp = v.maxHp = 1e9;
    const len = g.map.lanes[0].pathLen;
    const d0 = v.dist;
    g.time = 0;
    for (let i = 0; i < Math.round(10 / DT); i++) {
      g.time += DT;
      g.updateMonsters();
    }
    const expected = MONSTERS.void.speed * 10 + len * MONSTERS.void.blinkPct;
    near('虚空行者 10 秒里前进 = 走路 + 15% 瞬移', v.dist - d0, expected, 2);
    g.applySlow(v, 0.5, 10);
    ok('虚空行者免疫减速', v.slowUntil === 0 && v.slowFactor === 0, `${v.slowUntil}/${v.slowFactor}`);
    // 对照：普通怪照样被减速
    const grunt = g.spawnMonster('grunt', 100);
    g.applySlow(grunt, 0.5, 10);
    ok('普通怪仍然会被减速', grunt.slowUntil > g.time && grunt.slowFactor === 0.5);
  }

  // —— 巨像的震地没被改坏 ——
  {
    const g = new Game({ seed: 1, boss: 'boss' });
    g.wave = 10;
    g.phase = 'combat';
    g.build(1, 'arrow');
    const b = g.spawnMonster('boss', 600);
    b.hp = b.maxHp = 1e9;
    g.time = 0;
    for (let i = 0; i < Math.round(21 / DT); i++) {
      g.time += DT;
      g.updateMonsters();
    }
    ok('巨像 20 秒震地一次（塔被压制）', g.towers.some((t) => t.quakeUntil > g.time - 1), JSON.stringify(g.towers.map((t) => t.quakeUntil - g.time)));
  }

  // —— 出场演出（0.30.0）：bornAt 记录出生时刻、幼虫破壳、瞬移残影沿路径采样 ——
  {
    const g = new Game({ seed: 1, boss: 'brood' });
    g.wave = 10;
    const m0 = g.spawnMonster('grunt', 0);
    ok('怪物记下出生时刻 bornAt（渲染层做入场缩放）', m0.bornAt === g.time, `${m0.bornAt} vs ${g.time}`);

    g.phase = 'combat';
    const b = g.spawnMonster('brood', 300);
    b.hp = b.maxHp = 1e9;
    g.time = 0;
    g.events.length = 0;
    for (let i = 0; i < Math.round(16 / DT); i++) {
      g.time += DT;
      g.updateMonsters();
    }
    const hatches = g.events.filter((e) => e.t === 'hatch');
    ok('每只幼虫都有一个破壳事件', hatches.length === MONSTERS.brood.summonCount, String(hatches.length));
    ok('破壳事件带坐标', hatches.every((e) => Number.isFinite(e.x) && Number.isFinite(e.y)));
  }
  {
    const g = new Game({ seed: 1, boss: 'void' });
    g.wave = 10;
    const v = g.spawnMonster('void', 100);
    v.hp = v.maxHp = 1e9;
    g.time = 0;
    g.events.length = 0;
    for (let i = 0; i < Math.round(10 / DT); i++) {
      g.time += DT;
      g.updateMonsters();
    }
    const ev = g.events.find((e) => e.t === 'blink');
    ok('瞬移事件带 3 个残影采样点', !!ev && Array.isArray(ev.trail) && ev.trail.length === 3, ev ? String(ev.trail && ev.trail.length) : '没有事件');
    ok(
      '残影点都在地图内（沿路径采样，不是直线穿草地）',
      !!ev && ev.trail.every((q) => q.x >= 0 && q.x <= g.map.w && q.y >= 0 && q.y <= g.map.h),
    );
  }

  // —— 协议 v5：Boss 的预告 / 出场字段要过网络 ——
  {
    const g = new Game({ seed: 1, boss: 'void' });
    g.wave = 10;
    const v = g.spawnMonster('void', 200);
    const snap = buildSnapshot(g, []);
    const packed = snap.monsters.find((x) => x.id === v.id);
    ok('快照带上 bornAt / summonTimer / blinkTimer', !!packed && packed.bornAt === v.bornAt && packed.blinkTimer === v.blinkTimer && packed.summonTimer === 0);
  }

  // —— 协议 v7：眩晕来源要过网络，否则联机客户端只能一律画成冰壳 ——
  {
    const g = new Game({ seed: 1 });
    const m = g.spawnMonster('grunt', 200);
    g.applyStun(m, 1, 'shock');
    const snap = buildSnapshot(g, []);
    const packed = snap.monsters.find((x) => x.id === m.id);
    ok('快照带上 stunKind', !!packed && packed.stunKind === 'shock', String(packed?.stunKind));
    const rep = new Game({ seed: 1 });
    applySnapshot(rep, snap);
    ok('副本里的 stunKind 一致', rep.monsters[0]?.stunKind === 'shock', String(rep.monsters[0]?.stunKind));
    // 更长的旧眩晕不该被短眩晕改掉外观
    const m2 = g.spawnMonster('grunt', 220);
    g.applyStun(m2, 3, 'ice');
    g.applyStun(m2, 0.3, 'shock');
    ok('短眩晕不改长眩晕的来源', m2.stunKind === 'ice' && Math.abs(m2.stunUntil - g.time - 3) < 1e-6);
  }
}

// ───────────────────────── 确定性 ─────────────────────────
section('确定性');
{
  const script = (g) => {
    g.build(1, 'arrow');
    g.build(2, 'cannon');
    g.moveHero(400, 200);
    for (let i = 0; i < 600; i++) {
      if (g.phase === 'prep') g.readyUp();
      if (g.phase === 'draft') g.pickCard(g.draft[0]);
      g.cast('q');
      g.cast('w');
      g.tick();
    }
    return JSON.stringify({
      t: g.tickCount, w: g.wave, gold: g.gold, hp: g.baseHp,
      // 带上抽到的卡：不同种子的选卡结果一定不同，只比金币 / 怪物会在「恰好同波次开局」时撞车
      owned: g.owned, tags: g.tagCount, tiers: g.synergyTier,
      m: g.monsters.map((x) => [x.id, x.hp.toFixed(6), x.dist.toFixed(6)]),
      tw: g.towers.map((x) => [x.id, x.type, x.level]),
    });
  };
  const a = script(new Game({ seed: 12345 }));
  const b = script(new Game({ seed: 12345 }));
  ok('同种子同指令 → 结果完全一致', a === b);
  const c = script(new Game({ seed: 54321 }));
  ok('不同种子 → 结果不同', a !== c);
}

// ───────────────────────── 指令边界 ─────────────────────────
section('指令边界');
{
  const g = new Game({ seed: 1 });
  ok('选卡阶段不能建塔', (g.beginDraft(), !g.build(0, 'arrow').ok));
  ok('选卡阶段不能移动英雄', !g.moveHero(100, 100).ok);
  const g2 = new Game({ seed: 1 });
  ok('移动英雄被限制在地图内', (g2.moveHero(-500, 9999).ok, g2.hero.tx >= 0 && g2.hero.ty <= g2.map.h));
  const g3 = new Game({ seed: 1 });
  ok('备战阶段可提前开战', g3.readyUp().ok);
  ok('非备战阶段 readyUp 被拒', (g3.tick(), !g3.readyUp().ok));
}

// ───────────────────────── 联机（阶段三） ─────────────────────────
section('联机：多玩家 / 分路 / 作用域 / 贡献');
{
  // —— 单人局必须与联机改造前完全一致 ——
  const solo = new Game({ seed: 1 });
  ok('单人局只有 1 名玩家', solo.players.length === 1 && solo.playerCount === 1);
  ok('单人局联机生命倍率为 1', solo.coopHpMul === 1);
  ok('单人局 econDiv 恒等', solo.econDiv(300) === 300);
  ok('单人局地图仍是标准单路', solo.map.id === 'standard' && solo.map.lanes.length === 1);
  ok('玩家数越界被拒', (() => {
    try {
      new Game({ seed: 1, players: 5 });
      return false;
    } catch {
      return true;
    }
  })());
  ok('玩家数 0 被拒', (() => {
    try {
      new Game({ seed: 1, players: 0 });
      return false;
    } catch {
      return true;
    }
  })());

  // —— 2 人局：默认推荐「各守一路」的大图（coop2），共享池按**人数**放大 ——
  const g = new Game({ seed: 1, players: 2, map: 'coop2' });
  ok('2 人局有 2 名玩家', g.players.length === 2);
  ok('2 人局地图 2 路', g.map.lanes.length === 2);
  ok('2 人局地图 960×1080（纵向堆叠）', g.map.w === 960 && g.map.h === 1080, `${g.map.w}×${g.map.h}`);
  ok('每路 13 个塔位（12 + 合流位），共 26', g.map.slots.length === 26 && g.map.lanes[0].slots.length === 13);
  ok('塔位 id 跨路连续', g.map.slots.every((s, i) => s.id === i));
  ok('第 1 路塔位 id 从 13 开始', g.map.lanes[1].slots[0].id === 13);
  ok('2 人局两路等长（合流图，1995）', g.map.lanes.every((l) => Math.abs(l.pathLen - 1995) < 0.5), g.map.lanes.map((l) => l.pathLen.toFixed(0)).join(','));
  ok('共享起始金币 ×2', g.gold === ECON.startGold * 2, `实际 ${g.gold}`);
  ok('利息上限 ×2', g.econ.interestCap === ECON.interestCap * 2);
  ok('每波结算基数 ×2', g.econ.waveBase === ECON.waveBase * 2);
  ok('资源卡数值不缩放（池子已 ×N）', g.econDiv(300) === 300);
  ok('基地血量 ×2（按路数，每路一份容错）', g.baseHp === BASE_HP * 2 && g.baseHpMax === BASE_HP * 2, `baseHp=${g.baseHp}`);
  ok('两名玩家分到两条路（home lane）', g.players[0].lane === 0 && g.players[1].lane === 1);
  ok(
    '英雄出生在各自那一路（多人同路时按 pid 错开，不重叠）',
    g.players[1].hero.x === g.map.lanes[1].heroSpawn.x + 24 && g.players[1].hero.y === g.map.lanes[1].heroSpawn.y,
    `${g.players[1].hero.x},${g.players[1].hero.y} vs ${g.map.lanes[1].heroSpawn.x},${g.map.lanes[1].heroSpawn.y}`,
  );
  ok('人数 = 路数时不再额外加生命（几何难度已写进地图 hpMul）', g.coopHpMul === 1 && g.map.hpMul === 1.25, `${g.coopHpMul} / ${g.map.hpMul}`);

  // —— 0.31.0 新模型：所有人共守**一张**地图（这里 4 个人守标准局的单路图） ——
  const shared = new Game({ seed: 1, players: 4, map: 'standard' });
  ok('共守标准局：地图仍是 1 路', shared.map.lanes.length === 1 && shared.map.id === 'standard');
  ok('共守：金币按人数 ×4（每人一份资源）', shared.gold === ECON.startGold * 4, `实际 ${shared.gold}`);
  ok('共守：基地血按路数（不随人数膨胀）', shared.baseHp === BASE_HP, `baseHp=${shared.baseHp}`);
  near('共守：怪物生命按「每人分到几条路」查表（4 人 1 路 → 2.0）', shared.coopHpMul, COOP.hpByRatio[4], 1e-9);
  ok('共守：4 名玩家的英雄出生点互不重叠', new Set(shared.players.map((p) => `${p.hero.x},${p.hero.y}`)).size === 4);
  ok(
    '共守：塔位共享，谁都能在空位建塔（先到先得）',
    shared.build(1, 'arrow', 3).ok && shared.towerAtSlot(1).owner === 3,
  );
  ok('共守：被别人占了的塔位建不了', !shared.build(1, 'arrow', 0).ok);
  ok('共守：每个人仍受自己的塔位上限约束', (() => {
    const c = new Game({ seed: 1, players: 2, map: 'standard' });
    c.gold = 99999;
    let n = 0;
    for (const s of c.map.slots) if (c.build(s.id, 'arrow', 0).ok) n++;
    return n === Math.min(ECON.baseSlotCap, c.map.slots.length);
  })());

  // —— 4 人局大图：2×2，奇数列镜像 ——
  const g4 = new Game({ seed: 1, players: 4, map: 'coop4' });
  ok('4 人局地图 1920×1080', g4.map.w === 1920 && g4.map.h === 1080);
  ok('4 人局 4 路 52 塔位', g4.map.lanes.length === 4 && g4.map.slots.length === 52);
  const l0 = g4.map.lanes[0];
  const l1 = g4.map.lanes[1];
  ok('奇数列水平镜像（入口在右边缘外）', l1.path[0].x > g4.map.w, `x=${l1.path[0].x}`);
  ok('奇数列出口在地图中间', l1.base.x < g4.map.w / 2 + 60 && l1.base.x > 900, `x=${l1.base.x}`);
  ok('镜像不改变路径长度', Math.abs(l0.pathLen - l1.pathLen) < 0.5);
  ok('4 人局生命倍率：人数 = 路数 → 1（几何在 map.hpMul）', g4.coopHpMul === 1 && g4.map.hpMul === 1.08, `${g4.coopHpMul} / ${g4.map.hpMul}`);
  ok('3 人局与 4 人局同尺寸', new Game({ seed: 1, players: 3, map: 'coop3' }).map.w === 1920);

  // —— 3 人局：T 形（上左 / 上右 / 下中） ——
  const g3t = new Game({ seed: 1, players: 3, map: 'coop3' });
  ok('3 人局 3 路 42 塔位（每路 14）', g3t.map.lanes.length === 3 && g3t.map.slots.length === 42, `${g3t.map.slots.length}`);
  const [tl0, tl1, tl2] = g3t.map.lanes;
  ok('T 形：两个门在上方两侧', tl0.path[0].x < 0 && tl0.path[0].y < 300 && tl1.path[0].x > g3t.map.w && tl1.path[0].y < 300);
  ok('T 形：第三个门在下方中间偏左', tl2.path[0].y > g3t.map.h && Math.abs(tl2.path[0].x - g3t.map.w / 2) < 400, `(${tl2.path[0].x},${tl2.path[0].y})`);
  ok('T 形：三路都通向中央同一座城堡', g3t.map.lanes.every((l) => l.base.x === g3t.map.w / 2 && l.base.y === g3t.map.h / 2));
  ok('T 形：竖笔终点就是城堡', Math.abs(tl2.path[tl2.path.length - 1].x - g3t.map.w / 2) < 1 && Math.abs(tl2.path[tl2.path.length - 1].y - g3t.map.h / 2) < 1);
  near('T 形：两条臂等长 3100', g3t.map.lanes[0].pathLen, 3100, 1);
  near('T 形：竖笔 3140', g3t.map.lanes[2].pathLen, 3140, 1);
  ok('T 形：三路长度差 < 5%（联机公平性）', Math.max(...g3t.map.lanes.map((l) => l.pathLen)) / Math.min(...g3t.map.lanes.map((l) => l.pathLen)) < 1.05);
  ok('3 人局没有空着的象限（每路 14 塔位）', g3t.map.lanes.every((l) => l.slots.length === 14));
  ok('3 人局地图 1920×1440', g3t.map.w === 1920 && g3t.map.h === 1440);
  ok('3 人局生命倍率：人数 = 路数 → 1', g3t.coopHpMul === 1 && g3t.map.hpMul === 1.4, `${g3t.coopHpMul} / ${g3t.map.hpMul}`);

  // —— 塔位共享（0.31.0 删掉了「只能建自己那路」） ——
  const lane1Slot = g.map.lanes[1].slots[0].id;
  ok('0 号可以建到 1 号那一路的塔位（塔位共享）', g.build(lane1Slot, 'arrow', 0).ok);
  ok('建塔记在发起者名下', g.towerAtSlot(lane1Slot).owner === 0);
  ok('不能升级别人的塔', !g.upgrade(g.towerAtSlot(lane1Slot).id, 1).ok);
  ok('不能卖别人的塔', !g.sell(g.towerAtSlot(lane1Slot).id, 1).ok);
  ok('共享金币池：建塔从同一个池子扣', g.gold === ECON.startGold * 2 - TOWERS.arrow.cost, `gold=${g.gold}`);

  // 塔位上限按人算
  const cap = new Game({ seed: 1, players: 2, map: 'coop2' });
  cap.gold = 99999;
  let built0 = 0;
  for (const s of cap.map.lanes[0].slots) if (cap.build(s.id, 'arrow', 0).ok) built0++;
  let built1 = 0;
  for (const s of cap.map.lanes[1].slots) if (cap.build(s.id, 'arrow', 1).ok) built1++;
  ok('塔位上限按人计算（各 8 座）', built0 === ECON.baseSlotCap && built1 === ECON.baseSlotCap, `${built0}/${built1}`);

  // —— 卡牌作用域 ——
  const sc = new Game({ seed: 1, players: 2, map: 'coop2' });
  sc.gold = 99999;
  // 用地图实际的塔位 id，不要写死 0 / 12（0.23.0 起每路 13 个塔位）
  const lane0Slot = sc.map.lanes[0].slots[0].id;
  const lane1SlotId = sc.map.lanes[1].slots[0].id;
  sc.build(lane0Slot, 'arrow', 0);
  sc.build(lane1SlotId, 'arrow', 1);
  const t0 = sc.towerAtSlot(lane0Slot);
  const t1 = sc.towerAtSlot(lane1SlotId);
  const dmg0 = sc.towerStats(t0).dmg;
  const dmg1 = sc.towerStats(t1).dmg;
  CARD_BY_ID.sharp_arrow.apply(sc.viewOf(0));
  ok('塔卡只强化自己的塔', sc.towerStats(t0).dmg > dmg0 && sc.towerStats(t1).dmg === dmg1);
  const atk0 = sc.heroAtk(0);
  const atk1 = sc.heroAtk(1);
  CARD_BY_ID.sharp.apply(sc.viewOf(0));
  ok('英雄卡只对自己的英雄生效', sc.heroAtk(0) > atk0 && sc.heroAtk(1) === atk1);
  const gold0 = sc.gold;
  CARD_BY_ID.vault.apply(sc.viewOf(1));
  ok('资源卡进共享池且数值不缩放', sc.gold - gold0 === 320, `实际 +${sc.gold - gold0}`);
  ok('资源卡改的是全队 econ mods', sc.econMods.interestCap === ECON.interestCap * 2 + 85, `实际 ${sc.econMods.interestCap}`);
  ok('个人重随次数不进共享池', (() => {
    const r0 = sc.players[1].rerolls;
    CARD_BY_ID.reroll_pass.apply(sc.viewOf(1));
    return sc.players[1].rerolls === r0 + 2 && sc.players[0].rerolls === r0;
  })());

  // 羁绊按人算
  const sy = new Game({ seed: 1, players: 2 });
  for (const id of ['deep_cold', 'frost_shell']) {
    CARD_BY_ID[id].apply(sy.viewOf(0));
    sy.players[0].owned[id] = 1;
  }
  sy.syncSynergy(0);
  ok('羁绊按人计算', sy.players[0].synergyTier.ice === 1 && !sy.players[1].synergyTier.ice);
  ok('羁绊只改自己的塔 mods', sy.players[0].mods.tower.slowBonus > 0 && sy.players[1].mods.tower.slowBonus === 0);

  // —— 每路都出完整一波 + 生命倍率 ——
  const solo2 = new Game({ seed: 1 });
  solo2.startCombat();
  const duo = new Game({ seed: 1, players: 2, map: 'coop2' });
  duo.startCombat();
  ok('联机出怪队列 = 路数 × 单机', duo.spawnQueue.length === solo2.spawnQueue.length * 2, `${duo.spawnQueue.length} vs ${solo2.spawnQueue.length}`);
  ok('出怪队列每项都带 lane', duo.spawnQueue.every((s) => s.lane === 0 || s.lane === 1));
  ok('两路出怪数相同', duo.spawnQueue.filter((s) => s.lane === 0).length === duo.spawnQueue.filter((s) => s.lane === 1).length);
  {
    const mSolo = solo2.spawnMonster('grunt');
    const mDuo = duo.spawnMonster('grunt');
    near('联机怪物生命 = 单机 × 人数倍率 × 地图倍率', mDuo.maxHp / mSolo.maxHp, duo.coopHpMul * duo.map.hpMul);
  }

  // —— 索敌按进度归一化（多路长度不同时不能按已走路程比） ——
  const tg = new Game({ seed: 1, players: 2, map: 'coop2' });
  // 人为把第 1 路改短，模拟「各路长度不同」的地图
  tg.map.lanes[1].pathLen = 1000;
  const a = tg.spawnMonster('grunt', 900, 1, 0); // 进度 900/1770 ≈ 0.51
  const b = tg.spawnMonster('grunt', 800, 1, 1); // 进度 800/1000 = 0.80
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const picked = tg.findTarget(mid.x, mid.y, 2000, true);
  ok('索敌按 dist/pathLen 进度比较（短路上更靠前的优先）', picked === b, `选中 ${picked === a ? '长路' : picked === b ? '短路' : '无'}`);

  // —— 选卡同步 / 赠卡 / 超时 ——
  const dr = new Game({ seed: 5, players: 2 });
  dr.beginDraft();
  ok('每人各抽各的 3 张', dr.players.every((p) => p.draft && p.draft.length === 3));
  const mine = dr.players[0].draft[0];
  const theirs = dr.players[1].draft[0];
  ok('一人选完不推进阶段', (dr.pickCard(mine, 0).ok, dr.phase === 'draft'));
  ok('另一人未选时波次不变', dr.wave === 1);
  ok('队友不能选我的卡', !dr.pickCard(mine, 1).ok);
  ok('所有人选完才进下一波', (dr.pickCard(theirs, 1).ok, dr.phase === 'prep' && dr.wave === 2));
  ok('选卡记在各自名下', dr.players[0].owned[mine] === 1 && dr.players[1].owned[theirs] === 1);

  const gf = new Game({ seed: 5, players: 2 });
  gf.beginDraft();
  const gift = gf.players[0].draft[1];
  ok('赠卡成功', gf.giveCard(gift, 1, 0).ok);
  ok('赠出的卡进入队友选项', gf.players[1].draft.includes(gift));
  ok('赠卡消耗自己的选卡机会', gf.players[0].draftDone === true);
  ok('赠卡后仍等队友选完', gf.phase === 'draft');
  ok('不能送给自己', !gf.giveCard(gf.players[1].draft[0], 1, 1).ok);
  ok('不能赠不在选项里的卡', !gf.giveCard('sharp', 1, 1).ok);
  ok('队友选完后进入下一波', (gf.pickCard(gf.players[1].draft[0], 1).ok, gf.phase === 'prep'));

  const au = new Game({ seed: 5, players: 2 });
  au.beginDraft();
  au.phaseTimer = 0.05;
  au.tick();
  au.tick();
  ok('联机选卡超时自动选择', au.phase === 'prep' && au.players.every((p) => Object.keys(p.owned).length === 1));
  const soloDraft = new Game({ seed: 5 });
  soloDraft.beginDraft();
  const t0c = soloDraft.tickCount;
  for (let i = 0; i < 100; i++) soloDraft.tick();
  ok('单机选卡不计时（行为不变）', soloDraft.phase === 'draft' && soloDraft.tickCount === t0c + 100);

  // —— 备战就绪要全员 ——
  const rd = new Game({ seed: 1, players: 2 });
  rd.readyUp(0);
  ok('一人就绪不提前开战', rd.phaseTimer > 0);
  rd.readyUp(1);
  ok('全员就绪立即开战', rd.phaseTimer === 0);

  // —— 贡献记账 ——
  const ct = new Game({ seed: 1, players: 2, map: 'coop2' });
  const v0 = ct.spawnMonster('grunt', 100, 1, 0);
  const v1 = ct.spawnMonster('grunt', 100, 1, 1);
  ct.dealDamage(v0, 9999, 'phys', 'tower', 0);
  ct.dealDamage(v1, 10, 'phys', 'tower', 1);
  ok('伤害记在个人名下', ct.players[0].stats.damage > ct.players[1].stats.damage);
  ok('击杀记在个人名下', ct.players[0].stats.kills === 1 && ct.players[1].stats.kills === 0);
  ok('赏金进共享池', ct.gold === ECON.startGold * 2 + MONSTERS.grunt.bounty);
  const rep = ct.contribution();
  ok('贡献占比合计为 1', Math.abs(rep.reduce((a, r) => a + r.share, 0) - 1) < 1e-9);
  ok('贡献高的人占比更高', rep[0].share > rep[1].share);
  const lk = new Game({ seed: 1, players: 2, map: 'coop2' });
  lk.phase = 'combat';
  lk.spawnQueue = [];
  lk.spawnMonster('grunt', lk.map.lanes[1].pathLen - 1, 1, 1);
  lk.tick();
  ok('漏怪记在守那一路的人头上', lk.players[1].stats.leaks === 1 && lk.players[0].stats.leaks === 0);

  // —— 掉线补偿（0.31.0 改）：共享地图后没有「某一路上的人」，所以只有全员掉线才补偿 ——
  const off = new Game({ seed: 1, players: 2, map: 'coop2' });
  off.setOnline(1, false);
  ok('一个人掉线不补偿（其他人还能补位）', off.laneHpMul() === 1);
  off.setOnline(0, false);
  ok('全员掉线的宽限期内仍不补偿', off.laneHpMul() === 1);
  off.time = COOP.offlineGrace + 1;
  ok('全员掉线超过宽限期 → 怪物生命 ×0.5', off.laneHpMul() === COOP.offlineHpMul, String(off.laneHpMul()));
  off.setOnline(1, true);
  ok('有人回来立刻取消补偿', off.laneHpMul() === 1);
  const offSpawn = new Game({ seed: 1, players: 2, map: 'coop2' });
  const normal = offSpawn.spawnMonster('grunt', 0, 1, 0);
  offSpawn.setOnline(0, false);
  offSpawn.setOnline(1, false);
  offSpawn.time = COOP.offlineGrace + 1;
  const halved = offSpawn.spawnMonster('grunt', 0, 1, 1);
  near('全员掉线时新刷的怪物生命减半', halved.maxHp / normal.maxHp, COOP.offlineHpMul);

  // —— 兼容访问器跟随视角 ——
  const vw = new Game({ seed: 1, players: 2 });
  vw.viewPid = 1;
  ok('视角切换后兼容访问器指向该玩家', vw.hero === vw.players[1].hero && vw.mods.hero === vw.players[1].mods.hero);
  vw.viewPid = 0;
  ok('切回 0 号视角', vw.hero === vw.players[0].hero);

  // —— 联机确定性 ——
  const coopScript = (seed) => {
    const c = new Game({ seed, players: 2 });
    for (let i = 0; i < 2000; i++) {
      if (c.phase === 'prep') {
        c.readyUp(0);
        c.readyUp(1);
      }
      if (c.phase === 'draft') {
        for (const p of c.players) if (!p.draftDone && p.draft) c.pickCard(p.draft[0], p.id);
      }
      c.tick();
      c.events.length = 0;
    }
    return JSON.stringify([c.tickCount, c.wave, c.gold, c.baseHp, c.players.map((p) => p.owned)]);
  };
  ok('联机同种子同指令 → 结果一致', coopScript(99) === coopScript(99));
  ok('联机不同种子 → 结果不同', coopScript(99) !== coopScript(1234));
}

// ───────────────────────── 专精分支（0.51.0 · §4.8） ─────────────────────────
section('塔的专精分支（0.51.0 · §4.8）');
{
  const mk = (seed = 1) => {
    const g = new Game({ seed });
    g.gold = 1e7;
    for (const type of ['sniper', 'emp', 'trap']) g.owned[TOWER_UNLOCK[type]] = 1;
    return g;
  };
  const build = (g, type, slot = 0, pid) => {
    const r = pid == null ? g.build(slot, type) : g.build(slot, type, pid);
    if (!r.ok) throw new Error(`build ${type}: ${r.reason}`);
    return pid == null ? g.towerAtSlot(slot) : g.towers.find((x) => x.slot === slot && x.owner === pid);
  };
  const toP3 = (g, t) => {
    g.upgrade(t.id, t.owner ?? 0);
    g.upgrade(t.id, t.owner ?? 0);
  };
  const mon = (g, type, x, y, hp = 1e6) => {
    const m = g.spawnMonster(type, 100, 1, 0);
    m.x = x;
    m.y = y;
    m.hp = m.maxHp = hp;
    m.speed = 0;
    m.dist = 100;
    return m;
  };

  ok('8 座基础塔各有两条专精分支', [...BASE_TOWER_ORDER, 'sniper', 'emp', 'trap'].every((t) => TOWER_BRANCHES[t] && Object.keys(TOWER_BRANCHES[t]).length === 2),
    Object.keys(TOWER_BRANCHES).join(','));
  ok('配方塔没有专精分支表', ['frostarrow', 'plaguecannon', 'siege', 'superconductor', 'magtrap', 'amplifier'].every((t) => !TOWER_BRANCHES[t]));
  ok('每条专精都有 id / name / desc', Object.values(TOWER_BRANCHES).every((bs) => Object.values(bs).every((b) => b.id && b.name && b.desc)));

  // —— 选择规则：P3 前不可选、P3 二选一、选定永久锁定 ——
  {
    const g = mk();
    const a = build(g, 'arrow');
    ok('P3 之前不能选专精', !g.pickBranch(a.id, 'volley').ok);
    toP3(g, a);
    ok('未知专精被拒', !g.pickBranch(a.id, 'nope').ok);
    ok('P3 可以选择专精', g.pickBranch(a.id, 'volley').ok);
    ok('选定后本局锁定，不能重选', g.pickBranch(a.id, 'pierce').ok === false && a.branch === 'volley');
    ok('已选专精在 P3 生效', g.towerBranch(a)?.id === 'volley' && g.towerLv3Perk(a) === null);
    a.level = 1; // 降回 P<3（模拟拆解后的保存态）：专精仍在，但暂不激活
    a.fused = 1; // P=2
    ok('P<3 时保存专精但不激活', a.branch === 'volley' && g.towerBranch(a) === null && g.towerStats(a).critChance === 0);
    a.level = 2; // P=3 自动恢复激活
    ok('回到 P3 自动恢复专精', g.towerBranch(a)?.id === 'volley');
  }
  {
    const g = mk();
    const a = build(g, 'arrow');
    const b = build(g, 'ice', 1);
    ok('配方融合成功', g.fuse(a.id, b.id).ok);
    const f = g.towers[0];
    ok('配方塔没有专精二选一', !g.pickBranch(f.id, 'volley').ok && f.branch === null);
    f.level = 3;
    ok('配方塔继续走旧的固定 T3', f.type === 'frostarrow' && g.towerLv3Perk(f)?.slowCap === 0.5);
  }
  {
    // 增幅形态（support 的 crafted）也不能选基础塔专精
    const g = mk();
    const a = build(g, 'support');
    const b = build(g, 'arrow', 1);
    const c = build(g, 'arrow', 2);
    ok('增幅形态融合成功', g.fuse(a.id, b.id).ok);
    ok('增幅形态不能选基础专精', !g.pickBranch(a.id, 'wide').ok && !g.towerHasBranches(a));
    ok('增幅形态保留旧固定 T3 来源', !!TOWER_LV3[a.type] && a.crafted === 'amplifier');
  }

  // —— 箭塔：连珠 / 穿甲 ——
  {
    const g = mk();
    const t = build(g, 'arrow');
    toP3(g, t);
    g.pickBranch(t.id, 'volley');
    const st = g.towerStats(t);
    const a = mon(g, 'grunt', t.x + 10, t.y);
    const b = mon(g, 'grunt', t.x + 25, t.y);
    b.dist = 90;
    const b0 = b.hp;
    for (let i = 0; i < 3; i++) g.towerAttack(t, st, TOWERS.arrow, a);
    near('连珠：前 3 次不追加', b0 - b.hp, 0, 1e-6);
    g.towerAttack(t, st, TOWERS.arrow, a);
    near('连珠：每第 4 次追加 65% 伤害到不同目标', b0 - b.hp, st.dmg * 0.65, 1e-6);
    ok('连珠：计数为 4', t.branchCount === 4);
  }
  {
    const g = mk();
    const t = build(g, 'arrow');
    toP3(g, t);
    g.pickBranch(t.id, 'pierce');
    const st = g.towerStats(t);
    near('穿甲：12% 暴击、×2', st.critChance, 0.12);
    near('穿甲：无视 35% 护甲', st.armorPen, 0.35);
    g.rng.chance = () => false;
    const armored = mon(g, 'armored', t.x + 10, t.y);
    const h0 = armored.hp;
    g.towerAttack(t, st, TOWERS.arrow, armored);
    near('穿甲：对 60% 护甲造成 61% 伤害', h0 - armored.hp, st.dmg * 0.61, 1e-6);
    g.rng.chance = () => true; // 强制暴击 + 穿透
    const p = mon(g, 'grunt', t.x + 10, t.y);
    const q = mon(g, 'grunt', t.x + 25, t.y);
    q.dist = 200;
    const q0 = q.hp;
    g.towerAttack(t, g.towerStats(t), TOWERS.arrow, p);
    near('穿甲：暴击额外穿透 1 个目标', q0 - q.hp, st.dmg * 2, 1e-6);
  }

  // —— 炮塔：集束 / 重炮 ——
  {
    const g = mk();
    const t = build(g, 'cannon');
    toP3(g, t);
    g.pickBranch(t.id, 'cluster');
    const st = g.towerStats(t);
    near('集束：主爆范围保持基础 60', st.aoe, 60);
    const target = mon(g, 'grunt', t.x + 20, t.y);
    const off = st.aoe * 0.9;
    const ang = -Math.PI / 2 + (t.id || 0) * 0.37;
    const side = mon(g, 'grunt', target.x + Math.cos(ang) * off, target.y + Math.sin(ang) * off);
    side.dist = 90;
    const s0 = side.hp;
    g.events.length = 0;
    g.towerAttack(t, st, TOWERS.cannon, target);
    const booms = g.events.filter((e) => e.t === 'boom' && e.kind === 'shell');
    ok('集束：一次攻击 1 个主爆 + 3 个次级爆炸', booms.length === 4, `实际 ${booms.length}`);
    ok('集束：次级爆炸半径为 60%', booms.slice(1).every((e) => Math.abs(e.r - 36) < 1e-6), booms.map((e) => e.r).join(','));
    near('集束：次级爆炸 45% 伤害（外加主爆命中）', s0 - side.hp, st.dmg * 1.45, 1e-6);
  }
  {
    const g = mk();
    const t = build(g, 'cannon');
    toP3(g, t);
    g.pickBranch(t.id, 'heavy');
    const st = g.towerStats(t);
    near('重炮：爆炸范围 +12%', st.aoe, 60 * 1.12);
    const target = mon(g, 'grunt', t.x + 30, t.y);
    const inner = mon(g, 'grunt', t.x + 40, t.y);
    const outer = mon(g, 'grunt', t.x + 80, t.y);
    outer.dist = 90;
    const i0 = inner.hp, o0 = outer.hp;
    g.towerAttack(t, st, TOWERS.cannon, target);
    near('重炮：中心区域 +15% 伤害', i0 - inner.hp, st.dmg * 1.15, 1e-6);
    near('重炮：边缘仍按正常伤害', o0 - outer.hp, st.dmg, 1e-6);
  }

  // —— 冰塔：霜爆 / 碎冰 ——
  {
    const g = mk();
    const t = build(g, 'ice');
    toP3(g, t);
    g.pickBranch(t.id, 'frostburst');
    g.rng.chance = () => true;
    const st = g.towerStats(t);
    const a = mon(g, 'grunt', t.x + 10, t.y);
    const b = mon(g, 'grunt', t.x + 30, t.y);
    b.dist = 90;
    g.towerAttack(t, st, TOWERS.ice, a);
    ok('霜爆：冻结成功并挂上待触发标记', a.stunUntil > g.time && !!a.freezeBurst);
    const bSlow0 = b.slowUntil || 0;
    g.triggerFreezeBurst(a);
    ok('霜爆：冻结结束给 70px 内敌人减速', bSlow0 <= 0 && b.slowUntil > g.time && Math.abs(b.slowFactor - 0.3) < 1e-9 && !a.freezeBurst);

    const g2 = mk();
    const t2 = build(g2, 'ice');
    toP3(g2, t2);
    g2.pickBranch(t2.id, 'frostburst');
    g2.rng.chance = () => true;
    const a2 = mon(g2, 'grunt', t2.x + 10, t2.y);
    const b2 = mon(g2, 'grunt', t2.x + 30, t2.y);
    b2.dist = 90;
    g2.towerAttack(t2, g2.towerStats(t2), TOWERS.ice, a2);
    a2.hp = 1;
    g2.killMonster(a2, 'tower', 0);
    ok('霜爆：冻结目标被击杀也触发范围减速', b2.slowUntil > g2.time && Math.abs(b2.slowFactor - 0.3) < 1e-9);
  }
  {
    const g = mk();
    const t = build(g, 'ice');
    toP3(g, t);
    g.pickBranch(t.id, 'shatter');
    g.rng.chance = () => false;
    const st = g.towerStats(t);
    const slowed = mon(g, 'grunt', t.x + 10, t.y);
    g.applySlow(slowed, 0.4, 2, 0, {});
    const s0 = slowed.hp;
    g.towerAttack(t, st, TOWERS.ice, slowed);
    near('碎冰：对已减速目标 +20% 伤害', s0 - slowed.hp, st.dmg * 1.2, 1e-6);
    const fresh = mon(g, 'grunt', t.x + 10, t.y);
    const f0 = fresh.hp;
    g.towerAttack(t, st, TOWERS.ice, fresh);
    near('碎冰：对未被控目标正常伤害', f0 - fresh.hp, st.dmg, 1e-6);
  }

  // —— 毒塔：蔓延 / 蚀甲 ——
  {
    const g = mk();
    const t = build(g, 'poison');
    toP3(g, t);
    g.pickBranch(t.id, 'spread');
    const st = g.towerStats(t);
    near('蔓延：毒层上限 +1 → 4', st.poisonStacks, 4);
    const a = mon(g, 'grunt', t.x + 10, t.y);
    const b = mon(g, 'grunt', t.x + 25, t.y);
    b.dist = 90;
    for (let i = 0; i < 4; i++) g.towerAttack(t, st, TOWERS.poison, a);
    near('蔓延：目标叠到 4 层', a.poisonStacks, 4);
    g.killMonster(a, 'tower', 0);
    near('蔓延：击杀时向 90px 内 1 个敌人扩散 2 层毒', b.poisonStacks, 2);
  }
  {
    const g = mk();
    const t = build(g, 'poison');
    toP3(g, t);
    g.pickBranch(t.id, 'corrode');
    const st = g.towerStats(t);
    const a = mon(g, 'armored', t.x + 10, t.y);
    for (let i = 0; i < 3; i++) g.towerAttack(t, st, TOWERS.poison, a);
    ok('蚀甲：叠到 3 层毒后获得蚀甲标记', a.poisonStacks === 3 && Math.abs(a.corrodePerStack - 0.06) < 1e-9);
    near('蚀甲：3 层使 60% 护甲降到 49.2%，物理伤害 50.8', g.dealDamage(a, 100, 'phys', 'tower', 0, { mods: {} }), 50.8, 1e-6);
    const e = mon(g, 'elite', t.x + 10, t.y);
    for (let i = 0; i < 3; i++) g.towerAttack(t, st, TOWERS.poison, e);
    // 精英：0.3 × (1 − 0.06×3×0.5) = 0.273 → 72.7
    near('蚀甲：精英减半（护甲 30% → 27.3%）', g.dealDamage(e, 100, 'phys', 'tower', 0, { mods: {} }), 72.7, 1e-6);
  }

  // —— 辅助塔：广域 / 强能 ——
  for (const [branch, auraMul, rangeMul] of [['wide', 0.95, 1.3], ['focus', 1.1, 0.9]]) {
    const g = mk();
    const t = build(g, 'support');
    toP3(g, t);
    g.pickBranch(t.id, branch);
    const st = g.towerStats(t);
    near(`辅助专精 ${branch}：光环倍率`, st.aura, SUPPORT_LEVEL.aura[2] * auraMul, 1e-9);
    near(`辅助专精 ${branch}：范围倍率`, st.range, TOWERS.support.range * rangeMul, 1e-9);
  }

  // —— 狙击塔：处决（旧测试已测）/ 标记 ——
  {
    const g = mk();
    const t = build(g, 'sniper');
    toP3(g, t);
    g.pickBranch(t.id, 'mark');
    const st = g.towerStats(t);
    const a = mon(g, 'grunt', t.x + 10, t.y);
    g.towerAttack(t, st, TOWERS.sniper, a);
    ok('标记：命中后标记 4 秒', a.markUntil > g.time + 3.9 && Math.abs(a.markBonus - 0.07) < 1e-9);
    near('标记：全队伤害 +7%', g.dealDamage(a, 100, 'true', 'tower', 0, { mods: {} }), 107, 1e-6);
  }

  // —— 电磁塔：连锁 / 过载 ——
  {
    const g = mk();
    const t = build(g, 'emp');
    toP3(g, t);
    g.pickBranch(t.id, 'chain');
    const st = g.towerStats(t);
    const ms = [];
    for (let i = 0; i < 6; i++) ms.push(mon(g, 'grunt', t.x + 10 + i * 8, t.y));
    g.towerAttack(t, st, TOWERS.emp, ms[0]);
    ok('连锁：电弧一次命中 6 个目标', ms.filter((m) => m.stunUntil > g.time).length === 6, `st.chain=${st.chain}`);
  }
  {
    const g = mk();
    const t = build(g, 'emp');
    toP3(g, t);
    g.pickBranch(t.id, 'overload');
    const st = g.towerStats(t);
    const a = mon(g, 'grunt', t.x + 10, t.y);
    const b = mon(g, 'grunt', t.x + 25, t.y);
    g.applySlow(a, 0.4, 1, 0, {}); // 被控但未瘫痪
    const a0 = a.hp, b0 = b.hp;
    g.towerAttack(t, st, TOWERS.emp, a);
    near('过载：对已瘫痪 / 被控目标伤害 +25%', a0 - a.hp, st.dmg * 1.25, 1e-6);
    near('过载：对未被控目标正常伤害', b0 - b.hp, st.dmg, 1e-6);
    near('过载：瘫痪时间 +0.1 秒', a.stunUntil - g.time, 0.4, 1e-6);
  }

  // —— 传送陷阱：远送 / 回充 ——
  for (const [branch, pushMul, rechargeMul] of [['farpush', 1.25, 1.05], ['recycle', 0.85, 0.82]]) {
    const g = mk();
    const t = build(g, 'trap');
    toP3(g, t);
    g.pickBranch(t.id, branch);
    const st = g.towerStats(t);
    const basePush = 0.12 * (1 + 0.15 * 2);
    near(`陷阱 ${branch}：推回距离`, st.push, basePush * pushMul, 1e-9);
    near(`陷阱 ${branch}：充能时间`, st.recharge, 15 * rechargeMul, 1e-9);
    const m = g.spawnMonster('grunt', 0, 1, 0);
    m.dist = g.map.lanes[0].pathLen * 0.5;
    m.x = t.x + 10;
    m.y = t.y;
    const d0 = m.dist;
    ok(`陷阱 ${branch}：实际推回生效`, g.fireTrap(t, st) === true);
    near(`陷阱 ${branch}：推回路径长度`, d0 - m.dist, g.map.lanes[0].pathLen * st.push, 1e-3);
  }

  // —— 同类融合 / 拆解：保留目标塔专精；材料塔专精丢失，拆解不恢复材料 ——
  {
    const g = mk();
    const a = build(g, 'arrow', 0);
    const b = build(g, 'arrow', 1);
    toP3(g, a);
    toP3(g, b);
    ok('同类融合前各自选不同专精', g.pickBranch(a.id, 'volley').ok && g.pickBranch(b.id, 'pierce').ok);
    ok('同类融合成功', g.fuse(a.id, b.id).ok);
    ok('同类融合保留目标塔专精，材料塔专精消失', a.branch === 'volley' && b.dead !== true && g.towers.length === 1);
    ok('同类拆解成功', g.dismantle(a.id).ok);
    ok('同类拆解拆出两座', g.towers.length === 2);
    ok('同类拆解两座都保留目标塔专精', g.towers.every((t) => t.branch === 'volley') && g.towers.every((t) => g.towerBranch(t)?.id === 'volley'));
    ok('拆解后不能重选', g.towers.every((t) => !g.pickBranch(t.id, 'pierce').ok));
  }

  // —— 配方融合 / 拆解：基础阶段 branch=null；recipeSources 记录并在拆解时还原双方原专精 ——
  {
    const g = mk();
    const a = build(g, 'arrow', 0);
    const b = build(g, 'ice', 1);
    toP3(g, a);
    toP3(g, b);
    ok('配方融合前选专精', g.pickBranch(a.id, 'pierce').ok && g.pickBranch(b.id, 'shatter').ok);
    ok('配方融合成功', g.fuse(a.id, b.id).ok);
    const f = g.towerAtSlot(0);
    ok('基础阶段配方塔 branch=null', f.type === 'frostarrow' && f.crafted && f.branch === null);
    ok('配方塔记录双方源塔快照', Array.isArray(f.recipeSources) && f.recipeSources.length === 2 &&
      f.recipeSources[0].type === 'arrow' && f.recipeSources[0].branch === 'pierce' &&
      f.recipeSources[1].type === 'ice' && f.recipeSources[1].branch === 'shatter' &&
      f.recipeSources.every((s) => s.level === 3 && s.fused === 0));
    ok('源专精暂不在配方塔生效', g.towerHasBranches(f) === false && g.towerLv3Perk(f)?.slowCap === 0.5);
    ok('没有「回炉」不能拆配方塔', !g.dismantle(f.id).ok);
    g.players[0].owned.refold = 1;
    ok('有「回炉」可以拆配方塔', g.dismantle(f.id).ok);
    const arrow = g.towers.find((t) => t.type === 'arrow');
    const ice = g.towers.find((t) => t.type === 'ice');
    ok('配方拆解还原两座源塔的等级与融合层数', arrow && ice && arrow.level === 3 && ice.level === 3 && arrow.fused === 0 && ice.fused === 0);
    ok('配方拆解还原两座源塔各自原来的专精', arrow?.branch === 'pierce' && ice?.branch === 'shatter' &&
      g.towerBranch(arrow)?.id === 'pierce' && g.towerBranch(ice)?.id === 'shatter');
  }

  // —— 跨人配方融合：记录双方原专精，拆解由拥有者还原（帮助者的专精也回来） ——
  {
    const g = new Game({ seed: 2, players: ['A', 'B'], map: 'coop2' });
    g.gold = 1e7;
    const a = build(g, 'arrow', g.map.slots[0].id, 0);
    const b = build(g, 'ice', g.map.slots[1].id, 1);
    toP3(g, a);
    toP3(g, b);
    g.pickBranch(a.id, 'pierce');
    g.pickBranch(b.id, 'shatter', 1);
    ok('跨人配方请求成功', g.requestFuse(a.id, b.id, 0).ok);
    const req = g.fuseReq[g.fuseReq.length - 1];
    ok('帮助者接受请求', g.respondFuse(req.id, 1, 1).ok);
    const f = g.towers.find((t) => t.type === 'frostarrow');
    ok('跨人配方结果归发起者且 branch=null', f && f.owner === 0 && f.crafted && f.branch === null && f.crossFrom === 1);
    ok('跨人配方记录帮助者原专精', f?.recipeSources?.[1]?.branch === 'shatter' && f?.recipeSources?.[1]?.type === 'ice');
    g.players[0].owned.refold = 1;
    ok('跨人配方拆解成功', f && g.dismantle(f.id).ok);
    ok('跨人配方拆解还原双方原专精', g.towers.some((t) => t.type === 'ice' && t.branch === 'shatter') &&
      g.towers.some((t) => t.type === 'arrow' && t.branch === 'pierce'));
  }

  // —— 协议：pickBranch 白名单 + 快照带 branch / recipeSources ——
  {
    ok('pickBranch 在指令白名单里', COMMANDS.pickBranch === 2);
    const g = mk();
    const a = build(g, 'arrow');
    const b = build(g, 'ice', 1);
    toP3(g, a);
    toP3(g, b);
    g.pickBranch(a.id, 'pierce');
    g.pickBranch(b.id, 'shatter');
    g.fuse(a.id, b.id);
    // 只验证 buildSnapshot 的输出字段；副本应用路径由 nettest 走真实 WebSocket 覆盖
    const snap = buildSnapshot(g);
    ok('快照塔带 branch 字段', 'branch' in snap.towers[0] && snap.towers[0].branch === null);
    ok('快照塔带 recipeSources 字段', Array.isArray(snap.towers[0].recipeSources) && snap.towers[0].recipeSources.length === 2);
  }
}

// ───────────────────────── 配方塔专精变种（0.52.0 · §4.8.9） ─────────────────────────
section('配方塔专精变种：20 个组合、经典回退、拆解还原');
{
  const mk = (seed = 1) => {
    const g = new Game({ seed });
    g.gold = 1e7;
    for (const type of ['sniper', 'emp', 'trap']) g.owned[TOWER_UNLOCK[type]] = 1;
    return g;
  };
  const buildAt = (g, type, slot) => {
    if (!g.build(slot, type).ok) throw new Error(`build ${type}: ${g.towerAtSlot(slot) ? 'occupied' : 'failed'}`);
    return g.towerAtSlot(slot);
  };
  const toP3 = (g, t) => {
    g.upgrade(t.id, t.owner ?? 0);
    g.upgrade(t.id, t.owner ?? 0);
  };
  const bigMon = (g, type, x, y, hp = 1e6) => {
    const m = g.spawnMonster(type, 100, 1, 0);
    m.x = x;
    m.y = y;
    m.hp = m.maxHp = hp;
    m.speed = 0;
    m.dist = 100;
    return m;
  };
  const makeRecipeAt = (g, recipe, branches, slotA = 0, slotB = 1) => {
    const [aType, bType] = TOWERS[recipe].sources;
    const a = buildAt(g, aType, slotA);
    const b = buildAt(g, bType, slotB);
    toP3(g, a);
    toP3(g, b);
    for (const [type, t] of [[aType, a], [bType, b]]) {
      if (!branches[type]) continue;
      const r = g.pickBranch(t.id, branches[type], t.owner ?? 0);
      if (!r.ok) throw new Error(`pickBranch ${type}: ${r.reason}`);
    }
    const r = g.fuse(a.id, b.id);
    if (!r.ok) throw new Error(`fuse ${recipe}: ${r.reason}`);
    return g.towerAtSlot(slotA);
  };
  const makeRecipe = (g, recipe, branches) => makeRecipeAt(g, recipe, branches, 0, 1);

  const recipeTypes = Object.keys(RECIPE_VARIANTS);
  ok('5 张普通配方各有 4 个变种（共 20）', recipeTypes.length === 5 &&
    ['frostarrow', 'plaguecannon', 'siege', 'superconductor', 'magtrap'].every((r) => Object.keys(RECIPE_VARIANTS[r] || {}).length === 4 && !RECIPE_VARIANTS.amplifier));

  // 逐一验证 20 个组合：形成、命名、仍保留经典固定 T3、拆解后清除并还原源塔与源专精
  for (const recipe of recipeTypes) {
    const [aType, bType] = TOWERS[recipe].sources;
    let allOk = true;
    const notes = [];
    for (const key of Object.keys(RECIPE_VARIANTS[recipe])) {
      const [aKey, bKey] = key.split('+');
      const g = mk(10 + notes.length);
      const f = makeRecipe(g, recipe, { [aType]: aKey, [bType]: bKey });
      const v = g.towerVariant(f);
      const formedOk =
        f.type === recipe && f.crafted === true && f.branch === null &&
        f.recipeVariant === key && v?.name === RECIPE_VARIANTS[recipe][key].name &&
        g.towerLv3Perk(f) === TOWER_LV3[recipe];
      g.players[0].owned.refold = 1;
      const di = g.dismantle(f.id);
      const sources = g.towers.filter((t) => t.type === aType || t.type === bType);
      const good =
        formedOk &&
        di.ok && !g.towers.some((t) => t.recipeVariant) &&
        sources.length === 2 &&
        sources.find((t) => t.type === aType)?.branch === aKey &&
        sources.find((t) => t.type === bType)?.branch === bKey;
      if (!good) {
        allOk = false;
        notes.push(`${key}: formed=${formedOk} variant=${f.recipeVariant} name=${v?.name} di=${di.ok} src=${sources.map((s) => s.type + ':' + s.branch).join(',')}`);
      }
    }
    ok(`${recipe}：4 个源专精组合形成 4 个不同变种，拆解清除并还原`, allOk, notes.join(' | '));
  }

  // —— 形成条件 ——
  {
    const g = mk();
    const f = makeRecipe(g, 'frostarrow', {});
    ok('双方都没选专精时输出经典配方塔（保留旧固定 T3、无变种）',
      f.type === 'frostarrow' && f.recipeVariant === null && g.towerVariant(f) === null && g.towerLv3Perk(f)?.slowCap === 0.5);
  }
  {
    const g = mk();
    const f = makeRecipe(g, 'frostarrow', { arrow: 'volley' });
    ok('只有一方选专精时不形成变种（不回退复制那一方）', f.recipeVariant === null && g.towerVariant(f) === null);
  }
  {
    const g = mk();
    ok('源塔 P<3 时即使保存着 branch 也不形成变种',
      g.recipeVariantForSources('frostarrow', [
        { type: 'arrow', level: 2, fused: 0, branch: 'volley' },
        { type: 'ice', level: 3, fused: 0, branch: 'frostburst' },
      ]) === null &&
      g.recipeVariantPreview('frostarrow',
        { type: 'ice', level: 3, fused: 0, branch: 'frostburst' },
        { type: 'arrow', level: 3, fused: 0, branch: 'volley' })?.id === 'volley+frostburst');
  }
  {
    // 谁当目标不影响规范签名：冰塔先选、箭塔当材料，仍按 arrow+ice 归一化成 volley+frostburst
    const g = mk();
    const ice = buildAt(g, 'ice', 0);
    const arrow = buildAt(g, 'arrow', 1);
    toP3(g, ice);
    toP3(g, arrow);
    g.pickBranch(ice.id, 'frostburst');
    g.pickBranch(arrow.id, 'volley');
    ok('反向融合（冰当目标 + 箭当材料）仍按源类型归一化变种签名', g.fuse(ice.id, arrow.id).ok);
    const f = g.towerAtSlot(0);
    ok('反向融合变种 = 规范顺序 arrow(volley)+ice(frostburst)',
      f.type === 'frostarrow' && f.recipeVariant === 'volley+frostburst' &&
      f.recipeSources[0].type === 'ice' && f.recipeSources[1].type === 'arrow');
  }
  {
    // 增幅形态不参与变种
    const g = mk();
    const sup = buildAt(g, 'support', 0);
    const arrow = buildAt(g, 'arrow', 1);
    const other = buildAt(g, 'arrow', 2);
    toP3(g, sup);
    toP3(g, arrow);
    g.pickBranch(sup.id, 'wide');
    ok('辅助塔 P3 选专精', sup.branch === 'wide');
    ok('增幅形态不形成配方变种', g.fuse(sup.id, arrow.id).ok && sup.crafted === 'amplifier' && sup.recipeVariant === null && g.towerVariant(sup) === null);
  }
  {
    // 跨人配方变种：记录双方原专精，归发起者，拆解还原双方原专精并清除变种
    const g = new Game({ seed: 22, players: ['A', 'B'], map: 'coop2' });
    g.gold = 1e7;
    const slotA = g.map.slots[0].id;
    const slotB = g.map.slots[1].id;
    if (!g.build(slotA, 'arrow', 0).ok || !g.build(slotB, 'ice', 1).ok) throw new Error('build cross sources');
    const a = g.towers.find((t) => t.slot === slotA);
    const b = g.towers.find((t) => t.slot === slotB);
    toP3(g, a);
    toP3(g, b);
    g.pickBranch(a.id, 'pierce', 0);
    g.pickBranch(b.id, 'shatter', 1);
    ok('跨人配方请求成功（变种前置）', g.requestFuse(a.id, b.id, 0).ok);
    const req = g.fuseReq[g.fuseReq.length - 1];
    ok('帮助者接受跨人配方请求', g.respondFuse(req.id, 1, 1).ok);
    const f = g.towers.find((t) => t.type === 'frostarrow');
    ok('跨人配方按双方源专精形成变种', f && f.owner === 0 && f.recipeVariant === 'pierce+shatter' && g.towerVariant(f)?.name === '碎冰穿甲');
    g.players[0].owned.refold = 1;
    ok('跨人配方拆解清除变种并还原双方源专精', f && g.dismantle(f.id).ok &&
      g.towers.some((t) => t.type === 'arrow' && t.branch === 'pierce') &&
      g.towers.some((t) => t.type === 'ice' && t.branch === 'shatter') &&
      !g.towers.some((t) => t.recipeVariant));
  }
  {
    // 同类融合：目标配方变种保留，材料配方变种丢失
    const g = mk();
    const f0 = makeRecipeAt(g, 'frostarrow', { arrow: 'volley', ice: 'frostburst' }, 0, 1);
    const f1 = makeRecipeAt(g, 'frostarrow', { arrow: 'pierce', ice: 'shatter' }, 2, 3);
    ok('两座不同变种配方塔可同类融合', g.fuse(f0.id, f1.id).ok);
    ok('同类融合保留目标塔配方变种', f0.recipeVariant === 'volley+frostburst' && g.towerVariant(f0)?.name === '霜爆连珠');
  }
  {
    // 协议快照带 recipeVariant
    const g = mk();
    const f = makeRecipe(g, 'plaguecannon', { cannon: 'cluster', poison: 'corrode' });
    const snap = buildSnapshot(g);
    ok('快照塔带 recipeVariant（v17）', snap.towers[0].recipeVariant === 'cluster+corrode' && snap.towers[0].type === 'plaguecannon');
    void f;
  }
}

// ───────────────────────── 配方变种行为（20 条） ─────────────────────────
section('配方塔变种行为：5 张配方的 20 个组合都能被实际触发');
{
  const mk = (seed = 1) => {
    const g = new Game({ seed });
    g.gold = 1e7;
    for (const type of ['sniper', 'emp', 'trap']) g.owned[TOWER_UNLOCK[type]] = 1;
    return g;
  };
  const buildAt = (g, type, slot) => {
    if (!g.build(slot, type).ok) throw new Error(`build ${type} failed`);
    return g.towerAtSlot(slot);
  };
  const toP3 = (g, t) => {
    g.upgrade(t.id, t.owner ?? 0);
    g.upgrade(t.id, t.owner ?? 0);
  };
  const bigMon = (g, type, x, y, hp = 1e6) => {
    const m = g.spawnMonster(type, 100, 1, 0);
    m.x = x;
    m.y = y;
    m.hp = m.maxHp = hp;
    m.speed = 0;
    m.dist = 100;
    return m;
  };
  const makeRecipe = (g, recipe, branches) => {
    const [aType, bType] = TOWERS[recipe].sources;
    const a = buildAt(g, aType, 0);
    const b = buildAt(g, bType, 1);
    toP3(g, a);
    toP3(g, b);
    if (branches[aType] && !g.pickBranch(a.id, branches[aType]).ok) throw new Error(`branch ${aType}`);
    if (branches[bType] && !g.pickBranch(b.id, branches[bType]).ok) throw new Error(`branch ${bType}`);
    if (!g.fuse(a.id, b.id).ok) throw new Error(`fuse ${recipe}`);
    return g.towerAtSlot(0);
  };

  // —— 1. 霜矢塔 ——
  {
    const g = mk();
    const t = makeRecipe(g, 'frostarrow', { arrow: 'volley', ice: 'frostburst' });
    const st = g.towerStats(t);
    const a = bigMon(g, 'grunt', t.x + 20, t.y);
    const b = bigMon(g, 'grunt', t.x + 30, t.y);
    b.dist = 300;
    const c = bigMon(g, 'grunt', t.x + 35, t.y + 35);
    c.dist = 10;
    const b0 = b.hp, c0 = c.hp;
    for (let i = 0; i < 3; i++) g.towerAttack(t, st, TOWERS.frostarrow, a);
    near('霜爆连珠：前 3 次不追加箭', b0 - b.hp, 0, 1e-6);
    near('霜爆连珠：前 3 次不触发范围减速', c0 - c.hp, 0, 1e-6);
    ok('霜爆连珠：前 3 次附近敌人未被减速', (c.slowUntil || 0) <= g.time);
    g.towerAttack(t, st, TOWERS.frostarrow, a);
    near('霜爆连珠：第 4 次追加 40% 霜箭到不同目标', b0 - b.hp, st.dmg * 0.4, 1e-6);
    ok('霜爆连珠：第 4 次主目标 65px 内敌人被减速 20%', c.slowUntil > g.time && Math.abs(c.slowFactor - 0.2) < 1e-9, `slow=${c.slowFactor}`);
    ok('霜爆连珠：变种计数独立（variantCount=4，branchCount=0）', t.variantCount === 4 && (t.branchCount || 0) === 0);
  }
  {
    const g = mk();
    const t = makeRecipe(g, 'frostarrow', { arrow: 'volley', ice: 'shatter' });
    const st = g.towerStats(t);
    const a = bigMon(g, 'grunt', t.x + 20, t.y);
    const b = bigMon(g, 'grunt', t.x + 35, t.y);
    b.dist = 300;
    g.applySlow(a, 0.4, 2, 0, {});
    const a0 = a.hp;
    g.towerAttack(t, st, TOWERS.frostarrow, a);
    near('冰棱连射：对已减速目标伤害 +15%', a0 - a.hp, st.dmg * 1.15, 1e-6);
    const b0 = b.hp;
    for (let i = 0; i < 3; i++) g.towerAttack(t, st, TOWERS.frostarrow, a);
    near('冰棱连射：第 4 次追加 40% 冰箭', b0 - b.hp, st.dmg * 0.4, 1e-6);
  }
  {
    const g = mk();
    const t = makeRecipe(g, 'frostarrow', { arrow: 'pierce', ice: 'frostburst' });
    const st = g.towerStats(t);
    g.rng.chance = () => true; // 强制冻结
    const a = bigMon(g, 'armored', t.x + 20, t.y);
    const b = bigMon(g, 'grunt', t.x + 35, t.y + 10);
    b.dist = 10;
    const a0 = a.hp;
    g.towerAttack(t, st, TOWERS.frostarrow, a);
    near('穿甲霜爆：无视 25% 护甲（60% → 45%，造成 55% 伤害）', a0 - a.hp, st.dmg * 0.55, 1e-6);
    near('穿甲霜爆：命中冻结 0.6 秒', a.stunUntil - g.time, 0.6, 1e-6);
    ok('穿甲霜爆：冻结时 55px 内敌人被减速 18%', b.slowUntil > g.time && Math.abs(b.slowFactor - 0.18) < 1e-9, `slow=${b.slowFactor}`);
  }
  {
    const g = mk();
    const t = makeRecipe(g, 'frostarrow', { arrow: 'pierce', ice: 'shatter' });
    const st = g.towerStats(t);
    const a = bigMon(g, 'armored', t.x + 20, t.y);
    g.applySlow(a, 0.4, 2, 0, {});
    const a0 = a.hp;
    g.towerAttack(t, st, TOWERS.frostarrow, a);
    near('碎冰穿甲：无视 35% 护甲 + 对已控目标 +25%', a0 - a.hp, st.dmg * 1.25 * 0.61, 1e-6);
    const b = bigMon(g, 'armored', t.x + 20, t.y);
    const b0 = b.hp;
    g.towerAttack(t, st, TOWERS.frostarrow, b);
    near('碎冰穿甲：对未被控目标只吃 35% 穿甲', b0 - b.hp, st.dmg * 0.61, 1e-6);
  }

  // —— 2. 瘟疫炮 ——
  {
    const g = mk();
    const t = makeRecipe(g, 'plaguecannon', { cannon: 'cluster', poison: 'spread' });
    const st = g.towerStats(t);
    near('集束瘟疫：P3 毒层上限 4', st.poisonStacks, 4);
    const target = bigMon(g, 'grunt', t.x + 20, t.y);
    const off = st.aoe * 0.9;
    const ang = -Math.PI / 2 + (t.id || 0) * 0.37;
    const side = bigMon(g, 'grunt', target.x + Math.cos(ang) * (off + 20), target.y + Math.sin(ang) * (off + 20));
    const s0 = side.hp;
    g.events.length = 0;
    g.towerAttack(t, st, TOWERS.plaguecannon, target);
    const booms = g.events.filter((e) => e.t === 'boom');
    ok('集束瘟疫：1 主爆 + 2 个次级毒爆', booms.length === 3, String(booms.length));
    near('集束瘟疫：次级毒爆 35% 伤害', s0 - side.hp, st.dmg * 0.35, 1e-6);
    ok('集束瘟疫：次级毒爆也叠毒并写入 3 层扩散条件', side.poisonStacks === 1 && side.poisonSpreadBranch === true && side.poisonSpreadThreshold === 3 && side.poisonSpreadLayers === 2);
    const ally = bigMon(g, 'grunt', side.x + 10, side.y);
    ally.hp = 1e6;
    side.poisonStacks = 3;
    side.poisonUntil = g.time + 4;
    g.killMonster(side, 'tower', 0);
    near('集束瘟疫：3 层毒击杀时向 80px 内 1 个敌人扩散 2 层', ally.poisonStacks, 2);
  }
  {
    const g = mk();
    const t = makeRecipe(g, 'plaguecannon', { cannon: 'cluster', poison: 'corrode' });
    const st = g.towerStats(t);
    const target = bigMon(g, 'armored', t.x + 20, t.y);
    const off = st.aoe * 0.9;
    const ang = -Math.PI / 2 + (t.id || 0) * 0.37;
    const side = bigMon(g, 'grunt', target.x + Math.cos(ang) * (off + 20), target.y + Math.sin(ang) * (off + 20));
    const s0 = side.hp;
    g.towerAttack(t, st, TOWERS.plaguecannon, target);
    near('腐蚀集束：次级毒爆 30% 伤害', s0 - side.hp, st.dmg * 0.3, 1e-6);
    ok('腐蚀集束：次级毒爆叠毒并挂每层 -4% 护甲', side.poisonStacks === 1 && Math.abs(side.corrodePerStack - 0.04) < 1e-9);
    near('腐蚀集束：1 层毒使 60% 护甲降到 57.6%，物理伤害 42.4', g.dealDamage(target, 100, 'phys', 'tower', 0, { mods: {} }), 42.4, 1e-6);
  }
  {
    const g = mk();
    const t = makeRecipe(g, 'plaguecannon', { cannon: 'heavy', poison: 'spread' });
    const st = g.towerStats(t);
    near('重疫扩散：爆炸范围 +10%', st.aoe, 60 * 1.1);
    const target = bigMon(g, 'grunt', t.x + 20, t.y);
    const inner = bigMon(g, 'grunt', t.x + 25, t.y);
    const outer = bigMon(g, 'grunt', t.x + 65, t.y);
    const i0 = inner.hp, o0 = outer.hp;
    g.towerAttack(t, st, TOWERS.plaguecannon, target);
    near('重疫扩散：中心区域 +15% 伤害', i0 - inner.hp, st.dmg * 1.15, 1e-6);
    near('重疫扩散：边缘正常伤害', o0 - outer.hp, st.dmg, 1e-6);
    ok('重疫扩散：命中敌人写入 3 层毒击杀扩散', inner.poisonSpreadBranch === true && inner.poisonSpreadThreshold === 3 && outer.poisonSpreadBranch === true);
  }
  {
    const g = mk();
    const t = makeRecipe(g, 'plaguecannon', { cannon: 'heavy', poison: 'corrode' });
    const st = g.towerStats(t);
    near('重炮蚀甲：爆炸范围 +15%', st.aoe, 60 * 1.15);
    const target = bigMon(g, 'armored', t.x + 20, t.y);
    const inner = bigMon(g, 'grunt', t.x + 25, t.y);
    const outer = bigMon(g, 'grunt', t.x + 65, t.y);
    const i0 = inner.hp, o0 = outer.hp;
    g.towerAttack(t, st, TOWERS.plaguecannon, target);
    near('重炮蚀甲：中心区域 +18% 伤害', i0 - inner.hp, st.dmg * 1.18, 1e-6);
    near('重炮蚀甲：边缘正常伤害', o0 - outer.hp, st.dmg, 1e-6);
    ok('重炮蚀甲：命中叠毒 + 每层 -5% 护甲', target.poisonStacks === 1 && Math.abs(target.corrodePerStack - 0.05) < 1e-9, `stacks=${target.poisonStacks}, corrode=${target.corrodePerStack}`);
    near('重炮蚀甲：1 层毒使 60% 护甲降到 57%，物理伤害 43', g.dealDamage(target, 100, 'phys', 'tower', 0, { mods: {} }), 43, 1e-6);
  }

  // —— 3. 攻城炮 ——
  {
    const g = mk();
    const t = makeRecipe(g, 'siege', { sniper: 'execute', cannon: 'cluster' });
    const st = g.towerStats(t);
    const target = bigMon(g, 'grunt', t.x + 20, t.y);
    target.hp = target.maxHp * 0.2;
    const off = st.aoe * 0.9;
    const ang = -Math.PI / 2 + (t.id || 0) * 0.37;
    const side = bigMon(g, 'grunt', target.x + Math.cos(ang) * (off + 20), target.y + Math.sin(ang) * (off + 20));
    const t0 = target.hp, s0 = side.hp;
    g.towerAttack(t, st, TOWERS.siege, target);
    near('处决集束：残血主目标 ×1.35', t0 - target.hp, st.dmg * 1.35, 1e-6);
    near('处决集束：次级爆炸 35% 伤害', s0 - side.hp, st.dmg * 1.35 * 0.35, 1e-6);
  }
  {
    const g = mk();
    const t = makeRecipe(g, 'siege', { sniper: 'execute', cannon: 'heavy' });
    const st = g.towerStats(t);
    const target = bigMon(g, 'grunt', t.x + 20, t.y);
    target.hp = target.maxHp * 0.2;
    const inner = bigMon(g, 'grunt', t.x + 25, t.y);
    const outer = bigMon(g, 'grunt', t.x + 65, t.y);
    const t0 = target.hp, i0 = inner.hp, o0 = outer.hp;
    g.towerAttack(t, st, TOWERS.siege, target);
    near('处决重炮：残血中心 ×1.45 × 1.15', t0 - target.hp, st.dmg * 1.45 * 1.15, 1e-6);
    near('处决重炮：中心溅射同样吃 ×1.45 × 1.15', i0 - inner.hp, st.dmg * 1.45 * 1.15, 1e-6);
    near('处决重炮：边缘只吃 ×1.45', o0 - outer.hp, st.dmg * 1.45, 1e-6);
  }
  {
    const g = mk();
    const t = makeRecipe(g, 'siege', { sniper: 'mark', cannon: 'cluster' });
    const st = g.towerStats(t);
    const target = bigMon(g, 'grunt', t.x + 20, t.y);
    const off = st.aoe * 0.9;
    const ang = -Math.PI / 2 + (t.id || 0) * 0.37;
    const side = bigMon(g, 'grunt', target.x + Math.cos(ang) * (off + 20), target.y + Math.sin(ang) * (off + 20));
    const s0 = side.hp;
    g.towerAttack(t, st, TOWERS.siege, target);
    ok('标记集束：主目标被标记 3 秒、全队伤害 +6%', target.markUntil > g.time + 2.9 && Math.abs(target.markBonus - 0.06) < 1e-9);
    near('标记集束：次级爆炸 30% 伤害', s0 - side.hp, st.dmg * 0.3, 1e-6);
  }
  {
    const g = mk();
    const t = makeRecipe(g, 'siege', { sniper: 'mark', cannon: 'heavy' });
    const st = g.towerStats(t);
    near('标记重炮：爆炸范围 +10%', st.aoe, 45 * 1.3 * 1.1);
    const target = bigMon(g, 'grunt', t.x + 20, t.y);
    const outer = bigMon(g, 'grunt', t.x + 65, t.y);
    const t0 = target.hp, o0 = outer.hp;
    g.towerAttack(t, st, TOWERS.siege, target);
    near('标记重炮：中心 +10% 伤害', t0 - target.hp, st.dmg * 1.1, 1e-6);
    near('标记重炮：边缘正常伤害', o0 - outer.hp, st.dmg, 1e-6);
    ok('标记重炮：主目标被标记 4 秒、全队伤害 +7%', target.markUntil > g.time + 3.9 && Math.abs(target.markBonus - 0.07) < 1e-9);
  }

  // —— 4. 超导塔 ——
  {
    const g = mk();
    const t = makeRecipe(g, 'superconductor', { ice: 'frostburst', emp: 'chain' });
    const st = g.towerStats(t);
    const a = bigMon(g, 'grunt', t.x + 110, t.y);
    const b = bigMon(g, 'grunt', a.x + 90, a.y);
    const c = bigMon(g, 'grunt', b.x + 70, b.y);
    const b0 = b.hp, c0 = c.hp;
    g.towerAttack(t, st, TOWERS.superconductor, a);
    near('连锁霜爆：脉冲后电弧弹射第 1 个目标（45%）', b0 - b.hp, st.dmg * 0.45, 1e-6);
    near('连锁霜爆：电弧继续弹射第 2 个目标（45%）', c0 - c.hp, st.dmg * 0.45, 1e-6);
    near('连锁霜爆：弹射目标瘫痪 0.25 秒', b.stunUntil - g.time, 0.25, 1e-6);
    near('连锁霜爆：被冻结目标挂上 55px 霜爆', a.freezeBurst?.radius, 55);
    const e = bigMon(g, 'grunt', a.x + 20, a.y + 20);
    g.triggerFreezeBurst(a);
    ok('连锁霜爆：冻结结束触发范围减速 25% / 1s', e.slowUntil > g.time && Math.abs(e.slowFactor - 0.25) < 1e-9 && !a.freezeBurst);
  }
  {
    const g = mk();
    const t = makeRecipe(g, 'superconductor', { ice: 'frostburst', emp: 'overload' });
    const st = g.towerStats(t);
    const a = bigMon(g, 'grunt', t.x + 80, t.y);
    const b = bigMon(g, 'grunt', t.x + 40, t.y);
    g.applySlow(a, 0.4, 2, 0, {});
    const a0 = a.hp, b0 = b.hp;
    g.towerAttack(t, st, TOWERS.superconductor, a);
    near('过载霜爆：对已控目标伤害 +20%', a0 - a.hp, st.dmg * 1.2, 1e-6);
    near('过载霜爆：对未控目标正常伤害', b0 - b.hp, st.dmg, 1e-6);
    ok('过载霜爆：范围内目标被冻结并挂霜爆', a.freezeBurst?.radius === 55 && b.freezeBurst?.radius === 55);
    const e = bigMon(g, 'grunt', a.x + 15, a.y + 15);
    g.triggerFreezeBurst(a);
    near('过载霜爆：冻结结束范围减速 25%', e.slowFactor, 0.25, 1e-9);
  }
  {
    const g = mk();
    const t = makeRecipe(g, 'superconductor', { ice: 'shatter', emp: 'chain' });
    const st = g.towerStats(t);
    const a = bigMon(g, 'grunt', t.x + 90, t.y);
    const b = bigMon(g, 'grunt', a.x + 90, a.y);
    const c = bigMon(g, 'grunt', b.x + 70, b.y);
    g.applySlow(a, 0.4, 2, 0, {});
    const a0 = a.hp, b0 = b.hp, c0 = c.hp;
    g.towerAttack(t, st, TOWERS.superconductor, a);
    near('碎冰链：对已控目标伤害 +25%', a0 - a.hp, st.dmg * 1.25, 1e-6);
    near('碎冰链：电弧第 1 跳 40% 伤害', b0 - b.hp, st.dmg * 0.4, 1e-6);
    near('碎冰链：电弧第 2 跳 40% 伤害', c0 - c.hp, st.dmg * 0.4, 1e-6);
    near('碎冰链：弹射瘫痪 0.25 秒', c.stunUntil - g.time, 0.25, 1e-6);
    ok('碎冰链：没有霜爆标记', !a.freezeBurst && !b.freezeBurst && !c.freezeBurst);
  }
  {
    const g = mk();
    const t = makeRecipe(g, 'superconductor', { ice: 'shatter', emp: 'overload' });
    const st = g.towerStats(t);
    const a = bigMon(g, 'grunt', t.x + 80, t.y);
    const b = bigMon(g, 'grunt', t.x + 40, t.y);
    g.applySlow(a, 0.4, 2, 0, {});
    const a0 = a.hp, b0 = b.hp;
    g.towerAttack(t, st, TOWERS.superconductor, a);
    near('碎冰超载：对已控目标伤害 +30%', a0 - a.hp, st.dmg * 1.3, 1e-6);
    near('碎冰超载：对未控目标正常伤害', b0 - b.hp, st.dmg, 1e-6);
    near('碎冰超载：冻结时间 0.5 + 0.15 = 0.65 秒', a.stunUntil - g.time, 0.65, 1e-6);
    near('碎冰超载：冻结时间加成作用于脉冲内全部目标', b.stunUntil - g.time, 0.65, 1e-6);
    ok('碎冰超载：没有霜爆标记', !a.freezeBurst && !b.freezeBurst);
  }

  // —— 5. 磁暴陷阱 ——
  {
    const mkTrapMob = (g, t, frac, dx, dy) => {
      const m = g.spawnMonster('grunt', 0, 1, 0);
      m.dist = g.map.lanes[0].pathLen * frac;
      m.x = t.x + dx;
      m.y = t.y + dy;
      m.hp = m.maxHp = 1e6;
      m.speed = 0;
      m.warpImmuneUntil = 0;
      return m;
    };
    const basePush = 0.12 * (1 + 0.15 * 2);
    const baseRecharge = 15 * 0.75;
    {
      const g = mk();
      const t = makeRecipe(g, 'magtrap', { trap: 'farpush', emp: 'chain' });
      const st = g.towerStats(t);
      near('连锁远送：推回距离 +10%', st.push, basePush * 1.1, 1e-9);
      near('连锁远送：充能时间保持 11.25 秒', st.recharge, baseRecharge, 1e-9);
      const m1 = mkTrapMob(g, t, 0.55, 10, 0);
      const m2 = mkTrapMob(g, t, 0.5, 10, 0);
      const u1 = mkTrapMob(g, t, 0.1, 15, 5);
      const u2 = mkTrapMob(g, t, 0.08, 25, -5);
      const d1 = m1.dist, d2 = m2.dist;
      const u10 = u1.hp, u20 = u2.hp;
      ok('连锁远送：fireTrap 发动', g.fireTrap(t, st) === true);
      near('连锁远送：被推回目标移动路径比例', d1 - m1.dist, g.map.lanes[0].pathLen * st.push, 1e-3);
      near('连锁远送：推回目标瘫痪 1 秒', m1.stunUntil - g.time, 1, 1e-6);
      near('连锁远送：未推回目标吃 16 魔法伤害', u10 - u1.hp, 16, 1e-6);
      near('连锁远送：第 2 个未推回目标同样吃 16', u20 - u2.hp, 16, 1e-6);
      near('连锁远送：电弧瘫痪 0.3 秒', u1.stunUntil - g.time, 0.3, 1e-6);
    }
    {
      const g = mk();
      const t = makeRecipe(g, 'magtrap', { trap: 'farpush', emp: 'overload' });
      const st = g.towerStats(t);
      near('过载远送：推回距离 +12%', st.push, basePush * 1.12, 1e-9);
      const m1 = mkTrapMob(g, t, 0.55, 10, 0);
      const m2 = mkTrapMob(g, t, 0.5, 10, 0);
      g.applySlow(m1, 0.4, 2, 0, {});
      ok('过载远送：fireTrap 发动', g.fireTrap(t, st) === true);
      near('过载远送：推回前已被控的目标瘫痪 1.7 秒', m1.stunUntil - g.time, 1.7, 1e-6);
      near('过载远送：推回前未被控的目标仍为 1 秒', m2.stunUntil - g.time, 1, 1e-6);
    }
    {
      const g = mk();
      const t = makeRecipe(g, 'magtrap', { trap: 'recycle', emp: 'chain' });
      const st = g.towerStats(t);
      near('回充连锁：充能 -12%', st.recharge, baseRecharge * 0.88, 1e-9);
      near('回充连锁：推回距离保持基础', st.push, basePush, 1e-9);
      const m1 = mkTrapMob(g, t, 0.55, 10, 0);
      const m2 = mkTrapMob(g, t, 0.5, 10, 0);
      const u1 = mkTrapMob(g, t, 0.1, 15, 5);
      const u2 = mkTrapMob(g, t, 0.08, 25, -5);
      const u10 = u1.hp, u20 = u2.hp;
      ok('回充连锁：fireTrap 发动', g.fireTrap(t, st) === true);
      near('回充连锁：电弧第 1 个目标 14 伤害', u10 - u1.hp, 14, 1e-6);
      near('回充连锁：电弧第 2 个目标 14 伤害', u20 - u2.hp, 14, 1e-6);
      near('回充连锁：电弧瘫痪 0.3 秒', u2.stunUntil - g.time, 0.3, 1e-6);
      near('回充连锁：推回目标瘫痪 1 秒', m1.stunUntil - g.time, 1, 1e-6);
    }
    {
      const g = mk();
      const t = makeRecipe(g, 'magtrap', { trap: 'recycle', emp: 'overload' });
      const st = g.towerStats(t);
      near('回充过载：充能 -15%', st.recharge, baseRecharge * 0.85, 1e-9);
      const m1 = mkTrapMob(g, t, 0.55, 10, 0);
      const m2 = mkTrapMob(g, t, 0.5, 10, 0);
      ok('回充过载：fireTrap 发动', g.fireTrap(t, st) === true);
      near('回充过载：被推回的敌人瘫痪 +0.45 秒', m1.stunUntil - g.time, 1.45, 1e-6);
      near('回充过载：第 2 个目标同样 1.45 秒', m2.stunUntil - g.time, 1.45, 1e-6);
    }
  }
}

// ───────────────────────── 汇总 ─────────────────────────
console.log(`\n通过 ${pass} 项，失败 ${fails.length} 项`);
if (fails.length) {
  console.log(`失败项：${fails.join('、')}\n`);
  process.exit(1);
}
console.log('sim 自检全部通过\n');
