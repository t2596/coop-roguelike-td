// 局外成长：星尘结算、永久解锁、存档读写。
//
// 铁律：本文件**只做纯计算 + 存储抽象**，不碰 DOM。
//   storage 由调用方注入（浏览器传 localStorage，Node 测试传一个假对象），
//   所以 selftest 能直接测存档逻辑，不需要 jsdom。
//
// 为什么不在 src/sim/ 里：
//   局外存档**不是一局模拟的一部分**。sim 的输入必须是「种子 + 指令序列」，
//   往 sim 里塞 localStorage 会让 balance.mjs 和服务器都不再纯粹。
//   所以 Game 只接受一个**扁平的加成对象**（metaBonuses 的返回值），不知道存档存在哪。
//
// 与 Game 的接口只有一个函数：metaBonuses(profile) → { startGoldBonus, extraRerolls }
// 单机开局时把它传给 new Game({ meta })。联机不传（见 config.js 的 META 注释）。

import { META, META_ORDER, PROFILE_VERSION, HERO_ORDER, MODE_ORDER } from '../sim/config.js';
import { MAP_ORDER } from '../sim/map.js';

const KEY = 'td.profile';

/** 空存档。字段少且都可缺省，读档时一律以它为准合并。 */
export function emptyProfile() {
  return {
    version: PROFILE_VERSION,
    stardust: 0,
    unlocks: {},
    games: 0,
    wins: 0,
    hero: 'pyro',
    map: 'standard',
    mode: 'standard',
  };
}

/** 把任意读到的对象规整成合法存档（坏字段一律归零，绝不抛错） */
export function normalizeProfile(raw) {
  const p = emptyProfile();
  if (!raw || typeof raw !== 'object') return p;
  const n = Number(raw.stardust);
  if (Number.isFinite(n) && n > 0) p.stardust = Math.floor(n);
  p.games = Math.max(0, Math.floor(Number(raw.games) || 0));
  p.wins = Math.max(0, Math.floor(Number(raw.wins) || 0));
  p.version = PROFILE_VERSION;
  // 上次选的英雄：非法 id（改过名字 / 手改坏）退回 pyro
  if (typeof raw.hero === 'string' && HERO_ORDER.includes(raw.hero)) p.hero = raw.hero;
  // 上次选的地图（0.13.0）：存档字段是**追加**的，老存档没有它就是默认标准局，
  // 所以 PROFILE_VERSION 不用涨——读档一律以 emptyProfile() 为底再覆盖。
  if (typeof raw.map === 'string' && MAP_ORDER.includes(raw.map)) p.map = raw.map;
  // 上次选的模式（0.16.0）：同样只认已启用的模式（Plus 还没做，老存档里是垃圾也无所谓）
  if (typeof raw.mode === 'string' && MODE_ORDER.includes(raw.mode)) p.mode = raw.mode;
  if (raw.unlocks && typeof raw.unlocks === 'object') {
    for (const id of META_ORDER) {
      const lv = Math.floor(Number(raw.unlocks[id]) || 0);
      // 等级不能超过价格表长度（改过价格表的老存档要能被夹住）
      p.unlocks[id] = Math.max(0, Math.min(META.unlocks[id].prices.length, lv));
    }
  }
  return p;
}

/**
 * 读存档。storage 可以是 localStorage，也可以是任何有 getItem 的对象。
 * 读不到 / JSON 坏了 / 版本不对，一律返回空存档（**不能因为存档坏了就进不了游戏**）。
 */
export function loadProfile(storage) {
  if (!storage) return emptyProfile();
  let raw = null;
  try {
    raw = JSON.parse(storage.getItem(KEY) || 'null');
  } catch {
    raw = null;
  }
  return normalizeProfile(raw);
}

/** 写存档。写失败（隐私模式 / 配额满）静默忽略——游戏照常能玩。 */
export function saveProfile(storage, profile) {
  if (!storage) return false;
  try {
    storage.setItem(KEY, JSON.stringify(profile));
    return true;
  } catch {
    return false;
  }
}

/** 清空存档（调试 / e2e 用） */
export function resetProfile(storage) {
  const p = emptyProfile();
  saveProfile(storage, p);
  return p;
}

/**
 * 一局能拿多少星尘。
 * @param {{result?:string, wave?:number, kills?:number, noLeakWaves?:number, mode?:string}} s
 *   result 为 'victory' 时给通关奖励；wave 是**到达**的波次。
 *   mode 为 'endless' 时，超过第 10 波的每一波额外给 `endlessPerWave`（无尽没有通关奖励）。
 */
export function stardustFor(s = {}) {
  const f = META.stardust;
  const wave = Math.max(0, Number(s.wave) || 0);
  const kills = Math.max(0, Number(s.kills) || 0);
  const noLeak = Math.max(0, Number(s.noLeakWaves) || 0);
  const win = s.result === 'victory';
  const deep = s.mode === 'endless' ? f.endlessPerWave * Math.max(0, wave - 10) : 0;
  const raw =
    f.base + f.perWave * wave + f.perKill * kills + f.perNoLeakWave * noLeak + (win ? f.winBonus : 0) + deep;
  return Math.max(0, Math.round(raw));
}

/**
 * 把存档折成 Game 认识的扁平加成。
 * 只包含「本局开始时就要决定」的东西——局内的东西一律走卡牌 / 商店。
 */
export function metaBonuses(profile) {
  const p = normalizeProfile(profile);
  const out = { startGoldBonus: 0, extraRerolls: 0 };
  for (const id of META_ORDER) {
    const lv = p.unlocks[id] || 0;
    if (!lv) continue;
    const def = META.unlocks[id];
    if (id === 'startGold') out.startGoldBonus = lv * def.step;
    else if (id === 'rerolls') out.extraRerolls = lv * def.step;
  }
  return out;
}

/** 某一项的下一级价格；已满级返回 null */
export function nextPrice(profile, id) {
  const def = META.unlocks[id];
  if (!def) return null;
  const lv = normalizeProfile(profile).unlocks[id] || 0;
  return lv >= def.prices.length ? null : def.prices[lv];
}

/**
 * 买一级解锁。成功返回 { ok:true, profile }（**不修改传入对象**，调用方自己保存），
 * 失败返回 { ok:false, reason }，profile 不变。
 */
export function buyUnlock(profile, id) {
  const p = normalizeProfile(profile);
  const def = META.unlocks[id];
  if (!def) return { ok: false, reason: '未知的解锁项' };
  const lv = p.unlocks[id] || 0;
  if (lv >= def.prices.length) return { ok: false, reason: '已经满级了' };
  const price = def.prices[lv];
  if (p.stardust < price) return { ok: false, reason: `星尘不足（还差 ${price - p.stardust}）` };
  p.stardust -= price;
  p.unlocks[id] = lv + 1;
  return { ok: true, profile: p, price };
}

/**
 * 结算一局：加星尘、记局数。同样不改传入对象。
 * @param {{share?:number}} opts share 是联机时的贡献占比（1 人局不传）
 */
export function applyRun(profile, stardust, opts = {}) {
  const p = normalizeProfile(profile);
  const share = opts.share == null ? 1 : Math.max(0, Math.min(1, opts.share));
  const gain = Math.max(0, Math.round((Number(stardust) || 0) * share));
  p.stardust += gain;
  p.games += 1;
  if (opts.result === 'victory') p.wins += 1;
  return { profile: p, gain };
}
