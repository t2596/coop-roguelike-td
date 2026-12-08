// 联机服务器：静态文件 + WebSocket + 房间。
//
// 用法：
//   node server/server.mjs            # 默认 http://localhost:5174
//   node server/server.mjs 8080
//
// 与 tools/serve.mjs 的关系：
//   · tools/serve.mjs 是纯静态服务器，给单机模式用（没有 WebSocket）。
//   · 本文件额外提供 /ws（联机）与 /api/rooms（房间列表），同时也伺服静态文件，
//     所以联机模式下只需要起这一个进程。
//
// 消息约定（JSON 文本帧）：
//   客户端 → 服务器
//     {t:'hello', name, room?, token?, spectate?}  加入 / 重连 / 观战
//     {t:'cmd', id, name, args}                    游戏指令（白名单见 src/net/protocol.js）
//     {t:'start'} / {t:'restart'}                  开始 / 结束后重开
//     {t:'leave'}
//   服务器 → 客户端
//     {t:'welcome', role, room, pid?, token?}      加入成功
//     {t:'lobby', room, started, seats[]}           房间状态
//     {t:'init', you, players, mode, seed}         对局开始（客户端据此建副本 Game）
//     {t:'snap', ...}                              状态快照
//     {t:'ack', id, ok, reason}                    指令回执
//     {t:'end', result, contribution[]}            对局结束 + 贡献占比
//     {t:'error', reason}

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

import { acceptUpgrade } from './ws.mjs';
import { Room } from './room.mjs';
import { PROTOCOL_VERSION, COMMANDS } from '../src/net/protocol.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PORT = Number(process.argv[2]) || 5174;
/**
 * 逻辑时间倍率（默认 1 = 实时）。只改墙上时钟节奏，不改 tick 步长，所以不影响确定性。
 * 调试 / 压测 / tools/nettest.mjs 用它快进。
 */
const SPEED = Number(process.env.TD_SPEED) > 0 ? Number(process.env.TD_SPEED) : 1;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

/** @type {Map<string, Room>} */
const rooms = new Map();

function newRoomId() {
  // 4 位大写字母数字，够短好念（去掉了容易看错的 I / O / 0 / 1）
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (;;) {
    let id = '';
    for (const b of randomBytes(4)) id += alphabet[b % alphabet.length];
    if (!rooms.has(id)) return id;
  }
}

/**
 * 拿房间。
 *   · 不传 room → 新建一个，房间号由服务器分配（「创建房间」）
 *   · 传了 room → 必须已存在，否则报错（「加入房间」，房间号就是朋友发来的那串）
 */
function resolveRoom(id) {
  if (!id) {
    const key = newRoomId();
    const room = new Room(key, { mode: 'standard', speed: SPEED, onEmpty: () => rooms.delete(key) });
    rooms.set(key, room);
    return room;
  }
  const key = String(id).toUpperCase();
  const room = rooms.get(key);
  if (!room) return null;
  return room;
}

function send(conn, obj) {
  conn.send(JSON.stringify(obj));
}

// ───────────────────────── HTTP ─────────────────────────

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://localhost:${PORT}`);

    if (url.pathname === '/api/rooms') {
      const list = [...rooms.values()].map((r) => ({
        id: r.id,
        mode: r.mode,
        started: r.started,
        ended: r.ended,
        players: r.seats.length,
        online: r.seats.filter((s) => s.online).length,
      }));
      res.writeHead(200, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ protocol: PROTOCOL_VERSION, rooms: list }));
      return;
    }

    if (url.pathname === '/healthz') {
      res.writeHead(200, { 'Content-Type': MIME['.json'] });
      res.end(JSON.stringify({ ok: true, rooms: rooms.size }));
      return;
    }

    let rel = decodeURIComponent(url.pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const file = normalize(join(ROOT, rel));
    // 防止路径穿越
    if (file !== ROOT && !file.startsWith(ROOT + sep)) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    const info = await stat(file);
    if (info.isDirectory()) {
      res.writeHead(302, { Location: `${url.pathname}/` }).end();
      return;
    }
    const body = await readFile(file);
    res.writeHead(200, {
      'Content-Type': MIME[extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
  }
});

// ───────────────────────── WebSocket ─────────────────────────

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  if (url.pathname !== '/ws') {
    socket.destroy();
    return;
  }
  const conn = acceptUpgrade(req, socket, head);
  if (!conn) return;
  handleConn(conn);
});

function handleConn(conn) {
  /** @type {{room: Room|null, seat: object|null}} */
  const ctx = { room: null, seat: null };

  conn.onMessage = (text) => {
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      send(conn, { t: 'error', reason: '不是合法的 JSON' });
      return;
    }
    if (!msg || typeof msg !== 'object') {
      send(conn, { t: 'error', reason: '消息格式错误' });
      return;
    }

    switch (msg.t) {
      case 'hello': {
        if (ctx.room) {
          send(conn, { t: 'error', reason: '已经在房间里了' });
          return;
        }
        if (msg.spectate) {
          const room = rooms.get(String(msg.room || '').toUpperCase());
          if (!room) {
            send(conn, { t: 'error', reason: '房间不存在' });
            return;
          }
          ctx.room = room;
          room.spectate(conn);
          send(conn, { t: 'welcome', role: 'spectator', room: room.id, protocol: PROTOCOL_VERSION });
          send(conn, room.lobbyInfo());
          // 中途观战：先给 init（客户端据此建副本 Game），再推一份当前快照
          if (room.game && room.started) {
            send(conn, {
              t: 'init',
              protocol: PROTOCOL_VERSION,
              room: room.id,
              mode: room.mode,
              players: room.seats.length,
              seed: room.game.seed,
              you: -1,
            });
            room.broadcastSnapshot();
          }
          return;
        }
        const room = resolveRoom(msg.room);
        if (!room) {
          send(conn, { t: 'error', reason: `房间 ${String(msg.room).toUpperCase()} 不存在` });
          return;
        }
        const r = room.join(conn, msg.name, msg.token);
        if (r.error) {
          send(conn, { t: 'error', reason: r.error });
          return;
        }
        ctx.room = room;
        ctx.seat = r.seat;
        send(conn, {
          t: 'welcome',
          role: 'player',
          room: room.id,
          pid: r.seat.pid,
          token: r.seat.token,
          rejoin: !!r.rejoin,
          protocol: PROTOCOL_VERSION,
          commands: Object.keys(COMMANDS),
        });
        room.broadcastLobby();
        // 重连：直接把当前状态推过去，不用等下一个广播周期
        if (r.rejoin && room.game && room.started && !room.ended) {
          send(conn, {
            t: 'init',
            protocol: PROTOCOL_VERSION,
            room: room.id,
            mode: room.mode,
            players: room.seats.length,
            seed: room.game.seed,
            you: r.seat.pid,
            token: r.seat.token,
          });
          room.broadcastSnapshot();
        }
        return;
      }

      case 'cmd': {
        if (!ctx.room || !ctx.seat) {
          send(conn, { t: 'error', reason: '还没有加入房间' });
          return;
        }
        ctx.room.handleCommand(ctx.seat, msg);
        return;
      }

      case 'hero': {
        if (!ctx.room || !ctx.seat) {
          send(conn, { t: 'error', reason: '还没有加入房间' });
          return;
        }
        const r = ctx.room.pickHero(ctx.seat, msg.hero);
        if (!r.ok) send(conn, { t: 'error', reason: r.reason });
        return;
      }

      case 'map': {
        if (!ctx.room || !ctx.seat) {
          send(conn, { t: 'error', reason: '还没有加入房间' });
          return;
        }
        const r = ctx.room.pickMap(ctx.seat, msg.map);
        if (!r.ok) send(conn, { t: 'error', reason: r.reason });
        return;
      }

      case 'start': {
        if (!ctx.room || !ctx.seat) {
          send(conn, { t: 'error', reason: '还没有加入房间' });
          return;
        }
        const r = ctx.room.start();
        if (!r.ok) send(conn, { t: 'error', reason: r.reason });
        return;
      }

      case 'restart': {
        if (!ctx.room || !ctx.seat) {
          send(conn, { t: 'error', reason: '还没有加入房间' });
          return;
        }
        const r = ctx.room.restart();
        if (!r.ok) send(conn, { t: 'error', reason: r.reason });
        return;
      }

      case 'leave': {
        if (ctx.room) ctx.room.removeConn(conn);
        ctx.room = null;
        ctx.seat = null;
        return;
      }

      case 'ping':
        send(conn, { t: 'pong' });
        return;

      default:
        send(conn, { t: 'error', reason: `未知消息类型：${msg.t}` });
    }
  };

  conn.onClose = () => {
    if (ctx.room) {
      ctx.room.removeConn(conn);
      ctx.room.broadcastLobby();
      ctx.room = null;
      ctx.seat = null;
    }
  };
}

// 心跳：清掉半开连接（客户端拔网线 / 浏览器崩溃时 TCP 不会立刻断）
const HEARTBEAT_MS = 20000;
const heartbeat = setInterval(() => {
  for (const room of rooms.values()) {
    for (const s of room.seats) {
      if (!s.conn) continue;
      if (!s.conn.alive) {
        s.conn.close(1001, 'heartbeat timeout');
        continue;
      }
      s.conn.alive = false;
      s.conn.ping();
    }
    for (const c of room.spectators) {
      if (!c.alive) {
        c.close(1001, 'heartbeat timeout');
        continue;
      }
      c.alive = false;
      c.ping();
    }
  }
}, HEARTBEAT_MS);
if (heartbeat.unref) heartbeat.unref();

server.listen(PORT, '127.0.0.1', () => {
  console.log(`联机服务器已启动：http://localhost:${PORT}`);
  console.log(`  静态页面：http://localhost:${PORT}/`);
  console.log(`  WebSocket：ws://localhost:${PORT}/ws`);
  console.log(`  房间列表：http://localhost:${PORT}/api/rooms`);
  console.log('按 Ctrl+C 停止');
});
