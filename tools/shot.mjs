// 截图工具：起服务器 + 无头 Chrome，按顺序执行「执行脚本 / 等待 / 截图」。
//
// 美术改动必须**看着**验收，所以单独留了这个工具（e2e 只验行为，不看长相）。
//
// 用法：
//   node tools/shot.mjs --url /tools/art-gallery.html --shot gallery
//   node tools/shot.mjs --url / --wait 800 \
//        --eval "document.getElementById('btn-start').click()" --wait 400 --shot prep
//
// 参数（除 --url / --size / --out 外，其余按出现顺序执行）：
//   --url <路径或完整 URL>   页面（默认 /）
//   --size <宽>x<高>         视口（默认 1440x900）
//   --out <目录>             截图输出目录（默认 shots）
//   --eval <js>              在页面里执行一段脚本
//   --wait <毫秒>            等待
//   --bot <毫秒>             注入一个单机自动打牌的 bot 并跑这么久（美术验收用）
//   --fps <毫秒>             统计这段时间的平均帧间隔（检查美术有没有拖慢渲染）
//   --shot <名字>            截图到 <out>/<名字>.png
//
// 零依赖：Node 内置 WebSocket + 本机 Chrome（可用 CHROME_PATH 指定）。

import { spawn } from 'node:child_process';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { MAP_DEFS } from '../src/sim/map.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PORT = Number(process.env.TD_PORT) || 5189;
const BASE = `http://127.0.0.1:${PORT}`;
const CDP_PORT = 9345;
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── 解析参数 ──
const argv = process.argv.slice(2);
let url = '/';
let size = [1440, 900];
let outDir = 'shots';
const steps = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const v = argv[i + 1];
  if (a === '--url') { url = v; i++; }
  else if (a === '--size') { size = v.split('x').map(Number); i++; }
  else if (a === '--out') { outDir = v; i++; }
  else if (a === '--eval') { steps.push({ t: 'eval', v }); i++; }
  else if (a === '--wait') { steps.push({ t: 'wait', v: Number(v) }); i++; }
  else if (a === '--bot') { steps.push({ t: 'bot', v: Number(v) }); i++; }
  else if (a === '--fps') { steps.push({ t: 'fps', v: Number(v) }); i++; }
  else if (a === '--shot') { steps.push({ t: 'shot', v }); i++; }
  else throw new Error(`不认识的参数：${a}`);
}

/**
 * 单机自动打牌 bot：只通过真实 UI（点画布 / 点按钮 / 按空格）操作，不碰任何内部状态。
 * 目的是让截图里出现「有塔、有怪、有特效」的中局画面。
 */
function botScript() {
  const slots = JSON.stringify(MAP_DEFS.standard.lanes[0].slots);
  return `(async () => {
    const cv = document.getElementById('cv');
    const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const slots = ${slots};
    const clickAt = (x, y) => {
      const b = cv.getBoundingClientRect();
      const s = Math.min(b.width / 960, b.height / 540);
      const ox = (b.width - 960 * s) / 2;
      const oy = (b.height - 540 * s) / 2;
      cv.dispatchEvent(new MouseEvent('click', { clientX: b.left + ox + x * s, clientY: b.top + oy + y * s, bubbles: true }));
    };
    const start = document.getElementById('btn-start');
    if (start && !document.getElementById('ov-start').classList.contains('hidden')) start.click();
    await frame();
    const speed = document.getElementById('btn-speed');
    if (speed) { speed.click(); speed.click(); }
    const types = ['arrow', 'cannon', 'ice', 'poison', 'arrow', 'support', 'cannon', 'ice'];
    let n = 0;
    setInterval(async () => {
      if (window.__botBusy) return;
      window.__botBusy = true;
      try {
        const draft = document.getElementById('ov-draft');
        if (draft && !draft.classList.contains('hidden')) {
          const pick = draft.querySelector('[data-act="pick"]');
          if (pick) pick.click();
          return;
        }
        const end = document.getElementById('ov-end');
        if (end && !end.classList.contains('hidden')) return;
        const phase = document.getElementById('st-phase').textContent;
        if (phase.startsWith('备战')) {
          // 先铺满 6 座塔，再把剩下的钱拿去升级——这样截图里能看到冰塔 / 毒塔的特效
          const built = parseInt(document.getElementById('st-slots').textContent, 10) || 0;
          const wantBuild = built < 6;
          for (let i = 0; i < slots.length; i++) {
            clickAt(slots[i].x, slots[i].y);
            await frame();
            const up = document.querySelector('[data-act="upgrade"]');
            const builds = [...document.querySelectorAll('[data-act="build"]')].filter((b) => !b.disabled);
            if (builds.length && wantBuild) {
              const want = builds.find((b) => b.dataset.arg === types[n % types.length]) || builds[0];
              want.click();
              n++;
            } else if (up && !up.disabled && !wantBuild) {
              up.click();
            }
            await frame();
          }
          window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ' }));
        } else if (phase.startsWith('战斗中')) {
          for (const k of ['q', 'w']) {
            const b = document.querySelector('[data-act="cast"][data-arg="' + k + '"]');
            if (b && !b.disabled) b.click();
          }
        }
      } finally {
        window.__botBusy = false;
      }
    }, 220);
  })()`;
}

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.errors = [];
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { res, rej } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message));
        else res(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        this.errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        this.errors.push(msg.params.args.map((x) => x.value || x.description).join(' '));
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((res, rej) => this.pending.set(id, { res, rej }));
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) {
      throw new Error(`页面内执行失败: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    }
    return r.result.value;
  }
}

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
  throw new Error(`服务器没起来：${err}`);
}

async function launchChrome() {
  const exe = CHROME_CANDIDATES.find((p) => existsSync(p));
  if (!exe) throw new Error('找不到 Chrome，可用环境变量 CHROME_PATH 指定路径');
  const profile = join(tmpdir(), `td-shot-${Date.now()}`);
  const proc = spawn(
    exe,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--hide-scrollbars',
      '--autoplay-policy=no-user-gesture-required',
      `--remote-debugging-port=${CDP_PORT}`,
      '--remote-allow-origins=*',
      `--user-data-dir=${profile}`,
      `--window-size=${size[0]},${size[1]}`,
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

async function main() {
  await mkdir(outDir, { recursive: true });
  const server = await bootServer();
  const { proc, profile } = await launchChrome();
  try {
    const target = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/new?${encodeURIComponent('about:blank')}`, { method: 'PUT' })).json();
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res);
      ws.addEventListener('error', rej);
    });
    const cdp = new CDP(ws);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: size[0],
      height: size[1],
      deviceScaleFactor: 1,
      mobile: false,
    });
    // 兼容两种写法：/tools/x.html 与 tools/x.html（Git Bash 会把前一种改写成 Windows 路径）
    const full = url.startsWith('http') ? url : `${BASE}/${url.replace(/^\/+/, '')}`;
    console.log(`打开：${full}`);
    await cdp.send('Page.navigate', { url: full });
    await sleep(900);

    for (const s of steps) {
      if (s.t === 'eval') await cdp.eval(s.v);
      else if (s.t === 'wait') await sleep(s.v);
      else if (s.t === 'bot') {
        await cdp.eval(botScript());
        await sleep(s.v);
      } else if (s.t === 'fps') {
        const r = await cdp.eval(`new Promise((res) => {
          const t0 = performance.now();
          let n = 0;
          let worst = 0;
          let last = t0;
          const step = (t) => {
            worst = Math.max(worst, t - last);
            last = t;
            n++;
            if (t - t0 < ${s.v}) requestAnimationFrame(step);
            else res({ fps: (n / (t - t0)) * 1000, worst });
          };
          requestAnimationFrame(step);
        })`);
        console.log(`帧率：${r.fps.toFixed(1)} fps（最慢一帧 ${r.worst.toFixed(1)} ms）`);
      } else if (s.t === 'shot') {
        const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
        const file = join(outDir, `${s.v}.png`);
        await writeFile(file, Buffer.from(r.data, 'base64'));
        console.log(`截图：${file}`);
      }
    }
    if (cdp.errors.length) {
      console.log(`\n页面报错 ${cdp.errors.length} 条：`);
      for (const e of cdp.errors.slice(0, 8)) console.log(`  · ${e}`);
    } else {
      console.log('页面无报错');
    }
    ws.close();
  } finally {
    proc.kill();
    server.kill();
    await sleep(300);
    await rm(profile, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((e) => {
  console.error('截图出错：', e.message);
  process.exit(1);
});
