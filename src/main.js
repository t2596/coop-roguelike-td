// 入口：把 sim / render / ui / net 串起来。主循环、输入绑定、指令分发都在这里。
//
// 逻辑固定 20 tick/s（DT），渲染跟随 requestAnimationFrame，
// 两者用累加器解耦：acc 攒够一个 DT 就推进一个逻辑帧，余量交给渲染层做亚帧外推。
//
// ── 阶段三：两种会话 ──
//   本地会话（单机）：浏览器里直接跑 Game，指令直接调方法。
//   远程会话（联机）：**客户端没有权威状态**。它只做三件事：
//     1. 把指令发给服务器（pid 由服务器按连接填，客户端无法伪造）；
//     2. 把服务器广播的快照灌进一个「副本 Game」（applySnapshot）；
//     3. 用同一套渲染层 / 界面层读副本画出来。
//   副本从不 tick，所以改它只能骗自己——这就是把权威状态从客户端拿掉的意义。
//
// ⚠️ 这里**故意不往 window 上挂任何东西**（0.6.0 之前的 window.__td 已删除）：
//    联机时客户端能拿到的只有只读副本，测试也改成走真实 DOM 与网络，而不是读全局对象。

import { Game } from './sim/game.js';
import { DT, TAGS, SHOP_ITEMS, HERO_ORDER, MODE_ORDER } from './sim/config.js';
import { MAP_ORDER } from './sim/map.js';
import {
  loadProfile,
  saveProfile,
  metaBonuses,
  stardustFor,
  applyRun,
  buyUnlock,
} from './meta/profile.js';
import { CARD_BY_ID } from './sim/cards.js';
import { Renderer } from './render/renderer.js';
import { Hud, UI_NAME } from './ui/hud.js';
import { Sfx } from './audio/sfx.js';
import { NetClient, defaultWsUrl } from './net/client.js';
import { applySnapshot } from './net/protocol.js';

const $ = (id) => document.getElementById(id);
const canvas = $('cv');
const renderer = new Renderer(canvas);
const sfx = new Sfx();

// 浏览器要求先有用户手势才能出声：第一次点击 / 按键时解锁
const unlockAudio = () => sfx.unlock();
window.addEventListener('pointerdown', unlockAudio);
window.addEventListener('keydown', unlockAudio);

// ───────────────────────── 会话状态 ─────────────────────────

/**
 * 局外存档（可能为 null）。
 *
 * 为什么要包一层 `safeStorage`：隐私模式 / 被禁用 cookie 时访问 localStorage 会抛错，
 * 而**存档坏掉不该让人进不了游戏**——退化成一个内存对象（本局有效、刷新即失）。
 */
const safeStorage = (() => {
  try {
    const probe = '__td_probe__';
    window.localStorage.setItem(probe, '1');
    window.localStorage.removeItem(probe);
    return window.localStorage;
  } catch {
    const mem = new Map();
    return {
      getItem: (k) => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => mem.set(k, String(v)),
      removeItem: (k) => mem.delete(k),
    };
  }
})();

/** 局外成长档案。星尘 / 解锁等级都在这里，读写走 src/meta/profile.js。 */
let profile = loadProfile(safeStorage);

/** 单机选中的英雄（会记进存档，下次进游戏还在） */
let heroPick = HERO_ORDER.includes(profile.hero) ? profile.hero : 'pyro';

/** 单机选中的地图（0.13.0，同样记进存档）。联机不用它：联机地图由人数决定。 */
let mapPick = MAP_ORDER.includes(profile.map) ? profile.map : 'standard';

/** 单机选中的模式（0.16.0）：standard / endless。联机固定 standard。 */
let modePick = MODE_ORDER.includes(profile.mode) ? profile.mode : 'standard';

/**
 * 界面尺寸（0.28.0）：compact / normal / large，存 localStorage。
 *
 * 默认值按设备定 —— 窄屏 / 触屏用「紧凑」：手机上左上角的浮件会盖住塔位，
 * 而宽屏有地方，没必要缩。玩家可以在右下角「界面」按钮里循环切换。
 * 这是**设备偏好**，和游戏进度无关，所以单独一个 key，不塞进 td.profile。
 */
const UI_KEY = 'td.uiScale';
const UI_SIZES = ['compact', 'normal', 'large'];
/** 玩家在系统菜单里选过界面大小吗？选过就不再跟着窗口自动切换。 */
let uiPinned = safeStorage.getItem(UI_KEY) !== null;
/** 没有本地偏好时的默认档：窄屏 / 触屏 = 紧凑（手机上浮件会盖住塔位），否则标准。 */
function uiDefaultForViewport() {
  const narrow = window.matchMedia('(max-width: 1100px)').matches;
  const coarse = window.matchMedia('(pointer: coarse)').matches;
  return narrow || coarse ? 'compact' : 'normal';
}
let uiSize = (() => {
  const saved = safeStorage.getItem(UI_KEY);
  if (UI_SIZES.includes(saved)) return saved;
  return uiDefaultForViewport();
})();

/** 菜单背景的种子：切模式时要用同一种子重画地图（0.22.0 的 Plus 是双路图） */
const menuSeed = (Math.random() * 0x7fffffff) | 0;

/** 菜单背后垫着的单机对局（也用来画地图背景） */
const menuGame = new Game({ seed: menuSeed });
renderer.setMap(menuGame.map);

/**
 * 当前会话。null = 还在菜单里。
 * spectator = 观战者：能看不能改，所有指令直接拒绝。
 * @type {null | {kind:'local', game: Game}
 *        | {kind:'remote', game: Game, net: NetClient, pid: number, room: string, snapAt: number, spectator?: boolean}}
 */
let session = null;

const state = {
  started: false,
  paused: false,
  speed: 1,
  acc: 0,
};
let last = performance.now();
let hoverSlot = -1;
const sel = { slot: -1, towerId: 0 };
/** 联机时建塔成功后再选中它（回执是异步的，要等下一份快照里出现这座塔） */
let pendingSelectSlot = -1;

/**
 * 塔位的点击判定半径（逻辑像素）。
 * 触屏放到 28：手机上整张 960 宽的图被缩到 390，塔位圆点在屏幕上只有 ~11px，
 * 22 逻辑像素的判定区照样难点中。桌面保持 22（太大会误点到相邻塔位）。
 */
const SLOT_HIT = window.matchMedia('(pointer: coarse)').matches ? 28 : 22;

function clearSel() {
  sel.slot = -1;
  sel.towerId = 0;
}

function currentGame() {
  return session ? session.game : menuGame;
}

/**
 * 一局结束后发星尘。**每局只发一次**（`session.awarded` 兜底）：
 * `phase` 一旦变成 victory / defeat 就会在之后每一帧都成立
 * （单机是 tick 提前返回，联机是快照一直广播），没有这个标记会每帧发一次。
 * 联机按贡献占比分：先算团队星尘，再乘自己的 share。
 */
function awardStardust(g) {
  if (!session || session.awarded || session.spectator) return;
  if (g.phase !== 'victory' && g.phase !== 'defeat') return;
  session.awarded = true;
  const result = g.phase;
  const team = stardustFor({
    result,
    wave: g.wave,
    kills: g.stats.kills,
    noLeakWaves: g.stats.noLeakWaves,
    // 无尽模式：超过第 10 波的部分额外给星尘（见 config.js 的 endlessPerWave）
    mode: g.mode.id,
  });
  let share = 1;
  if (g.playerCount > 1) {
    const row = g.contribution().find((r) => r.pid === g.viewPid);
    share = row ? row.share : 1 / g.playerCount;
  }
  const res = applyRun(profile, team, { share, result });
  profile = res.profile;
  saveProfile(safeStorage, profile);
  hud.runDust = { gain: res.gain, total: profile.stardust, team };
  hud.setDust(profile.stardust);
}

function notice(r) {
  if (r && !r.ok && r.reason) {    hud.showNotice(r.reason);
    sfx.play('error');
  }
}

/**
 * 统一的指令出口。
 * 本地：直接调 Game 的方法；远程：发给服务器，等回执。
 */
function dispatch(name, args, onDone) {
  if (!session) return { ok: false, reason: '还没有开始对局' };
  if (session.spectator) {
    hud.showNotice('观战模式不能操作');
    return { ok: false, reason: '观战模式不能操作' };
  }
  if (session.kind === 'local') {
    const r = session.game[name](...args);
    notice(r);
    onDone?.(r);
    return r;
  }
  session.net.cmd(name, args).then((r) => {
    notice(r);
    onDone?.(r);
  });
  return { ok: true, pending: true };
}

// ───────────────────────── 指令 ─────────────────────────

const actions = {
  start() {
    if (session) return;
    // 局外成长只在单机开局应用：把存档折成扁平加成传给 Game；英雄也在这里定
    const game = new Game({
      seed: (Math.random() * 0x7fffffff) | 0,
      mode: modePick,
      hero: heroPick,
      map: mapPick,
      meta: metaBonuses(profile),
    });
    session = { kind: 'local', game, awarded: false };
    hud.game = game;
    renderer.setMap(game.map);
    state.started = true;
    state.paused = false;
    state.acc = 0;
    hud.hideStart();
    hud.hideLobby();
    hud.hideMeta();
    hud.setOnline(false);
    hud.setPauseLabel(false);
    hud.setSpeedLabel(state.speed);
    hud.sig = {};
    sfx.play('click');
  },

  /** 单机：选英雄（记进存档，下次进游戏还是它） */
  pickHero(id) {
    if (!HERO_ORDER.includes(id)) return;
    heroPick = id;
    profile = { ...profile, hero: id };
    saveProfile(safeStorage, profile);
    hud.renderHeroPick(heroPick);
    sfx.play('click');
  },

  /** 单机：选模式（标准局 / 无尽 / Plus），记进存档。Plus 的地图由模式决定，所以顺带刷新选图区 */
  pickMode(id) {
    if (!MODE_ORDER.includes(id)) return;
    modePick = id;
    profile = { ...profile, mode: id };
    saveProfile(safeStorage, profile);
    hud.renderModePick(modePick);
    hud.renderMapPick(mapPick, modePick);
    // 菜单背景换成该模式的地图（Plus 是双路，一眼就能看出模式换了）
    renderer.setMap(new Game({ seed: menuSeed, mode: modePick }).map);
    sfx.play('click');
  },

  /** 单机：选地图（记进存档；只影响单机，联机由人数决定地图） */
  pickMap(id) {
    if (!MAP_ORDER.includes(id)) return;
    mapPick = id;
    profile = { ...profile, map: id };
    saveProfile(safeStorage, profile);
    hud.renderMapPick(mapPick, modePick);
    sfx.play('click');
  },

  /** 联机：把英雄选择发给服务器（开局前有效，服务器会广播给全房间） */
  pickRoomHero(id) {
    if (!HERO_ORDER.includes(id)) return;
    heroPick = id;
    profile = { ...profile, hero: id };
    saveProfile(safeStorage, profile);
    session?.net?.pickHero(id);
    sfx.play('click');
  },

  /** 联机：把地图选择发给服务器（0.31.0，开局前有效，所有人共用这张图） */
  pickRoomMap(id) {
    if (!session || session.kind !== 'remote') return;
    session.net.pickMap(id);
    sfx.play('click');
  },

  /** 打开 / 关闭「成长」面板（局外解锁） */
  openMeta() {
    hud.renderMeta(profile);
    hud.showMeta();
    sfx.play('click');
  },

  closeMeta() {
    hud.hideMeta();
    sfx.play('click');
  },

  /** 买一级永久解锁：星尘不足 / 已满级都会被 buyUnlock 拒绝，这里只负责反馈 */
  buyUnlock(id) {
    const r = buyUnlock(profile, id);
    if (!r.ok) {
      hud.showNotice(r.reason);
      sfx.play('error');
      return;
    }
    profile = r.profile;
    saveProfile(safeStorage, profile);
    hud.renderMeta(profile);
    hud.setDust(profile.stardust);
    sfx.play('coin');
    hud.showNotice(`已解锁：${r.price} 星尘`);
  },

  /** 单机：换种子重开；联机：让服务器用同一批座位重开一局 */
  restart() {
    if (!session) return;
    if (session.kind === 'remote') {
      if (session.spectator) {
        hud.showNotice('观战模式不能重开');
        return;
      }
      session.net.restart();
      return;
    }
    const g = session.game;
    g.seed = (Math.random() * 0x7fffffff) | 0;
    g.reset();
    session.awarded = false;
    hud.runDust = null;
    clearSel();
    state.acc = 0;
    state.started = true;
    state.paused = false;
    hud.setPauseLabel(false);
    hud.sig = {};
    sfx.play('click');
  },

  /**
   * 回主菜单（0.27.0）：结束当前会话，回到能选英雄 / 地图 / 模式的那一屏。
   *
   * 之前终局浮层只有「再来一局」，想换英雄或地图只能刷新页面 —— 这是个死胡同。
   * 联机没有「主菜单」这一层（地图和英雄由房间决定），所以联机走 `leaveRoom()` 回大厅。
   */
  toMenu() {
    if (!session) return;
    if (session.kind === 'remote') {
      actions.leaveRoom();
      return;
    }
    session = null;
    state.started = false;
    state.paused = false;
    state.speed = 1;
    state.acc = 0;
    clearSel();
    pendingSelectSlot = -1;
    hud.game = menuGame;
    hud.setDock(false);
    hud.setOnline(false);
    hud.setSpeedLabel(1);
    hud.setPauseLabel(false);
    // 菜单背景跟着当前选的模式走（Plus 是双路图，一眼就能看出模式换了）
    renderer.setMap(new Game({ seed: menuSeed, mode: modePick }).map);
    renderer.resetView();
    syncZoomBadge();
    hud.showStart();
    hud.renderHeroPick(heroPick);
    hud.renderModePick(modePick);
    hud.renderMapPick(mapPick, modePick);
    sfx.play('click');
  },

  /** 界面尺寸三档循环（0.28.0）：小 → 中 → 大 → 小。写进 localStorage，下次进来还是它。 */
  cycleUi() {
    const next = UI_SIZES[(UI_SIZES.indexOf(uiSize) + 1) % UI_SIZES.length];
    uiSize = next;
    uiPinned = true;
    safeStorage.setItem(UI_KEY, next);
    hud.setUi(next);
    hud.showNotice(`界面大小：${UI_NAME[next]}（${next === 'compact' ? '省地方' : next === 'large' ? '看得清' : '默认'}）`);
    sfx.play('click');
  },

  toggleSpeed() {
    if (!session || session.kind !== 'local') return;
    state.speed = state.speed === 1 ? 2 : state.speed === 2 ? 3 : 1;
    hud.setSpeedLabel(state.speed);
    sfx.play('click');
  },

  togglePause() {
    if (!session || session.kind !== 'local' || !state.started) return;
    state.paused = !state.paused;
    hud.setPauseLabel(state.paused);
    sfx.play('click');
  },

  build(type) {
    if (sel.slot < 0) return;
    const slot = sel.slot;
    if (session?.kind === 'remote') {
      // 远程：回执异步，先把塔位选中清掉，等快照里出现塔再选中
      sel.slot = -1;
      pendingSelectSlot = slot;
    }
    dispatch('build', [slot, type], (r) => {
      if (!r.ok) {
        pendingSelectSlot = -1;
        return;
      }
      if (session?.kind === 'local') {
        const t = session.game.towerAtSlot(slot);
        sel.slot = -1;
        sel.towerId = t ? t.id : 0;
      }
    });
  },

  upgrade(id) {
    dispatch('upgrade', [id]);
  },

  sell(id) {
    dispatch('sell', [id], (r) => {
      if (r.ok) clearSel();
    });
  },

  /**
   * 同类融合（0.33.0，§4.6）：把 `other`（材料塔）并进 `id`（结果塔）。
   * 结果塔的 id 不变，所以选中状态不用动；材料塔会在下一份快照里消失。
   */
  fuse(id, other) {
    dispatch('fuse', [id, other]);
  },

  /** 矿坑规则（0.34.0）：花金币把岩壁塔位开凿出来 */
  excavate(slot) {
    dispatch('excavate', [slot]);
  },

  /** 拆解（0.45.0 · §4.6 第 6 条）：把融合塔拆回两座 */
  dismantle(id) {
    dispatch('dismantle', [id]);
  },

  /** 选择专精分支（0.51.0 · §4.8）：P≥3 的己方基础塔二选一，选定后本局锁定 */
  pickBranch(towerId, branchId) {
    dispatch('pickBranch', [towerId, branchId]);
  },

  /** 跨人融合（0.45.0 · §4.7 末）：向队友发起请求 / 回应请求 */
  requestFuse(mine, theirs) {
    dispatch('requestFuse', [mine, theirs]);
  },
  /** 跨人融合回应（0.45.0）：走网络时布尔参数会被协议拒绝（只收 0 / 1，见 validateCommand） */
  respondFuse(reqId, accept) {
    dispatch('respondFuse', [reqId, accept ? 1 : 0]);
  },

  /** 遗物（0.46.0 · §6.7）：从遗物匣里挑一个 */
  pickRelic(id) {
    dispatch('pickRelic', [id]);
  },

  /** 卡重铸（0.46.0 · §6.8）：两张同稀有度的卡换一张高一级的 */
  reforge(a, b) {
    dispatch('reforge', [a, b]);
  },

  cast(id) {
    dispatch('cast', [id]);
  },

  /**
   * 开 / 关技能自动施放（0.14.0）。只影响 Q / W —— 大招永远手动。
   * 参数发 0 / 1 而不是布尔：`validateCommand` 只放行 number / string / null。
   */
  toggleAuto() {
    const g = currentGame();
    const p = g.players[g.viewPid];
    if (!p) return;
    dispatch('setAutoCast', [p.autoCast ? 0 : 1]);
    sfx.play('click');
  },

  revive() {
    dispatch('reviveHero', []);
  },

  pickCard(id) {
    dispatch('pickCard', [id]);
  },

  lockCard(id) {
    // 同一张再点一次 = 取消锁定
    const cur = currentGame().locked;
    dispatch('lockCard', [cur === id ? null : id], () => {
      hud.sig.draft = '';
    });
    sfx.play('lock');
  },

  /** 赠卡：把本次选项里的一张送给队友（消耗自己这一轮的选卡机会） */
  giftCard(id, toPid) {
    dispatch('giveCard', [id, toPid], () => {
      hud.sig.draft = '';
    });
  },

  reroll() {
    dispatch('reroll', [], () => {
      hud.sig.draft = '';
    });
    sfx.play('reroll');
  },

  skip() {
    dispatch('skipDraft', []);
    sfx.play('skip');
  },

  ready() {
    dispatch('readyUp', []);
    sfx.play('ready');
  },

  /** 买商店里第 index 件商品。价格 / 限购 / 阶段都由 Game 校验，这里只负责反馈。 */
  buyItem(index) {
    const offer = currentGame().shop?.items?.[index];
    const item = offer ? SHOP_ITEMS[offer.id] : null;
    dispatch('buyShopItem', [index], (r) => {
      if (!r.ok) return;
      hud.showNotice(`购入「${item ? item.name : '商品'}」`);
      sfx.play('coin');
    });
  },

  leaveRoom() {
    if (session?.kind === 'remote') session.net.close();
    session = null;
    state.started = false;
    clearSel();
    hud.game = menuGame;
    hud.setOnline(false);
    hud.setLobbyView('join');
    hud.showLobby();
    refreshRooms();
    sfx.play('click');
  },
};

const hud = new Hud(menuGame, actions);
hud.setUi(uiSize);
hud.setDust(profile.stardust);
hud.renderHeroPick(heroPick);
hud.renderModePick(modePick);
hud.renderMapPick(mapPick, modePick);

// ───────────────────────── 联机大厅 ─────────────────────────

function tokenKey(room) {
  return `td-token:${room}`;
}

function joinRoom(room, spectate = false) {
  const name = ($('lobby-name').value || '').trim() || '玩家';
  const code = room ? String(room).toUpperCase() : '';
  const token = code && !spectate ? sessionStorage.getItem(tokenKey(code)) || undefined : undefined;

  hud.setLobbyMsg('连接中…');
  const net = new NetClient({
    url: defaultWsUrl(),
    name,
    room: code || undefined,
    token,
    spectate,
    onWelcome(msg) {
      if (msg.role !== 'player') {
        // 观战：先占一个会话，等 init 到了再换成副本
        session = {
          kind: 'remote',
          game: menuGame,
          net,
          pid: -1,
          room: msg.room,
          snapAt: performance.now(),
          spectator: true,
        };
        hud.setLobbyView('room');
        hud.setLobbyMsg('');
        hud.setRoomMsg('观战模式（只读）：等房主开始。');
        return;
      }
      sessionStorage.setItem(tokenKey(msg.room), msg.token);
      session = { kind: 'remote', game: menuGame, net, pid: msg.pid, room: msg.room, snapAt: performance.now() };
      hud.setLobbyView('room');
      hud.setLobbyMsg('');
      hud.setRoomMsg('把房间号发给队友，全员到齐后点「开始」。');
    },
    onLobby(lobby) {
      hud.renderRoom(lobby, session?.pid ?? -1, !!session?.spectator);
    },
    onInit(init) {
      // 按服务器给的参数建一份**副本** Game；它只被快照覆盖，从不 tick。
      // 0.31.0：地图也由服务器给（所有人共用一张图），副本必须用同一张。
      const spectator = init.you < 0;
      const replica = new Game({
        seed: init.seed,
        mode: init.mode,
        players: init.players,
        heroes: init.heroes,
        map: init.map,
      });
      replica.viewPid = spectator ? 0 : init.you;
      if (!session || session.kind !== 'remote') {
        session = {
          kind: 'remote',
          game: replica,
          net,
          pid: init.you,
          room: init.room,
          snapAt: performance.now(),
          spectator,
        };
      } else {
        session.game = replica;
        session.pid = init.you;
        session.room = init.room;
        session.spectator = spectator;
      }
      session.awarded = false;
      hud.runDust = null;
      renderer.setMap(replica.map);
      hud.game = replica;
      hud.hideLobby();
      hud.setOnline(
        true,
        spectator ? `房间 ${init.room} · 观战` : `房间 ${init.room} · ${init.players} 人`,
        spectator,
      );
      state.started = true;
      state.paused = false;
      clearSel();
      pendingSelectSlot = -1;
      hud.sig = {};
    },
    onSnap(snap) {
      if (!session || session.kind !== 'remote') return;
      applySnapshot(session.game, snap);
      session.snapAt = performance.now();
    },
    onEnd() {
      // 终局由副本的 phase 驱动界面；这里只需要把「再来一局」交给服务器
      hud.sig = {};
    },
    onError(reason) {
      hud.setLobbyMsg(reason);
      hud.showNotice(reason);
    },
    onStatus(status) {
      if (!session || session.kind !== 'remote') return;
      const label =
        status === 'reconnecting' ? '重连中…' : status === 'closed' ? '已断开' : `房间 ${session.room}`;
      hud.setNetLabel(label);
    },
  });
  net.connect();
}

async function refreshRooms() {
  try {
    const r = await fetch('/api/rooms');
    const data = await r.json();
    hud.renderRoomList(data.rooms || []);
  } catch {
    hud.renderRoomList([]);
    hud.setLobbyMsg('连不上服务器。先运行 node server/server.mjs');
  }
}

$('btn-online').addEventListener('click', () => {
  hud.showLobby();
  hud.setLobbyView('join');
  hud.setLobbyMsg('');
  refreshRooms();
});
$('btn-lobby-back').addEventListener('click', () => {
  hud.hideLobby();
  $('ov-start').classList.remove('hidden');
});
$('btn-create').addEventListener('click', () => joinRoom(null));
$('btn-join').addEventListener('click', () => {
  const code = ($('lobby-room').value || '').trim().toUpperCase();
  if (!code) {
    hud.setLobbyMsg('先填房间号');
    return;
  }
  joinRoom(code);
});
$('btn-refresh').addEventListener('click', refreshRooms);
$('lobby-rooms').addEventListener('click', (ev) => {
  const btn = ev.target.closest('[data-room]');
  if (!btn || btn.disabled) return;
  joinRoom(btn.dataset.room, btn.dataset.spectate === '1');
});
$('btn-room-start').addEventListener('click', () => {
  if (session?.spectator) {
    hud.setRoomMsg('观战者不能开始对局');
    return;
  }
  session?.net?.start();
});
$('btn-room-leave').addEventListener('click', () => actions.leaveRoom());

// ───────────────────────── 音效 / 音乐开关 ─────────────────────────

const btnSfx = $('btn-sfx');
const btnMusic = $('btn-music');
function syncAudioLabels() {
  btnSfx.textContent = `音效 ${sfx.enabled ? '开' : '关'}`;
  btnMusic.textContent = `音乐 ${sfx.music ? '开' : '关'}`;
  btnSfx.classList.toggle('off', !sfx.enabled);
  btnMusic.classList.toggle('off', !sfx.music);
}
btnSfx.addEventListener('click', () => {
  sfx.unlock();
  sfx.toggle();
  syncAudioLabels();
  sfx.play('click');
});
btnMusic.addEventListener('click', () => {
  sfx.unlock();
  sfx.toggleMusic();
  syncAudioLabels();
  sfx.play('click');
});
syncAudioLabels();

// ───────────────────────── 输入 ─────────────────────────

function hitSlot(x, y) {
  // 点选容差是**屏幕**尺寸（0.25.0）：按当前「设备像素 / 逻辑像素」折算回逻辑坐标。
  // 否则放大的时候塔位显得很好点，而大地图缩到全图时只剩几个像素、根本点不中。
  const s = (renderer.xf && renderer.xf.s) || 1;
  const dpr = renderer.dpr || 1;
  const r = (SLOT_HIT * dpr) / s;
  for (const slot of currentGame().map.slots) {
    if (Math.hypot(slot.x - x, slot.y - y) <= r) return slot.id;
  }
  return -1;
}

// ───────────────────────── 相机：缩放 / 平移（0.15.0） ─────────────────────────
//
// 交互规则（刻意保持得简单）：
//   · 双指：捏合缩放 + 双指拖动平移 —— 永远是相机操作，不点地图
//   · 单指：**只有已经放大时**，拖动超过 8px 才当平移；否则还是「点地面移动英雄」
//   · 滚轮：以光标为锚点缩放（桌面）
//   · 任何相机操作之后的 click 都要吞掉，否则拖完地图会顺手把英雄派过去
//
// 缩放本身在渲染层（renderer.cam），这里只负责手势。
const cam = {
  /** pointerId -> 最近的屏幕坐标 */
  pointers: new Map(),
  lastDist: 0,
  lastMid: null,
  /** 单指累计位移：超过阈值才升级成平移 */
  dragDist: 0,
  panning: false,
  /** 这次手势结束时要不要吞掉随之而来的 click */
  suppressClick: false,
};

function syncZoomBadge() {
  const z = renderer.zoom;
  const badge = $('zoom-badge');
  const label = $('zoom-label');
  if (!badge || !label) return;
  const show = z > 1.001;
  const text = `${z.toFixed(1)}×`;
  if (label.textContent !== text) label.textContent = text;
  if (badge.classList.contains('hidden') === !show) return; // 显隐已经对了
  badge.classList.toggle('hidden', !show);
}

// 0.26.0：滚轮挂在 #app 上而不是画布上 —— 现在界面件浮在地图上，
// 鼠标停在英雄脚下的技能组上时也该能缩放地图。
// 例外：能滚动的容器（抽屉内容、浮层）里滚轮是「滚动」，不缩放。
$('app').addEventListener(
  'wheel',
  (ev) => {
    if (ev.target.closest('.drawer-body, .sheet')) return;
    ev.preventDefault();
    // 指数缩放：deltaY 大也不会有突兀的一跳
    renderer.zoomTo(renderer.zoom * Math.exp(-ev.deltaY * 0.0016), ev.clientX, ev.clientY);
    syncZoomBadge();
  },
  { passive: false },
);

canvas.addEventListener('pointerdown', (ev) => {
  if (ev.pointerType === 'mouse' && ev.button !== 0) return;
  cam.pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
  cam.dragDist = 0;
  if (cam.pointers.size === 2) {
    const [a, b] = [...cam.pointers.values()];
    cam.lastDist = Math.hypot(a.x - b.x, a.y - b.y);
    cam.lastMid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    cam.panning = true;
  }
});

canvas.addEventListener('pointermove', (ev) => {
  const p = cam.pointers.get(ev.pointerId);
  if (!p) return;
  const dx = ev.clientX - p.x;
  const dy = ev.clientY - p.y;
  p.x = ev.clientX;
  p.y = ev.clientY;

  if (cam.pointers.size >= 2) {
    const [a, b] = [...cam.pointers.values()];
    const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    if (cam.lastDist > 0) renderer.zoomTo(renderer.zoom * (dist / cam.lastDist), mid.x, mid.y);
    if (cam.lastMid) renderer.panClient(mid.x - cam.lastMid.x, mid.y - cam.lastMid.y);
    cam.lastDist = dist;
    cam.lastMid = mid;
    syncZoomBadge();
    return;
  }

  cam.dragDist += Math.hypot(dx, dy);
  if (renderer.zoom > 1.001 && cam.dragDist > 8) {
    cam.panning = true;
    renderer.panClient(dx, dy);
  }
});

function endPointer(ev) {
  if (!cam.pointers.has(ev.pointerId)) return;
  cam.pointers.delete(ev.pointerId);
  if (cam.pointers.size < 2) {
    cam.lastDist = 0;
    cam.lastMid = null;
  }
  if (cam.pointers.size === 0) {
    if (cam.panning) cam.suppressClick = true;
    cam.panning = false;
  }
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);

$('btn-zoom-reset').addEventListener('click', () => {
  renderer.resetView();
  syncZoomBadge();
  sfx.play('click');
});

// 竖屏提示：关一次就记住
const ROTATE_KEY = 'td.rotateTip';
if (safeStorage.getItem(ROTATE_KEY) === '1') $('rotate-tip').classList.add('hidden');
$('btn-rotate-dismiss').addEventListener('click', () => {
  $('rotate-tip').classList.add('hidden');
  safeStorage.setItem(ROTATE_KEY, '1');
  sfx.play('click');
});

canvas.addEventListener('mousemove', (ev) => {
  const p = renderer.toLogical(ev.clientX, ev.clientY);
  hoverSlot = hitSlot(p.x, p.y);
  canvas.style.cursor = hoverSlot >= 0 ? 'pointer' : 'default';
});

canvas.addEventListener('mouseleave', () => {
  hoverSlot = -1;
});

canvas.addEventListener('click', (ev) => {
  // 刚刚拖动 / 捏合过相机：这次 click 是手势的尾巴，不是「点地面移动英雄」
  if (cam.suppressClick) {
    cam.suppressClick = false;
    return;
  }
  if (!session || !state.started) return;
  // 0.49.8：点地图 / 选塔时收起商店、强化浮层，避免它压住建塔 / 塔信息弹窗
  hud.closeDrawers();
  const g = session.game;
  const p = renderer.toLogical(ev.clientX, ev.clientY);
  const slot = hitSlot(p.x, p.y);
  if (slot >= 0) {
    const t = g.towerAtSlot(slot);
    if (t) {
      sel.slot = -1;
      sel.towerId = t.id;
      return;
    }
    // 「建筑师」：已选中一座塔时，点空塔位 = 把它挪过去。
    // 0.31.0：塔位全队共享，「只能建自己那路」的提示和拦截都删了（服务器也不再校验这条路）。
    if (sel.towerId && g.mods.build.architect && g.phase === 'prep' && !g.architectUsed) {
      // 「建筑师」：已选中一座塔时，点空塔位 = 把它挪过去
      const id = sel.towerId;
      dispatch('moveTower', [id, slot], (r) => {
        if (r.ok) sel.slot = -1;
      });
      return;
    }
    sel.towerId = 0;
    sel.slot = slot;
    return;
  }
  clearSel();
  dispatch('moveHero', [p.x, p.y]);
});

window.addEventListener('keydown', (ev) => {
  if (ev.repeat) return;
  const k = ev.key.toLowerCase();
  if (!session) {
    if ((k === 'enter' || k === ' ') && !$('ov-start').classList.contains('hidden')) {
      ev.preventDefault();
      actions.start();
    }
    return;
  }
  if (!state.started) return;
  if (k === 'q') actions.cast('q');
  else if (k === 'w') actions.cast('w');
  else if (k === 'r') actions.cast('r');
  else if (k === ' ') {
    ev.preventDefault();
    if (currentGame().phase === 'prep') actions.ready();
  } else if (k === 'escape') clearSel();
  else if (k === 'p') actions.togglePause();
  else if (k >= '1' && k <= '9' && sel.slot >= 0) {
    // 数字键对应「当前玩家能建的塔」的顺序：解锁卡会让这张表变长（0.17.0）
    const g = currentGame();
    const type = g.unlockedTowers(g.viewPid)[Number(k) - 1];
    if (type) actions.build(type);
  }
});

window.addEventListener('resize', () => {
  renderer.resize();
  // 界面尺寸（0.28.0）：玩家没选过就跟着窗口走 —— 手机上默认紧凑、宽屏标准。
  // 选过（localStorage 里有值）就不再自动改，不然横竖屏一转就把人的选择冲掉了。
  if (uiPinned) return;
  const next = uiDefaultForViewport();
  if (next !== uiSize) {
    uiSize = next;
    hud.setUi(next);
  }
});

// ───────────────────────── 界面锚点（0.26.0） ─────────────────────────

/**
 * 每帧把「跟着地图走的界面件」摆到位：英雄名字芯片、选中塔位 / 塔旁边的弹窗。
 *
 * 偏移先在**逻辑坐标**里算，再用渲染层的 `toClient` 换算 —— 这样缩放 / 平移之后
 * 依然贴得准；自己拿 `rect.width / 960` 去算会在有留边或放大时点歪（架构铁律第 4 条）。
 *
 * 0.27.0：技能坞固定到屏幕底部后不再参与锚点计算（它不需要每帧换算，
 * 也就不用把全部塔位的屏幕坐标每帧传一遍界面层）。
 */
function syncAnchors(g, drawDt) {
  if (!session || !state.started) return;
  const p = g.players[g.viewPid];
  let hero = null;
  if (p) {
    const pos = renderer.heroPos(g, p, drawDt);
    // 脚下 +30 逻辑像素（血条画在 19–25，再往下留空隙）
    hero = { below: renderer.toClient(pos.x, pos.y + 30) };
  }
  let ctx = null;
  if (sel.towerId) {
    const t = g.towers.find((x) => x.id === sel.towerId);
    if (t) ctx = renderer.toClient(t.x, t.y);
  } else if (sel.slot >= 0) {
    const s = g.map.slotById(sel.slot);
    if (s) ctx = renderer.toClient(s.x, s.y);
  }
  hud.setAnchors({ hero, ctx });
}

// ───────────────────────── 主循环 ─────────────────────────

/**
 * 一帧的全部工作。**拆成独立函数是为了让崩溃能被兜住**（0.25.2）：
 * 之前 `renderer.draw()` 抛出过一次（陨石雨第三颗算出了负半径 → `ctx.arc` 抛
 * IndexSizeError），异常一出，函数末尾的 `requestAnimationFrame(frame)` 就没执行，
 * 主循环彻底断掉 —— 玩家看到的就是「卡死」。
 */
function frameBody(now) {
  const dtReal = Math.min(0.1, (now - last) / 1000);
  last = now;
  const g = currentGame();

  /** 距上一个逻辑帧过去的秒数，交给渲染层做亚帧外推 */
  let drawDt = 0;

  if (session?.kind === 'local' && state.started && !state.paused) {
    state.acc += dtReal * state.speed;
    let steps = 0;
    while (state.acc >= DT && steps < 15) {
      g.tick();
      state.acc -= DT;
      steps += 1;
    }
    if (steps >= 15) state.acc = 0;
    drawDt = state.acc;
  } else if (session?.kind === 'remote') {
    // 服务器权威：本地绝不 tick，只按「距上一份快照多久」做外推
    drawDt = Math.min(0.3, (now - session.snapAt) / 1000);
    if (pendingSelectSlot >= 0) {
      const t = g.towerAtSlot(pendingSelectSlot);
      if (t) {
        sel.slot = -1;
        sel.towerId = t.id;
        pendingSelectSlot = -1;
      }
    }
  }

  for (const e of g.events) {
    if (e.t === 'settle') hud.showSettle(e);
    else if (e.t === 'synergy' && (e.pid ?? 0) === g.viewPid) {
      hud.showNotice(`羁绊「${TAGS[e.tag].name}」第 ${e.tier} 档：${e.desc}`);
    } else if (e.t === 'gift') {
      if (e.to === g.viewPid) {
        const c = CARD_BY_ID[e.id];
        hud.showNotice(`收到队友赠送的卡牌：${c ? c.name : e.id}`);
      }
    }
  }
  sfx.consume(g.events, g);
  renderer.consume(g.events, g);
  g.events.length = 0;

  // 终局发星尘：放在 hud.refresh() 之前，这样终局浮层第一帧就能显示「本局星尘」
  awardStardust(g);

  // 技能坞只在真的有对局时出现（菜单 / 大厅 / 观战里都没有可点的技能）
  hud.setDock(!!session && state.started);

  renderer.view.hoverSlot = hoverSlot;
  renderer.view.selectedSlot = sel.slot;
  renderer.view.selectedTowerId = sel.towerId;
  renderer.draw(g, drawDt, now / 1000);
  syncZoomBadge();
  // 给自动化测试留一个**只读**的相机镜像（`s,ox,oy`，设备像素）。
  // 它是纯表现数据、没有任何可写状态，e2e 靠它把逻辑坐标换算成屏幕坐标；
  // 不这么做的话，测试里就得自己再实现一遍缩放 / 平移的数学，而那正是最容易漂的部分。
  {
    const xf = renderer.xf;
    const sig = `${xf.s.toFixed(3)},${xf.ox.toFixed(1)},${xf.oy.toFixed(1)}`;
    if (canvas.dataset.cam !== sig) canvas.dataset.cam = sig;
  }

  hud.setSelection(sel);
  hud.refresh();
  syncAnchors(g, drawDt);

  /**
   * 只在**这一帧完整跑完**之后才计数：e2e 用它判定「画面有没有卡死」
   * （渲染抛异常时这个数会停住）。纯只读的测试镜像，和 `dataset.cam` 同一个性质。
   */
  canvas.dataset.frames = String((Number(canvas.dataset.frames) || 0) + 1);
}

/** 渲染异常计数（只在控制台报前 3 次，之后只累加），暴露在 `canvas.dataset.frameErrors` */
let frameErrors = 0;
function reportFrameError(err) {
  frameErrors += 1;
  canvas.dataset.frameErrors = String(frameErrors);
  if (frameErrors <= 3) console.error(`[frame] 第 ${frameErrors} 次渲染异常，已跳过这一帧保持循环：`, err);
}

function frame(now) {
  try {
    frameBody(now);
  } catch (err) {
    // 一帧画崩不该让整个游戏停摆：记下来、跳过这一帧、继续下一帧。
    // 注意仍然走 console.error —— e2e 的「控制台无 error」会因此失败，这是故意的：
    // 玩家不该被卡死，但开发时必须知道这里崩过。
    reportFrameError(err);
  } finally {
    requestAnimationFrame(frame);
  }
}

requestAnimationFrame(frame);
