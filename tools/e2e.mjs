// 端到端冒烟测试：用 Chrome DevTools Protocol 驱动真实浏览器，验证「能玩」。
//
// 零依赖：Node 22 内置 WebSocket + 本机 Chrome。不需要 Playwright / Puppeteer。
//
// 用法：
//   node tools/e2e.mjs
//
// 它自己起一个联机服务器（server/server.mjs，同时伺服静态文件与 /ws），跑完关掉。
// 所以**不再需要**先手动运行 tools/serve.mjs。
//
// ── 阶段三改动：不再读 window.__td ──
// 0.6.0 之前 main.js 把权威 game 挂在 window.__td 上，测试直接读它。
// 联机后客户端只有只读副本，把权威状态挂到全局等于给作弊留门，所以那个全局已经删掉。
// 本脚本因此改成：
//   · 单机部分：只读 DOM（顶部状态栏 / 右侧面板 / 浮层）+ 真实鼠标键盘事件；
//   · 联机部分：浏览器负责「点」，Node 端 WS 客户端负责「看」——
//     从服务器快照里读状态，验证浏览器发出的指令真的落到了权威状态上。
// 期望值（造价、起始金币、卡牌标签）直接从 src/sim 导入，不硬编码。
import { spawn } from 'node:child_process';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { TOWERS, ECON, META, SHOP } from '../src/sim/config.js';
import { CARD_BY_ID } from '../src/sim/cards.js';
import { coopMapDef, createMap } from '../src/sim/map.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PORT = Number(process.env.TD_PORT) || 5188;
const BASE = `http://127.0.0.1:${PORT}`;
const PAGE = process.env.TD_URL || `${BASE}/`;
const WS = `ws://127.0.0.1:${PORT}/ws`;
const CDP_PORT = 9333;
const SHOTS = 'e2e-shots';
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);

/** 单机标准地图的逻辑尺寸（与 src/sim/map.js 的 MAP_DEFS.standard 一致） */
const MAP1 = { w: 960, h: 540 };
/**
 * 2 人联机地图：**直接用服务器的同一个生成器**，不在这里重复实现几何。
 * 0.15.0 的教训：测试里重复实现生产代码的数学，等于给自己埋「测试永远绿但功能是坏的」的坑。
 */
const COOP2 = coopMapDef(2);
const MAP2 = { w: COOP2.w, h: COOP2.h };
/** 同一份定义再实例化成带 id 的地图（slot id 与运行时的 createMap 完全一致） */
const MAP2I = createMap(COOP2);
/** 第 2 路（队友那路）的第 1 个塔位坐标（0.23.0 起联机地图是合流图，不能再按 +540 平移算） */
const LANE2_SLOT1 = COOP2.lanes[1].slots[1];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const failures = [];
function check(name, cond, detail = '') {
  if (cond) {
    console.log(`  ✓ ${name}`);
  } else {
    console.log(`  ✗ ${name} ${detail}`);
    failures.push(name);
  }
}

// ───────────────────────── CDP 客户端 ─────────────────────────

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.listeners = [];
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { res, rej } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message));
        else res(msg.result);
      } else if (msg.method) {
        for (const l of this.listeners) l(msg);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((res, rej) => this.pending.set(id, { res, rej }));
  }
  on(fn) {
    this.listeners.push(fn);
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.exceptionDetails) {
      throw new Error(`页面内执行失败： ${r.exceptionDetails.text} ${r.exceptionDetails.exception?.description || ''}`);
    }
    return r.result.value;
  }
  async shot(name) {
    const r = await this.send('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(SHOTS, `${name}.png`), Buffer.from(r.data, 'base64'));
  }
  async click(x, y) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  }
  async key(key) {
    // text 只能放单个可打印字符，功能键（Escape / 空格以外的）不能当 text
    const text = key.length === 1 ? key : undefined;
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key, ...(text ? { text } : {}) });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key });
  }
  /** 真实滚轮事件（缩放用，0.15.0） */
  async wheel(x, y, deltaY) {
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel', x, y, deltaX: 0, deltaY, button: 'none', clickCount: 0,
    });
  }
  /** 按住左键从 A 拖到 B（平移用）。中途分几步，才会产生 pointermove 序列 */
  async drag(x1, y1, x2, y2, steps = 8) {
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button: 'left', clickCount: 1 });
    for (let i = 1; i <= steps; i++) {
      await this.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: x1 + ((x2 - x1) * i) / steps,
        y: y1 + ((y2 - y1) * i) / steps,
        button: 'left',
      });
    }
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button: 'left', clickCount: 1 });
  }

  // ── 页面读取辅助（只读 DOM，不碰任何全局对象） ──

  text(sel) {
    return this.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); return el ? el.textContent.trim() : null; })()`);
  }
  hidden(sel) {
    return this.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); return el ? el.classList.contains('hidden') : null; })()`);
  }
  count(sel) {
    return this.eval(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
  }
  /** 元素中心点的屏幕坐标 */
  center(sel) {
    return this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(sel)});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, disabled: !!el.disabled };
    })()`);
  }
  /** 真实鼠标点击某个 DOM 元素的中心 */
  async clickEl(sel) {
    const p = await this.center(sel);
    if (!p) throw new Error(`找不到元素：${sel}`);
    await this.click(p.x, p.y);
    return p;
  }
  /**
   * 逻辑坐标 ↔ 屏幕坐标。
   * 渲染层是「等比缩放 + 居中」，**再叠加相机（缩放 / 平移）**，所以这里优先读
   * 画布上的只读镜像 `data-cam`（`s,ox,oy`，设备像素）—— 与 renderer.toClient 同一套算法。
   * 没有这个镜像（页面还没画第一帧）时退回纯「装下整张图」的公式，1× 下两者等价。
   */
  async toClient(map, lx, ly) {
    const r = await this.eval(`(() => {
      const c = document.getElementById('cv');
      const b = c.getBoundingClientRect();
      return { x: b.left, y: b.top, w: b.width, h: b.height, cw: c.width, ch: c.height, cam: c.dataset.cam || '' };
    })()`);
    const cam = r.cam.split(',').map(Number);
    if (cam.length === 3 && cam.every((n) => Number.isFinite(n))) {
      const [s, ox, oy] = cam;
      const px = ox + lx * s;
      const py = oy + ly * s;
      return { x: r.x + (px / r.cw) * r.w, y: r.y + (py / r.ch) * r.h };
    }
    const s = Math.min(r.w / map.w, r.h / map.h);
    const ox = (r.w - map.w * s) / 2;
    const oy = (r.h - map.h * s) / 2;
    return { x: r.x + ox + lx * s, y: r.y + oy + ly * s };
  }
  /**
   * 0.26.0：弹窗必须「贴着」某个地图点 —— 离得近，但**不盖住**那个点。
   * 距离为 0 说明点被弹窗盖住了（那样就点不到塔位了），太远说明锚点算歪了。
   */
  async popupNear(map, lx, ly) {
    const pt = await this.toClient(map, lx, ly);
    const r = await this.eval(
      `(() => { const b = document.getElementById('sec-context').getBoundingClientRect();
                return { l: b.left, t: b.top, r: b.right, b: b.bottom }; })()`,
    );
    const dx = Math.max(r.l - pt.x, 0, pt.x - r.r);
    const dy = Math.max(r.t - pt.y, 0, pt.y - r.b);
    const d = Math.hypot(dx, dy);
    return d > 1 && d <= 60;
  }
  /** 轮询直到表达式为真 */
  async waitFor(expression, timeout = 15000, step = 150) {
    const t0 = Date.now();
    for (;;) {
      if (await this.eval(expression)) return true;
      if (Date.now() - t0 > timeout) return false;
      await sleep(step);
    }
  }
}

// ───────────────────────── 启动服务器 / Chrome ─────────────────────────

async function bootServer() {
  const proc = spawn(process.execPath, ['server/server.mjs', String(PORT)], {
    cwd: ROOT,
    env: { ...process.env, TD_SPEED: '1' },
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
  throw new Error(`联机服务器没起来：${err}`);
}

async function launchChrome() {
  const exe = CHROME_CANDIDATES.find((p) => existsSync(p));
  if (!exe) throw new Error('找不到 Chrome，可用环境变量 CHROME_PATH 指定路径');
  const profile = join(tmpdir(), `td-e2e-${Date.now()}`);
  const proc = spawn(
    exe,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--hide-scrollbars',
      `--remote-debugging-port=${CDP_PORT}`,
      '--remote-allow-origins=*',
      `--user-data-dir=${profile}`,
      '--window-size=1440,900',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`);
      if (r.ok) return { proc, profile };
    } catch {
      /* 还没起来 */
    }
    await sleep(250);
  }
  proc.kill();
  throw new Error('Chrome 调试端口未就绪');
}

async function openPage(url) {
  const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  const target = await r.json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res);
    ws.addEventListener('error', rej);
  });
  return { cdp: new CDP(ws), ws };
}

// ───────────────────────── 联机观察者（Node 端 WS 客户端） ─────────────────────────

/** 只用来看服务器状态的极简客户户 */
class Peer {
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
    });
    return this;
  }
  send(obj) {
    this.ws.send(JSON.stringify(obj));
  }
  cmd(name, args = []) {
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
  lastSnap() {
    for (let i = this.msgs.length - 1; i >= 0; i--) if (this.msgs[i].t === 'snap') return this.msgs[i];
    return null;
  }
  async waitFor(pred, timeout = 8000, label = '') {
    const t0 = Date.now();
    for (;;) {
      for (const m of this.msgs) if (pred(m)) return m;
      if (Date.now() - t0 > timeout) throw new Error(`[${this.tag}] 等不到：${label}`);
      await sleep(40);
    }
  }
  async waitNew(pred, timeout = 8000, label = '') {
    const from = this.msgs.length;
    const t0 = Date.now();
    for (;;) {
      for (let i = from; i < this.msgs.length; i++) if (pred(this.msgs[i])) return this.msgs[i];
      if (Date.now() - t0 > timeout) throw new Error(`[${this.tag}] 等不到新消息：${label}`);
      await sleep(40);
    }
  }
  close() {
    try {
      this.ws.close();
    } catch {
      /* 忽略 */
    }
  }
}

// ───────────────────────── 主流程 ─────────────────────────

async function main() {
  await mkdir(SHOTS, { recursive: true });
  const server = await bootServer();
  const { proc, profile } = await launchChrome();
  const errors = [];
  /** @type {Peer[]} */
  const peers = [];

  try {
    const { cdp, ws } = await openPage(PAGE);
    cdp.on((msg) => {
      if (msg.method === 'Runtime.exceptionThrown') {
        errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
      }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        errors.push(msg.params.args.map((a) => a.value || a.description).join(' '));
      }
    });
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });

    // ═══════════════ 第一部分：单机 ═══════════════
    console.log('\n[1] 页面加载');
    await cdp.send('Page.navigate', { url: PAGE });
    await sleep(1200);
    check('window.__td 已彻底移除', (await cdp.eval(`typeof window.__td`)) === 'undefined');
    check('开始界面可见', (await cdp.hidden('#ov-start')) === false);
    check('加载阶段无报错', errors.length === 0, errors.join(' | '));
    check('顶部有音效 / 音乐开关', (await cdp.text('#btn-sfx')) === '音效 开' && (await cdp.text('#btn-music')) === '音乐 关');
    await cdp.shot('01-start');

    // ═══════════════ 局外成长（0.10.0）═══════════════
    // 注意：这一段会读 localStorage 并刷新页面两次，所以放在单机流程之前，
    // 结束时把存档清掉，后面所有「起始金币 = 300」的断言仍然成立。
    console.log('\n[1b] 局外成长（星尘 / 永久解锁）');
    check('开始界面显示星尘', (await cdp.text('#start-dust')) === '星尘 0', await cdp.text('#start-dust'));
    await cdp.clickEl('#btn-meta');
    await sleep(250);
    check('成长面板打开', (await cdp.hidden('#ov-meta')) === false);
    check('成长面板列出 2 项解锁', (await cdp.count('#meta-list .meta-row')) === 2, String(await cdp.count('#meta-list .meta-row')));
    check(
      '没有星尘时购买按钮全部禁用',
      (await cdp.eval(`Array.from(document.querySelectorAll('#meta-list [data-act="unlock"]')).every(b => b.disabled)`)) === true,
    );
    await cdp.clickEl('#btn-meta-close');
    await sleep(200);
    check('成长面板可以关闭', (await cdp.hidden('#ov-meta')) === true);

    // 塞一份带星尘的存档 → 刷新 → 买一级 → 开局验证加成真的生效
    await cdp.eval(
      `localStorage.setItem('td.profile', JSON.stringify({ version: 1, stardust: 500, unlocks: {}, games: 0, wins: 0 }))`,
    );
    await cdp.send('Page.navigate', { url: PAGE });
    await sleep(1200);
    check('刷新后读到存档', (await cdp.text('#start-dust')) === '星尘 500', await cdp.text('#start-dust'));
    await cdp.clickEl('#btn-meta');
    await sleep(250);
    await cdp.clickEl('#meta-list [data-act="unlock"][data-arg="startGold"]');
    await sleep(300);
    const price0 = META.unlocks.startGold.prices[0];
    check(`买一级后星尘 ${500 - price0}`, (await cdp.text('#meta-dust')) === `星尘 ${500 - price0}`, await cdp.text('#meta-dust'));
    check(
      '购买后按钮换成下一级价格',
      (await cdp.text('#meta-list [data-arg="startGold"]')).includes(String(META.unlocks.startGold.prices[1])),
      await cdp.text('#meta-list [data-arg="startGold"]'),
    );
    await cdp.clickEl('#btn-meta-close');
    await sleep(150);
    await cdp.clickEl('#btn-start');
    await sleep(350);
    check(
      `局外成长生效：起始金币 ${ECON.startGold + META.unlocks.startGold.step}`,
      (await cdp.text('#st-gold')) === String(ECON.startGold + META.unlocks.startGold.step),
      await cdp.text('#st-gold'),
    );

    // 清档 + 刷新：后面的流程仍按「没有任何成长」验。
    await cdp.eval(`localStorage.removeItem('td.profile')`);
    await cdp.send('Page.navigate', { url: PAGE });
    await sleep(1200);
    check('清档后回到 0 星尘', (await cdp.text('#start-dust')) === '星尘 0', await cdp.text('#start-dust'));

    console.log('\n[1c] 地图选择（0.13.0）');
    {
      const mapBtns = await cdp.count('#map-pick [data-act="pick-map"]');
      check('开始界面列出 7 张地图', mapBtns === 7, String(mapBtns));
      check('每张地图都有按真实几何画的缩略图', (await cdp.count('#map-pick svg.map-thumb')) === 7);
      check('每张地图都标了难度', (await cdp.count('#map-pick .map-name i')) === 7);
      check('有规则的地图在卡片上标出规则名', (await cdp.count('#map-pick .map-rule')) === 6, String(await cdp.count('#map-pick .map-rule')));
      check('默认选中标准单路', (await cdp.eval(`!!document.querySelector('#map-pick [data-arg="standard"].on')`)) === true);
      // 缩略图的路是两笔描边（路肩 + 路面），7 张图就是 14 条折线
      const pts = await cdp.count('#map-pick svg.map-thumb polyline');
      check('七张缩略图都画出了路径', pts === 14, String(pts));
      await cdp.clickEl('#map-pick [data-arg="serpent"]');
      await sleep(220);
      check('点「蛇径」后选中态切过去', (await cdp.eval(`!!document.querySelector('#map-pick [data-arg="serpent"].on')`)) === true);
      const savedMap = await cdp.eval(`JSON.parse(localStorage.getItem('td.profile') || '{}').map`);
      check('地图选择记进存档', savedMap === 'serpent', String(savedMap));

      // 真的进了游戏：蛇径第 0 号塔位 (170,160) 在标准局里是空地
      await cdp.clickEl('#btn-start');
      await sleep(420);
      const sp = await cdp.toClient(MAP1, 170, 160);
      await cdp.click(sp.x, sp.y);
      await sleep(160);
      const ctx = await cdp.text('#sec-context');
      check('蛇径开局后蛇径专属塔位可点开建塔菜单', ctx.includes('建塔') && ctx.includes('塔位 1'), ctx.slice(0, 40));

      // 矿坑规则（0.34.0）：蛇径的第 7 个塔位（170,40）是岩壁，点它出「开凿」而不是建塔菜单
      const rk = await cdp.toClient(MAP1, 170, 40);
      await cdp.click(rk.x, rk.y);
      await sleep(180);
      const rockCtx = await cdp.text('#sec-context');
      check('蛇径的第 7 个塔位是岩壁（矿坑规则）', rockCtx.includes('岩壁') && rockCtx.includes('开凿'), rockCtx.slice(0, 60));
      check('岩壁面板写明开凿价 300', rockCtx.includes('300'), rockCtx.slice(0, 90));
      await cdp.clickEl('[data-act="excavate"]');
      await sleep(260);
      const afterExc = await cdp.text('#sec-context');
      check('开凿后这个塔位变成普通建塔菜单', afterExc.includes('建塔'), afterExc.slice(0, 60));
      check('开凿扣了 300 金币（300 → 0）', (await cdp.text('#st-gold')) === '0', await cdp.text('#st-gold'));

      // 刷新页面：地图选择应该还在（存档），再切回标准局跑后面的标准局流程
      await cdp.send('Page.navigate', { url: PAGE });
      await sleep(1200);
      check('刷新后仍选中蛇径', (await cdp.eval(`!!document.querySelector('#map-pick [data-arg="serpent"].on')`)) === true);
      await cdp.clickEl('#map-pick [data-arg="standard"]');
      await sleep(220);
      check('切回标准单路并记进存档', (await cdp.eval(`JSON.parse(localStorage.getItem('td.profile') || '{}').map`)) === 'standard');
    }

    console.log('\n[1c2] 模式选择（0.16.0）');
    {
      check('开始界面列出 3 个模式', (await cdp.count('#mode-pick [data-act="pick-mode"]')) === 3);
      check('默认选中标准局', (await cdp.eval(`!!document.querySelector('#mode-pick [data-arg="standard"].on')`)) === true);
      check('模式卡有名字与一句话说明', (await cdp.text('#mode-pick')).includes('无尽') && (await cdp.text('#mode-pick')).includes('Plus'), await cdp.text('#mode-pick'));
      await cdp.clickEl('#mode-pick [data-arg="endless"]');
      await sleep(220);
      check('点「无尽」后选中态切过去', (await cdp.eval(`!!document.querySelector('#mode-pick [data-arg="endless"].on')`)) === true);
      const savedMode = await cdp.eval(`JSON.parse(localStorage.getItem('td.profile') || '{}').mode`);
      check('模式选择记进存档', savedMode === 'endless', String(savedMode));

      // 真的进了无尽模式：波次栏不再有「/ 10」，而是「第 N 波」
      await cdp.clickEl('#btn-start');
      await sleep(500);
      const endlessWave = await cdp.text('#st-wave');
      check('无尽模式的波次栏是「第 N 波」而不是「N / 10」', /^第 \d+ 波$/.test(endlessWave), endlessWave);

      // 刷新：模式应该还在（存档），再切回标准局跑后面的标准局流程
      await cdp.send('Page.navigate', { url: PAGE });
      await sleep(1200);
      check('刷新后仍选中无尽', (await cdp.eval(`!!document.querySelector('#mode-pick [data-arg="endless"].on')`)) === true);

      // —— Plus 模式（0.22.0）：单机双路。地图由模式决定，所以选图区变成一句说明 ——
      await cdp.clickEl('#mode-pick [data-arg="plus"]');
      await sleep(260);
      check('点「Plus」后选中态切过去', (await cdp.eval(`!!document.querySelector('#mode-pick [data-arg="plus"].on')`)) === true);
      check('选 Plus 后选图区变成「固定 N 路」说明', (await cdp.text('#map-pick')).includes('路地图'), await cdp.text('#map-pick'));
      check('Plus 选图区不再有地图卡', (await cdp.count('#map-pick [data-act="pick-map"]')) === 0);
      check('Plus 记进存档', (await cdp.eval(`JSON.parse(localStorage.getItem('td.profile') || '{}').mode`)) === 'plus');
      await cdp.clickEl('#btn-start');
      await sleep(700);
      check('Plus 开局塔位上限 16（8 × 2 路）', (await cdp.text('#st-slots')).includes('/ 16'), await cdp.text('#st-slots'));
      check('Plus 仍然是 10 波通关', (await cdp.text('#st-wave')).includes('1 / 10'), await cdp.text('#st-wave'));

      await cdp.send('Page.navigate', { url: PAGE });
      await sleep(1200);
      await cdp.clickEl('#mode-pick [data-arg="standard"]');
      await sleep(220);
      check('切回标准局并记进存档', (await cdp.eval(`JSON.parse(localStorage.getItem('td.profile') || '{}').mode`)) === 'standard');
    }

    console.log('\n[1d] 手机 / 触屏布局（0.14.0）');
    {
      // 换成一台竖屏手机（390×844，iPhone 12/13/14 的逻辑尺寸）再看一遍
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 390, height: 844, deviceScaleFactor: 2, mobile: true,
      });
      await cdp.send('Page.navigate', { url: PAGE });
      await sleep(1200);
      check(
        '手机上没有横向滚动',
        (await cdp.eval(`document.documentElement.scrollWidth <= window.innerWidth + 1`)) === true,
        await cdp.eval(`document.documentElement.scrollWidth + '/' + window.innerWidth`),
      );
      check(
        '画布铺满整个视口（0.26.0：地图就是全部界面）',
        (await cdp.eval(
          `(() => { const r = document.getElementById('cv').getBoundingClientRect();
                    return Math.abs(r.width - window.innerWidth) <= 1 && Math.abs(r.height - window.innerHeight) <= 1; })()`,
        )) === true,
      );
      check(
        '两个抽屉默认都是收起的',
        (await cdp.eval(
          `getComputedStyle(document.getElementById('sec-shop')).display === 'none' && getComputedStyle(document.getElementById('sec-owned')).display === 'none'`,
        )) === true,
      );
      check(
        '开始浮层铺满视口（不再被挤在画布那一小块里）',
        (await cdp.eval(
          `(() => { const s = document.querySelector('#ov-start .sheet').getBoundingClientRect();
                    return s.height <= window.innerHeight + 1 && s.width <= window.innerWidth + 1; })()`,
        )) === true,
      );
      check(
        '开始按钮完整落在屏幕内',
        (await cdp.eval(
          `(() => { const r = document.getElementById('btn-start').getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.right <= window.innerWidth + 1; })()`,
        )) === true,
      );

      // 先开局：窄屏的浮层是铺满视口的，抽屉被压在浮层下面，得等开局后才能点
      await cdp.eval(`document.getElementById('btn-start').click()`);
      await sleep(600);
      check('开局后开始浮层关闭', (await cdp.hidden('#ov-start')) === true);

      // 初始视角自适应（0.25.0）：窄屏 + 标准地图要放大到「塔看得清」，而不是永远全图缩成蚂蚁
      const phoneZoom = await cdp.text('#zoom-label');
      check(
        '窄屏开局自动放大（缩放指示可见且 > 1×）',
        (await cdp.hidden('#zoom-badge')) === false && /^\d\.\d+×$/.test(phoneZoom || '') && parseFloat(phoneZoom) > 1,
        phoneZoom,
      );
      await cdp.clickEl('#btn-zoom-reset');
      await sleep(250);
      check('点「复位」回到全图（1.0×）', (await cdp.text('#zoom-label')).startsWith('1.0'), await cdp.text('#zoom-label'));

      // ── 0.28.0：界面太小 / 太大。手机默认紧凑档，左上角折成一条 ──
      check('手机默认紧凑档', (await cdp.eval(`document.getElementById('app').dataset.ui`)) === 'compact');
      check(
        '紧凑档默认把「塔位 / 联机」折起来',
        (await cdp.eval(`document.getElementById('hud').classList.contains('fold')`)) === true &&
          (await cdp.eval(`getComputedStyle(document.querySelector('#hud .stat.more')).display === 'none'`)) === true,
      );
      const hudH0 = await cdp.eval(`document.getElementById('hud').getBoundingClientRect().height`);
      await cdp.clickEl('#btn-hud-fold');
      await sleep(250);
      check(
        '点箭头展开状态条（塔位 / 联机 出现）',
        (await cdp.eval(`!document.getElementById('hud').classList.contains('fold')`)) === true &&
          (await cdp.eval(`getComputedStyle(document.querySelector('#hud .stat.more')).display !== 'none'`)) === true,
      );
      // 展开后波次预告 / 队伍面板要跟着往下挪（它们靠 --hud-h 定位，不能压住状态条）
      check(
        '展开后波次预告不压住状态条',
        (await cdp.eval(
          `(() => { const h = document.getElementById('hud').getBoundingClientRect();
                    const w = document.getElementById('sec-wave').getBoundingClientRect();
                    return w.top >= h.bottom - 1; })()`,
        )) === true,
      );
      await cdp.clickEl('#btn-hud-fold');
      await sleep(250);
      check(
        '再点一次收起（高度回到折起时）',
        (await cdp.eval(`document.getElementById('hud').classList.contains('fold')`)) === true &&
          Math.abs((await cdp.eval(`document.getElementById('hud').getBoundingClientRect().height`)) - hudH0) <= 1,
      );

      // 三档循环 + 记住选择
      const uiFont = () => cdp.eval(`parseFloat(getComputedStyle(document.querySelector('#hud .stat-value')).fontSize)`);
      const fsCompact = await uiFont();
      await cdp.clickEl('#btn-sys');
      await sleep(250);
      await cdp.clickEl('#btn-ui');
      await sleep(300);
      check('点「界面」切到标准档', (await cdp.eval(`document.getElementById('app').dataset.ui`)) === 'normal');
      const fsNormal = await uiFont();
      check('标准档的字号明显更大', fsNormal > fsCompact + 0.5, `${fsCompact} → ${fsNormal}`);
      await cdp.clickEl('#btn-ui');
      await sleep(300);
      check('再点一次切到大档', (await cdp.eval(`document.getElementById('app').dataset.ui`)) === 'large');
      await cdp.clickEl('#btn-ui');
      await sleep(300);
      check('第三次点回紧凑档', (await cdp.eval(`document.getElementById('app').dataset.ui`)) === 'compact');
      check('界面大小记进 localStorage', (await cdp.eval(`localStorage.getItem('td.uiScale')`)) === 'compact');
      // 后面的断言按「没有本地偏好」跑，所以把这条清掉（刷新后按视口重新默认）
      await cdp.eval(`localStorage.removeItem('td.uiScale')`);
      await cdp.clickEl('#btn-sys');
      await sleep(200);

      // 抽屉：点标签展开，再点收起；两个抽屉互斥
      await cdp.clickEl('[data-act="drawer"][data-arg="shop"]');
      await sleep(200);
      check(
        '点「商店」标签展开商店抽屉',
        (await cdp.eval(`getComputedStyle(document.getElementById('sec-shop')).display !== 'none'`)) === true,
      );
      // 0.49.5：手机上商店描述必须看得到全部（不再单行省略）
      const mobileShop = await cdp.eval(`(() => {
        const body = document.getElementById('sec-shop');
        const smalls = [...body.querySelectorAll('[data-act="buy"] .info small')];
        return {
          n: smalls.length,
          wrap: smalls.every((e) => getComputedStyle(e).whiteSpace === 'normal' && getComputedStyle(e).textOverflow === 'clip'),
          noClip: smalls.every((e) => e.scrollHeight <= e.clientHeight + 1 && e.scrollWidth <= e.clientWidth + 1),
          width: Math.round(body.getBoundingClientRect().width),
          vw: window.innerWidth,
        };
      })()`);
      check(
        '手机商店描述允许换行且没有被裁掉',
        mobileShop.n > 0 && mobileShop.wrap && mobileShop.noClip,
        JSON.stringify(mobileShop),
      );
      check(
        '手机商店抽屉用到足够宽度（> 视口 60%）',
        mobileShop.width > mobileShop.vw * 0.6,
        `${mobileShop.width} / ${mobileShop.vw}`,
      );
      // 0.49.8：底部 sheet 不能压到波次预告，且「开始这一波」仍可点
      const mobileSheet = await cdp.eval(`(() => {
        const shop = document.getElementById('sec-shop').getBoundingClientRect();
        const wave = document.getElementById('sec-wave').getBoundingClientRect();
        const btn = document.querySelector('#sec-wave [data-act="ready"]');
        const r = btn ? btn.getBoundingClientRect() : null;
        const hit = r ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
        return {
          shopTop: Math.round(shop.top),
          waveBottom: Math.round(wave.bottom),
          overlap: shop.top < wave.bottom - 1,
          btnVisible: !!r && r.width > 0 && r.height > 0,
          hitReady: !!hit && !!hit.closest('[data-act="ready"]'),
        };
      })()`);
      check('手机商店 sheet 不压住波次预告', mobileSheet.overlap === false, JSON.stringify(mobileSheet));
      check('商店打开时「开始这一波」仍可点', mobileSheet.btnVisible && mobileSheet.hitReady, JSON.stringify(mobileSheet));
      // 0.49.8：手机上的底部 sheet 打开时两侧入口标签会收起，先点 × 关闭
      await cdp.clickEl('#drawer-shop .drawer-close');
      await sleep(200);
      check(
        '底部 sheet 的关闭按钮收起商店',
        (await cdp.eval(`getComputedStyle(document.getElementById('sec-shop')).display === 'none'`)) === true,
      );
      await cdp.clickEl('[data-act="drawer"][data-arg="owned"]');
      await sleep(200);
      check(
        '关闭商店后再点「强化」标签：强化打开、商店收起（两个抽屉互斥）',
        (await cdp.eval(
          `getComputedStyle(document.getElementById('sec-owned')).display !== 'none' && getComputedStyle(document.getElementById('sec-shop')).display === 'none'`,
        )) === true,
      );
      // 0.49.8：手机上打开后右缘标签会隐藏，关闭走底部 sheet 的 ×
      await cdp.clickEl('#drawer-owned .drawer-close');
      await sleep(200);
      check(
        '再点一次收起',
        (await cdp.eval(`getComputedStyle(document.getElementById('sec-owned')).display === 'none'`)) === true,
      );
      // 波次预告：点标题收起 / 展开
      await cdp.clickEl('#sec-wave h3');
      await sleep(150);
      check('点波次预告标题能收起', (await cdp.eval(`document.getElementById('sec-wave').classList.contains('collapsed')`)) === true);
      await cdp.clickEl('#sec-wave h3');
      await sleep(150);
      check('再点一次展开', (await cdp.eval(`document.getElementById('sec-wave').classList.contains('collapsed')`)) === false);

      // 技能：固定在屏幕底部（0.27.0）
      check('开局后技能组出现', (await cdp.hidden('#skill-dock')) === false);
      check('技能组 = Q / W / 大招 三个按钮', (await cdp.count('#skill-dock .skill-btn')) === 3 && (await cdp.count('#skill-dock .skill-btn.ult')) === 1);
      check(
        '技能坞固定在屏幕底部居中（0.27.0：不再跟着英雄走）',
        (await cdp.eval(
          `(() => { const d = document.getElementById('skill-dock').getBoundingClientRect();
                    const vw = window.innerWidth, vh = window.innerHeight;
                    return d.bottom > vh - 24 && d.bottom <= vh + 1 && Math.abs((d.left + d.right) / 2 - vw / 2) <= 4; })()`,
        )) === true,
      );
      const box = await cdp.eval(
        `(() => { const r = document.querySelector('#skill-dock .skill-btn').getBoundingClientRect();
                  const a = document.querySelector('#skill-dock .auto-toggle').getBoundingClientRect();
                  return [Math.round(r.width), Math.round(r.height), Math.round(a.height)]; })()`,
      );
      check('技能按钮 ≥ 44px（触屏可点）', box[0] >= 44 && box[1] >= 44, JSON.stringify(box));
      check('自动开关 ≥ 38px', box[2] >= 38, JSON.stringify(box));
      check('自动施放默认开', (await cdp.eval(`document.querySelector('#skill-dock .auto-toggle').classList.contains('on')`)) === true);
      await cdp.clickEl('#skill-dock .auto-toggle');
      await sleep(300);
      check('点一下关掉自动施放', (await cdp.eval(`document.querySelector('#skill-dock .auto-toggle').classList.contains('on')`)) === false);
      await cdp.clickEl('#skill-dock .auto-toggle');
      await sleep(300);
      check('再点一下打开', (await cdp.eval(`document.querySelector('#skill-dock .auto-toggle').classList.contains('on')`)) === true);

      // 0.27.0 的核心回归：英雄走开之后技能坞**不能跟着动**（0.26.0 就是跟着跑的，
      // 结果它压在战场中间、想按 R 还得先找按钮）。顺带确认它不压右下角的系统按钮。
      const dockAt = () =>
        cdp.eval(
          `(() => { const r = document.getElementById('skill-dock').getBoundingClientRect();
                    return [Math.round(r.left), Math.round(r.top)]; })()`,
        );
      const dockBefore = await dockAt();
      const walk = await cdp.toClient(MAP1, 480, 470);
      await cdp.click(walk.x, walk.y);
      await sleep(1000);
      check('走位点是空地（没有误开建塔弹窗）', (await cdp.hidden('#sec-context')) === true);
      const dockAfter = await dockAt();
      check(
        '英雄走开之后技能坞原地不动',
        dockBefore[0] === dockAfter[0] && dockBefore[1] === dockAfter[1],
        `${dockBefore} → ${dockAfter}`,
      );
      check(
        '技能坞不和右下角的系统按钮重叠',
        (await cdp.eval(
          `(() => { const d = document.getElementById('skill-dock').getBoundingClientRect();
                    const s = document.getElementById('sys').getBoundingClientRect();
                    return d.right <= s.left + 1 || d.bottom <= s.top + 1 || d.left >= s.right - 1 || d.top >= s.bottom - 1; })()`,
        )) === true,
      );

      // 窄屏：系统按钮收进「⋯」，展开时技能坞让位（底部只容得下一排）
      check(
        '窄屏把系统按钮收进「⋯」',
        (await cdp.eval(`getComputedStyle(document.getElementById('sys-panel')).display === 'none'`)) === true,
      );
      await cdp.clickEl('#btn-sys');
      await sleep(250);
      check(
        '点「⋯」展开系统菜单',
        (await cdp.eval(`getComputedStyle(document.getElementById('sys-panel')).display !== 'none'`)) === true,
      );
      check(
        '展开系统菜单时技能坞让位（不叠在一起）',
        (await cdp.eval(`getComputedStyle(document.getElementById('skill-dock')).display === 'none'`)) === true,
      );
      await cdp.clickEl('#btn-sys');
      await sleep(250);
      check(
        '再点一次「⋯」收起',
        (await cdp.eval(`getComputedStyle(document.getElementById('sys-panel')).display === 'none'`)) === true,
      );

      // ── 竖屏提示（0.15.0）──
      check(
        '竖屏出现「横屏更顺手」提示',
        (await cdp.eval(`getComputedStyle(document.getElementById('rotate-tip')).display !== 'none'`)) === true,
      );
      await cdp.clickEl('#btn-rotate-dismiss');
      await sleep(150);
      check(
        '点 ✕ 后提示消失',
        (await cdp.eval(`getComputedStyle(document.getElementById('rotate-tip')).display === 'none'`)) === true,
      );
      check('提示的关闭状态记进了 localStorage', (await cdp.eval(`localStorage.getItem('td.rotateTip')`)) === '1');

      // ── 缩放 / 平移（0.15.0）──
      // 以画布中心为锚点滚远一点：这样 8 号塔位（425,215）会离开原来的屏幕位置，
      // 才能验出「toClient / toLogical 跟着相机走」。
      const canvasBox = await cdp.eval(
        `(() => { const r = document.getElementById('cv').getBoundingClientRect();
                  return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
      );
      // 0.25.0：桌面默认仍然是「全图」，所以这里缩放前指示应该是隐藏的
      check('桌面开局不自动放大（缩放指示隐藏）', (await cdp.hidden('#zoom-badge')) === true);
      const slotBefore = await cdp.toClient(MAP1, 425, 215);
      await cdp.wheel(canvasBox.x, canvasBox.y, -420);
      await sleep(250);
      check('滚轮放大后出现缩放指示', (await cdp.hidden('#zoom-badge')) === false);
      const zoomLabel = await cdp.text('#zoom-label');
      check('缩放指示显示倍率', /^\d\.\d×$/.test(zoomLabel || ''), zoomLabel);
      const slotZoomed = await cdp.toClient(MAP1, 425, 215);
      check(
        '放大后同一个地图点的屏幕位置变了（相机真的生效）',
        Math.abs(slotZoomed.x - slotBefore.x) > 2 || Math.abs(slotZoomed.y - slotBefore.y) > 2,
        `${slotBefore.x.toFixed(0)},${slotBefore.y.toFixed(0)} → ${slotZoomed.x.toFixed(0)},${slotZoomed.y.toFixed(0)}`,
      );
      // 关键断言：放大之后点塔位，必须还是同一个塔位（坐标换算没走偏）
      await cdp.click(slotZoomed.x, slotZoomed.y);
      await sleep(200);
      const ctxZoomed = await cdp.text('#sec-context');
      check('放大后点塔位仍然点中同一个塔位', ctxZoomed.includes('塔位 9'), ctxZoomed.slice(0, 40));
      await cdp.key('Escape');
      await sleep(120);

      // 拖动平移：按住拖 80px，地图点应该跟着走，而且不能触发「点地面移动英雄」
      const dragFrom = await cdp.toClient(MAP1, 500, 300);
      await cdp.drag(dragFrom.x, dragFrom.y, dragFrom.x + 80, dragFrom.y + 40);
      await sleep(250);
      const dragTo = await cdp.toClient(MAP1, 500, 300);
      check(
        '拖动后相机平移了',
        Math.abs(dragTo.x - dragFrom.x) > 4 || Math.abs(dragTo.y - dragFrom.y) > 4,
        `${dragFrom.x.toFixed(0)},${dragFrom.y.toFixed(0)} → ${dragTo.x.toFixed(0)},${dragTo.y.toFixed(0)}`,
      );
      check('拖动结束没有顺手把英雄派过去（吞掉了尾巴 click）', (await cdp.hidden('#sec-context')) === true);

      // 复位
      await cdp.clickEl('#btn-zoom-reset');
      await sleep(250);
      check('点「复位」回到 1×', (await cdp.hidden('#zoom-badge')) === true);
      const slotBack = await cdp.toClient(MAP1, 425, 215);
      check(
        '复位后地图回到原位',
        Math.abs(slotBack.x - slotBefore.x) < 2 && Math.abs(slotBack.y - slotBefore.y) < 2,
        `${slotBack.x.toFixed(1)},${slotBack.y.toFixed(1)} vs ${slotBefore.x.toFixed(1)},${slotBefore.y.toFixed(1)}`,
      );

      // 双指捏合：CDP 不方便同时造两个触点，这里用合成 PointerEvent 走一遍真实的手势处理
      const z0 = (await cdp.eval(`(() => {
        const c = document.getElementById('cv');
        const r = c.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const mk = (type, id, x, y) => new PointerEvent(type, {
          pointerId: id, pointerType: 'touch', clientX: x, clientY: y, bubbles: true, cancelable: true,
        });
        const before = parseFloat(document.getElementById('zoom-label').textContent) || 1;
        c.dispatchEvent(mk('pointerdown', 11, cx - 40, cy));
        c.dispatchEvent(mk('pointerdown', 12, cx + 40, cy));
        c.dispatchEvent(mk('pointermove', 11, cx - 80, cy));
        c.dispatchEvent(mk('pointermove', 12, cx + 80, cy));
        c.dispatchEvent(mk('pointerup', 11, cx - 80, cy));
        c.dispatchEvent(mk('pointerup', 12, cx + 80, cy));
        return before;
      })()`));
      await sleep(250);
      const z1 = await cdp.text('#zoom-label');
      check('双指捏合能放大', parseFloat(z1) > z0 + 0.4, `${z0} → ${z1}`);
      await cdp.clickEl('#btn-zoom-reset');
      await sleep(200);

      // 横屏手机（844×390）：0.26.0 起没有底部抽屉了，画布本来就铺满，只需要确认没被压扁
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 844, height: 390, deviceScaleFactor: 2, mobile: true,
      });
      await sleep(500);
      const landH = await cdp.eval(`document.getElementById('cv').getBoundingClientRect().height`);
      check('横屏画布铺满高度', landH >= 380, String(Math.round(landH)));
      check(
        '横屏不显示竖屏提示',
        (await cdp.eval(`getComputedStyle(document.getElementById('rotate-tip')).display === 'none'`)) === true,
      );

      // 回到桌面视口并重新加载，后面的流程照旧
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1440, height: 900, deviceScaleFactor: 1, mobile: false,
      });
      await cdp.send('Page.navigate', { url: PAGE });
      await sleep(1200);
      check(
        '宽屏画布同样铺满视口',
        (await cdp.eval(
          `(() => { const r = document.getElementById('cv').getBoundingClientRect();
                    return Math.abs(r.width - window.innerWidth) <= 1 && Math.abs(r.height - window.innerHeight) <= 1; })()`,
        )) === true,
      );
    }

    console.log('\n[2] 单机开始（英雄选择）');
    const heroBtns = await cdp.count('#hero-pick [data-act="pick-hero"]');
    check('开始界面列出 3 个英雄', heroBtns === 3, String(heroBtns));
    check('每个英雄都有 SVG 图标', (await cdp.count('#hero-pick svg.art')) === 3, String(await cdp.count('#hero-pick svg.art')));
    check('默认选中烈焰术士', (await cdp.eval(`!!document.querySelector('#hero-pick [data-arg="pyro"].on')`)) === true);
    await cdp.clickEl('#hero-pick [data-arg="ranger"]');
    await sleep(220);
    check('点「游侠」后选中态切过去', (await cdp.eval(`!!document.querySelector('#hero-pick [data-arg="ranger"].on')`)) === true);
    await cdp.clickEl('#btn-start');
    await sleep(420);
    check('点击「单机开始」后开始界面关闭', (await cdp.hidden('#ov-start')) === true);
    check('进入备战', (await cdp.text('#st-phase')).startsWith('备战'), await cdp.text('#st-phase'));
    const heroPanel = await cdp.text('#sec-hero');
    check('英雄芯片显示游侠', heroPanel.includes('游侠'), heroPanel.slice(0, 40));
    // 技能按钮 0.14.0 起搬到英雄脚下（0.26.0），芯片里只剩头像与等级
    const dockText = await cdp.text('#skill-dock');
    check('技能组里的技能名跟着英雄换（多重射击 / 箭雨）', dockText.includes('多重射击') && dockText.includes('箭雨'), dockText.slice(0, 80));
    check('技能组还有大招（箭雨风暴）', dockText.includes('箭雨风暴'), dockText.slice(0, 80));
    check('芯片里不再显示攻击 / 击杀（按用户要求精简）', !heroPanel.includes('攻击') && !heroPanel.includes('击杀'), heroPanel.slice(0, 60));
    check('没选中任何东西时不弹窗', (await cdp.hidden('#sec-context')) === true);
    const picked = await cdp.eval(`JSON.parse(localStorage.getItem('td.profile') || '{}').hero`);
    check('英雄选择记进存档', picked === 'ranger', String(picked));
    check('起始金币 300', (await cdp.text('#st-gold')) === String(ECON.startGold), await cdp.text('#st-gold'));
    check('塔位 0 / 8', (await cdp.text('#st-slots')).startsWith('0 /'), await cdp.text('#st-slots'));
    check('单机不显示队友面板', (await cdp.hidden('#sec-team')) === true);
    check('单机不显示联机状态与离开按钮', (await cdp.hidden('#st-net')) === true && (await cdp.hidden('#btn-leave')) === true);
    const waveLabel1 = await cdp.text('#sec-wave');
    check('备战时预告显示本波（第 1 波）', waveLabel1.includes('本波敌人') && waveLabel1.includes('第 1 波'), waveLabel1.slice(0, 40));

    console.log('\n[3] 真实鼠标点击建塔');
    // 标准局塔位坐标（src/sim/map.js 的 MAP_DEFS.standard.slots，id 即下标）
    const SLOTS = [
      { x: 115, y: 65 }, { x: 115, y: 200 }, { x: 305, y: 190 }, { x: 155, y: 300 },
      { x: 305, y: 340 }, { x: 365, y: 475 }, { x: 365, y: 340 }, { x: 575, y: 340 },
      { x: 425, y: 215 }, { x: 630, y: 65 }, { x: 630, y: 200 }, { x: 835, y: 240 },
    ];
    const build = [
      { slot: 1, type: 'arrow' },
      { slot: 2, type: 'cannon' },
    ];
    for (const b of build) {
      const p = await cdp.toClient(MAP1, SLOTS[b.slot].x, SLOTS[b.slot].y);
      await cdp.click(p.x, p.y);
      await sleep(150);
      const ctx = await cdp.text('#sec-context');
      check(`点击塔位 ${b.slot + 1} 后旁边弹出建塔菜单`, ctx.includes('建塔') && ctx.includes(`塔位 ${b.slot + 1}`), ctx.slice(0, 40));
      check('建塔弹窗贴着那个塔位', await cdp.popupNear(MAP1, SLOTS[b.slot].x, SLOTS[b.slot].y));
      await cdp.clickEl(`[data-act="build"][data-arg="${b.type}"]`);
      await sleep(150);
    }
    const wantGold = ECON.startGold - TOWERS.arrow.cost - TOWERS.cannon.cost;
    check(`建两座塔后金币 = ${wantGold}`, (await cdp.text('#st-gold')) === String(wantGold), await cdp.text('#st-gold'));
    check('塔位计数变为 2', (await cdp.text('#st-slots')).startsWith('2 /'), await cdp.text('#st-slots'));

    console.log('\n[3a] 点已建的塔 → 塔信息面板');
    const t1 = await cdp.toClient(MAP1, SLOTS[1].x, SLOTS[1].y);
    await cdp.click(t1.x, t1.y);
    await sleep(150);
    const info = await cdp.text('#sec-context');
    check('显示箭塔信息与升级按钮', info.includes(TOWERS.arrow.name) && info.includes('升级到 Lv2'), info.slice(0, 60));

    console.log('\n[3b] 建塔菜单含 5 种塔（含辅助塔）');
    const p6 = await cdp.toClient(MAP1, SLOTS[6].x, SLOTS[6].y);
    await cdp.click(p6.x, p6.y);
    await sleep(150);
    const buildTypes = await cdp.eval(
      `Array.from(document.querySelectorAll('[data-act="build"]')).map(b => b.dataset.arg)`,
    );
    check('建塔菜单列出 5 种塔', buildTypes.length === 5, JSON.stringify(buildTypes));
    check('含辅助塔', buildTypes.includes('support'), JSON.stringify(buildTypes));
    // 0.17.0：狙击 / 电磁 / 传送陷阱要先抽到解锁卡，菜单里不能直接出现
    check(
      '建塔菜单不含未解锁的新塔',
      buildTypes.every((t) => ['arrow', 'cannon', 'ice', 'poison', 'support'].includes(t)),
      JSON.stringify(buildTypes),
    );
    check(
      '建塔菜单每项都有 SVG 图标',
      (await cdp.count('[data-act="build"] svg.art')) === 5,
      String(await cdp.count('[data-act="build"] svg.art')),
    );
    check(
      '波次预告带怪物 SVG 图标',
      (await cdp.count('#sec-wave .tag svg.art')) >= 1,
      String(await cdp.count('#sec-wave .tag svg.art')),
    );

    console.log('\n[3b1] 13 座塔（含 5 座配方塔）都有 1–6 级美术');
    {
      // 直接在页面里 import 美术库：新塔的图标如果缺图层，towerIcon 会返回空串
      const missing = await cdp.eval(`(async () => {
        const art = await import('/src/render/art.js');
        const cfg = await import('/src/sim/config.js');
        const bad = [];
        for (const t of cfg.TOWER_ORDER) {
          for (let lv = 1; lv <= 6; lv++) {
            if (!art.towerIcon(t, 34, lv)) bad.push(t + ':' + lv);
          }
        }
        return bad;
      })()`);
      check('13 座塔 × 6 级都有 SVG 图标', missing.length === 0, JSON.stringify(missing));
    }

    console.log('\n[3b2] 音效开关（真实鼠标）');
    await cdp.clickEl('#btn-sfx');
    await sleep(120);
    check('点一下音效关', (await cdp.text('#btn-sfx')) === '音效 关');
    await cdp.clickEl('#btn-sfx');
    await sleep(120);
    check('再点一下音效开', (await cdp.text('#btn-sfx')) === '音效 开');
    check('切换音效不报错', errors.length === 0, errors.join(' | '));

    console.log('\n[3c] 金币不足时建塔被拒');
    const iceBtn = await cdp.center('[data-act="build"][data-arg="ice"]');
    check('买不起的塔按钮被禁用', iceBtn && iceBtn.disabled === true);
    await cdp.click(iceBtn.x, iceBtn.y); // 真实点一下被禁用的按钮
    await sleep(150);
    check('点禁用按钮不扣金币', (await cdp.text('#st-gold')) === String(wantGold), await cdp.text('#st-gold'));
    check('塔位计数仍是 2', (await cdp.text('#st-slots')).startsWith('2 /'), await cdp.text('#st-slots'));
    await cdp.key('Escape');
    await sleep(120);

    console.log('\n[3d] 羁绊面板');
    check('强化抽屉里列出 7 个羁绊（含锻造）', (await cdp.count('#sec-owned .syn')) === 7);

    console.log('\n[4] 点击地面移动英雄');
    const ground = await cdp.toClient(MAP1, 600, 300);
    await cdp.click(ground.x, ground.y);
    await sleep(200);
    check('点击地面后弹窗关闭', (await cdp.hidden('#sec-context')) === true);
    check('移动英雄未报错', errors.length === 0, errors.join(' | '));

    console.log('\n[5] 空格提前开战');
    // 先把英雄挪到出怪口附近：大招射程 340，站太远的话开战瞬间够不到怪，
    // 下面的「点大招」就会变成一次没有目标的空点（那不是接线问题，是站位问题）。
    const park = await cdp.toClient(MAP1, 450, 180);
    await cdp.click(park.x, park.y);
    await sleep(1700);
    await cdp.key(' ');
    await sleep(400);
    check('进入战斗', (await cdp.text('#st-phase')).startsWith('战斗中'), await cdp.text('#st-phase'));

    // 大招：开战瞬间怪就在英雄射程里，点一下画布上的 R —— 它应该真的放出去并进入冷却。
    // 这是「按钮 → 指令 → sim → 界面」这条链路的端到端证据。
    console.log('\n[5b] 点大招（手动释放）');
    let ultState = 'never-clicked';
    const ultFired = await (async () => {
      for (let i = 0; i < 40; i++) {
        ultState = await cdp.eval(`(() => {
          const b = document.querySelector('#skill-dock .skill-btn.ult');
          if (!b) return 'no-btn';
          if (b.classList.contains('cooling')) return 'cooling';
          if (b.disabled) return 'disabled';
          b.click();
          return 'clicked';
        })()`);
        if (ultState === 'cooling') return true;
        await sleep(200);
      }
      return false;
    })();
    check('点大招后进入冷却（真的放出去了）', ultFired === true, `最后状态 ${ultState}`);
    check(
      '大招冷却里显示剩余秒数',
      (await cdp.eval(`document.querySelector('#skill-dock .skill-btn.ult .left').textContent.trim().length > 0`)) === true,
      await cdp.eval(`document.querySelector('#skill-dock .skill-btn.ult .left').textContent`),
    );

    // 0.25.2 的回归：陨石雨的第三颗要 1.25 秒后才落地，之前那段代码把「落地进度」算成了负数
    // → `ctx.arc` 抛 IndexSizeError → 主循环断掉 → 整个游戏卡死（用户实测「手机上开大直接卡死」）。
    // 这里跨过 1.25 秒再看两件事：帧数还在涨、没有渲染异常。
    {
      const f0 = Number(await cdp.eval(`document.getElementById('cv').dataset.frames || 0`));
      await sleep(1600);
      const f1 = Number(await cdp.eval(`document.getElementById('cv').dataset.frames || 0`));
      check('大招落地后画面没有卡死（帧号继续前进）', f1 - f0 > 30, `${f0} → ${f1}`);
      check(
        '大招落地后没有渲染异常',
        (await cdp.eval(`document.getElementById('cv').dataset.frameErrors || '0'`)) === '0',
        await cdp.eval(`document.getElementById('cv').dataset.frameErrors`),
      );
    }

    await cdp.clickEl('#btn-speed');
    await cdp.clickEl('#btn-speed');
    check('倍速切到 3×', (await cdp.text('#btn-speed')) === '3×', await cdp.text('#btn-speed'));

    console.log('\n[6] 等待第一波结束进入选卡');
    let supportBuilt = false;
    let drafted = false;
    for (let i = 0; i < 120; i++) {
      if ((await cdp.hidden('#ov-draft')) === false) {
        drafted = true;
        break;
      }
      if ((await cdp.hidden('#ov-end')) === false) break; // 基地被打穿，后面没法测
      // 有钱就顺手建辅助塔（走真实 UI），用来截图验证它的图形与信息面。
      if (!supportBuilt && (await cdp.text('#st-phase')).startsWith('备战')) {
        const gold = Number(await cdp.text('#st-gold'));
        if (gold >= TOWERS.support.cost) {
          const ps = await cdp.toClient(MAP1, SLOTS[6].x, SLOTS[6].y);
          await cdp.click(ps.x, ps.y);
          await sleep(120);
          const btn = await cdp.center('[data-act="build"][data-arg="support"]');
          if (btn && !btn.disabled) {
            await cdp.click(btn.x, btn.y);
            await sleep(150);
            supportBuilt = true;
            await cdp.shot('03b-support');
          } else {
            await cdp.key('Escape');
          }
        }
      }
      await sleep(400);
    }
    check('第一波结束后进入选卡', drafted);
    if (supportBuilt) {
      console.log('  · 已建成辅助塔');
      const ps = await cdp.toClient(MAP1, SLOTS[6].x, SLOTS[6].y);
      await cdp.click(ps.x, ps.y);
      await sleep(150);
      const sup = await cdp.text('#sec-context');
      check('辅助塔信息面板显示光环与产金', sup.includes('光环攻击') && sup.includes('每波产金'), sup.slice(0, 60));
    } else {
      console.log('  · 金币不够建辅助塔，跳过它的截图（不计入失败）');
    }

    if (drafted) {
      await sleep(300);
      await cdp.shot('04-draft');
      const waveLabel2 = await cdp.text('#sec-wave');
      check('选卡时预告显示下一波（第 2 波）', waveLabel2.includes('下一波预告') && waveLabel2.includes('第 2 波'), waveLabel2.slice(0, 40));

      const options = await cdp.eval(
        `Array.from(document.querySelectorAll('[data-act="pick"]')).map(b => b.dataset.arg)`,
      );
      check('选卡给出 3 个选项', options.length === 3, JSON.stringify(options));

      const tagInfo = await cdp.eval(`(() => {
        return Array.from(document.querySelectorAll('[data-act="pick"]')).map((el) => ({
          id: el.dataset.arg,
          shown: el.querySelectorAll('.pick-tags i').length,
          lockBtn: !!document.querySelector('[data-act="lock"][data-arg="' + el.dataset.arg + '"]'),
        }));
      })()`);
      check('每张卡都有锁定按钮', tagInfo.every((t) => t.lockBtn), JSON.stringify(tagInfo));
      check(
        '卡面标签数量与卡牌定义一致',
        tagInfo.every((t) => (CARD_BY_ID[t.id]?.tags.length ?? -1) === t.shown),
        JSON.stringify(tagInfo),
      );

      console.log('\n[6b] 锁定 / 取消锁定（真实鼠标）');
      const lockTarget = options[options.length - 1];
      const lockSel = `[data-act="lock"][data-arg="${lockTarget}"]`;
      await cdp.clickEl(lockSel);
      await sleep(250);
      check('点击后按钮变为「已锁定」', (await cdp.text(lockSel)).includes('已锁定'), await cdp.text(lockSel));
      await cdp.shot('04b-locked');
      await cdp.clickEl(lockSel);
      await sleep(250);
      check('再点一次取消锁定', (await cdp.text(lockSel)).includes('锁定到下次选卡'), await cdp.text(lockSel));

      console.log('\n[6c] 选卡（真实鼠标）');
      const chipsBefore = await cdp.count('#sec-owned .chip');
      await cdp.clickEl('[data-act="pick"]');
      await sleep(400);
      check('选卡后弹窗关闭', (await cdp.hidden('#ov-draft')) === true);
      check('已获得强化 +1', (await cdp.count('#sec-owned .chip')) === chipsBefore + 1);
      check('回到备战', (await cdp.text('#st-phase')).startsWith('备战'), await cdp.text('#st-phase'));
      await cdp.shot('05-next-prep');
    }

    // ── 商店（0.9.0，阶段四）：面板 / 图标 / 真实点击购买 ──
    console.log('\n[6d] 商店抽屉与购买');
    if ((await cdp.text('#st-phase')).startsWith('备战')) {
      // 0.26.0：商店是右缘的抽屉，要先点开才能点里面的按钮
      await cdp.clickEl('[data-act="drawer"][data-arg="shop"]');
      await sleep(250);
      const shopCount = await cdp.count('#sec-shop [data-act="buy"]');
      check('点开商店抽屉后货架出现', (await cdp.eval(`getComputedStyle(document.getElementById('sec-shop')).display !== 'none'`)) === true);
      // 0.19.0：货架 = 随机格（3）+ 常备格（1 张重铸秘卷）
      check('货架有 3 件随机 + 1 件常备商品', shopCount === SHOP.baseSlots + SHOP.alwaysItems.length, String(shopCount));
      check(
        '每件商品都有 SVG 图标',
        (await cdp.count('#sec-shop [data-act="buy"] svg.art')) === shopCount,
        String(await cdp.count('#sec-shop [data-act="buy"] svg.art')),
      );
      check(
        '每件商品都标了价格',
        (await cdp.eval(`Array.from(document.querySelectorAll('#sec-shop [data-act="buy"] .cost')).every(e => /\\d/.test(e.textContent))`)) === true,
      );
      check(
        '商店描述允许换行、没有被单行省略',
        (await cdp.eval(`Array.from(document.querySelectorAll('#sec-shop [data-act="buy"] .info small')).every((e) => {
          const s = getComputedStyle(e);
          return s.whiteSpace === 'normal' && s.textOverflow === 'clip' && e.scrollWidth <= e.clientWidth + 1 && e.scrollHeight <= e.clientHeight + 1;
        })`)) === true,
      );
      await cdp.shot('05b-shop');

      // 买得起就真买一件（优先买「不给金币」的商品，这样「金币减少」才是确定的）。
      // 备战第 2 波时手里通常只有几十金币，所以先卖两座塔换钱——这样任意一份货架上
      // 都必然有一件 ≤ 16 的商品（240 的只有两件，3 件货架不可能全是 240）。
      const readPick = () => cdp.eval(`(() => {
        const rows = Array.from(document.querySelectorAll('#sec-shop [data-act="buy"]'));
        const ok = rows.filter(r => !r.disabled && !r.dataset.item.startsWith('scroll'));
        const b = ok[0] || rows.find(r => !r.disabled);
        if (!b) return null;
        return { idx: b.dataset.arg, item: b.dataset.item, gold: Number(document.getElementById('st-gold').textContent) };
      })()`);
      let pick = await readPick();
      if (!pick) {
        for (const slot of [2, 1]) {
          const pt = await cdp.toClient(MAP1, SLOTS[slot].x, SLOTS[slot].y);
          await cdp.click(pt.x, pt.y);
          await sleep(150);
          await cdp.clickEl('[data-act="sell"]');
          await sleep(250);
        }
        // 0.49.8：点地图卖塔会收起商店浮层（避免压住塔弹窗），要重新打开才能继续购买
        if ((await cdp.eval(`document.getElementById('drawer-shop').classList.contains('open')`)) === false) {
          await cdp.clickEl('[data-act="drawer"][data-arg="shop"]');
          await sleep(250);
        }
        pick = await readPick();
      }
      if (pick) {
        await cdp.clickEl(`#sec-shop [data-act="buy"][data-arg="${pick.idx}"]`);
        await sleep(500);
        const after = Number(await cdp.text('#st-gold'));
        const isScroll = pick.item.startsWith('scroll') || pick.item === 'relic_echo';
        /**
         * 0.38.0：这里原来只在「买的是非秘卷」时断言一次，于是**每次跑的总断言条数会变**
         * （货架是随机上架的，考题系统改了随机流之后这次上的是秘卷 → 少一条）。
         * 改成两个分支都断言一次，条数就稳定了。
         */
        check(
          isScroll
            ? `买「${pick.item}」后金币为合法值（${pick.gold} → ${after}）`
            : `买「${pick.item}」后金币减少（${pick.gold} → ${after}）`,
          // 经济类秘卷抽到的卡可能立刻返还金币（例如 +120），不能假设买秘卷一定只扣钱
          isScroll ? after >= 0 : after < pick.gold,
          `${pick.gold} → ${after}`,
        );
        check('买过的商品显示售罄', (await cdp.text(`#sec-shop [data-act="buy"][data-arg="${pick.idx}"]`)).includes('售罄'));
        check('购买不报错', errors.length === 0, errors.join(' | '));
        await cdp.shot('05c-bought');
      } else {
        console.log('  · 卖塔后仍然买不起，跳过真实购买（不计入失败）');
        check('金币不足时所有购买按钮被禁用', (await cdp.eval(`Array.from(document.querySelectorAll('#sec-shop [data-act="buy"]')).every(b => b.disabled)`)) === true);
      }
    } else {
      console.log('  · 已不在备战阶段，跳过商店面板检查（不计入失败）');
    }

    // ── 单机：融合 → 拆解（0.45.0 · §4.6 第 6 条） ──
    console.log('\n[6e] 单机：融合 → 拆解');
    {
      // 重新开一局干净的：两座 Lv1 箭塔 → 融合 → 融合塔面板出现「拆解」→ 拆回两座
      await cdp.send('Page.navigate', { url: PAGE });
      await sleep(1200);
      await cdp.clickEl('#btn-start');
      await sleep(500);
      for (const slot of [0, 1]) {
        const pt = await cdp.toClient(MAP1, SLOTS[slot].x, SLOTS[slot].y);
        await cdp.click(pt.x, pt.y);
        await sleep(150);
        await cdp.clickEl('[data-act="build"][data-arg="arrow"]');
        await sleep(150);
      }
      check(
        '两座箭塔建好、金币剩 100',
        (await cdp.text('#st-slots')).startsWith('2 /'),
        await cdp.text('#st-slots'),
      );
      // 选第一座：同类型 Lv1 材料 → 面板里出现融合按钮
      const pA = await cdp.toClient(MAP1, SLOTS[0].x, SLOTS[0].y);
      await cdp.click(pA.x, pA.y);
      await sleep(250);
      check('同类型两座 Lv1 箭塔 → 面板出现融合按钮', (await cdp.count('#sec-context [data-act="fuse"]')) === 1, await cdp.text('#sec-context').then((t) => t.slice(0, 80)));
      await cdp.clickEl('#sec-context [data-act="fuse"]');
      await sleep(400);
      check('融合后塔位 1 / 8', (await cdp.text('#st-slots')).startsWith('1 /'), await cdp.text('#st-slots'));
      check('融合后面板显示 Lv2', (await cdp.waitFor(`(document.getElementById('sec-context').textContent || '').includes('Lv2')`, 2500)) === true);
      const fusedCtx = await cdp.text('#sec-context');
      check('融合塔面板出现「拆解」一栏', fusedCtx.includes('拆解'), fusedCtx.slice(0, 90));
      const diBtn = await cdp.eval(`(() => {
        const b = document.querySelector('#sec-context [data-act="dismantle"]');
        if (!b) return null;
        const r = b.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return { disabled: b.disabled, hit: hit ? (hit.closest('[data-act]')?.dataset.act || hit.tagName) : 'none' };
      })()`);
      check('拆解按钮可点且没被别的元素盖住', !!diBtn && diBtn.disabled === false && diBtn.hit === 'dismantle', JSON.stringify(diBtn));
      await cdp.shot('05d-dismantle-panel');
      await cdp.clickEl('#sec-context [data-act="dismantle"]');
      await sleep(400);
      check('拆解后回到两座塔', (await cdp.text('#st-slots')).startsWith('2 /'), await cdp.text('#st-slots'));
      await cdp.click(pA.x, pA.y);
      await sleep(250);
      check('拆解后的塔回到 Lv1', (await cdp.text('#sec-context')).includes('Lv1'), (await cdp.text('#sec-context')).slice(0, 60));
      check('拆解全程无报错', errors.length === 0, errors.slice(0, 3).join(' | '));
    }

    // ═══════════════ 第二部分：联机 ═══════════════
    console.log('\n[7] 联机：刷新页面后进大厅');
    await cdp.send('Page.navigate', { url: PAGE });
    await sleep(1200);
    await cdp.clickEl('#btn-online');
    await sleep(200);
    check('大厅浮层出现', (await cdp.hidden('#ov-lobby')) === false);

    await cdp.clickEl('#btn-create');
    const gotCode = await cdp.waitFor(
      `/^[A-Z0-9]{4}$/.test(document.getElementById('room-code').textContent.trim())`,
      6000,
      100,
    );
    const roomCode = await cdp.text('#room-code');
    check('创建房间后拿到 4 位房间号', gotCode && /^[A-Z0-9]{4}$/.test(roomCode), String(roomCode));
    check('进入房间视图', (await cdp.hidden('#lobby-room-view')) === false);
    await cdp.shot('06-room');

    // 0.31.0：房间选地图（默认标准单路）。这里选 2 路大图 —— 后面的坐标断言都基于它。
    check('房间里有地图选择（7 张单路图 + 3 张多路大图）', (await cdp.count('#room-map [data-act="pick-room-map"]')) === 10);
    check('默认选中标准单路', (await cdp.eval(`!!document.querySelector('#room-map [data-arg="standard"].on')`)) === true);
    await cdp.clickEl('#room-map [data-arg="swamp"]');
    await sleep(200);
    check('联机房间能选额外规则图（沼泽）', (await cdp.eval(`!!document.querySelector('#room-map [data-arg="swamp"].on')`)) === true);
    await cdp.clickEl('#room-map [data-arg="coop2"]');
    await sleep(350);
    check('选地图后高亮切过去', (await cdp.eval(`!!document.querySelector('#room-map [data-arg="coop2"].on')`)) === true);
    await cdp.shot('06b-room-map');

    console.log('\n[8] 队友加入（Node 端 WS 客户端）');
    const mate = await new Peer('队友').connect();
    peers.push(mate);
    mate.send({ t: 'hello', name: '队友', room: roomCode });
    const wMate = await mate.waitFor((m) => m.t === 'welcome', 4000, 'welcome');
    check('队友拿到 1 号座位', wMate.pid === 1, JSON.stringify(wMate));
    check('浏览器座位列表显示 2 人', (await cdp.waitFor(`document.querySelectorAll('#room-seats .seat').length === 2`, 4000)) === true);

    console.log('\n[9] 开始对局');
    await cdp.clickEl('#btn-room-start');
    const initMate = await mate.waitFor((m) => m.t === 'init', 4000, 'init');
    check('队友收到 init', initMate.players === 2 && initMate.you === 1, JSON.stringify(initMate));
    await sleep(600);
    check('大厅浮层关闭', (await cdp.hidden('#ov-lobby')) === true);
    const netLabel = await cdp.text('#st-net-text');
    check('顶部显示房间与人数', netLabel.includes(roomCode) && netLabel.includes('2 人'), netLabel);
    check('联机隐藏倍速 / 暂停 / 重开', (await cdp.hidden('#btn-speed')) === true && (await cdp.hidden('#btn-restart')) === true);
    check('联机显示离开房间', (await cdp.hidden('#btn-leave')) === false);
    // 面板要等下一帧 HUD 重绘才出现，所以等「最终出现」而不是查瞬时值（和塔位计数同一个坑）
    check('队友面板出现', (await cdp.waitFor(`!document.getElementById('sec-team').classList.contains('hidden')`, 3000)) === true);
    check('队友面板列出 2 名玩家', (await cdp.waitFor(`document.querySelectorAll('#sec-team .mate').length === 2`, 3000)) === true);
    const snap0 = mate.lastSnap();
    check('共享金币池 = 300 × 2', snap0 && snap0.gold === ECON.startGold * 2, `gold=${snap0 && snap0.gold}`);
    await cdp.shot('07-online-prep');

    // ── 0.28.0：手机上联机时左上角最容易挡住塔位，专门缩到手机视口验一遍 ──
    // （不存界面偏好 → 窗口一缩，默认档会自动从「标准」切到「紧凑」）
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await sleep(600);
    check(
      '手机联机：界面自动切到紧凑档',
      (await cdp.eval(`document.getElementById('app').dataset.ui`)) === 'compact',
      await cdp.eval(`document.getElementById('app').dataset.ui`),
    );
    check(
      '手机联机：队伍面板默认收起',
      (await cdp.eval(`document.getElementById('sec-team').classList.contains('fold')`)) === true,
    );
    check(
      '手机联机：队伍面板不压住状态条',
      (await cdp.eval(
        `(() => { const h = document.getElementById('hud').getBoundingClientRect();
                  const t = document.getElementById('sec-team').getBoundingClientRect();
                  return t.top >= h.bottom - 1; })()`,
      )) === true,
    );
    check(
      '手机联机：队伍面板不吃点击（不会挡住那一块的塔位）',
      (await cdp.eval(`getComputedStyle(document.getElementById('sec-team')).pointerEvents === 'none'`)) === true,
    );
    check(
      '手机联机：状态条折起「联机」行（点箭头才出来）',
      (await cdp.eval(
        `document.getElementById('hud').classList.contains('fold') && getComputedStyle(document.getElementById('st-net')).display === 'none'`,
      )) === true,
    );
    await cdp.shot('07b-online-phone'); // 收起态（默认）
    await cdp.clickEl('#sec-team .team-head');
    await sleep(250);
    check(
      '点队伍条展开队友详情',
      (await cdp.eval(
        `!document.getElementById('sec-team').classList.contains('fold') && document.querySelectorAll('#sec-team .mate').length === 2`,
      )) === true,
    );
    await cdp.shot('07c-online-phone-open');
    await cdp.clickEl('#sec-team .team-head');
    await sleep(200);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await sleep(600);

    console.log('\n[10] 浏览器建自己那路的塔 → 服务器权威状态');
    // 0 号座位 = 第 1 路 = 标准局坐标
    const own = await cdp.toClient(MAP2, SLOTS[1].x, SLOTS[1].y);
    await cdp.click(own.x, own.y);
    await sleep(200);
    await cdp.clickEl('[data-act="build"][data-arg="arrow"]');
    await mate.waitFor((m) => m.t === 'snap' && m.towers.length === 1, 5000, 'tower');
    const snap1 = mate.lastSnap();
    check('服务器上出现这座塔且归属 0 号', snap1.towers[0].owner === 0 && snap1.towers[0].slot === 1, JSON.stringify(snap1.towers[0]));
    check(`共享金币被扣到${ECON.startGold * 2 - TOWERS.arrow.cost}`, snap1.gold === ECON.startGold * 2 - TOWERS.arrow.cost, `gold=${snap1.gold}`);
    // 服务器快照先到、浏览器自己的副本后到，所以这里等「最终会同步」而不是查瞬时值
    check(
      '浏览器塔位计数同步为 1',
      (await cdp.waitFor(`(document.getElementById('st-slots').textContent || '').startsWith('1 /')`, 3000)) === true,
      await cdp.text('#st-slots'),
    );

    console.log('\n[11] 塔位共享：也能建到另一条路上（0.31.0）');
    // 第 2 路 = 合流图的镜像路（坐标直接问地图生成器，不再按 +540 平移）
    const other = await cdp.toClient(MAP2, LANE2_SLOT1.x, LANE2_SLOT1.y);
    await cdp.click(other.x, other.y);
    await sleep(250);
    check('点另一条路的塔位会弹出建塔菜单（不再有「只能建自己那路」的限制）', (await cdp.hidden('#sec-context')) === false);
    await cdp.clickEl('[data-act="build"][data-arg="arrow"]');
    await mate.waitFor((m) => m.t === 'snap' && m.towers.length === 2, 5000, 'tower2');
    const snap2 = mate.lastSnap();
    check('塔建在另一条路上、仍然记在 0 号名下', snap2.towers.some((t) => t.owner === 0 && t.lane === 1), JSON.stringify(snap2.towers.map((t) => [t.slot, t.lane, t.owner])));
    // 先到先得：同一个塔位不能再建一次（塔位 id 从刚建的那座塔上读，不写死）
    const builtSlot = (snap2.towers.find((t) => t.owner === 0 && t.lane === 1) || {}).slot;
    const occupied = await mate.cmd('build', [builtSlot, 'arrow']);
    check('同一个塔位不能重复建', occupied.ok === false && occupied.reason.includes('占用'), JSON.stringify(occupied));

    console.log('\n[11b] 融合（0.33.0）：两座自己的箭塔合成一座');
    // 现在 0 号名下有两座 Lv1 箭塔（分别在地图的两条路上），正好是一对合格的材料。
    const towerA = snap2.towers.find((t) => t.owner === 0 && t.lane === 0);
    const towerB = snap2.towers.find((t) => t.owner === 0 && t.lane === 1);
    check('赛前准备：0 号有两座 Lv1 箭塔', !!towerA && !!towerB && towerA.level === 1 && towerB.level === 1);
    // 别人不能拿我的塔当材料（服务器按连接身份填 pid，客户端伪造不了）
    const steal = await mate.cmd('fuse', [towerA.id, towerB.id]);
    check('队友不能融我的塔', steal.ok === false && steal.reason.includes('自己的塔'), JSON.stringify(steal));
    // 点自己的塔 → 弹窗里应该有融合按钮，并且**写明亏损**
    const ta = await cdp.toClient(MAP2, SLOTS[1].x, SLOTS[1].y);
    await cdp.click(ta.x, ta.y);
    await sleep(250);
    const fuseCtx = await cdp.text('#sec-context');
    check('塔信息面板出现「融合」一栏', fuseCtx.includes('融合') && fuseCtx.includes('腾 1 塔位'), fuseCtx.slice(0, 80));
    check('融合预览写明亏损（−20%）', fuseCtx.includes('20%'), fuseCtx.slice(0, 120));
    check('融合预览写明「3 级质变提前」', fuseCtx.includes('质变提前'), fuseCtx.slice(0, 120));
    // 按钮真的可点：不能被别的浮件盖住、也不能是 disabled（手机上这条尤其容易翻车）
    const fuseBtn = await cdp.eval(`(() => {
      const b = document.querySelector('[data-act="fuse"]');
      if (!b) return { none: true };
      const r = b.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return {
        disabled: b.disabled,
        rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)],
        hit: hit ? (hit.closest('[data-act]')?.dataset.act || hit.id || hit.tagName) : 'none',
        arg: b.dataset.arg, arg2: b.dataset.arg2,
      };
    })()`);
    check('融合按钮可点且没被别的元素盖住', !fuseBtn.none && fuseBtn.disabled === false && fuseBtn.hit === 'fuse', JSON.stringify(fuseBtn));
    check('融合按钮带着两座塔的 id', Number(fuseBtn.arg) > 0 && Number(fuseBtn.arg2) > 0, JSON.stringify(fuseBtn));
    await cdp.shot('08b-fuse-panel'); // 融合弹窗（含亏损预览）——给人看的一帧
    await cdp.eval(`document.querySelector('[data-act="fuse"]').scrollIntoView({ block: 'center' })`);
    await sleep(150);
    await cdp.clickEl('[data-act="fuse"]');
    // ⚠️ 必须用 waitNew 而不是 waitFor：waitFor 扫的是**全部历史消息**，
    // 而「只有 1 座塔」这个条件在 [10] 建完第一座塔时就已经出现过，会立刻匹配到旧快照。
    await mate.waitNew((m) => m.t === 'snap' && m.towers.length === 1, 5000, 'fused');
    await mate.waitFor((m) => m.t === 'snap' && m.towers.length === 1, 5000, 'fused');
    const snapF = mate.lastSnap();
    const ft = snapF.towers[0];
    check('服务器上只剩一座塔', snapF.towers.length === 1);
    check('结果塔升到 Lv2 · 融合 1 层', ft.level === 2 && ft.fused === 1, JSON.stringify(ft));
    check('累计投入 = 两座之和（200）', ft.invested === TOWERS.arrow.cost * 2, String(ft.invested));
    check('融合不花钱', snapF.gold === snap2.gold, `${snap2.gold} → ${snapF.gold}`);
    check(
      '浏览器塔位计数同步为 1',
      (await cdp.waitFor(`(document.getElementById('st-slots').textContent || '').startsWith('1 /')`, 3000)) === true,
      await cdp.text('#st-slots'),
    );

    console.log('\n[11c] 跨人融合（0.45.0）：拆解 → 请求 → 同意 → 快照');
    {
      // 先拆解 0 号刚融出来的那座 Lv2 箭塔 → 变回两座 Lv1 箭塔（顺带验证联机里的拆解按钮）
      const tF = await cdp.toClient(MAP2, SLOTS[1].x, SLOTS[1].y);
      await cdp.click(tF.x, tF.y);
      await sleep(300);
      check('联机：融合塔面板出现「拆解」', (await cdp.text('#sec-context')).includes('拆解'), (await cdp.text('#sec-context')).slice(0, 80));
      await cdp.clickEl('#sec-context [data-act="dismantle"]');
      await mate.waitNew((m) => m.t === 'snap' && m.towers.filter((t) => t.owner === 0).length === 2, 5000, 'dismantled');
      await sleep(150);
      const snapD = mate.lastSnap();
      check(
        '联机：拆解后 0 号名下两座 Lv1 箭塔',
        snapD.towers.filter((t) => t.owner === 0).length === 2 &&
          snapD.towers.filter((t) => t.owner === 0).every((t) => t.level === 1 && t.type === 'arrow'),
        JSON.stringify(snapD.towers.map((t) => [t.slot, t.owner, t.type, t.level])),
      );

      // 队友在空位建一座冰塔（配方：箭 + 冰 = 霜矢塔）
      const iceSlot = MAP2I.lanes[0].slots[2];
      const iceBuild = await mate.cmd('build', [iceSlot.id, 'ice']);
      check('队友建冰塔成功', iceBuild.ok === true, JSON.stringify(iceBuild));
      await mate.waitFor((m) => m.t === 'snap' && m.towers.some((t) => t.owner === 1 && t.type === 'ice'), 5000, 'ice');
      check(
        '快照里的冰塔位置与地图定义一致',
        !!mate.lastSnap().towers.find((t) => t.owner === 1 && t.type === 'ice' && t.slot === iceSlot.id),
        JSON.stringify(mate.lastSnap().towers.map((t) => [t.slot, t.type, t.owner])),
      );

      // 浏览器点队友的冰塔：应当出现「跨人融合 / 请求融合」
      // 先取消选中：拆解后塔面板还开着，它可能盖住这个塔位（点下去会落在面板上）
      await cdp.key('Escape');
      await sleep(150);
      const icePt = await cdp.toClient(MAP2, iceSlot.x, iceSlot.y);
      await cdp.click(icePt.x, icePt.y);
      await sleep(300);
      const crossCtx = await cdp.text('#sec-context');
      check('点队友的塔出现「跨人融合」', crossCtx.includes('跨人融合') && crossCtx.includes('请求融合'), crossCtx.slice(0, 120));
      check(
        '跨人融合按钮存在且可点',
        (await cdp.eval(`(() => { const b = document.querySelector('#sec-context [data-act="requestFuse"]'); return !!b && b.disabled === false; })()`)) === true,
      );
      await cdp.shot('08c-cross-fuse-panel');
      await cdp.clickEl('#sec-context [data-act="requestFuse"]');
      await mate.waitFor((m) => m.t === 'snap' && Array.isArray(m.fuseReq) && m.fuseReq.length === 1, 5000, 'fuseReq');
      const reqId = mate.lastSnap().fuseReq[0].id;
      check('服务器上出现待回应请求（发给 1 号）', mate.lastSnap().fuseReq[0].to === 1, JSON.stringify(mate.lastSnap().fuseReq));
      const goldBeforeCross = mate.lastSnap().gold;
      const combine = await mate.cmd('respondFuse', [reqId, 1]);
      check('队友同意跨人融合', combine.ok === true, JSON.stringify(combine));
      await mate.waitFor((m) => m.t === 'snap' && m.towers.some((t) => t.type === 'frostarrow' && t.owner === 0), 5000, 'frostarrow');
      const snapC = mate.lastSnap();
      const fa = snapC.towers.find((t) => t.type === 'frostarrow');
      check('快照：结果塔归发起者且是配方塔', fa && fa.owner === 0 && fa.crafted === true, JSON.stringify(fa));
      check('快照：跨人融合塔记录队友 id（客户端要合并两人的卡）', fa && fa.crossFrom === 1, JSON.stringify(fa?.crossFrom));
      // 塔信息面板要能说清「这座塔吃了两张图纸」
      await cdp.key('Escape');
      await sleep(120);
      const faPt = await cdp.toClient(MAP2, MAP2I.slots[fa.slot].x, MAP2I.slots[fa.slot].y);
      await cdp.click(faPt.x, faPt.y);
      await sleep(250);
      const faCtx = await cdp.text('#sec-context');
      check('跨人融合塔面板标明「协锻 / 共享塔卡」', faCtx.includes('协锻') && faCtx.includes('共享塔卡'), faCtx.slice(0, 160));
      await cdp.key('Escape');
      await sleep(120);
      check('快照：被吞的冰塔消失', !snapC.towers.some((t) => t.owner === 1 && t.type === 'ice'));
      check(
        '快照：70% 造价进共享金币池',
        snapC.gold === goldBeforeCross + Math.round(TOWERS.ice.cost * 0.7),
        `${goldBeforeCross} → ${snapC.gold}`,
      );
      check(
        '快照：协锻（对方本局商店 9 折）',
        Math.abs(snapC.players[1].mods.shop.priceMul - 0.9) < 1e-9,
        String(snapC.players[1].mods.shop.priceMul),
      );

      // 反向：队友发起（他的冰塔 + 我的箭塔）→ 浏览器在塔面板里看到请求并点「同意」
      // ⚠️ 这里不能用「历史里存在冰塔」的 waitFor —— 第一座冰塔早就出现过，会立刻命中旧消息；
      // 用 tick 递增的条件保证等到的是**这次建造之后**的快照。
      const tickBeforeIce2 = mate.lastSnap().tick;
      const ice2 = await mate.cmd('build', [iceSlot.id, 'ice']);
      check('队友再建一座冰塔', ice2.ok === true, JSON.stringify(ice2));
      await mate.waitFor(
        (m) => m.t === 'snap' && m.tick > tickBeforeIce2 && m.towers.some((t) => t.owner === 1 && t.type === 'ice'),
        5000,
        'ice2',
      );
      const snapB = mate.lastSnap();
      const myArrow = snapB.towers.find((t) => t.owner === 0 && t.type === 'arrow');
      const hisIce = snapB.towers.find((t) => t.owner === 1 && t.type === 'ice');
      check('反向跨人融合的材料就位', !!myArrow && !!hisIce, JSON.stringify(snapB.towers.map((t) => [t.owner, t.type, t.slot])));
      const tickBeforeReq2 = mate.lastSnap().tick;
      const req2 = await mate.cmd('requestFuse', [hisIce.id, myArrow.id]);
      check('队友发起跨人融合请求', req2.ok === true, JSON.stringify(req2));
      await mate.waitFor(
        (m) => m.t === 'snap' && m.tick > tickBeforeReq2 && Array.isArray(m.fuseReq) && m.fuseReq.length === 1,
        5000,
        'fuseReq2',
      );
      await sleep(300);
      // 浏览器点自己的箭塔打开塔面板：应当出现「收到融合请求」+ 同意 / 拒绝
      const arrowSlot = MAP2I.slots[myArrow.slot];
      const arrowPt = await cdp.toClient(MAP2, arrowSlot.x, arrowSlot.y);
      await cdp.click(arrowPt.x, arrowPt.y);
      await sleep(300);
      const inCtx = await cdp.text('#sec-context');
      check('浏览器看到「收到融合请求」', inCtx.includes('收到融合请求') && inCtx.includes('同意') && inCtx.includes('拒绝'), inCtx.slice(0, 140));
      const goldBeforeIncoming = mate.lastSnap().gold;
      await cdp.shot('08d-incoming-request');
      await cdp.clickEl('#sec-context [data-act="respondFuse"][data-arg2="1"]');
      await mate.waitFor((m) => m.t === 'snap' && m.towers.some((t) => t.owner === 1 && t.type === 'frostarrow'), 5000, 'incoming accepted');
      const snapI = mate.lastSnap();
      check(
        '浏览器点「同意」→ 服务器生效（结果归队友、我的箭塔被吞）',
        snapI.towers.some((t) => t.owner === 1 && t.type === 'frostarrow') && !snapI.towers.some((t) => t.owner === 0 && t.type === 'arrow'),
        JSON.stringify(snapI.towers.map((t) => [t.owner, t.type])),
      );
      check(
        '快照：我被吞的箭塔 70% 造价进了共享池',
        snapI.gold === goldBeforeIncoming + Math.round(TOWERS.arrow.cost * 0.7),
        `${goldBeforeIncoming} → ${snapI.gold}`,
      );
      check(
        '快照：我拿到协锻（本局商店 9 折）',
        Math.abs(snapI.players[0].mods.shop.priceMul - 0.9) < 1e-9,
        String(snapI.players[0].mods.shop.priceMul),
      );

      // 0.50.0：两座已经是配方塔的融合塔也能跨人同类请求（不再只能配方）
      await cdp.key('Escape');
      await sleep(150);
      const mateF = snapI.towers.find((t) => t.owner === 1 && t.type === 'frostarrow');
      const mateFPt = await cdp.toClient(MAP2, MAP2I.slots[mateF.slot].x, MAP2I.slots[mateF.slot].y);
      await cdp.click(mateFPt.x, mateFPt.y);
      await sleep(300);
      const sameCtx = await cdp.text('#sec-context');
      check('已融合配方塔也出现同类跨人请求', sameCtx.includes('跨人融合') && sameCtx.includes('同类'), sameCtx.slice(0, 140));
      check(
        '同类跨人请求按钮可点',
        (await cdp.eval(`(() => { const b = document.querySelector('#sec-context [data-act="requestFuse"]'); return !!b && b.disabled === false; })()`)) === true,
      );
      const tickBeforeSame = mate.lastSnap().tick;
      await cdp.clickEl('#sec-context [data-act="requestFuse"]');
      await mate.waitFor(
        (m) => m.t === 'snap' && m.tick > tickBeforeSame && Array.isArray(m.fuseReq) && m.fuseReq.some((r) => r.mode === 'same'),
        5000,
        'sameFuseReq',
      );
      const sameReq = mate.lastSnap().fuseReq.find((r) => r.mode === 'same');
      check('服务器同类请求 mode=same 且没有 recipe', sameReq.mode === 'same' && sameReq.recipe === null, JSON.stringify(sameReq));
      const sameAccept = await mate.cmd('respondFuse', [sameReq.id, 1]);
      check('队友同意同类跨人融合', sameAccept.ok === true, JSON.stringify(sameAccept));
      await mate.waitFor(
        (m) => m.t === 'snap' && m.tick > tickBeforeSame && m.towers.some((t) => t.owner === 0 && t.type === 'frostarrow' && t.level === 2 && t.fused === 1),
        5000,
        'sameAccepted',
      );
      const snapS = mate.lastSnap();
      const sf = snapS.towers.find((t) => t.owner === 0 && t.type === 'frostarrow');
      check(
        '同类跨人：两座配方塔合成 Lv2 / 融合 1 层',
        sf && sf.level === 2 && sf.fused === 1 && sf.crafted === true && sf.crossFrom === 1,
        JSON.stringify(sf),
      );
      check('同类跨人：队友那座配方塔消失', !snapS.towers.some((t) => t.owner === 1 && t.type === 'frostarrow'));
      check('跨人融合全程无报错', errors.length === 0, errors.slice(0, 3).join(' | '));
    }

    console.log('\n[12] 浏览器移动英雄 → 服务器生效');
    const g2 = await cdp.toClient(MAP2, 600, 300);
    await cdp.click(g2.x, g2.y);
    await mate.waitFor((m) => {
      const h = m.players && m.players[0] && m.players[0].hero;
      return m.t === 'snap' && h && Math.abs(h.tx - 600) < 2 && Math.abs(h.ty - 300) < 2;
    }, 5000, 'hero move');
    check('服务器上 0 号英雄目标点已更新', true);

    console.log('\n[13] 双方就绪 → 开战');
    await cdp.clickEl('[data-act="ready"]');
    await sleep(300);
    const snap3 = mate.lastSnap();
    check('只有浏览器一方就绪时不开战', snap3.phase === 'prep' && snap3.players[0].ready === true, `phase=${snap3.phase}`);
    const r = await mate.cmd('readyUp', []);
    check('队友就绪指令成功', r.ok === true, JSON.stringify(r));
    await mate.waitFor((m) => m.t === 'snap' && m.phase === 'combat', 8000, 'combat');
    check('全员就绪后进入战斗', (await cdp.waitFor(`document.getElementById('st-phase').textContent.startsWith('战斗中')`, 5000)) === true);
    await cdp.shot('08-online-combat');

    console.log('\n[14] 观战');
    const spec = await new Peer('观战').connect();
    peers.push(spec);
    spec.send({ t: 'hello', spectate: true, room: roomCode });
    const wSpec = await spec.waitFor((m) => m.t === 'welcome', 4000, 'spectate welcome');
    check('观战者身份正确', wSpec.role === 'spectator');
    const initSpec = await spec.waitFor((m) => m.t === 'init', 4000, 'spectate init');
    check('中途观战也能拿到 init（you = -1）', initSpec.you === -1, JSON.stringify(initSpec));
    await spec.waitFor((m) => m.t === 'snap', 4000, 'spectate snap');
    spec.send({ t: 'cmd', id: 77, name: 'build', args: [0, 'arrow'] });
    const specErr = await spec.waitFor((m) => m.t === 'error', 4000, 'spectate cmd');
    check('观战者不能发指令', specErr.reason.includes('还没有加入房间'), JSON.stringify(specErr));

    console.log('\n[15] 离开房间');
    await cdp.clickEl('#btn-leave');
    await sleep(400);
    check('回到大厅', (await cdp.hidden('#ov-lobby')) === false);
    check('联机状态栏隐藏', (await cdp.hidden('#st-net')) === true);

    console.log('\n[16] 全流程无报错');
    check('window.__td 始终不存在', (await cdp.eval(`typeof window.__td`)) === 'undefined');
    check('控制台无 error / 未捕获异常', errors.length === 0, errors.slice(0, 3).join(' | '));

    // ── 0.49.1：状态难以自然撞上的三块 HUD（遗物三选一 / 卡重铸 / Boss 掉落）──
    // 需要一个能稳定预置「pendingRelic / 两张同稀有度卡 / lastLoot」的页面。
    // tools/hud-harness.html 用**真实 Game + 真实 Hud**、只通过 DOM 点击操作，
    // 不碰主流程（主页面依然没有任何 window 状态）。
    console.log('\n[16b] HUD 面板接线：遗物三选一 / 卡重铸 / Boss 掉落');
    {
      await cdp.send('Page.navigate', { url: `${BASE}/tools/hud-harness.html` });
      await sleep(900);
      check('测试台构造了真实 Game + Hud', (await cdp.eval(`!!window.__hudHarness && !!window.__hudHarness.game && !!window.__hudHarness.hud`)) === true);
      const waveText = await cdp.text('#sec-wave');
      check('Boss 掉落明细出现在波次预告', waveText.includes('Boss 掉落') && waveText.includes('融合核心'), waveText.slice(0, 140));
      // 遗物三选一
      const pickCount = await cdp.count('#sec-wave [data-act="pickRelic"]');
      check('遗物三选一列出 3 个候选', pickCount === 3, String(pickCount));
      const pickId = await cdp.eval(`document.querySelector('#sec-wave [data-act="pickRelic"]').dataset.arg`);
      await cdp.clickEl('#sec-wave [data-act="pickRelic"]');
      await sleep(220);
      check(
        '点一个遗物后写进状态',
        (await cdp.eval(`window.__hudHarness.game.relics.length === 1 && window.__hudHarness.game.relics[0] === ${JSON.stringify(pickId)}`)) === true,
        pickId,
      );
      check('选完三选一按钮消失', (await cdp.count('#sec-wave [data-act="pickRelic"]')) === 0);
      const ownedText1 = await cdp.text('#sec-owned');
      check(
        '已获得强化里列出遗物（规则 + 代价）',
        (await cdp.count('#sec-owned .relic')) === 1 && ownedText1.includes('代价'),
        ownedText1.slice(0, 160),
      );
      // 卡重铸
      check('两张同稀有度卡 → 出现重铸按钮', (await cdp.count('#sec-owned [data-act="reforge"]')) === 1, ownedText1.slice(0, 140));
      const before = await cdp.eval(
        `({ rerolls: window.__hudHarness.game.players[0].rerolls, reforges: window.__hudHarness.game.players[0].reforges || 0, hasSharp: !!window.__hudHarness.game.owned.sharp })`,
      );
      await cdp.clickEl('#sec-owned [data-act="reforge"]');
      await sleep(260);
      const after = await cdp.eval(
        `({ rerolls: window.__hudHarness.game.players[0].rerolls, reforges: window.__hudHarness.game.players[0].reforges || 0, hasSharp: !!window.__hudHarness.game.owned.sharp })`,
      );
      check('重铸消耗 1 次重随', after.rerolls === before.rerolls - 1, `${before.rerolls} → ${after.rerolls}`);
      check('重铸计数 +1', after.reforges === before.reforges + 1, `${before.reforges} → ${after.reforges}`);
      check('重铸消耗掉原卡', before.hasSharp === true && after.hasSharp === false, JSON.stringify([before.hasSharp, after.hasSharp]));
      check(
        '面板刷新出新的重随次数',
        (await cdp.text('#sec-owned')).includes(`重随 ${after.rerolls} 次`),
        (await cdp.text('#sec-owned')).slice(0, 80),
      );
      await cdp.shot('09b-hud-harness');
      check('测试台全程无报错', errors.length === 0, errors.slice(0, 3).join(' | '));
    }

    // ── 专精分支（0.51.0 · §4.8）：真实 Hud 面板的点选与锁定 + 移动端不溢出 ──
    console.log('\n[16c] HUD 专精分支：P3 二选一 / 选定锁定 / 390px 不溢出');
    {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
      await cdp.send('Page.navigate', { url: `${BASE}/tools/hud-harness.html` });
      await sleep(900);
      check(
        'P3 未选专精时面板列出两条路线',
        (await cdp.count('#sec-context [data-act="pickBranch"]')) === 2,
        String(await cdp.count('#sec-context [data-act="pickBranch"]')),
      );
      const branchText = await cdp.text('#sec-context');
      check('面板写明选定后本局永久锁定', branchText.includes('专精二选一') && branchText.includes('永久锁定'), branchText.slice(0, 100));
      check(
        '390px 宽度下专精面板与按钮都在视口内',
        await cdp.eval(`(() => {
          const r = document.getElementById('sec-context').getBoundingClientRect();
          const bs = [...document.querySelectorAll('#sec-context [data-act="pickBranch"]')].map((b) => b.getBoundingClientRect());
          return r.left >= -1 && r.right <= innerWidth + 1 && r.height > 0 && bs.length === 2 &&
            bs.every((b) => b.left >= -1 && b.right <= innerWidth + 1 && b.height > 0) &&
            document.documentElement.scrollWidth <= innerWidth + 1;
        })()`),
      );
      await cdp.clickEl('#sec-context [data-act="pickBranch"][data-arg2="pierce"]');
      await sleep(280);
      const picked = await cdp.eval(`(() => {
        const g = window.__hudHarness.game, t = window.__hudHarness.branchTower;
        return { branch: t.branch, crit: g.towerStats(t).critChance, buttons: document.querySelectorAll('#sec-context [data-act="pickBranch"]').length, text: document.getElementById('sec-context').textContent };
      })()`);
      check('真实点选把专精写进 Game', picked.branch === 'pierce', JSON.stringify(picked).slice(0, 120));
      check('点选后立即获得分支数值（暴击 12%）', picked.crit === 0.12, String(picked.crit));
      check('选定后二选一按钮消失，不提供重选入口', picked.buttons === 0, String(picked.buttons));
      check('选定后面板展示专精名称与效果', picked.text.includes('专精') && picked.text.includes('穿甲') && picked.text.includes('暴击'), picked.text.slice(0, 120));
      await cdp.shot('10-branch-panel-mobile');
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      await sleep(240);
      await cdp.shot('10b-branch-panel-desktop');
      check('专精面板环节无控制台报错', errors.length === 0, errors.slice(0, 3).join(' | '));
    }

    // ── 配方塔变种（0.52.0 · §4.8.9）：真实 Hud 展示源专精组合名称与效果 ──
    console.log('\n[16d] HUD 配方塔变种：名称 / 效果 / 390px 面板');
    {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
      await cdp.send('Page.navigate', { url: `${BASE}/tools/hud-harness.html` });
      await sleep(900);
      await cdp.eval(`window.__hudHarness.showVariant(); document.getElementById('sec-context').scrollIntoView({ block: 'start' }); window.scrollBy(0, -8);`);
      await sleep(280);
      const variantText = await cdp.text('#sec-context');
      check('变种面板标题显示配方名 + 变种名（霜矢塔 · 霜爆连珠）', variantText.includes('霜矢塔 · 霜爆连珠'), variantText.slice(0, 120));
      check('变种面板列出「配方变种」效果与描述', variantText.includes('配方变种') && variantText.includes('40% 霜箭') && variantText.includes('20% / 1s 减速'), variantText.slice(0, 220));
      check('变种面板仍显示经典固定 3 级质变作为基线', variantText.includes('3 级质变') && variantText.includes('减速上限 30% → 50%'), variantText.slice(0, 220));
      check('变种塔不出现专精二选一按钮', (await cdp.count('#sec-context [data-act="pickBranch"]')) === 0, String(await cdp.count('#sec-context [data-act="pickBranch"]')));
      check(
        '390px 宽度下变种面板不溢出',
        await cdp.eval(`(() => {
          const r = document.getElementById('sec-context').getBoundingClientRect();
          return r.left >= -1 && r.right <= innerWidth + 1 && r.height > 0;
        })()`),
      );
      await cdp.shot('11-recipe-variant-mobile');
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      await sleep(200);
      check('配方变种面板环节无控制台报错', errors.length === 0, errors.slice(0, 3).join(' | '));
    }

    // ═══════════════ 第三部分：局外成长的「结算 → 存档」闭环 ═══════════════
    //
    // 前面 [1b] 只验证了「读档 → 购买 → 开局加成」。这一节验证反方向：
    // 真的打输一局（不建塔、不操作，让怪漏过去），终局浮层要显示本局星尘。
    // 并且 localStorage 里的星尘要真的增加。
    // 用「输」而不是「赢」：10 波打赢要 2 分钟以上，输只要 1–2 波。
    console.log('\n[17] 打完一局 → 星尘入账（用失败局，快）');
    await cdp.eval(`localStorage.removeItem('td.profile')`);
    await cdp.send('Page.navigate', { url: PAGE });
    await sleep(1200);
    await cdp.clickEl('#btn-start');
    await sleep(300);
    await cdp.clickEl('#btn-speed');
    await cdp.clickEl('#btn-speed'); // 3×
    // 单机选卡不计时：不点选卡的话游戏会停在选卡界面，所以循环里要顺手把卡选掉。
    // 不建塔 + 只选卡 → 3–4 波内必然漏穿 20 点基地血（怪物要走完 1770px 才算漏）。
    const t0 = Date.now();
    let picks = 0;
    while (Date.now() - t0 < 180000) {
      if ((await cdp.hidden('#ov-end')) === false) break;
      if ((await cdp.hidden('#ov-draft')) === false) {
        await cdp.clickEl('[data-act="pick"]');
        picks += 1;
        await sleep(250);
        continue;
      }
      await sleep(300);
    }
    const ended = (await cdp.hidden('#ov-end')) === false;
    check('不建塔会输，终局浮层弹出', ended, `选了 ${picks} 次卡，仍未见终局`);
    if (ended) {
      const endText = await cdp.text('#ov-end');
      check('失败结算显示「倒在了第 N 波」', endText.includes('倒在了第'), endText.slice(0, 40));
      check('终局显示本局星尘', endText.includes('本局星尘'), endText.slice(0, 80));
      const stored = await cdp.eval(`JSON.parse(localStorage.getItem('td.profile') || 'null')`);
      check('星尘已写入存档', !!stored && stored.stardust > 0, JSON.stringify(stored));
      check('存档记录了 1 局', !!stored && stored.games === 1, JSON.stringify(stored));
      await cdp.shot('09-meta-end');

      // ── 终局的出路（0.27.0）──
      // 之前终局只有「再来一局」，想换英雄 / 地图只能刷新页面。
      check('终局有「再来一局」', (await cdp.hidden('#btn-again')) === false);
      check('终局有「回主菜单」', (await cdp.hidden('#btn-to-menu')) === false);
      check('单机终局不显示「离开房间」', (await cdp.hidden('#btn-end-leave')) === true);
      await cdp.clickEl('#btn-to-menu');
      await sleep(600);
      check('点「回主菜单」回到开始界面', (await cdp.hidden('#ov-start')) === false);
      check('回主菜单后终局浮层关掉', (await cdp.hidden('#ov-end')) === true);
      check('回主菜单后技能坞隐藏（已经不在局里）', (await cdp.hidden('#skill-dock')) === true);
      check(
        '回主菜单后能重新选英雄 / 地图 / 模式',
        (await cdp.count('#hero-pick [data-act="pick-hero"]')) === 3 &&
          (await cdp.count('#map-pick [data-act="pick-map"]')) === 7 &&
          (await cdp.count('#mode-pick [data-act="pick-mode"]')) === 3,
      );
      // 换图 + 换英雄再开一局：证明「回主菜单」不是只把浮层关掉而已
      await cdp.clickEl('#map-pick [data-arg="crossroads"]');
      await sleep(220);
      await cdp.clickEl('#hero-pick [data-arg="ranger"]');
      await sleep(220);
      await cdp.clickEl('#btn-start');
      await sleep(600);
      check('换图换英雄后能直接开新局', (await cdp.hidden('#ov-start')) === true);
      check(
        '新局用的是刚选的英雄（游侠）',
        (await cdp.text('#sec-hero')).includes('游侠'),
        await cdp.text('#sec-hero'),
      );
      check('新局里技能坞又回来了', (await cdp.hidden('#skill-dock')) === false);
      check('回主菜单再开局全程无报错', errors.length === 0, errors.slice(0, 3).join(' | '));
    }

    ws.close();
  } finally {
    for (const p of peers) p.close();
    proc.kill();
    server.kill();
    await sleep(300);
    await rm(profile, { recursive: true, force: true }).catch(() => {});
  }

  console.log(`\n截图输出：${SHOTS}/`);
  if (failures.length) {
    console.log(`\n失败 ${failures.length} 项：${failures.join(' | ')}\n`);
    process.exit(1);
  }
  console.log('\n全部通过\n');
}

main().catch((e) => {
  console.error('\n端到端测试出错：', e.message);
  process.exit(1);
});
