// 联机集成测试：不启动浏览器，用 Node 内置 WebSocket 客户端连真实服务器。
//
// 用法：node tools/nettest.mjs
//
// 它自己起一个服务器进程（TD_SPEED 快进），跑完关掉。覆盖：
//   房间 / 座位 / 观战 → 指令白名单与参数校验 → 服务器权威（pid 不可伪造）
//   → 分路建塔限制 → 选卡同步与赠卡 → 断线重连 → 快照灌进客户端副本
//
// 这是第四道验证关（前三个见 docs/HANDOFF.md §3.0）：
//   selftest 拦逻辑错，balance 拦数值崩，e2e 拦浏览器接线，nettest 拦联机协议与防作弊。

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

import { Game } from '../src/sim/game.js';
import { COOP, SHOP_ITEMS } from '../src/sim/config.js';
import { CARD_BY_ID } from '../src/sim/cards.js';
import { applySnapshot, PROTOCOL_VERSION, COMMANDS } from '../src/net/protocol.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PORT = 5199;
/**
 * 逻辑时间倍率。用 6 而不是 12：备战阶段固定 25 逻辑秒，×12 时只有 2.1 秒墙上时间，
 * 而「商店」那段要做 4 次 WS 往返 + 等快照，机器一忙就会掉出备战窗口，
 * 测试会偶发失败（0.9.0 实测撞到过一次）。×6 给到 4.2 秒，仍然够快。
 */
const SPEED = 6;
const BASE = `http://127.0.0.1:${PORT}`;
const WS = `ws://127.0.0.1:${PORT}/ws`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
function section(t) {
  console.log(`\n${t}`);
}

/** 极简测试客户端：收发的所有消息都留在 msgs 里，方便断言 */
class Client {
  constructor(tag) {
    this.tag = tag;
    this.msgs = [];
    this.nextId = 1;
    this.acks = new Map();
  }

  async connect() {
    this.ws = new WebSocket(WS);
    await new Promise((res, rej) => {
      this.ws.addEventListener('open', res);
      this.ws.addEventListener('error', rej);
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      this.msgs.push(msg);
      if (msg.t === 'ack' && this.acks.has(msg.id)) {
        this.acks.get(msg.id)(msg);
        this.acks.delete(msg.id);
      }
      if (msg.t === 'snap' && this.onSnap) this.onSnap(msg);
    });
    return this;
  }

  send(obj) {
    this.ws.send(JSON.stringify(obj));
  }

  /** 发指令并等回执 */
  cmd(name, args) {
    const id = this.nextId++;
    return new Promise((res) => {
      this.acks.set(id, res);
      this.send({ t: 'cmd', id, name, args });
      setTimeout(() => {
        if (this.acks.has(id)) {
          this.acks.delete(id);
          res({ ok: false, reason: '（超时没收到回执）' });
        }
      }, 4000);
    });
  }

  /** 等一条满足条件的消息（已经收到过也算） */
  async waitFor(pred, timeout = 8000, label = '') {
    return this._wait(pred, 0, timeout, label);
  }

  /** 只等**调用之后**新到的消息（避免匹配到开局时的旧快照） */
  async waitNew(pred, timeout = 8000, label = '') {
    return this._wait(pred, this.msgs.length, timeout, label);
  }

  async _wait(pred, from, timeout, label) {
    const t0 = Date.now();
    for (;;) {
      for (let i = from; i < this.msgs.length; i++) {
        if (pred(this.msgs[i])) return this.msgs[i];
      }
      if (Date.now() - t0 > timeout) throw new Error(`[${this.tag}] 等不到消息：${label}`);
      await sleep(30);
    }
  }

  last(type) {
    for (let i = this.msgs.length - 1; i >= 0; i--) if (this.msgs[i].t === type) return this.msgs[i];
    return null;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* 忽略 */
    }
  }
}

async function bootServer() {
  const proc = spawn(process.execPath, ['server/server.mjs', String(PORT)], {
    cwd: ROOT,
    env: { ...process.env, TD_SPEED: String(SPEED) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let err = '';
  proc.stderr.on('data', (d) => (err += d));
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(`${BASE}/healthz`);
      if (r.ok) return proc;
    } catch {
      /* 还没起来 */
    }
    await sleep(100);
  }
  proc.kill();
  throw new Error(`服务器没起来：${err}`);
}

async function main() {
  const proc = await bootServer();
  try {
    // ───────────────────────── 房间与座位 ─────────────────────────
    section('房间与座位');
    const a = await new Client('A').connect();
    a.send({ t: 'hello', name: '甲' });
    const wa = await a.waitFor((m) => m.t === 'welcome', 4000, 'welcome');
    ok('协议版本一致', wa.protocol === PROTOCOL_VERSION);
    ok('第一个加入的人是 0 号座位', wa.pid === 0 && wa.role === 'player');
    ok('服务器发了重连 token', typeof wa.token === 'string' && wa.token.length >= 16);
    const roomId = wa.room;
    ok('房间号是 4 位', /^[A-Z0-9]{4}$/.test(roomId), roomId);

    const b = await new Client('B').connect();
    b.send({ t: 'hello', name: '乙', room: roomId });
    const wb = await b.waitFor((m) => m.t === 'welcome', 4000, 'welcome');
    ok('第二个人是 1 号座位', wb.pid === 1);
    ok('两人在同一个房间', wb.room === roomId);

    const lobby = await a.waitFor((m) => m.t === 'lobby' && m.seats.length === 2, 4000, 'lobby');
    ok('大厅广播列出两个座位', lobby.seats.map((s) => s.name).join() === '甲,乙');
    ok('大厅显示未开始', lobby.started === false);

    const roomsApi = await (await fetch(`${BASE}/api/rooms`)).json();
    ok('房间列表 API 能看到房间', roomsApi.rooms.some((r) => r.id === roomId && r.players === 2));

    // ───────────────────────── 英雄选择（0.11.0） ─────────────────────────
    section('房间里的英雄选择');
    ok('新座位默认是烈焰术士', lobby.seats.every((s) => s.hero === 'pyro'), JSON.stringify(lobby.seats));
    b.send({ t: 'hero', hero: 'ranger' });
    const lobby2 = await a.waitNew((m) => m.t === 'lobby' && m.seats.some((s) => s.hero === 'ranger'), 4000, 'lobby hero');
    ok('选英雄会广播给整个房间', lobby2.seats.find((s) => s.pid === 1).hero === 'ranger', JSON.stringify(lobby2.seats));
    b.send({ t: 'hero', hero: '不存在的英雄' });
    const heroErr = await b.waitFor((m) => m.t === 'error' && m.reason.includes('英雄'), 4000, 'bad hero');
    ok('未知英雄被服务器拒绝', !!heroErr && heroErr.reason.includes('英雄'), JSON.stringify(heroErr));

    // ───────────────────────── 房间选地图（0.31.0） ─────────────────────────
    section('房间选地图');
    ok('房间默认地图是标准单路', lobby.map === 'standard', String(lobby.map));
    b.send({ t: 'map', map: 'coop2' });
    const lobbyMap = await a.waitNew((m) => m.t === 'lobby' && m.map === 'coop2', 4000, 'lobby map');
    ok('选地图会广播给整个房间', lobbyMap.map === 'coop2', JSON.stringify(lobbyMap.map));
    b.send({ t: 'map', map: '不存在的地图' });
    const mapErr = await b.waitFor((m) => m.t === 'error' && m.reason.includes('地图'), 4000, 'bad map');
    ok('未知地图被服务器拒绝', !!mapErr && mapErr.reason.includes('地图'), JSON.stringify(mapErr));

    // ───────────────────────── 开局与快照 ─────────────────────────
    section('开局与快照');
    a.send({ t: 'start' });
    const initA = await a.waitFor((m) => m.t === 'init', 4000, 'init');
    const initB = await b.waitFor((m) => m.t === 'init', 4000, 'init');
    ok('双方都收到 init 且座位号正确', initA.you === 0 && initB.you === 1);
    ok('init 带玩家数与种子', initA.players === 2 && Number.isInteger(initA.seed));
    ok('init 带每个人的英雄', initA.heroes[0] === 'pyro' && initA.heroes[1] === 'ranger', JSON.stringify(initA.heroes));
    ok('init 带上房间选的地图', initA.map === 'coop2' && initB.map === 'coop2', JSON.stringify([initA.map, initB.map]));

    // 客户端按 init 建一份**副本** Game，之后只灌快照，从不 tick
    const mkReplica = (init) => {
      const g = new Game({ seed: init.seed, mode: init.mode, players: init.players, map: init.map });
      g.viewPid = init.you;
      return g;
    };
    const ra = mkReplica(initA);
    const rb = mkReplica(initB);
    a.onSnap = (s) => applySnapshot(ra, s);
    b.onSnap = (s) => applySnapshot(rb, s);

    await a.waitFor((m) => m.t === 'snap', 4000, 'snap');
    await sleep(200);
    ok('副本地图是 2 路（合流图，每路 13 塔位）', ra.map.lanes.length === 2 && ra.map.slots.length === 26, `${ra.map.lanes.length} 路 / ${ra.map.slots.length} 塔位`);
    ok('副本按 init 建出各自的英雄', ra.heroDef(0).name === '烈焰术士' && rb.heroDef(1).name === '游侠', `${ra.heroDef(0).name} / ${rb.heroDef(1).name}`);
    ok('副本阶段与服务器一致', ra.phase === 'prep' && rb.phase === 'prep');
    ok('副本视角指向自己', ra.hero === ra.players[0].hero && rb.hero === rb.players[1].hero);
    ok('共享金币池两人一致', ra.gold === rb.gold && ra.gold === 600, `gold=${ra.gold}`);

    // ───────────────────────── 指令校验与防作弊 ─────────────────────────
    section('指令校验与服务器权威');
    const bad1 = await a.cmd('setOnline', [0, true]);
    ok('白名单外的指令被拒', bad1.ok === false, JSON.stringify(bad1));
    const bad2 = await a.cmd('build', [0]);
    ok('参数个数不对被拒', bad2.ok === false, JSON.stringify(bad2));
    const bad3 = await a.cmd('build', ['abc', {}]);
    ok('参数类型非法被拒', bad3.ok === false, JSON.stringify(bad3));
    const bad4 = await a.cmd('__proto__', []);
    ok('原型链上的名字不能当指令', bad4.ok === false, JSON.stringify(bad4));
    const bad5 = await a.cmd('reset', []);
    ok('服务器专用方法不在白名单', bad5.ok === false, JSON.stringify(bad5));
    const bad6 = await a.cmd('buyShopItem', []);
    ok('新指令 buyShopItem 也要过参数个数校验', bad6.ok === false, JSON.stringify(bad6));

    // 0.31.0：塔位全队共享 —— 谁都能在任何空塔位建塔（先到先得），不再有「自己那一路」
    const lane1Slot = ra.map.lanes[1].slots[0].id;
    const cross = await a.cmd('build', [lane1Slot, 'arrow']);
    ok('塔位共享：0 号也能建到 1 号那一路的塔位', cross.ok === true, JSON.stringify(cross));

    const mine = await a.cmd('build', [0, 'arrow']);
    ok('建塔成功', mine.ok === true, JSON.stringify(mine));
    const occupied = await b.cmd('build', [lane1Slot, 'arrow']);
    ok('同一个塔位不能重复建（先到先得）', occupied.ok === false && occupied.reason.includes('占用'), JSON.stringify(occupied));
    const theirs = await b.cmd('build', [ra.map.lanes[1].slots[1].id, 'arrow']);
    ok('队友在别的空位建塔成功', theirs.ok === true, JSON.stringify(theirs));

    // 伪造 pid：消息里带 pid 字段不起作用，塔仍然记在发送者名下
    const fakeId = b.nextId++;
    b.send({ t: 'cmd', id: fakeId, name: 'build', args: [ra.map.lanes[1].slots[2].id, 'arrow'], pid: 0 });
    await b.waitFor((m) => m.t === 'ack' && m.id === fakeId, 4000, 'fake ack');

    const poor = await a.cmd('upgrade', [999]);
    ok('操作不存在的塔被拒', poor.ok === false);
    const otherTower = rb.towers.find((t) => t.owner === 0);
    if (otherTower) {
      const steal = await b.cmd('sell', [otherTower.id]);
      ok('不能卖别人的塔', steal.ok === false, JSON.stringify(steal));
    } else {
      ok('不能卖别人的塔（前置：快照里应有 0 号的塔）', false, '没找到 0 号的塔');
    }

    await sleep(300);
    ok('快照里塔的归属正确', ra.towers.length === 4 && ra.towers.filter((t) => t.owner === 1).length === 2, JSON.stringify(ra.towers.map((t) => [t.id, t.owner])));
    ok('副本上的塔属性读的是塔主的 mods', (() => {
      const t = ra.towers.find((x) => x.owner === 1);
      return ra.towerStats(t).dmg === rb.towerStats(t).dmg;
    })());

    // ───────────────────────── 融合（0.33.0，协议 v8） ─────────────────────────
    // 0 号名下现在有两座 Lv1 箭塔（共享地图，位置不挨着也能融），正好一对材料。
    section('融合（同类 / 服务器权威）');
    const myA = rb.towers.find((t) => t.owner === 0 && t.slot === 0);
    const myB = rb.towers.find((t) => t.owner === 0 && t.id !== myA.id);
    const stealFuse = await b.cmd('fuse', [myA.id, myB.id]);
    ok('不能拿别人的塔融合', stealFuse.ok === false && stealFuse.reason.includes('自己的塔'), JSON.stringify(stealFuse));
    const fu = await a.cmd('fuse', [myA.id, myB.id]);
    ok('融合成功', fu.ok === true, JSON.stringify(fu));
    await sleep(300);
    const ft = ra.towers.find((t) => t.id === myA.id);
    ok('快照：结果塔 Lv2 · 融合 1 层', ft && ft.level === 2 && ft.fused === 1, JSON.stringify(ft));
    ok('快照：材料塔消失（塔位腾出来）', ra.towers.length === 3, String(ra.towers.length));
    ok('副本上的 towerTier 也一致（fused 确实进了协议 v8）', ft && ra.towerTier(ft) === 3 && rb.towerTier(ft) === 3);
    ok(
      '快照塔带 branch / recipeSources / recipeVariant 默认值（协议 v17）',
      ft && 'branch' in ft && 'recipeSources' in ft && 'recipeVariant' in ft && ft.branch === null && ft.recipeVariant === null &&
        ra.towers.every((t) => 'branch' in t && 'recipeSources' in t && 'recipeVariant' in t),
      JSON.stringify(ft),
    );

    // ───────────────────────── 拆解（0.45.0，协议 v11） ─────────────────────────
    section('拆解与跨人融合（0.45.0，协议 v11）');
    ok(
      '新指令都进了白名单',
      COMMANDS.dismantle === 1 && COMMANDS.requestFuse === 2 && COMMANDS.respondFuse === 2 &&
        COMMANDS.pickRelic === 1 && COMMANDS.reforge === 2,
      JSON.stringify({ d: COMMANDS.dismantle, rq: COMMANDS.requestFuse, rs: COMMANDS.respondFuse, pr: COMMANDS.pickRelic, rf: COMMANDS.reforge }),
    );
    const badDi = await b.cmd('dismantle', [myA.id]);
    ok('不能拆别人的塔', badDi.ok === false && badDi.reason.includes('只能拆自己的塔'), JSON.stringify(badDi));
    const di = await a.cmd('dismantle', [myA.id]);
    ok('拆解融合塔成功', di.ok === true, JSON.stringify(di));
    await sleep(150);
    const mineAfter = ra.towers.filter((t) => t.owner === 0);
    ok(
      '拆解后变回两座 Lv1 箭塔',
      mineAfter.length === 2 && mineAfter.every((t) => t.type === 'arrow' && t.level === 1 && t.fused === 0),
      JSON.stringify(mineAfter.map((t) => [t.type, t.level, t.fused])),
    );
    const noFused = await a.cmd('dismantle', [mineAfter[0].id]);
    ok('没有融合层的塔拆不了', noFused.ok === false, JSON.stringify(noFused));
    // 协议 v16 起：pickBranch 白名单存在；真实指令会被服务器接收，并因 P3 前不可选被拒
    ok('pickBranch 进了指令白名单（协议 v16+，当前 v17）', COMMANDS.pickBranch === 2);
    const earlyBranch = await a.cmd('pickBranch', [mineAfter[0].id, 'pierce']);
    ok(
      'pickBranch 被服务器接收并按规则拒绝（P3 前不可选）',
      earlyBranch.ok === false && (earlyBranch.reason.includes('P3') || earlyBranch.reason.includes('备战阶段')),
      JSON.stringify(earlyBranch),
    );
    const badBranchArgs = await a.cmd('pickBranch', [mineAfter[0].id]);
    ok('pickBranch 参数个数校验', badBranchArgs.ok === false, JSON.stringify(badBranchArgs));

    // ───────────────────────── 跨人融合（0.45.0，协议 v11） ─────────────────────────
    // 规则：只能配方融合；结果归发起者；被吞的塔 70% 折共享金币；对方拿协锻（商店 9 折）
    const freeSlot = ra.map.slots.find((s) => !ra.towerAtSlot(s.id));
    const iceBuild = await b.cmd('build', [freeSlot.id, 'ice']);
    ok('队友建一座冰塔（配方材料）', iceBuild.ok === true, JSON.stringify(iceBuild));
    await sleep(150);
    const iceT = ra.towers.find((t) => t.type === 'ice');
    ok('快照里出现队友的冰塔', !!iceT && iceT.owner === 1, JSON.stringify(iceT));
    const mineArrow = ra.towers.find((t) => t.owner === 0 && t.type === 'arrow');
    const otherMine = ra.towers.find((t) => t.owner === 0 && t.id !== mineArrow.id);
    const notMineTower = await a.cmd('requestFuse', [iceT.id, mineArrow.id]);
    ok('只能用你自己的塔发起跨人融合', notMineTower.ok === false && notMineTower.reason.includes('自己的塔'), JSON.stringify(notMineTower));
    const ownPair = await a.cmd('requestFuse', [mineArrow.id, otherMine.id]);
    ok('自己的两座塔不走跨人融合', ownPair.ok === false, JSON.stringify(ownPair));
    const req1 = await a.cmd('requestFuse', [mineArrow.id, iceT.id]);
    ok('发起跨人融合请求', req1.ok === true, JSON.stringify(req1));
    await sleep(150);
    ok('请求进了快照', ra.fuseReq.length === 1 && ra.fuseReq[0].to === 1, JSON.stringify(ra.fuseReq));
    const reqId1 = ra.fuseReq[0].id;
    const boolReply = await b.cmd('respondFuse', [reqId1, true]);
    ok('布尔参数被协议拒绝（UI 必须传 0 / 1）', boolReply.ok === false && boolReply.reason.includes('参数类型'), JSON.stringify(boolReply));
    const selfReply = await a.cmd('respondFuse', [reqId1, 1]);
    ok('发起者不能自己同意', selfReply.ok === false, JSON.stringify(selfReply));
    const goldBeforeReject = ra.gold;
    const rej = await b.cmd('respondFuse', [reqId1, 0]);
    ok('对方可以拒绝', rej.ok === true, JSON.stringify(rej));
    await sleep(150);
    ok(
      '拒绝后请求消失、两座塔都还在',
      ra.fuseReq.length === 0 &&
        ra.towers.some((t) => t.id === iceT.id) &&
        ra.towers.find((t) => t.id === mineArrow.id).type === 'arrow' &&
        ra.gold === goldBeforeReject,
      JSON.stringify([ra.fuseReq.length, ra.gold]),
    );
    const req2 = await a.cmd('requestFuse', [mineArrow.id, iceT.id]);
    ok('可以再次发起请求', req2.ok === true, JSON.stringify(req2));
    await sleep(150);
    const reqId2 = ra.fuseReq[0] && ra.fuseReq[0].id;
    const goldBeforeFuse = ra.gold;
    const priceBefore = rb.players[1].mods.shop.priceMul;
    const acc = await b.cmd('respondFuse', [reqId2, 1]);
    ok('对方同意后跨人融合生效', acc.ok === true, JSON.stringify(acc));
    await sleep(200);
    const crafted = ra.towers.find((t) => t.id === mineArrow.id);
    ok(
      '结果塔归发起者且是配方塔（霜矢塔）',
      crafted && crafted.type === 'frostarrow' && crafted.owner === 0 && crafted.crafted === true,
      JSON.stringify(crafted),
    );
    ok('被吞的塔消失', !ra.towers.some((t) => t.id === iceT.id));
    ok(
      '被吞的塔 70% 造价进共享金币池',
      ra.gold === goldBeforeFuse + Math.round(iceT.invested * 0.7),
      `${goldBeforeFuse} → ${ra.gold}（invested ${iceT.invested}）`,
    );
    ok(
      '协锻：对方拿到本局商店 9 折',
      Math.abs(rb.players[1].mods.shop.priceMul - priceBefore * 0.9) < 1e-9,
      `${priceBefore} → ${rb.players[1].mods.shop.priceMul}`,
    );

    // ───────────────────────── 遗物 / 重铸指令通路（0.46.0，协议 v12） ─────────────────────────
    section('遗物 / 重铸指令通路（0.46.0，协议 v12）');
    const badPick = await a.cmd('pickRelic', ['twin_pact']);
    ok('没有待选遗物时 pickRelic 被拒', badPick.ok === false && badPick.reason.includes('不在本次选项'), JSON.stringify(badPick));
    const badPickArgs = await a.cmd('pickRelic', []);
    ok('pickRelic 参数个数校验', badPickArgs.ok === false, JSON.stringify(badPickArgs));
    const badRef = await a.cmd('reforge', ['sharp', 'vigor']);
    ok('没有那两张卡时 reforge 被拒', badRef.ok === false && badRef.reason.includes('已拥有'), JSON.stringify(badRef));
    const badRefArgs = await a.cmd('reforge', ['sharp']);
    ok('reforge 参数个数校验', badRefArgs.ok === false, JSON.stringify(badRefArgs));

    // ───────────────────────── 地图规则（0.34.0，协议 v9） ─────────────────────────
    section('地图规则：矿坑开凿走服务器');
    ok('快照带 excavated 字段', Array.isArray(ra.excavated), JSON.stringify(ra.excavated));
    ok('联机地图（coop2）没有规则', (ra.map.rules || []).length === 0, JSON.stringify(ra.map.rules));
    const excNoRule = await a.cmd('excavate', [0]);
    ok('非矿坑图上开凿被拒（指令通路是通的）', excNoRule.ok === false && excNoRule.reason.includes('矿坑'), JSON.stringify(excNoRule));
    const excBadArgs = await a.cmd('excavate', [0, 1]);
    ok('excavate 也要过参数个数校验', excBadArgs.ok === false, JSON.stringify(excBadArgs));

    // 客户端改副本骗不了服务器
    ra.gold = 999999;
    ra.players[0].mods.hero.atkMul = 100;
    await sleep(300);
    ok('篡改副本会被下一份快照覆盖', ra.gold < 999999 && ra.players[0].mods.hero.atkMul === 1, `gold=${ra.gold}`);

    // ───────────────────────── 战斗与分路 ─────────────────────────
    section('战斗、分路与英雄指令');
    const mv = await a.cmd('moveHero', [400, 200]);
    ok('移动英雄成功', mv.ok === true);
    const cast = await a.cmd('cast', 'q');
    ok('没有敌人时放技能被拒', cast.ok === false);
    // 大招（0.14.0）走的是同一条 cast 指令，只是 abilityId 换成 'r'
    const ultNoTarget = await a.cmd('cast', 'r');
    ok('大招也走同一条 cast 指令（没敌人同样被拒）', ultNoTarget.ok === false, JSON.stringify(ultNoTarget));

    // ───────────────────────── 自动施放开关（0.14.0） ─────────────────────────
    section('技能自动施放（协议 v4）');
    const badAuto = await a.cmd('setAutoCast', [true]);
    ok('布尔参数被拒（协议只收 0 / 1）', badAuto.ok === false, JSON.stringify(badAuto));
    const autoOff = await a.cmd('setAutoCast', [0]);
    ok('关掉自动施放', autoOff.ok === true, JSON.stringify(autoOff));
    await a.waitNew((m) => m.t === 'snap' && m.players[0].autoCast === false, 4000, 'autocast off');
    ok('快照同步了 autoCast', ra.players[0].autoCast === false);
    ok('队友的开关不受影响', rb.players[1].autoCast === true, `b=${rb.players[1].autoCast}`);
    const autoOn = await a.cmd('setAutoCast', [1]);
    ok('再打开自动施放', autoOn.ok === true);
    await a.cmd('readyUp', []);
    await sleep(250);
    ok('只有一人就绪不会开战', ra.phase === 'prep');
    await b.cmd('readyUp', []);
    // 两边都要等到自己的战斗快照：服务器是同一条广播发给所有人，
    // 但两个连接的到达时刻不保证一致，只等一边会偶发失败。
    await a.waitNew((m) => m.t === 'snap' && m.phase === 'combat', 6000, 'combat');
    await b.waitNew((m) => m.t === 'snap' && m.phase === 'combat', 6000, 'combat');
    ok('全员就绪后进入战斗', ra.phase === 'combat' && rb.phase === 'combat');

    // 开战第一批怪两路同时出（之后英雄站在自己路上会把怪打掉，所以要趁早看）
    await a.waitNew((m) => m.t === 'snap' && m.monsters.length >= 2, 6000, 'monsters');
    const lanes = new Set(ra.monsters.map((m) => m.lane));
    ok('两路都有怪物', lanes.has(0) && lanes.has(1), JSON.stringify([...lanes]));
    ok('怪物血量按联机倍率放大', ra.monsters.every((m) => m.maxHp > 40 * (ra.coopHpMul - 0.01)), `min=${Math.min(...ra.monsters.map((m) => m.maxHp))}`);
    ok('英雄移动指令已生效', Math.abs(ra.hero.tx - 400) < 1 && Math.abs(ra.hero.ty - 200) < 1);

    // ───────────────────────── 选卡同步与赠卡 ─────────────────────────
    section('选卡同步与赠卡');
    await a.waitNew((m) => m.t === 'snap' && m.phase === 'draft', 30000, 'draft');
    ok('进入选卡阶段', ra.phase === 'draft');
    ok('每人各抽 3 张', ra.players.every((p) => p.draft && p.draft.length === 3));
    const gift = ra.players[0].draft[1];
    const g = await a.cmd('giveCard', [gift, 1]);
    ok('赠卡成功', g.ok === true, JSON.stringify(g));
    await sleep(250);
    ok('赠出的卡进入队友选项', rb.players[1].draft.includes(gift), JSON.stringify(rb.players[1].draft));
    ok('赠卡后仍等队友', ra.phase === 'draft');
    const selfGift = await b.cmd('giveCard', [rb.players[1].draft[0], 1]);
    ok('不能送给自己', selfGift.ok === false);
    // 「不在我选项里的卡」不能写死一个 id：卡池会变，写死的卡可能正好在他选项里
    // （0.12.0 加英雄专属卡后就踩过一次）。从**全部卡牌**里挑一张不在我选项里的
    // ——注意不能用 ra.players[0].draft：A 赠卡后已经算选完，draft 是 null。
    const myDraft = rb.players[1].draft;
    const notInMine = Object.keys(CARD_BY_ID).find((cid) => !myDraft.includes(cid)) || 'nonexistent';
    const notMine = await b.cmd('pickCard', [notInMine]);
    ok('不能选不在自己选项里的卡', notMine.ok === false, JSON.stringify(notMine));
    const pick = await b.cmd('pickCard', [rb.players[1].draft[0]]);
    ok('队友选卡成功', pick.ok === true, JSON.stringify(pick));
    await a.waitNew((m) => m.t === 'snap' && m.phase === 'prep', 6000, 'prep');
    ok('双方都完成后进入下一波', ra.phase === 'prep' && ra.wave === 2);

    // ───────────────────────── 商店（0.9.0） ─────────────────────────
    section('商店同步');
    await a.waitNew((m) => m.t === 'snap' && m.phase === 'prep' && m.wave === 2, 6000, 'prep2');
    await sleep(120);
    ok('快照里有全队共享的货架', !!ra.shop && Array.isArray(ra.shop.items) && ra.shop.wave === 2, JSON.stringify(ra.shop));
    ok('货架每件都带库存', ra.shop.items.every((o) => typeof o.stock === 'number'));
    // 优先挑「不给金币」的商品，这样「金币减少」才是确定断言（秘卷可能抽到金库，反而加钱）
    // 0.46.0：还要**买得起** —— 遗物匣 600 金进了货架，不能盲选第一件
    let idx = ra.shop.items.findIndex(
      (o) => o.stock > 0 && !o.id.startsWith('scroll') && o.id !== 'relic_box' && ra.gold >= (SHOP_ITEMS[o.id]?.price || 0),
    );
    const isScroll = idx < 0;
    if (isScroll) idx = ra.shop.items.findIndex((o) => o.stock > 0 && ra.gold >= (SHOP_ITEMS[o.id]?.price || 0));
    const goldBefore = ra.gold;
    const buy = await a.cmd('buyShopItem', [idx]);
    ok('可以买商店商品', buy.ok === true, JSON.stringify(buy));
    await a.waitNew((m) => m.t === 'snap' && m.shop && m.shop.items[idx] && m.shop.items[idx].stock === 0, 4000, 'stock0');
    ok('买完后库存同步到客户端', ra.shop.items[idx].stock === 0);
    // 秘卷可能抽到「金库」这类立即加钱的资源卡，所以不能断言「金币一定减少」；
    // 但「金币变了 / 拿到卡了」必然成立（写成一个断言，避免门禁项数随货架内容浮动）。
    ok(
      '购买真的落到了权威状态上（金币或卡牌变化）',
      ra.gold !== goldBefore || ra.players[0].stats.cardsPicked > 0,
      `gold ${goldBefore} → ${ra.gold}，卡牌 ${ra.players[0].stats.cardsPicked}`,
    );
    ok('买家的每局限购计数同步到客户端', Object.keys(ra.players[0].shopBought || {}).length >= 1);
    const dup = await b.cmd('buyShopItem', [idx]);
    ok('队友买不到已售罄的商品', dup.ok === false, JSON.stringify(dup));

    // ───────────────────────── 断线重连 ─────────────────────────
    section('断线重连与观战');
    b.close();
    await a.waitNew((m) => m.t === 'snap' && m.players[1].online === false, 6000, 'offline');
    ok('队友掉线后快照标记离线', ra.players[1].online === false);

    const b2 = await new Client('B2').connect();
    b2.send({ t: 'hello', name: '乙', room: roomId, token: wb.token });
    const wb2 = await b2.waitFor((m) => m.t === 'welcome', 4000, 'welcome');
    ok('凭 token 重连成功', wb2.rejoin === true && wb2.pid === 1);
    const initB2 = await b2.waitFor((m) => m.t === 'init', 4000, 'init');
    const rb2 = mkReplica(initB2);
    b2.onSnap = (s) => applySnapshot(rb2, s);
    await b2.waitFor((m) => m.t === 'snap', 4000, 'snap');
    await sleep(200);
    ok('重连后拿到全量状态', rb2.players[1].online === true && rb2.wave === ra.wave);
    ok('重连后仍是同一个人（卡牌没丢）', JSON.stringify(rb2.players[1].owned) === JSON.stringify(ra.players[1].owned));

    const wrongToken = await new Client('X').connect();
    wrongToken.send({ t: 'hello', name: '冒名', room: roomId, token: 'deadbeef' });
    const wx = await wrongToken.waitFor((m) => m.t === 'welcome' || m.t === 'error', 4000, 'wrong token');
    ok('token 不对不能顶替座位', wx.t === 'error' && wx.reason.includes('已经开始'), JSON.stringify(wx));
    wrongToken.close();

    const spec = await new Client('S').connect();
    spec.send({ t: 'hello', spectate: true, room: roomId });
    const ws = await spec.waitFor((m) => m.t === 'welcome', 4000, 'spectate welcome');
    ok('可以观战', ws.role === 'spectator');
    await spec.waitFor((m) => m.t === 'snap', 4000, 'spectate snap');
    spec.send({ t: 'cmd', id: 99, name: 'build', args: [0, 'arrow'] });
    const specErr = await spec.waitFor((m) => m.t === 'error', 4000, 'spectate cmd');
    ok('观战者不能发指令', specErr.reason.includes('还没有加入房间'), JSON.stringify(specErr));
    spec.close();

    a.close();
    b2.close();
  } finally {
    proc.kill();
    await sleep(200);
  }

  console.log(`\n通过 ${pass} 项，失败 ${fails.length} 项`);
  if (fails.length) {
    console.log(`失败项：${fails.join('、')}\n`);
    process.exit(1);
  }
  console.log('联机集成测试全部通过\n');
}

main().catch((e) => {
  console.error('\n联机测试出错：', e.message);
  process.exit(1);
});
