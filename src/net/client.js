// 浏览器端联机客户端：WebSocket + 自动重连 + 指令回执。
//
// 它只负责「收发消息」，不碰游戏逻辑：
//   · 发：hello / cmd / start / restart
//   · 收：welcome / lobby / init / snap / ack / end / error
// 快照怎么灌进副本 Game 由 main.js 决定（applySnapshot），这样联机与单机共用同一套渲染和界面。

const RETRY_MS = [500, 1000, 2000, 4000, 8000];

/** 默认的 WebSocket 地址：与页面同源（联机服务器同时伺服静态文件） */
export function defaultWsUrl() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/ws`;
}

export class NetClient {
  /**
   * @param {{
   *   url: string, name?: string, room?: string, token?: string, spectate?: boolean,
   *   onWelcome?: (m:any)=>void, onLobby?: (m:any)=>void, onInit?: (m:any)=>void,
   *   onSnap?: (m:any)=>void, onEnd?: (m:any)=>void, onError?: (reason:string)=>void,
   *   onStatus?: (status:'connecting'|'open'|'reconnecting'|'closed')=>void,
   * }} opts
   */
  constructor(opts) {
    this.opts = opts;
    this.ws = null;
    this.nextId = 1;
    /** @type {Map<number, (r:any)=>void>} */
    this.pending = new Map();
    this.userClosed = false;
    this.retryCount = 0;
    /** 最近一次 hello 的参数，重连时原样重发 */
    this.hello = {
      t: 'hello',
      name: opts.name || '',
      room: opts.room || undefined,
      token: opts.token || undefined,
      spectate: opts.spectate || undefined,
    };
  }

  connect() {
    this.userClosed = false;
    this._status('connecting');
    let ws;
    try {
      ws = new WebSocket(this.opts.url);
    } catch (e) {
      this._error(`无法连接服务器：${e.message}`);
      return;
    }
    this.ws = ws;

    ws.addEventListener('open', () => {
      this.retryCount = 0;
      this._status('open');
      this.send(this.hello);
    });

    ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      this._dispatch(msg);
    });

    ws.addEventListener('close', () => {
      // 指令回执全部按失败处理，免得调用方一直等
      for (const [, res] of this.pending) res({ ok: false, reason: '连接断开' });
      this.pending.clear();
      if (this.userClosed) {
        this._status('closed');
        return;
      }
      this._status('reconnecting');
      const wait = RETRY_MS[Math.min(this.retryCount, RETRY_MS.length - 1)];
      this.retryCount += 1;
      setTimeout(() => {
        if (!this.userClosed) this.connect();
      }, wait);
    });

    ws.addEventListener('error', () => {
      /* close 事件会接手 */
    });
  }

  _dispatch(msg) {
    switch (msg.t) {
      case 'welcome':
        // 服务器可能更新 token（重连后座位不变，token 也不变，但以服务器为准）
        if (msg.token) this.hello.token = msg.token;
        if (msg.room) this.hello.room = msg.room;
        this.opts.onWelcome?.(msg);
        break;
      case 'lobby':
        this.opts.onLobby?.(msg);
        break;
      case 'init':
        this.opts.onInit?.(msg);
        break;
      case 'snap':
        this.opts.onSnap?.(msg);
        break;
      case 'ack': {
        const res = this.pending.get(msg.id);
        if (res) {
          this.pending.delete(msg.id);
          res({ ok: !!msg.ok, reason: msg.reason || '' });
        }
        break;
      }
      case 'end':
        this.opts.onEnd?.(msg);
        break;
      case 'error':
        this._error(msg.reason || '服务器报错');
        break;
      default:
        break;
    }
  }

  send(obj) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(obj));
    return true;
  }

  /**
   * 发一条游戏指令，等服务器回执。
   * @returns {Promise<{ok:boolean, reason:string}>}
   */
  cmd(name, args = []) {
    return new Promise((res) => {
      if (!this.send({ t: 'cmd', id: this.nextId, name, args })) {
        res({ ok: false, reason: '还没连上服务器' });
        return;
      }
      const id = this.nextId++;
      this.pending.set(id, res);
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          res({ ok: false, reason: '服务器没有回执' });
        }
      }, 5000);
    });
  }

  start() {
    this.send({ t: 'start' });
  }

  /** 选英雄（开局前）。服务器校验后广播大厅，所以不用等回执。 */
  pickHero(hero) {
    this.send({ t: 'hero', hero });
  }

  /** 选地图（开局前，0.31.0）。服务器校验后广播大厅。 */
  pickMap(map) {
    this.send({ t: 'map', map });
  }

  restart() {
    this.send({ t: 'restart' });
  }

  close() {
    this.userClosed = true;
    try {
      this.ws?.close();
    } catch {
      /* 忽略 */
    }
  }

  _status(s) {
    this.opts.onStatus?.(s);
  }

  _error(reason) {
    this.opts.onError?.(reason);
  }
}
