// Canvas 2D 渲染层。
// 铁律：只读 sim 状态，不得反向修改。事件队列由 main.js 在传给本层后清空。
//
// 地图：渲染层**不 import map.js**，统一从 game.map 读（地图是数据驱动的实例，
// 模式切换 / 多路 / Plus 大地图都会换实例）。见 CHANGELOG 0.5.0。
//
// 平滑策略：sim 固定 20 tick/s，渲染每帧调用 draw(game, dtSinceTick)。
// 本层用「沿路径外推 dtSinceTick 秒」的方式得到亚帧位置，不需要 sim 记录上一帧坐标。
//
// ── 0.8.0 美术重做 ──
//   · 角色 / 塔 / 装饰 / 弹道全部来自 src/render/art.js 的 SVG 路径数据（Path2D 绘制）
//   · 地图背景（草地 / 土路 / 鹅卵石 / 装饰物）画进**离屏画布**缓存，每帧只贴一次
//   · 表现效果改成粒子系统：弹道、爆炸、冰霜、毒雾、闪电、陨石、飘字、震屏
//   · 塔会转向目标并在开火时后坐；怪物有冰冻 / 中毒 / 灼烧的外观
//   本层可以用 Math.random（纯表现，不影响 sim 的确定性）。

import { TOWERS, MONSTERS, COMMANDER_RADIUS, MELEE_RADIUS, PLAYER_COLORS, MAP_RULES, TOWER_BRANCHES } from '../sim/config.js';
import { makeRng } from '../sim/rng.js';
import { SPRITES, drawSprite } from './art.js';

const COL = {
  frame: '#2A2E22',
  grass: '#CFE2B0',
  grassDark: '#C1D8A0',
  grassLight: '#DCECC4',
  grassEdge: '#9FBF7A',
  roadEdge: '#A89068',
  road: '#DCCBA6',
  roadCenter: '#E6D8B8',
  pebble: '#B8A47E',
  chevron: '#C4B189',
  slot: '#8D8B83',
  slotHover: '#378ADD',
  base: '#E24B4A',
  text: '#2C2C2A',
  textSoft: '#5F5E5A',
  hpBack: 'rgba(20,24,14,0.35)',
  hp: '#639922',
  hpLow: '#E24B4A',
  white: '#FFFFFF',
  ice: '#85B7EB',
  poison: '#639922',
  fire: '#EF9F27',
};

const TAU = Math.PI * 2;
const rnd = (a, b) => a + Math.random() * (b - a);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// 老浏览器没有 roundRect（Chrome 99+ / Firefox 112+ / Safari 16+ 才有），补一个降级
if (typeof CanvasRenderingContext2D !== 'undefined' && !CanvasRenderingContext2D.prototype.roundRect) {
  CanvasRenderingContext2D.prototype.roundRect = function roundRect(x, y, w, h) {
    this.rect(x, y, w, h);
  };
}

/**
 * 地图主题（0.49.3）：一张图 = 一个「地方」，而不是一块换了色相的草地。
 *
 * 之前只有 GROUND 的四个草地色，而且 swamp / fog / portal / plus 根本没登记 → 一律回退成标准局草原，
 * 六张图看起来一模一样；装饰表也是全图共用一张。现在每张图有自己的：
 *   grass / dark / light / edge      地表底色
 *   road { edge, main, center, pebble, chevron, ruts } 路面（交叉口带车辙）
 *   decor                             装饰表（见 DECOR_TABLES：矿脉 / 墓碑 / 香蒲 / 草垛 / 符文石…）
 *   overlay                           地面细节（沼泽水塘 / 迷雾气带 / 符文阵 / 农田 / 坟土 / 矿土）
 *   ambient                           飘在空中的东西（落叶 / 草屑 / 萤火 / 雾雪 / 魂火 / 星屑）
 */
const THEMES = {
  standard: {
    grass: '#CFE2B0', dark: '#C1D8A0', light: '#DCECC4', edge: '#9FBF7A',
    road: { edge: '#A89068', main: '#DCCBA6', center: '#E6D8B8', pebble: '#B8A47E', chevron: '#C4B189' },
    decor: 'meadow',
    ambient: { sprite: 'fx_leaf', alpha: 0.75 },
  },
  serpent: {
    grass: '#A6C38B', dark: '#95B47A', light: '#B9D2A2', edge: '#7C9C62',
    road: { edge: '#77815C', main: '#B7AF89', center: '#CCC49F', pebble: '#8C8664', chevron: '#A7A07A' },
    decor: 'mine', overlay: 'mine',
    ambient: { sprite: 'fx_leaf', palette: { main: '#7FB35E', dark: '#3E6B2C' }, alpha: 0.65 },
  },
  crossroads: {
    grass: '#E0D79C', dark: '#D2C888', light: '#EDE6B8', edge: '#B6AC70',
    road: { edge: '#A5885C', main: '#CBAE76', center: '#DBC08A', pebble: '#B39460', chevron: '#BC9E6C', ruts: true },
    decor: 'market', overlay: 'furrow',
    ambient: { sprite: 'fx_leaf', palette: { main: '#D9C27A', dark: '#9C8740' }, alpha: 0.7 },
  },
  gauntlet: {
    grass: '#ACB7A6', dark: '#9BA79A', light: '#BDC8B8', edge: '#808D81',
    road: { edge: '#6A6C64', main: '#8E9087', center: '#A5A79C', pebble: '#7A7B72', chevron: '#94968C' },
    decor: 'graveyard', overlay: 'graveyard',
    ambient: { sprite: 'fx_wisp', alpha: 0.5, rise: true, scale: 0.9 },
  },
  swamp: {
    grass: '#8FA378', dark: '#7F9369', light: '#A2B58B', edge: '#6C7F56',
    road: { edge: '#4A5238', main: '#7A6F52', center: '#8D8163', pebble: '#665D45', chevron: '#8A7F62' },
    decor: 'swamp', overlay: 'ponds',
    ambient: { sprite: 'fx_ember', palette: { main: '#D9F5A0' }, alpha: 0.8, rise: true, scale: 0.9 },
  },
  fog: {
    grass: '#B7C6C2', dark: '#A7B8B4', light: '#C8D5D1', edge: '#93A5A2',
    road: { edge: '#7E8C89', main: '#AFBCB8', center: '#C3CFCB', pebble: '#9AA7A3', chevron: '#A6B4B0' },
    decor: 'fog', overlay: 'mist',
    ambient: { sprite: 'fx_snow', palette: { main: '#EEF6F4' }, alpha: 0.55, scale: 0.8 },
  },
  portal: {
    grass: '#8D88A9', dark: '#7D789A', light: '#A09BBB', edge: '#6A6588',
    road: { edge: '#4E486B', main: '#7D76A6', center: '#9890BA', pebble: '#6A648C', chevron: '#8F88AF' },
    decor: 'arcane', overlay: 'rune',
    ambient: { sprite: 'fx_star', palette: { main: '#D9C6F5', dark: '#6B5B95' }, alpha: 0.55, scale: 0.8 },
  },
  plus: {
    grass: '#B9D5B9', dark: '#A9C7AA', light: '#CBE1CB', edge: '#8FB28F',
    road: { edge: '#8A9A80', main: '#C7C9A6', center: '#D8D9B8', pebble: '#9AA084', chevron: '#B5B796' },
    decor: 'twin',
    ambient: { sprite: 'fx_leaf', alpha: 0.7 },
  },
  coop1: {
    grass: '#CFE2B0', dark: '#C1D8A0', light: '#DCECC4', edge: '#9FBF7A',
    road: { edge: '#A89068', main: '#DCCBA6', center: '#E6D8B8', pebble: '#B8A47E', chevron: '#C4B189' },
    decor: 'meadow',
    ambient: { sprite: 'fx_leaf', alpha: 0.75 },
  },
  coop2: {
    grass: '#B9D5B9', dark: '#A9C7AA', light: '#CBE1CB', edge: '#8FB28F',
    road: { edge: '#8A9A80', main: '#C7C9A6', center: '#D8D9B8', pebble: '#9AA084', chevron: '#B5B796' },
    decor: 'twin',
    ambient: { sprite: 'fx_leaf', alpha: 0.7 },
  },
  coop3: {
    grass: '#D6C9A5', dark: '#C7B992', light: '#E3D8B8', edge: '#AD9F7A',
    road: { edge: '#8E7E58', main: '#BBA984', center: '#CDBC98', pebble: '#9C8B66', chevron: '#B7A581' },
    decor: 'ruins', overlay: 'mine',
    ambient: { sprite: 'fx_leaf', palette: { main: '#D9C27A', dark: '#9C8740' }, alpha: 0.65 },
  },
  coop4: {
    grass: '#A9CDB4', dark: '#99BFA5', light: '#BCDAC6', edge: '#82AA92',
    road: { edge: '#7C9A86', main: '#B8C7AF', center: '#CBD8C3', pebble: '#90A291', chevron: '#A6B8A9' },
    decor: 'grove',
    ambient: { sprite: 'fx_leaf', alpha: 0.7 },
  },
};

/** 装饰表：[精灵, 权重, 留空半径]。每张图一套，避免「六张图长同一片森林」。 */
const DECOR_TABLES = {
  meadow: [['d_tree', 14, 10], ['d_pine', 9, 10], ['d_bush', 16, 6], ['d_rock', 10, 6], ['d_grass', 26, 0], ['d_flower', 10, 2], ['d_shroom', 4, 2], ['d_crystal', 4, 6], ['d_stump', 4, 6]],
  mine: [['d_rock', 20, 6], ['d_ore', 10, 6], ['d_stump', 8, 4], ['d_shroom', 6, 2], ['d_bush', 10, 6], ['d_pine', 8, 10], ['d_tree', 5, 10], ['d_grass', 20, 0], ['d_crystal', 4, 6]],
  market: [['d_hay', 8, 8], ['d_barrel', 6, 6], ['d_fence', 5, 6], ['d_tree', 7, 10], ['d_bush', 10, 6], ['d_grass', 32, 0], ['d_flower', 10, 2], ['d_stump', 4, 4], ['d_rock', 6, 6]],
  graveyard: [['d_deadtree', 10, 10], ['d_tomb', 12, 8], ['d_bones', 4, 4], ['d_grass', 22, 0], ['d_bush', 8, 6], ['d_rock', 8, 6], ['d_stump', 4, 4], ['d_shroom', 3, 2], ['d_crystal', 2, 6]],
  swamp: [['d_reed', 22, 4], ['d_lily', 12, 2], ['d_deadtree', 8, 10], ['d_shroom', 8, 2], ['d_bush', 10, 6], ['d_grass', 20, 0], ['d_stump', 4, 4], ['d_rock', 4, 6], ['d_flower', 3, 2]],
  fog: [['d_deadtree', 8, 10], ['d_pine', 12, 10], ['d_rock', 8, 6], ['d_crystal', 6, 6], ['d_grass', 20, 0], ['d_bush', 6, 6], ['d_stump', 4, 4], ['d_shroom', 4, 2], ['d_flower', 4, 2]],
  arcane: [['d_runestone', 8, 8], ['d_crystal', 10, 6], ['d_rock', 8, 6], ['d_grass', 22, 0], ['d_bush', 7, 6], ['d_flower', 6, 2], ['d_stump', 2, 4], ['d_shroom', 3, 2]],
  twin: [['d_tree', 12, 10], ['d_bush', 14, 6], ['d_rock', 10, 6], ['d_grass', 30, 0], ['d_flower', 12, 2], ['d_shroom', 4, 2], ['d_crystal', 6, 6], ['d_stump', 4, 4]],
  ruins: [['d_runestone', 7, 8], ['d_rock', 16, 6], ['d_crystal', 6, 6], ['d_pine', 8, 10], ['d_tree', 6, 10], ['d_bush', 10, 6], ['d_grass', 24, 0], ['d_flower', 6, 2], ['d_stump', 6, 4]],
  grove: [['d_tree', 14, 10], ['d_pine', 8, 10], ['d_bush', 16, 6], ['d_rock', 8, 6], ['d_grass', 28, 0], ['d_flower', 8, 2], ['d_shroom', 4, 2], ['d_crystal', 4, 6]],
};

/** 取地图主题；未知地图（如 --mapdef 的 custom）回退到标准局 */
const themeOf = (map) => THEMES[map && map.id] || THEMES.standard;

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function distToSeg(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy || 1;
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / len2, 0, 1);
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    /** 一次性表现效果，由 sim 事件驱动 */
    this.fx = [];
    this.fxSeq = 0;
    this.shake = 0;
    /** 漏怪时整屏泛红（0..1） */
    this.hurt = 0;
    /** 当前绑定的地图实例，由 setMap / draw 维护 */
    this.map = null;
    /** 塔的朝向与最近一次开火时间（表现用，不进 sim） */
    this.aim = new Map();
    this.fireAt = new Map();
    /** 怪物 / 英雄的朝向缓存：只有横向移动时才更新，避免竖直走时来回翻 */
    this.face = new Map();
    /** 背景缓存 */
    this.bg = null;
    /** 整图底图缓存（0.49.4）：z=1 时把「地图 + 信箱留边」整张画一遍，手势中当兜底 */
    this.bgBase = null;
    this.decor = [];
    /** 飘落的叶子 */
    this.leaves = [];
    this.now = 0;
    this.view = {
      hoverSlot: -1,
      selectedSlot: -1,
      selectedTowerId: 0,
    };
    this.resize();
  }

  /** 绑定地图实例并重算缩放。模式切换 / 换地图时必须调用。 */
  /**
   * 绑定地图实例并重算相机。模式切换 / 换地图时必须调用。
   * @param {object} map 地图实例
   * @param {{x:number,y:number}} [focus] 初始对焦点（0.25.0，一般传 `focusFor(game)`）
   */
  setMap(map, focus) {
    if (this.map === map) return;
    this.map = map;
    this.bg = null;
    this.bgBase = null;
    this.aim.clear();
    this.fireAt.clear();
    this.face.clear();
    this.fx.length = 0;
    this.leaves = [];
    // 换地图 = 换相机（不同地图尺寸不同，旧的缩放 / 平移没有意义）。
    // 注意不是 resetView()：0.25.0 起初始视角要按「屏幕够不够看清」自适应。
    this.applyDefaultView(map, focus);
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    /** 设备像素比（0.25.0 起要拿它把「逻辑 px」换算成「CSS px」做可读性判断） */
    this.dpr = dpr;
    /** 画布在页面上的矩形。缓存下来：每帧换算锚点都要用，不能每帧重新量 */
    this.rect = rect;
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.bg = null;
      this.bgBase = null;
    }
    if (this.cam) this.clampCam();
    this.computeXf();
  }

  /**
   * 等比缩放 + 居中，再叠加相机（缩放倍率 + 平移）。
   * 逻辑画布尺寸取自地图（标准局 960×540），画布实际比例不一定是 16:9，
   * 必须保持等比，否则圆会被压成椭圆、文字会被拉伸。
   */
  computeXf() {
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    const mw = this.map ? this.map.w : 960;
    const mh = this.map ? this.map.h : 540;
    const base = Math.min(cw / mw, ch / mh);
    if (!this.cam) this.cam = { z: 1, cx: mw / 2, cy: mh / 2 };
    const s = base * this.cam.z;
    const ox = cw / 2 - this.cam.cx * s;
    const oy = ch / 2 - this.cam.cy * s;
    this.baseS = base;
    this.xf = { s, ox, oy, z: this.cam.z, base };
    /**
     * 相机最后一次变化的时刻（0.49.4）：背景缓存用它判断「手是不是还在动」。
     * 手指没停就一直复用旧缓存做缩放，停了才重画 —— 避免缩放中途反复重画背景造成闪烁。
     */
    this.camAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    return this.xf;
  }

  /** 把屏幕坐标换算成逻辑坐标（与 computeXf 互逆） */
  toLogical(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const px = ((clientX - rect.left) / rect.width) * this.canvas.width;
    const py = ((clientY - rect.top) / rect.height) * this.canvas.height;
    const { s, ox, oy } = this.xf || this.computeXf();
    return { x: (px - ox) / s, y: (py - oy) / s };
  }

  /**
   * 把逻辑坐标换算成屏幕（CSS 像素）坐标。toLogical 的逆运算。
   * 用于把 DOM 浮层摆到地图某个点上，以及自动化测试的点击定位。
   */
  toClient(lx, ly) {
    const { s, ox, oy } = this.xf || this.computeXf();
    const px = ox + lx * s;
    const py = oy + ly * s;
    const rect = this.rect || this.canvas.getBoundingClientRect();
    return {
      x: rect.left + (px / this.canvas.width) * rect.width,
      y: rect.top + (py / this.canvas.height) * rect.height,
    };
  }

  // ───────────────────────── 粒子 ─────────────────────────

  add(f) {
    f.life = -(f.delay || 0);
    f.dur = f.dur ?? 0.4;
    this.fx.push(f);
    if (this.fx.length > 1400) this.fx.splice(0, this.fx.length - 1400);
  }

  /** 火花：朝四面八方飞的小点 */
  sparks(x, y, n, color, speed = 110, size = 1.8, dur = 0.28) {
    for (let i = 0; i < n; i++) {
      const a = rnd(0, TAU);
      const v = rnd(speed * 0.35, speed);
      this.add({
        kind: 'spark', x, y,
        vx: Math.cos(a) * v, vy: Math.sin(a) * v - 20,
        grav: 180, color, size: rnd(size * 0.7, size * 1.3), dur: rnd(dur * 0.7, dur * 1.3),
      });
    }
  }

  /** 烟 / 尘：会膨胀并淡出 */
  smoke(x, y, n, color, spread = 26, r0 = 5, dur = 0.55) {
    for (let i = 0; i < n; i++) {
      const a = rnd(0, TAU);
      const v = rnd(spread * 0.3, spread);
      this.add({
        kind: 'puff', x: x + rnd(-3, 3), y: y + rnd(-3, 3),
        vx: Math.cos(a) * v, vy: Math.sin(a) * v * 0.6 - 16,
        r0: rnd(r0 * 0.7, r0 * 1.3), r1: rnd(r0 * 1.8, r0 * 2.8),
        color, dur: rnd(dur * 0.7, dur * 1.2),
      });
    }
  }

  ring(x, y, r0, r1, color, width = 2, dur = 0.35, delay = 0) {
    this.add({ kind: 'ring', x, y, r0, r1, color, width, dur, delay });
  }

  flash(x, y, r, color = '#FFFFFF', dur = 0.14) {
    this.add({ kind: 'flash', x, y, r, color, dur });
  }

  text(x, y, str, color, dur = 0.9, size = 13) {
    this.add({ kind: 'text', text: str, x, y, color, dur, size });
  }

  /**
   * 命中（0.32.0 加强）。
   * 原来只有 3 颗 1.6px 的火花 + 一个 0.1 秒的 8px 闪白，在浅色草地上几乎看不见。
   * 现在：火花更多更大、闪白更大更久、再加一圈冲击环。
   */
  hit(x, y, color, n = 3, big = false) {
    this.sparks(x, y, n + 2, color, big ? 210 : 140, big ? 3 : 2.2, big ? 0.42 : 0.32);
    this.flash(x, y, big ? 22 : 13, big ? '#FFF1C9' : '#FFFFFF', big ? 0.2 : 0.16);
    this.ring(x, y, 3, big ? 26 : 15, color, big ? 2.6 : 1.8, big ? 0.3 : 0.24);
  }

  /** 火系命中 */
  fireHit(x, y, k = 1) {
    this.ring(x, y, 4 * k, 26 * k, '#EF9F27', 2.6, 0.34);
    this.ring(x, y, 3 * k, 15 * k, '#FFF1C9', 1.6, 0.24);
    this.flash(x, y, 20 * k, '#FFF1C9', 0.18);
    this.sparks(x, y, Math.round(6 * k), '#FAC775', 150, 2.6, 0.36);
    this.smoke(x, y, Math.round(2 * k), 'rgba(90,70,60,0.4)', 16, 4, 0.4);
  }

  /** 爆炸：闪光 + 实心冲击盘 + 双冲击环 + 火花 + 烟 */
  explosion(x, y, r, o = {}) {
    const { color = '#EF9F27', smoke = 'rgba(70,60,55,0.42)', sparks = 8, k = 1 } = o;
    this.flash(x, y, r * 1.05, '#FFF1C9', 0.2);
    this.add({ kind: 'shock', x, y, r, color, dur: 0.36 });
    this.ring(x, y, r * 0.25, r, color, 4, 0.4);
    this.ring(x, y, r * 0.1, r * 0.72, '#FFF1C9', 2.2, 0.28);
    this.sparks(x, y, Math.round(sparks * k) + 3, color, 220, 2.8, 0.46);
    this.smoke(x, y, Math.round(5 * k), smoke, r * 0.55, r * 0.16, 0.6);
  }

  // ───────────────────────── 事件 → 表现 ─────────────────────────

  towerNear(game, x, y) {
    for (const t of game.towers) {
      if (Math.abs(t.x - x) < 3 && Math.abs(t.y - y) < 3) return t;
    }
    return null;
  }

  /** 读取 sim 事件，生成表现效果。不修改事件本身。 */
  consume(events, game) {
    this.now = performance.now() / 1000;
    const now = this.now;
    for (const e of events) {
      switch (e.t) {
        case 'tracer': {
          const t = this.towerNear(game, e.x1, e.y1);
          if (t) {
            this.aim.set(t.id, Math.atan2(e.y2 - e.y1, e.x2 - e.x1));
            this.fireAt.set(t.id, now);
          }
          const dist = Math.hypot(e.x2 - e.x1, e.y2 - e.y1);
          const proj = (name, dur, arc = 0, scale = 1, trail = '#FFFFFF') =>
            this.add({ kind: 'proj', name, x1: e.x1, y1: e.y1, x2: e.x2, y2: e.y2, dur, arc, scale, trail });
          /**
           * 枪口火光（0.32.0）：原来开火只有塔身后坐，没有光。
           * 「谁在打」是玩家判断战况的第一条信息，所以每次开火都给一下。
           */
          const MUZZLE = {
            arrow: '#F1ECE0', shell: '#EF9F27', ice: COL.ice, poison: COL.poison,
            chain: '#AFA9EC', arc: '#FAC775', sniper: '#FFFFFF', hero: '#EF9F27', clone: '#EF9F27',
          };
          const heavy = e.kind === 'sniper' || e.kind === 'shell';
          this.flash(e.x1, e.y1, heavy ? 14 : 9, MUZZLE[e.kind] || '#FFFFFF', heavy ? 0.14 : 0.1);
          if (e.kind === 'arrow') {
            proj('p_arrow', clamp(dist / 900, 0.05, 0.14), 0, 1, '#F1ECE0');
            this.hit(e.x2, e.y2, e.crit ? '#FAC775' : '#F1ECE0', e.crit ? 7 : 3, !!e.crit);
          } else if (e.kind === 'shell') {
            proj('p_ball', clamp(dist / 520, 0.1, 0.26), 16, 1, '#D85A30');
          } else if (e.kind === 'ice') {
            proj('p_ice', clamp(dist / 800, 0.05, 0.14), 0, 1, COL.ice);
            this.ring(e.x2, e.y2, 3, 19, COL.ice, 2.2, 0.3);
            this.flash(e.x2, e.y2, 12, '#E6F1FB', 0.14);
            this.add({ kind: 'sprite', name: 'fx_snow', x: e.x2, y: e.y2, vx: 0, vy: 0, grav: 0, rot: 0, vr: 3, scale: 0.9, dur: 0.38, fade: true });
            this.sparks(e.x2, e.y2, 5, '#E6F1FB', 100, 2.2, 0.32);
          } else if (e.kind === 'poison') {
            proj('p_glob', clamp(dist / 620, 0.08, 0.2), 12, 1, COL.poison);
            this.ring(e.x2, e.y2, 3, 18, COL.poison, 2.2, 0.34);
            this.flash(e.x2, e.y2, 11, '#C0DD97', 0.14);
            for (let i = 0; i < 3; i++) {
              this.add({
                kind: 'sprite', name: 'fx_bubble', x: e.x2 + rnd(-5, 5), y: e.y2 + rnd(-4, 4),
                vx: rnd(-10, 10), vy: rnd(-34, -18), grav: 0, rot: 0, vr: 0, scale: rnd(0.6, 0.95), dur: rnd(0.4, 0.62), fade: true,
              });
            }
          } else if (e.kind === 'chain') {
            this.add({ kind: 'bolt', x1: e.x1, y1: e.y1, x2: e.x2, y2: e.y2, color: '#AFA9EC', dur: 0.26, seed: this.fxSeq++ });
            this.hit(e.x2, e.y2, '#CECBF6', 3);
          } else if (e.kind === 'arc') {
            // 电磁塔（0.17.0）：同一条 bolt，配色换成电光黄
            this.add({ kind: 'bolt', x1: e.x1, y1: e.y1, x2: e.x2, y2: e.y2, color: '#FAC775', dur: 0.24, seed: this.fxSeq++ });
            this.hit(e.x2, e.y2, '#FFF1C9', 2);
          } else if (e.kind === 'sniper') {
            // 狙击塔（0.17.0）：一条瞬时直线 + 命中爆点；打 Boss 时是金色
            this.add({ kind: 'beam', x1: e.x1, y1: e.y1, x2: e.x2, y2: e.y2, color: e.boss ? '#FAC775' : '#E8E4D8', dur: 0.22 });
            this.hit(e.x2, e.y2, e.boss ? '#FAC775' : '#F1ECE0', e.boss ? 9 : 4, true);
            this.ring(e.x2, e.y2, 3, e.boss ? 30 : 20, e.boss ? '#FAC775' : '#FFFFFF', 2.2, 0.26);
          } else {
            // hero / clone：火弹
            const k = e.kind === 'clone' ? 0.72 : 1;
            proj('p_fire', clamp(dist / 720, 0.06, 0.16), 0, k, '#EF9F27');
            this.fireHit(e.x2, e.y2, k);
          }
          break;
        }
        case 'boom': {
          if (e.kind === 'shell') {
            this.explosion(e.x, e.y, e.r, { color: '#D85A30', sparks: 7 });
            this.shake = Math.max(this.shake, 3);
          } else if (e.kind === 'meteor') {
            this.explosion(e.x, e.y, e.r, { color: '#D85A30', sparks: 14, k: 1.8 });
            this.ring(e.x, e.y, e.r * 0.3, e.r * 1.5, '#FAC775', 2, 0.5, 0.06);
            this.add({ kind: 'decal', x: e.x, y: e.y, r: e.r * 0.8, dur: 3.2 });
            this.smoke(e.x, e.y, 8, 'rgba(60,50,45,0.5)', e.r * 0.6, e.r * 0.2, 0.9);
            this.shake = Math.max(this.shake, 11);
          } else if (e.kind === 'bomb') {
            this.explosion(e.x, e.y, e.r, { color: '#E24B4A', sparks: 9, k: 1.2 });
            this.shake = Math.max(this.shake, 6);
          } else {
            this.explosion(e.x, e.y, e.r, { color: '#EF9F27', sparks: 9, k: 1.2 });
            this.shake = Math.max(this.shake, 4);
          }
          break;
        }
        case 'gold': {
          this.add({
            kind: 'sprite', name: 'fx_coin', x: e.x, y: e.y,
            vx: rnd(-14, 14), vy: -62, grav: 150, rot: 0, vr: 0, scale: e.streak ? 1.25 : 1, dur: 0.7, fade: true,
          });
          this.text(e.x, e.y - 6, `+${e.amount}`, '#7A4E0B', 0.85, e.streak ? 15 : 13);
          break;
        }
        case 'death': {
          const def = MONSTERS[e.monsterType];
          const big = def?.boss ? 2 : def?.elite ? 1.4 : 1;
          const color = def?.color || COL.textSoft;
          this.smoke(e.x, e.y, Math.round(5 * big), color, 30 * big, e.r * 0.5, 0.45);
          this.sparks(e.x, e.y, Math.round(4 * big), '#FFFFFF', 90, 1.5, 0.25);
          this.add({
            kind: 'sprite', name: 'fx_wisp', x: e.x, y: e.y,
            vx: rnd(-6, 6), vy: -38, grav: 0, rot: 0, vr: 0, scale: 0.8 * big, dur: 0.7, fade: true,
          });
          if (big > 1) {
            this.ring(e.x, e.y, e.r, e.r * 2.6, color, 2.5, 0.45);
            this.shake = Math.max(this.shake, def.boss ? 9 : 4);
          }
          break;
        }
        case 'leak': {
          const base = game.map.lanes[e.lane ?? 0].base;
          this.text(base.x, base.y - 34, `-${e.dmg}`, COL.hpLow, 1.0, 16);
          this.ring(base.x, base.y, 12, 62, COL.base, 3, 0.5);
          this.sparks(base.x, base.y, 8, '#E24B4A', 150, 2.2, 0.4);
          this.shake = Math.max(this.shake, 7);
          this.hurt = 1;
          break;
        }
        case 'build':
          this.smoke(e.x, e.y + 6, 6, 'rgba(180,170,150,0.55)', 34, 6, 0.5);
          this.ring(e.x, e.y, 10, 34, '#1D9E75', 2.5, 0.4);
          this.starBurst(e.x, e.y, 4, '#FFF1C9');
          break;
        case 'upgrade':
          {
            const lv = Math.max(1, e.level || 2);
            const high = lv >= 4;
            const tier = Math.max(0, lv - 4);
            this.ring(e.x, e.y, 10, high ? 58 + tier * 8 : 38, '#C99A2E', high ? 3.6 : 3, high ? 0.62 : 0.45);
            this.flash(e.x, e.y, high ? 38 + tier * 6 : 26, '#FFF1C9', high ? 0.24 : 0.16);
            this.starBurst(e.x, e.y, high ? 12 + tier * 3 : 7, '#FAC775');
            if (high) {
              this.ring(e.x, e.y, 6, 78 + tier * 10, '#FFF3D0', 2, 0.72, 0.06);
              this.sparks(e.x, e.y, 8 + tier * 3, '#FFF3D0', 180, 2.2, 0.5);
              this.text(e.x, e.y - 44, `Lv${lv}`, '#854F0B', 1.0, 14 + tier * 2);
            }
          }
          break;
        case 'sell':
          this.smoke(e.x, e.y + 6, 5, 'rgba(180,170,150,0.55)', 30, 6, 0.5);
          for (let i = 0; i < 3; i++) {
            this.add({
              kind: 'sprite', name: 'fx_coin', x: e.x, y: e.y,
              vx: rnd(-40, 40), vy: rnd(-90, -50), grav: 200, rot: 0, vr: 0, scale: 1, dur: 0.6, fade: true,
            });
          }
          break;
        case 'fuse':
          // 融合（0.33.0）：材料塔沿一道金色光弧被吸进结果塔，然后合一。
          {
            const high = (e.tier || 0) >= 4 || (e.level || 1) >= 4;
            this.add({ kind: 'warp', x1: e.x2, y1: e.y2, x2: e.x, y2: e.y, dur: 0.45, color: '#FAC775' });
            this.ring(e.x2, e.y2, 15, 4, '#FAC775', 2.6, 0.36);
            this.sparks(e.x2, e.y2, 5, '#FFF1C9', 110, 2, 0.3);
            this.ring(e.x, e.y, 10, high ? 68 : 50, '#FFF1C9', high ? 3.6 : 3, high ? 0.65 : 0.5);
            this.flash(e.x, e.y, high ? 42 : 30, '#FFF1C9', high ? 0.26 : 0.2);
            this.starBurst(e.x, e.y, high ? 14 : 9, '#FAC775');
            if (high) {
              this.ring(e.x, e.y, 5, 90, '#FFF3D0', 2.2, 0.8, 0.08);
              this.sparks(e.x, e.y, 10, '#FFF3D0', 190, 2.3, 0.55);
              this.text(e.x, e.y - 44, `Lv${e.level || 1}`, '#854F0B', 1.0, 15);
            }
          }
          break;
        case 'move':
          this.ring(e.x, e.y, 10, 32, '#1D9E75', 2, 0.4);
          this.smoke(e.x, e.y + 6, 4, 'rgba(180,170,150,0.5)', 26, 5, 0.4);
          break;
        case 'excavate':
          // 矿坑（0.34.0）：石头碎开 —— 烟 + 碎块 + 一圈金环（这是花钱换来的位子）
          this.smoke(e.x, e.y + 4, 8, 'rgba(141,139,131,0.75)', 42, 7, 0.6);
          this.sparks(e.x, e.y, 7, '#B8B4A8', 130, 2.2, 0.4);
          this.ring(e.x, e.y, 26, 6, '#C99A2E', 2.4, 0.45);
          for (let i = 0; i < 4; i++) {
            this.add({
              kind: 'sprite', name: 'fx_shard', x: e.x, y: e.y,
              vx: rnd(-70, 70), vy: rnd(-110, -40), grav: 240, rot: rnd(0, 3), vr: rnd(-8, 8),
              scale: rnd(0.6, 0.95), dur: 0.5, fade: true,
              palette: { main: '#C9C5B8', dark: '#6B6862' },
            });
          }
          break;
        case 'raise':
          // 墓园（0.34.0）：从土里爬起来 —— 暗绿烟 + 地面裂开一圈
          this.smoke(e.x, e.y + 6, 6, 'rgba(84,122,56,0.55)', 30, 6, 0.6);
          this.ring(e.x, e.y + 4, 4, 26, '#547A38', 2.2, 0.45);
          this.sparks(e.x, e.y, 4, '#E6E0CC', 80, 1.8, 0.35);
          break;
        // ── 结构向敌人 / 行为词条（0.36.0）──
        case 'eaten':
          // 吞噬者吃掉一座塔：一口下去，暗紫烟 + 向内收的环
          this.smoke(e.x, e.y + 4, 9, 'rgba(107,78,142,0.6)', 40, 8, 0.55);
          this.ring(e.x, e.y, 30, 6, '#6B4E8E', 2.6, 0.45);
          this.sparks(e.x, e.y, 6, '#D9C6F5', 120, 2, 0.35);
          this.text(e.x, e.y - 18, `−塔`, '#6B4E8E', 0.9, 13);
          break;
        case 'silence':
          // 沉默者：一座塔被“罩住”，灰蓝环 + 向上飘的哑符
          this.ring(e.x, e.y, 8, 30, '#4E6B8E', 2.4, 0.45);
          this.ring(e.x, e.y - 2, 4, 22, '#C9F0FF', 1.6, 0.4, 0.06);
          this.text(e.x, e.y - 26, '沉默', '#4E6B8E', 0.9, 12);
          break;
        case 'shieldUp':
          this.ring(e.x, e.y, 8, 26, '#9BD7FF', 2.4, 0.4);
          this.flash(e.x, e.y, 22, '#DFF3FF', 0.16);
          break;
        case 'shieldBreak':
          this.ring(e.x, e.y, 22, 6, '#9BD7FF', 2.6, 0.35);
          this.sparks(e.x, e.y, 7, '#DFF3FF', 140, 2.2, 0.35);
          for (let i = 0; i < 3; i++) {
            this.add({
              kind: 'sprite', name: 'fx_shard', x: e.x, y: e.y,
              vx: rnd(-80, 80), vy: rnd(-100, -30), grav: 220, rot: rnd(0, 3), vr: rnd(-8, 8),
              scale: rnd(0.5, 0.8), dur: 0.45, fade: true,
              palette: { main: '#DFF3FF', dark: '#5D8AA8' },
            });
          }
          break;
        case 'inherit':
          // 传承：一道暖光把生命交给最近的同伴
          this.add({ kind: 'warp', x1: e.x, y1: e.y, x2: e.tx, y2: e.ty, dur: 0.35, color: '#C99A2E' });
          this.ring(e.tx, e.ty, 6, 22, '#FAC775', 2, 0.35);
          break;
        case 'steal': {
          // 贪婪 / 窃贼：金币被偷走 —— 数字必须是负的，玩家要立刻心疼
          this.add({
            kind: 'sprite', name: 'fx_coin', x: e.x, y: e.y,
            vx: rnd(-10, 10), vy: -70, grav: 170, rot: 0, vr: 0, scale: 1, dur: 0.6, fade: true,
          });
          this.text(e.x, e.y - 10, `−${e.amount}`, '#A32D2D', 0.95, 14);
          break;
        }
        case 'reflect':
          // 反射：一条细线打回塔上，塔顶冒一圈“被压制”的灰环
          this.add({ kind: 'warp', x1: e.tx, y1: e.ty, x2: e.x, y2: e.y, dur: 0.3, color: '#8D8B83' });
          this.ring(e.x, e.y, 6, 24, '#8D8B83', 2, 0.35);
          break;
        // ── Boss 阶段化（0.37.0）──
        case 'phase': {
          // 转阶段：一圈冲击波 + 闪白 + 大字。**必须够显眼** —— 玩家要知道「它变了」，
          // 否则只会觉得「明明快死了怎么突然又硬了」（那 1 秒无敌）。
          const hue = e.phase === 3 ? '#E24B4A' : '#FAC775';
          this.ring(e.x, e.y, 20, 120, hue, 4, 0.7);
          this.ring(e.x, e.y, 10, 86, '#FFF1C9', 2.4, 0.55, 0.08);
          this.flash(e.x, e.y, 60, hue, 0.24);
          this.sparks(e.x, e.y, 10, hue, 190, 3, 0.5);
          this.text(e.x, e.y - 46, e.phase === 3 ? '狂暴' : '第二阶段', hue, 1.5, 20);
          this.shake = Math.max(this.shake, 10);
          break;
        }
        case 'decoy':
          // 残影出现：紫雾 + 一圈收拢的环
          this.smoke(e.x, e.y, 6, 'rgba(127,119,221,0.55)', 34, 7, 0.5);
          this.ring(e.x, e.y, 24, 10, '#7F77DD', 2.2, 0.45);
          break;
        case 'decoyFade':
          this.ring(e.x, e.y, 18, 6, '#7F77DD', 1.6, 0.35);
          break;
        case 'freeze':
          // 冰冻（0.32.0 加强）：冰环 + 闪白 + 雪花 + 冰碴
          this.ring(e.x, e.y, 4, (e.r ?? 16) + 10, COL.ice, 2.6, 0.36);
          this.flash(e.x, e.y, (e.r ?? 16) + 6, '#E6F1FB', 0.18);
          for (let i = 0; i < 4; i++) {
            this.add({
              kind: 'sprite', name: 'fx_snow', x: e.x + rnd(-8, 8), y: e.y + rnd(-8, 8),
              vx: rnd(-30, 30), vy: rnd(-40, -10), grav: 60, rot: rnd(0, 3), vr: rnd(-4, 4), scale: rnd(0.6, 0.95), dur: 0.55, fade: true,
            });
          }
          for (let i = 0; i < 3; i++) {
            this.add({
              kind: 'sprite', name: 'fx_shard', x: e.x, y: e.y,
              vx: rnd(-70, 70), vy: rnd(-90, -30), grav: 220, rot: rnd(0, 3), vr: rnd(-8, 8), scale: rnd(0.5, 0.8), dur: 0.45, fade: true,
              palette: { main: '#B5D8F7', dark: '#378ADD' },
            });
          }
          break;
        case 'stun':
          // 眩晕（0.32.0）：按来源分开画，别再和冰冻混掉
          if (e.kind === 'bash') {
            // 英雄震地 / 重锤：一圈白环 + 几颗金星
            this.ring(e.x, e.y, 5, 24, '#FFFFFF', 2.6, 0.32);
            this.flash(e.x, e.y, 17, '#FFF1C9', 0.18);
            this.sparks(e.x, e.y, 5, '#FAC775', 130, 2.4, 0.32);
            for (let i = 0; i < 3; i++) {
              const a = rnd(0, TAU);
              this.add({
                kind: 'sprite', name: 'fx_star', x: e.x, y: e.y - 6,
                vx: Math.cos(a) * 60, vy: Math.sin(a) * 30 - 30, grav: 80, rot: rnd(0, 3), vr: rnd(-6, 6),
                scale: rnd(0.5, 0.75), dur: 0.5, fade: true, palette: { main: '#FAC775', dark: '#854F0B' },
              });
            }
          } else {
            // 电磁塔瘫痪（0.17.0）：电光黄 + 几道短电弧
            this.ring(e.x, e.y, 4, 21, '#FAC775', 2.4, 0.3);
            this.flash(e.x, e.y, 15, '#FFF1C9', 0.16);
            this.sparks(e.x, e.y, 5, '#FFF1C9', 110, 2.2, 0.3);
            for (let i = 0; i < 3; i++) {
              this.add({
                kind: 'bolt', x1: e.x, y1: e.y,
                x2: e.x + rnd(-18, 18), y2: e.y + rnd(-18, 18),
                color: '#FAC775', dur: 0.2, seed: this.fxSeq++,
              });
            }
          }
          break;
        case 'warp':
          // 传送陷阱（0.17.0）：起点收束 + 终点展开 + 中间虚线
          this.add({ kind: 'warp', x1: e.x, y1: e.y, x2: e.tx, y2: e.ty, dur: 0.4 });
          this.ring(e.x, e.y, 13, 2, '#5DCAA5', 2, 0.3);
          this.ring(e.tx, e.ty, 2, 20, '#B7F0DC', 2, 0.45, 0.06);
          this.sparks(e.tx, e.ty, 4, '#D8FBEE', 80, 1.5, 0.3);
          break;
        case 'totem':
          this.ring(e.x, e.y, 14, 74, '#534AB7', 3, 0.7);
          this.ring(e.x, e.y, 10, 56, '#AFA9EC', 1.5, 0.5, 0.08);
          this.text(e.x, e.y - 34, '免死', '#534AB7', 1.1, 14);
          break;
        case 'quake':
          this.shake = Math.max(this.shake, 12);
          for (let i = 0; i < 3; i++) this.ring(e.x, e.y, 16, e.radius ?? 130, '#8D8B83', 3 - i * 0.6, 0.6, i * 0.1);
          this.smoke(e.x, e.y + 10, 10, 'rgba(150,140,120,0.5)', 80, 9, 0.7);
          break;
        case 'roar':
          this.ring(e.x, e.y, 16, e.radius ?? 200, '#EF9F27', 3, 0.55);
          this.ring(e.x, e.y, 10, (e.radius ?? 200) * 0.72, '#FAC775', 2, 0.45, 0.08);
          this.text(e.x, e.y - 34, '战吼', '#854F0B', 1.0, 13);
          break;
        case 'heroDown':
          this.ring(e.x, e.y, 12, 66, COL.hpLow, 3, 0.6);
          this.smoke(e.x, e.y, 8, 'rgba(120,60,50,0.45)', 40, 7, 0.7);
          this.text(e.x, e.y - 30, '倒地', COL.hpLow, 1.2, 14);
          break;
        case 'heroRevive':
          this.ring(e.x, e.y, 10, 56, '#1D9E75', 3, 0.5);
          this.flash(e.x, e.y, 30, '#EAF3DE', 0.18);
          this.starBurst(e.x, e.y, 7, '#C0DD97');
          break;
        case 'summon':
          // 虫母召唤（0.29.0）：一圈更大的毒绿波纹 + 地面翻起的土，和英雄的「召唤」区分开
          if (e.boss) {
            this.ring(e.x, e.y, 12, 96, '#97C459', 3, 0.7);
            this.ring(e.x, e.y, 8, 60, '#C0DD97', 2, 0.5, 0.1);
            this.smoke(e.x, e.y + 8, 12, 'rgba(120,160,70,0.45)', 60, 9, 0.7);
            this.shake = Math.max(this.shake, 4);
          } else {
            this.ring(e.x, e.y, 8, 46, '#F0997B', 2.5, 0.5);
            this.smoke(e.x, e.y, 6, 'rgba(240,153,123,0.45)', 30, 6, 0.5);
          }
          break;
        case 'blink':
          // 虚空行者瞬移（0.29.0 / 0.30.0）：起点「塌缩」+ 沿路的残影 + 终点「炸开」
          this.ring(e.x, e.y, 30, 3, '#7F77DD', 3, 0.34);
          this.sparks(e.x, e.y, 5, '#CECBF6', 70, 1.6, 0.3);
          this.add({ kind: 'warp', x1: e.x, y1: e.y, x2: e.tx, y2: e.ty, dur: 0.3 });
          if (e.trail) {
            // 残影只在原地停 0.4 秒然后淡掉：读作「它刚刚从这儿穿过去」
            e.trail.forEach((q, i) => {
              this.add({
                kind: 'sprite',
                name: 'm_void',
                x: q.x,
                y: q.y,
                dur: 0.4 + i * 0.05,
                fade: true,
                scale: 0.95 - i * 0.12,
                palette: { main: '#8B7BD8' },
              });
            });
          }
          this.flash(e.tx, e.ty, 34, '#B9A8FF', 0.22);
          this.ring(e.tx, e.ty, 3, 32, '#AFA9EC', 2.5, 0.45, 0.04);
          break;
        case 'hatch':
          // 幼虫破壳（0.30.0）：一小圈绿光 + 几点碎屑，配合怪物自己的 0.35 秒入场缩放
          this.ring(e.x, e.y + 3, 2, 16, '#C0DD97', 1.6, 0.32);
          this.sparks(e.x, e.y + 2, 3, '#EAF3DE', 46, 1.3, 0.26);
          break;
        case 'chest':
          this.text(e.x, e.y - 22, '额外选卡 +1', '#534AB7', 1.4, 14);
          this.starBurst(e.x, e.y, 8, '#FAC775');
          this.flash(e.x, e.y, 30, '#FFF1C9', 0.2);
          break;
        case 'cast':
          // 大招（0.14.0）的起手表现要比普通技能重一倍：金色双环 + 轻微震屏
          if (e.ability === 'r') {
            this.ring(e.x, e.y, 10, 70, '#EF9F27', 3, 0.45);
            this.ring(e.x, e.y, 40, 140, '#FAC775', 2, 0.6, 0.08);
            this.flash(e.x, e.y, 40, '#FFE0A6', 0.2);
            this.shake = Math.max(this.shake, 6);
          } else {
            this.ring(e.x, e.y, 8, 30, '#EF9F27', 2, 0.3);
            this.flash(e.x, e.y, 18, '#FFF1C9', 0.12);
          }
          break;
        case 'meteorCast':
          this.ring(e.x, e.y, e.radius, e.radius * 0.6, '#D85A30', 2, 0.4);
          break;
        case 'victory': {
          // 撒花
          const m = game.map;
          for (let i = 0; i < 46; i++) {
            this.add({
              kind: 'sprite', name: 'fx_star', x: rnd(40, m.w - 40), y: rnd(-40, m.h * 0.5),
              vx: rnd(-20, 20), vy: rnd(40, 110), grav: 30, rot: rnd(0, 3), vr: rnd(-4, 4),
              scale: rnd(0.7, 1.4), dur: rnd(1.4, 2.6), fade: true, delay: rnd(0, 0.8),
              palette: { main: ['#FAC775', '#F0997B', '#AFA9EC', '#97C459'][i % 4], dark: '#854F0B' },
            });
          }
          break;
        }
        default:
          break;
      }
    }
  }

  starBurst(x, y, n, color) {
    for (let i = 0; i < n; i++) {
      const a = rnd(0, TAU);
      const v = rnd(30, 90);
      this.add({
        kind: 'sprite', name: 'fx_star', x, y,
        vx: Math.cos(a) * v, vy: Math.sin(a) * v - 40, grav: 90,
        rot: rnd(0, 3), vr: rnd(-5, 5), scale: rnd(0.45, 0.8), dur: rnd(0.4, 0.7), fade: true,
        palette: { main: color, dark: '#854F0B' },
      });
    }
  }

  // ───────────────────────── 相机（缩放 / 平移，0.15.0） ─────────────────────────
  //
  // 只做「表现层」的缩放：`cam.z` 是相对「刚好装下整张地图」的倍率，
  // `cam.cx / cam.cy` 是**画布中心对着地图上的哪一点**（逻辑坐标）。
  // 所有换算最后都落回 computeXf() 的 { s, ox, oy }，所以 toLogical / toClient
  // 一行都不用改就跟着缩放走 —— 这是这套变换唯一该被信任的地方。

  /** 缩放下限 = 1（刚好装下地图），上限 4×（0.25.0：大地图在小屏上要能放到能看清） */
  static get ZOOM_MIN() {
    return 1;
  }
  static get ZOOM_MAX() {
    return 4;
  }

  /**
   * 「塔精灵大约多大」（逻辑 px）。初始倍率的可读性判断用它当基准。
   * 和 art.js 里塔的绘制尺寸同量级，改了记得同步。
   */
  static get TOWER_PX() {
    return 34;
  }
  /** 屏幕上一座塔至少要有这么多 CSS px 才算「看得清」 */
  static get READABLE_PX() {
    return 20;
  }

  /**
   * 初始相机（0.25.0）：**不是永远「刚好装下整张图」**。
   *
   * 桌面（fit 之后塔已经有 ≥20px）→ 保持 1×（全图）。塔防要看全局，这是默认。
   * 手机 / 大地图（fit 之后塔只有 7–12px）→ 自动放大到「塔 ≥20px」，并对焦到 `focus`。
   * 上限 4×，下限 1×（不会缩得比全图更小）。
   *
   * @param {object} map 地图实例
   * @param {{x:number,y:number}} [focus] 初始对焦点（联机 = 自己那路的中点）
   */
  defaultViewFor(map, focus) {
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    const base = Math.min(cw / map.w, ch / map.h) || 1; // 设备 px / 逻辑 px
    const dpr = this.dpr || 1;
    // 只算到 2 位小数：免得因为一两个像素反复触发「要不要放大」的判断
    const need = (Renderer.READABLE_PX * dpr) / (Renderer.TOWER_PX * base);
    const z = Math.max(1, Math.min(Renderer.ZOOM_MAX, Math.round(need * 100) / 100));
    const c = focus || { x: map.w / 2, y: map.h / 2 };
    return { z, cx: c.x, cy: c.y };
  }

  /** 套用初始相机（换地图 / 开新局面时调用） */
  applyDefaultView(map, focus) {
    if (!map) return;
    this.cam = this.defaultViewFor(map, focus);
    this.clampCam();
    this.computeXf();
    this.bg = null;
  }

  /**
   * 初始对焦点：联机（多人）看**自己那路的中间**，单机看地图中心。
   * Plus 的城堡就在地图正中，所以单机规则顺带把镜头对准了家。
   */
  focusFor(game) {
    const map = game.map;
    if (!map) return null;
    if (game.playerCount > 1 && game.me && map.lanes[game.me.lane]) {
      const lane = map.lanes[game.me.lane];
      return map.pointAt(lane.id, lane.pathLen / 2);
    }
    return { x: map.w / 2, y: map.h / 2 };
  }

  /** 地图中心作为初始相机位置（换图 / 首次渲染时用） */
  resetView(map = this.map) {
    const mw = map ? map.w : 960;
    const mh = map ? map.h : 540;
    this.cam = { z: 1, cx: mw / 2, cy: mh / 2 };
    this.bg = null;
    this.computeXf();
  }

  get zoom() {
    return this.cam ? this.cam.z : 1;
  }

  /**
   * 把相机夹回地图内：任何缩放级别下，可视区域都不应该露出地图外面。
   * z = 1 时可视区正好等于地图，所以 cx / cy 被钉在中心。
   */
  clampCam() {
    const mw = this.map ? this.map.w : 960;
    const mh = this.map ? this.map.h : 540;
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    const base = Math.min(cw / mw, ch / mh) || 1;
    const s = base * this.cam.z;
    const vw = cw / s;
    const vh = ch / s;
    this.cam.cx = vw >= mw ? mw / 2 : Math.max(vw / 2, Math.min(mw - vw / 2, this.cam.cx));
    this.cam.cy = vh >= mh ? mh / 2 : Math.max(vh / 2, Math.min(mh - vh / 2, this.cam.cy));
  }

  /**
   * 缩放到 z，并让 (clientX, clientY) 底下的那个地图点**保持在原地**。
   * 不传坐标就绕着画布中心缩放。
   */
  zoomTo(z, clientX = null, clientY = null) {
    if (!this.map) return;
    const rect = this.canvas.getBoundingClientRect();
    const anchor = clientX === null || clientY === null
      ? { px: this.canvas.width / 2, py: this.canvas.height / 2 }
      : {
          px: ((clientX - rect.left) / rect.width) * this.canvas.width,
          py: ((clientY - rect.top) / rect.height) * this.canvas.height,
        };
    const before = clientX === null || clientY === null
      ? { x: this.cam.cx, y: this.cam.cy }
      : this.toLogical(clientX, clientY);
    this.cam.z = Math.max(Renderer.ZOOM_MIN, Math.min(Renderer.ZOOM_MAX, z));
    const mw = this.map.w;
    const mh = this.map.h;
    const base = Math.min(this.canvas.width / mw, this.canvas.height / mh) || 1;
    const s = base * this.cam.z;
    // 让 before 这个地图点仍然落在 (px, py)：ox = px - before.x*s，而 cx = (cw/2 - ox)/s
    this.cam.cx = before.x + (this.canvas.width / 2 - anchor.px) / s;
    this.cam.cy = before.y + (this.canvas.height / 2 - anchor.py) / s;
    this.clampCam();
    this.computeXf();
  }

  /** 以 CSS 像素为单位平移（手指拖动 / 触控板双指） */
  panClient(dx, dy) {
    if (!this.cam || !this.map) return;
    const rect = this.canvas.getBoundingClientRect();
    const kx = this.canvas.width / (rect.width || 1);
    const ky = this.canvas.height / (rect.height || 1);
    const s = this.xf ? this.xf.s : 1;
    this.cam.cx -= (dx * kx) / s;
    this.cam.cy -= (dy * ky) / s;
    this.clampCam();
    this.computeXf();
  }

  // ───────────────────────── 背景（离屏缓存） ─────────────────────────

  /**
   * 背景内容的固定世界范围（0.49.4）。
   *
   * ⚠️ 这是「缩放时背景乱变」的根因修复：以前地表色斑与装饰物直接按**当前可视范围**撒点，
   * 一缩放 / 平移，可视范围的起点（`b.x0/b.y0`）就变，网格起点、抽样数量和随机序列跟着全变 ——
   * 同一棵树会瞬移到别处，看起来就是「背景重排」。
   *
   * 现在内容只依赖「地图 + 画布尺寸」：取 z=1（整张图刚好装下）时的可见范围一次性撒满。
   * 此后任何缩放 / 平移都只是看它的一个子集，树 / 石头 / 水塘不会移动。
   * 画布尺寸变化（换窗口 / 转屏）才会换一批 —— 那是重新布局，不是缩放。
   */
  backgroundBounds(map) {
    const cw = this.canvas.width || 1;
    const ch = this.canvas.height || 1;
    const base = Math.min(cw / map.w, ch / map.h) || 1;
    const vw = cw / base;
    const vh = ch / base;
    const cx = map.w / 2;
    const cy = map.h / 2;
    return { x0: cx - vw / 2, y0: cy - vh / 2, x1: cx + vw / 2, y1: cy + vh / 2 };
  }

  buildBackground(map) {
    const key = `${map.id}|${this.canvas.width}x${this.canvas.height}|${this.xf.s.toFixed(3)}|${this.xf.ox.toFixed(1)}|${this.xf.oy.toFixed(1)}`;
    if (this.bg && this.bg.key === key) return this.bg;
    /**
     * 缩放 / 平移过程中每帧重建背景太贵（几百个装饰），所以：
     * **相机一动就先复用旧图按「变换差」顶着，手停下来 120ms 后再重建。**
     *
     * ⚠️ 旧版是「离上次重建超过 90ms 就重画一次」—— 手势持续时每 90ms 重建一次，
     * 背景会在「糊 → 锐 → 糊」之间反复跳；加上当时装饰按可视范围重排，看起来就是背景乱变。
     * 现在内容锚定在世界坐标（`backgroundBounds`），手势中只缩放旧图，结束时只重建一次。
     */
    const t = performance.now();
    const movedRecently = t - (this.camAt || 0) < 120;
    if (this.bg && this.bg.mapId === map.id && movedRecently) {
      this.bg.stale = true;
      return this.bg;
    }
    const cv = document.createElement('canvas');
    cv.width = this.canvas.width;
    cv.height = this.canvas.height;
    const c = cv.getContext('2d');
    const { s, ox, oy } = this.xf;
    c.setTransform(s, 0, 0, s, ox, oy);
    // 固定世界范围：画布比地图高 / 宽时（信箱留边）把草地与装饰铺到地图外，
    // 但范围只由「地图 + 画布」决定，不随相机变化 —— 缩放时内容不会重排。
    const bounds = this.backgroundBounds(map);
    this.paintGround(c, map, bounds);
    this.paintRoad(c, map);
    this.paintDecor(c, map, bounds);
    this.bg = { key, canvas: cv, xf: { s, ox, oy }, mapId: map.id, at: t, stale: false };
    return this.bg;
  }

  /**
   * 整图底图（0.49.4）：z=1（整张地图 + 信箱留边刚好装下）的完整背景。
   *
   * 为什么需要它：手势中为了不闪烁，详细背景只在手停下来后重建；但缩小 / 平移时
   * 旧背景的屏幕画布会盖不住新的视野，边缘就会露出空草地。底图正好覆盖 z=1 的完整范围，
   * 手势中先把它按当前变换垫在下面 —— 背景内容完整、世界坐标对齐，只是暂时糊一点。
   *
   * 桌面默认 z=1，第一张背景本身就是底图，直接复用，不重复画。
   */
  buildBaseBackground(map) {
    const key = `${map.id}|${this.canvas.width}x${this.canvas.height}`;
    if (this.bgBase && this.bgBase.key === key) return this.bgBase;
    const cw = this.canvas.width || 1;
    const ch = this.canvas.height || 1;
    const base = Math.min(cw / map.w, ch / map.h) || 1;
    const ox = (cw - map.w * base) / 2;
    const oy = (ch - map.h * base) / 2;
    // 桌面默认就停在 z=1：第一张详细背景和底图是同一次绘制，直接复用
    if (this.bg && this.bg.mapId === map.id && Math.abs(this.bg.xf.s - base) < 1e-6) {
      this.bgBase = { key, canvas: this.bg.canvas, xf: this.bg.xf, mapId: map.id };
      return this.bgBase;
    }
    const cv = document.createElement('canvas');
    cv.width = cw;
    cv.height = ch;
    const c = cv.getContext('2d');
    c.setTransform(base, 0, 0, base, ox, oy);
    const bounds = this.backgroundBounds(map);
    this.paintGround(c, map, bounds);
    this.paintRoad(c, map);
    this.paintDecor(c, map, bounds);
    this.bgBase = { key, canvas: cv, xf: { s: base, ox, oy }, mapId: map.id };
    return this.bgBase;
  }

  /** 当前视野是否完整落在某张背景的世界范围里（决定手势中要不要垫底图） */
  bgCoversView(bg) {
    if (!bg || !this.xf) return false;
    const s = this.xf.s;
    const vx0 = -this.xf.ox / s;
    const vy0 = -this.xf.oy / s;
    const vx1 = (this.canvas.width - this.xf.ox) / s;
    const vy1 = (this.canvas.height - this.xf.oy) / s;
    const bx0 = -bg.xf.ox / bg.xf.s;
    const by0 = -bg.xf.oy / bg.xf.s;
    const bx1 = (this.canvas.width - bg.xf.ox) / bg.xf.s;
    const by1 = (this.canvas.height - bg.xf.oy) / bg.xf.s;
    return vx0 >= bx0 - 0.5 && vy0 >= by0 - 0.5 && vx1 <= bx1 + 0.5 && vy1 <= by1 + 0.5;
  }

  paintGround(c, map, b) {
    const g = themeOf(map);
    const rng = makeRng(hashStr(map.id) || 1);
    c.fillStyle = g.grass;
    c.fillRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
    // 深浅色斑，让草地不是一整块死色
    const area = (b.x1 - b.x0) * (b.y1 - b.y0);
    for (let i = 0; i < Math.round(area / 9000); i++) {
      const x = b.x0 + rng.next() * (b.x1 - b.x0);
      const y = b.y0 + rng.next() * (b.y1 - b.y0);
      c.beginPath();
      c.ellipse(x, y, rng.int(26, 74), rng.int(14, 38), rng.next() * 0.6, 0, TAU);
      c.fillStyle = rng.chance(0.5) ? g.dark : g.light;
      c.globalAlpha = 0.55;
      c.fill();
    }
    c.globalAlpha = 1;
    // 地面细节（0.49.3）：水塘 / 雾带 / 符文阵 / 农田 / 坟土 / 矿土
    // 独立随机流：色斑的数量以后即使调整，也不会把水塘 / 符文阵重新洗一遍
    this.paintGroundDetail(c, map, g, makeRng((hashStr(map.id) ^ 0x2545f491) || 3));
    // 地图边框：标出可玩区域
    c.strokeStyle = g.edge;
    c.lineWidth = 6;
    c.strokeRect(3, 3, map.w - 6, map.h - 6);
    c.strokeStyle = 'rgba(255,255,255,0.4)';
    c.lineWidth = 1.5;
    c.strokeRect(7.5, 7.5, map.w - 15, map.h - 15);
  }

  /** 每张图的地面细节层（背景缓存里一次画完） */
  paintGroundDetail(c, map, g, rng) {
    const kind = g.overlay;
    if (!kind) return;
    const W = map.w;
    const H = map.h;
    if (kind === 'ponds') {
      // 沼泽：几汪暗水 + 高光 + 涟漪
      for (let i = 0; i < 10; i++) {
        const x = rng.next() * W;
        const y = rng.next() * H;
        const rx = 46 + rng.next() * 66;
        const ry = rx * (0.34 + rng.next() * 0.22);
        c.beginPath();
        c.ellipse(x, y, rx, ry, rng.next() * 0.5 - 0.25, 0, TAU);
        c.fillStyle = 'rgba(72,104,94,0.72)';
        c.fill();
        c.strokeStyle = 'rgba(46,74,66,0.6)';
        c.lineWidth = 3;
        c.stroke();
        c.beginPath();
        c.ellipse(x - rx * 0.14, y - ry * 0.18, rx * 0.58, ry * 0.44, 0, 0, TAU);
        c.fillStyle = 'rgba(112,146,132,0.4)';
        c.fill();
        for (let k = 0; k < 3; k++) {
          c.beginPath();
          c.ellipse(x + (rng.next() - 0.5) * rx, y + (rng.next() - 0.5) * ry, rx * (0.18 + rng.next() * 0.24), 2, 0, 0, TAU);
          c.strokeStyle = 'rgba(214,232,222,0.28)';
          c.lineWidth = 1.2;
          c.stroke();
        }
      }
    } else if (kind === 'mist') {
      // 迷雾：成片的薄雾 + 几条横向雾带
      for (let i = 0; i < 16; i++) {
        const x = rng.next() * W;
        const y = rng.next() * H;
        const rx = 110 + rng.next() * 160;
        const ry = 26 + rng.next() * 42;
        c.beginPath();
        c.ellipse(x, y, rx, ry, rng.next() * 0.4 - 0.2, 0, TAU);
        c.fillStyle = `rgba(238,246,244,${(0.07 + rng.next() * 0.09).toFixed(3)})`;
        c.fill();
      }
      for (let i = 0; i < 5; i++) {
        const y = H * (0.15 + i * 0.18 + rng.next() * 0.05);
        c.beginPath();
        c.ellipse(W * (0.2 + rng.next() * 0.6), y, W * 0.28, 20, 0, 0, TAU);
        c.fillStyle = 'rgba(244,250,248,0.08)';
        c.fill();
      }
    } else if (kind === 'rune') {
      // 传送门：地上的符文圆阵 + 发光裂纹
      for (let i = 0; i < 5; i++) {
        const x = W * (0.12 + rng.next() * 0.76);
        const y = H * (0.16 + rng.next() * 0.68);
        const r = 44 + rng.next() * 46;
        c.beginPath();
        c.arc(x, y, r, 0, TAU);
        c.strokeStyle = 'rgba(217,198,245,0.24)';
        c.lineWidth = 2.4;
        c.stroke();
        c.beginPath();
        c.arc(x, y, r * 0.62, 0, TAU);
        c.strokeStyle = 'rgba(217,198,245,0.18)';
        c.lineWidth = 1.6;
        c.stroke();
        c.save();
        c.translate(x, y);
        c.rotate(rng.next() * TAU);
        for (let k = 0; k < 6; k++) {
          c.rotate(TAU / 6);
          c.beginPath();
          c.moveTo(r * 0.72, 0);
          c.lineTo(r * 0.9, 0);
          c.strokeStyle = 'rgba(217,198,245,0.22)';
          c.lineWidth = 1.6;
          c.stroke();
        }
        c.restore();
      }
      for (let i = 0; i < 8; i++) {
        let x = rng.next() * W;
        let y = rng.next() * H;
        c.beginPath();
        c.moveTo(x, y);
        for (let k = 0; k < 4; k++) {
          x += (rng.next() - 0.5) * 60;
          y += (rng.next() - 0.5) * 40;
          c.lineTo(x, y);
        }
        c.strokeStyle = 'rgba(200,170,245,0.22)';
        c.lineWidth = 1.4;
        c.stroke();
      }
    } else if (kind === 'furrow') {
      // 交叉口：几块带垄沟的田
      for (let i = 0; i < 7; i++) {
        const x = W * (0.05 + rng.next() * 0.7);
        const y = H * (0.08 + rng.next() * 0.74);
        const w = 96 + rng.next() * 70;
        const h = 54 + rng.next() * 34;
        c.save();
        c.translate(x, y);
        c.rotate(rng.next() * 0.16 - 0.08);
        c.fillStyle = 'rgba(150,128,78,0.12)';
        c.fillRect(0, 0, w, h);
        for (let row = 6; row < h; row += 9) {
          c.beginPath();
          c.moveTo(4, row);
          c.lineTo(w - 4, row);
          c.strokeStyle = 'rgba(120,98,54,0.2)';
          c.lineWidth = 1.4;
          c.stroke();
        }
        c.restore();
      }
    } else if (kind === 'graveyard') {
      // 墓园：坟土 + 几块旧石板
      for (let i = 0; i < 12; i++) {
        const x = rng.next() * W;
        const y = rng.next() * H;
        const rx = 34 + rng.next() * 50;
        c.beginPath();
        c.ellipse(x, y, rx, rx * 0.42, rng.next() * 0.5, 0, TAU);
        c.fillStyle = `rgba(74,78,66,${(0.1 + rng.next() * 0.1).toFixed(3)})`;
        c.fill();
      }
      for (let i = 0; i < 7; i++) {
        const x = rng.next() * W;
        const y = rng.next() * H;
        c.save();
        c.translate(x, y);
        c.rotate(rng.next() * 0.3 - 0.15);
        c.fillStyle = 'rgba(120,122,110,0.2)';
        c.fillRect(-18, -8, 36, 16);
        c.strokeStyle = 'rgba(70,72,62,0.18)';
        c.lineWidth = 1.2;
        c.strokeRect(-18, -8, 36, 16);
        c.restore();
      }
    } else if (kind === 'mine') {
      // 矿坑：翻过的矿土和碎矿渣
      for (let i = 0; i < 12; i++) {
        const x = rng.next() * W;
        const y = rng.next() * H;
        const rx = 26 + rng.next() * 46;
        c.beginPath();
        c.ellipse(x, y, rx, rx * 0.5, rng.next() * 0.5, 0, TAU);
        c.fillStyle = `rgba(96,80,52,${(0.1 + rng.next() * 0.1).toFixed(3)})`;
        c.fill();
        for (let k = 0; k < 3; k++) {
          c.beginPath();
          c.ellipse(
            x + (rng.next() - 0.5) * rx * 1.4,
            y + (rng.next() - 0.5) * rx * 0.6,
            2 + rng.next() * 3,
            1.4 + rng.next() * 2,
            0,
            0,
            TAU,
          );
          c.fillStyle = 'rgba(50,44,30,0.35)';
          c.fill();
        }
      }
    }
  }

  paintRoad(c, map) {
    const rd = themeOf(map).road;
    const rng = makeRng((hashStr(map.id) ^ 0x9e3779b9) || 7);
    c.lineJoin = 'round';
    c.lineCap = 'round';
    for (const lane of map.lanes) {
      const trace = () => {
        c.beginPath();
        c.moveTo(lane.path[0].x, lane.path[0].y);
        for (let i = 1; i < lane.path.length; i++) c.lineTo(lane.path[i].x, lane.path[i].y);
      };
      trace();
      c.strokeStyle = rd.edge;
      c.lineWidth = 46;
      c.stroke();
      trace();
      c.strokeStyle = rd.main;
      c.lineWidth = 40;
      c.stroke();
      trace();
      c.strokeStyle = rd.center;
      c.lineWidth = 22;
      c.stroke();

      // 交叉口：两道车辙（路面不再是一条平涂的带子）
      if (rd.ruts) {
        for (const off of [-8, 8]) {
          c.beginPath();
          let first = true;
          for (let d = 10; d < lane.pathLen - 10; d += 26) {
            const p = map.pointAt(lane.id, d);
            const x = p.x - p.dirY * off;
            const y = p.y + p.dirX * off;
            if (first) {
              c.moveTo(x, y);
              first = false;
            } else c.lineTo(x, y);
          }
          c.strokeStyle = 'rgba(120,95,50,0.28)';
          c.lineWidth = 2.6;
          c.stroke();
        }
      }

      // 路沿鹅卵石
      for (let d = 12; d < lane.pathLen - 8; d += rng.int(13, 22)) {
        const p = map.pointAt(lane.id, d);
        const side = rng.chance(0.5) ? 1 : -1;
        const off = 21 + rng.next() * 3;
        const x = p.x - p.dirY * side * off;
        const y = p.y + p.dirX * side * off;
        c.beginPath();
        c.ellipse(x, y, rng.int(2, 4), rng.int(1.4, 2.6), rng.next() * 3, 0, TAU);
        c.fillStyle = rng.chance(0.5) ? rd.pebble : '#CFC0A0';
        c.fill();
      }

      // 行进方向箭头
      c.fillStyle = rd.chevron;
      for (let d = 60; d < lane.pathLen - 40; d += 110) {
        const p = map.pointAt(lane.id, d);
        c.save();
        c.translate(p.x, p.y);
        c.rotate(Math.atan2(p.dirY, p.dirX));
        c.beginPath();
        c.moveTo(7, 0);
        c.lineTo(-5, -6);
        c.lineTo(-2, 0);
        c.lineTo(-5, 6);
        c.closePath();
        c.fill();
        c.restore();
      }

      // 基地广场：路的圆头端点会鼓出去一块，这里垫一块石台让它看起来是有意的
      c.beginPath();
      c.ellipse(lane.base.x, lane.base.y + 6, 40, 30, 0, 0, TAU);
      c.fillStyle = rd.edge;
      c.fill();
      c.beginPath();
      c.ellipse(lane.base.x, lane.base.y + 5, 36, 26, 0, 0, TAU);
      c.fillStyle = rd.main;
      c.fill();
      c.beginPath();
      c.ellipse(lane.base.x, lane.base.y + 4, 30, 21, 0, 0, TAU);
      c.fillStyle = rd.center;
      c.fill();
    }
  }

  /** 装饰物：按地图 id 确定性撒点，避开路 / 塔位 / 基地 / 出生点 */
  paintDecor(c, map, b) {
    const rng = makeRng((hashStr(map.id) ^ 0x51ed270b) || 11);
    const segs = [];
    for (const lane of map.lanes) {
      for (let i = 1; i < lane.path.length; i++) {
        segs.push([lane.path[i - 1].x, lane.path[i - 1].y, lane.path[i].x, lane.path[i].y]);
      }
    }
    const keepOut = [
      ...map.slots.map((s) => [s.x, s.y, 34]),
      ...map.lanes.map((l) => [l.base.x, l.base.y, 48]),
      ...map.lanes.map((l) => [l.heroSpawn.x, l.heroSpawn.y, 32]),
      ...map.lanes.map((l) => [clamp(l.path[0].x, 26, map.w - 26), l.path[0].y, 44]),
    ];
    const ok = (x, y, pad) => {
      if (x < b.x0 + 18 || y < b.y0 + 22 || x > b.x1 - 18 || y > b.y1 - 14) return false;
      for (const [ax, ay, bx, by] of segs) if (distToSeg(x, y, ax, ay, bx, by) < 34 + pad) return false;
      for (const [kx, ky, kr] of keepOut) if (Math.hypot(x - kx, y - ky) < kr + pad) return false;
      return true;
    };

    // 每张图一套装饰表（0.49.3）：矿坑是矿脉和松树，墓园是墓碑和枯树，沼泽是香蒲和睡莲…
    const table = DECOR_TABLES[themeOf(map).decor] || DECOR_TABLES.meadow;
    const total = table.reduce((a, t) => a + t[1], 0);
    const items = [];
    const step = 42;
    for (let gy = b.y0 + 20; gy < b.y1; gy += step) {
      for (let gx = b.x0 + 20; gx < b.x1; gx += step) {
        const x = gx + rng.int(-14, 14);
        const y = gy + rng.int(-14, 14);
        let roll = rng.next() * total;
        let pick = table[0];
        for (const t of table) {
          roll -= t[1];
          if (roll <= 0) { pick = t; break; }
        }
        if (!ok(x, y, pick[2])) continue;
        // 大件再稀疏一点
        if (pick[2] >= 10 && rng.chance(0.45)) continue;
        items.push({ name: pick[0], x, y, s: 0.9 + rng.next() * 0.25, flip: rng.chance(0.5) });
      }
    }
    items.sort((a, b) => a.y - b.y);
    this.decor = items;
    for (const it of items) {
      drawSprite(c, SPRITES[it.name], it.x, it.y, {
        scale: it.s,
        flip: it.flip,
        phase: it.x * 0.01,
        palette: it.name === 'd_flower' ? { main: ['#ED93B1', '#FAC775', '#AFA9EC', '#FFFFFF'][Math.floor(it.x) % 4] } : undefined,
      });
    }
  }

  // ───────────────────────── 主绘制 ─────────────────────────

  /**
   * @param {import('../sim/game.js').Game} game
   * @param {number} dt 距上一个 sim tick 过去的秒数，用于亚帧外推
   * @param {number} now 秒，用于动画相位
   */
  draw(game, dt, now) {
    const ctx = this.ctx;
    this.now = now;
    this.setMap(game.map, this.focusFor(game));
    const { s, ox, oy } = this.xf || this.computeXf();
    const map = game.map;

    // 信箱留边区域（用主题草色而不是深色框：手势中旧背景按新变换缩放时会短暂露出画布边缘，
    // 铺成草色比闪一下深色自然得多；0.49.4）
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = themeOf(map).grass;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

    let shx = 0;
    let shy = 0;
    if (this.shake > 0.2) {
      shx = (Math.sin(now * 90) * this.shake) / 2;
      shy = (Math.cos(now * 77) * this.shake) / 2;
      this.shake *= 0.88;
    } else {
      this.shake = 0;
    }

    // 背景：整张缓存图贴一次（跟着震屏一起抖）。
    // 缓存是按「某一次的变换」画好的，缩放 / 平移之后用它画会错位，
    // 所以这里按「旧变换 → 新变换」的差值把它贴上去：视角永远是对的。
    // 手没停时旧背景只缩不重画（0.49.4），缩小 / 平移可能盖不住新视野 ——
    // 先垫一张 z=1 的整图底图，保证边缘也有完整地景，再盖上当前的清晰背景。
    const bg = this.buildBackground(map);
    if (!this.bgCoversView(bg)) {
      const fb = this.buildBaseBackground(map);
      if (fb !== bg) {
        const k0 = s / fb.xf.s;
        ctx.setTransform(k0, 0, 0, k0, ox + shx * s - fb.xf.ox * k0, oy + shy * s - fb.xf.oy * k0);
        ctx.drawImage(fb.canvas, 0, 0);
      }
    }
    const bs = bg.xf.s;
    const k = s / bs;
    ctx.setTransform(k, 0, 0, k, ox + shx * s - bg.xf.ox * k, oy + shy * s - bg.xf.oy * k);
    ctx.drawImage(bg.canvas, 0, 0);

    ctx.setTransform(s, 0, 0, s, ox + shx * s, oy + shy * s);

    this.drawDecals(ctx, dt);
    this.drawGates(ctx, map, now);
    this.drawBase(ctx, game, now);
    this.drawZones(ctx, game, now);
    this.drawSlots(ctx, game);
    // 地图规则的光 / 门画在塔与怪之下（0.34.0）：它们是「地面上的东西」，
    // 画在上面会盖住塔和怪，看起来像 UI 而不是场景。
    this.drawMapRules(ctx, game, now);
    this.drawRanges(ctx, game);
    this.drawTowers(ctx, game, now);
    this.drawMonsters(ctx, game, dt, now);
    this.drawClones(ctx, game, now);
    this.drawHeroes(ctx, game, dt, now);
    this.drawProjectiles(ctx, game, dt, now);
    this.drawFx(ctx, dt);
    this.drawLeaves(ctx, map, dt, now);

    // 画布外的危险（0.25.0）：在屏幕空间画，所以先复位变换
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.drawEdgeAlerts(ctx, game);

    // 漏怪时整屏泛红
    if (this.hurt > 0.01) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      const g = ctx.createRadialGradient(
        this.canvas.width / 2, this.canvas.height / 2, Math.min(this.canvas.width, this.canvas.height) * 0.35,
        this.canvas.width / 2, this.canvas.height / 2, Math.max(this.canvas.width, this.canvas.height) * 0.75,
      );
      g.addColorStop(0, 'rgba(226,75,74,0)');
      g.addColorStop(1, `rgba(226,75,74,${0.5 * this.hurt})`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
      this.hurt *= 0.9;
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  /**
   * 画布外危险指示（0.25.0）。放大 / 平移之后，可视区外可能正在漏怪——
   * 每路只画**一个**箭头（不是每只怪一个，否则边缘会变成弹幕），
   * 指向该路「最靠后、已经走过 55% 路程」的那只怪，并标出这一路还有几只怪没露面。
   *
   * 只在屏幕空间调用（ctx 变换已复位成 1:1 设备像素）。
   */
  drawEdgeAlerts(ctx, game) {
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    const { s, ox, oy } = this.xf;
    /** 视野外「值得提醒」的怪：按路分组 */
    const byLane = new Map();
    for (const mon of game.monsters) {
      if (mon.dead) continue;
      const lane = game.map.lanes[mon.lane];
      if (!lane) continue;
      const px = mon.x * s + ox;
      const py = mon.y * s + oy;
      const off = px < 0 || px > cw || py < 0 || py > ch;
      if (!off) continue;
      // 只提醒「已经过半场」的：开场的怪不值得让人分心
      const late = mon.dist >= lane.pathLen * 0.55;
      const g = byLane.get(mon.lane) || { count: 0, worst: null };
      g.count += 1;
      if (late && (!g.worst || mon.dist > g.worst.dist)) g.worst = { mon, px, py, dist: mon.dist };
      byLane.set(mon.lane, g);
    }

    const k = this.dpr || 1;
    const margin = 26 * k;
    for (const [laneId, g] of byLane) {
      if (!g.worst) continue; // 还没过半场的怪不提示
      const { px, py } = g.worst;
      const x = clamp(px, margin, cw - margin);
      const y = clamp(py, margin, ch - margin);
      const ang = Math.atan2(py - y, px - x) || 0;
      ctx.save();
      ctx.translate(x, y);
      // 指向箭头（三角）
      ctx.rotate(ang);
      ctx.beginPath();
      ctx.moveTo(13 * k, 0);
      ctx.lineTo(-7 * k, -9 * k);
      ctx.lineTo(-7 * k, 9 * k);
      ctx.closePath();
      ctx.fillStyle = 'rgba(226,75,74,0.92)';
      ctx.strokeStyle = 'rgba(255,255,255,0.85)';
      ctx.lineWidth = 1.5 * k;
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      // 数量
      ctx.font = `700 ${11 * k}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const bx = clamp(x - Math.cos(ang) * 22 * k, 14 * k, cw - 14 * k);
      const by = clamp(y - Math.sin(ang) * 22 * k, 12 * k, ch - 12 * k);
      ctx.fillStyle = 'rgba(20,24,14,0.72)';
      ctx.beginPath();
      ctx.roundRect(bx - 10 * k, by - 8 * k, 20 * k, 16 * k, 8 * k);
      ctx.fill();
      ctx.fillStyle = '#FFF';
      ctx.fillText(String(g.count), bx, by);
    }
  }

  /** 出生门：画在每路起点（起点在地图外时夹到地图内侧） */
  drawGates(ctx, map, now) {
    for (const lane of map.lanes) {
      const p0 = lane.path[0];
      const x = clamp(p0.x, 26, map.w - 26);
      const y = clamp(p0.y, 34, map.h - 20);
      drawSprite(ctx, SPRITES.gate, x, y, { phase: now });
    }
  }

  /**
   * 出口（城堡）。基地血量是全局共享的，所以每座城堡都显示同一个数字。
   * **多路共用同一座城堡时（Plus 的「中间一个家」）只画一次**——否则同一个位置会叠两遍。
   */
  drawBase(ctx, game, now) {
    const map = game.map;
    const seen = new Set();
    for (const lane of map.lanes) {
      const { x, y } = lane.base;
      const key = `,`;
      if (seen.has(key)) continue;
      seen.add(key);
      // 基地贴着地图边时往里收一点，免得城堡被边框切掉
      const dx = x > map.w - 44 ? -12 : x < 44 ? 12 : 0;
      const hurt = this.hurt > 0.05;
      drawSprite(ctx, SPRITES.keep, x + dx, y, { phase: now, scale: 0.92 });
      if (hurt) {
        ctx.beginPath();
        ctx.ellipse(x + dx, y + 6, 30, 26, 0, 0, TAU);
        ctx.fillStyle = `rgba(226,75,74,${0.35 * this.hurt})`;
        ctx.fill();
      }

      // 血量牌
      const bw = 42;
      ctx.fillStyle = 'rgba(20,24,14,0.6)';
      ctx.beginPath();
      ctx.roundRect(x + dx - bw / 2, y - 48, bw, 18, 9);
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '600 12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`♥ ${game.baseHp}`, x + dx, y - 39);
    }
  }

  drawSlots(ctx, game) {
    const canBuild = game.canBuild;
    // 联机是一人一路（别人的塔位画淡一点）；单机多路（Plus）所有塔位都是自己的
    const multiOwner = game.playerCount > 1;
    for (const s of game.map.slots) {
      const occupied = !!game.towerAtSlot(s.id);
      if (occupied) continue;
      const mine = multiOwner ? s.lane === game.me.lane : true;
      const hover = this.view.hoverSlot === s.id;
      const selected = this.view.selectedSlot === s.id;
      const active = selected || hover;
      ctx.globalAlpha = mine ? 1 : 0.5;

      /**
       * 岩壁（0.34.0 矿坑规则）：还没开凿的塔位画成一块石头 + 开凿价。
       * 它是「可投资资源」而不是「不存在的格子」——玩家必须一眼看出「这里能挖」，
       * 所以石头比普通塔位更实（有体积），价格直接标在下面。
       */
      if (s.rock && !(game.excavated || []).includes(s.id)) {
        ctx.beginPath();
        ctx.ellipse(s.x, s.y + 5, 16, 7, 0, 0, TAU);
        ctx.fillStyle = 'rgba(90,86,78,0.28)';
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(s.x - 13, s.y + 6);
        ctx.lineTo(s.x - 9, s.y - 7);
        ctx.lineTo(s.x - 1, s.y - 13);
        ctx.lineTo(s.x + 9, s.y - 6);
        ctx.lineTo(s.x + 13, s.y + 5);
        ctx.closePath();
        ctx.fillStyle = active ? 'rgba(160,157,148,0.98)' : 'rgba(141,139,131,0.88)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(66,64,58,0.9)';
        ctx.lineWidth = active ? 1.8 : 1.3;
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(s.x - 5, s.y - 9);
        ctx.lineTo(s.x + 1, s.y - 1);
        ctx.lineTo(s.x - 2, s.y + 4);
        ctx.strokeStyle = 'rgba(66,64,58,0.5)';
        ctx.lineWidth = 1;
        ctx.stroke();
        const cost = game.excavateCost ? game.excavateCost(s.id) : null;
        if (cost) {
          ctx.fillStyle = active ? COL.slotHover : '#5A5850';
          ctx.font = '600 10px system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(String(cost), s.x, s.y + 17);
        }
        ctx.globalAlpha = 1;
        continue;
      }

      // 石台
      ctx.beginPath();
      ctx.ellipse(s.x, s.y + 3, 19, 8.4, 0, 0, TAU);
      ctx.fillStyle = active ? 'rgba(55,138,221,0.20)' : 'rgba(255,255,255,0.42)';
      ctx.fill();
      ctx.strokeStyle = active ? COL.slotHover : 'rgba(141,139,131,0.75)';
      ctx.lineWidth = active ? 2 : 1.2;
      ctx.stroke();

      // 虚线圈：点击范围提示
      ctx.beginPath();
      ctx.arc(s.x, s.y, 20, 0, TAU);
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = active ? COL.slotHover : COL.slot;
      ctx.lineWidth = active ? 2 : 1;
      ctx.stroke();
      ctx.setLineDash([]);

      if (canBuild && mine) {
        ctx.fillStyle = active ? COL.slotHover : COL.slot;
        ctx.font = '600 15px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('+', s.x, s.y + 1);
      }
      ctx.globalAlpha = 1;
    }
  }

  /**
   * 地图规则的「看得见」部分（0.34.0）：
   *   · **迷雾**：英雄与每座辅助塔脚下画一圈暖光 + 虚线范围圈 —— 玩家必须一眼看出「灯照到哪」
   *   · **传送门**：在路径 40% / 65% 处画两座门（紫环 + 转动的刻度 + 一道流动的连线）
   *
   * 纯表现层：判定全在 sim（`isLit` / `gatePassed`），这里只负责让玩家看懂，
   * **绝不要在这里自己算「谁被照亮」** —— 两边算法一分叉，玩家就会对着看不见的怪空放技能。
   */
  drawMapRules(ctx, game, now) {
    const rules = game.map.rules || [];
    if (rules.includes('fog')) {
      const R = MAP_RULES.fog.heroLight;
      const light = (x, y, r) => {
        const g = ctx.createRadialGradient(x, y, r * 0.12, x, y, r);
        g.addColorStop(0, 'rgba(255,246,214,0.30)');
        g.addColorStop(0.7, 'rgba(255,246,214,0.14)');
        g.addColorStop(1, 'rgba(255,246,214,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, TAU);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(x, y, r, 0, TAU);
        ctx.setLineDash([6, 8]);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = 'rgba(255,250,226,0.7)';
        ctx.stroke();
        ctx.setLineDash([]);
      };
      for (const p of game.players) {
        if (p.hero.dead) continue;
        light(p.hero.x, p.hero.y, R);
      }
      for (const t of game.towers) {
        if (t.type !== 'support' || game.time < t.stunUntil) continue;
        light(t.x, t.y, game.towerStats(t).range);
      }
    }
    if (rules.includes('portal')) {
      const { from, to } = MAP_RULES.portal;
      for (const lane of game.map.lanes) {
        [from, to].forEach((frac, i) => {
          const p = game.map.pointAt(lane.id, lane.pathLen * frac);
          // 门环：外层暗衬底 + 紫色环 + 转动的刻度
          ctx.beginPath();
          ctx.arc(p.x, p.y, 20, 0, TAU);
          ctx.fillStyle = 'rgba(83,74,183,0.16)';
          ctx.fill();
          ctx.beginPath();
          ctx.arc(p.x, p.y, 19, 0, TAU);
          ctx.lineWidth = 3;
          ctx.strokeStyle = 'rgba(20,24,14,0.25)';
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(p.x, p.y, 19, 0, TAU);
          ctx.lineWidth = 2;
          ctx.strokeStyle = i === 0 ? '#7F77DD' : '#B08BE8';
          ctx.stroke();
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(now * (i === 0 ? 1.1 : -1.1));
          ctx.setLineDash([5, 9]);
          ctx.beginPath();
          ctx.arc(0, 0, 13, 0, TAU);
          ctx.lineWidth = 2.4;
          ctx.strokeStyle = i === 0 ? '#B08BE8' : '#D9C6F5';
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.restore();
        });
        // 门前 → 门后：一道淡淡的流动虚线，说明「怪会从这里被送过去」
        const a = game.map.pointAt(lane.id, lane.pathLen * from);
        const b = game.map.pointAt(lane.id, lane.pathLen * to);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.setLineDash([3, 10]);
        ctx.lineDashOffset = -now * 26;
        ctx.lineWidth = 2;
        ctx.strokeStyle = 'rgba(127,119,221,0.55)';
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.lineDashOffset = 0;
      }
    }
  }

  /** 选中塔位 / 塔时显示射程圈 */
  drawRanges(ctx, game) {
    const v = this.view;
    let r = 0;
    let x = 0;
    let y = 0;
    if (v.selectedTowerId) {
      const t = game.towers.find((tw) => tw.id === v.selectedTowerId);
      if (t) {
        const st = game.towerStats(t);
        r = st.range;
        x = t.x;
        y = t.y;
      }
    }
    if (!r && v.selectedSlot >= 0) {
      const s = game.map.slotById(v.selectedSlot);
      if (s) {
        r = 160;
        x = s.x;
        y = s.y;
      }
    }
    if (!r) return;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fillStyle = 'rgba(55,138,221,0.07)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(55,138,221,0.5)';
    ctx.lineWidth = 1.2;
    ctx.setLineDash([6, 5]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  /**
   * 0.50.1：高级塔（Lv4 / Lv5 / Lv6）的常驻光环与环绕光点。
   * 4 级一圈金色光环；5 级双环 + 十字星点；6 级双环 + 旋转八芒星 + 8 颗光点。
   * 纯表现层（不碰 sim），被压制时变暗；让「升级了」在地图上不用看数字也能一眼认出。
   */
  drawTowerAura(ctx, t, x, y, now, stunned = false) {
    const lv = Math.min(6, t.level || 1);
    if (lv < 4) return;
    const tier = lv - 3;
    const phase = now * 1.5 + (t.id || 0) * 1.37;
    const pulse = 0.5 + 0.5 * Math.sin(phase * 2.2);
    const rgb = lv === 6 ? '255,243,208' : lv === 5 ? '255,225,170' : '250,199,117';
    const alpha = (stunned ? 0.42 : 1) * (0.78 + tier * 0.08);
    const glowR = 20 + tier * 5 + pulse * 3;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const glow = ctx.createRadialGradient(x, y, 3, x, y, glowR);
    glow.addColorStop(0, `rgba(${rgb},${(0.13 * alpha).toFixed(3)})`);
    glow.addColorStop(0.5, `rgba(${rgb},${(0.065 * alpha).toFixed(3)})`);
    glow.addColorStop(1, `rgba(${rgb},0)`);
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(x, y, glowR, 0, TAU);
    ctx.fill();

    const r1 = 19 + tier * 2.2 + pulse * 1.5;
    ctx.strokeStyle = `rgba(${rgb},${((0.38 + pulse * 0.28) * alpha).toFixed(3)})`;
    ctx.lineWidth = 1.2 + tier * 0.35;
    ctx.beginPath();
    ctx.arc(x, y, r1, 0, TAU);
    ctx.stroke();
    if (lv >= 5) {
      ctx.strokeStyle = `rgba(255,243,208,${((0.22 + pulse * 0.22) * alpha).toFixed(3)})`;
      ctx.lineWidth = lv === 6 ? 1.5 : 1.1;
      ctx.beginPath();
      ctx.arc(x, y, r1 + 5, 0, TAU);
      ctx.stroke();
    }
    if (lv === 6) {
      ctx.strokeStyle = `rgba(255,243,208,${((0.35 + pulse * 0.28) * alpha).toFixed(3)})`;
      ctx.lineWidth = 1.7;
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = now * 0.8 + (i * TAU) / 8 + (t.id || 0) * 0.4;
        ctx.moveTo(x + Math.cos(a) * (r1 + 4), y + Math.sin(a) * (r1 + 4));
        ctx.lineTo(x + Math.cos(a) * (r1 + 11 + pulse * 3), y + Math.sin(a) * (r1 + 11 + pulse * 3));
      }
      ctx.stroke();
    }

    const orbs = lv === 4 ? 4 : lv === 5 ? 6 : 8;
    const orbitR = r1 + 6;
    for (let i = 0; i < orbs; i++) {
      const a = now * (0.65 + tier * 0.16) + (i * TAU) / orbs + (t.id || 0) * 0.9;
      const ox = x + Math.cos(a) * orbitR;
      const oy = y + Math.sin(a) * orbitR * 0.62;
      ctx.beginPath();
      ctx.arc(ox, oy, lv === 6 ? 2.2 : 1.6, 0, TAU);
      ctx.fillStyle = lv === 6
        ? `rgba(255,243,208,${(0.95 * alpha).toFixed(3)})`
        : `rgba(255,225,170,${(0.85 * alpha).toFixed(3)})`;
      ctx.fill();
      if (lv >= 5) {
        ctx.strokeStyle = `rgba(255,243,208,${(0.55 * alpha).toFixed(3)})`;
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.moveTo(ox - 3, oy);
        ctx.lineTo(ox + 3, oy);
        ctx.moveTo(ox, oy - 3);
        ctx.lineTo(ox, oy + 3);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  drawTowers(ctx, game, now) {
    for (const t of game.towers) {
      const def = TOWERS[t.type];
      const stunned = game.time < t.stunUntil;
      const quaked = game.time < t.quakeUntil;
      const selected = this.view.selectedTowerId === t.id;
      let x = t.x;
      let y = t.y;
      if (quaked) {
        x += Math.sin(now * 40 + t.id) * 1.5;
        y += Math.cos(now * 33 + t.id) * 1.2;
      }
      if ((t.level || 1) >= 4) this.drawTowerAura(ctx, t, x, y, now, stunned);

      // 辅助塔 / 传送陷阱：先画作用范围，方便看清它罩住了谁
      if ((t.type === 'support' || t.type === 'trap') && !stunned) {
        const st = game.towerStats(t);
        const rgb = t.type === 'support' ? '239,159,39' : '93,202,165';
        ctx.beginPath();
        ctx.arc(x, y, st.range, 0, TAU);
        ctx.fillStyle = `rgba(${rgb},0.06)`;
        ctx.fill();
        ctx.setLineDash([3, 5]);
        ctx.strokeStyle = `rgba(${rgb},0.4)`;
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.setLineDash([]);
      }

      const base = SPRITES[`t_${t.type}_base`];
      const top = SPRITES[`t_${t.type}_top`];
      const opts = { level: t.level, phase: now + t.id * 0.7 };
      drawSprite(ctx, base, x, y, opts);

      // 箭塔 / 炮塔 / 狙击塔转向目标，开火时后坐
      const rotating = t.type === 'arrow' || t.type === 'cannon' || t.type === 'sniper';
      let aim = this.aim.get(t.id);
      if (aim == null) aim = -Math.PI / 2;
      const sinceFire = now - (this.fireAt.get(t.id) ?? -9);
      const kick = t.type === 'cannon' ? 5 : t.type === 'sniper' ? 4 : 2.5;
      const recoil = sinceFire >= 0 && sinceFire < 0.14 ? (1 - sinceFire / 0.14) * kick : 0;
      const tx = rotating ? x - Math.cos(aim) * recoil : x;
      const ty = rotating ? y - Math.sin(aim) * recoil : y;
      drawSprite(ctx, top, tx, ty, { ...opts, rot: rotating ? aim : 0 });

      // 专精徽标（0.51.0）：P≥3 且已选的塔在右上角带一枚 A / B 徽标（形状也区分，不只靠颜色）
      const branchCfg = game.towerBranch ? game.towerBranch(t) : null;
      if (branchCfg) this.drawBranchBadge(ctx, t, x, y, branchCfg);
      /** 配方塔变种（0.52.0）：并排两枚小宝石，按源塔顺序显示各自源专精（A 金菱形 / B 青圆） */
      const variantCfg = game.towerVariant ? game.towerVariant(t) : null;
      if (variantCfg) this.drawVariantBadges(ctx, t, x, y);

      // 0.50.0：4 / 5 / 6 级的外观由 art.js 的塔图层自己表现（金环 / 菱形 / 八芒星），
      // 不再额外叠一枚对所有高等级都相同的金色三角标 —— 那样反而看不出具体等级。

      /**
       * 塔被压制（0.36.0 沉默者 / 0.37.0 巨像 P2 震晕）：灰环 + 三颗小星星。
       * **没有这个提示，玩家会以为塔在「偷懒」** —— 沉默者是暗改，视觉必须补上。
       */
      if (game.time < (t.stunUntil || 0)) {
        ctx.beginPath();
        ctx.arc(x, y - 4, 20, 0, TAU);
        ctx.setLineDash([3, 4]);
        ctx.lineWidth = 2;
        ctx.strokeStyle = 'rgba(78,107,142,0.95)';
        ctx.stroke();
        ctx.setLineDash([]);
        for (let i = 0; i < 3; i++) {
          const a = now * 2.6 + (i * TAU) / 3;
          const sx = x + Math.cos(a) * 13;
          const sy = y - 20 + Math.sin(a) * 5;
          ctx.beginPath();
          ctx.arc(sx, sy, 1.9, 0, TAU);
          ctx.fillStyle = '#C9F0FF';
          ctx.fill();
        }
      }

      // 联机时用塔主配色在外圈标一下，方便分清谁的塔
      if (game.playerCount > 1) {
        ctx.beginPath();
        ctx.ellipse(x, y + 3, 22, 10.4, 0, 0, TAU);
        ctx.strokeStyle = PLAYER_COLORS[(t.owner ?? 0) % PLAYER_COLORS.length];
        ctx.globalAlpha = 0.7;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }

      if (selected) {
        ctx.beginPath();
        ctx.ellipse(x, y + 3, 24, 11.4, 0, 0, TAU);
        ctx.strokeStyle = COL.slotHover;
        ctx.lineWidth = 2.2;
        ctx.stroke();
      }

      if (stunned) {
        ctx.beginPath();
        ctx.arc(x, y - 2, 21, 0, TAU);
        ctx.fillStyle = 'rgba(20,24,14,0.35)';
        ctx.fill();
        // 电火花
        ctx.strokeStyle = '#FAC775';
        ctx.lineWidth = 1.4;
        for (let i = 0; i < 3; i++) {
          const a = now * 9 + i * 2.1 + t.id;
          ctx.beginPath();
          ctx.moveTo(x + Math.cos(a) * 8, y - 4 + Math.sin(a) * 6);
          ctx.lineTo(x + Math.cos(a + 0.4) * 15, y - 4 + Math.sin(a + 0.4) * 11);
          ctx.stroke();
        }
        ctx.fillStyle = COL.text;
        ctx.font = '600 11px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('瘫痪', x, y - 30);
      }

      // 等级点
      for (let i = 0; i < 3; i++) {
        ctx.beginPath();
        ctx.arc(x - 8 + i * 8, y + 20, 2.8, 0, TAU);
        ctx.fillStyle = i < t.level ? def.color : 'rgba(20,24,14,0.25)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.8)';
        ctx.lineWidth = 0.8;
        ctx.stroke();
      }
    }
  }

  /** 0.51.0：塔的专精徽标 —— A 暖金菱形 / B 青绿圆形；不重画塔精灵 */
  drawBranchBadge(ctx, t, x, y, cfg) {
    const keys = Object.keys(TOWER_BRANCHES[t.type] || {});
    const isB = keys.indexOf(cfg.id) === 1;
    const bx = x + 17;
    const by = y - 27;
    ctx.save();
    ctx.beginPath();
    if (isB) {
      ctx.arc(bx, by, 6.2, 0, TAU);
    } else {
      ctx.moveTo(bx, by - 7.4);
      ctx.lineTo(bx + 7.4, by);
      ctx.lineTo(bx, by + 7.4);
      ctx.lineTo(bx - 7.4, by);
      ctx.closePath();
    }
    ctx.fillStyle = isB ? '#1D9E75' : '#C99A2E';
    ctx.fill();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = '#FFF9E8';
    ctx.stroke();
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 8px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(isB ? 'B' : 'A', bx, by + 0.5);
    ctx.restore();
  }

  /** 0.52.0：配方变种双徽标 —— 左 = 源 A 的专精、右 = 源 B 的专精；仍不画新精灵 */
  drawVariantBadges(ctx, t, x, y) {
    const order = TOWERS[t.type]?.sources || [];
    const bits = order.map((type) => {
      const src = (t.recipeSources || []).find((s) => s.type === type);
      const keys = Object.keys(TOWER_BRANCHES[type] || {});
      return keys.indexOf(src?.branch) === 1 ? 1 : 0;
    });
    for (let i = 0; i < bits.length; i++) {
      const isB = bits[i] === 1;
      const bx = x + 12 + i * 14;
      const by = y - 27;
      ctx.save();
      ctx.beginPath();
      if (isB) {
        ctx.arc(bx, by, 5.4, 0, TAU);
      } else {
        ctx.moveTo(bx, by - 6.4);
        ctx.lineTo(bx + 6.4, by);
        ctx.lineTo(bx, by + 6.4);
        ctx.lineTo(bx - 6.4, by);
        ctx.closePath();
      }
      ctx.fillStyle = isB ? '#1D9E75' : '#C99A2E';
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = '#FFF9E8';
      ctx.stroke();
      ctx.fillStyle = '#FFFFFF';
      ctx.font = 'bold 6px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(isB ? 'B' : 'A', bx, by + 0.5);
      ctx.restore();
    }
  }

  monsterPos(game, m, dt) {
    let d = m.dist;
    if (game.time >= m.stunUntil) {
      const f = game.time < m.slowUntil ? 1 - m.slowFactor : 1;
      d += m.speed * f * dt;
    }
    return game.map.pointAt(m.lane, d);
  }

  drawMonsters(ctx, game, dt, now) {
    for (const m of game.monsters) {
      const def = MONSTERS[m.type];
      const p = this.monsterPos(game, m, dt);
      const r = def.r;
      const stunned = game.time < m.stunUntil;
      const slowed = !stunned && game.time < m.slowUntil;
      /**
       * 眩晕来源（0.32.0）：'ice' 冰冻 / 'shock' 电磁瘫痪 / 'bash' 震地重锤。
       * 以前这里只有 `stunned` 一个布尔，**所有眩晕都画成冰壳**——
       * 电磁塔把怪电住、英雄把它震晕，看起来都像被冰塔冻住了，玩家分不清是谁的功劳。
       * 读不到 `stunKind`（老快照）时按冰冻处理，保持原样。
       */
      const stunKind = m.stunKind || 'ice';
      /** 电击时身体轻微抖动（纯表现） */
      const jitter = stunned && stunKind === 'shock' ? Math.sin(now * 60 + m.id) * 1.3 : 0;

      // 朝向：只有横向移动时更新
      if (Math.abs(p.dirX) > 0.05) this.face.set(m.id, p.dirX < 0);
      const flip = this.face.get(m.id) ?? false;

      const yOff = m.flying ? -9 + Math.sin(now * 6 + m.id) * 2 : 0;
      if (m.flying) {
        ctx.beginPath();
        ctx.ellipse(p.x, p.y + r + 3, r * 0.8, r * 0.32, 0, 0, TAU);
        ctx.fillStyle = 'rgba(20,30,10,0.18)';
        ctx.fill();
      }

      // 精英 / Boss 脚下的光圈
      if (def.elite || def.boss) {
        ctx.beginPath();
        ctx.ellipse(p.x, p.y + r * 0.9, r * 1.35, r * 0.5, 0, 0, TAU);
        ctx.fillStyle = def.boss ? 'rgba(226,75,74,0.22)' : 'rgba(83,74,183,0.22)';
        ctx.fill();
      }

      /**
       * 出场 0.35 秒从小长到大（0.30.0）。
       * 虫母召唤的幼虫原来「凭空出现」，现在能看出是「刚被生出来」；
       * 小兵从出生门出来时也顺带有了一个冒头的动作。
       * `bornAt` 是 sim 时间（会随快照过来），读不到就当老怪处理，别让 scale 变成 NaN。
       */
      const born = Number.isFinite(m.bornAt) ? m.bornAt : -99;
      const age = Math.max(0, game.time - born);
      const grow = age < 0.35 ? 0.45 + 0.55 * (age / 0.35) : 1;

      const sprite = SPRITES[`m_${m.type}`];
      /**
       * 迷雾规则（0.34.0）：没被照亮的**地面怪**压暗 + 缩一点，读作「在雾里，打不着」。
       * 它必须和「能打到 / 打不到」一一对应，否则玩家会对着看不见的怪空放技能。
       * 判定直接问 sim（`game.isLit`）——渲染层不自己算光源，避免两边不一致。
       */
      const dark = game.hasRule && game.hasRule('fog') && !game.isLit(m);
      const darkAlpha = MAP_RULES.fog?.darkAlpha ?? 0.42;
      // 残影（0.37.0）：整只半透明，读作「这不是本体」
      const ghost = m.type === 'void_decoy';
      if (dark) ctx.globalAlpha = darkAlpha;
      else if (ghost) ctx.globalAlpha = 0.6;
      drawSprite(ctx, sprite, p.x + jitter, p.y + yOff, {
        flip,
        phase: stunned ? 0 : now + m.id * 0.37,
        scale: grow * (dark ? 0.92 : 1),
        palette: { main: dark ? '#6E6A62' : def.color },
      });
      if (dark || ghost) ctx.globalAlpha = 1;

      /**
       * 转阶段的无敌（0.37.0）：Boss 身上一层金色保护罩。
       * 只在 1 秒内出现，所以必须够亮 —— 它是「现在打不动」的唯一提示。
       */
      if (def.boss && game.time < (m.invulnUntil || 0)) {
        ctx.beginPath();
        ctx.arc(p.x, p.y + yOff - 4, r + 12, 0, TAU);
        ctx.strokeStyle = 'rgba(255,241,201,0.9)';
        ctx.lineWidth = 3;
        ctx.stroke();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineWidth = 1.4;
        ctx.strokeStyle = '#FFF1C9';
        ctx.stroke();
        ctx.globalCompositeOperation = 'source-over';
      }

      /**
       * 护盾（0.36.0）：护盾怪与「入盾」词条的泡泡。
       * 画法故意做成**半透明蓝色罩子 + 亮边**，因为「盾还在 / 盾破了」直接影响要不要补一发直接伤害。
       */
      if (m.shield > 0) {
        const k = Math.min(1, m.shield / Math.max(1, m.maxHp * 0.3));
        ctx.beginPath();
        ctx.arc(p.x, p.y + yOff - 2, r + 6, 0, TAU);
        ctx.fillStyle = `rgba(120,190,255,${0.08 + 0.12 * k})`;
        ctx.fill();
        ctx.strokeStyle = `rgba(150,215,255,${0.55 + 0.35 * k})`;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }

      /**
       * 「隐匿」词条（0.36.0）：只被近程塔打得到，所以画成半透明 + 一圈虚线，
       * 读作「这东西在闪，远程锁定不了」。别画成完全看不见 —— 玩家得知道它在。
       */
      if (m.hidden) {
        ctx.globalAlpha = 0.55;
        ctx.beginPath();
        ctx.arc(p.x, p.y + yOff - 2, r + 5, 0, TAU);
        ctx.setLineDash([3, 5]);
        ctx.lineWidth = 1.4;
        ctx.strokeStyle = 'rgba(40,44,36,0.55)';
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
      }

      /**
       * Boss 的「要放招了」预告（0.30.0）：
       *   · 虫母：召唤前 2.5 秒，腹部卵囊发绿光、越闪越快
       *   · 虚空行者：瞬移前 1.5 秒，一圈紫环往里收（塌缩感）
       * 计时器跟着快照走，所以联机时看别人的路也一样能预警。
       * **必须画在精灵之后**：画在之前会被不透明的身体整块盖住（第一版就是这么错的）。
       */
      if (def.summonEvery && m.summonTimer < 2.5) {
        const k = 1 - m.summonTimer / 2.5;
        const pulse = 0.35 + 0.45 * Math.abs(Math.sin(now * (6 + k * 8)));
        ctx.beginPath();
        ctx.ellipse(p.x - 13 * (flip ? -1 : 1), p.y + 2 + yOff, 12 + k * 5, 9 + k * 4, 0, 0, TAU);
        ctx.fillStyle = `rgba(151,196,89,${(pulse * (0.35 + k * 0.5)).toFixed(3)})`;
        ctx.fill();
        ctx.strokeStyle = `rgba(234,243,222,${(pulse * 0.8).toFixed(3)})`;
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
      if (def.blinkEvery && m.blinkTimer < 1.5) {
        const k = 1 - m.blinkTimer / 1.5;
        ctx.beginPath();
        ctx.arc(p.x, p.y + yOff - 4, (1 - k) * 34 + 10, 0, TAU);
        ctx.strokeStyle = `rgba(175,169,236,${(0.25 + k * 0.5).toFixed(3)})`;
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      const cy = p.y + yOff;
      if (stunned && stunKind === 'shock') {
        /**
         * 电磁瘫痪：身体周围一圈电光 + 三道乱窜的电弧（0.32.0）。
         * 配色用电磁塔的电光黄，和冰壳的冰蓝一眼可辨。
         */
        ctx.beginPath();
        ctx.arc(p.x, cy, r + 4, 0, TAU);
        ctx.strokeStyle = 'rgba(20,24,14,0.3)';
        ctx.lineWidth = 3.6;
        ctx.stroke();
        ctx.strokeStyle = '#FAC775';
        ctx.lineWidth = 2;
        ctx.stroke();
        for (let i = 0; i < 3; i++) {
          const a0 = now * 11 + i * 2.1 + m.id;
          ctx.beginPath();
          ctx.moveTo(p.x + Math.cos(a0) * (r + 2), cy + Math.sin(a0) * (r + 2));
          ctx.lineTo(p.x + Math.cos(a0 + 0.5) * (r + 11), cy + Math.sin(a0 + 0.5) * (r + 11));
          ctx.lineTo(p.x + Math.cos(a0 + 1.0) * (r + 2), cy + Math.sin(a0 + 1.0) * (r + 2));
          ctx.strokeStyle = i === 0 ? '#FFFFFF' : '#FAC775';
          ctx.lineWidth = 2.2;
          ctx.lineJoin = 'round';
          ctx.stroke();
        }
      } else if (stunned && stunKind === 'bash') {
        /** 震地 / 重锤：头顶一圈转星星（0.32.0） */
        const hy = cy - r - 5;
        ctx.beginPath();
        ctx.ellipse(p.x, hy, r * 0.95, r * 0.34, 0, 0, TAU);
        ctx.strokeStyle = 'rgba(20,24,14,0.3)';
        ctx.lineWidth = 3;
        ctx.stroke();
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 1.4;
        ctx.stroke();
        for (let i = 0; i < 3; i++) {
          const a = now * 5 + i * (TAU / 3) + m.id;
          drawSprite(ctx, SPRITES.fx_star, p.x + Math.cos(a) * r * 0.95, hy + Math.sin(a) * r * 0.34, {
            scale: 0.6,
            rot: a,
            palette: { main: '#FAC775', dark: '#854F0B' },
          });
        }
      } else if (stunned) {
        // 冰冻：罩一层冰壳
        ctx.beginPath();
        ctx.moveTo(p.x - r - 3, cy + r + 2);
        ctx.lineTo(p.x - r - 1, cy - r * 0.4);
        ctx.lineTo(p.x - r * 0.4, cy - r - 5);
        ctx.lineTo(p.x + r * 0.5, cy - r - 4);
        ctx.lineTo(p.x + r + 3, cy - r * 0.2);
        ctx.lineTo(p.x + r + 2, cy + r + 2);
        ctx.closePath();
        ctx.fillStyle = 'rgba(181,216,247,0.42)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.9)';
        ctx.lineWidth = 1.4;
        ctx.stroke();
      } else if (slowed) {
        ctx.beginPath();
        ctx.arc(p.x, cy, r + 3, 0, TAU);
        ctx.strokeStyle = COL.ice;
        ctx.lineWidth = 2;
        ctx.stroke();
        drawSprite(ctx, SPRITES.fx_snow, p.x - r, cy - r, { scale: 0.45, phase: now * 2 });
      }

      if (m.poisonStacks > 0 && game.time < m.poisonUntil) {
        const n = Math.min(3, m.poisonStacks);
        for (let i = 0; i < n; i++) {
          const ph = now * 2.4 + i * 1.7 + m.id;
          drawSprite(ctx, SPRITES.fx_bubble, p.x - r + 2 + i * 5, cy + r * 0.4 - ((ph % 2) / 2) * 12, {
            scale: 0.42,
            alpha: 1 - ((ph % 2) / 2) * 0.8,
          });
        }
      }
      if (game.time < m.burnUntil) {
        drawSprite(ctx, SPRITES.fx_flame, p.x + r * 0.5, cy - r * 0.9, { scale: 0.55, phase: now + m.id });
      }

      // 血条
      const bw = Math.max(18, r * 2.2);
      const ratio = Math.max(0, m.hp / m.maxHp);
      const by = cy - r - 9;
      ctx.fillStyle = COL.hpBack;
      ctx.beginPath();
      ctx.roundRect(p.x - bw / 2 - 1, by - 1, bw + 2, 5.5, 2.5);
      ctx.fill();
      ctx.fillStyle = ratio > 0.35 ? COL.hp : COL.hpLow;
      ctx.beginPath();
      ctx.roundRect(p.x - bw / 2, by, Math.max(2, bw * ratio), 3.5, 2);
      ctx.fill();

      /**
       * Boss 的阶段刻度（0.37.0）：血条上 66% / 33% 各一道竖线，
       * 让玩家能预判「下一次转阶段还有多远」—— 阶段效果是可见的，刻度也必须是可见的。
       */
      if (def.boss) {
        const at = [0.66, 0.33];
        for (const frac of at) {
          const x = p.x - bw / 2 + bw * frac;
          ctx.beginPath();
          ctx.moveTo(x, by - 0.5);
          ctx.lineTo(x, by + 4);
          ctx.lineWidth = 1.2;
          ctx.strokeStyle = 'rgba(255,255,255,0.85)';
          ctx.stroke();
        }
        if (m.phase > 1) {
          ctx.fillStyle = m.phase === 3 ? COL.hpLow : '#FAC775';
          ctx.font = '700 9px system-ui, sans-serif';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(`P${m.phase}`, p.x + bw / 2 + 3, by + 2);
        }
      }

      // 词条标记：血条上方一排小菱形
      if (m.traits && m.traits.length) {
        const n = m.traits.length;
        for (let i = 0; i < n; i++) {
          const tx = p.x - ((n - 1) * 7) / 2 + i * 7;
          const ty = by - 6;
          ctx.fillStyle = '#534AB7';
          ctx.beginPath();
          ctx.moveTo(tx, ty - 3.4);
          ctx.lineTo(tx + 3.4, ty);
          ctx.lineTo(tx, ty + 3.4);
          ctx.lineTo(tx - 3.4, ty);
          ctx.closePath();
          ctx.fill();
          ctx.strokeStyle = '#FFFFFF';
          ctx.lineWidth = 0.7;
          ctx.stroke();
        }
      }
    }
  }

  drawClones(ctx, game, now) {
    for (const c of game.clones) {
      drawSprite(ctx, SPRITES.clone, c.x, c.y, { phase: now + c.x * 0.01, alpha: 0.72, palette: { main: '#F0997B' } });
    }
  }

  heroPos(game, p, dt) {
    const h = p.hero;
    if (h.dead) return { x: h.x, y: h.y };
    const dx = h.tx - h.x;
    const dy = h.ty - h.y;
    const d = Math.hypot(dx, dy);
    const step = game.heroDef(p.id).speed * p.mods.hero.speedMul * dt;
    if (d <= 1 || d <= step) return { x: h.tx, y: h.ty };
    return { x: h.x + (dx / d) * step, y: h.y + (dy / d) * step };
  }

  /** 联机时每名玩家一个英雄，各用各的配色 */
  drawHeroes(ctx, game, dt, now) {
    for (const p of game.players) this.drawHero(ctx, game, p, dt, now);
  }

  drawHero(ctx, game, p, dt, now) {
    const h = p.hero;
    const pos = this.heroPos(game, p, dt);
    const color = PLAYER_COLORS[p.id % PLAYER_COLORS.length];
    const isMe = p.id === game.viewPid;
    const moving = !h.dead && Math.hypot(h.tx - h.x, h.ty - h.y) > 4;
    if (moving && Math.abs(h.tx - h.x) > 2) this.face.set(`h${p.id}`, h.tx < h.x);
    const flip = this.face.get(`h${p.id}`) ?? false;

    // 指挥官光环
    if (p.mods.hero.commanderAura > 0 && !h.dead) {
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, COMMANDER_RADIUS, 0, TAU);
      ctx.strokeStyle = 'rgba(216,90,48,0.25)';
      ctx.lineWidth = 1.2;
      ctx.setLineDash([5, 6]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 移动目标标记
    if (moving) {
      ctx.beginPath();
      ctx.arc(h.tx, h.ty, 5 + Math.sin(now * 8) * 1.5, 0, TAU);
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.6;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    if (h.dead) {
      drawSprite(ctx, SPRITES.hero_dead, pos.x, pos.y, { phase: now });
      ctx.fillStyle = COL.text;
      ctx.font = '600 12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${Math.ceil(h.reviveTimer)}`, pos.x, pos.y - 20);
      return;
    }

    const bob = moving ? Math.sin(now * 13) * 1.4 : Math.sin(now * 2.4 + p.id) * 0.6;
    // 三名英雄各有一套造型：pyro 的精灵 key 是老的 'hero'（不改名，免得画廊 / 截图脚本全要改）
    const sprite = SPRITES[p.heroId === 'pyro' ? 'hero' : `hero_${p.heroId}`] || SPRITES.hero;
    drawSprite(ctx, sprite, pos.x, pos.y + bob, { flip, phase: now + p.id, palette: { main: color } });

    if (isMe) {
      // 自己的英雄：脚下一圈 + 头顶一个小箭头，联机时一眼能找到自己
      ctx.beginPath();
      ctx.ellipse(pos.x, pos.y + 14, 14, 5, 0, 0, TAU);
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(pos.x, pos.y - 31);
      ctx.lineTo(pos.x - 5, pos.y - 38);
      ctx.lineTo(pos.x + 5, pos.y - 38);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
    }

    // 等级
    ctx.fillStyle = COL.text;
    ctx.font = '600 11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`Lv${h.level}`, pos.x + 15, pos.y + 4);

    // 血条
    const ratio = Math.max(0, h.hp / game.heroMaxHp(p.id));
    ctx.fillStyle = COL.hpBack;
    ctx.beginPath();
    ctx.roundRect(pos.x - 19, pos.y + 19, 38, 6, 3);
    ctx.fill();
    ctx.fillStyle = ratio > 0.4 ? COL.hp : COL.hpLow;
    ctx.beginPath();
    ctx.roundRect(pos.x - 18, pos.y + 20, Math.max(2, 36 * ratio), 4, 2);
    ctx.fill();

    // 挨打提示
    if (game.time - h.lastHitAt < 0.25) {
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, MELEE_RADIUS, 0, TAU);
      ctx.strokeStyle = 'rgba(226,75,74,0.55)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
  }

  drawZones(ctx, game, now) {
    for (const z of game.zones) {
      if (z.kind === 'firestorm') {
        const left = z.until - game.time;
        // 夹到 0–1：`left` 可能是负数（已过期的那一帧），负数会拼出非法颜色串
        const a = clamp(left / 0.5, 0, 1);
        ctx.beginPath();
        ctx.arc(z.x, z.y, z.radius, 0, TAU);
        ctx.fillStyle = `rgba(239,159,39,${0.16 * a})`;
        ctx.fill();
        ctx.strokeStyle = `rgba(216,90,48,${0.55 * a})`;
        ctx.lineWidth = 1.6;
        ctx.stroke();
        // 火舌：绕着圈转
        const n = 9;
        for (let i = 0; i < n; i++) {
          const ang = (i / n) * TAU + now * 0.8;
          const rr = z.radius * (0.35 + 0.5 * Math.abs(Math.sin(now * 1.7 + i * 2.3)));
          drawSprite(ctx, SPRITES.fx_flame, z.x + Math.cos(ang) * rr, z.y + Math.sin(ang) * rr * 0.9, {
            scale: 0.8 + 0.3 * Math.sin(now * 6 + i),
            alpha: 0.85 * a,
            phase: now + i,
          });
        }
      } else if (z.kind === 'meteor') {
        /**
         * 落地进度：0 = 还挂在天上（刚标记落点），1 = 砸到地上。
         *
         * ⚠️ 0.25.2 修的崩溃：这里原来写死 `total = 1.0`、`k = 1 - left / total`，
         * 而大招「陨石雨」的三颗是**错开落地**的（`gap = 0.35`，第三颗 `until` 在 1.25 秒后），
         * 于是 `k = -0.25` → `z.radius * k` 是负半径 → `ctx.arc()` 抛 IndexSizeError →
         * 整个 `draw()` 中断 → `frame()` 没走到 `requestAnimationFrame` → **游戏直接卡死**。
         * 所以：用「下落窗口」算进度并夹到 0–1，负数永远不可能出现。
         */
        const foll = 0.9; // 最后 0.9 秒才是「下落」阶段
        const left = z.until - game.time;
        const k = clamp(1 - left / foll, 0, 1);
        ctx.beginPath();
        ctx.arc(z.x, z.y, z.radius, 0, TAU);
        ctx.setLineDash([6, 5]);
        ctx.strokeStyle = 'rgba(216,90,48,0.75)';
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(z.x, z.y, Math.max(0.1, z.radius * k), 0, TAU);
        ctx.fillStyle = 'rgba(216,90,48,0.14)';
        ctx.fill();
        // 十字准星
        ctx.beginPath();
        ctx.moveTo(z.x - 9, z.y);
        ctx.lineTo(z.x + 9, z.y);
        ctx.moveTo(z.x, z.y - 9);
        ctx.lineTo(z.x, z.y + 9);
        ctx.strokeStyle = 'rgba(216,90,48,0.9)';
        ctx.lineWidth = 1.4;
        ctx.stroke();
        // 下落的陨石：只在下落窗口里画（还早的那几颗只显示落点准星，
        // 否则三颗陨石会同时挂在天上，看不出「一颗接一颗」）
        if (k > 0 && k < 0.92) {
          const d = (1 - k) * 260;
          const mx = z.x + d * 0.5;
          const my = z.y - d;
          ctx.beginPath();
          ctx.arc(mx, my, 12, 0, TAU);
          ctx.fillStyle = '#D85A30';
          ctx.fill();
          ctx.beginPath();
          ctx.arc(mx - 3, my + 3, 6, 0, TAU);
          ctx.fillStyle = '#FAC775';
          ctx.fill();
          ctx.beginPath();
          ctx.moveTo(mx + 5, my - 5);
          ctx.lineTo(mx + 46, my - 60);
          ctx.lineTo(mx + 14, my - 12);
          ctx.closePath();
          ctx.fillStyle = 'rgba(239,159,39,0.55)';
          ctx.fill();
        }
      }
    }
  }

  /** sim 里的飞行物（英雄火球 / 陨石） */
  drawProjectiles(ctx, game, dt, now) {
    for (const p of game.projectiles) {
      const dx = p.tx - p.x;
      const dy = p.ty - p.y;
      const d = Math.hypot(dx, dy);
      const step = p.speed * dt;
      const x = d <= step ? p.tx : p.x + (dx / d) * step;
      const y = d <= step ? p.ty : p.y + (dy / d) * step;
      const rot = Math.atan2(dy, dx);
      const k = p.small ? 0.7 : 1.15;
      // 拖尾（0.32.0）：原来只有两粒余烬，陨石 / 火球飞起来看不出轨迹
      const tl = p.small ? 16 : 30;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x - Math.cos(rot) * tl, y - Math.sin(rot) * tl);
      ctx.lineTo(x, y);
      ctx.lineWidth = 7 * k;
      ctx.strokeStyle = 'rgba(20,24,14,0.24)';
      ctx.stroke();
      ctx.lineWidth = 4.4 * k;
      ctx.strokeStyle = '#EF9F27';
      ctx.globalAlpha = 0.75;
      ctx.stroke();
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineWidth = 2.2 * k;
      ctx.strokeStyle = '#FFF1C9';
      ctx.globalAlpha = 0.7;
      ctx.stroke();
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.lineCap = 'butt';
      drawSprite(ctx, SPRITES.p_fire, x, y, { rot, scale: k * 1.1, phase: now });
      // 尾焰
      for (let i = 1; i <= 3; i++) {
        drawSprite(ctx, SPRITES.fx_ember, x - Math.cos(rot) * i * 8, y - Math.sin(rot) * i * 8, {
          scale: k * (1.15 - i * 0.22),
          alpha: 0.85 - i * 0.2,
        });
      }
    }
  }

  // ───────────────────────── 特效绘制 ─────────────────────────

  /** 地表贴花（焦痕）画在角色下面 */
  drawDecals(ctx, dt) {
    for (const f of this.fx) {
      if (f.kind !== 'decal' || f.life < 0) continue;
      f.life += dt;
      const k = f.life / f.dur;
      const a = k < 0.7 ? 1 : 1 - (k - 0.7) / 0.3;
      ctx.beginPath();
      ctx.ellipse(f.x, f.y, f.r, f.r * 0.55, 0, 0, TAU);
      ctx.fillStyle = `rgba(40,28,22,${0.34 * a})`;
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(f.x, f.y, f.r * 0.55, f.r * 0.3, 0, 0, TAU);
      ctx.fillStyle = `rgba(20,14,10,${0.3 * a})`;
      ctx.fill();
    }
    this.fx = this.fx.filter((f) => !(f.kind === 'decal' && f.life >= f.dur));
  }

  drawFx(ctx, dt) {
    if (!this.fx.length) return;
    for (const f of this.fx) {
      if (f.kind === 'decal') continue;
      f.life += dt;
      if (f.life < 0) continue;
      const k = Math.min(1, f.life / f.dur);
      /**
       * 0.32.0：alpha 从线性改成**缓出**（1 - k²）。
       * 线性淡出意味着效果在生命周期一半时只剩 50% 亮度——叠加浅色草地后基本看不见。
       * 缓出让它在大部分时间里保持饱满，最后一小段才收掉。
       */
      const a = 1 - k * k;

      switch (f.kind) {
        case 'proj': {
          const pos = (t) => [
            f.x1 + (f.x2 - f.x1) * t,
            f.y1 + (f.y2 - f.y1) * t - (f.arc ? f.arc * 4 * t * (1 - t) : 0),
          ];
          const [x, y] = pos(k);
          const rot = Math.atan2(f.y2 - f.y1, f.x2 - f.x1);
          if (f.arc) {
            ctx.beginPath();
            ctx.ellipse(x, f.y1 + (f.y2 - f.y1) * k + 6, 5, 2, 0, 0, TAU);
            ctx.fillStyle = 'rgba(20,30,10,0.18)';
            ctx.fill();
          }
          // 拖尾（0.32.0）：原来只有一颗孤零零的弹体，飞得快时几乎看不出轨迹
          const sc = f.scale ?? 1;
          const [bx, by] = pos(Math.max(0, k - 0.22));
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(bx, by);
          ctx.lineTo(x, y);
          ctx.lineWidth = 5.5 * sc;
          ctx.strokeStyle = 'rgba(20,24,14,0.26)';
          ctx.stroke();
          ctx.lineWidth = 3.2 * sc;
          ctx.strokeStyle = f.trail || '#FFFFFF';
          ctx.globalAlpha = 0.8;
          ctx.stroke();
          ctx.globalAlpha = 1;
          ctx.lineCap = 'butt';
          drawSprite(ctx, SPRITES[f.name], x, y, { rot, scale: sc * 1.12 });
          break;
        }
        case 'bolt': {
          // 闪电：每一帧重新抖一次折线
          const seg = 6;
          const dx = f.x2 - f.x1;
          const dy = f.y2 - f.y1;
          const nx = -dy / (Math.hypot(dx, dy) || 1);
          const ny = dx / (Math.hypot(dx, dy) || 1);
          const pts = [];
          for (let i = 0; i <= seg; i++) {
            const t = i / seg;
            const j = i === 0 || i === seg ? 0 : Math.sin((f.seed + i * 7.3 + f.life * 60) * 12.9898) * 10;
            pts.push([f.x1 + dx * t + nx * j, f.y1 + dy * t + ny * j]);
          }
          const stroke = (w, col, al, comp = 'source-over') => {
            ctx.beginPath();
            ctx.moveTo(pts[0][0], pts[0][1]);
            for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
            ctx.lineWidth = w;
            ctx.strokeStyle = col;
            ctx.globalAlpha = al;
            ctx.lineJoin = 'round';
            ctx.lineCap = 'round';
            ctx.globalCompositeOperation = comp;
            ctx.stroke();
            ctx.globalCompositeOperation = 'source-over';
            ctx.globalAlpha = 1;
            ctx.lineCap = 'butt';
          };
          const wide = f.color || '#7F77DD';
          const mid = f.color || '#CECBF6';
          // 暗衬底 → 外层辉光 → 亮芯 → 白芯 → 叠加发光（0.32.0：原来只有 5 / 2 / 1 三层，太细）
          stroke(9, 'rgba(20,24,14,0.28)', a * 0.75);
          stroke(6.5, wide, 0.5 * a);
          stroke(3.2, mid, a);
          stroke(1.5, '#FFFFFF', a);
          stroke(3.4, mid, 0.55 * a, 'lighter');
          // 落点闪一下
          ctx.beginPath();
          ctx.arc(f.x2, f.y2, 8, 0, TAU);
          ctx.fillStyle = '#FFFFFF';
          ctx.globalCompositeOperation = 'lighter';
          ctx.globalAlpha = 0.7 * a;
          ctx.fill();
          ctx.globalCompositeOperation = 'source-over';
          ctx.globalAlpha = 1;
          break;
        }
        case 'beam': {
          // 狙击弹道（0.17.0 / 0.32.0 加粗）：外层柔光 + 亮芯 + 叠加发光
          const line = (w, col, al, comp = 'source-over') => {
            ctx.beginPath();
            ctx.moveTo(f.x1, f.y1);
            ctx.lineTo(f.x2, f.y2);
            ctx.lineCap = 'round';
            ctx.lineWidth = w;
            ctx.strokeStyle = col;
            ctx.globalAlpha = al;
            ctx.globalCompositeOperation = comp;
            ctx.stroke();
            ctx.globalCompositeOperation = 'source-over';
            ctx.globalAlpha = 1;
            ctx.lineCap = 'butt';
          };
          line(8, 'rgba(20,24,14,0.24)', a * 0.7);
          line(6, f.color, 0.5 * a);
          line(2.4, '#FFFFFF', a);
          line(4, f.color, 0.5 * a, 'lighter');
          break;
        }
        case 'warp': {
          // 传送轨迹（0.17.0）：虚线，读作「被挪走了」而不是「被打到了」。
          // 0.33.0 起融合也复用它（金色），所以颜色可传。
          const wc = f.color || '#5DCAA5';
          ctx.beginPath();
          ctx.moveTo(f.x1, f.y1);
          ctx.lineTo(f.x2, f.y2);
          ctx.setLineDash([7, 6]);
          ctx.lineWidth = 3.4;
          ctx.strokeStyle = 'rgba(20,24,14,0.22)';
          ctx.globalAlpha = 0.7 * a;
          ctx.stroke();
          ctx.lineWidth = 2.2;
          ctx.strokeStyle = wc;
          ctx.globalAlpha = 0.85 * a;
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.globalAlpha = 1;
          break;
        }
        case 'ring': {
          // 0.32.0：负半径会让 arc 抛异常（0.25.2 的教训），所以先夹住
          const r = Math.max(0, f.r0 + (f.r1 - f.r0) * (1 - (1 - k) * (1 - k)));
          const w = Math.max(0.5, f.width * (1 + (1 - k) * 0.35));
          ctx.beginPath();
          ctx.arc(f.x, f.y, r, 0, TAU);
          // 暗衬底：浅色草地上的亮环原本几乎看不见
          ctx.lineWidth = w + 3;
          ctx.strokeStyle = 'rgba(20,24,14,0.3)';
          ctx.globalAlpha = a * 0.8;
          ctx.stroke();
          ctx.lineWidth = w;
          ctx.strokeStyle = f.color;
          ctx.globalAlpha = a;
          ctx.stroke();
          ctx.globalCompositeOperation = 'lighter';
          ctx.lineWidth = w * 0.7;
          ctx.strokeStyle = f.color;
          ctx.globalAlpha = a * 0.55;
          ctx.stroke();
          ctx.globalCompositeOperation = 'source-over';
          ctx.globalAlpha = 1;
          break;
        }
        case 'flash': {
          const r = Math.max(0, f.r * (0.6 + 0.4 * k));
          ctx.beginPath();
          ctx.arc(f.x, f.y, r * 1.14, 0, TAU);
          ctx.fillStyle = 'rgba(20,24,14,0.22)';
          ctx.globalAlpha = a;
          ctx.fill();
          ctx.beginPath();
          ctx.arc(f.x, f.y, r, 0, TAU);
          ctx.fillStyle = f.color;
          ctx.globalAlpha = 0.88 * a;
          ctx.fill();
          ctx.beginPath();
          ctx.arc(f.x, f.y, r * 0.55, 0, TAU);
          ctx.fillStyle = '#FFFFFF';
          ctx.globalCompositeOperation = 'lighter';
          ctx.globalAlpha = 0.8 * a;
          ctx.fill();
          ctx.globalCompositeOperation = 'source-over';
          ctx.globalAlpha = 1;
          break;
        }
        case 'shock': {
          // 实心冲击盘（0.32.0 新增）：爆炸原来只有环，中间是空的，所以「炸到哪」不明显
          const r = Math.max(0, f.r * (0.35 + 0.65 * (1 - (1 - k) * (1 - k))));
          const g = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, r);
          g.addColorStop(0, 'rgba(255,255,255,0.85)');
          g.addColorStop(0.55, f.color);
          g.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.beginPath();
          ctx.arc(f.x, f.y, r, 0, TAU);
          ctx.fillStyle = g;
          ctx.globalAlpha = 0.55 * a;
          ctx.fill();
          ctx.globalCompositeOperation = 'lighter';
          ctx.globalAlpha = 0.35 * a;
          ctx.fill();
          ctx.globalCompositeOperation = 'source-over';
          ctx.globalAlpha = 1;
          break;
        }
        case 'spark': {
          // 0.32.0：从小圆点改成沿速度方向的短划线，飞得更快也更显眼
          f.vy = (f.vy ?? 0) + (f.grav ?? 0) * dt;
          f.x += (f.vx ?? 0) * dt;
          f.y += f.vy * dt;
          const sz = Math.max(0.4, f.size * (1 - k * 0.35));
          const tx = f.x - (f.vx ?? 0) * 0.04;
          const ty = f.y - f.vy * 0.04;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(tx, ty);
          ctx.lineTo(f.x, f.y);
          ctx.lineWidth = sz * 2.4;
          ctx.strokeStyle = 'rgba(20,24,14,0.28)';
          ctx.globalAlpha = a * 0.8;
          ctx.stroke();
          ctx.lineWidth = sz * 1.7;
          ctx.strokeStyle = f.color;
          ctx.globalAlpha = a;
          ctx.stroke();
          ctx.globalCompositeOperation = 'lighter';
          ctx.lineWidth = sz;
          ctx.strokeStyle = '#FFFFFF';
          ctx.globalAlpha = a * 0.7;
          ctx.stroke();
          ctx.globalCompositeOperation = 'source-over';
          ctx.globalAlpha = 1;
          ctx.lineCap = 'butt';
          break;
        }
        case 'puff': {
          f.x += f.vx * dt;
          f.y += f.vy * dt;
          f.vx *= 0.94;
          f.vy *= 0.94;
          const r = f.r0 + (f.r1 - f.r0) * k;
          ctx.beginPath();
          ctx.arc(f.x, f.y, r, 0, TAU);
          ctx.fillStyle = f.color;
          ctx.globalAlpha = a;
          ctx.fill();
          ctx.globalAlpha = 1;
          break;
        }
        case 'sprite': {
          // ⚠️ 必须用 `?? 0` 兜住 vx / vy（0.30.0 踩到）：
          // `f.vy += ...` 在 undefined 上做加法会得到 NaN，接着 `f.y += NaN * dt` 把坐标也变成 NaN，
          // 于是 drawSprite 画在 (NaN, NaN) —— **不报错、也看不见**。
          // 以前的调用方（撒花 / 星爆）都顺手给了 vx/vy，所以这个坑一直没露出来。
          f.vy = (f.vy ?? 0) + (f.grav ?? 0) * dt;
          f.x += (f.vx ?? 0) * dt;
          f.y += f.vy * dt;
          f.rot = (f.rot ?? 0) + (f.vr ?? 0) * dt;
          drawSprite(ctx, SPRITES[f.name], f.x, f.y, {
            rot: f.rot,
            scale: f.scale ?? 1,
            alpha: f.fade ? Math.min(1, a * 1.6) : 1,
            palette: f.palette,
          });
          break;
        }
        case 'text': {
          ctx.globalAlpha = Math.min(1, a * 1.5);
          ctx.font = `600 ${f.size}px system-ui, sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.lineWidth = 3;
          ctx.strokeStyle = 'rgba(255,255,255,0.9)';
          ctx.strokeText(f.text, f.x, f.y - k * 22);
          ctx.fillStyle = f.color;
          ctx.fillText(f.text, f.x, f.y - k * 22);
          ctx.globalAlpha = 1;
          break;
        }
        default:
          break;
      }
    }
    this.fx = this.fx.filter((f) => f.kind === 'decal' || f.life < f.dur);
  }

  /** 环境：几片叶子慢慢飘过 */
  drawLeaves(ctx, map, dt, now) {
    // 0.49.3：不同地图飘不同的东西（落叶 / 草屑 / 萤火 / 雾雪 / 魂火 / 星屑）
    const amb = themeOf(map).ambient || { sprite: 'fx_leaf', alpha: 0.75 };
    if (!this.leaves.length) {
      const n = Math.round((map.w * map.h) / 90000) + 4;
      for (let i = 0; i < n; i++) {
        this.leaves.push({
          x: rnd(0, map.w), y: rnd(0, map.h),
          vx: rnd(10, 26), vy: rnd(6, 16),
          rot: rnd(0, TAU), vr: rnd(-1.4, 1.4), ph: rnd(0, 10), s: rnd(0.6, 1),
        });
      }
    }
    for (const l of this.leaves) {
      l.x += (l.vx + Math.sin(now * 1.3 + l.ph) * 10) * dt;
      l.y += l.vy * (amb.rise ? -0.55 : 1) * dt;
      l.rot += l.vr * dt;
      if (l.x > map.w + 10) l.x = -10;
      if (amb.rise) {
        if (l.y < -10) l.y = map.h + 10;
      } else if (l.y > map.h + 10) l.y = -10;
      drawSprite(ctx, SPRITES[amb.sprite] || SPRITES.fx_leaf, l.x, l.y, {
        rot: l.rot,
        scale: l.s * (amb.scale || 1),
        alpha: amb.alpha ?? 0.75,
        palette: amb.palette,
      });
    }
  }
}
