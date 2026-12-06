// 零依赖 WebSocket 服务器端实现（RFC 6455 的必要子集）。
//
// 为什么自己写：项目约定「无构建步骤、无第三方依赖」，而 Node 没有内置 WebSocket **服务器**。
// 塔防联机只需要「文本帧 + ping/pong + close」，这部分协议不到 200 行，
// 自己实现比引入 ws / Colyseus 更符合项目现状（也不需要 npm install）。
//
// 支持：文本帧、分片（continuation）、ping/pong、close、客户端掩码解码。
// 不支持：permessage-deflate 扩展、二进制帧（收到就当文本按 UTF-8 处理）、子协议协商。
//
// ⚠️ 安全边界：单帧最大 1 MiB，超了直接断开——防止恶意客户端用超大帧撑爆服务器内存。

import { createHash } from 'node:crypto';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD = 1024 * 1024;

const OP_CONT = 0x0;
const OP_TEXT = 0x1;
const OP_BIN = 0x2;
const OP_CLOSE = 0x8;
const OP_PING = 0x9;
const OP_PONG = 0xa;

function encodeFrame(opcode, payload) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeUInt32BE(0, 2);
    header.writeUInt32BE(len, 6);
  }
  header[0] = 0x80 | opcode; // FIN + opcode（服务器不主动分片）
  return Buffer.concat([header, payload]);
}

/** 一条已升级的 WebSocket 连接 */
export class WsConn {
  constructor(socket) {
    this.socket = socket;
    this.buf = Buffer.alloc(0);
    this.fragments = [];
    this.fragOpcode = null;
    this.open = true;
    this.alive = true;
    /** @type {(text: string) => void} */
    this.onMessage = () => {};
    /** @type {(code: number, reason: string) => void} */
    this.onClose = () => {};

    socket.setNoDelay(true);
    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('close', () => this._closed(1006, 'socket closed'));
    socket.on('error', () => this._closed(1006, 'socket error'));
  }

  send(text) {
    if (!this.open) return false;
    try {
      this.socket.write(encodeFrame(OP_TEXT, Buffer.from(text, 'utf8')));
      return true;
    } catch {
      this._closed(1006, 'write failed');
      return false;
    }
  }

  ping() {
    if (!this.open) return;
    try {
      this.socket.write(encodeFrame(OP_PING, Buffer.alloc(0)));
    } catch {
      /* 写失败会在 error 事件里收尾 */
    }
  }

  close(code = 1000, reason = '') {
    if (!this.open) return;
    const body = Buffer.alloc(2 + Buffer.byteLength(reason));
    body.writeUInt16BE(code, 0);
    body.write(reason, 2, 'utf8');
    try {
      this.socket.write(encodeFrame(OP_CLOSE, body));
      this.socket.end();
    } catch {
      /* 忽略 */
    }
    this._closed(code, reason);
  }

  _closed(code, reason) {
    if (!this.open) return;
    this.open = false;
    try {
      this.socket.destroy();
    } catch {
      /* 忽略 */
    }
    this.onClose(code, reason);
  }

  _onData(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    // 一条 TCP 包里可能粘了多帧，循环解析直到不够一帧
    for (;;) {
      const frame = this._readFrame();
      if (!frame) return;
      this._handleFrame(frame);
      if (!this.open) return;
    }
  }

  /** 尝试从缓冲区取出一帧；不够则返回 null */
  _readFrame() {
    const b = this.buf;
    if (b.length < 2) return null;
    const fin = (b[0] & 0x80) !== 0;
    const opcode = b[0] & 0x0f;
    const masked = (b[1] & 0x80) !== 0;
    let len = b[1] & 0x7f;
    let offset = 2;

    if (len === 126) {
      if (b.length < 4) return null;
      len = b.readUInt16BE(2);
      offset = 4;
    } else if (len === 127) {
      if (b.length < 10) return null;
      const hi = b.readUInt32BE(2);
      const lo = b.readUInt32BE(6);
      if (hi !== 0) {
        this.close(1009, 'payload too large');
        return null;
      }
      len = lo;
      offset = 10;
    }

    if (len > MAX_PAYLOAD) {
      this.close(1009, 'payload too large');
      return null;
    }
    // RFC 6455 要求客户端发来的帧必须掩码
    if (!masked) {
      this.close(1002, 'client frames must be masked');
      return null;
    }
    if (b.length < offset + 4 + len) return null;

    const mask = b.subarray(offset, offset + 4);
    const payload = Buffer.from(b.subarray(offset + 4, offset + 4 + len));
    for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];

    this.buf = b.subarray(offset + 4 + len);
    return { fin, opcode, payload };
  }

  _handleFrame({ fin, opcode, payload }) {
    if (opcode === OP_CLOSE) {
      this.close(1000, '');
      return;
    }
    if (opcode === OP_PING) {
      try {
        this.socket.write(encodeFrame(OP_PONG, payload));
      } catch {
        /* 忽略 */
      }
      return;
    }
    if (opcode === OP_PONG) {
      this.alive = true;
      return;
    }

    if (opcode === OP_CONT) {
      if (this.fragOpcode === null) {
        this.close(1002, 'unexpected continuation');
        return;
      }
      this.fragments.push(payload);
    } else if (opcode === OP_TEXT || opcode === OP_BIN) {
      if (this.fragOpcode !== null) {
        this.close(1002, 'interleaved fragments');
        return;
      }
      this.fragOpcode = opcode;
      this.fragments = [payload];
    } else {
      this.close(1002, `unsupported opcode ${opcode}`);
      return;
    }

    if (!fin) return;
    const all = Buffer.concat(this.fragments);
    this.fragments = [];
    this.fragOpcode = null;
    if (all.length > MAX_PAYLOAD) {
      this.close(1009, 'payload too large');
      return;
    }
    this.alive = true;
    try {
      this.onMessage(all.toString('utf8'));
    } catch (e) {
      // 业务回调抛错不能带崩连接
      console.error('[ws] onMessage 抛错：', e);
    }
  }
}

/**
 * 处理 HTTP Upgrade。成功返回 WsConn，失败返回 null（并销毁 socket）。
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:net').Socket} socket
 * @param {Buffer} head
 */
export function acceptUpgrade(req, socket, head) {
  const key = req.headers['sec-websocket-key'];
  const upgrade = String(req.headers.upgrade || '').toLowerCase();
  if (!key || upgrade !== 'websocket') {
    socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return null;
  }
  const accept = createHash('sha1').update(key + GUID).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  const conn = new WsConn(socket);
  if (head && head.length) conn._onData(head);
  return conn;
}
