// 房间：服务器权威的一局联机游戏。
//
// 职责：
//   · 管理座位（玩家）与观战者
//   · 跑 Game 的 20 tick/s 逻辑循环
//   · 把客户端指令校验后转成 Game 的方法调用（**pid 由服务器填**）
//   · 定期广播快照
//   · 断线 / 重连（凭 token）
//
// 防作弊底线（设计文档 §11.2）：
//   1. 客户端只能发 COMMANDS 白名单里的指令，参数个数与类型都要过校验；
//   2. 发起者 pid 永远是座位号，消息里带什么 pid 字段都不作数；
//   3. 所有合法性判断（金币、塔位、阶段、归属）都在 Game 的指令方法里，服务器原样复用。

import { randomBytes } from 'node:crypto';
import { Game } from '../src/sim/game.js';
import { DT, HERO_ORDER } from '../src/sim/config.js';
import { COOP_MAP_ORDER } from '../src/sim/map.js';
import {
  PROTOCOL_VERSION,
  SNAPSHOT_EVERY,
  validateCommand,
  buildSnapshot,
} from '../src/net/protocol.js';

const LOOP_MS = 25; // 调度粒度；实际推进按 DT 累加，掉帧不会让逻辑变慢或变快
const MAX_STEPS_PER_LOOP = 8;

function makeToken() {
  return randomBytes(16).toString('hex');
}

export class Room {
  /**
   * @param {string} id 房间号
   * @param {{mode?: string, speed?: number, onEmpty?: () => void}} opts
   *   speed 逻辑时间倍率（默认 1 = 实时）。只影响墙上时钟节奏，**每个 tick 仍然是 DT**，
   *   所以不影响确定性——调试、压测、自动化测试用它快进。
   */
  constructor(id, opts = {}) {
    this.id = id;
    this.mode = opts.mode || 'standard';
    /**
     * 联机地图（0.31.0）：所有人共用一张图。
     * 4 张单机手工图 + 3 张多人专用大图（coop2/3/4，多路同时来怪）。
     */
    this.map = 'standard';
    this.speed = Number(opts.speed) > 0 ? Number(opts.speed) : 1;
    this.onEmpty = opts.onEmpty || (() => {});
    /** @type {{pid:number,name:string,token:string,conn:any,online:boolean}[]} */
    this.seats = [];
    /** @type {Set<any>} */
    this.spectators = new Set();
    this.game = null;
    this.started = false;
    this.ended = false;
    this.timer = null;
    this.acc = 0;
    this.lastAt = 0;
    /** 上次广播之后攒下的一次性事件 */
    this.pendingEvents = [];
    this.createdAt = Date.now();
  }

  // ───────────────────────── 座位管理 ─────────────────────────

  /**
   * 加入房间。
   * @returns {{role:'player', seat:object}|{role:'spectator'}|{error:string}}
   */
  join(conn, name, token) {
    // 重连：token 对得上某个座位就接管它
    if (token) {
      const seat = this.seats.find((s) => s.token === token);
      if (seat) {
        this.detach(seat);
        seat.conn = conn;
        seat.online = true;
        if (this.game && this.started && !this.ended) this.game.setOnline(seat.pid, true);
        return { role: 'player', seat, rejoin: true };
      }
    }
    if (this.started) return { error: '对局已经开始，不能中途加入（可以观战）' };
    const seat = {
      pid: this.seats.length,
      name: String(name || `玩家 ${this.seats.length + 1}`).slice(0, 16),
      token: makeToken(),
      conn,
      online: true,
      /** 这名玩家选的英雄（HEROES 的 key）。开局前可改，开局后锁定。 */
      hero: 'pyro',
    };
    this.seats.push(seat);
    return { role: 'player', seat };
  }

  spectate(conn) {
    this.spectators.add(conn);
  }

  /** 把连接从座位 / 观战席上摘下来 */
  detach(seat) {
    if (seat.conn) {
      seat.conn = null;
      seat.online = false;
      if (this.game && this.started && !this.ended) this.game.setOnline(seat.pid, false);
    }
  }

  removeConn(conn) {
    for (const seat of this.seats) {
      if (seat.conn === conn) this.detach(seat);
    }
    this.spectators.delete(conn);
    this.checkEmpty();
  }

  checkEmpty() {
    const anySeat = this.seats.some((s) => s.conn);
    if (!anySeat && this.spectators.size === 0) {
      this.stop();
      this.onEmpty();
    }
  }

  lobbyInfo() {
    return {
      t: 'lobby',
      room: this.id,
      mode: this.mode,
  /** 房间里选的地图（0.31.0；0.50.1 起 10 张） */
      map: this.map,
      started: this.started,
      ended: this.ended,
      seats: this.seats.map((s) => ({ pid: s.pid, name: s.name, online: s.online, hero: s.hero })),
      spectators: this.spectators.size,
    };
  }

  // ───────────────────────── 对局生命周期 ─────────────────────────

  start() {
    if (this.started && !this.ended) return { ok: false, reason: '对局已在进行' };
    if (!this.seats.length) return { ok: false, reason: '房间里没有玩家' };

    this.stop();
    this.ended = false;
    this.started = true;
    this.pendingEvents = [];
    this.game = new Game({
      seed: (randomBytes(4).readUInt32BE(0) & 0x7fffffff) | 0,
      mode: this.mode,
      players: this.seats.map((s) => s.name),
      heroes: this.seats.map((s) => s.hero),
      map: this.map,
    });
    for (const s of this.seats) {
      s.online = !!s.conn;
      this.game.setOnline(s.pid, s.online);
    }

    const init = {
      t: 'init',
      protocol: PROTOCOL_VERSION,
      room: this.id,
      mode: this.mode,
      /** 这一局的地图（0.31.0）：客户端建副本时必须用同一张，否则塔位 id / 路数全对不上 */
      map: this.game.mapId,
      players: this.seats.length,
      seed: this.game.seed,
      /** 每名玩家的英雄（客户端建副本时要用它决定造型与技能） */
      heroes: this.game.heroIds,
    };
    for (const s of this.seats) {
      if (s.conn) s.conn.send(JSON.stringify({ ...init, you: s.pid, token: s.token }));
    }
    for (const c of this.spectators) {
      c.send(JSON.stringify({ ...init, you: -1 }));
    }
    this.broadcastLobby();
    // 先发一份初始快照，客户端不用等第一个广播周期
    this.broadcastSnapshot();
    this.startLoop();
    return { ok: true };
  }

  /** 结束后再来一局：同一批座位换新种子重开 */
  restart() {
    if (!this.ended) return { ok: false, reason: '对局还没结束' };
    return this.start();
  }

  startLoop() {
    if (this.timer) return;
    this.lastAt = Date.now();
    this.acc = 0;
    this.timer = setInterval(() => this.loop(), LOOP_MS);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  loop() {
    const now = Date.now();
    let dt = (now - this.lastAt) / 1000;
    this.lastAt = now;
    // 进程被挂起 / 卡顿后不要一口气补几百帧
    if (dt > 0.5) dt = 0.5;
    this.acc += dt * this.speed;
    let steps = 0;
    while (this.acc >= DT && steps < MAX_STEPS_PER_LOOP) {
      this.tickOnce();
      this.acc -= DT;
      steps += 1;
      if (this.ended) break;
    }
    if (steps >= MAX_STEPS_PER_LOOP) this.acc = 0;
  }

  tickOnce() {
    if (!this.game || this.ended) return;
    this.game.tick();
    if (this.game.events.length) {
      for (const e of this.game.events) this.pendingEvents.push(e);
      this.game.events.length = 0;
    }
    if (this.game.tickCount % SNAPSHOT_EVERY === 0) this.broadcastSnapshot();
    if (this.game.phase === 'victory' || this.game.phase === 'defeat') this.finish();
  }

  finish() {
    this.ended = true;
    this.stop();
    this.broadcastSnapshot();
    this.broadcast({
      t: 'end',
      result: this.game.result,
      wave: this.game.wave,
      contribution: this.game.contribution(),
    });
  }

  // ───────────────────────── 指令 ─────────────────────────

  /**
   * 选英雄。**不是 Game 指令**（英雄在开局前就定死了，对局中不能改），
   * 所以它只改座位状态并广播大厅，不进 COMMANDS 白名单。
   * @returns {{ok:boolean, reason?:string}}
   */
  pickHero(seat, hero) {
    if (!seat) return { ok: false, reason: '还没有加入房间' };
    if (this.started && !this.ended) return { ok: false, reason: '对局已经开始，不能换英雄' };
    if (!HERO_ORDER.includes(hero)) return { ok: false, reason: '未知的英雄' };
    seat.hero = hero;
    this.broadcastLobby();
    return { ok: true };
  }

  /**
   * 选地图（0.31.0）。开局前谁都能改，和选英雄同一套规则。
   * 只在 `COOP_MAP_ORDER` 里选（0.50.1 起）：7 张单路图（含 3 张规则图）+ 3 张多路大图。
   */
  pickMap(seat, map) {
    if (!seat) return { ok: false, reason: '还没有加入房间' };
    if (this.started && !this.ended) return { ok: false, reason: '对局已经开始，不能换地图' };
    if (!COOP_MAP_ORDER.includes(map)) return { ok: false, reason: '未知的地图' };
    this.map = map;
    this.broadcastLobby();
    return { ok: true };
  }

  /**
   * 处理一条客户端指令。
   * @param {object} seat 发起者的座位
   * @param {{id?: number, name: string, args: any[]}} msg
   */
  handleCommand(seat, msg) {
    const ack = (r) => {
      if (seat.conn) {
        seat.conn.send(JSON.stringify({ t: 'ack', id: msg.id ?? null, ok: r.ok, reason: r.reason || '' }));
      }
    };
    if (!this.started || !this.game) return ack({ ok: false, reason: '对局尚未开始' });
    if (this.ended) return ack({ ok: false, reason: '对局已结束' });

    const bad = validateCommand(msg.name, msg.args);
    if (bad) return ack({ ok: false, reason: bad });

    const fn = this.game[msg.name];
    if (typeof fn !== 'function') return ack({ ok: false, reason: `未知指令：${msg.name}` });

    let r;
    try {
      // 关键：pid 由服务器填，客户端传什么都不作数
      r = fn.call(this.game, ...msg.args, seat.pid);
    } catch (e) {
      console.error(`[room ${this.id}] 指令 ${msg.name} 抛错：`, e);
      return ack({ ok: false, reason: '服务器内部错误' });
    }
    ack(r || { ok: true });
  }

  // ───────────────────────── 广播 ─────────────────────────

  broadcast(obj) {
    const text = JSON.stringify(obj);
    for (const s of this.seats) if (s.conn) s.conn.send(text);
    for (const c of this.spectators) c.send(text);
  }

  broadcastLobby() {
    this.broadcast(this.lobbyInfo());
  }

  broadcastSnapshot() {
    if (!this.game) return;
    const snap = buildSnapshot(this.game, this.pendingEvents);
    this.pendingEvents = [];
    this.broadcast(snap);
  }

  /** 房间是否还有人（给服务器清理空房间用） */
  get alive() {
    return this.seats.some((s) => s.conn) || this.spectators.size > 0;
  }
}
