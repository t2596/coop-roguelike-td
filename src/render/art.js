// 美术资源库：全部角色 / 塔 / 装饰 / 弹道都用 **SVG 路径数据** 描述。
//
// 为什么是「SVG 路径 + Path2D」而不是位图或 SVG <image>：
//   · 路径数据就是 SVG，同一份数据可以直接拼成真正的 <svg> 标记给 DOM 界面与美术画廊用
//     （见 svgMarkup），也可以交给 Path2D 画到 Canvas 上——两处永远长一个样。
//   · Path2D 是同步的：没有图片加载期，不存在「图还没加载完」的空帧，
//     也不受 devicePixelRatio 影响，永远锐利。
//   · 每一层可以单独做动画（走路摆腿、扇翅膀、旗帜飘、火苗跳），
//     位图做不到这种「一层一个动作」的拆解。
//
// 约定：
//   · 坐标原点 = 实体中心，单位 = 逻辑像素（与 sim 的碰撞半径同一套尺度）。
//   · 角色默认**面朝 +x**，朝左由渲染层水平镜像。
//   · 颜色写成 '@key' 时从 palette 取；palette 缺 key 时按 main 自动推深 / 浅色，
//     所以怪物配色仍然以 config.js 的 MONSTERS[x].color 为唯一来源。
//   · 图层字段：
//       d       SVG path 数据（必填）
//       fill    填充色 / '@key'；省略 = 不填充
//       stroke  描边色 / '@key'；省略 = 不描边
//       sw      描边宽度
//       lv      需要的塔等级（默认 1）。塔的 2 / 3 级外观就是「多画几层」
//       anim    动画类型：bob / walk / sway / flap / pulse / spin / flicker
//       amp     动画幅度；spd 速度；pivot 支点 [x, y]
//       alpha   图层不透明度

// ───────────────────────── 路径构造器 ─────────────────────────

const f = (v) => Math.round(v * 100) / 100;

/** 圆 */
const circ = (cx, cy, r) =>
  `M${f(cx - r)},${f(cy)}a${f(r)},${f(r)} 0 1,0 ${f(2 * r)},0a${f(r)},${f(r)} 0 1,0 ${f(-2 * r)},0Z`;

/** 椭圆 */
const ell = (cx, cy, rx, ry) =>
  `M${f(cx - rx)},${f(cy)}a${f(rx)},${f(ry)} 0 1,0 ${f(2 * rx)},0a${f(rx)},${f(ry)} 0 1,0 ${f(-2 * rx)},0Z`;

/** 折线闭合 */
const poly = (pts) => `M${pts.map(([x, y]) => `${f(x)},${f(y)}`).join('L')}Z`;

/** 圆角矩形 */
const rrect = (x, y, w, h, r = 0) => {
  const rr = Math.min(r, w / 2, h / 2);
  if (rr <= 0) return poly([[x, y], [x + w, y], [x + w, y + h], [x, y + h]]);
  return (
    `M${f(x + rr)},${f(y)}H${f(x + w - rr)}A${f(rr)},${f(rr)} 0 0 1 ${f(x + w)},${f(y + rr)}` +
    `V${f(y + h - rr)}A${f(rr)},${f(rr)} 0 0 1 ${f(x + w - rr)},${f(y + h)}` +
    `H${f(x + rr)}A${f(rr)},${f(rr)} 0 0 1 ${f(x)},${f(y + h - rr)}` +
    `V${f(y + rr)}A${f(rr)},${f(rr)} 0 0 1 ${f(x + rr)},${f(y)}Z`
  );
};

/** 一串并排的小矩形（城垛、栅栏） */
const bars = (x, y, n, w, h, gap) => {
  let d = '';
  for (let i = 0; i < n; i++) d += rrect(x + i * (w + gap), y, w, h, 0);
  return d;
};

/** n 角星 */
const star = (cx, cy, ro, ri, n = 4, rot = -Math.PI / 2) => {
  const pts = [];
  for (let i = 0; i < n * 2; i++) {
    const r = i % 2 === 0 ? ro : ri;
    const a = rot + (i * Math.PI) / n;
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  return poly(pts);
};

/**
 * 绕一圈 n 个小菱形（传送陷阱的符文环，0.17.0）。
 * 单独拼成一条路径而不是 n 个图层：它们要一起转（anim: spin），分开画会有相位差。
 */
const runeRing = (cx, cy, r, n, size) => {
  let d = '';
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 - Math.PI / 2;
    const px = cx + Math.cos(a) * r;
    const py = cy + Math.sin(a) * r;
    d += poly([
      [px, py - size],
      [px + size * 0.7, py],
      [px, py + size],
      [px - size * 0.7, py],
    ]);
  }
  return d;
};

/** 水滴 / 火苗形：尖朝上 */
const drop = (cx, cy, w, h) =>
  `M${f(cx)},${f(cy - h)}Q${f(cx + w)},${f(cy - h * 0.15)} ${f(cx + w * 0.7)},${f(cy + h * 0.25)}` +
  `Q${f(cx)},${f(cy + h * 0.7)} ${f(cx - w * 0.7)},${f(cy + h * 0.25)}` +
  `Q${f(cx - w)},${f(cy - h * 0.15)} ${f(cx)},${f(cy - h)}Z`;

// ───────────────────────── 颜色工具 ─────────────────────────

function parseHex(hex) {
  if (typeof hex !== 'string' || hex[0] !== '#') return null;
  const s = hex.slice(1);
  const full = s.length === 3 ? s.split('').map((c) => c + c).join('') : s;
  const n = Number.parseInt(full, 16);
  if (Number.isNaN(n) || full.length !== 6) return null;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** amt<0 变暗，amt>0 变亮（-1..1） */
export function shade(hex, amt) {
  const rgb = parseHex(hex);
  if (!rgb) return hex;
  const t = amt < 0 ? 0 : 255;
  const k = Math.abs(amt);
  const out = rgb.map((c) => Math.round(c + (t - c) * k));
  return `#${out.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

function resolveColor(c, pal) {
  if (typeof c !== 'string') return c;
  if (c[0] !== '@') return c;
  const key = c.slice(1);
  if (pal[key]) return pal[key];
  // 没给就用 main 推：dark / darker / light / glow
  const main = pal.main || '#888780';
  if (key === 'dark') return shade(main, -0.32);
  if (key === 'darker') return shade(main, -0.55);
  if (key === 'light') return shade(main, 0.38);
  if (key === 'glow') return shade(main, 0.6);
  return main;
}

// ───────────────────────── 精灵定义 ─────────────────────────

const SHADOW = 'rgba(20,30,10,0.20)';

export const SPRITES = {
  // ═════════════ 怪物（面朝 +x） ═════════════

  /** 小兵：灰皮小妖 */
  m_grunt: {
    box: [-14, -14, 28, 30],
    layers: [
      { d: ell(0, 10, 8.5, 2.8), fill: SHADOW },
      { d: rrect(-5.6, 5, 4.2, 6, 1.6), fill: '@dark', anim: 'walk', amp: 0.5, pivot: [-3.5, 5], spd: 10 },
      { d: rrect(1.4, 5, 4.2, 6, 1.6), fill: '@dark', anim: 'walk', amp: -0.5, pivot: [3.5, 5], spd: 10 },
      { d: poly([[-6, -4], [-11.5, -9.5], [-3, -7.5]]), fill: '@main', stroke: '@dark', sw: 1 },
      { d: poly([[6, -4], [11.5, -9.5], [3, -7.5]]), fill: '@main', stroke: '@dark', sw: 1 },
      { d: ell(0, 0, 9, 8.6), fill: '@main', stroke: '@dark', sw: 1.3 },
      { d: ell(-2.6, -3.6, 3.2, 2.1), fill: 'rgba(255,255,255,0.28)' },
      { d: circ(1.6, -1.4, 2.3), fill: '#FFFFFF' },
      { d: circ(6.1, -1.4, 2.1), fill: '#FFFFFF' },
      { d: circ(2.3, -1.2, 1.05), fill: '#2C2C2A' },
      { d: circ(6.7, -1.2, 1), fill: '#2C2C2A' },
      { d: 'M-0.6,-4.8L3.4,-3.5M4.6,-3.5L8.2,-4.8', stroke: '@darker', sw: 1.2 },
      { d: 'M2.4,3.6L7.2,3.6', stroke: '@darker', sw: 1 },
    ],
  },

  /** 快速兵：橙色小狐，四条腿交替 */
  m_runner: {
    box: [-18, -13, 34, 28],
    layers: [
      { d: ell(0, 9, 10, 2.6), fill: SHADOW },
      { d: 'M-9,1Q-15,-3 -17,3', stroke: '@dark', sw: 3, anim: 'sway', amp: 0.35, pivot: [-9, 1], spd: 9 },
      { d: rrect(-6, 3, 2.6, 6, 1.2), fill: '@dark', anim: 'walk', amp: 0.7, pivot: [-4.7, 3], spd: 16 },
      { d: rrect(3, 3, 2.6, 6, 1.2), fill: '@dark', anim: 'walk', amp: -0.7, pivot: [4.3, 3], spd: 16 },
      { d: ell(-0.5, 1, 9.5, 5.6), fill: '@main', stroke: '@dark', sw: 1.2 },
      { d: ell(-2, 2.6, 5.5, 2.6), fill: '@light' },
      { d: circ(8, -2.4, 4.6), fill: '@main', stroke: '@dark', sw: 1.2 },
      { d: poly([[5.5, -5.5], [6.5, -11], [9, -6.4]]), fill: '@main', stroke: '@dark', sw: 1 },
      { d: poly([[9, -6], [11.5, -10.8], [12, -5.4]]), fill: '@main', stroke: '@dark', sw: 1 },
      { d: ell(11.6, -1.4, 2.6, 1.7), fill: '@light' },
      { d: circ(12.6, -1.8, 0.9), fill: '#2C2C2A' },
      { d: circ(9.2, -3.4, 1.05), fill: '#2C2C2A' },
    ],
  },

  /** 重甲兵：铁罐骑士 + 盾牌 */
  m_armored: {
    box: [-18, -20, 36, 36],
    layers: [
      { d: ell(0, 13, 11, 3.2), fill: SHADOW },
      { d: rrect(-6.5, 7, 5, 7, 1.6), fill: '@darker', anim: 'walk', amp: 0.4, pivot: [-4, 7], spd: 6 },
      { d: rrect(1.5, 7, 5, 7, 1.6), fill: '@darker', anim: 'walk', amp: -0.4, pivot: [4, 7], spd: 6 },
      { d: poly([[-1, -16], [-4, -22], [2, -18]]), fill: '#E24B4A', stroke: '#791F1F', sw: 0.9, anim: 'sway', amp: 0.3, pivot: [-1, -16], spd: 5 },
      { d: rrect(-9, -6, 18, 16, 5), fill: '@main', stroke: '@darker', sw: 1.3 },
      { d: rrect(-9, 2, 18, 3, 1), fill: '@darker' },
      { d: 'M-5,7L-5,11M0,7L0,11M5,7L5,11', stroke: '@darker', sw: 1 },
      { d: 'M-7.5,-6Q-7.5,-15 0,-15Q7.5,-15 7.5,-6Z', fill: '@light', stroke: '@darker', sw: 1.3 },
      { d: rrect(-4.5, -10.5, 10, 3, 1.4), fill: '#2C2C2A' },
      { d: circ(1.2, -9, 0.9), fill: '#FAC775' },
      { d: circ(4.6, -9, 0.9), fill: '#FAC775' },
      { d: ell(9.5, 2, 4.6, 7.5), fill: '#D3D1C7', stroke: '@darker', sw: 1.2 },
      { d: 'M9.5,-2.5L9.5,6.5M7,2L12,2', stroke: '#E24B4A', sw: 1.6 },
    ],
  },

  /** 抗魔兵：紫袍巫师 + 旋转符文环 */
  m_resist: {
    box: [-18, -20, 36, 36],
    layers: [
      { d: ell(0, 12, 10, 3), fill: SHADOW },
      { d: circ(0, -1, 14), fill: 'rgba(127,119,221,0.10)', stroke: 'rgba(127,119,221,0.55)', sw: 1.1, anim: 'spin', spd: 1.6 },
      { d: star(0, -1, 14, 11, 6, 0), stroke: 'rgba(127,119,221,0.4)', sw: 0.9, anim: 'spin', spd: -1.1 },
      { d: poly([[-9, 12], [-5.5, -5], [5.5, -5], [9, 12]]), fill: '@main', stroke: '@darker', sw: 1.2 },
      { d: poly([[-9, 12], [0, 4], [9, 12]]), fill: '@dark' },
      { d: circ(0, -7, 6.6), fill: '@dark', stroke: '@darker', sw: 1.2 },
      { d: ell(1.4, -6.6, 4.2, 3.6), fill: '#1D1A33' },
      { d: circ(0.2, -6.8, 1.1), fill: '#FAC775' },
      { d: circ(3.4, -6.8, 1.1), fill: '#FAC775' },
      { d: 'M9,12L10.5,-8', stroke: '#7A5230', sw: 1.8 },
      { d: star(10.5, -11, 4.2, 1.8, 4), fill: '#AFA9EC', stroke: '@darker', sw: 0.8, anim: 'pulse', amp: 0.25, spd: 5 },
    ],
  },

  /** 飞行兵：蝙蝠 */
  m_flyer: {
    box: [-20, -16, 40, 32],
    layers: [
      { d: poly([[-2, -1], [-17, -10], [-14, 1], [-9, 0], [-6, 5]]), fill: '@dark', stroke: '@darker', sw: 1, anim: 'flap', amp: 0.55, pivot: [-2, 0], spd: 15 },
      { d: poly([[2, -1], [17, -10], [14, 1], [9, 0], [6, 5]]), fill: '@dark', stroke: '@darker', sw: 1, anim: 'flap', amp: 0.55, pivot: [2, 0], spd: 15 },
      { d: ell(0, 0, 6.2, 7), fill: '@main', stroke: '@darker', sw: 1.2 },
      { d: poly([[-4.5, -5], [-5.5, -11], [-1.5, -6.5]]), fill: '@main', stroke: '@darker', sw: 1 },
      { d: poly([[4.5, -5], [5.5, -11], [1.5, -6.5]]), fill: '@main', stroke: '@darker', sw: 1 },
      { d: circ(1.4, -1.6, 1.8), fill: '#FFFFFF' },
      { d: circ(4.8, -1.6, 1.6), fill: '#FFFFFF' },
      { d: circ(1.9, -1.4, 0.85), fill: '#2C2C2A' },
      { d: circ(5.2, -1.4, 0.8), fill: '#2C2C2A' },
      { d: poly([[1.2, 2.6], [2, 4.6], [2.8, 2.6]]), fill: '#FFFFFF' },
      { d: poly([[3.4, 2.6], [4.2, 4.6], [5, 2.6]]), fill: '#FFFFFF' },
    ],
  },

  /** 治疗兵：青绿祭司，头顶光环 */
  m_healer: {
    box: [-18, -22, 36, 38],
    layers: [
      { d: ell(0, 12, 10, 3), fill: SHADOW },
      { d: circ(0, 0, 15), fill: 'rgba(93,202,165,0.08)', stroke: 'rgba(93,202,165,0.45)', sw: 1, anim: 'pulse', amp: 0.08, spd: 3 },
      { d: poly([[-8.5, 12], [-5, -4], [5, -4], [8.5, 12]]), fill: '@main', stroke: '@darker', sw: 1.2 },
      { d: rrect(-1.4, 1, 2.8, 8, 0.8), fill: '#FFFFFF' },
      { d: rrect(-4, 3.6, 8, 2.8, 0.8), fill: '#FFFFFF' },
      { d: circ(0, -7.5, 5.6), fill: '#F2C9A0', stroke: '#B98A5E', sw: 1 },
      { d: 'M-5.6,-8.5Q0,-15 5.6,-8.5Q0,-11 -5.6,-8.5Z', fill: '@dark' },
      { d: circ(1.6, -7, 0.9), fill: '#2C2C2A' },
      { d: circ(4, -7, 0.85), fill: '#2C2C2A' },
      { d: ell(0, -15, 5.5, 1.8), fill: 'none', stroke: '#FAC775', sw: 1.5, anim: 'bob', amp: 1.2, spd: 4 },
    ],
  },

  /** 分裂兵：三团黏液 */
  m_splitter: {
    box: [-18, -15, 36, 30],
    layers: [
      { d: ell(0, 11, 13, 3.4), fill: SHADOW },
      { d: circ(-10, 5, 5), fill: '@dark', stroke: '@darker', sw: 1, anim: 'bob', amp: 1.4, spd: 7 },
      { d: circ(10.5, 6, 4.2), fill: '@dark', stroke: '@darker', sw: 1, anim: 'bob', amp: -1.4, spd: 8 },
      { d: 'M-11,8Q-12,-8 0,-9Q12,-8 11,8Q6,12 0,11Q-6,12 -11,8Z', fill: '@main', stroke: '@darker', sw: 1.3, anim: 'pulse', amp: 0.05, pivot: [0, 8], spd: 5 },
      { d: ell(-3.5, -4, 4, 2.4), fill: 'rgba(255,255,255,0.38)' },
      { d: circ(1.6, 0, 1.9), fill: '#2C2C2A' },
      { d: circ(6.4, 0, 1.7), fill: '#2C2C2A' },
      { d: 'M2.6,4.4Q4.4,6.4 6.6,4.4', stroke: '@darker', sw: 1.1 },
      { d: circ(-10, 4, 1), fill: '#2C2C2A' },
      { d: circ(10.5, 5.4, 0.9), fill: '#2C2C2A' },
    ],
  },

  /** 自爆兵：红炸弹 + 引信火花 */
  m_bomber: {
    box: [-14, -18, 28, 34],
    layers: [
      { d: ell(0, 10, 8.5, 2.8), fill: SHADOW },
      { d: 'M1,-8Q4,-14 9,-13', stroke: '#7A5230', sw: 1.8 },
      { d: star(9.5, -13.5, 4.4, 1.7, 6, 0), fill: '#FAC775', stroke: '#EF9F27', sw: 0.7, anim: 'flicker', spd: 22 },
      { d: circ(0, 0, 9), fill: '@main', stroke: '@darker', sw: 1.3 },
      { d: ell(-3, -4, 3, 2), fill: 'rgba(255,255,255,0.3)' },
      { d: circ(1.4, -1, 2.2), fill: '#2C2C2A' },
      { d: circ(6, -1, 2), fill: '#2C2C2A' },
      { d: 'M2.4,3.8L7,3.8', stroke: '#2C2C2A', sw: 1.2 },
      { d: rrect(2, 4.6, 1.2, 2.2, 0.4), fill: '#2C2C2A' },
      { d: rrect(4.6, 4.6, 1.2, 2.2, 0.4), fill: '#2C2C2A' },
      { d: rrect(6.6, 4.6, 1.2, 2.2, 0.4), fill: '#2C2C2A' },
    ],
  },

  /** 精英：紫甲督军，金冠 + 披风 */
  m_elite: {
    box: [-22, -26, 44, 44],
    layers: [
      { d: ell(0, 17, 14, 4), fill: SHADOW },
      { d: 'M-9,-8Q-18,4 -15,16L-3,15Z', fill: '#E24B4A', stroke: '#791F1F', sw: 1.1, anim: 'sway', amp: 0.16, pivot: [-9, -8], spd: 4 },
      { d: rrect(-7.5, 9, 5.6, 8, 1.8), fill: '@darker', anim: 'walk', amp: 0.4, pivot: [-4.7, 9], spd: 6 },
      { d: rrect(1.9, 9, 5.6, 8, 1.8), fill: '@darker', anim: 'walk', amp: -0.4, pivot: [4.7, 9], spd: 6 },
      { d: rrect(-11, -8, 22, 20, 6), fill: '@main', stroke: '@darker', sw: 1.5 },
      { d: poly([[-11, -6], [-16, -1], [-13, 4], [-11, 2]]), fill: '@light', stroke: '@darker', sw: 1.1 },
      { d: poly([[11, -6], [16, -1], [13, 4], [11, 2]]), fill: '@light', stroke: '@darker', sw: 1.1 },
      { d: rrect(-11, 3, 22, 3.4, 1.2), fill: '#C99A2E' },
      { d: 'M-7.5,-8Q-7.5,-18 0,-18Q7.5,-18 7.5,-8Z', fill: '@dark', stroke: '@darker', sw: 1.4 },
      { d: rrect(-5, -13, 11, 3.4, 1.6), fill: '#17122B' },
      { d: circ(1.2, -11.4, 1.1), fill: '#FF6B4A' },
      { d: circ(4.8, -11.4, 1.1), fill: '#FF6B4A' },
      { d: poly([[-6,-17], [-6,-23], [-3,-19.5], [0,-24], [3,-19.5], [6,-23], [6,-17]]), fill: '#FAC775', stroke: '#854F0B', sw: 1 },
      { d: poly([[12, 12], [13, -14], [16, -16], [17, -14], [16.5, 12]]), fill: '#D3D1C7', stroke: '@darker', sw: 1, anim: 'sway', amp: 0.12, pivot: [14.5, 12], spd: 3 },
      { d: rrect(10.5, 10, 9, 2.6, 1), fill: '#C99A2E' },
    ],
  },

  /** 幼虫（虫母的召唤物，0.29.0）：绿色小虫，三段身体 + 两颗小牙 */
  m_spawn: {
    box: [-10, -9, 20, 17],
    layers: [
      { d: ell(0, 6.5, 6, 1.7), fill: SHADOW },
      { d: ell(-4.4, 1.4, 4.4, 3.2), fill: '@dark' },
      { d: ell(-0.2, 0.4, 4.8, 3.7), fill: '@main', stroke: '@darker', sw: 1 },
      { d: ell(3.8, -0.6, 3.6, 3.1), fill: '@light', stroke: '@darker', sw: 1 },
      { d: circ(5.2, -1.8, 1.1), fill: '#2C2C2A' },
      { d: 'M6.4,0.6L8.6,-0.2M6.2,1.8L8.4,2.4', stroke: '@darker', sw: 0.9 },
      { d: rrect(-6.4, 2.4, 1.8, 2.8, 0.9), fill: '@darker', anim: 'walk', amp: 0.5, pivot: [-5.5, 2.4], spd: 14 },
      { d: rrect(1.6, 3.2, 1.8, 2.8, 0.9), fill: '@darker', anim: 'walk', amp: -0.5, pivot: [2.5, 3.2], spd: 14 },
    ],
  },

  /**
   * 骷髅（0.34.0 墓园规则；0.49.3 重画）：锈盔 + 肋骨 + 缺口弯刀。
   * 以前是几根白线拼的火柴人，在墓园里和普通小兵分不开；
   * 现在给它一顶歪锈盔和一把破刀 —— 玩家一眼就能认出「这是被复活的」。
   */
  m_skeleton: {
    box: [-18, -23, 36, 39],
    layers: [
      { d: ell(0, 13, 9, 2.8), fill: SHADOW },
      /* 腿骨 */
      { d: rrect(-5.4, 4, 2.8, 8.4, 1.3), fill: '@main', stroke: '@dark', sw: 0.9, anim: 'walk', amp: 0.55, pivot: [-4, 4], spd: 10 },
      { d: rrect(2.6, 4, 2.8, 8.4, 1.3), fill: '@main', stroke: '@dark', sw: 0.9, anim: 'walk', amp: -0.55, pivot: [4, 4], spd: 10 },
      /* 骨盆 */
      { d: rrect(-5, 1.4, 10, 3.2, 1.2), fill: '@main', stroke: '@dark', sw: 0.9 },
      /* 脊柱与肋骨（先画深色底，再画骨色高光，让胸口有体积） */
      { d: 'M0,-1L0,-9.4', stroke: '@dark', sw: 2.2 },
      { d: 'M-6,-2Q0,-4.2 6,-2M-5.6,-5Q0,-7.2 5.6,-5M-4.6,-8Q0,-10 4.6,-8', stroke: '@dark', sw: 2.6 },
      { d: 'M-6,-2Q0,-4.2 6,-2M-5.6,-5Q0,-7.2 5.6,-5M-4.6,-8Q0,-10 4.6,-8', stroke: '@main', sw: 1.5 },
      /* 左臂 + 右臂举着缺口弯刀 */
      { d: 'M-5.6,-7.4Q-8.6,-3 -8.4,1.6', stroke: '@main', sw: 1.8, anim: 'sway', amp: 0.2, pivot: [-5.6, -7.4], spd: 7 },
      { d: 'M5.4,-7.4Q8,-3 9.6,-0.4', stroke: '@main', sw: 1.8, anim: 'sway', amp: 0.25, pivot: [5.4, -7.4], spd: 7 },
      { d: 'M10.6,-1.2L17.6,-13.6L13.4,1.2Z', fill: '#B9B7AE', stroke: '#5C5B54', sw: 0.9 },
      { d: 'M8.2,1.2L12.2,-1.2', stroke: '#5C4508', sw: 2.2 },
      /* 头骨 + 下颌 */
      { d: ell(0, -13, 6.2, 5.4), fill: '@light', stroke: '#7E7C72', sw: 1 },
      { d: rrect(-3.6, -9, 7.2, 2.6, 0.9), fill: '@main', stroke: '#7E7C72', sw: 0.8 },
      { d: 'M-2,-8.8L-2,-7.2M0.2,-8.8L0.2,-7.2M2.4,-8.8L2.4,-7.2', stroke: '#7E7C72', sw: 0.7 },
      { d: ell(-2.3, -13.4, 2.1, 1.9), fill: '#2C2C2A', anim: 'flicker', spd: 3 },
      { d: ell(2.3, -13.4, 2.1, 1.9), fill: '#2C2C2A', anim: 'flicker', spd: 3.2 },
      { d: circ(-2.3, -13.2, 0.7), fill: '#F7A34A', anim: 'flicker', spd: 4 },
      { d: circ(2.3, -13.2, 0.7), fill: '#F7A34A', anim: 'flicker', spd: 4.2 },
      { d: 'M-1.4,-15.6L1.4,-15.6L0,-14Z', fill: '#2C2C2A' },
      /* 歪锈盔：左侧翘起，像从坟里刨出来的 */
      { d: 'M-6.8,-16.2Q-7.4,-21.8 0,-22.6Q7.4,-21.8 6.8,-16.2L4.6,-15.4L3.8,-17.4L-3.8,-17.4L-4.6,-15.4Z', fill: '#6F7A85', stroke: '#39424A', sw: 1.1 },
      { d: 'M0,-22.4L0,-16.8', stroke: '#39424A', sw: 1.2 },
      { d: 'M-4.8,-18.8L4.8,-18.8', stroke: '#B6C0C8', sw: 0.8 },
    ],
  },

  /**
   * 结构向敌人（0.36.0 · §7.4）：每只一个动词，造型也要能一眼看出「它在干什么」。
   * 吞噬者 = 一张大嘴；沉默者 = 没嘴、捂住的铃；窃贼 = 背上的袋子；护盾怪 = 厚甲（盾由渲染层另画）。
   */
  m_eater: {
    box: [-26, -24, 52, 44],
    layers: [
      { d: ell(0, 15, 17, 4.4), fill: SHADOW },
      { d: rrect(-11, 8, 6.4, 8, 2.6), fill: '@dark', anim: 'walk', amp: 0.5, pivot: [-7.8, 8], spd: 8 },
      { d: rrect(5, 8, 6.4, 8, 2.6), fill: '@dark', anim: 'walk', amp: -0.5, pivot: [8.2, 8], spd: 8 },
      /* 背刺：它用「吞」吃饭，轮廓要像一只趴着的饕餮 */
      { d: poly([[-16, -5], [-22, -15], [-10, -10]]), fill: '@dark', stroke: '@darker', sw: 1 },
      { d: poly([[-8, -11], [-10, -21], [-1, -13]]), fill: '@dark', stroke: '@darker', sw: 1 },
      { d: poly([[1, -13], [4, -21], [8, -11]]), fill: '@dark', stroke: '@darker', sw: 1 },
      /* 躯干 */
      { d: 'M-19,4Q-22,-8 -10,-15Q0,-19 10,-15Q21,-8 19,4Q18,13 0,15Q-18,13 -19,4Z', fill: '@main', stroke: '@darker', sw: 1.6 },
      { d: ell(-3, 5, 10, 5.4), fill: '@light', alpha: 0.45 },
      /* 巨口：张到耳朵根，口腔深、舌头在里面弹 */
      { d: 'M-12,2Q-2,-7 14,-3Q19,7 6,15Q-6,15 -12,2Z', fill: '#2A1B36', stroke: '@darker', sw: 1.2 },
      { d: 'M-5,6Q3,3 10,6Q7,13 0,12Q-4,11 -5,6Z', fill: '#D97CA8' },
      /* 上排牙 + 下排牙 */
      { d: 'M-9,2.6L-6,7L-3,1.8L0,7L3,1L6,6.4L9,0.4L12,5.4L15,-1', stroke: '#F3ECFB', sw: 1.6 },
      { d: 'M-7,11.4L-4.6,8.4L-2.2,12.4L0.4,8.6L3,12.6L5.6,8.8L8.2,12.4', stroke: '#F3ECFB', sw: 1.2 },
      /* 鼻孔 + 口水 */
      { d: circ(13, -5, 1.1), fill: '@darker' },
      { d: circ(16.2, -3.4, 1), fill: '@darker' },
      { d: ell(16.4, 6.2, 1.4, 2.4), fill: '#DCEEF7', anim: 'bob', amp: 1.2, spd: 5 },
      /* 一对黄眼：饿，但盯着路，不盯塔 */
      { d: circ(1.4, -10.4, 2.6), fill: '#FFF6C9', stroke: '@darker', sw: 0.8 },
      { d: circ(8, -9.6, 2.2), fill: '#FFF6C9', stroke: '@darker', sw: 0.8 },
      { d: circ(2.4, -10.2, 1.2), fill: '#2A1B36' },
      { d: circ(8.8, -9.6, 1), fill: '#2A1B36' },
      { d: 'M-1.6,-13.4L4.2,-11.8M5.6,-11.4L10.4,-12.4', stroke: '@darker', sw: 1.4 },
    ],
  },
  m_silencer: {
    box: [-22, -25, 48, 42],
    layers: [
      { d: ell(0, 14, 12, 3.2), fill: SHADOW },
      { d: rrect(-6, 5, 3.8, 9, 1.6), fill: '@dark', anim: 'walk', amp: 0.4, pivot: [-4.1, 5], spd: 8 },
      { d: rrect(2.2, 5, 3.8, 9, 1.6), fill: '@dark', anim: 'walk', amp: -0.4, pivot: [4.1, 5], spd: 8 },
      /* 宽袍：下摆拖地，站姿像在低语 */
      { d: 'M-14,12Q-15,-8 -7,-12Q0,-15 7,-12Q15,-8 14,12Q7,16 0,14Q-7,16 -14,12Z', fill: '@main', stroke: '@darker', sw: 1.4 },
      { d: 'M-10,12Q-3,7 10,12', stroke: '@light', sw: 1.1, alpha: 0.5 },
      { d: 'M-11,-2Q-4,3 11,-2', stroke: '@darker', sw: 1 },
      /* 兜帽 */
      { d: 'M-11,-6Q-12,-21 0,-23Q12,-21 11,-6Q0,-1 -11,-6Z', fill: '@main', stroke: '@darker', sw: 1.4 },
      { d: 'M-7,-7Q-7.4,-18 0,-19.6Q7.4,-18 7,-7Q0,-3.4 -7,-7Z', fill: '#14202C' },
      /* 两粒冷光 */
      { d: circ(-3.4, -12.6, 1.8), fill: '#C9F0FF', anim: 'flicker', spd: 3 },
      { d: circ(3.4, -12.6, 1.8), fill: '#C9F0FF', anim: 'flicker', spd: 3.4 },
      /* 嘴被金色封条封死：沉默者的「沉默」是它自己的 */
      { d: rrect(-4.6, -10.4, 9.2, 2.4, 1), fill: '#C9A227', stroke: '#6B5410', sw: 0.8 },
      { d: 'M-3.8,-10.2L3.8,-7.8M3.8,-10.2L-3.8,-7.8', stroke: '#FFF1C9', sw: 1.1 },
      { d: rrect(-1.2, -11.4, 2.4, 4.4, 1), fill: '#E4C05A', stroke: '#6B5410', sw: 0.7 },
      /* 右臂托着一口大钟；钟身写满「不许出声」的裂纹 */
      { d: 'M8,-4Q14,-2 13,3', stroke: '@dark', sw: 3.4, anim: 'sway', amp: 0.1, pivot: [8, -4], spd: 4 },
      { d: 'M10,2Q10,-9 16,-11.4Q22,-9 22,2Z', fill: '#D8B24A', stroke: '#6B5410', sw: 1.2 },
      { d: 'M8.6,2.4L23.4,2.4', stroke: '#6B5410', sw: 1.6 },
      { d: circ(16, 5.2, 2), fill: '#6B5410' },
      { d: 'M16,-11.6L16,-15', stroke: '#6B5410', sw: 2 },
      { d: 'M12.4,-5.2Q16,-7.4 19.6,-5.2', stroke: '#F6E3A6', sw: 1, alpha: 0.8 },
      /* 被划掉的声波：钟响了也没用 */
      { d: 'M25,-8Q28,-5 25,-1', stroke: '#C9F0FF', sw: 1.2, alpha: 0.65 },
      { d: 'M25,-12L25,5', stroke: '#E24B4A', sw: 1.5, alpha: 0.85 },
    ],
  },
  m_thief: {
    box: [-21, -19, 43, 35],
    layers: [
      { d: ell(0, 11, 12, 3.2), fill: SHADOW },
      /* 大尾巴（浣熊式的环尾） */
      { d: 'M-6,6Q-18,7 -18,-3Q-18,-8 -14,-9', stroke: '@dark', sw: 3.6, anim: 'sway', amp: 0.3, pivot: [-6, 6], spd: 8 },
      { d: 'M-17.4,-4.6L-17.4,-5.8', stroke: '@light', sw: 2.2 },
      { d: rrect(-6, 4, 3.4, 7, 1.4), fill: '@dark', anim: 'walk', amp: 0.85, pivot: [-4.3, 4], spd: 16 },
      { d: rrect(3, 4, 3.4, 7, 1.4), fill: '@dark', anim: 'walk', amp: -0.85, pivot: [4.7, 4], spd: 16 },
      /* 背上的大钱袋：系口 + 露出的金币 */
      { d: 'M-17,-2Q-17,-12 -9,-13Q-2,-13 -2,-5Q-2,4 -9,5Q-15,5 -17,-2Z', fill: '#B08A2E', stroke: '#5C4508', sw: 1.1 },
      { d: 'M-11,-12L-8,-15.6L-5,-12', stroke: '#5C4508', sw: 1.7 },
      { d: circ(-12.4, -10.8, 2.1), fill: '#FAC775', stroke: '#854F0B', sw: 0.8 },
      { d: circ(-8, -14.8, 1.7), fill: '#FAC775', stroke: '#854F0B', sw: 0.7 },
      { d: 'M-15,0Q-10,2 -5,-1', stroke: '#5C4508', sw: 1 },
      { d: 'M-14,-6Q-10,-7 -5,-4', stroke: '#E4C05A', sw: 0.9 },
      /* 身体 + 面罩（只有眼睛露出来） */
      { d: 'M-9,9Q-10,-6 0,-9Q10,-6 9,9Q4,12 0,11Q-4,12 -9,9Z', fill: '@main', stroke: '@darker', sw: 1.2, anim: 'bob', amp: 0.8, spd: 7 },
      { d: ell(1, 3.4, 5, 4), fill: '@light', alpha: 0.45 },
      /* 头 + 尖耳 */
      { d: circ(8, -4.4, 5.8), fill: '@main', stroke: '@darker', sw: 1.2 },
      { d: poly([[3.8, -8.8], [3, -14.6], [7.4, -10.2]]), fill: '@main', stroke: '@darker', sw: 1 },
      { d: poly([[9.2, -10], [12.2, -14.8], [13.4, -8]]), fill: '@main', stroke: '@darker', sw: 1 },
      /* 眼罩 */
      { d: 'M2.4,-6.8Q8,-9.8 14,-6.6L13,-2.4Q8,-4.4 3.4,-2.2Z', fill: '#3A2C08' },
      { d: ell(6.2, -5.6, 1.5, 1.1), fill: '#FFF6C9' },
      { d: ell(10.2, -5.4, 1.4, 1.1), fill: '#FFF6C9' },
      { d: circ(6.6, -5.5, 0.6), fill: '#1E1B26' },
      { d: circ(10.5, -5.3, 0.55), fill: '#1E1B26' },
      { d: 'M6.4,-0.8Q9,1.2 12.4,-0.8', stroke: '#3A2C08', sw: 1 },
      /* 手里攥着刚顺来的硬币和一把小刀 */
      { d: 'M14.6,1.6L21.4,-4.2L18.2,4.8Z', fill: '#D3D1C7', stroke: '#44443F', sw: 0.8 },
      { d: 'M13,2.6L15.4,1.2', stroke: '#5C4508', sw: 1.7 },
      { d: circ(14.8, 0.4, 1.8), fill: '#FAC775', stroke: '#854F0B', sw: 0.7, anim: 'bob', amp: 1.4, spd: 7 },
    ],
  },
  m_shielded: {
    box: [-21, -21, 42, 39],
    layers: [
      { d: ell(0, 14, 13, 3.6), fill: SHADOW },
      { d: rrect(-8.4, 6, 6, 8.4, 2.2), fill: '@darker', anim: 'walk', amp: 0.3, pivot: [-5.6, 6], spd: 5 },
      { d: rrect(3, 6, 6, 8.4, 2.2), fill: '@darker', anim: 'walk', amp: -0.3, pivot: [6, 6], spd: 5 },
      /* 厚甲躯干 + 分层甲片 */
      { d: 'M-14,11Q-16,-8 0,-12Q16,-8 14,11Q7,15 0,14Q-7,15 -14,11Z', fill: '@main', stroke: '@darker', sw: 1.6 },
      { d: 'M-9,-2L-6,5M-3,-4L-2,6M3,-4L2,6M9,-2L6,5', stroke: '@darker', sw: 1.5 },
      { d: 'M-13,6L-9,12M-6,4L-4,12M1,4L2,12M8,4L7,12M13,6L10,12', stroke: '@darker', sw: 1.3 },
      { d: 'M-7,-3Q0,-7 7,-3L6,4Q0,7 -6,4Z', fill: '@light', stroke: '@darker', sw: 1, alpha: 0.85 },
      /* 护肩（带尖刺） */
      { d: ell(-13, -5, 5, 5.3), fill: '@light', stroke: '@darker', sw: 1.2 },
      { d: ell(13, -5, 5, 5.3), fill: '@light', stroke: '@darker', sw: 1.2 },
      { d: poly([[-15, -9], [-18, -14], [-12, -10]]), fill: '#B3B8BC', stroke: '@darker', sw: 0.9 },
      { d: poly([[15, -9], [18, -14], [12, -10]]), fill: '#B3B8BC', stroke: '@darker', sw: 0.9 },
      /* 头盔：T 形面甲 + 两点冷光 */
      { d: ell(0, -12, 7.6, 6.6), fill: '@light', stroke: '@darker', sw: 1.3 },
      { d: rrect(-5.8, -14.2, 11.6, 4.4, 1.4), fill: '#18232B' },
      { d: rrect(-1.4, -10.4, 2.8, 4.4, 1.2), fill: '#18232B' },
      { d: circ(-2.8, -12, 1.2), fill: '#9FE0FF', anim: 'flicker', spd: 3.4 },
      { d: circ(2.8, -12, 1.2), fill: '#9FE0FF', anim: 'flicker', spd: 3.8 },
      { d: 'M-4.4,-16.4L4.4,-16.4', stroke: '#B3B8BC', sw: 1.1 },
      { d: poly([[-1.6, -18.2], [0, -23.4], [1.6, -18.2]]), fill: '#D85A30', stroke: '#7A2C14', sw: 0.8 },
    ],
  },

  /** 虚空行者的残影（0.37.0）：同一副骨架，但整只半透明紫、没有实心边缘 */
  m_void_decoy: {
    box: [-24, -28, 48, 52],
    layers: [
      { d: ell(0, 18, 17, 5), fill: 'rgba(87,71,158,0.18)' },
      { d: 'M-15,14Q-17,-8 0,-12Q17,-8 15,14Q7,18 0,17Q-7,18 -15,14Z', fill: '@main', stroke: '@dark', sw: 1.1, anim: 'pulse', amp: 0.04, pivot: [0, 14], spd: 2 },
      { d: ell(-15, 6, 5, 7), fill: '@dark', anim: 'bob', amp: 1, spd: 2 },
      { d: ell(15, 6, 5, 7), fill: '@dark', anim: 'bob', amp: -1, spd: 2 },
      { d: ell(-8, -14, 5, 4), fill: '@light' },
      { d: ell(8, -14, 5, 4), fill: '@light' },
    ],
  },

  // ─────────── 地图专属 Boss（0.39.0 · §7.5）───────────
  /**
   * 死灵法师（0.39.0 · §7.5；0.49.3 重画）：骨冠兜帽巫师 + 骷髅权杖 + 亡魂。
   * 旧版就是一团紫袍加一根棍子，和普通抗魔兵共用轮廓；
   * 现在把「尸体」写进剪影：露出的头骨、肋骨领口、骨冠和绿火。
   */
  m_necromancer: {
    box: [-36, -54, 72, 84],
    layers: [
      { d: ell(0, 27, 22, 6), fill: SHADOW },
      { d: circ(0, 0, 29), fill: 'rgba(143,227,168,0.08)', anim: 'pulse', amp: 0.06, pivot: [0, 0], spd: 1.6 },
      /* 飘在身后的亡魂 */
      { d: circ(-23, -16, 4.4), fill: 'rgba(155,224,180,0.22)', anim: 'bob', amp: 2.4, spd: 1.8 },
      { d: circ(27, -24, 3.6), fill: 'rgba(155,224,180,0.2)', anim: 'bob', amp: -2, spd: 2.2 },
      /* 拖地破袍（下摆是撕裂的齿） */
      { d: 'M-21,25Q-24,0 -12,-14L-7,-18L-4,-14L0,-20L4,-14L7,-18L12,-14Q24,0 21,25Q9,30 0,27Q-9,30 -21,25Z', fill: '@main', stroke: '@darker', sw: 1.7 },
      { d: 'M-9,25Q-11,2 0,-12Q11,2 9,25Q0,28 -9,25Z', fill: '@dark' },
      { d: 'M-16,20L-13,23M-10,24L-7,26M5,26L8,24M12,22L15,19', stroke: '#8FE3A8', sw: 1, alpha: 0.7 },
      /* 袖子 */
      { d: 'M-14,0Q-22,2 -22,11', stroke: '@dark', sw: 7, anim: 'sway', amp: 0.08, pivot: [-14, 0], spd: 2.6 },
      { d: 'M14,0Q22,2 23,9', stroke: '@dark', sw: 7, anim: 'sway', amp: -0.06, pivot: [14, 0], spd: 2.6 },
      { d: circ(-22, 12, 2.6), fill: '#E8E4D6', stroke: '#8D8B83', sw: 0.8 },
      { d: circ(23, 10, 2.6), fill: '#E8E4D6', stroke: '#8D8B83', sw: 0.8 },
      /* 肋骨领口 + 挂坠 */
      { d: 'M-13,-12Q0,-2 13,-12L9,-6Q0,2 -9,-6Z', fill: '#2A2440', stroke: '@darker', sw: 1.2 },
      { d: 'M-6,-5L-4,-1M-1,-3L0,1M4,-4L3,0', stroke: '#E8E4D6', sw: 1.6 },
      { d: circ(0, 4, 2.2), fill: '#8FE3A8', anim: 'pulse', amp: 0.16, pivot: [0, 4], spd: 2.4 },
      /* 头骨：眼窝里两点绿火 */
      { d: ell(0, -24, 9, 10), fill: '#E8E4D6', stroke: '#8D8B83', sw: 1.2 },
      { d: rrect(-5.2, -14, 10.4, 4.4, 1.4), fill: '#D8D3C2', stroke: '#8D8B83', sw: 0.9 },
      { d: 'M-3.4,-13.2L-3.4,-11.2M-1,-13.2L-1,-11.2M1.4,-13.2L1.4,-11.2M3.8,-13.2L3.8,-11.2', stroke: '#8D8B83', sw: 0.8 },
      { d: 'M-3.2,-19L-0.4,-17L-1.4,-15', stroke: '#8D8B83', sw: 0.8 },
      { d: ell(-3.8, -26, 3, 3.4), fill: '#141A18' },
      { d: ell(3.8, -26, 3, 3.4), fill: '#141A18' },
      { d: circ(-3.8, -26, 1.3), fill: '#8FE3A8', anim: 'flicker', spd: 3.2 },
      { d: circ(3.8, -26, 1.3), fill: '#8FE3A8', anim: 'flicker', spd: 3.6 },
      { d: poly([[-1.2, -21], [0, -18.4], [1.2, -21]]), fill: '#141A18' },
      /* 骨冠 */
      { d: 'M-9,-32L-11,-40L-5,-35L0,-42L5,-35L11,-40L9,-32Z', fill: '#E4CE8A', stroke: '#6B5410', sw: 1 },
      { d: circ(0, -35.4, 1.5), fill: '#7BE0A0', anim: 'flicker', spd: 4 },
      /* 骷髅权杖：绿火是「它在召回死者」的信号 */
      { d: 'M22,26L26,-36', stroke: '#5C4A2E', sw: 3.2 },
      { d: 'M24,-6L27,-9M24.6,4L27.6,1M25.2,14L28.2,11', stroke: '#8FE3A8', sw: 1, alpha: 0.6 },
      { d: circ(26, -40, 5.2), fill: '#E8E4D6', stroke: '#8D8B83', sw: 1.1 },
      { d: circ(24.4, -41, 1.4), fill: '#141A18' },
      { d: circ(27.8, -41, 1.4), fill: '#141A18' },
      { d: 'M24.6,-37L27.4,-37', stroke: '#141A18', sw: 0.9 },
      { d: drop(26, -48, 4.6, 8.4), fill: '#8FE3A8', anim: 'pulse', amp: 0.2, pivot: [26, -45], spd: 5 },
      { d: drop(26, -47, 2.4, 4.6), fill: '#D9FFE4', anim: 'pulse', amp: 0.25, pivot: [26, -45], spd: 6.4 },
    ],
  },

  /**
   * 沼泽巨兽（0.39.0 · §7.5；0.49.3 重画）：趴在水草里的烂泥怪兽。
   * 背上是活的沼泽（睡莲 / 香蒲 /（发光的）蘑菇），下巴滴着泥和藤须。
   */
  m_bogbeast: {
    box: [-44, -42, 88, 76],
    layers: [
      { d: ell(0, 30, 30, 8), fill: SHADOW },
      /* 背后淤泥触须 */
      { d: 'M-34,6Q-44,16 -39,29', stroke: '@dark', sw: 7, anim: 'sway', amp: 0.34, pivot: [-34, 6], spd: 2.6 },
      { d: 'M34,8Q44,18 37,30', stroke: '@dark', sw: 7, anim: 'sway', amp: -0.34, pivot: [34, 8], spd: 2.6 },
      /* 大坨身体 + 背脊藻层 */
      { d: 'M-32,26Q-38,-2 -20,-17Q0,-31 20,-17Q38,-2 32,26Q17,33 0,30Q-17,33 -32,26Z', fill: '@main', stroke: '@darker', sw: 2, anim: 'pulse', amp: 0.03, pivot: [0, 26], spd: 1.8 },
      { d: 'M-26,-5Q0,-17 26,-5M-29,5Q0,-7 29,5M-27,15Q0,6 27,15', stroke: '@darker', sw: 2.2 },
      { d: ell(-13, -12, 14, 7), fill: '@light', alpha: 0.28 },
      { d: 'M-23,-17Q-10,-28 0,-29Q10,-28 23,-17Q0,-22 -23,-17Z', fill: '#5E8C4A', stroke: '@darker', sw: 1.2 },
      /* 背上的小生态：睡莲 + 香蒲 + 两朵发光蘑菇 */
      { d: ell(-15, -20, 6.4, 2.6), fill: '#79A85E', stroke: '#3E6B33', sw: 0.9 },
      { d: 'M-15,-20L-10,-21', stroke: '#3E6B33', sw: 0.8 },
      { d: 'M-15,-21.4L-15,-19.6', stroke: '#4A7A3E', sw: 0.8 },
      { d: circ(-15, -18, 1.7), fill: '#F6E8B0' },
      { d: 'M5,-29Q5,-36 7,-38M10,-28Q11,-35 13,-36', stroke: '#4A7A3E', sw: 1.8 },
      { d: rrect(5.6, -41, 2.8, 5.4, 1.3), fill: '#8A5A2E' },
      { d: rrect(11.6, -39.4, 2.6, 5, 1.3), fill: '#8A5A2E' },
      { d: 'M-25,-25Q-25,-31 -20,-31Q-15,-31 -15,-25Z', fill: '#D8B24A', stroke: '#7A5230', sw: 0.9 },
      { d: rrect(-21.4, -25, 2.8, 4.4, 1.1), fill: '#EFE7D2' },
      { d: circ(-22, -28.4, 1.2), fill: '#FFF6D8' },
      { d: circ(-18, -29.2, 1), fill: '#FFF6D8' },
      { d: 'M-25,-26Q-25,-31 -20,-31Q-15,-31 -15,-26', stroke: '#8FE3A8', sw: 1, alpha: 0.5 },
      /* 眼睛：半合的眼皮 + 竖瞳 */
      { d: circ(-10, -5, 5.6), fill: '#F3F7B0', stroke: '@darker', sw: 1.2 },
      { d: circ(10, -5, 5.6), fill: '#F3F7B0', stroke: '@darker', sw: 1.2 },
      { d: ell(-10, -4.4, 1.4, 3.4), fill: '#26330F' },
      { d: ell(10, -4.4, 1.4, 3.4), fill: '#26330F' },
      { d: 'M-17,-8Q-10,-12.6 -3,-8M3,-8Q10,-12.6 17,-8', stroke: '@darker', sw: 2.2 },
      { d: 'M-16,-9Q-10,-13 -4,-9M4,-9Q10,-13 16,-9', stroke: '@main', sw: 1.4 },
      /* 鼻孔 + 一张带牙的大嘴 */
      { d: circ(-3.4, 2.6, 1.7), fill: '@darker' },
      { d: circ(3.4, 2.6, 1.7), fill: '@darker' },
      { d: 'M-16,11Q0,22 16,11Q10,25 0,25Q-10,25 -16,11Z', fill: '#223018', stroke: '@darker', sw: 1.3 },
      { d: 'M-7,17.4Q0,14.6 7,17.4Q5,22.6 0,23Q-5,22.6 -7,17.4Z', fill: '#C77A9C' },
      { d: 'M-12.4,12.6L-9.4,16.8L-6.4,12.6L-3.4,17L-0.4,12.6L2.6,17L5.6,12.6L8.6,16.8L11.6,12.6', stroke: '#F3ECFB', sw: 1.5 },
      /* 下巴的藤须 + 沼泽气泡 */
      { d: 'M-9,24Q-11,31 -15,35', stroke: '#3E6B33', sw: 2.4, anim: 'sway', amp: 0.22, pivot: [-9, 24], spd: 3.4 },
      { d: 'M9,24Q11,31 15,35', stroke: '#3E6B33', sw: 2.4, anim: 'sway', amp: -0.22, pivot: [9, 24], spd: 3.4 },
      { d: circ(-26, 14, 3.4), fill: 'rgba(220,235,192,0.35)', stroke: 'rgba(143,176,106,0.8)', sw: 0.8, anim: 'bob', amp: 1.6, spd: 3 },
      { d: circ(27, 18, 2.6), fill: 'rgba(220,235,192,0.35)', stroke: 'rgba(143,176,106,0.8)', sw: 0.8, anim: 'bob', amp: -1.8, spd: 4 },
      { d: circ(-20, -22, 2.2), fill: 'rgba(220,235,192,0.3)', stroke: 'rgba(143,176,106,0.7)', sw: 0.7, anim: 'bob', amp: 2, spd: 3.6 },
    ],
  },

  /**
   * 钻地巨虫（0.39.0 · §7.5；0.49.3 重画）：破土而出的重甲沙虫。
   * 旧版是四段褐色椭圆竖着叠；新版加了土丘、背甲、钻头般的口器和一对大颚 ——
   * 「它从地里钻出来」这件事靠泥土和钻头读出来。
   */
  m_burrower: {
    box: [-40, -48, 80, 80],
    layers: [
      { d: ell(0, 28, 26, 7), fill: SHADOW },
      /* 地面土丘与飞溅的土块 */
      { d: ell(0, 30, 27, 8.4), fill: '#6B5330', stroke: '#44341A', sw: 1.4 },
      { d: circ(-24, 27, 3.4), fill: '#7A6036', stroke: '#44341A', sw: 0.9 },
      { d: circ(23, 25, 4), fill: '#7A6036', stroke: '#44341A', sw: 0.9 },
      { d: circ(-16, 23, 2.2), fill: 'rgba(122,96,54,0.7)', anim: 'bob', amp: 1.8, spd: 5 },
      { d: circ(15, 20, 2.6), fill: 'rgba(122,96,54,0.6)', anim: 'bob', amp: -2, spd: 5.6 },
      /* 三节躯体：下粗上细，每节带甲片与侧刺 */
      { d: ell(0, 17, 21, 13), fill: '@dark', stroke: '@darker', sw: 1.8 },
      { d: ell(0, 2, 18, 12), fill: '@main', stroke: '@darker', sw: 1.8 },
      { d: ell(-1, -13, 15, 11), fill: '@main', stroke: '@darker', sw: 1.8 },
      { d: 'M-19,17Q0,25 19,17M-15,9Q0,15 15,9', stroke: '@darker', sw: 1.8 },
      { d: 'M-16,2Q0,10 16,2M-14,-4Q0,2 14,-4', stroke: '@darker', sw: 1.8 },
      { d: 'M-14,-13Q0,-5 14,-13M-12,-19Q0,-13 12,-19', stroke: '@darker', sw: 1.8 },
      { d: ell(-6, 15, 6, 3), fill: '@light', alpha: 0.4 },
      { d: ell(-5, 1, 5, 2.6), fill: '@light', alpha: 0.4 },
      { d: poly([[-21, 12], [-28, 8], [-20, 18]]), fill: '@dark', stroke: '@darker', sw: 1 },
      { d: poly([[21, 12], [28, 8], [20, 18]]), fill: '@dark', stroke: '@darker', sw: 1 },
      { d: poly([[-18, -8], [-24, -13], [-15, -15]]), fill: '@dark', stroke: '@darker', sw: 1 },
      { d: poly([[16, -10], [22, -15], [13, -16]]), fill: '@dark', stroke: '@darker', sw: 1 },
      /* 头：钻头口器 + 大颚 + 两点小眼 */
      { d: ell(5, -28, 13.4, 11.4), fill: '@light', stroke: '@darker', sw: 1.8 },
      { d: 'M2,-35Q8,-39 13,-35M-4,-24Q2,-20 10,-23', stroke: '@darker', sw: 1.4 },
      { d: poly([[14, -33], [29, -27], [14, -21]]), fill: '#D8CBAE', stroke: '#5C4B2C', sw: 1.4 },
      { d: 'M17,-30Q20,-27 17,-24M21,-29Q24,-27 21,-25M25,-28L25,-26', stroke: '#5C4B2C', sw: 1 },
      { d: 'M10,-40Q19,-45 28,-40', stroke: '#E8DCC0', sw: 3.2 },
      { d: 'M10,-16Q19,-11 28,-16', stroke: '#E8DCC0', sw: 3.2 },
      { d: circ(0, -32, 1.9), fill: '#FFB84A', anim: 'flicker', spd: 3.2 },
      { d: circ(8, -32, 1.9), fill: '#FFB84A', anim: 'flicker', spd: 3.6 },
      { d: circ(0, -32, 0.8), fill: '#2A1E0C' },
      { d: circ(8, -32, 0.8), fill: '#2A1E0C' },
    ],
  },

  /**
   * 收税官（0.39.0 · §7.5；0.49.3 重画）：礼帽、单片眼镜、大胡子、钱袋和一杆秤。
   * 旧版只有「黄袍 + 一根 T 形棍」；现在「手停口停的官僚」这件事写在帽子和秤上。
   */
  m_taxman: {
    box: [-38, -50, 88, 78],
    layers: [
      { d: ell(0, 25, 23, 6.4), fill: SHADOW },
      { d: rrect(-11, 17, 8.4, 9, 3), fill: '@dark', anim: 'walk', amp: 0.22, pivot: [-6.8, 17], spd: 4 },
      { d: rrect(2.6, 17, 8.4, 9, 3), fill: '@dark', anim: 'walk', amp: -0.22, pivot: [6.8, 17], spd: 4 },
      /* 圆滚滚的金袍 */
      { d: 'M-23,23Q-25,-8 -11,-17Q0,-21 11,-17Q25,-8 23,23Q10,28 0,26Q-10,28 -23,23Z', fill: '@main', stroke: '@darker', sw: 1.8 },
      { d: ell(0, 9, 14, 11), fill: '@light', alpha: 0.34 },
      { d: 'M0,-17L0,26', stroke: '#6B5410', sw: 2.1 },
      { d: 'M-9,-15L0,-4L9,-15', fill: '@dark', stroke: '@darker', sw: 1.1 },
      { d: circ(5, 2, 1.6), fill: '#FAC775', stroke: '#6B5410', sw: 0.7 },
      { d: circ(5, 8.6, 1.6), fill: '#FAC775', stroke: '#6B5410', sw: 0.7 },
      { d: circ(5, 15.2, 1.6), fill: '#FAC775', stroke: '#6B5410', sw: 0.7 },
      /* 金链 + 胸前的税印 */
      { d: 'M-15,-9Q0,4 15,-9', stroke: '#FAC775', sw: 2 },
      { d: circ(0, 4, 4.4), fill: '#F3E3B0', stroke: '#6B5410', sw: 1.4 },
      { d: 'M0,-1.4L0,9.4M-4,4L4,4', stroke: '#6B5410', sw: 1.4 },
      /* 大胡子 + 脸 */
      { d: ell(0, -24, 9.4, 9.4), fill: '#EADFC0', stroke: '@darker', sw: 1.2 },
      { d: 'M-6,-27L-2,-25M6,-27L2,-25', stroke: '#3A2A08', sw: 1.4 },
      { d: circ(-3.4, -24.6, 1.7), fill: '#3A2A08' },
      { d: circ(3.4, -24.6, 1.7), fill: '#3A2A08' },
      { d: 'M-7.4,-20.2Q-3.4,-23 0,-21Q3.4,-23 7.4,-20.2Q4,-16.6 0,-18Q-4,-16.6 -7.4,-20.2Z', fill: '#4A3A12' },
      { d: 'M-3,-14Q0,-12 3,-14', stroke: '#3A2A08', sw: 1.1 },
      /* 单片眼镜 + 链 */
      { d: circ(4.4, -24.6, 3.8), fill: 'none', stroke: '#FAC775', sw: 1.4 },
      { d: 'M5.8,-21.4Q8.6,-15 7.4,-9', stroke: '#FAC775', sw: 0.9 },
      /* 礼帽 */
      { d: ell(0, -29, 13.4, 3.2), fill: '#2C2A22', stroke: '#0F0E0A', sw: 1 },
      { d: 'M-10,-29.6L-8,-46L8,-46L10,-29.6Z', fill: '#2C2A22', stroke: '#0F0E0A', sw: 1.1 },
      { d: rrect(-9.4, -34, 18.8, 4.2, 1.2), fill: '#C9A227', stroke: '#6B5410', sw: 0.7 },
      { d: circ(0, -40, 2.4), fill: '#FAC775', stroke: '#6B5410', sw: 0.7 },
      /* 左手攥着别人的钱袋 */
      { d: 'M-28,2Q-28,-8 -22,-8Q-16,-8 -16,2Q-16,9 -22,9Q-28,9 -28,2Z', fill: '#8C6B1F', stroke: '#4A3708', sw: 1 },
      { d: 'M-23,-8L-22,-11L-19,-8', stroke: '#4A3708', sw: 1.4 },
      { d: circ(-22, 1.6, 2.6), fill: '#FAC775', stroke: '#6B5410', sw: 0.7 },
      { d: 'M-22,-0.6L-22,3.8M-24,1.6L-20,1.6', stroke: '#6B5410', sw: 0.8 },
      { d: 'M-20,4Q-24,3 -23,7', stroke: '#4A3708', sw: 2.4 },
      /* 右手举着秤：秤盘里站着被称的「税」 */
      { d: 'M20,22Q25,20 26,14', stroke: '#4A3708', sw: 3 },
      { d: 'M26,14L28,-38', stroke: '#8C7B5A', sw: 3.2 },
      { d: 'M14,-34L42,-34', stroke: '#8C7B5A', sw: 2.8 },
      { d: 'M16,-34L14,-20M40,-34L42,-20', stroke: '#8C7B5A', sw: 1.3 },
      { d: ell(14, -18, 6.4, 2.8), fill: '#D3D1C7', stroke: '#5C5B54', sw: 1 },
      { d: ell(42, -18, 6.4, 2.8), fill: '#D3D1C7', stroke: '#5C5B54', sw: 1 },
      { d: circ(14, -22.8, 2.2), fill: '#FAC775', stroke: '#6B5410', sw: 0.7 },
      { d: circ(28, -42, 2.6), fill: '#FAC775', stroke: '#6B5410', sw: 0.8 },
    ],
  },

  /**
   * 暗影（0.39.0 · §7.5；0.49.3 重画）：披着黑雾的兜帽幽魂，没有腿、一圈利爪。
   * 旧版是一团黑 + 两只眼；现在有兜帽、张开的手臂和拖在身后的烟尾，剪影更像「鬼」。
   */
  m_shadow: {
    box: [-40, -48, 80, 78],
    layers: [
      { d: ell(0, 29, 22, 7), fill: 'rgba(20,16,32,0.26)' },
      { d: circ(0, -2, 28), fill: 'rgba(30,26,44,0.16)', anim: 'pulse', amp: 0.06, pivot: [0, -2], spd: 2 },
      /* 烟尾（飘在身后） */
      { d: 'M-15,26Q-22,37 -13,42Q-6,35 -2,42Q4,48 9,37Q15,42 18,27Z', fill: '@dark', stroke: '#14111E', sw: 1.2, anim: 'sway', amp: 0.14, pivot: [0, 27], spd: 2.4 },
      { d: circ(-20, 38, 2.6), fill: 'rgba(30,26,44,0.5)', anim: 'bob', amp: 2.2, spd: 3 },
      { d: circ(20, 34, 2) , fill: 'rgba(30,26,44,0.45)', anim: 'bob', amp: -2, spd: 3.6 },
      /* 长袍本体 */
      { d: 'M-19,26Q-24,-4 -14,-19Q-8,-29 0,-29Q8,-29 14,-19Q24,-4 19,26Q8,32 0,29Q-8,32 -19,26Z', fill: '@main', stroke: '#14111E', sw: 1.8, anim: 'pulse', amp: 0.035, pivot: [0, 26], spd: 2 },
      /* 四只利爪：上大下小，指甲用浅色勾出来 */
      { d: 'M-15,-8Q-26,-14 -31,-4', stroke: '@dark', sw: 5.4, anim: 'sway', amp: 0.3, pivot: [-15, -8], spd: 2.6 },
      { d: 'M-31,-4L-37,-9M-31,-4L-38,-3M-31,-4L-35,2', stroke: '#9C96B8', sw: 1.8 },
      { d: 'M15,-8Q26,-14 31,-4', stroke: '@dark', sw: 5.4, anim: 'sway', amp: -0.3, pivot: [15, -8], spd: 2.6 },
      { d: 'M31,-4L37,-9M31,-4L38,-3M31,-4L35,2', stroke: '#9C96B8', sw: 1.8 },
      { d: 'M-18,10Q-27,12 -29,21', stroke: '@dark', sw: 4.4, anim: 'sway', amp: 0.2, pivot: [-18, 10], spd: 2.2 },
      { d: 'M-29,21L-35,20M-29,21L-34,25M-29,21L-31,27', stroke: '#9C96B8', sw: 1.6 },
      { d: 'M18,10Q27,12 29,21', stroke: '@dark', sw: 4.4, anim: 'sway', amp: -0.2, pivot: [18, 10], spd: 2.2 },
      { d: 'M29,21L35,20M29,21L34,25M29,21L31,27', stroke: '#9C96B8', sw: 1.6 },
      /* 兜帽 + 虚无的脸 + 一对斜眼 */
      { d: 'M-15,-14Q-19,-36 0,-41Q19,-36 15,-14Q7,-21 0,-21Q-7,-21 -15,-14Z', fill: '@dark', stroke: '#14111E', sw: 1.5 },
      { d: 'M-9,-16Q-11,-31 0,-33Q11,-31 9,-16Q0,-11 -9,-16Z', fill: '#08070D' },
      { d: ell(-4.4, -23, 3.4, 1.7), fill: '#C9F0FF', anim: 'flicker', spd: 3.2 },
      { d: ell(4.4, -23, 3.4, 1.7), fill: '#C9F0FF', anim: 'flicker', spd: 3.6 },
      { d: circ(-4.4, -23, 0.8), fill: '#FFFFFF' },
      { d: circ(4.4, -23, 0.8), fill: '#FFFFFF' },
    ],
  },

  /**
   * 折跃者（0.39.0 · §7.5；0.49.3 重画）：紫水晶身体 + 胸口星核 + 符文传送环。
   * 旧版只在身上套两条弧线；新版用整圈符文和漂浮的碎片把「它在折跃」演出来。
   */
  m_warper: {
    box: [-40, -52, 80, 80],
    layers: [
      { d: ell(0, 27, 19, 5.4), fill: 'rgba(40,25,70,0.25)' },
      /* 背后的完整传送环 + 符文 */
      { d: circ(0, -5, 29), fill: 'rgba(122,91,174,0.10)', stroke: 'rgba(192,168,232,0.45)', sw: 1.4, anim: 'spin', spd: 0.9 },
      { d: runeRing(0, -5, 24, 10, 2.8), fill: 'rgba(217,198,245,0.5)', anim: 'spin', spd: -1.4 },
      /* 下半身是消散的能量尾 */
      { d: 'M-12,22Q-6,32 0,27Q6,32 12,22Q6,26 0,25Q-6,26 -12,22Z', fill: '@dark', stroke: '@darker', sw: 1.2, anim: 'sway', amp: 0.1, pivot: [0, 22], spd: 2.6 },
      { d: circ(-8, 34, 2.4), fill: 'rgba(192,168,232,0.45)', anim: 'bob', amp: 2, spd: 3.4 },
      { d: circ(9, 32, 2), fill: 'rgba(192,168,232,0.4)', anim: 'bob', amp: -2.2, spd: 3.8 },
      /* 水晶身体 */
      { d: 'M-15,22Q-18,-2 -8,-14Q0,-19 8,-14Q18,-2 15,22Q7,26 0,24Q-7,26 -15,22Z', fill: '@main', stroke: '@darker', sw: 1.6, anim: 'pulse', amp: 0.04, pivot: [0, 22], spd: 2 },
      { d: 'M-9,20Q-11,0 -3,-11L0,-8Q-6,2 -4,20Z', fill: '@light', alpha: 0.35 },
      /* 胸口星核 */
      { d: ell(0, 2, 10.4, 11.4), fill: '#1B1230' },
      { d: ell(0, 2, 10.4, 11.4), stroke: 'rgba(217,198,245,0.7)', sw: 1.3, anim: 'pulse', amp: 0.05, pivot: [0, 2], spd: 3 },
      { d: star(0, 2, 7.4, 3, 4, 0), fill: '#F3E6FF', anim: 'spin', spd: 2.2 },
      /* 头：晶石王冠 + 两点白光 */
      { d: ell(0, -18, 8.6, 8.2), fill: '@light', stroke: '@darker', sw: 1.3 },
      { d: 'M-8,-22L-11,-31L-4,-26L0,-34L4,-26L11,-31L8,-22Z', fill: '@light', stroke: '@darker', sw: 1 },
      { d: ell(-3.5, -19.4, 2, 1.4), fill: '#F3E6FF', anim: 'flicker', spd: 3.2 },
      { d: ell(3.5, -19.4, 2, 1.4), fill: '#F3E6FF', anim: 'flicker', spd: 3.6 },
      { d: 'M0,-14L1.6,-11L0,-8.4L-1.6,-11Z', fill: '@darker' },
      /* 悬浮碎片与爪 */
      { d: poly([[-27, -18], [-23, -25], [-20, -17]]), fill: '#C0A8E8', stroke: '@darker', sw: 0.8, anim: 'bob', amp: 2.6, spd: 2.2 },
      { d: poly([[20, -26], [25, -31], [26, -22]]), fill: '#D9C6F5', stroke: '@darker', sw: 0.8, anim: 'bob', amp: -2.8, spd: 2.6 },
      { d: poly([[-24, 8], [-20, 5], [-18, 11]]), fill: '#A98CD8', stroke: '@darker', sw: 0.8, anim: 'bob', amp: 2.2, spd: 3.2 },
      { d: poly([[23, 4], [27, 1], [28, 8]]), fill: '#C0A8E8', stroke: '@darker', sw: 0.8, anim: 'bob', amp: -2.4, spd: 3 },
      { d: 'M-14,2Q-22,4 -25,12', stroke: '@dark', sw: 4.4, anim: 'sway', amp: 0.16, pivot: [-14, 2], spd: 2.6 },
      { d: 'M14,2Q22,4 25,12', stroke: '@dark', sw: 4.4, anim: 'sway', amp: -0.16, pivot: [14, 2], spd: 2.6 },
    ],
  },

  /**
   * 巨盾（0.49.0 · §7.4 反构筑；0.49.3 重画）：重甲门卫举着一面比身体还高的塔盾。
   * 「塔打它没用」必须写在脸上：盾面有金色十字徽和裂纹，盾后透出暖色光晕。
   */
  m_aegis: {
    box: [-36, -36, 76, 68],
    layers: [
      { d: ell(0, 26, 22, 6.4), fill: SHADOW },
      { d: rrect(-15, 16, 8.4, 11, 3), fill: '@darker', anim: 'walk', amp: 0.22, pivot: [-10.8, 16], spd: 3.6 },
      { d: rrect(2, 16, 8.4, 11, 3), fill: '@darker', anim: 'walk', amp: -0.22, pivot: [6.2, 16], spd: 3.6 },
      /* 盾后的光晕 */
      { d: circ(8, 2, 25), fill: 'rgba(243,227,176,0.16)', anim: 'pulse', amp: 0.06, pivot: [8, 2], spd: 1.8 },
      /* 身体（大半藏在盾后面） */
      { d: 'M-16,18Q-19,-5 -8,-14Q6,-20 16,-10Q21,4 18,18Q2,26 -16,18Z', fill: '@dark', stroke: '@darker', sw: 1.6 },
      { d: 'M-9,15Q-10,2 -5,-6Q0,-9 5,-6Q9,2 8,15Q0,19 -9,15Z', fill: '@main', alpha: 0.6 },
      /* 露在盾外的头盔与一点金眼 */
      { d: ell(-3, -13, 8.4, 7.4), fill: '@light', stroke: '@darker', sw: 1.3 },
      { d: rrect(-8.4, -15.4, 11.6, 4.4, 1.4), fill: '#20262B' },
      { d: circ(-4.2, -13.2, 1.3), fill: '#FFD24A', anim: 'flicker', spd: 3.2 },
      { d: poly([[-7, -19], [-4, -25], [0, -18]]), fill: '@light', stroke: '@darker', sw: 0.9 },
      /* 盾臂 */
      { d: 'M-6,-2Q0,-5 4,0', stroke: '@dark', sw: 4.4 },
      /* 巨大的塔盾 */
      { d: 'M2,-30L23,-25Q27,-4 23,16Q19,28 6,32Q-5,28 -6,13Q-7,-8 2,-30Z', fill: '@light', stroke: '@darker', sw: 1.9 },
      { d: 'M4,-23L19,-19Q22,-4 19,13Q16,22 6,25Q-2,22 -3,11Q-4,-8 4,-23Z', stroke: '@dark', sw: 1.4 },
      { d: 'M7,-7L7,13M2,3L13,3', stroke: '#B08A2E', sw: 2.8 },
      { d: circ(7, 3, 4.2), fill: '#F3E3B0', stroke: '#6B5410', sw: 1 },
      { d: circ(2,-20,1.3), fill: '@darker' },
      { d: circ(13,-22,1.2), fill: '@darker' },
      { d: circ(-1,17,1.2), fill: '@darker' },
      { d: circ(3,26,1.3), fill: '@darker' },
      { d: 'M2,15L9,17L7,21', stroke: '@darker', sw: 1 },
      { d: 'M17,8L21,6', stroke: '@darker', sw: 1 },
    ],
  },

  /**
   * 集群（0.49.0 · §7.4 反构筑；0.49.3 重画）：**四只**小东西挤成一团。
   * 规则上的「集群」血量是单只的 1/4；旧版只画一只粉球，玩家看不出为什么叫集群。
   */
  m_swarm: {
    box: [-22, -22, 44, 36],
    layers: [
      { d: ell(0, 13, 14, 3.6), fill: SHADOW },
      /* 左后：最胖的一只，两只眼睛比身体还大 */
      { d: 'M-14,-4Q-15,-13 -7,-15Q1,-16 1.6,-8Q2,0 -6,1Q-13,1 -14,-4Z', fill: '@main', stroke: '@dark', sw: 1, anim: 'bob', amp: 1, spd: 8 },
      { d: circ(-9, -8.4, 2.8), fill: '#FFFFFF' },
      { d: circ(-4.2, -8.4, 2.6), fill: '#FFFFFF' },
      { d: circ(-8.2, -7.8, 1.2), fill: '#1E1B26' },
      { d: circ(-3.8, -7.8, 1.1), fill: '#1E1B26' },
      { d: 'M-8,-11L-6,-10M-5,-9.6L-3,-10.6', stroke: '@dark', sw: 0.9 },
      /* 右后：深色的一只 */
      { d: 'M4,-3Q4,-11 10,-12Q17,-12 17,-4Q17,3 10,4Q5,4 4,-3Z', fill: '@dark', stroke: '@darker', sw: 1, anim: 'bob', amp: -1.2, spd: 9 },
      { d: circ(8, -5.8, 2.4), fill: '#FFFFFF' },
      { d: circ(13, -5.8, 2.2), fill: '#FFFFFF' },
      { d: circ(8.6, -5.2, 1), fill: '#1E1B26' },
      { d: circ(13.4, -5.2, 0.95), fill: '#1E1B26' },
      /* 前中：浅色的一只，张着小嘴 */
      { d: 'M-9,4Q-9,-3 -2,-4Q5,-4 6,3Q6,9 -1,10Q-8,10 -9,4Z', fill: '@light', stroke: '@dark', sw: 1, anim: 'bob', amp: 1.2, spd: 10 },
      { d: circ(-4, 1.6, 2.1), fill: '#FFFFFF' },
      { d: circ(0.8, 1.6, 2), fill: '#FFFFFF' },
      { d: circ(-3.4, 2.2, 0.95), fill: '#1E1B26' },
      { d: circ(0.6, 2.2, 0.9), fill: '#1E1B26' },
      { d: 'M-2.8,5.6Q-1,7.4 1,5.6', stroke: '@dark', sw: 0.9 },
      /* 右前：最小的一只，还没长齐 */
      { d: 'M7,6Q7,2 11,2Q15,2 15,6Q15,10 11,10Q7,10 7,6Z', fill: '@main', stroke: '@dark', sw: 0.9, anim: 'bob', amp: -1, spd: 11 },
      { d: circ(9.6, 5.4, 1.5), fill: '#FFFFFF' },
      { d: circ(12.6, 5.4, 1.4), fill: '#FFFFFF' },
      { d: circ(9.9, 5.7, 0.7), fill: '#1E1B26' },
      { d: circ(12.5, 5.7, 0.65), fill: '#1E1B26' },
    ],
  },

  /**
   * 停顿怪（0.49.0 · §7.4 节奏；0.49.3 重画）：背着大沙漏的胖树懒。
   * 旧版的沙漏只有头那么大，像顶帽子；新版把沙漏做成背上的「大钟」，
   * 沙子还在漏、玻璃在闪，一眼就知道它管的是时间。
   */
  m_pauser: {
    box: [-30, -40, 60, 64],
    layers: [
      { d: ell(0, 24, 18, 5.4), fill: SHADOW },
      /* 背上的大沙漏（先画，让身体压住下半截） */
      { d: rrect(-11, -35, 22, 3.6, 1.4), fill: '#7A5230', stroke: '#4A3018', sw: 1 },
      { d: rrect(-11, -21, 22, 3.6, 1.4), fill: '#7A5230', stroke: '#4A3018', sw: 1 },
      { d: rrect(-10.4, -35, 2.4, 18, 1), fill: '#8A6036', stroke: '#4A3018', sw: 0.8 },
      { d: rrect(8, -35, 2.4, 18, 1), fill: '#8A6036', stroke: '#4A3018', sw: 0.8 },
      { d: 'M-8.4,-31Q-8.4,-25 0,-23Q8.4,-25 8.4,-31Z', fill: 'rgba(243,227,176,0.55)', stroke: '#8C7B5A', sw: 1 },
      { d: 'M-8.4,-21.4Q-8.4,-26 0,-23Q8.4,-26 8.4,-21.4Z', fill: 'rgba(243,227,176,0.55)', stroke: '#8C7B5A', sw: 1 },
      { d: 'M-6.4,-30.6L6.4,-30.6L0,-25.6Z', fill: '#F0C66A' },
      { d: 'M0,-21.8L6.4,-21.8L0,-26.6Z', fill: '#F0C66A' },
      { d: 'M0,-25.6L0,-21.8', stroke: '#F0C66A', sw: 1.6, anim: 'pulse', amp: 0.3, pivot: [0, -24], spd: 8 },
      { d: ell(0, -26, 11, 9), fill: 'rgba(250,199,117,0.18)', anim: 'pulse', amp: 0.12, pivot: [0, -26], spd: 2.6 },
      { d: circ(0, -36.4, 2.6), fill: '#FAC775', stroke: '#854F0B', sw: 0.8 },
      /* 胖身体 */
      { d: 'M-18,23Q-20,-2 -8,-13Q0,-17 8,-13Q20,-2 18,23Q8,27 0,25Q-8,27 -18,23Z', fill: '@main', stroke: '@dark', sw: 1.6 },
      { d: ell(-3, 9, 9, 7.4), fill: '@light', alpha: 0.42 },
      /* 背带 */
      { d: 'M-11,-11L9,18M11,-11L-9,18', stroke: '#6B5410', sw: 2.6, alpha: 0.8 },
      /* 困倦的半合眼 */
      { d: ell(-5.4, -1.4, 3.8, 3.4), fill: '#FFF6D8' },
      { d: ell(5.4, -1.4, 3.8, 3.4), fill: '#FFF6D8' },
      { d: ell(-5.4, -2.6, 4.2, 2.6), fill: '@main' },
      { d: ell(5.4, -2.6, 4.2, 2.6), fill: '@main' },
      { d: ell(-5.4, 0, 1.5, 1.5), fill: '#2C2C33' },
      { d: ell(5.4, 0, 1.5, 1.5), fill: '#2C2C33' },
      { d: 'M-8.4,-5.4Q-5.4,-6.8 -2.6,-5.4M2.6,-5.4Q5.4,-6.8 8.4,-5.4', stroke: '@dark', sw: 1, alpha: 0.7 },
      { d: 'M-2.6,7Q0,8.8 2.6,7', stroke: '#2C2C33', sw: 1.4 },
      /* 小短手 */
      { d: 'M-18,10Q-24,6 -23,0', stroke: '@dark', sw: 4.6, anim: 'sway', amp: 0.12, pivot: [-18, 10], spd: 2.4 },
      { d: 'M18,10Q24,6 23,0', stroke: '@dark', sw: 4.6, anim: 'sway', amp: -0.12, pivot: [18, 10], spd: 2.4 },
      { d: 'M-12,22Q-10,27 -11,31M12,22Q10,27 11,31', stroke: '@dark', sw: 5, anim: 'walk', amp: 0.14, pivot: [0, 22], spd: 4 },
    ],
  },

  /** Boss 巨像：熔岩石人 */
  m_boss: {
    box: [-32, -36, 64, 60],
    layers: [
      { d: ell(0, 24, 22, 6), fill: SHADOW },
      { d: rrect(-13, 12, 9, 13, 3), fill: '@darker', anim: 'walk', amp: 0.28, pivot: [-8.5, 12], spd: 3.4 },
      { d: rrect(4, 12, 9, 13, 3), fill: '@darker', anim: 'walk', amp: -0.28, pivot: [8.5, 12], spd: 3.4 },
      { d: ell(-19, 6, 7, 9), fill: '@dark', stroke: '@darker', sw: 1.4, anim: 'walk', amp: -0.25, pivot: [-15, 0], spd: 3.4 },
      { d: ell(19, 6, 7, 9), fill: '@dark', stroke: '@darker', sw: 1.4, anim: 'walk', amp: 0.25, pivot: [15, 0], spd: 3.4 },
      { d: 'M-18,-10Q-19,-18 -9,-19L9,-19Q19,-18 18,-10L16,12Q0,18 -16,12Z', fill: '@main', stroke: '@darker', sw: 1.8 },
      { d: 'M-8,-14L-3,-6L-9,2M6,-15L2,-5L9,3M-2,6L4,12', stroke: '#EF9F27', sw: 1.8, anim: 'flicker', spd: 5 },
      { d: ell(-12, -14, 7, 5), fill: '@light', stroke: '@darker', sw: 1.3 },
      { d: ell(12, -14, 7, 5), fill: '@light', stroke: '@darker', sw: 1.3 },
      { d: 'M-7,-19Q-7,-29 0,-29Q7,-29 7,-19Z', fill: '@dark', stroke: '@darker', sw: 1.5 },
      { d: poly([[-6, -26], [-11, -34], [-3, -28]]), fill: '#FAC775', stroke: '@darker', sw: 1 },
      { d: poly([[6, -26], [11, -34], [3, -28]]), fill: '#FAC775', stroke: '@darker', sw: 1 },
      { d: rrect(-4.5, -24.5, 9.5, 3.4, 1.6), fill: '#2C2C2A' },
      { d: circ(0.6, -22.8, 1.3), fill: '#FF6B4A' },
      { d: circ(4.4, -22.8, 1.3), fill: '#FF6B4A' },
      { d: 'M-4,-17L4,-17', stroke: '@darker', sw: 1.6 },
    ],
  },

  /**
   * Boss 虫母（0.29.0）：八条腿的巨蛛，腹部拖着发光的卵囊。
   * 剪影要和巨像拉开：巨像是「高、直立、红」，虫母是「矮、宽、趴着、绿」——
   * 缩到手机上只有 20px 时，靠轮廓就能分出来是哪只 Boss。
   */
  m_brood: {
    box: [-36, -30, 72, 56],
    layers: [
      { d: ell(0, 21, 27, 6), fill: SHADOW },
      /* 后腿（左四） */
      { d: 'M-10,1L-25,-7L-31,10', stroke: '@darker', sw: 2.8, anim: 'walk', amp: 0.1, pivot: [-10, 1], spd: 3.2 },
      { d: 'M-12,6L-29,4L-35,19', stroke: '@darker', sw: 2.6, anim: 'walk', amp: -0.08, pivot: [-12, 6], spd: 3.2 },
      { d: 'M-8,8L-21,14L-23,24', stroke: '@dark', sw: 2.4, anim: 'walk', amp: 0.12, pivot: [-8, 8], spd: 3.2 },
      { d: 'M-4,10L-13,20L-11,26', stroke: '@dark', sw: 2.2, anim: 'walk', amp: -0.1, pivot: [-4, 10], spd: 3.2 },
      /* 腹部 */
      { d: ell(-13, 2, 17, 13), fill: '@main', stroke: '@darker', sw: 1.8 },
      { d: ell(-13, 3, 11, 8), fill: '@dark' },
      /* 卵囊：一亮一暗地搏动，是「它会下崽」的视觉预告 */
      { d: ell(-16, 5, 6.6, 5), fill: '#C0DD97', anim: 'pulse', amp: 0.1, pivot: [-16, 5], spd: 2.6 },
      { d: circ(-20, -1, 2.2), fill: '#EAF3DE', anim: 'pulse', amp: 0.16, pivot: [-20, -1], spd: 3 },
      { d: circ(-11, -2, 1.8), fill: '#EAF3DE', anim: 'pulse', amp: 0.16, pivot: [-11, -2], spd: 3.4 },
      { d: circ(-13, 8, 1.6), fill: '#EAF3DE', anim: 'pulse', amp: 0.16, pivot: [-13, 8], spd: 2.8 },
      /* 前腿（右四） */
      { d: 'M8,0L23,-9L31,7', stroke: '@darker', sw: 2.8, anim: 'walk', amp: -0.1, pivot: [8, 0], spd: 3.2 },
      { d: 'M9,5L27,3L34,17', stroke: '@darker', sw: 2.6, anim: 'walk', amp: 0.08, pivot: [9, 5], spd: 3.2 },
      { d: 'M7,8L21,14L23,24', stroke: '@dark', sw: 2.4, anim: 'walk', amp: -0.12, pivot: [7, 8], spd: 3.2 },
      { d: 'M3,10L13,20L11,26', stroke: '@dark', sw: 2.2, anim: 'walk', amp: 0.1, pivot: [3, 10], spd: 3.2 },
      /* 胸甲 + 头 */
      { d: ell(4, 0, 11, 9), fill: '@main', stroke: '@darker', sw: 1.6 },
      { d: 'M-2,-6L6,-9L10,-2L3,2Z', fill: '@light' },
      { d: ell(15, -3, 7.5, 6.4), fill: '@dark', stroke: '@darker', sw: 1.4 },
      { d: circ(16.4, -5.2, 2.6), fill: '#FFD24A' },
      { d: circ(19.6, -2.2, 2), fill: '#FFD24A' },
      { d: circ(16.9, -5.4, 1), fill: '#2C2C2A' },
      { d: circ(19.9, -2.4, 0.85), fill: '#2C2C2A' },
      /* 口器：一直在一张一合 */
      { d: 'M21,3Q25,7 22,10', stroke: '@darker', sw: 1.8, anim: 'sway', amp: 0.16, pivot: [21, 3], spd: 5 },
      { d: 'M19,4Q22,9 18,11', stroke: '@darker', sw: 1.6, anim: 'sway', amp: -0.16, pivot: [19, 4], spd: 5 },
      /* 背刺 */
      { d: poly([[-9, -10], [-11, -19], [-4, -12]]), fill: '#8FB05A', stroke: '@darker', sw: 1 },
      { d: poly([[-3, -12], [-1, -21], [4, -13]]), fill: '#8FB05A', stroke: '@darker', sw: 1 },
    ],
  },

  /**
   * Boss 虚空行者（0.29.0）：漂浮的兜帽形体，胸口一个「空洞」，周身绕着碎片。
   * 没有腿、整体悬空 —— 剪影上「上宽下碎」，和站着的巨像、趴着的虫母都不一样。
   */
  m_void: {
    box: [-30, -42, 60, 66],
    layers: [
      { d: ell(0, 25, 15, 4), fill: 'rgba(20,16,40,0.32)' },
      /* 背后的虚空环：一直在转，表示「它不属于这条路」 */
      { d: circ(0, -4, 21), fill: 'rgba(87,71,158,0.10)', stroke: 'rgba(175,169,236,0.45)', sw: 1.2, anim: 'spin', spd: 1.1 },
      { d: star(0, -4, 19, 14, 6, 0), stroke: 'rgba(175,169,236,0.32)', sw: 0.9, anim: 'spin', spd: -0.85 },
      /* 斗篷：下摆是碎的，飘在离地一点的位置 */
      { d: 'M-11,-8Q-16,6 -14,20L-9,16L-5,23L0,17L5,23L10,16L14,20Q15,4 11,-8Z', fill: '@main', stroke: '@darker', sw: 1.5, anim: 'sway', amp: 0.05, pivot: [0, -8], spd: 2.2 },
      /* 兜帽：亮一圈描边，否则整团紫在草地上糊成一坨 */
      { d: 'M-12,-9Q-13,-30 0,-33Q13,-30 12,-9L6,-5L0,-7L-6,-5Z', fill: '@main', stroke: '@light', sw: 1.3 },
      { d: 'M-7,-10Q-7,-26 0,-27Q7,-26 7,-10Q0,-6 -7,-10Z', fill: '#0B0818' },
      { d: circ(-2.8, -15.6, 2), fill: '#CECBF6' },
      { d: circ(2.8, -15.6, 2), fill: '#CECBF6' },
      { d: circ(-2.8, -15.6, 0.8), fill: '#FFFFFF' },
      { d: circ(2.8, -15.6, 0.8), fill: '#FFFFFF' },
      /* 胸口的空洞：黑心里一颗慢慢转的星 */
      { d: ell(0, 1, 8.4, 9.6), fill: '#0B0818' },
      { d: ell(0, 1, 8.4, 9.6), stroke: 'rgba(175,169,236,0.65)', sw: 1.2, anim: 'pulse', amp: 0.05, pivot: [0, 1], spd: 3 },
      { d: star(0, 1, 5, 2.4, 4, 0), fill: '#CECBF6', anim: 'spin', spd: 2.2 },
      /* 手臂 */
      { d: 'M-11,-6Q-18,-1 -17,7', stroke: '@dark', sw: 2.6, anim: 'sway', amp: 0.1, pivot: [-11, -6], spd: 3 },
      { d: 'M11,-6Q18,-1 17,7', stroke: '@dark', sw: 2.6, anim: 'sway', amp: -0.1, pivot: [11, -6], spd: 3 },
      { d: circ(-17.5, 8, 1.5), fill: '#CECBF6', anim: 'pulse', amp: 0.2, pivot: [-17.5, 8], spd: 4 },
      { d: circ(17.5, 8, 1.5), fill: '#CECBF6', anim: 'pulse', amp: 0.2, pivot: [17.5, 8], spd: 4 },
      /* 漂浮的碎片：证明它在「浮」着 */
      { d: poly([[-22, -16], [-18, -23], [-15, -15]]), fill: '#AFA9EC', stroke: '@darker', sw: 0.8, anim: 'bob', amp: 2.4, spd: 2 },
      { d: poly([[15, -22], [19, -27], [21, -19]]), fill: '#CECBF6', stroke: '@darker', sw: 0.8, anim: 'bob', amp: 2.8, spd: 2.4 },
      { d: poly([[-24, 6], [-20, 3], [-18, 9]]), fill: '#8B7BD8', stroke: '@darker', sw: 0.8, anim: 'bob', amp: 2, spd: 3 },
    ],
  },

  // ═════════════ 英雄 ═════════════
  /** 烈焰术士：配色 main 由渲染层按玩家颜色覆盖 */
  hero: {
    box: [-18, -30, 38, 50],
    palette: { skin: '#F2C9A0', skinDark: '#B98A5E', wood: '#7A5230', gold: '#FAC775', flame: '#EF9F27', flameCore: '#FFF1C9' },
    layers: [
      { d: ell(0, 14, 11, 3.6), fill: SHADOW },
      { d: 'M-5,-4Q-15,5 -12,13L-2,12Z', fill: '@darker', anim: 'sway', amp: 0.14, pivot: [-5, -4], spd: 4 },
      { d: 'M-8,13L-5.5,-3Q0,-6.5 5.5,-3L8.5,13Z', fill: '@main', stroke: '@darker', sw: 1.3 },
      { d: 'M-8,13L0,7L8.5,13Z', fill: '@dark' },
      { d: rrect(-5.6, 3.6, 11.4, 2.6, 1), fill: '#FAC775', stroke: '#854F0B', sw: 0.7 },
      { d: circ(0, -7.4, 5.8), fill: '@skin', stroke: '@skinDark', sw: 1 },
      { d: circ(1.7, -7, 1.05), fill: '#2C2C2A' },
      { d: circ(4.3, -7, 0.95), fill: '#2C2C2A' },
      { d: ell(0, -10.8, 9, 2.7), fill: '@darker', stroke: '#2A1408', sw: 1 },
      { d: 'M-5.4,-11.4L0.6,-25L5.6,-11.4Z', fill: '@main', stroke: '@darker', sw: 1.2 },
      { d: 'M-2.2,-16.4L3.4,-16.4', stroke: '#FAC775', sw: 1.6 },
      { d: circ(0.6, -25, 1.7), fill: '#FAC775', stroke: '#854F0B', sw: 0.7 },
      { d: 'M10,13L11.6,-10', stroke: '@wood', sw: 2.2 },
      { d: drop(11.6, -15, 5.2, 8), fill: '@flame', anim: 'pulse', amp: 0.2, pivot: [11.6, -11], spd: 10 },
      { d: drop(11.6, -14, 2.8, 5), fill: '@flameCore', anim: 'pulse', amp: 0.25, pivot: [11.6, -11], spd: 13 },
    ],
  },

  /** 游侠：兜帽 + 皮甲 + 弓（袍色 / 兜帽取玩家配色） */
  hero_ranger: {
    box: [-18, -30, 38, 50],
    palette: {
      skin: '#F2C9A0', skinDark: '#B98A5E', wood: '#7A5230', woodDark: '#4A3018',
      leather: '#8A6A3E', hood: '@darker', fletch: '#DCE9F5',
    },
    layers: [
      { d: ell(0, 14, 11, 3.6), fill: SHADOW },
      // 披风
      { d: 'M-6,-2Q-16,4 -13,14L-3,12Z', fill: '@dark', anim: 'sway', amp: 0.16, pivot: [-6, -2], spd: 4.4 },
      // 腿与靴
      { d: rrect(-6, 6, 5, 8, 1.6), fill: '@leather' },
      { d: rrect(1.5, 6, 5, 8, 1.6), fill: '@leather' },
      // 躯干皮甲
      { d: 'M-7.5,13L-6,-4Q0,-7 6,-4L7.5,13Z', fill: '@main', stroke: '@darker', sw: 1.3 },
      { d: 'M-7,5L7,5', stroke: '@leather', sw: 2.2 },
      { d: rrect(-3, 2.4, 6, 2.4, 1), fill: '#FAC775', stroke: '#854F0B', sw: 0.6 },
      // 箭袋
      { d: rrect(-9.5, -3, 5, 10, 1.6), fill: '@wood', stroke: '@woodDark', sw: 0.9 },
      { d: 'M-8.6,-4L-9,-8M-6.4,-4L-6,-8.6', stroke: '@fletch', sw: 1.4 },
      // 头与兜帽
      { d: circ(0, -7.6, 5.6), fill: '@skin', stroke: '@skinDark', sw: 1 },
      { d: 'M-6.2,-7.4Q-6.4,-14.6 0,-14.8Q6.2,-14.6 6.2,-7.4Q3,-11 -2.6,-9.6Z', fill: '@hood', stroke: '@darker', sw: 1.1 },
      { d: 'M-4.6,-13.2Q0,-16.6 4.6,-13.2', stroke: '@main', sw: 1.5 },
      { d: circ(2.2, -7.2, 1), fill: '#2C2C2A' },
      // 弓
      { d: 'M12,-13Q18.6,0 12,13', stroke: '@wood', sw: 2.2 },
      { d: 'M12,-13L9.8,0L12,13', stroke: 'rgba(255,255,255,0.65)', sw: 0.8 },
      { d: 'M9.8,0L16,0', stroke: '@woodDark', sw: 1.3 },
      { d: poly([[16, 0], [12.6, -2], [12.6, 2]]), fill: '#D3D1C7', stroke: '#44443F', sw: 0.6 },
    ],
  },

  /** 守卫：重甲 + 塔盾 + 钉锤（甲色取玩家配色） */
  hero_guardian: {
    box: [-22, -32, 44, 54],
    palette: {
      steel: '#C4C2B8', steelDark: '#5F5E5A', gold: '#FAC775', goldDark: '#854F0B',
      plume: '#E24B4A', skin: '#F2C9A0',
    },
    layers: [
      { d: ell(0, 16, 13, 4), fill: SHADOW },
      // 战裙
      { d: 'M-9,15L-7,4L7,4L9,15Z', fill: '@steelDark', stroke: '#2C2C2A', sw: 1 },
      // 躯干重甲
      { d: 'M-9,13L-8.5,-5Q0,-9 8.5,-5L9,13Z', fill: '@main', stroke: '@darker', sw: 1.4 },
      { d: 'M-7,6L7,6', stroke: '@gold', sw: 1.6 },
      { d: rrect(-3.4, 0.6, 6.8, 3.4, 1.2), fill: '@gold', stroke: '@goldDark', sw: 0.8 },
      // 肩甲
      { d: circ(-8.6, -3.2, 4), fill: '@steel', stroke: '@steelDark', sw: 1 },
      { d: circ(8.6, -3.2, 4), fill: '@steel', stroke: '@steelDark', sw: 1 },
      // 头盔 + 面甲缝 + 红缨
      { d: 'M-6,-8Q-6,-16 0,-16Q6,-16 6,-8Q0,-5.4 -6,-8Z', fill: '@steel', stroke: '@steelDark', sw: 1.1 },
      { d: 'M-5.4,-9.4L5.4,-9.4', stroke: '#2C2C2A', sw: 1.6 },
      { d: 'M0,-16.4Q1.4,-21 4.6,-22.6Q3,-18.6 2.6,-16.2Z', fill: '@plume', anim: 'sway', amp: 0.18, pivot: [0, -16.4], spd: 5 },
      // 塔盾（左手，面朝 +x 所以盾在 -x 侧）
      { d: 'M-13.5,-4Q-17.5,-1 -17.5,6Q-17.5,13 -13.5,15.6Q-9.5,13 -9.5,6Q-9.5,-1 -13.5,-4Z', fill: '@steel', stroke: '@steelDark', sw: 1.2 },
      { d: circ(-13.5, 6, 2.6), fill: '@gold', stroke: '@goldDark', sw: 0.8 },
      // 钉锤
      { d: 'M12.4,14L15.4,-8', stroke: '@wood', sw: 2.2 },
      { d: star(15.8, -11.4, 5.2, 3.4, 6), fill: '@steel', stroke: '@steelDark', sw: 0.9 },
      { d: circ(15.8, -11.4, 1.6), fill: '@goldDark' },
    ],
  },

  /** 英雄倒地：墓碑 */
  hero_dead: {    box: [-16, -16, 32, 32],
    layers: [
      { d: ell(0, 12, 11, 3.4), fill: SHADOW },
      { d: 'M-8,12L-8,-2Q-8,-11 0,-11Q8,-11 8,-2L8,12Z', fill: '#C4C2B8', stroke: '#5F5E5A', sw: 1.3 },
      { d: 'M-3.4,-4.4L3.4,-4.4M0,-7.6L0,1', stroke: '#5F5E5A', sw: 1.5 },
      { d: 'M-11,12Q-6,7 -2,12Q2,8 6,12Q9,9 12,12Z', fill: '#6DB457', stroke: '#2F5D24', sw: 1 },
    ],
  },

  /** 分身（残影） */
  clone: {
    box: [-14, -20, 28, 34],
    layers: [
      { d: 'M-7,11L-4.5,-2Q0,-5 4.5,-2L7,11Z', fill: '@main' },
      { d: circ(0, -6, 5), fill: '@light' },
      { d: 'M-4.6,-9.6L0.6,-20L4.6,-9.6Z', fill: '@main' },
      { d: ell(0, -9.6, 7.6, 2.2), fill: '@main' },
    ],
  },

  // ═════════════ 基地 / 出生门 ═════════════

  /** 基地：城堡 */
  keep: {
    box: [-34, -32, 68, 60],
    palette: { wall: '#DCD8CC', wallDark: '#5F5E5A', wallShade: '#C4C0B2', roof: '#E24B4A', roofDark: '#791F1F', wood: '#6B4A2B', woodDark: '#3A2614' },
    layers: [
      { d: ell(0, 22, 28, 8), fill: SHADOW },
      { d: rrect(-22, -6, 44, 28, 3), fill: '@wall', stroke: '@wallDark', sw: 1.4 },
      { d: bars(-22, -12, 6, 5, 7, 2.4), fill: '@wall', stroke: '@wallDark', sw: 1.2 },
      { d: rrect(-22, 10, 44, 12, 0), fill: '@wallShade' },
      { d: 'M-6.5,22L-6.5,9Q0,1.5 6.5,9L6.5,22Z', fill: '@wood', stroke: '@woodDark', sw: 1.2 },
      { d: 'M0,5L0,22M-6.5,13L6.5,13', stroke: '@woodDark', sw: 0.9 },
      { d: rrect(-30, -16, 11, 38, 2), fill: '@wall', stroke: '@wallDark', sw: 1.4 },
      { d: rrect(19, -16, 11, 38, 2), fill: '@wall', stroke: '@wallDark', sw: 1.4 },
      { d: bars(-30, -22, 2, 4, 7, 3), fill: '@wall', stroke: '@wallDark', sw: 1.2 },
      { d: bars(19, -22, 2, 4, 7, 3), fill: '@wall', stroke: '@wallDark', sw: 1.2 },
      { d: poly([[-32, -21], [-24.5, -33], [-17, -21]]), fill: '@roof', stroke: '@roofDark', sw: 1.1 },
      { d: poly([[17, -21], [24.5, -33], [32, -21]]), fill: '@roof', stroke: '@roofDark', sw: 1.1 },
      { d: rrect(-26, -8, 3.2, 5.5, 1.6), fill: '#2C2C2A' },
      { d: rrect(22.8, -8, 3.2, 5.5, 1.6), fill: '#2C2C2A' },
      { d: 'M0,-12L0,-30', stroke: '@wallDark', sw: 1.5 },
      { d: poly([[0, -30], [11, -26.5], [0, -23]]), fill: '@roof', stroke: '@roofDark', sw: 1, anim: 'sway', amp: 0.22, pivot: [0, -26.5], spd: 5 },
    ],
  },

  /** 出生门：虚空拱门 */
  gate: {
    box: [-24, -28, 48, 48],
    palette: { stone: '#5A5470', stoneDark: '#26215C', void: '#120E24', rune: '#7F77DD', runeLight: '#AFA9EC' },
    layers: [
      { d: ell(0, 15, 19, 6), fill: SHADOW },
      { d: 'M-17,15L-17,-5Q-17,-23 0,-23Q17,-23 17,-5L17,15Z', fill: '@stone', stroke: '@stoneDark', sw: 1.6 },
      { d: 'M-11,15L-11,-4Q-11,-16 0,-16Q11,-16 11,-4L11,15Z', fill: '@void' },
      { d: 'M-7,0A7,7 0 0 1 7,0A4.4,4.4 0 0 1 -2,0A2,2 0 0 1 2,0', stroke: '@rune', sw: 1.8, anim: 'spin', spd: 2.2 },
      { d: circ(0, 0, 2.4), fill: '@runeLight', anim: 'pulse', amp: 0.35, spd: 4 },
      { d: poly([[-17, -5], [-22, -14], [-13, -11]]), fill: '@stone', stroke: '@stoneDark', sw: 1.1 },
      { d: poly([[17, -5], [22, -14], [13, -11]]), fill: '@stone', stroke: '@stoneDark', sw: 1.1 },
      { d: bars(-15, 13, 5, 4, 4, 2.4), fill: '@stone', stroke: '@stoneDark', sw: 1 },
    ],
  },

  // ═════════════ 塔：底座（不转） ═════════════

  t_arrow_base: {
    box: [-24, -12, 48, 34],
    palette: { stone: '#CFCBC0', stoneDark: '#5F5E5A', stoneShade: '#A8A498', gold: '#C99A2E' },
    layers: [
      { d: ell(0, 9, 21, 8), fill: SHADOW },
      { d: ell(0, 5, 19, 8.4), fill: '@stoneShade', stroke: '@stoneDark', sw: 1.2 },
      { d: ell(0, 2, 19, 8.4), fill: '@stone', stroke: '@stoneDark', sw: 1.2 },
      { d: ell(0, 2, 13.5, 5.6), fill: '@stoneShade' },
      { lv: 2, d: ell(0, 2, 19, 8.4), stroke: '@gold', sw: 1.8 },
      { lv: 3, d: star(0, 2, 5, 2.2, 4), fill: '#FAC775', stroke: '#854F0B', sw: 0.8 },
    ],
  },
  t_cannon_base: {
    box: [-24, -12, 48, 34],
    palette: { stone: '#B9B7AE', stoneDark: '#44443F', stoneShade: '#8D8B83', gold: '#C99A2E' },
    layers: [
      { d: ell(0, 9, 21, 8), fill: SHADOW },
      { d: ell(0, 5, 19, 8.4), fill: '@stoneShade', stroke: '@stoneDark', sw: 1.2 },
      { d: ell(0, 2, 19, 8.4), fill: '@stone', stroke: '@stoneDark', sw: 1.2 },
      { d: ell(0, 2, 13.5, 5.6), fill: '@stoneShade' },
      { d: bars(-16, 0, 2, 3, 5, 29), fill: '#44443F' },
      { lv: 2, d: ell(0, 2, 19, 8.4), stroke: '@gold', sw: 1.8 },
      { lv: 3, d: star(0, 2, 5, 2.2, 4), fill: '#FAC775', stroke: '#854F0B', sw: 0.8 },
    ],
  },
  t_ice_base: {
    box: [-24, -12, 48, 34],
    palette: { stone: '#D6E6F2', stoneDark: '#378ADD', stoneShade: '#A9CBE4', gold: '#C99A2E' },
    layers: [
      { d: ell(0, 9, 21, 8), fill: SHADOW },
      { d: ell(0, 5, 19, 8.4), fill: '@stoneShade', stroke: '@stoneDark', sw: 1.2 },
      { d: ell(0, 2, 19, 8.4), fill: '@stone', stroke: '@stoneDark', sw: 1.2 },
      { d: ell(0, 2, 13.5, 5.6), fill: '@stoneShade' },
      { lv: 2, d: ell(0, 2, 19, 8.4), stroke: '@gold', sw: 1.8 },
      { lv: 3, d: star(0, 2, 5, 2.2, 4), fill: '#FAC775', stroke: '#854F0B', sw: 0.8 },
    ],
  },
  t_poison_base: {
    box: [-24, -12, 48, 34],
    palette: { stone: '#C2C9B4', stoneDark: '#3F4A3A', stoneShade: '#9AA58A', gold: '#C99A2E' },
    layers: [
      { d: ell(0, 9, 21, 8), fill: SHADOW },
      { d: ell(0, 5, 19, 8.4), fill: '@stoneShade', stroke: '@stoneDark', sw: 1.2 },
      { d: ell(0, 2, 19, 8.4), fill: '@stone', stroke: '@stoneDark', sw: 1.2 },
      { d: ell(0, 2, 13.5, 5.6), fill: '@stoneShade' },
      { d: circ(-12, 6, 2.6), fill: '#6DB457' },
      { d: circ(13, 5, 2.2), fill: '#6DB457' },
      { lv: 2, d: ell(0, 2, 19, 8.4), stroke: '@gold', sw: 1.8 },
      { lv: 3, d: star(0, 2, 5, 2.2, 4), fill: '#FAC775', stroke: '#854F0B', sw: 0.8 },
    ],
  },
  t_support_base: {
    box: [-24, -12, 48, 34],
    palette: { stone: '#E4DCC6', stoneDark: '#854F0B', stoneShade: '#C4B78F', gold: '#C99A2E' },
    layers: [
      { d: ell(0, 9, 21, 8), fill: SHADOW },
      { d: ell(0, 5, 19, 8.4), fill: '@stoneShade', stroke: '@stoneDark', sw: 1.2 },
      { d: ell(0, 2, 19, 8.4), fill: '@stone', stroke: '@stoneDark', sw: 1.2 },
      { d: ell(0, 2, 13.5, 5.6), fill: '@stoneShade' },
      { lv: 2, d: ell(0, 2, 19, 8.4), stroke: '@gold', sw: 1.8 },
      { lv: 3, d: star(0, 2, 5, 2.2, 4), fill: '#FAC775', stroke: '#854F0B', sw: 0.8 },
    ],
  },

  // ═════════════ 塔：炮台（箭塔 / 炮塔会转向目标） ═════════════

  /** 箭塔：弩炮，+x 是射击方向 */
  // ─────────── 配方塔（0.40.0 · §4.7）───────────
  /** 霜矢塔：木台 + 冰晶底座 */
  t_frostarrow_base: {
    box: [-24, -12, 48, 34],
    palette: { stone: '#CFDCE8', stoneDark: '#3F5566', stoneShade: '#9FB6C6', ice: '#B5D8F7' },
    layers: [
      { d: ell(0, 9, 21, 8), fill: SHADOW },
      { d: ell(0, 5, 19, 8.4), fill: '@stoneShade', stroke: '@stoneDark', sw: 1.2 },
      { d: ell(0, 2, 19, 8.4), fill: '@stone', stroke: '@stoneDark', sw: 1.2 },
      { d: ell(0, 2, 13.5, 5.6), fill: '@ice', stroke: '@stoneDark', sw: 0.9 },
      { lv: 2, d: ell(0, 2, 19, 8.4), stroke: '@ice', sw: 1.8 },
      { lv: 3, d: star(0, 2, 5, 2.2, 4), fill: '#E6F1FB', stroke: '#378ADD', sw: 0.8 },
    ],
  },
  /** 霜矢塔：结霜的弓 + 冰箭 */
  t_frostarrow_top: {
    box: [-20, -18, 40, 36],
    palette: { wood: '#7E93A8', woodDark: '#33475A', string: '#E6F1FB', ice: '#B5D8F7', gold: '#FAC775' },
    layers: [
      { d: rrect(-10, -3, 20, 6, 2), fill: '@wood', stroke: '@woodDark', sw: 1.1 },
      { d: 'M3,-12Q12,0 3,12', stroke: '@woodDark', sw: 2.4 },
      { d: 'M3,-12L-4,0L3,12', stroke: '@string', sw: 0.9 },
      { d: 'M-4,-14L6,-14L2,-8L-2,-8Z', fill: '@ice', stroke: '@woodDark', sw: 0.7 },
      { d: poly([[5, -2.6], [17, 0], [5, 2.6]]), fill: '@ice', stroke: '@woodDark', sw: 0.8 },
      { d: rrect(-12, -5, 4, 10, 1.2), fill: '@woodDark' },
      { lv: 2, d: rrect(-3, -4.2, 4, 8.4, 1.2), fill: '@gold', stroke: '#854F0B', sw: 0.7 },
      { lv: 3, d: poly([[11, -3.4], [20, 0], [11, 3.4]]), fill: '@gold', stroke: '#854F0B', sw: 0.8 },
    ],
  },
  /** 瘟疫炮：石头台 + 绿色药槽 */
  t_plaguecannon_base: {
    box: [-24, -12, 48, 34],
    palette: { stone: '#B4BCA6', stoneDark: '#3E4436', stoneShade: '#8A947C', vial: '#7FA83A' },
    layers: [
      { d: ell(0, 9, 21, 8), fill: SHADOW },
      { d: ell(0, 5, 19, 8.4), fill: '@stoneShade', stroke: '@stoneDark', sw: 1.2 },
      { d: ell(0, 2, 19, 8.4), fill: '@stone', stroke: '@stoneDark', sw: 1.2 },
      { d: ell(-9, 3, 5, 3.4), fill: '@vial', stroke: '@stoneDark', sw: 0.8 },
      { lv: 2, d: ell(0, 2, 19, 8.4), stroke: '#C9E27A', sw: 1.8 },
      { lv: 3, d: star(0, 2, 5, 2.2, 4), fill: '#D8F08A', stroke: '#4F7A1A', sw: 0.8 },
    ],
  },
  /** 瘟疫炮：粗炮管 + 滴落的毒液 */
  t_plaguecannon_top: {
    box: [-20, -18, 40, 36],
    palette: { iron: '#6E7A5E', ironDark: '#333A28', brass: '#C9A227', goo: '#8FC93A' },
    layers: [
      { d: rrect(-12, -5, 24, 10, 3), fill: '@iron', stroke: '@ironDark', sw: 1.2 },
      { d: rrect(4, -4, 13, 8, 2.4), fill: '@ironDark' },
      { d: circ(-6, 0, 4.4), fill: '@brass', stroke: '@ironDark', sw: 0.8 },
      { d: 'M14,-3Q18,0 14,3' , stroke: '@goo', sw: 2.2 },
      { d: circ(6, 4, 2.2), fill: '@goo', anim: 'bob', amp: 1.4, spd: 3 },
      { lv: 2, d: rrect(-14, -6, 3, 12, 1.2), fill: '@brass', stroke: '#6B5410', sw: 0.7 },
      { lv: 3, d: circ(-6, 0, 6.4), stroke: '#D8F08A', sw: 1.4 },
    ],
  },
  /** 超导塔：电磁底座 + 悬浮的冰晶 */
  t_superconductor_base: {
    box: [-24, -12, 48, 34],
    palette: { stone: '#B8C6D6', stoneDark: '#3A4A5C', stoneShade: '#8FA2B6', coil: '#7FC8F0' },
    layers: [
      { d: ell(0, 9, 21, 8), fill: SHADOW },
      { d: ell(0, 5, 19, 8.4), fill: '@stoneShade', stroke: '@stoneDark', sw: 1.2 },
      { d: ell(0, 2, 19, 8.4), fill: '@stone', stroke: '@stoneDark', sw: 1.2 },
      { d: ell(0, 2, 11, 4.6), fill: '@coil', stroke: '@stoneDark', sw: 0.9 },
      { lv: 2, d: ell(0, 2, 19, 8.4), stroke: '@coil', sw: 1.8 },
      { lv: 3, d: star(0, 2, 5, 2.2, 4), fill: '#DCEBF7', stroke: '#378ADD', sw: 0.8 },
    ],
  },
  t_superconductor_top: {
    box: [-22, -20, 44, 40],
    palette: { iron: '#6C7C8C', ironDark: '#2E3A46', ice: '#B5E3FF', glow: '#E8F6FF' },
    layers: [
      { d: rrect(-12, -4, 24, 8, 2.4), fill: '@iron', stroke: '@ironDark', sw: 1.1 },
      { d: 'M-13,0Q0,-14 13,0Q0,14 -13,0Z', stroke: '@ice', sw: 1.8, anim: 'spin', spd: 1.4, pivot: [0, 0] },
      { d: 'M-8,-9L0,-14L8,-9L0,-4Z', fill: '@ice', stroke: '@ironDark', sw: 0.8, anim: 'bob', amp: 1.6, spd: 2.4 },
      { d: circ(0, -9, 2.2), fill: '@glow', anim: 'flicker', spd: 4 },
      { lv: 2, d: circ(-11, 0, 2.4), fill: '@glow' },
      { lv: 2, d: circ(11, 0, 2.4), fill: '@glow' },
      { lv: 3, d: 'M-13,0Q0,-14 13,0Q0,14 -13,0Z', stroke: '@glow', sw: 0.9 },
    ],
  },
  /** 磁暴陷阱：金属圆盘 + 三根电弧柱 */
  t_magtrap_base: {
    box: [-24, -12, 48, 34],
    palette: { stone: '#C3BED6', stoneDark: '#3D3752', stoneShade: '#9A94B4', coil: '#C9A0FF' },
    layers: [
      { d: ell(0, 9, 21, 8), fill: SHADOW },
      { d: ell(0, 5, 19, 8.4), fill: '@stoneShade', stroke: '@stoneDark', sw: 1.2 },
      { d: ell(0, 2, 19, 8.4), fill: '@stone', stroke: '@stoneDark', sw: 1.2 },
      { d: bars(-15, 0, 2, 2.6, 5, 28), fill: '@coil', anim: 'flicker', spd: 3 },
      { lv: 2, d: ell(0, 2, 19, 8.4), stroke: '@coil', sw: 1.8 },
      { lv: 3, d: star(0, 2, 5, 2.2, 4), fill: '#EDE3FF', stroke: '#7F77DD', sw: 0.8 },
    ],
  },
  t_magtrap_top: {
    box: [-20, -22, 40, 40],
    palette: { iron: '#6E6683', ironDark: '#2E2A3C', arc: '#C9A0FF', glow: '#F0E6FF' },
    layers: [
      { d: rrect(-9, -2, 18, 6, 2), fill: '@iron', stroke: '@ironDark', sw: 1 },
      { d: 'M-8,0L-8,-12M0,0L0,-16M8,0L8,-10', stroke: '@arc', sw: 2.2 },
      { d: 'M-8,-12L-2,-16L-4,-8M0,-16L6,-12L2,-6M8,-10L12,-14', stroke: '@glow', sw: 1.2, anim: 'flicker', spd: 5 },
      { d: circ(-8, -12, 2), fill: '@glow' },
      { d: circ(0, -16, 2.2), fill: '@glow' },
      { lv: 2, d: circ(8, -10, 2), fill: '@glow' },
      { lv: 3, d: 'M-14,-6Q0,-20 14,-6', stroke: '@arc', sw: 1.6, anim: 'spin', spd: -1.6, pivot: [0, -6] },
    ],
  },

  /** 攻城炮：加固石台 */
  t_siege_base: {
    box: [-24, -12, 48, 34],
    palette: { stone: '#C4B49A', stoneDark: '#4A4034', stoneShade: '#9C8C74', iron: '#6B6154' },
    layers: [
      { d: ell(0, 9, 21, 8), fill: SHADOW },
      { d: ell(0, 5, 19, 8.4), fill: '@stoneShade', stroke: '@stoneDark', sw: 1.2 },
      { d: ell(0, 2, 19, 8.4), fill: '@stone', stroke: '@stoneDark', sw: 1.2 },
      { d: bars(-16, 0, 2, 3, 5, 29), fill: '@iron' },
      { lv: 2, d: ell(0, 2, 19, 8.4), stroke: '#FAC775', sw: 1.8 },
      { lv: 3, d: star(0, 2, 5, 2.2, 4), fill: '#FAC775', stroke: '#854F0B', sw: 0.8 },
    ],
  },
  /** 攻城炮：超长炮管 + 金环 */
  t_siege_top: {
    box: [-22, -18, 46, 36],
    palette: { iron: '#7A6E5A', ironDark: '#3A332A', brass: '#C99A2E', gold: '#FAC775' },
    layers: [
      { d: rrect(-13, -5, 26, 10, 3), fill: '@iron', stroke: '@ironDark', sw: 1.2 },
      { d: rrect(6, -3.4, 16, 6.8, 2), fill: '@ironDark' },
      { d: rrect(10, -4.4, 3, 8.8, 1), fill: '@brass' },
      { d: rrect(-2, -4.4, 3, 8.8, 1), fill: '@brass' },
      { d: circ(-8, 0, 4.6), fill: '@brass', stroke: '@ironDark', sw: 0.8 },
      { lv: 2, d: rrect(6, -6, 16, 2, 1), fill: '@gold' },
      { lv: 3, d: circ(-8, 0, 6.6), stroke: '@gold', sw: 1.4 },
    ],
  },
  t_arrow_top: {
    box: [-20, -18, 40, 36],
    palette: { wood: '#A0703F', woodDark: '#5A3E22', string: '#EFE9D6', steel: '#D3D1C7', gold: '#FAC775' },
    layers: [
      { d: rrect(-10, -3, 20, 6, 2), fill: '@wood', stroke: '@woodDark', sw: 1.1 },
      { d: 'M3,-12Q12,0 3,12', stroke: '@woodDark', sw: 2.4 },
      { d: 'M3,-12L-4,0L3,12', stroke: '@string', sw: 0.9 },
      { d: poly([[5, -2.6], [16, 0], [5, 2.6]]), fill: '@steel', stroke: '@woodDark', sw: 0.8 },
      { d: rrect(-12, -5, 4, 10, 1.2), fill: '@woodDark' },
      { lv: 2, d: rrect(-3, -4.2, 4, 8.4, 1.2), fill: '@gold', stroke: '#854F0B', sw: 0.7 },
      { lv: 3, d: poly([[11, -3.4], [19, 0], [11, 3.4]]), fill: '@gold', stroke: '#854F0B', sw: 0.8 },
      { lv: 3, d: 'M3,-13.5Q13.5,0 3,13.5', stroke: '@gold', sw: 1.1 },
    ],
  },
  /** 炮塔：炮管，+x 是射击方向 */
  t_cannon_top: {
    box: [-20, -18, 40, 36],
    palette: { metal: '#5F5E5A', metalDark: '#2C2C2A', metalLight: '#8D8B83', gold: '#C99A2E', core: '#EF9F27' },
    layers: [
      { d: circ(0, 0, 9), fill: '@metal', stroke: '@metalDark', sw: 1.3 },
      { d: circ(0, 0, 5.4), fill: '@metalLight' },
      { d: rrect(2, -4.6, 15, 9.2, 2.4), fill: '@metal', stroke: '@metalDark', sw: 1.2 },
      { d: rrect(14, -5.8, 4.6, 11.6, 1.6), fill: '@metalDark' },
      { d: rrect(5, -2, 8, 2, 1), fill: '@metalLight' },
      { lv: 2, d: rrect(7, -5.2, 3, 10.4, 1), fill: '@gold', stroke: '#854F0B', sw: 0.7 },
      { lv: 3, d: circ(0, 0, 3.4), fill: '@core', stroke: '#854F0B', sw: 0.8, anim: 'pulse', amp: 0.25, spd: 5 },
      { lv: 3, d: rrect(14, -6.6, 5.4, 13.2, 1.8), stroke: '@gold', sw: 1.1 },
    ],
  },
  /** 冰塔：冰晶簇 */
  t_ice_top: {
    box: [-22, -28, 44, 40],
    palette: { ice: '#B5D8F7', iceDark: '#378ADD', iceMid: '#85B7EB', glow: '#E6F1FB' },
    layers: [
      { d: circ(0, -8, 15), fill: 'rgba(133,183,235,0.14)', stroke: 'rgba(133,183,235,0.45)', sw: 1.1, anim: 'pulse', amp: 0.07, spd: 3 },
      { d: poly([[-12, -11], [-8, -3], [-10, 4], [-15, 1]]), fill: '@iceMid', stroke: '@iceDark', sw: 1 },
      { d: poly([[12, -9], [15, -1], [11, 4], [8, -2]]), fill: '@iceMid', stroke: '@iceDark', sw: 1 },
      { d: 'M0,-22L7.5,-7L5.5,4L-5.5,4L-7.5,-7Z', fill: '@ice', stroke: '@iceDark', sw: 1.3 },
      { d: 'M0,-22L7.5,-7L0,-5Z', fill: 'rgba(255,255,255,0.5)' },
      { d: 'M0,-22L0,4', stroke: 'rgba(55,138,221,0.35)', sw: 0.9 },
      { d: star(-16, -15, 3.4, 1.3, 4), fill: '@glow', anim: 'bob', amp: 2.4, spd: 4 },
      { d: star(16, -17, 3, 1.2, 4), fill: '@glow', anim: 'bob', amp: -2.4, spd: 5 },
      { lv: 2, d: poly([[-5, -18], [-2, -12], [-4, -6], [-8, -10]]), fill: '@iceMid', stroke: '@iceDark', sw: 0.9 },
      { lv: 2, d: poly([[5, -18], [8, -10], [4, -6], [2, -12]]), fill: '@iceMid', stroke: '@iceDark', sw: 0.9 },
      { lv: 3, d: star(0, -27, 4.6, 1.8, 4), fill: '@glow', stroke: '@iceDark', sw: 0.8, anim: 'pulse', amp: 0.2, spd: 4 },
    ],
  },
  /** 毒塔：冒泡的毒釜 */
  t_poison_top: {
    box: [-22, -24, 44, 36],
    palette: { pot: '#4A5544', potDark: '#232B20', goo: '#639922', gooLight: '#97C459', gooPale: '#C0DD97' },
    layers: [
      { d: 'M-11,-3Q-17,-12 -10,-15', stroke: '@pot', sw: 3.4 },
      { d: circ(-10, -15, 2.6), fill: '@goo', anim: 'pulse', amp: 0.3, spd: 6 },
      { d: ell(0, 2, 13.5, 9.5), fill: '@pot', stroke: '@potDark', sw: 1.3 },
      { d: ell(0, -3, 11.5, 4.8), fill: '@goo', stroke: '@potDark', sw: 1.1 },
      { d: ell(-3, -3.6, 5.5, 1.8), fill: 'rgba(255,255,255,0.3)' },
      { d: circ(-4, -4.4, 2.3), fill: '@gooLight', anim: 'bob', amp: 1.6, spd: 6 },
      { d: circ(3.4, -5, 1.7), fill: '@gooLight', anim: 'bob', amp: -1.8, spd: 7.5 },
      { d: circ(7, -2.8, 1.2), fill: '@gooPale', anim: 'bob', amp: 1.3, spd: 9 },
      { d: rrect(-13, 6, 26, 3, 1.4), fill: '@potDark' },
      { lv: 2, d: rrect(-15, 3, 30, 2.6, 1.2), fill: '#C99A2E', stroke: '#854F0B', sw: 0.7 },
      { lv: 2, d: circ(13, 1, 4.6), fill: '@pot', stroke: '@potDark', sw: 1.1 },
      { lv: 2, d: circ(13, -0.4, 3.2), fill: '@gooLight' },
      { lv: 3, d: star(0, -12, 4.4, 1.8, 4), fill: '#97C459', stroke: '#232B20', sw: 0.8, anim: 'pulse', amp: 0.25, spd: 5 },
    ],
  },
  /** 辅助塔：战旗 + 光球 */
  t_support_top: {
    box: [-22, -34, 44, 46],
    palette: { wood: '#7A5230', woodDark: '#4A3018', flag: '#EF9F27', flagDark: '#854F0B', orb: '#FAC775' },
    layers: [
      { d: circ(0, -25, 9), fill: 'rgba(239,159,39,0.12)', stroke: 'rgba(239,159,39,0.5)', sw: 1.2, anim: 'pulse', amp: 0.3, spd: 2.2 },
      { d: rrect(-2, -22, 4, 24, 1.6), fill: '@wood', stroke: '@woodDark', sw: 1 },
      { d: poly([[2, -21], [17, -16.5], [2, -11.5]]), fill: '@flag', stroke: '@flagDark', sw: 1.1, anim: 'sway', amp: 0.2, pivot: [2, -16], spd: 4 },
      { d: circ(0, -25, 4.6), fill: '@orb', stroke: '@flagDark', sw: 1, anim: 'pulse', amp: 0.12, spd: 3 },
      { lv: 2, d: poly([[2, -9.5], [13, -6.5], [2, -3.5]]), fill: '#E24B4A', stroke: '#791F1F', sw: 1, anim: 'sway', amp: 0.24, pivot: [2, -6.5], spd: 5 },
      { lv: 3, d: star(0, -32, 5, 2, 4), fill: '#FFF1C9', stroke: '@flagDark', sw: 0.8, anim: 'pulse', amp: 0.2, spd: 4 },
    ],
  },

  // ═════════════ 卡牌解锁的三座塔（0.17.0） ═════════════

  /** 狙击塔底座：沙袋掩体（蹲守位） */
  t_sniper_base: {
    box: [-26, -12, 52, 34],
    palette: { stone: '#CBC8BE', stoneDark: '#4A4A45', stoneShade: '#A29F95', gold: '#C99A2E' },
    layers: [
      { d: ell(0, 9, 21, 8), fill: SHADOW },
      { d: ell(0, 5, 20, 8.6), fill: '@stoneShade', stroke: '@stoneDark', sw: 1.2 },
      { d: ell(0, 2, 19, 8.4), fill: '@stone', stroke: '@stoneDark', sw: 1.2 },
      { d: ell(0, 2, 13.5, 5.6), fill: '@stoneShade' },
      // 沙袋：左右各一垛
      { d: ell(-14, 4, 7, 4), fill: '#BDAA7C', stroke: '#6B5A33', sw: 0.9 },
      { d: ell(14, 4, 7, 4), fill: '#BDAA7C', stroke: '#6B5A33', sw: 0.9 },
      { lv: 2, d: ell(0, 2, 19, 8.4), stroke: '@gold', sw: 1.8 },
      { lv: 3, d: star(0, 2, 5, 2.2, 4), fill: '#FAC775', stroke: '#854F0B', sw: 0.8 },
    ],
  },
  /** 狙击塔炮台：长枪管 + 瞄准镜，+x 是射击方向 */
  t_sniper_top: {
    box: [-26, -20, 54, 40],
    palette: { steel: '#8D8B83', steelDark: '#3A3A36', steelLight: '#C9C7BF', glass: '#85B7EB', gold: '#C99A2E' },
    layers: [
      { d: rrect(-25, -3.4, 13, 6.8, 1.8), fill: '#7A5A38', stroke: '#42301C', sw: 1 },
      { d: rrect(-14, -2.2, 37, 4.4, 1.4), fill: '@steel', stroke: '@steelDark', sw: 1.1 },
      { d: rrect(-11, -5, 15, 10, 2.2), fill: '@steelLight', stroke: '@steelDark', sw: 1.1 },
      { d: rrect(-7, -10.6, 16, 5, 2.2), fill: '#5F5E5A', stroke: '#2C2C2A', sw: 1 },
      { d: circ(9, -8, 2.6), fill: '@glass', stroke: '#2C2C2A', sw: 0.8 },
      { d: 'M-3,5L-8,11M-3,5L3,11', stroke: '@steelDark', sw: 1.6 },
      { lv: 2, d: rrect(6, -3, 3, 6, 1), fill: '@gold', stroke: '#854F0B', sw: 0.7 },
      { lv: 3, d: rrect(19, -3.8, 6, 7.6, 1.6), fill: '@steelDark' },
      { lv: 3, d: 'M-7,-10.6L-7,-5.6M9,-10.6L9,-5.6', stroke: '@gold', sw: 1.1 },
    ],
  },

  /** 电磁塔底座：接地电缆 */
  t_emp_base: {
    box: [-24, -12, 48, 34],
    palette: { stone: '#C6C4CC', stoneDark: '#3A3648', stoneShade: '#9C99A8', gold: '#C99A2E' },
    layers: [
      { d: ell(0, 9, 21, 8), fill: SHADOW },
      { d: ell(0, 5, 19, 8.4), fill: '@stoneShade', stroke: '@stoneDark', sw: 1.2 },
      { d: ell(0, 2, 19, 8.4), fill: '@stone', stroke: '@stoneDark', sw: 1.2 },
      { d: ell(0, 2, 13.5, 5.6), fill: '@stoneShade' },
      { d: 'M-15,7Q-21,3 -16,-2', stroke: '#534AB7', sw: 1.7 },
      { d: 'M15,7Q21,3 16,-2', stroke: '#534AB7', sw: 1.7 },
      { lv: 2, d: ell(0, 2, 19, 8.4), stroke: '@gold', sw: 1.8 },
      { lv: 3, d: star(0, 2, 5, 2.2, 4), fill: '#FAC775', stroke: '#854F0B', sw: 0.8 },
    ],
  },
  /** 电磁塔炮台：特斯拉线圈 + 顶端玻璃球 */
  t_emp_top: {
    box: [-20, -38, 40, 50],
    palette: { copper: '#C87B4A', copperDark: '#7A4326', glass: '#CECBF6', spark: '#FAC775' },
    layers: [
      { d: circ(0, -26, 12), fill: 'rgba(175,169,236,0.14)', stroke: 'rgba(127,119,221,0.5)', sw: 1.2, anim: 'pulse', amp: 0.24, spd: 3.4 },
      { d: rrect(-2.4, -20, 4.8, 22, 1.6), fill: '@copperDark' },
      { d: ell(0, -4, 8, 2.6), fill: '@copper', stroke: '@copperDark', sw: 0.8 },
      { d: ell(0, -9, 7.4, 2.4), fill: '@copper', stroke: '@copperDark', sw: 0.8 },
      { d: ell(0, -14, 6.8, 2.2), fill: '@copper', stroke: '@copperDark', sw: 0.8 },
      { d: circ(0, -21, 6), fill: '@glass', stroke: '#534AB7', sw: 1.2 },
      { d: circ(-2, -23, 2), fill: 'rgba(255,255,255,0.6)' },
      { d: 'M-9,-27L-15,-34L-11,-32L-16,-39', stroke: '@spark', sw: 1.1, anim: 'flicker', spd: 9 },
      { d: 'M9,-27L15,-33L11,-31L17,-38', stroke: '@spark', sw: 1.1, anim: 'flicker', spd: 11 },
      { lv: 2, d: circ(0, -21, 7.4), stroke: '#FAC775', sw: 1 },
      { lv: 3, d: star(0, -31, 4.8, 1.8, 4), fill: '#FFF1C9', stroke: '#534AB7', sw: 0.8, anim: 'pulse', amp: 0.25, spd: 5 },
    ],
  },

  /** 传送陷阱底座：陷坑舱口 */
  t_trap_base: {
    box: [-24, -12, 48, 34],
    palette: { stone: '#BFCFC5', stoneDark: '#2F3B36', stoneShade: '#93A79B', gold: '#C99A2E', glow: '#5DCAA5' },
    layers: [
      { d: ell(0, 9, 21, 8), fill: SHADOW },
      { d: ell(0, 5, 20, 8.8), fill: '@stoneShade', stroke: '@stoneDark', sw: 1.2 },
      { d: ell(0, 2, 19, 8.4), fill: '@stone', stroke: '@stoneDark', sw: 1.2 },
      { d: ell(0, 2, 12, 5.2), fill: '#15231E', stroke: '@glow', sw: 1.2 },
      { d: ell(0, 2, 8, 3.2), fill: 'rgba(93,202,165,0.35)' },
      { lv: 2, d: ell(0, 2, 19, 8.4), stroke: '@gold', sw: 1.8 },
      { lv: 3, d: star(0, 2, 5, 2.2, 4), fill: '#FAC775', stroke: '#854F0B', sw: 0.8 },
    ],
  },
  /** 传送陷阱炮台：悬浮的符文环（不朝向目标，所以不转） */
  t_trap_top: {
    box: [-24, -34, 48, 46],
    palette: { ring: '#5DCAA5', ringDark: '#14503C', glow: '#D8FBEE' },
    layers: [
      { d: ell(0, 0, 14, 7.4), fill: 'rgba(93,202,165,0.16)', stroke: '@ring', sw: 1.6, anim: 'pulse', amp: 0.12, spd: 2.6 },
      { d: runeRing(0, 0, 11, 6, 2.2), fill: '@glow', stroke: '@ringDark', sw: 0.6, anim: 'spin', spd: 0.9 },
      // 半透明的传送门面：从坑里往上立起来的一层光
      { d: ell(0, -5, 9.5, 6.5), fill: 'rgba(93,202,165,0.28)', stroke: 'rgba(216,251,238,0.7)', sw: 0.8 },
      { d: circ(0, -10, 4), fill: '@glow', stroke: '@ringDark', sw: 0.9, anim: 'bob', amp: 1.8, spd: 2.8 },
      { lv: 2, d: ell(0, 0, 17.5, 9.2), stroke: '@ring', sw: 1.1, anim: 'spin', spd: -0.5 },
      { lv: 3, d: star(0, -16, 5.2, 2.1, 6), fill: '#FAC775', stroke: '@ringDark', sw: 0.9, anim: 'pulse', amp: 0.2, spd: 3.4 },
    ],
  },

  // ═════════════ 地图装饰 ═════════════

  d_tree: {
    box: [-18, -22, 36, 40],
    layers: [
      { d: ell(0, 14, 13, 4.4), fill: SHADOW },
      { d: rrect(-2.6, 2, 5.2, 12, 1.6), fill: '#7A5230', stroke: '#4A3018', sw: 1 },
      { d: circ(-6, 1, 8), fill: '#4E8F3A', stroke: '#2F5D24', sw: 1.1 },
      { d: circ(6, 2, 7.6), fill: '#5BA046', stroke: '#2F5D24', sw: 1.1 },
      { d: circ(0, -6, 8.8), fill: '#6DB457', stroke: '#2F5D24', sw: 1.1 },
      { d: ell(-2.4, -9.4, 3.6, 2.2), fill: 'rgba(255,255,255,0.25)' },
    ],
  },
  d_pine: {
    box: [-16, -28, 32, 46],
    layers: [
      { d: ell(0, 16, 11, 3.8), fill: SHADOW },
      { d: rrect(-2.2, 6, 4.4, 10, 1.4), fill: '#6B4A2B', stroke: '#3A2614', sw: 1 },
      { d: poly([[-11, 8], [0, -6], [11, 8]]), fill: '#2F6B3A', stroke: '#1E4A28', sw: 1.1 },
      { d: poly([[-9, 0], [0, -13], [9, 0]]), fill: '#3A7D45', stroke: '#1E4A28', sw: 1.1 },
      { d: poly([[-6.5, -8], [0, -22], [6.5, -8]]), fill: '#4A9055', stroke: '#1E4A28', sw: 1.1 },
    ],
  },
  d_rock: {
    box: [-16, -12, 32, 24],
    layers: [
      { d: ell(0, 8, 13, 3.6), fill: SHADOW },
      { d: poly([[-12, 7], [-9, -3], [-2, -8], [7, -6], [12, 2], [10, 8]]), fill: '#B4B2A9', stroke: '#6E6D66', sw: 1.2 },
      { d: poly([[-9, -3], [-2, -8], [2, -2], [-5, 1]]), fill: '#D3D1C7' },
      { d: 'M-2,-8L2,-2L10,2', stroke: '#8D8B83', sw: 0.9 },
    ],
  },
  d_bush: {
    box: [-16, -12, 32, 22],
    layers: [
      { d: ell(0, 8, 13, 3.4), fill: SHADOW },
      { d: circ(-6, 3, 6.4), fill: '#4E8F3A', stroke: '#2F5D24', sw: 1 },
      { d: circ(6, 3.4, 6), fill: '#5BA046', stroke: '#2F5D24', sw: 1 },
      { d: circ(0, -1.4, 6.8), fill: '#6DB457', stroke: '#2F5D24', sw: 1 },
      { d: circ(-2, -3, 1.3), fill: '#E24B4A' },
      { d: circ(3.4, 0, 1.2), fill: '#FAC775' },
    ],
  },
  d_grass: {
    box: [-10, -10, 20, 16],
    layers: [
      { d: 'M-5,5Q-6,-2 -8,-5M-1,5Q-1,-4 0,-8M3,5Q4,-1 7,-4', stroke: '#4E8F3A', sw: 1.6 },
    ],
  },
  d_flower: {
    box: [-8, -10, 16, 16],
    layers: [
      { d: 'M0,6L0,-1', stroke: '#4E8F3A', sw: 1.4 },
      { d: circ(-2.6, -2.6, 2.2), fill: '@main' },
      { d: circ(2.6, -2.6, 2.2), fill: '@main' },
      { d: circ(0, -5.2, 2.2), fill: '@main' },
      { d: circ(0, 0, 2.2), fill: '@main' },
      { d: circ(0, -2.6, 1.6), fill: '#FAC775' },
    ],
    palette: { main: '#ED93B1' },
  },
  d_shroom: {
    box: [-10, -12, 20, 18],
    layers: [
      { d: ell(0, 6, 7, 2.2), fill: SHADOW },
      { d: rrect(-2.2, -1, 4.4, 7, 1.6), fill: '#F1EFE8', stroke: '#B4B2A9', sw: 1 },
      { d: 'M-7,0Q-7,-8 0,-8Q7,-8 7,0Z', fill: '#E24B4A', stroke: '#791F1F', sw: 1.1 },
      { d: circ(-2.6, -3.6, 1.3), fill: '#FFFFFF' },
      { d: circ(2.4, -4.6, 1.1), fill: '#FFFFFF' },
    ],
  },
  d_crystal: {
    box: [-12, -16, 24, 24],
    layers: [
      { d: ell(0, 6, 8, 2.6), fill: SHADOW },
      { d: poly([[-6, 5], [-8, -3], [-4, -8], [-1, -2], [-2, 5]]), fill: '#AFA9EC', stroke: '#534AB7', sw: 1 },
      { d: poly([[1, 5], [0, -6], [4, -12], [7, -5], [6, 5]]), fill: '#CECBF6', stroke: '#534AB7', sw: 1 },
      { d: 'M4,-12L4,5', stroke: 'rgba(83,74,183,0.4)', sw: 0.8 },
    ],
  },
  d_stump: {
    box: [-12, -10, 24, 20],
    layers: [
      { d: ell(0, 6, 10, 3.2), fill: SHADOW },
      { d: rrect(-7, -3, 14, 9, 2.4), fill: '#7A5230', stroke: '#4A3018', sw: 1.1 },
      { d: ell(0, -3, 7, 3), fill: '#C49A6C', stroke: '#4A3018', sw: 1.1 },
      { d: ell(0, -3, 3.4, 1.4), stroke: '#7A5230', sw: 0.9 },
    ],
  },

  // ═════════════ 新装饰（0.49.3：地图主题化时加的） ═════════════
  // 每张图有自己的生态：矿坑、集市、墓地、沼泽、雾林、传送门遗迹。
  // 不引入位图，仍然是同一套 SVG 路径 + palette，画廊里可以单独看。

  /** 枯树（墓地 / 沼泽 / 雾林）：没有叶子的枝桠 */
  d_deadtree: {
    box: [-22, -30, 44, 46],
    layers: [
      { d: ell(0, 14, 14, 4), fill: SHADOW },
      { d: 'M-3,14L-4,-4L-2,-10L-7,-18L-11,-16L-5,-7L-6,-2L-15,-8L-18,-13L-20,-11L-14,-4L-4,2L-2,14Z', fill: '#6B5A48', stroke: '#3E3328', sw: 1.1 },
      { d: 'M1,14L1,-2L3,-12L8,-20L11,-18L5,-8L4,-1L13,-7L17,-12L19,-10L12,-3L3,3L3,14Z', fill: '#7A6752', stroke: '#3E3328', sw: 1.1 },
      { d: 'M-2,-10L-9,-22L-6,-23L0,-13Z', fill: '#6B5A48', stroke: '#3E3328', sw: 1 },
      { d: 'M3,-12L9,-25L12,-24L6,-13Z', fill: '#7A6752', stroke: '#3E3328', sw: 1 },
      { d: ell(0, 2, 1.4, 2.6), fill: '#3E3328' },
    ],
  },

  /** 墓碑（隘口 / 墓园）：圆顶石碑 + 十字 + 裂缝 */
  d_tomb: {
    box: [-16, -22, 32, 30],
    layers: [
      { d: ell(0, 10, 11, 3), fill: SHADOW },
      { d: ell(0, 9, 11.6, 3.4), fill: '#7E8268' },
      { d: 'M-8,9L-8,-6Q-8,-14 0,-16.4Q8,-14 8,-6L8,9Z', fill: '#B9B8AE', stroke: '#6E6D66', sw: 1.2 },
      { d: 'M-5,8L-5,-6Q-5,-11 0,-12.6Q5,-11 5,-6L5,8Z', stroke: '#8D8B83', sw: 0.8 },
      { d: 'M0,-9L0,-1M-3,-6L3,-6', stroke: '#6E6D66', sw: 1.8 },
      { d: 'M4,-8L2,-4L4,-1', stroke: '#8D8B83', sw: 0.7 },
      { d: 'M-9,9L-11,6M-7,10L-8,7M7,10L6,6', stroke: '#8F9678', sw: 1.2 },
    ],
  },

  /** 骨堆（墓园）：一颗骷髅 + 两根交叉骨头 */
  d_bones: {
    box: [-15, -13, 30, 24],
    layers: [
      { d: ell(0, 9, 10, 2.6), fill: SHADOW },
      { d: 'M2,7L12,-2M2,0L12,7', stroke: '#6E6D66', sw: 3.4 },
      { d: 'M2,7L12,-2M2,0L12,7', stroke: '#E8E4D6', sw: 2 },
      { d: circ(2, 7, 1.6), fill: '#E8E4D6', stroke: '#6E6D66', sw: 0.7 },
      { d: circ(2, 0, 1.6), fill: '#E8E4D6', stroke: '#6E6D66', sw: 0.7 },
      { d: circ(12, -2, 1.5), fill: '#E8E4D6', stroke: '#6E6D66', sw: 0.7 },
      { d: circ(12, 7, 1.5), fill: '#E8E4D6', stroke: '#6E6D66', sw: 0.7 },
      { d: circ(-4, 3, 4.4), fill: '#EDE9DA', stroke: '#6E6D66', sw: 1 },
      { d: circ(-5.4, 2.6, 1.3), fill: '#2C2C2A' },
      { d: circ(-2.4, 2.6, 1.2), fill: '#2C2C2A' },
      { d: 'M-5,6L-2.4,6', stroke: '#6E6D66', sw: 1 },
    ],
  },

  /** 香蒲（沼泽）：三根水烛，插在浅水里 */
  d_reed: {
    box: [-14, -34, 28, 42],
    layers: [
      { d: ell(0, 8, 9, 2.6), fill: 'rgba(94,127,114,0.55)' },
      { d: 'M-6,8Q-7,-6 -5,-22M1,8Q2,-8 0,-30M6,8Q7,-4 8,-18', stroke: '#4A7A3E', sw: 2 },
      { d: 'M-4,6Q-10,-2 -12,-9M4,6Q10,0 12,-7', stroke: '#5E9448', sw: 2, anim: 'sway', amp: 0.08, pivot: [0, 6], spd: 2.4 },
      { d: rrect(-7, -26, 3.6, 8, 1.8), fill: '#7A5230', stroke: '#4A3018', sw: 0.8 },
      { d: rrect(-2, -33, 3.8, 8.4, 1.9), fill: '#7A5230', stroke: '#4A3018', sw: 0.8 },
      { d: rrect(6, -22, 3.4, 7, 1.7), fill: '#7A5230', stroke: '#4A3018', sw: 0.8 },
    ],
  },

  /** 睡莲（沼泽）：一小汪水上漂着叶子和花 */
  d_lily: {
    box: [-15, -11, 30, 20],
    layers: [
      { d: ell(0, 5, 13, 5.4), fill: 'rgba(94,127,114,0.5)', stroke: 'rgba(60,90,80,0.35)', sw: 0.8 },
      { d: 'M-15,6Q-8,10 0,8Q8,10 15,6', stroke: 'rgba(200,225,215,0.35)', sw: 1 },
      { d: ell(0, 4, 8.4, 3.2), fill: '#6FA35A', stroke: '#3E6B33', sw: 1 },
      { d: 'M0,4L7,2', stroke: '#3E6B33', sw: 1 },
      { d: star(1.6, 1, 3.6, 1.6, 5), fill: '#F6D7E4', stroke: '#D98CAB', sw: 0.6 },
      { d: circ(1.6, 1, 1.2), fill: '#FAC775' },
      { d: circ(-5.4, 2.6, 1.4), fill: '#F6D7E4', stroke: '#D98CAB', sw: 0.5 },
    ],
  },

  /** 草垛（交叉口 / 税关）：捆好的干草 */
  d_hay: {
    box: [-20, -20, 40, 32],
    layers: [
      { d: ell(0, 11, 15, 3.8), fill: SHADOW },
      { d: rrect(-13, -9, 26, 18, 4.4), fill: '#E3C56B', stroke: '#8C6B2B', sw: 1.2 },
      { d: 'M-11,-5H11M-12,0H12M-11,5H11M-8,-8V8M0,-9V9M8,-8V8', stroke: '#C2A146', sw: 1.4 },
      { d: rrect(-6.4, -9, 2.8, 18, 1.2), fill: '#8C6B2B' },
      { d: rrect(3.6, -9, 2.8, 18, 1.2), fill: '#8C6B2B' },
      { d: 'M-13,-7L-17,-10M-12,-4L-16,-5M12,5L16,8M11,8L15,10', stroke: '#D8B45C', sw: 1.3, anim: 'sway', amp: 0.06, pivot: [0, 0], spd: 2 },
    ],
  },

  /** 木桶（交叉口 / 酒馆旁） */
  d_barrel: {
    box: [-14, -18, 28, 30],
    layers: [
      { d: ell(0, 10, 10, 3), fill: SHADOW },
      { d: rrect(-7.4, -8, 14.8, 18, 3.2), fill: '#A97B4A', stroke: '#5C4024', sw: 1.2 },
      { d: 'M-3,-8L-3,10M1,-8L1,10M5,-8L5,10', stroke: '#5C4024', sw: 1 },
      { d: rrect(-8.4, -5, 16.8, 3, 1), fill: '#8C8A82', stroke: '#4C4B45', sw: 0.7 },
      { d: rrect(-8.4, 3, 16.8, 3, 1), fill: '#8C8A82', stroke: '#4C4B45', sw: 0.7 },
      { d: ell(0, -8, 7.4, 2.4), fill: '#C49A6C', stroke: '#5C4024', sw: 0.9 },
    ],
  },

  /** 破栅栏（交叉口 / 税关路边） */
  d_fence: {
    box: [-24, -17, 48, 29],
    layers: [
      { d: ell(0, 10, 20, 3), fill: SHADOW },
      { d: rrect(-18, -8, 4, 17, 1), fill: '#8A6B45', stroke: '#4A3A24', sw: 0.9 },
      { d: rrect(6, -8, 4, 17, 1), fill: '#8A6B45', stroke: '#4A3A24', sw: 0.9 },
      { d: 'M-21,-4L21,-4M-21,2L21,2', stroke: '#9A7A50', sw: 3.4 },
      { d: 'M-21,-4L21,-4M-21,2L21,2', stroke: '#4A3A24', sw: 0.8 },
      { d: 'M14,-1L20,-1', stroke: '#9A7A50', sw: 3.2 },
      { d: 'M10,1L16,1', stroke: '#9A7A50', sw: 3.2 },
      { d: 'M-18,-9L-16,-11M7,9L9,11', stroke: '#5E9448', sw: 1.2 },
    ],
  },

  /** 矿脉（蛇径 / 矿坑）：岩石里露出几道发光的矿线 */
  d_ore: {
    box: [-18, -17, 36, 28],
    layers: [
      { d: ell(0, 9, 12, 3.2), fill: SHADOW },
      { d: poly([[-11, 8], [-12, -3], [-6, -9], [4, -10], [11, -4], [12, 7], [8, 10]]), fill: '#6F6D6A', stroke: '#3E3D3A', sw: 1.2 },
      { d: poly([[-6, -9], [1, -5], [-4, 1], [-10, -2]]), fill: '#8A8882' },
      { d: 'M-4,-4L2,2L0,7M5,-5L8,0M-8,2L-5,4', stroke: '#F0A24A', sw: 1.6, anim: 'flicker', spd: 2.6 },
      { d: circ(0, 6.4, 1.2), fill: '#FFD24A', anim: 'pulse', amp: 0.25, pivot: [0, 6.4], spd: 3 },
      { d: circ(7.4, -1.4, 1), fill: '#FFD24A', anim: 'pulse', amp: 0.25, pivot: [7.4, -1.4], spd: 3.4 },
    ],
  },

  /** 符文石（传送门 / 遗迹）：立着的石板，刻着会发光的上古文字 */
  d_runestone: {
    box: [-16, -30, 32, 38],
    layers: [
      { d: ell(0, 12, 9, 3), fill: SHADOW },
      { d: poly([[-7, 12], [-9, -8], [-4, -24], [4, -25], [8, -10], [7, 12]]), fill: '#8E8AA8', stroke: '#4A4664', sw: 1.2 },
      { d: 'M0,-18L0,2M-4,-13L0,-17L4,-13M-3,-5Q0,-1 3,-5', stroke: '#E4D6FA', sw: 1.8, anim: 'flicker', spd: 2.2 },
      { d: ell(0, -8, 5.4, 9.4), fill: 'rgba(217,198,245,0.16)', anim: 'pulse', amp: 0.15, pivot: [0, -8], spd: 2 },
      { d: 'M-8,11L8,11', stroke: '#5E9448', sw: 1.4 },
    ],
  },

  // ═════════════ 弹道（+x 为飞行方向） ═════════════

  p_arrow: {
    box: [-14, -6, 28, 12],
    layers: [
      { d: 'M-10,0L8,0', stroke: '#7A5230', sw: 1.8 },
      { d: poly([[6, -3.4], [13, 0], [6, 3.4]]), fill: '#D3D1C7', stroke: '#44443F', sw: 0.8 },
      { d: poly([[-11, 0], [-14, -3.2], [-8, 0], [-14, 3.2]]), fill: '#E24B4A' },
    ],
  },
  p_ball: {
    box: [-8, -8, 16, 16],
    layers: [
      { d: circ(0, 0, 5.4), fill: '#2C2C2A' },
      { d: circ(-1.6, -1.8, 1.8), fill: 'rgba(255,255,255,0.35)' },
    ],
  },
  p_ice: {
    box: [-10, -8, 20, 16],
    layers: [
      { d: poly([[-8, 0], [0, -4.4], [10, 0], [0, 4.4]]), fill: '#B5D8F7', stroke: '#378ADD', sw: 1 },
      { d: poly([[-8, 0], [0, -4.4], [10, 0]]), fill: 'rgba(255,255,255,0.5)' },
    ],
  },
  p_glob: {
    box: [-8, -8, 16, 16],
    layers: [
      { d: circ(0, 0, 4.6), fill: '#639922', stroke: '#2F5D24', sw: 1 },
      { d: circ(-1.4, -1.6, 1.5), fill: '#C0DD97' },
      { d: circ(-6, 2.4, 1.8), fill: '#97C459' },
    ],
  },
  p_fire: {
    box: [-12, -8, 24, 16],
    layers: [
      { d: 'M-9,0Q-2,-6.4 9,0Q-2,6.4 -9,0Z', fill: '#EF9F27' },
      { d: 'M-4,0Q1,-3.4 7,0Q1,3.4 -4,0Z', fill: '#FFF1C9' },
      { d: 'M-12,0L-7,-2.4L-7,2.4Z', fill: '#D85A30' },
    ],
  },

  // ═════════════ 特效元件 ═════════════

  fx_coin: {
    box: [-8, -8, 16, 16],
    layers: [
      { d: circ(0, 0, 6), fill: '#FAC775', stroke: '#854F0B', sw: 1.2 },
      { d: circ(0, 0, 3.4), stroke: '#854F0B', sw: 0.9 },
      { d: 'M-1.4,-2L0,0L1.4,-2M0,0L0,2.6', stroke: '#854F0B', sw: 0.9 },
    ],
  },
  fx_snow: {
    box: [-10, -10, 20, 20],
    layers: [
      { d: 'M0,-8L0,8M-7,-4L7,4M-7,4L7,-4', stroke: '@main', sw: 1.6 },
      { d: 'M-2,-6L0,-4L2,-6M-2,6L0,4L2,6', stroke: '@main', sw: 1.1 },
    ],
    palette: { main: '#E6F1FB' },
  },
  fx_star: {
    box: [-10, -10, 20, 20],
    layers: [{ d: star(0, 0, 8, 2.6, 4), fill: '@main', stroke: '@dark', sw: 0.8 }],
    palette: { main: '#FFF1C9', dark: '#C99A2E' },
  },
  fx_flame: {
    box: [-10, -16, 20, 24],
    layers: [
      { d: drop(0, -3, 7, 12), fill: '@main' },
      { d: drop(0, -1, 4, 7), fill: '@light' },
    ],
    palette: { main: '#EF9F27', light: '#FFF1C9' },
  },
  fx_bubble: {
    box: [-8, -8, 16, 16],
    layers: [
      { d: circ(0, 0, 5), fill: 'rgba(151,196,89,0.35)', stroke: '@main', sw: 1 },
      { d: circ(-1.6, -1.8, 1.3), fill: 'rgba(255,255,255,0.6)' },
    ],
    palette: { main: '#639922' },
  },
  fx_shard: {
    box: [-8, -8, 16, 16],
    layers: [{ d: poly([[-5, 2], [0, -6], [6, 3]]), fill: '@main', stroke: '@dark', sw: 0.9 }],
    palette: { main: '#B4B2A9', dark: '#5F5E5A' },
  },
  fx_ember: {
    box: [-6, -6, 12, 12],
    layers: [{ d: circ(0, 0, 2.6), fill: '@main' }],
    palette: { main: '#FAC775' },
  },
  fx_leaf: {
    box: [-8, -6, 16, 12],
    layers: [
      { d: 'M-6,0Q0,-5 6,0Q0,5 -6,0Z', fill: '@main' },
      { d: 'M-5,0L5,0', stroke: '@dark', sw: 0.7 },
    ],
    palette: { main: '#8FC46A', dark: '#4E8F3A' },
  },
  fx_wisp: {
    box: [-8, -12, 16, 20],
    layers: [
      { d: drop(0, -2, 4.6, 9), fill: '@main' },
      { d: circ(0, 1.4, 3), fill: '@light' },
    ],
    palette: { main: 'rgba(255,255,255,0.55)', light: 'rgba(255,255,255,0.85)' },
  },

  // ═════════════ 商店图标（0.9.0，仅界面用） ═════════════
  //
  // 商店商品用图标 + 名称 + 价格呈现，走和建塔菜单同一套 svgMarkup。
  // 颜色用 '@main'，由 config.js 的 SHOP_ITEMS[*].color 传进来，改配色不用动这里。

  /** 秘卷：卷起的羊皮纸 + 蜡封 */
  i_scroll: {
    box: [-14, -16, 28, 32],
    layers: [
      { d: ell(0, 13, 9, 2.4), fill: SHADOW },
      { d: rrect(-8, -11, 16, 22, 2.4), fill: '#F5EDD6', stroke: '#8A7351', sw: 1.1 },
      { d: 'M-8,-7H8M-8,-2H8M-8,3H8', stroke: 'rgba(138,115,81,0.55)', sw: 1 },
      { d: rrect(-10, -13, 20, 4, 2), fill: '#D9C9A3', stroke: '#8A7351', sw: 1 },
      { d: rrect(-10, 9, 20, 4, 2), fill: '#D9C9A3', stroke: '#8A7351', sw: 1 },
      { d: circ(0, 7, 3.2), fill: '@main', stroke: '@dark', sw: 0.9 },
    ],
    palette: { main: '#D85A30' },
  },

  /** 符文齿轮：外圈齿 + 中心宝石 */
  i_gear: {
    box: [-16, -16, 32, 32],
    layers: [
      { d: star(0, 0, 13, 9, 8), fill: '@main', stroke: '@dark', sw: 1 },
      { d: circ(0, 0, 6.4), fill: '@light', stroke: '@dark', sw: 1 },
      { d: circ(0, 0, 3.2), fill: '@dark' },
    ],
    palette: { main: '#EF9F27' },
  },

  /** 扩建图纸：一张卷边的蓝图，上面画着塔位格 */
  i_deed: {
    box: [-15, -13, 30, 26],
    layers: [
      { d: rrect(-12, -9, 24, 18, 2.4), fill: '#DCE9F5', stroke: '#2F5C82', sw: 1.1 },
      { d: 'M-8,-5H8M-8,0H8M-8,5H8', stroke: 'rgba(47,92,130,0.4)', sw: 0.9 },
      { d: rrect(-6, -5, 5, 5, 1), fill: '@main', stroke: '@dark', sw: 0.8 },
      { d: rrect(1, 0, 5, 5, 1), fill: '@main', stroke: '@dark', sw: 0.8 },
    ],
    palette: { main: '#7FB2D6' },
  },

  /** 重随：环形箭头 */
  i_reroll: {
    box: [-15, -15, 30, 30],
    layers: [
      { d: 'M-9,3A10,10 0 1 1 9,-4', stroke: '@main', sw: 2.6 },
      { d: poly([[6, -10], [12, -4], [5, -1]]), fill: '@main', stroke: '@dark', sw: 0.8 },
      { d: circ(0, 0, 3), fill: '@light' },
    ],
    palette: { main: '#534AB7' },
  },

  /** 残页 / 护符：破损的一页纸 + 发光的碎片（进阶商品） */
  i_relic: {
    box: [-14, -16, 28, 32],
    layers: [
      { d: star(0, 0, 14, 7, 6), fill: '@main', alpha: 0.22 },
      { d: poly([[-7, -11], [5, -13], [8, -2], [4, 11], [-6, 9], [-9, -1]]), fill: '#F2E9F6', stroke: '@dark', sw: 1.1 },
      { d: 'M-5,-7H3M-5,-2H4M-5,3H2', stroke: 'rgba(83,74,183,0.5)', sw: 1 },
      { d: star(4, 6, 5.5, 1.8, 4), fill: '@main', stroke: '@dark', sw: 0.7 },
    ],
    palette: { main: '#AFA9EC' },
  },
};

/**
 * 0.50.0：高级塔（Lv4 / Lv5 / Lv6）每级也有独立图层。
 *
 * 之前 2/3 级靠多加一层表现，4 级以上只在渲染层画一枚金色三角标，HUD 图标里更是和 3 级一模一样。
 * 这里给「底座 + 炮台」统一补 4/5/6 级装饰：底座金环逐级变亮、炮台加光环 / 菱形 / 八芒星。
 * 画在**已有图层之后**，所以 `drawSprite` 与 `towerIcon` 的 `lv` 过滤自动生效，不需要改调用方。
 */
function decorateHighTowerLevels() {
  const baseLayers = [
    { lv: 4, d: ell(0, 2, 22, 9.5), stroke: '#FAC775', sw: 2, fill: 'rgba(250,199,117,0.08)' },
    { lv: 4, d: star(0, 2, 4.6, 2, 4), fill: '#FAC775', stroke: '#854F0B', sw: 0.6 },
    { lv: 5, d: ell(0, 2, 23, 10.1), stroke: '#F6E2B8', sw: 1.3, fill: 'none' },
    { lv: 5, d: star(0, 2, 7.2, 2.6, 4), fill: 'none', stroke: '#F6E2B8', sw: 1.1 },
    { lv: 6, d: ell(0, 2, 23.4, 10.4), stroke: '#FFF3D0', sw: 2, fill: 'rgba(255,243,208,0.12)' },
    { lv: 6, d: star(0, 2, 8.6, 2.8, 8), fill: '#FAC775', stroke: '#854F0B', sw: 0.8 },
  ];
  for (const [key, def] of Object.entries(SPRITES)) {
    if (!/^t_.+_(base|top)$/.test(key)) continue;
    const isBase = key.endsWith('_base');
    if (isBase) {
      def.layers.push(...baseLayers);
      continue;
    }
    const [bx, by, bw, bh] = def.box;
    const cy = by + bh / 2;
    const r = Math.max(10, Math.min(bw, bh) / 2 - 3);
    def.layers.push(
      { lv: 4, d: circ(0, cy, r), stroke: '#FAC775', sw: 1.7, fill: 'none' },
      { lv: 5, d: poly([[0, cy - r * 0.95], [r * 0.55, cy], [0, cy + r * 0.95], [-r * 0.55, cy]]), stroke: '#F6E2B8', sw: 1.1, fill: 'none' },
      { lv: 6, d: circ(0, cy, r * 0.98), stroke: '#FFF3D0', sw: 2.2, fill: 'rgba(255,243,208,0.10)', anim: 'pulse', amp: 0.05, spd: 2.4 },
      { lv: 6, d: star(0, cy, r * 0.9, r * 0.55, 8), fill: 'none', stroke: '#FAC775', sw: 1 },
    );
  }
}
decorateHighTowerLevels();

// ───────────────────────── 绘制 ─────────────────────────

const pathCache = new Map();
function pathOf(d) {
  let p = pathCache.get(d);
  if (!p) {
    p = new Path2D(d);
    pathCache.set(d, p);
  }
  return p;
}

function applyAnim(ctx, L, phase) {
  const spd = L.spd ?? 6;
  const amp = L.amp ?? 0.2;
  const pv = L.pivot;
  switch (L.anim) {
    case 'bob':
      ctx.translate(0, Math.sin(phase * spd) * amp);
      break;
    case 'walk':
    case 'sway': {
      const [px, py] = pv || [0, 0];
      ctx.translate(px, py);
      ctx.rotate(Math.sin(phase * spd) * amp);
      ctx.translate(-px, -py);
      break;
    }
    case 'flap': {
      const [px, py] = pv || [0, 0];
      ctx.translate(px, py);
      ctx.scale(1, 1 + Math.sin(phase * spd) * amp);
      ctx.translate(-px, -py);
      break;
    }
    case 'pulse': {
      const [px, py] = pv || [0, 0];
      const k = 1 + Math.sin(phase * spd) * amp;
      ctx.translate(px, py);
      ctx.scale(k, k);
      ctx.translate(-px, -py);
      break;
    }
    case 'spin': {
      const [px, py] = pv || [0, 0];
      ctx.translate(px, py);
      ctx.rotate(phase * spd);
      ctx.translate(-px, -py);
      break;
    }
    case 'flicker':
      ctx.globalAlpha *= 0.55 + 0.45 * Math.abs(Math.sin(phase * spd));
      break;
    default:
      break;
  }
}

/**
 * 把一个精灵画到 ctx 上。
 * @param {CanvasRenderingContext2D} ctx
 * @param {object} def SPRITES 里的条目
 * @param {number} x
 * @param {number} y
 * @param {object} [o]
 * @param {number} [o.scale=1]
 * @param {number} [o.rot=0]      弧度
 * @param {boolean} [o.flip]      水平镜像（朝左）
 * @param {number} [o.phase=0]    动画相位（秒）
 * @param {number} [o.alpha=1]
 * @param {number} [o.level=1]    塔等级，低于图层 lv 的不画
 * @param {object} [o.palette]    覆盖默认配色
 */
export function drawSprite(ctx, def, x, y, o = {}) {
  if (!def) return;
  const { scale = 1, rot = 0, flip = false, phase = 0, alpha = 1, level = 1, palette } = o;
  const pal = palette ? { ...def.palette, ...palette } : def.palette || {};
  const baseAlpha = ctx.globalAlpha;

  ctx.save();
  ctx.translate(x, y);
  if (rot) ctx.rotate(rot);
  if (flip || scale !== 1) ctx.scale((flip ? -1 : 1) * scale, scale);
  if (alpha !== 1) ctx.globalAlpha = baseAlpha * alpha;

  for (const L of def.layers) {
    if ((L.lv ?? 1) > level) continue;
    const p = pathOf(L.d);
    ctx.save();
    if (L.anim) applyAnim(ctx, L, phase);
    if (L.alpha != null) ctx.globalAlpha *= L.alpha;
    if (L.fill) {
      ctx.fillStyle = resolveColor(L.fill, pal);
      ctx.fill(p);
    }
    if (L.stroke) {
      ctx.strokeStyle = resolveColor(L.stroke, pal);
      ctx.lineWidth = L.sw ?? 1;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke(p);
    }
    ctx.restore();
  }

  ctx.restore();
}

// ───────────────────────── SVG 标记（DOM 界面 / 画廊用） ─────────────────────────

/**
 * 把精灵拼成真正的 <svg> 标记。动画层按静态画，所以界面里的图标不会动。
 * @param {object} def
 * @param {object} [o] { size, level, palette, box }
 */
export function svgMarkup(def, o = {}) {
  if (!def) return '';
  const pal = o.palette ? { ...def.palette, ...o.palette } : def.palette || {};
  const box = o.box || def.box || [-24, -24, 48, 48];
  const size = o.size || Math.max(box[2], box[3]);
  const level = o.level ?? 3;
  const k = size / Math.max(box[2], box[3]);
  const parts = def.layers
    .filter((L) => (L.lv ?? 1) <= level)
    .map((L) => {
      const attrs = [`d="${L.d}"`];
      attrs.push(`fill="${L.fill ? resolveColor(L.fill, pal) : 'none'}"`);
      if (L.stroke) {
        attrs.push(`stroke="${resolveColor(L.stroke, pal)}"`);
        attrs.push(`stroke-width="${L.sw ?? 1}"`);
        attrs.push('stroke-linejoin="round" stroke-linecap="round"');
      }
      if (L.alpha != null) attrs.push(`opacity="${L.alpha}"`);
      return `<path ${attrs.join(' ')}/>`;
    })
    .join('');
  return (
    `<svg class="art" xmlns="http://www.w3.org/2000/svg" width="${f(box[2] * k)}" height="${f(box[3] * k)}" ` +
    `viewBox="${box.map(f).join(' ')}" aria-hidden="true">${parts}</svg>`
  );
}

/** 精灵分组，画廊与界面按这个顺序展示 */
export const SPRITE_GROUPS = [
  { name: '怪物', keys: ['m_grunt', 'm_runner', 'm_armored', 'm_resist', 'm_flyer', 'm_healer', 'm_splitter', 'm_bomber', 'm_elite', 'm_spawn', 'm_skeleton', 'm_eater', 'm_silencer', 'm_thief', 'm_shielded', 'm_aegis', 'm_swarm', 'm_pauser', 'm_void_decoy', 'm_necromancer', 'm_bogbeast', 'm_burrower', 'm_taxman', 'm_shadow', 'm_warper', 'm_boss', 'm_brood', 'm_void'] },
  { name: '英雄 / 基地', keys: ['hero', 'hero_ranger', 'hero_guardian', 'hero_dead', 'clone', 'keep', 'gate'] },
  { name: '塔（1–6 级）', keys: ['t_arrow_base', 't_arrow_top', 't_cannon_base', 't_cannon_top', 't_ice_base', 't_ice_top', 't_poison_base', 't_poison_top', 't_support_base', 't_support_top', 't_sniper_base', 't_sniper_top', 't_emp_base', 't_emp_top', 't_trap_base', 't_trap_top',
    't_frostarrow_base', 't_frostarrow_top', 't_plaguecannon_base', 't_plaguecannon_top', 't_siege_base', 't_siege_top',
    't_superconductor_base', 't_superconductor_top', 't_magtrap_base', 't_magtrap_top'] },
  { name: '地图装饰', keys: ['d_tree', 'd_pine', 'd_rock', 'd_bush', 'd_grass', 'd_flower', 'd_shroom', 'd_crystal', 'd_stump',
    'd_deadtree', 'd_tomb', 'd_bones', 'd_reed', 'd_lily', 'd_hay', 'd_barrel', 'd_fence', 'd_ore', 'd_runestone'] },
  { name: '弹道 / 特效', keys: ['p_arrow', 'p_ball', 'p_ice', 'p_glob', 'p_fire', 'fx_coin', 'fx_snow', 'fx_star', 'fx_flame', 'fx_bubble', 'fx_shard', 'fx_ember', 'fx_leaf', 'fx_wisp'] },
  { name: '商店图标', keys: ['i_scroll', 'i_gear', 'i_deed', 'i_reroll', 'i_relic'] },
];

/** 塔的底座 + 炮台合成一个图标（界面用） */
export function towerIcon(type, size = 34, level = 1, palette) {
  const base = SPRITES[`t_${type}_base`];
  const top = SPRITES[`t_${type}_top`];
  if (!base || !top) return '';
  const b = base.box;
  const t = top.box;
  const box = [Math.min(b[0], t[0]), Math.min(b[1], t[1]), 0, 0];
  box[2] = Math.max(b[0] + b[2], t[0] + t[2]) - box[0];
  box[3] = Math.max(b[1] + b[3], t[1] + t[3]) - box[1];
  const k = size / Math.max(box[2], box[3]);
  const strip = (def, dy) =>
    def.layers
      .filter((L) => (L.lv ?? 1) <= level)
      .map((L) => {
        const pal = palette ? { ...def.palette, ...palette } : def.palette || {};
        const attrs = [`d="${L.d}"`, `fill="${L.fill ? resolveColor(L.fill, pal) : 'none'}"`];
        if (L.stroke) {
          attrs.push(`stroke="${resolveColor(L.stroke, pal)}"`, `stroke-width="${L.sw ?? 1}"`, 'stroke-linejoin="round" stroke-linecap="round"');
        }
        return `<path ${attrs.join(' ')}/>`;
      })
      .join('');
  return (
    `<svg class="art" xmlns="http://www.w3.org/2000/svg" width="${f(box[2] * k)}" height="${f(box[3] * k)}" ` +
    `viewBox="${box.map(f).join(' ')}" aria-hidden="true">` +
    `<g>${strip(base)}</g><g>${strip(top)}</g>` +
    `</svg>`
  );
}
