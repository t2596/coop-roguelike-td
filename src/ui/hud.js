// DOM 界面层。0.26.0 起它不再是「右栏里的一堆卡片」，而是浮在地图上的若干小件：
//   左上状态条 · 右上波次预告 · 右缘商店抽屉 · 左缘强化抽屉 · 英雄脚下头像 + 技能 · 塔位旁弹窗。
//
// 铁律：所有对游戏的修改都通过构造时传入的 actions 回调完成，本层不直接改 game 状态。
// 面板按「签名」增量重绘：签名没变就不碰 DOM，避免每帧重建导致按钮点击丢失。
//
// 联机（阶段三）：本层读的是客户端的**副本 Game**，所以和单机完全共用；
// 区别只有三处——多了队友面板、选卡时多了「送给队友」按钮、终局多了贡献占比。

import {
  TOWERS,
  TOWER_LV3,
  TOWER_BRANCHES,
  MAX_TOWER_LEVEL,
  MONSTERS,
  RARITY,
  TAGS,
  TRAITS,
  PLAYER_COLORS,
  SHOP_ITEMS,
  SHOP,
  META,
  META_ORDER,
  HEROES,
  HERO_ORDER,
  MODES,
  MODE_ORDER,
  MAP_RULES,
  RELICS,
  FUSE_TIER,
  actOf,
} from '../sim/config.js';
import { nextPrice } from '../meta/profile.js';
import { CARD_BY_ID, DIR_NAME, SYNERGIES } from '../sim/cards.js';
import { MAP_DEFS, MAP_ORDER, COOP_MAP_ORDER, resolveMapDef, createMap } from '../sim/map.js';
// 图标直接用美术库生成真正的 <svg>：和画布上的角色是同一份路径数据
import { SPRITES, svgMarkup, towerIcon } from '../render/art.js';

const $ = (id) => document.getElementById(id);

const PHASE_LABEL = {
  prep: '备战',
  combat: '战斗中',
  settle: '结算',
  draft: '选卡',
  victory: '胜利',
  defeat: '失败',
};

/** 界面尺寸档位（0.28.0）：`#app[data-ui]` 的值 → 系统按钮上的字 */
export const UI_NAME = { compact: '小', normal: '中', large: '大' };

const TRAIT_NOTE = {
  armor: '护甲',
  magicResist: '魔抗',
  flying: '飞行',
  heal: '治疗',
  split: '分裂',
  blast: '自爆',
  regen: '再生',
  // —— 结构向敌人（0.36.0）：预告里必须写明「它对你做什么」，否则玩家只觉得莫名其妙掉塔/掉钱
  eater: '吞塔',
  silencer: '沉默',
  thief: '偷钱',
  shield: '护盾',
};

/** 地图难度标签（map.js 的 diff 字段 → 界面文字 / 颜色） */
const MAP_DIFF = {
  easy: { name: '轻松', color: '#639922' },
  normal: { name: '标准', color: '#185FA5' },
  hard: { name: '挑战', color: '#A32D2D' },
};

/**
 * 地图缩略图：直接按地图定义画 SVG（路的折线 + 塔位点 + 出口）。
 * 这样「选地图」看到的就是真实的路径形状，而不是一张手画的示意图 ——
 * 加地图时不用再补一张图，`MAP_DEFS` 改了缩略图自动跟着变。
 * 颜色是预览用的简化配色（游戏内的地表色在 renderer.js 的 GROUND 里）。
 */
function mapThumb(def) {
  const lane = def.lanes[0];
  const pts = lane.path.map((p) => `${p.x},${p.y}`).join(' ');
  const slots = lane.slots.map((s) => `<circle cx="${s.x}" cy="${s.y}" r="11" fill="#8D8B83" />`).join('');
  return `<svg class="map-thumb" viewBox="0 0 ${def.w} ${def.h}" preserveAspectRatio="xMidYMid slice">
      <rect x="0" y="0" width="${def.w}" height="${def.h}" fill="#e9f0da" />
      <polyline points="${pts}" fill="none" stroke="#c3ae86" stroke-width="34" stroke-linejoin="round" stroke-linecap="round" />
      <polyline points="${pts}" fill="none" stroke="#dccba6" stroke-width="24" stroke-linejoin="round" stroke-linecap="round" />
      ${slots}
      <circle cx="${lane.base.x}" cy="${lane.base.y}" r="15" fill="#E24B4A" />
    </svg>`;
}

export class Hud {
  /**
   * @param {import('../sim/game.js').Game} game
   * @param {Record<string, Function>} actions
   */
  constructor(game, actions) {
    this.game = game;
    this.actions = actions;
    this.sel = { slot: -1, towerId: 0 };
    this.sig = {};
    this.toastTimer = 0;
    /** 观战者：只读，所有操作按钮禁用 */
    this.spectator = false;
    /** 联机会话（0.27.0）：终局浮层的按钮要按它切换（单机给「回主菜单」，联机给「离开房间」） */
    this.online = false;

    this.el = {
      hud: $('hud'),
      gold: $('st-gold'),
      wave: $('st-wave'),
      base: $('st-base'),
      slots: $('st-slots'),
      phase: $('st-phase'),
      hero: $('sec-hero'),
      team: $('sec-team'),
      context: $('sec-context'),
      shop: $('sec-shop'),
      owned: $('sec-owned'),
      waveInfo: $('sec-wave'),
      toast: $('toast'),
      ovStart: $('ov-start'),
      ovLobby: $('ov-lobby'),
      ovDraft: $('ov-draft'),
      ovEnd: $('ov-end'),
      ovMeta: $('ov-meta'),
      metaList: $('meta-list'),
      metaDust: $('meta-dust'),
      startDust: $('start-dust'),
      heroPick: $('hero-pick'),
      modePick: $('mode-pick'),
      mapPick: $('map-pick'),
      roomHero: $('room-hero'),
      draftTitle: $('draft-title'),
      draftWait: $('draft-wait'),
      draftCards: $('draft-cards'),
      btnReroll: $('btn-reroll'),
      btnSkip: $('btn-skip'),
      endTitle: $('end-title'),
      endSub: $('end-sub'),
      endStats: $('end-stats'),
      endContrib: $('end-contrib'),
      endNote: $('end-note'),
      btnToMenu: $('btn-to-menu'),
      btnEndLeave: $('btn-end-leave'),
      btnSpeed: $('btn-speed'),
      btnPause: $('btn-pause'),
      btnRestart: $('btn-restart'),
      btnLeave: $('btn-leave'),
      net: $('st-net'),
      netText: $('st-net-text'),
      skillDock: $('skill-dock'),
      // 0.26.0：锚点容器（位置由 main.js 每帧算好传进来）与两个抽屉
      heroAnchor: $('hero-anchor'),
      ctxAnchor: $('ctx-anchor'),
      drawerShop: $('drawer-shop'),
      drawerOwned: $('drawer-owned'),
      shopBadge: $('shop-badge'),
      ownedBadge: $('owned-badge'),
    };

    /**
     * 界面自身的开合状态（0.26.0）：哪个抽屉是展开的。
     * 只记在内存里 —— 它是「这一次玩的时候我想怎么摆」，不是存档数据。
     */
    this.open = { shop: false, owned: false };
    /** 0.49.8：波次预告是否由玩家手动展开/收起过；短屏默认收起，但保留「开始这一波」 */
    this.waveToggled = false;
    this.waveShort = null;
    this.waveH = 180;
    this.dockH = 64;
    /** 技能坞里的节点缓存：冷却每帧都在变，只改文本与高度，不重建 DOM（重建会让点击丢失） */
    this.skillNodes = null;
    /** 倒地时技能坞换成复活按钮，这里存它的倒计时节点（同样每帧只改文本） */
    this.reviveNode = null;
    /**
     * 界面尺寸（0.28.0）：'compact' | 'normal' | 'large'。
     * 由 main.js 从存档读出后调用 `setUi()`；本层只负责把 class / 默认折叠态对上。
     */
    this.uiSize = 'normal';
    /**
     * 折叠态（0.28.0）：null = 跟随界面尺寸（紧凑档默认折起），true / false = 玩家手动选了。
     * 只记在内存里 —— 「这次我想收起来」不是存档数据。
     */
    this.foldUser = { hud: null, team: null };
    /** 锚点尺寸缓存：内容变了才重新量（每帧量会逼浏览器反复重排） */
    this.size = { hero: null, ctx: null };
    this.needMeasure = { hero: true, ctx: true };
    /** 上一次写进 style.transform 的字符串：没变就不写，避免每帧触发合成层更新 */
    this.placed = { hero: '', ctx: '' };

    this.bind();
  }

  bind() {
    const a = this.actions;
    $('btn-start').addEventListener('click', () => a.start());
    $('btn-restart').addEventListener('click', () => a.restart());
    $('btn-again').addEventListener('click', () => a.restart());
    // 0.27.0：终局浮层多一条出路 —— 回主菜单才能换英雄 / 地图 / 模式
    $('btn-to-menu').addEventListener('click', () => a.toMenu());
    $('btn-end-leave').addEventListener('click', () => a.leaveRoom());
    // 界面尺寸（0.28.0）：紧凑 → 标准 → 大 循环，存进 localstorage
    $('btn-ui').addEventListener('click', () => a.cycleUi());
    $('btn-speed').addEventListener('click', () => a.toggleSpeed());
    $('btn-pause').addEventListener('click', () => a.togglePause());
    $('btn-leave').addEventListener('click', () => a.leaveRoom());
    this.el.btnReroll.addEventListener('click', () => a.reroll());
    this.el.btnSkip.addEventListener('click', () => a.skip());
    $('btn-meta').addEventListener('click', () => a.openMeta());
    $('btn-meta-close').addEventListener('click', () => a.closeMeta());

    // 全局只有一个事件委托（挂在 #app 上）：重绘后按钮依然有效，
    // 而且一次点击只会被处理一次 —— 之前给每个容器各挂一个委托，
    // 「买一级解锁」被两个委托各处理一次、买成了两级。
    $('app').addEventListener('click', (ev) => {
      // 点波次预告的标题 = 收起 / 展开（它没有 data-act）
      const waveHead = ev.target.closest('#sec-wave h3');
      if (waveHead) {
        this.waveToggled = true;
        this.el.waveInfo.classList.toggle('collapsed');
        this.needMeasure.ctx = true;
        return;
      }
      const btn = ev.target.closest('[data-act]');
      if (!btn || btn.disabled) return;
      const act = btn.dataset.act;
      const arg = btn.dataset.arg;
      // 冷却中的技能按钮不拦点击会刷一屏「冷却中」，直接吞掉这次点击
      if (act === 'cast' && btn.classList.contains('cooling')) return;
      if (act === 'build') a.build(arg);
      else if (act === 'upgrade') a.upgrade(Number(arg));
      else if (act === 'sell') a.sell(Number(arg));
      // 矿坑规则（0.34.0）：花金币把岩壁塔位开凿出来
      else if (act === 'excavate') a.excavate(Number(arg));
      // 拆解（0.45.0 · §4.6 第 6 条）：融合塔拆回两座
      else if (act === 'dismantle') a.dismantle(Number(arg));
      // 专精分支（0.51.0 · §4.8）：P3 二选一，选定后本局锁定
      else if (act === 'pickBranch') a.pickBranch(Number(arg), btn.dataset.arg2);
      // 跨人融合（0.45.0 · §4.7 末）：发起 / 回应
      else if (act === 'requestFuse') a.requestFuse(Number(arg), Number(btn.dataset.arg2));
      else if (act === 'respondFuse') a.respondFuse(Number(arg), btn.dataset.arg2 === '1');
      // 遗物 / 重铸（0.46.0）：遗物匣三选一、卡重铸
      else if (act === 'pickRelic') a.pickRelic(arg);
      else if (act === 'reforge') a.reforge(arg, btn.dataset.arg2);
      // 融合（0.33.0）：arg = 结果塔，arg2 = 材料塔（会被吞掉的那座）
      else if (act === 'fuse') a.fuse(Number(arg), Number(btn.dataset.arg2));
      else if (act === 'cast') a.cast(arg);
      else if (act === 'revive') a.revive();
      else if (act === 'pick') a.pickCard(arg);
      else if (act === 'lock') a.lockCard(arg);
      else if (act === 'gift') a.giftCard(arg, Number(btn.dataset.to));
      else if (act === 'buy') a.buyItem(Number(arg));
      else if (act === 'unlock') a.buyUnlock(arg);
      else if (act === 'pick-hero') a.pickHero(arg);
      else if (act === 'pick-mode') a.pickMode(arg);
      else if (act === 'pick-map') a.pickMap(arg);
      else if (act === 'pick-room-hero') a.pickRoomHero(arg);
      else if (act === 'pick-room-map') a.pickRoomMap(arg);
      else if (act === 'auto-cast') a.toggleAuto();
      else if (act === 'drawer') this.toggleDrawer(arg);
      else if (act === 'ready') a.ready();
      // 0.28.0：左上状态条 / 队伍面板的折叠
      else if (act === 'hud-fold') this.toggleFold('hud');
      else if (act === 'team-fold') this.toggleFold('team');
    });

    // 窄屏的「⋯」系统菜单（0.27.0）：底部中间让给技能坞，系统按钮收成一枚。
    // 点开之后点面板里的任何按钮都会收起（靠下面这个「点别处收起」的监听）。
    const sys = $('sys');
    const sysBtn = $('btn-sys');
    const closeSys = () => {
      sys.classList.remove('open');
      sysBtn.setAttribute('aria-expanded', 'false');
    };
    sysBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const open = sys.classList.toggle('open');
      sysBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    $('app').addEventListener('click', (ev) => {
      if (!ev.target.closest('#sys')) closeSys();
    });
  }

  /** 联机 / 单机切换时调整顶部按钮与状态栏 */
  setOnline(isOnline, label = '', spectator = false) {
    this.spectator = spectator;
    this.online = !!isOnline;
    this.el.btnSpeed.classList.toggle('hidden', isOnline);
    this.el.btnPause.classList.toggle('hidden', isOnline);
    this.el.btnRestart.classList.toggle('hidden', isOnline);
    this.el.btnLeave.classList.toggle('hidden', !isOnline);
    this.el.net.classList.toggle('hidden', !isOnline);
    this.el.netText.textContent = label;
    this.sig = {};
  }

  setNetLabel(text) {
    this.el.netText.textContent = text;
  }

  setSelection(sel) {
    this.sel = { slot: sel.slot, towerId: sel.towerId };
  }

  /** 每帧调用。只有签名变化的区块才重绘。 */
  refresh() {
    const g = this.game;
    this.renderStats(g);
    this.renderTeam(g);
    this.renderHero(g);
    this.renderSkills(g);
    this.renderContext(g);
    this.renderShop(g);
    this.renderOwned(g);
    this.renderWave(g);
    this.renderOverlays(g);
    if (this.toastTimer > 0) {
      this.toastTimer -= 1;
      if (this.toastTimer <= 0) this.el.toast.classList.add('hidden');
    }
  }

  // ───────────────────────── 抽屉 / 锚点（0.26.0） ─────────────────────────

  /** 开 / 关一个抽屉。两个抽屉互斥：屏幕上同时展开两块边栏会把地图挤没 */
  toggleDrawer(name) {
    if (!(name in this.open)) return;
    const next = !this.open[name];
    for (const k of Object.keys(this.open)) this.open[k] = k === name ? next : false;
    this.syncDrawers();
  }

  /** 选中塔位 / 塔时收起两个抽屉（0.49.8）：避免商店浮层压住建塔 / 塔信息弹窗 */
  closeDrawers() {
    let changed = false;
    for (const k of Object.keys(this.open)) {
      if (this.open[k]) {
        this.open[k] = false;
        changed = true;
      }
    }
    if (changed) this.syncDrawers();
  }

  syncDrawers() {
    this.el.drawerShop.classList.toggle('open', this.open.shop);
    this.el.drawerOwned.classList.toggle('open', this.open.owned);
  }

  // ───────────────────────── 界面尺寸与折叠（0.28.0） ─────────────────────────

  /**
   * 设置界面尺寸：'compact' | 'normal' | 'large'。
   *
   * 为什么做成可选的：手机上这些浮件会盖住塔位（联机时左上角还要多一行「联机」），
   * 而「多大算合适」因人而异 —— 有人要信息全，有人只要看得见地图。
   * 真正生效的是 `#app` 上的 `data-ui`，CSS 里三档只改一个系数 `--ui`。
   */
  setUi(size) {
    this.uiSize = size === 'large' || size === 'compact' ? size : 'normal';
    const app = $('app');
    if (app) app.dataset.ui = this.uiSize;
    const btn = $('btn-ui');
    if (btn) btn.textContent = `界面 ${UI_NAME[this.uiSize]}`;
    // 尺寸变了 → 缓存全作废（下一帧重新量）
    this.size = { hero: null, ctx: null };
    this.needMeasure = { hero: true, ctx: true };
    this.applyFold();
  }

  /** 折叠左上状态条 / 队伍面板。玩家手动选择过就按玩家的，否则跟着界面尺寸走。 */
  applyFold() {
    const compact = this.uiSize === 'compact';
    const hudFold = this.foldUser.hud ?? compact;
    const teamFold = this.foldUser.team ?? compact;
    this.el.hud.classList.toggle('fold', hudFold);
    this.el.team.classList.toggle('fold', teamFold);
    const btn = $('btn-hud-fold');
    if (btn) btn.setAttribute('aria-expanded', String(!hudFold));
    const head = this.el.team.querySelector('.team-head');
    if (head) head.setAttribute('aria-expanded', String(!teamFold));
    // 状态条高度变了 —— 波次预告 / 队伍面板 / 缩放指示都靠 --hud-h 定位，立刻重量一次
    // （这是用户触发的单次布局读取，不是每帧的）
    this.remeasureHud();
  }

  remeasureHud() {
    const hh = this.el.hud.offsetHeight;
    if (!hh) return;
    this.hudH = hh;
    document.documentElement.style.setProperty('--hud-h', `${hh}px`);
  }

  toggleFold(which) {
    const el = which === 'hud' ? this.el.hud : this.el.team;
    this.foldUser[which] = !el.classList.contains('fold');
    this.applyFold();
  }

  /**
   * 每帧由 main.js 调用：把锚点容器摆到地图上某个点的屏幕位置。
   *
   * @param {{hero: {below:{x:number,y:number}}|null,
   *          ctx: {x:number,y:number}|null}} a
   *   屏幕（CSS 像素）坐标。`hero.below` 是英雄脚下血条再往下的那一点。
   *
   * 弹窗的尺寸只在内容变化后量一次（`needMeasure`）：每帧读 offsetWidth 会逼浏览器
   * 在「写 transform」和「读布局」之间来回重排，是掉帧的常见来源。
   *
   * 0.27.0：技能坞挪到屏幕底部之后，这里只剩两件东西 —— 英雄名字芯片、塔位弹窗。
   * 芯片没有按钮（复活按钮也进了技能坞），`pointer-events: none`，压住塔位也不影响点击，
   * 所以以前那套「六个候选位置 + 塔位避让 + 迟滞」整套删掉了：它只为浮动按钮存在。
   */
  setAnchors(a) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    /**
     * 0.49.8：波次预告 / 技能坞高度给 CSS 用（--wave-h / --dock-h）。
     * 底部抽屉、塔弹窗都要避开它们；高度会随敌人数量、折叠态、界面档位变化，不能写死。
     * 每 30 帧量一次，和 --hud-h 一样只在变化时写。
     */
    this.waveTick = (this.waveTick || 0) + 1;
    if (this.waveTick % 30 === 1) {
      const wh = this.el.waveInfo?.offsetHeight || 0;
      if (wh && wh !== this.waveH) {
        this.waveH = wh;
        document.documentElement.style.setProperty('--wave-h', `${wh}px`);
      }
      const dh = this.el.skillDock?.offsetHeight || 0;
      if (dh > 0 && dh !== this.dockH) {
        this.dockH = dh;
        document.documentElement.style.setProperty('--dock-h', `${dh}px`);
      }
    }
    /** 短屏（横屏手机）默认收起波次详情，但仍保留「开始这一波」；玩家手动点过就不再覆盖 */
    if (!this.waveToggled) {
      const short = window.innerHeight <= 560;
      if (short !== this.waveShort) {
        this.waveShort = short;
        this.el.waveInfo.classList.toggle('collapsed', short);
        this.needMeasure.ctx = true;
      }
    }

    // 状态条会换行（窄屏、联机时多一行「联机」），高度不固定。
    // 波次预告 / 队伍面板 / 缩放指示都靠 --hud-h 定位，所以把高度写进 CSS 变量。
    // 每 30 帧量一次：每帧读 offsetHeight 会逼浏览器重排（和 0.26.0 的尺寸缓存同一个理由）。
    this.hudTick = (this.hudTick || 0) + 1;
    if (this.hudTick % 30 === 1) {
      const hh = this.el.hud.offsetHeight;
      if (hh && this.hudH !== hh) {
        this.hudH = hh;
        document.documentElement.style.setProperty('--hud-h', `${hh}px`);
      }
    }

    if (a.hero) {
      const box = this.el.heroAnchor;
      // 尺寸在「内容变了」或每 30 帧量一次：窄屏上芯片是 `display: none`（宽 0），
      // 如果只在内容变化时量，就会每帧都量到一个 0（每帧强制布局）。
      this.heroTick = (this.heroTick || 0) + 1;
      if (this.needMeasure.hero || this.heroTick % 30 === 1) {
        const w = box.offsetWidth;
        this.size.hero = w > 0 ? { w, h: box.offsetHeight } : null;
        this.needMeasure.hero = false;
      }
      const sz = this.size.hero;
      if (sz) {
        // 脚下居中，夹在视口里（英雄走到屏幕边缘时芯片也不会被切掉）
        const x = Math.max(6, Math.min(vw - sz.w - 6, a.hero.below.x - sz.w / 2));
        const y = Math.max(6, Math.min(vh - sz.h - 6, a.hero.below.y));
        this.place('hero', box, x, y);
      }
    }

    // 塔位 / 塔：弹窗贴在那个点旁边，右边放不下就翻到左边；上下夹在视口里
    if (a.ctx && !this.el.context.classList.contains('hidden')) {
      const box = this.el.ctxAnchor;
      if (this.needMeasure.ctx) {
        const w = box.offsetWidth;
        if (w > 0) {
          this.size.ctx = { w, h: box.offsetHeight };
          this.needMeasure.ctx = false;
        }
      }
      const sz = this.size.ctx;
      if (sz) {
        const gap = 30;
        const right = a.ctx.x + gap;
        const x = right + sz.w <= vw - 8 ? right : Math.max(8, a.ctx.x - gap - sz.w);
        // 上边界要给左上状态条让位（0.33.0）：融合让弹窗变高，贴着顶边放时
        // 标题会被状态条整块盖住 —— 状态条是高优先级信息，弹窗不能压它，只能往下挪。
        const top = (this.hudH || 44) + 8;
        // 0.49.8：下边界给技能坞让位，弹窗不再盖住英雄技能
        const bottomPad = (this.dockH || 0) + 8;
        const y = Math.max(top, Math.min(vh - sz.h - bottomPad, a.ctx.y - sz.h / 2));
        this.place('ctx', box, x, y);
      }
    }
  }

  /** 只在真的挪了位置时才写 style（相机没动时零 DOM 写入） */
  place(key, el, x, y) {
    const sig = `${Math.round(x)},${Math.round(y)}`;
    if (this.placed[key] === sig) return;
    this.placed[key] = sig;
    el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  /** 技能坞显隐：只在真的有对局（且不在看浮层）时出现，由 main.js 每帧对齐 */
  setDock(on) {
    const show = !!on;
    if (this.dockShown === show) return;
    this.dockShown = show;
    this.el.skillDock.classList.toggle('hidden', !show);
    this.needMeasure.hero = true;
  }

  put(key, sig, render) {
    if (this.sig[key] === sig) return;
    this.sig[key] = sig;
    render();
  }

  // ───────────────────────── 顶部 HUD ─────────────────────────

  renderStats(g) {
    const myTowers = g.towerCountOf(g.viewPid);
    const sig = `${g.gold}|${g.wave}|${g.baseHp}|${myTowers}|${g.mods.build.slotCap}|${g.phase}|${Math.ceil(g.phaseTimer)}`;
    this.put('stats', sig, () => {
      this.el.gold.textContent = g.gold;
      // waveMax = 0 表示无尽模式（没有上限），只显示当前波次
      this.el.wave.textContent = g.waveMax > 0 ? `${g.wave} / ${g.waveMax}` : `第 ${g.wave} 波`;
      this.el.base.textContent = `${g.baseHp} / ${g.baseHpMax}`;
      this.el.slots.textContent = `${myTowers} / ${g.mods.build.slotCap}`;
      const p = this.el.phase;
      p.className = `phase ${g.phase}`;
      const timer = g.phase === 'prep' || (g.phase === 'draft' && g.playerCount > 1)
        ? ` ${Math.ceil(g.phaseTimer)}s`
        : '';
      p.textContent = `${PHASE_LABEL[g.phase] || g.phase}${timer}`;
    });
  }

  // ───────────────────────── 队友（联机） ─────────────────────────

  renderTeam(g) {
    if (g.playerCount <= 1) {
      this.put('team', 'solo', () => {
        this.el.team.classList.add('hidden');
      });
      return;
    }
    this.el.team.classList.remove('hidden');
    const me = g.me;
    const sig =
      `${g.phase}|${Math.ceil(g.phaseTimer)}|` +
      g.players
        .map((p) => {
          const h = p.hero;
          return [
            p.id, p.name, p.online, p.ready, p.draftDone, h.level,
            Math.round((h.hp / g.heroMaxHp(p.id)) * 20), h.dead, g.towerCountOf(p.id),
          ].join(',');
        })
        .join(';');
    this.put('team', sig, () => {
      const rows = g.players
        .map((p) => {
          const h = p.hero;
          const color = PLAYER_COLORS[p.id % PLAYER_COLORS.length];
          const ratio = Math.max(0, h.hp / g.heroMaxHp(p.id));
          let state = '';
          if (!p.online) state = '<span class="st off">掉线</span>';
          else if (g.phase === 'prep') state = p.ready ? '<span class="st ok">已就绪</span>' : '<span class="st">备战中</span>';
          else if (g.phase === 'draft') state = p.draftDone ? '<span class="st ok">已选完</span>' : '<span class="st">选卡中</span>';
          else if (h.dead) state = '<span class="st off">倒地</span>';
          return `
            <div class="mate ${p.id === me.id ? 'me' : ''}">
              <i style="background:${color}"></i>
              <span class="nm">${p.name}${p.id === me.id ? '（你）' : ''}</span>
              <span class="lv">Lv${h.level} · 第 ${p.lane + 1} 路 · ${g.towerCountOf(p.id)} 塔</span>
              <span class="hpbar"><i style="width:${(ratio * 100).toFixed(0)}%;background:${color}"></i></span>
              ${state}
            </div>`;
        })
        .join('');
      // 收起时（0.28.0）：一行「队伍 2/2」+ 每人一个血条点，点开才看详情。
      // 队伍面板是纯展示，整块 `pointer-events: none`，展开也不会挡住塔位 —— 只有这条能点。
      const dots = g.players
        .map((p) => {
          const h = p.hero;
          const color = PLAYER_COLORS[p.id % PLAYER_COLORS.length];
          const ratio = Math.max(0, Math.min(1, h.hp / g.heroMaxHp(p.id)));
          const title = `${p.name} ${Math.round(ratio * 100)}%${h.dead ? '（倒地）' : ''}`;
          return `<i title="${title}"><u style="height:${(ratio * 100).toFixed(0)}%;background:${h.dead ? '#e24b4a' : color}"></u></i>`;
        })
        .join('');
      const folded = this.el.team.classList.contains('fold');
      // 「准备就绪」按钮跟着波次走（右上角），这里只管队友状态
      this.el.team.innerHTML = `
        <button class="team-head" data-act="team-fold" aria-expanded="${folded ? 'false' : 'true'}">
          <span>队伍</span><em>${g.players.filter((p) => p.online).length} / ${g.playerCount} 在线</em>
          <span class="team-dots">${dots}</span>
          <span class="th-chev">⌄</span>
        </button>
        <p class="team-note">金币共享 · 塔位共享（先到先得）</p>
        <div class="mate-list">${rows}</div>
      `;
    });
  }

  // ───────────────────────── 英雄（跟着英雄走的芯片） ─────────────────────────

  /**
   * 英雄信息压成一枚小芯片，贴在英雄脚下（**跟着英雄走的只剩它**）。
   * 血条由渲染层直接画在英雄脚下，所以这里不再重复血量；
   * 攻击 / 击杀按用户要求不显示 —— 它们不影响当下的操作决策。
   *
   * 0.27.0：复活按钮搬进底部技能坞（那里位置固定、拇指够得到），芯片回到纯展示，
   * 于是它不再有任何可点元素，`pointer-events: none` 也就不会抢走「点塔位」。
   */
  renderHero(g) {
    const h = g.hero;
    const def = g.heroDef(g.viewPid);
    const sig = [h.level, h.dead, Math.ceil(h.reviveTimer), h.heroId].join('|');
    this.put('hero', sig, () => {
      const sprite = SPRITES[def.id === 'pyro' ? 'hero' : `hero_${def.id}`] || SPRITES.hero;
      const icon = svgMarkup(sprite, { size: 26, palette: { main: PLAYER_COLORS[g.viewPid % PLAYER_COLORS.length] } });
      this.el.hero.classList.toggle('dead', h.dead);
      if (h.dead) {
        this.el.hero.innerHTML = `
          <span class="ico">${icon}</span>
          <b>倒地</b><em>${Math.ceil(h.reviveTimer)}s</em>`;
      } else {
        this.el.hero.innerHTML = `
          <span class="ico">${icon}</span>
          <b>${def.name}</b><em>Lv${h.level}</em>`;
      }
      this.needMeasure.hero = true;
    });
  }

  // ───────────────────────── 技能坞（0.14.0 / 0.27.0 固定到底部） ─────────────────────────

  /**
   * 屏幕底部的技能坞：Q / W / R + 自动开关；倒地时整块换成「复活」。
   *
   * 0.27.0 用户实机反馈：0.26.0 让它跟着英雄走是错的 —— 它压在战场正中间、
   * 跟着英雄移动，想按 R 的时候手指还得先找按钮。**操作按钮的位置必须可预期**，
   * 所以固定回底部居中，和拇指的落点一致；跟着英雄走的只留一个小名字芯片。
   *
   * 结构只在「英雄 / 阶段 / 倒地 / 自动开关 / 金币（倒地时）」变化时重建；
   * 冷却与复活倒计时每帧只改文本与条高 —— 每帧重建 innerHTML 会让正在按下的那一指丢点击
   * （本项目已经踩过一次）。
   */
  renderSkills(g) {
    const def = g.heroDef(g.viewPid);
    const h = g.hero;
    const p = g.players[g.viewPid];
    const canCast = (g.phase === 'combat' || g.phase === 'prep') && !h.dead && !this.spectator;
    // 倒地时金币会变（买不买得起复活），所以要进签名
    const sig = [h.heroId, h.dead, g.phase, p.autoCast, canCast, h.dead ? g.gold : 0].join('|');
    this.put('skills', sig, () => {
      if (h.dead) {
        const cost = g.reviveCost();
        this.skillNodes = [];
        this.el.skillDock.innerHTML = `
          <button class="btn primary big revive-btn" data-act="revive"
                  ${g.gold < cost || this.spectator ? 'disabled' : ''}>复活 · ${cost} 金币</button>
          <span class="revive-wait"></span>`;
        this.reviveNode = this.el.skillDock.querySelector('.revive-wait');
        return;
      }
      this.reviveNode = null;
      const btn = (id) => {
        const ab = def.abilities[id];
        if (!ab) return '';
        const ult = !!ab.ult;
        return `
          <button class="skill-btn ${ult ? 'ult' : ''}" data-act="cast" data-arg="${id}" data-skill="${id}"
                  title="${ab.name}：${ab.desc}" ${canCast ? '' : 'disabled'}>
            <span class="k">${id.toUpperCase()}</span>
            <span class="n">${ab.name}</span>
            <span class="cdbar" style="height:0%"></span>
            <span class="left"></span>
          </button>`;
      };
      this.el.skillDock.innerHTML = `
        ${btn('q')}${btn('w')}${btn('r')}
        <button class="auto-toggle ${p.autoCast ? 'on' : ''}" data-act="auto-cast"
                title="技能自动施放：Q / W 自动，R 大招永远手动">
          <b>自动 ${p.autoCast ? '开' : '关'}</b>${p.autoCast ? '大招手动' : '点按施放'}
        </button>`;
      this.skillNodes = [...this.el.skillDock.querySelectorAll('[data-skill]')].map((el) => ({
        id: el.dataset.skill,
        btn: el,
        bar: el.querySelector('.cdbar'),
        left: el.querySelector('.left'),
      }));
    });

    // 倒地：只刷倒计时（每帧进 put 的签名会重建 DOM，正在按的手指会丢点击）
    if (h.dead) {
      if (this.reviveNode) {
        const left = Math.max(0, Math.ceil(h.reviveTimer));
        const text = `${left}s 后自动复活`;
        if (this.reviveNode.textContent !== text) this.reviveNode.textContent = text;
      }
      return;
    }

    // 冷却每帧刷新（不进 put 的签名，避免 10 次/秒重建 DOM）
    for (const n of this.skillNodes || []) {
      const ab = def.abilities[n.id];
      if (!ab) continue;
      const cd = h[`${n.id}Cd`] || 0;
      const pct = ab.cd > 0 ? Math.min(100, (cd / ab.cd) * 100) : 0;
      n.bar.style.height = `${pct.toFixed(1)}%`;
      n.left.textContent = cd > 0 ? (cd >= 10 ? cd.toFixed(0) : cd.toFixed(1)) : '';
      n.btn.classList.toggle('cooling', cd > 0);
      n.btn.classList.toggle('ready', cd <= 0 && canCast);
    }
  }

  // ───────────────────────── 建塔 / 塔信息（就地弹窗） ─────────────────────────

  /**
   * 0.26.0：这块不再是右栏里的固定卡片，而是**贴在选中的那个塔位 / 那座塔旁边**的弹窗。
   * 什么都没选中时它整个隐藏 —— 地图上不该常驻一块和当前操作无关的面板。
   */
  renderContext(g) {
    const { slot, towerId } = this.sel;
    const tower = towerId ? g.towers.find((t) => t.id === towerId) : null;
    if (towerId && !tower) {
      this.sel = { slot: -1, towerId: 0 };
      return this.renderContext(g);
    }
    const myTowers = g.towerCountOf(g.viewPid);
    // 融合（0.33.0）：只在「自己的塔」上出按钮，且材料塔的集合要进签名——
    // 不然队友新盖/卖掉一座同型塔之后，弹窗里的融合按钮不会刷新。
    const partners = tower && tower.owner === g.viewPid ? g.fusePartners(tower, g.viewPid) : [];
    // 配方融合（0.40.0）：不同类型、同等级的己方塔 —— 和同类融合分开列，因为它不可拆解
    const recipePartners =
      tower && tower.owner === g.viewPid && g.recipePartners ? g.recipePartners(tower, g.viewPid) : [];
    const unlocked = g.unlockedTowers(g.viewPid).join(',');
    /**
     * 0.49.1：收到/过期的跨人融合请求也要进签名 —— 否则弹窗正开着的时候请求到达（或到期），
     * 这块面板不会重绘，玩家就永远看不到「同意 / 拒绝」。
     */
    const myReqs = (g.fuseReq || [])
      .filter((r) => r.state === 'pending' && r.to === g.viewPid)
      .map((r) => `${r.id}:${Math.ceil(r.until - g.time)}`)
      .join(',');
    const sig = tower
      ? `T|${tower.id}|${tower.level}|${tower.fused ?? 0}|${tower.branch ?? ''}|${tower.crafted ? 1 : 0}|${tower.recipeVariant ?? ''}|${tower.recipeSources ? tower.recipeSources.map((s) => s.branch ?? '').join(',') : ''}|${g.gold}|${g.canBuild}|${g.architectUsed}|${g.phase}|${tower.owner}|${tower.crossFrom ?? ''}|${myTowers}|${unlocked}|${partners.map((p) => p.id).join(",")}|${recipePartners.map((r) => r.tower.id).join(",")}|${myReqs}`
      : slot >= 0
        ? `S|${slot}|${g.gold}|${g.canBuild}|${myTowers}|${g.mods.build.slotCap}|${g.mods.build.costMul}|${unlocked}|${g.isRock(slot) ? g.excavateCost(slot) : ''}`
        : 'N';

    this.put('context', sig, () => {
      if (tower) {
        const def = TOWERS[tower.type];
        const st = g.towerStats(tower);
        const up = g.upgradeCost(tower);
        /** 配方塔变种（0.52.0 · §4.8.9）：经典配方塔为 null */
        const rv = g.towerVariant ? g.towerVariant(tower) : null;
        // 跨人融合塔（0.49.7）要合并拥有者 + 队友的塔卡；普通塔仍是塔主自己的
        const mt = g.towerMods(tower);
        const mine = tower.owner === g.viewPid;
        const rows = [];
        if (tower.type === 'trap') {
          // 传送陷阱没有伤害，属性表要单独写（0.17.0）
          rows.push(['推送距离', `${Math.round(st.push * 100)}% 路程`]);
          rows.push(['对 Boss', `${Math.round(TOWERS.trap.bossPush * 100)}% 路程`]);
          rows.push(['充能', `${st.recharge.toFixed(1)} 秒`]);
          rows.push(['作用范围', Math.round(st.range)]);
        } else if (tower.type === 'support') {
          rows.push(['光环攻速', `+${Math.round(st.aura * 100)}%`]);
          rows.push(['光环范围', Math.round(st.range)]);
          rows.push(['每波产金', `+${st.goldPerWave}`]);
        } else {
          if (st.dmg > 0) rows.push(['伤害', Math.round(st.dmg)]);
          if (st.chain > 0) rows.push(['电弧连锁', `${st.chain} 个（跳 ${st.jumpR}）`]);
          if (st.stun > 0) rows.push(['瘫痪', `${st.stun.toFixed(2)} 秒`]);
          if (st.poisonDps > 0) rows.push(['每秒毒伤', `${Math.round(st.poisonDps * mt.poisonDmgMul)} × ${st.poisonStacks} 层`]);
          rows.push(['攻速', `${def.rate} 次/秒`]);
          rows.push(['射程', Math.round(st.range)]);
          if (st.aoe) rows.push(['爆炸范围', Math.round(st.aoe)]);
          if (st.slow) rows.push(['减速', `${Math.round(Math.min(0.8, st.slow + mt.slowBonus) * 100)}% / ${st.slowDur.toFixed(1)}s`]);
          const sup = g.supportAuraAt(tower.x, tower.y, tower, tower.owner ?? 0);
          if (sup > 0) rows.push(['辅助塔光环', `攻速 +${Math.round(sup * 100)}%`]);
        }
        const canMove = mine && g.mods.build.architect && g.phase === 'prep' && !g.architectUsed;
        /**
         * 塔位在界面上的叫法（0.33.0）：多路地图上塔位 id 是**全局连续**的，
         * 「塔位 15」在一张 2 路图上玩家根本找不到 —— 所以按「第 N 路 M 号」说。
         * 单路地图不必带「第 1 路」，直接说 M 号。
         */
        const slotLabel = (slotId) => {
          const idx = g.map.slots.findIndex((s) => s.id === slotId);
          const slot = g.map.slots[idx];
          if (!slot) return `${idx + 1} 号`;
          if (g.map.lanes.length > 1) {
            const inLane = g.map.lanes[slot.lane].slots.findIndex((s) => s.id === slotId) + 1;
            return `第 ${slot.lane + 1} 路 ${inLane} 号`;
          }
          return `${idx + 1} 号`;
        };        // ── 融合（0.33.0 / 0.40.0）──
        // 两类按钮分开列：**同类融合**（腾塔位、可拆解）与**配方融合**（换形态、不可拆解）。
        // 预览**必须写出亏损**，否则玩家会以为融合是纯增益。
        const tier = g.towerTier(tower);
        /** 专精（0.51.0 · §4.8）：只有 8 座基础塔有；配方塔沿用固定 T3 */
        const branchable = !!TOWER_BRANCHES[tower.type] && !tower.crafted;
        const branchCfg = branchable && tower.branch ? TOWER_BRANCHES[tower.type]?.[tower.branch] || null : null;
        const canPickBranch = mine && g.phase === 'prep';
        const branchHtml = branchable && tier >= FUSE_TIER.lv3 && !branchCfg
          ? `<div class="fuse-box branch">
              <div class="fuse-head">专精二选一 <em>选定后本局永久锁定</em></div>
              <p class="hint">${mine
                ? (g.phase === 'prep' ? '选择一条专精路线，不能重选；之后拆解也会保留这条专精。' : '战斗中不能选择专精；等到下一次备战阶段再选。')
                : '这是队友的塔；专精由塔主选择。'}</p>
              <div class="fuse-list">
                ${Object.values(TOWER_BRANCHES[tower.type]).map((b) => `
                  <button class="btn fuse-item" data-act="pickBranch" data-arg="${tower.id}" data-arg2="${b.id}" ${!canPickBranch ? 'disabled' : ''}>
                    <span class="info">${b.name}<small>${b.desc}</small></span>
                  </button>`).join('')}
              </div>
            </div>`
          : '';
    /** 超阶 / 终极质变（0.44.0）：塔面板要写清「这一座塔现在强在哪」 */
    const perks = g.towerTierPerks ? g.towerTierPerks(tower) : { p5: null, p6: null };
        const fuseHtml = (() => {
          const blocks = [];
          if (partners.length) {
            const pv = g.fusePreview(tower);
            const loss = Math.round(pv.loss * 100);
            // 辅助塔没有伤害，用光环数值来写预览
            const math = pv.support
              ? `光环 ${Math.round(pv.support.before * 100)}% → ${Math.round(pv.support.after * 100)}%`
              : `${pv.before.toFixed(1)}× → ${pv.after.toFixed(1)}×`;
            const perks = [];
            if (pv.perkUp) perks.push('3 级质变提前');
            blocks.push(`
                <div class="fuse-box">
                  <div class="fuse-head">同类融合 <em>免费 · 腾 1 塔位</em></div>
                  <p class="hint">${math}，单体输出亏 ${Math.abs(loss)}%${perks.length ? ` · 换到：${perks.join(' / ')}` : ''}</p>
                  <div class="fuse-list">
                    ${partners.map((p) => {
                      return `<button class="btn fuse-item" data-act="fuse" data-arg="${tower.id}" data-arg2="${p.id}" ${!mine || !g.canBuild ? 'disabled' : ''}>
                        <span class="ico">${towerIcon(p.type, 24, p.level)}</span>
                        <span class="info">${slotLabel(p.slot)}<small>吞掉 · 升到 Lv${pv.level}${p.branch && TOWER_BRANCHES[p.type] && !p.crafted ? ' · 材料专精丢失' : ''}${p.recipeVariant ? ' · 材料变种丢失' : ''}</small></span>
                        <span class="key">P${pv.tierAfter}</span>
                      </button>`;
                    }).join('')}
                  </div>
                </div>`);
          }
          if (recipePartners.length) {
            blocks.push(`
                <div class="fuse-box recipe">
                  <div class="fuse-head">配方融合 <em>换形态 · 不可拆解</em></div>
                  <p class="hint">两座塔合成一座<b>新动词</b>的塔：等级不变、塔位不腾，但这座塔整局都在。
                    <br>双方都达到 <b>P3 且已选专精</b> → 形成对应<b>配方变种</b>；否则为经典配方塔（源专精不继承）。拆解可还原双方源塔原专精。</p>
                  <div class="fuse-list">
                    ${recipePartners.map((r) => {
                      const rd = TOWERS[r.recipe];
                      const rvPreview = g.recipeVariantPreview ? g.recipeVariantPreview(r.recipe, tower, r.tower) : null;
                      return `<button class="btn fuse-item" data-act="fuse" data-arg="${tower.id}" data-arg2="${r.tower.id}" ${!mine || !g.canBuild ? 'disabled' : ''}>
                        <span class="ico">${towerIcon(r.recipe, 24, tower.level)}</span>
                        <span class="info">加上${slotLabel(r.tower.slot)}<small>→ ${rd.name}${rvPreview ? ` · ${rvPreview.name}` : ' · 经典（未形成变种）'}${rvPreview ? `：${rvPreview.desc}` : ''}</small></span>
                        <span class="key">配方</span>
                      </button>`;
                    }).join('')}
                  </div>
                </div>`);
          }
          return blocks.join('');
        })();

        /**
         * 拆解（0.45.0 · §4.6 第 6 条）：融合塔可以拆回两座。
         * 条件与 sim 完全一致：备战阶段 + 有空塔位；配方塔还要「回炉」。
         */
        const myOwned = g.players?.[g.viewPid]?.owned || {};
        const freeSlot = g.map.slots.some((s) => !g.towerAtSlot(s.id) && !g.isRock(s.id));
        const canDiSame = mine && g.canBuild && (tower.fused || 0) > 0 && tower.level > 1;
        const canDiRecipe = mine && g.canBuild && !!tower.crafted;
        const dismantleHtml = (canDiSame || canDiRecipe) && tower
          ? `<div class="fuse-box">
              <div class="fuse-head">拆解 <em>免费 · 只在备战阶段</em></div>
              <p class="hint">${canDiSame
                ? `拆回两座 Lv${Math.max(1, tower.level - 1)} 的${def.name}（融合层 −1）；两座都保留${branchCfg ? `「${branchCfg.name}」专精` : '原专精（若已选）'}，不重选。`
                : `${rv ? `会清除「${rv.name}」变种，并` : '按融合记录'}还原两座源塔（等级、融合层数、各自原专精）—— 需要「回炉」卡。`}
                ${freeSlot ? '' : ' <b>现在没有空塔位，拆不了。</b>'}</p>
              <button class="btn" data-act="dismantle" data-arg="${tower.id}"
                ${!freeSlot || (canDiRecipe && !myOwned.refold) ? 'disabled' : ''}>拆解</button>
            </div>`
          : '';

        /**
         * 跨人融合（0.45.0 · §4.7 末）：点队友的塔时，如果自己有一座同等级的配对塔，
         * 就能发起「借用」请求。0.50.0 起**同类与配方都可以**（同类 = 结果升 1 级）。
         */
        const myMatch = !mine
          ? g.towers.find((x) => {
              if (x.owner !== g.viewPid || x.level !== tower.level) return false;
              if (x.type === tower.type) return g.fuseResultLevel(x) > 0;
              return !!g.recipeFor(x.type, tower.type, g.viewPid);
            })
          : null;
        const crossSame = !!(myMatch && myMatch.type === tower.type);
        const crossPv = crossSame ? g.fusePreview(myMatch) : null;
        const crossRecipe = !crossSame && myMatch ? g.recipeFor(myMatch.type, tower.type, g.viewPid) : null;
        const crossNeedsCore =
          crossSame && Math.max(myMatch.level, tower.level) + 1 >= FUSE_TIER.ult && ((g.players[g.viewPid]?.fusionCores || 0) <= 0);
        const crossVariant = !crossSame && myMatch && crossRecipe && g.recipeVariantPreview
          ? g.recipeVariantPreview(crossRecipe, myMatch, tower)
          : null;
        const crossBranchHint = !myMatch
          ? ''
          : crossSame
            ? (tower.branch && TOWER_BRANCHES[tower.type] && !tower.crafted ? ' 对方（材料塔）的专精会丢失。' : '')
            : ((TOWER_BRANCHES[tower.type] && tower.branch) || (TOWER_BRANCHES[myMatch.type] && myMatch.branch)
              ? (crossVariant
                ? ` 将形成配方变种「${crossVariant.name}」；拆解可还原双方原专精。`
                : ' 未满足「双方 P3 且已选专精」→ 结果是经典配方塔；拆解可还原双方原专精。')
              : '');
        const crossFuseHtml = myMatch
          ? `<div class="fuse-box ${crossSame ? '' : 'recipe'}">
              <div class="fuse-head">跨人融合 <em>借用队友的塔 · ${crossSame ? '同类' : '配方'}</em></div>
              <p class="hint">用你的${TOWERS[myMatch.type].name}（${slotLabel(myMatch.slot)}）和他的${def.name}合体：
          ${
            crossSame
              ? `同类融合，结果<b>升到 Lv${crossPv.level}</b>、融合层 +1`
              : `配方融合 → ${TOWERS[crossRecipe]?.name || '配方塔'}${crossVariant ? ` · ${crossVariant.name}` : '（经典 / 未形成变种）'}（等级不变）`
          }。
          结果归你；他被吞的那座按 70% 折成共享金币，并获得本局商店 9 折（协锻）。
          结果塔会<b>同时吃你们两人的塔卡加成</b>。${crossBranchHint}${
            crossNeedsCore ? '<b>Lv6 融合需要融合核心</b>。' : ''
          }对方要在 30 秒内同意。</p>
              <button class="btn" data-act="requestFuse" data-arg="${myMatch.id}" data-arg2="${tower.id}" ${
                !g.canBuild || crossNeedsCore ? 'disabled' : ''
              }>请求融合</button>
            </div>`
          : '';

        /** 收到的跨人融合请求（0.45.0）：谁发的、合什么、还剩几秒 */
        const incoming = (g.fuseReq || []).filter((r) => r.state === 'pending' && r.to === g.viewPid);
        const incomingHtml = incoming.length
          ? incoming.map((r) => {
              const left = Math.max(0, Math.ceil(r.until - g.time));
              const theirTower = g.towers.find((x) => x.id === r.theirId);
              const initiatorTower = g.towers.find((x) => x.id === r.myId);
              const theirType = theirTower?.type;
              const same = r.mode === 'same' || !r.recipe;
              const recvVariant = !same && g.recipeVariantPreview
                ? g.recipeVariantPreview(r.recipe, initiatorTower, theirTower)
                : null;
              const lostVariant = theirTower?.recipeVariant ? ' <b>同意后你那座塔的配方变种会消失。</b>' : '';
              const branchHint = same
                ? (theirTower?.branch && TOWER_BRANCHES[theirTower.type] && !theirTower.crafted ? ' <b>同意后你那座塔的专精会消失。</b>' : '')
                : (recvVariant
                  ? ` 将形成配方变种「${recvVariant.name}」；拆解可还原双方原专精。`
                  : ' 未形成变种（需双方 P≥3 且已选专精）→ 经典配方塔；拆解可还原双方原专精。');
              return `<div class="fuse-box ${same ? '' : 'recipe'}">
                <div class="fuse-head">收到融合请求 <em>${left} 秒后自动拒绝</em></div>
                <p class="hint">${
                  same
                    ? `队友想用他的${TOWERS[theirType]?.name || '塔'} + 你的${TOWERS[theirType]?.name || '塔'}做<b>同类融合</b>（结果 Lv${(theirTower?.level || 1) + 1}、归发起者）。`
                    : `队友想用他的塔 + 你的${TOWERS[theirType]?.name || '塔'}融成「${TOWERS[r.recipe]?.name || r.recipe}」。`
                }${same ? branchHint + lostVariant : branchHint}同意的话你那座塔会消失，你拿 70% 金币 + 本局商店 9 折；
          结果塔会<b>同时吃你们两人的塔卡加成</b>。</p>
                <div class="fuse-list">
                  <button class="btn primary" data-act="respondFuse" data-arg="${r.id}" data-arg2="1">同意</button>
                  <button class="btn" data-act="respondFuse" data-arg="${r.id}" data-arg2="0">拒绝</button>
                </div>
              </div>`;
            }).join('')
          : '';
        this.el.context.innerHTML = `
          <div class="ctx-head">
            <span class="ico">${towerIcon(tower.type, 32, tower.level)}</span>
            <h3>${def.name}${rv ? ` · ${rv.name}` : ''} <em>Lv${tower.level} / ${MAX_TOWER_LEVEL}${tower.fused ? ` · 融合 ${tower.fused} 层` : ''}${mine ? '' : ' · 队友的'}</em></h3>
          </div>
          <div class="stat-rows">
            ${rows.map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join('')}
            <div><span>特性</span><b>${def.desc}</b></div>
            ${tower.crossFrom != null ? `<div><span>协锻</span><b>与 ${g.players[tower.crossFrom]?.name || `P${tower.crossFrom + 1}`} 共享塔卡加成</b></div>` : ''}
            ${tier >= 3 && !branchable && TOWER_LV3[tower.type] ? `<div><span>3 级质变</span><b>${TOWER_LV3[tower.type].desc}</b></div>` : ''}
            ${rv ? `<div><span>配方变种</span><b>${rv.name} · ${rv.desc}</b></div>` : ''}
            ${branchable && branchCfg ? `<div><span>专精</span><b>${branchCfg.name}${tier >= FUSE_TIER.lv3 ? '' : '（P<3 暂未激活）'} · ${branchCfg.desc}</b></div>` : ''}
            ${branchable && !branchCfg && tier >= FUSE_TIER.lv3 ? '<div><span>专精</span><b>未选（二选一；选定后本局锁定）</b></div>' : ''}
            ${perks.p5 ? `<div><span>超阶（P5）</span><b>${perks.p5.desc}</b></div>` : ''}
            ${perks.p6 ? `<div><span>终极（P6）</span><b>${perks.p6.desc}</b></div>` : ''}
            ${tower.fused ? `<div><span>有效阶位</span><b>P${tier}（等级 ${tower.level} + 融合 ${tower.fused}）</b></div>` : ''}
            ${tower.level >= MAX_TOWER_LEVEL ? '<div><span>等级</span><b>金币升级已到顶（再往上只能融合）</b></div>' : ''}
          </div>
          ${branchHtml}
          <div class="ctx-foot">
            ${up !== null
              ? `<button class="btn primary" data-act="upgrade" data-arg="${tower.id}" ${!mine || !g.canBuild || g.gold < up ? 'disabled' : ''}>升级到 Lv${tower.level + 1}（${up} 金币）</button>`
              : '<button class="btn" disabled>已满级</button>'}
            <button class="btn danger" data-act="sell" data-arg="${tower.id}" ${!mine || !g.canBuild ? 'disabled' : ''}>出售（返还 ${g.sellValue(tower)} 金币）</button>
          </div>
          ${fuseHtml}
          ${dismantleHtml}
          ${crossFuseHtml}
          ${incomingHtml}
          ${canMove ? '<p class="hint" style="margin-top:6px">「建筑师」：点任意空塔位把这座塔挪过去（每回合一次）</p>' : ''}
        `;
      } else if (slot >= 0) {
        const cap = g.mods.build.slotCap;
        const full = myTowers >= cap;
        // 塔卡会把造价压下来（0.21.0 的「工程折扣」），压了就明说一句，否则玩家只会觉得「价格怎么变了」
        const costMul = g.mods.build.costMul;
        const rockCost = g.isRock(slot) ? g.excavateCost(slot) : null;
        if (rockCost !== null) {
          // 岩壁（0.34.0 矿坑规则）：这里不是「不能建」，而是「先花钱买下来」
          const left = g.rocksLeft;
          this.el.context.innerHTML = `
            <h3>岩壁 <em>塔位 ${slot + 1}</em></h3>
            <p class="hint" style="margin-bottom:8px">
              这张图是矿坑：开局只给 6 个塔位，剩下的要花金币开凿。
              现在还有 <b>${left}</b> 处岩壁，越晚挖越贵。
            </p>
            <div class="ctx-foot">
              <button class="btn primary" data-act="excavate" data-arg="${slot}" ${!g.canBuild || g.gold < rockCost ? 'disabled' : ''}>开凿（${rockCost} 金币）</button>
            </div>
          `;
        } else {
        this.el.context.innerHTML = `
          <h3>建塔 <em>塔位 ${slot + 1}</em></h3>
          ${full ? `<p class="hint" style="margin-bottom:6px">塔位已达上限（${cap}）。「扩建」卡可提高上限。</p>` : ''}
          ${costMul < 0.999 ? `<p class="hint" style="margin-bottom:6px">工程折扣：建塔与升级费用 ×${costMul.toFixed(2)}</p>` : ''}
          <div class="build-list">
            ${g.unlockedTowers(g.viewPid).map((type, i) => {
              const def = TOWERS[type];
              const cost = g.buildCost(type);
              const dis = !g.canBuild || full || g.gold < cost;
              return `
                <button class="btn build-item" data-act="build" data-arg="${type}" ${dis ? 'disabled' : ''}>
                  <span class="ico">${towerIcon(type, 30, 1)}</span>
                  <span class="info">${def.name}<small>${def.desc}</small></span>
                  <span class="cost">${cost}</span>
                  <span class="key">${i + 1}</span>
                </button>`;
            }).join('')}
          </div>
        `;
        }
      }
      // 什么都没选中：弹窗整个收掉
      const show = !!tower || slot >= 0;
      this.el.context.classList.toggle('hidden', !show);
      this.needMeasure.ctx = true;
      this.placed.ctx = '';
    });
  }

  // ───────────────────────── 商店（阶段四） ─────────────────────────

  /**
   * 商店面板：货架是全队共享的，所以显示的是「这一波还剩什么」。
   * 价格按**当前视角玩家**算（打折卡只影响自己），按钮的禁用理由与
   * Game.buyShopItem 的校验顺序一一对应，避免「能点但点了报错」。
   */
  renderShop(g) {
    const items = g.shop?.items || [];
    const mine = g.me;
    const sig = [
      g.phase, g.wave, g.gold,
      items.map((o) => `${o.id}:${o.stock}`).join(','),
      JSON.stringify(mine.shopBought || {}),
      g.mods.shop.priceMul, g.mods.shop.premium, g.mods.shop.slots,
      this.spectator,
    ].join('|');

    this.put('shop', sig, () => {
      // 抽屉标签上的角标：还剩几件能买；备战阶段给标签一个高亮，提示「现在能买」
      const left = items.filter((o) => o.stock > 0).length;
      this.el.shopBadge.textContent = left > 0 ? String(left) : '';
      this.el.drawerShop.classList.toggle('hot', g.phase === 'prep' && left > 0);

      // 只有备战阶段才有购买意义。战斗 / 结算时只留一句说明。
      if (g.phase !== 'prep') {
        this.el.shop.innerHTML = `
          <button class="drawer-close" data-act="drawer" data-arg="shop" title="关闭商店" aria-label="关闭">×</button>
          <h3>商店 <em>已收起</em></h3>
          <p class="hint">备战阶段开放 · 每波刷新</p>
        `;
        return;
      }
      const canBuy = !this.spectator;
      const rows = items
        .map((o, i) => {
          const it = SHOP_ITEMS[o.id];
          if (!it) return '';
          const price = g.shopPrice(it, g.viewPid);
          const sold = o.stock <= 0;
          const bought = mine.shopBought?.[it.id] || 0;
          const limited = it.runLimit > 0 && bought >= it.runLimit;
          const poor = g.gold < price;
          const dis = !canBuy || sold || limited || poor;
          // 可重复购买的商品会通胀（0.19.0），所以状态里写明这是第几张
          const nth = it.runLimit === 0 ? `第 ${bought + 1} 张` : '';
          const state = sold ? '售罄' : limited ? `本局 ${bought}/${it.runLimit}` : poor ? '金币不足' : nth;
          return `
            <button class="btn build-item shop-item" data-act="buy" data-arg="${i}" data-item="${it.id}" ${dis ? 'disabled' : ''}>
              <span class="ico">${svgMarkup(SPRITES[it.icon], { size: 32, palette: { main: it.color } })}</span>
              <span class="info"><span class="nm">${it.name}</span><small>${it.desc}</small></span>
              <span class="cost ${sold || limited ? 'off' : ''}">${sold ? '—' : price}${
                state ? `<b class="shop-state">${state}</b>` : ''
              }</span>
            </button>`;
        })
        .join('');

      const notes = [];
      if (g.mods.shop.priceMul < 1) notes.push(`打折卡 −${Math.round((1 - g.mods.shop.priceMul) * 100)}%`);
      if (g.mods.shop.premium) notes.push('黑市已开');
      const head = notes.length ? notes.join(' · ') : '备战阶段可买 · 每波刷新';
      this.el.shop.innerHTML = `
        <button class="drawer-close" data-act="drawer" data-arg="shop" title="关闭商店" aria-label="关闭">×</button>
        <h3>商店 <em>${notes.length ? notes.join(' · ') : head}</em></h3>
        ${rows ? `<div class="build-list">${rows}</div>` : '<p class="hint">这波货架空了，下波刷新。</p>'}
        <p class="hint shop-foot">金币是共享池，买到的强化归购买者。花掉的钱就吃不到利息——现在买还是留着生息，是商店的核心取舍。${
          items.some((o) => SHOP_ITEMS[o.id]?.runLimit === 0)
            ? `<br>秘卷与符文可以不限次数购买，但同一件每买一次价格 +${Math.round(SHOP.rampPerBuy * 100)}%。`
            : ''
        }</p>
      `;
    });
  }

  // ───────────────────────── 英雄选择 ─────────────────────────

  /**
   * 三个英雄选项按钮（开始界面与联机房间共用同一份渲染）。
   * 图标与画布上是同一份 SVG 路径数据，袍色 / 甲色用玩家配色。
   */
  heroButtons(current, act, color) {
    return HERO_ORDER.map((id) => {
      const def = HEROES[id];
      const sprite = SPRITES[id === 'pyro' ? 'hero' : `hero_${id}`] || SPRITES.hero;
      return `
        <button class="hero-pick ${id === current ? 'on' : ''}" data-act="${act}" data-arg="${id}" title="${def.blurb}">
          <span class="ico">${svgMarkup(sprite, { size: 40, palette: { main: color } })}</span>
          <b>${def.name}</b>
          <small>${def.role}</small>
        </button>`;
    }).join('');
  }

  /** 开始界面的英雄选择器 */
  renderHeroPick(current) {
    if (!this.el.heroPick) return;
    this.el.heroPick.innerHTML = this.heroButtons(current, 'pick-hero', PLAYER_COLORS[0]);
  }

  /** 联机房间里的英雄选择器（开局前可改） */
  renderRoomHeroPick(current, color) {
    if (!this.el.roomHero) return;
    this.el.roomHero.innerHTML = `
      <h3>你的英雄 <em>开局前可改</em></h3>
      <div class="hero-picks">${this.heroButtons(current, 'pick-room-hero', color)}</div>`;
  }

  // ───────────────────────── 模式选择（0.16.0） ─────────────────────────

  /**
   * 标准局 / 无尽。比地图更「上层」的决定，所以放在英雄选择下面、地图上面。
   * 只列 `MODE_ORDER`（= `MODES` 里 enabled 的那些），Plus 还没做就不会出现。
   */
  renderModePick(current) {
    if (!this.el.modePick) return;
    this.el.modePick.innerHTML = MODE_ORDER.map((id) => {
      const m = MODES[id];
      return `
        <button class="mode-pick ${id === current ? 'on' : ''}" data-act="pick-mode" data-arg="${id}" title="${m.blurb || ''}">
          <b>${m.name}</b>
          <small>${m.blurb || ''}</small>
        </button>`;
    }).join('');
  }

  // ───────────────────────── 地图选择（0.13.0） ─────────────────────────

  /**
   * 开始界面的地图选择器。缩略图按地图定义现画（见 mapThumb），
   * 下面一行是「路径长度 · 塔位数」，一眼就能看出这张图是长路还是短促。
   *
   * @param {string} current 当前选中的地图
   * @param {string} [mode] 当前模式；`plus` 的地图由模式决定（固定双路），所以只显示一句说明
   */
  renderMapPick(current, mode = 'standard') {
    if (!this.el.mapPick) return;
    if (MODES[mode]?.lanes > 1) {
      const lanes = MODES[mode].lanes;
      this.el.mapPick.innerHTML = `<p class="hint">${MODES[mode].name} 固定用 <b>${lanes} 路地图</b>（每路都是标准局几何），不用选图。</p>`;
      return;
    }
    this.el.mapPick.innerHTML = MAP_ORDER.map((id) => {
      const def = MAP_DEFS[id];
      const diff = MAP_DIFF[def.diff] || MAP_DIFF.normal;
      const map = createMap(id);
      const lane = map.lanes[0];
      const meta = map.lanes.length > 1
        ? `${map.lanes.length} 路 · ${map.slots.length} 塔位`
        : `路径 ${Math.round(lane.pathLen)} · ${map.slots.length} 塔位`;
      // 地图规则（0.34.0）：卡片上必须写清「这张图和别的图不一样在哪」，
      // 否则玩家只会觉得莫名其妙被削弱（§10.6 的硬要求）
      const rules = (def.rules || []).map((r) => MAP_RULES[r]).filter(Boolean);
      const ruleLine = rules.length
        ? `<small class="map-rule" title="${rules.map((r) => r.desc).join(' / ')}">规则 · ${rules.map((r) => r.name).join(' + ')}</small>`
        : '';
      return `
        <button class="map-pick ${id === current ? 'on' : ''}" data-act="pick-map" data-arg="${id}" title="${def.blurb || ''}">
          ${mapThumb(def)}
          <span class="map-name">${def.name}<i style="color:${diff.color}">${diff.name}</i></span>
          <small>${meta}</small>
          ${ruleLine}
        </button>`;
    }).join('');
  }

  // ───────────────────────── 已拥有卡牌 ─────────────────────────

  renderOwned(g) {
    const ids = Object.keys(g.owned);
    /** 0.46.0：遗物 / 重铸也会改这块，所以要进签名 */
    const relicsSig = (g.relics || []).join(',') + `|${g.reforges || 0}`;
    const sig =
      ids.map((id) => `${id}:${g.owned[id]}`).join(',') +
      `|${g.rerolls}|${JSON.stringify(g.tagCount)}|${JSON.stringify(g.synergyTier)}|${relicsSig}`;
    this.put('owned', sig, () => {
      const chips = ids
        .map((id) => {
          const c = CARD_BY_ID[id];
          const n = g.owned[id];
          return `<span class="chip ${c.rarity}" title="${c.desc}">${c.name}${n > 1 ? ` ×${n}` : ''}</span>`;
        })
        .join('');

      const syn = SYNERGIES.map((s) => {
        const n = g.tagCount[s.tag] || 0;
        const tier = g.synergyTier[s.tag] || 0;
        const next = s.tiers.find((t) => t.need > n);
        const tag = TAGS[s.tag];
        const active = tier > 0 ? s.tiers[tier - 1].desc : '';
        const nextTxt = next ? `还差 ${next.need - n} 张 → ${next.desc}` : '已满档';
        return `
          <div class="syn ${tier > 0 ? 'on' : ''}">
            <span class="syn-head">
              <i style="background:${tag.color}"></i>${tag.name}
              <b>${n}${next ? ` / ${next.need}` : ''}</b>
            </span>
            <span class="syn-desc">${active ? `<em>✓ ${active}</em>` : ''}${active && next ? '<br>' : ''}${nextTxt}</span>
          </div>`;
      }).join('');

      this.el.ownedBadge.textContent = ids.length > 0 ? String(ids.length) : '';
      /**
       * 遗物（0.46.0 · §6.7）：**规则级**改动，写在这里而不是卡牌区 ——
       * 玩家要能一眼看到「这局我的规则被改成了什么样」。
       */
      const relics = (g.relics || []).map((id) => {
        const r = RELICS[id];
        if (!r) return '';
        return `<div class="relic"><b>${r.name}</b><span>${r.rule}</span><em>代价：${r.cost}</em></div>`;
      }).join('');
      /** 重铸（0.46.0 · §6.8）：找出两组同稀有度的卡，给一个自动挑选的按钮 */
      const byRarity = {};
      for (const id of ids) {
        const c = CARD_BY_ID[id];
        if (!c || c.dir === 'forge') continue;
        (byRarity[c.rarity] = byRarity[c.rarity] || []).push(id);
      }
      const pairs = Object.entries(byRarity).filter(([r, list]) => list.length >= 2 && r !== 'legend');
      const reforgeBtn = pairs.length
        ? `<button class="btn" data-act="reforge" data-arg="${pairs[0][1][0]}" data-arg2="${pairs[0][1][1]}"
             ${g.rerolls <= 0 || (g.reforges || 0) >= 3 ? 'disabled' : ''}>重铸（${pairs[0][0]} → 高一级）</button>`
        : '';

      this.el.owned.innerHTML = `
        <button class="drawer-close" data-act="drawer" data-arg="owned" title="关闭强化" aria-label="关闭">×</button>
        <h3>已获得强化 <em>${ids.length} 种 · 重随 ${g.rerolls} 次</em></h3>
        ${ids.length ? `<div class="owned-list">${chips}</div>` : '<p class="hint">每波结束后三选一抽卡</p>'}
        ${reforgeBtn ? `<div class="reforge-row">${reforgeBtn}<small>两张同稀有度 → 一张高一级（消耗 1 次重随，每局 3 次）</small></div>` : ''}
        ${relics ? `<h3 style="margin-top:10px">遗物 <em>规则改写 · 全队共享</em></h3><div class="relic-list">${relics}</div>` : ''}
        <h3 style="margin-top:10px">协同羁绊 <em>不同卡牌各算 1 张</em></h3>
        <div class="syn-list">${syn}</div>
      `;
    });
  }

  // ───────────────────────── 波次预告 ─────────────────────────

  renderWave(g) {
    const me = g.me;
    /**
     * 0.49.1：遗物三选一与 Boss 掉落也要进签名 —— 战斗中 phaseTimer 不走，
     * 签名不变就不会重绘，掉落提示与遗物选择会一直不出现（要等下一阶段）。
     */
    const sig = `${g.mapId}|${g.wave}|${g.phase}|${me.ready}|${Math.ceil(g.phaseTimer)}|${this.spectator}|${
      (g.pendingRelic || []).join(',')
    }|${JSON.stringify(g.lastLoot || null)}`;
    this.put('wave', sig, () => {
      // 备战：看本波。战斗 / 结算 / 选卡：看下一波，方便提前调整塔阵。
      const upcoming = g.phase !== 'prep';
      // 无尽模式没有 waveMax（= 0），下一波就是 wave + 1，不要夹到 0
      const showWave = upcoming ? (g.waveMax > 0 ? Math.min(g.waveMax, g.wave + 1) : g.wave + 1) : g.wave;
      const groups = g.waveGroups(showWave);
      const traits = g.waveTraits(showWave);
      const counts = {};
      for (const grp of groups) counts[grp.type] = (counts[grp.type] || 0) + grp.count;
      const tags = Object.entries(counts)
        .map(([type, n]) => {
          const def = MONSTERS[type];
          const base = Object.keys(TRAIT_NOTE)
            .filter((k) => def[k])
            .map((k) => TRAIT_NOTE[k])
            .join('·');
          const extra = (traits[type] || []).map((id) => TRAITS[id].name).join('·');
          const all = [base, extra].filter(Boolean).join('·');
          const icon = svgMarkup(SPRITES[`m_${type}`], { size: 22, palette: { main: def.color } });
          return `<span class="tag ${def.elite || def.boss ? 'warn' : ''}">${icon}${def.name} ×${n}${all ? `（${all}）` : ''}</span>`;
        })
        .join('');
      const label = upcoming ? '下一波预告' : '本波敌人';
      /**
       * 本波考题（0.38.0 · §7.6）：预告窗**必须写「这一波考什么」** ——
       * 随机化之后如果只给怪的数量，玩家就没法提前调整塔阵，随机就变成了「背锅」。
       */
      const exam = g.examFor ? g.examFor(showWave) : null;
      const examLine = exam
        ? `<p class="wave-exam"><b>${exam.name}</b> ${exam.tip}</p>`
        : '';
      /**
       * 本图规则（0.34.0）：写在这里，因为「这一波该怎么打」是玩家每波都要看的地方。
       * 标准局没有规则 → 这段整个不出现（不占高度）。
       * 矿坑的说明要**按这张图实际的岩壁数**算：规则表里写的是「每路 4 个」的默认值，
       * 蛇径只有 8 个塔位 → 只有 2 处岩壁，直接把规则表的文案贴上去会骗人。
       */
      const rules = (g.map.rules || []).map((r) => MAP_RULES[r]).filter(Boolean);
      const ruleText = (r) => {
        if (r.id === 'mine') {
          const rocks = g.map.slots.filter((s) => s.rock).length;
          return `初始 ${g.map.slots.length - rocks} 个塔位，另有 ${rocks} 处岩壁要花金币开凿`;
        }
        return r.desc;
      };
      const ruleLine = rules.length
        ? `<p class="wave-rule">${rules.map((r) => `<b>${r.name}</b> ${ruleText(r)}`).join('；')}</p>`
        : '';
      // 开战按钮属于「这一波」，所以就放在这块预告里，而不是另找地方。
      // 文案拆成两段（0.28.0）：紧凑档上面板只有 ~150px 宽，整句会折在「（空格）」中间。
      const canReady = g.phase === 'prep' && !me.ready && !this.spectator;
      const readyText = me.ready
        ? '已就绪，等待队友…'
        : `<span class="wf-main">开始这一波</span><span class="wf-meta">空格 · ${Math.ceil(g.phaseTimer)}s</span>`;
      const readyBtn = g.phase === 'prep' && !this.spectator
        ? `<button class="btn primary block wave-foot" data-act="ready" ${canReady ? '' : 'disabled'}>
             ${readyText}
           </button>`
        : '';
      /**
       * 两幕结构（0.41.0）：第二幕的波次标出来，第 11 波额外提一句「幕间整备给了什么」——
       * 玩家在那一刻一次拿到三样东西（塔位 / 英雄上限 / 融合核心），不说清就只会觉得「界面变了」。
       */
      const act = actOf(showWave);
      const actTag = act.id === 2 ? ' · 第二幕' : '';
      const actLine = showWave === act.from && act.id === 2
        ? `<p class="wave-act"><b>幕间整备</b> 塔位上限 +2 · 英雄等级上限 +5 · 融合核心 ×1 · 遗物三选一</p>`
        : '';
      /**
       * 遗物匣（0.46.0 · §6.7）：拿到遗物的那一刻必须让玩家自己挑 —— 规则改写是不可逆的，
       * 替玩家选等于替玩家决定这局怎么玩。
       */
      const pending = g.pendingRelic || [];
      const relicLine = pending.length
        ? `<div class="relic-pick"><b>遗物：三选一</b>${pending
            .map((id) => {
              const r = RELICS[id];
              return r
                ? `<button class="btn" data-act="pickRelic" data-arg="${id}"><b>${r.name}</b><small>${r.rule}（代价：${r.cost}）</small></button>`
                : '';
            })
            .join('')}</div>`
        : '';
      /** Boss 掉落（0.48.0 · §7.5）：最近一次掉落的明细 —— 玩家要看见「打 Boss 是赚的」 */
      const loot = g.lastLoot;
      const lootLine = loot
        ? `<p class="wave-loot"><b>Boss 掉落</b> 金币 +${loot.gold + (loot.converted || 0)}${
            loot.cores ? ` · 融合核心 ×${loot.cores}` : ''
          }${(loot.cards || []).length ? ` · ${CARD_BY_ID[loot.cards[0]]?.name || '传说卡'}` : ''}${
            loot.relic ? ' · 遗物三选一' : ''
          }</p>`
        : '';
      this.el.waveInfo.innerHTML = `
        <h3>${label} <em>第 ${showWave} 波${actTag}</em></h3>
        <div class="wave-body">
          <div class="wave-tags">${tags}</div>
          ${lootLine}
          ${relicLine}
          ${actLine}
          ${examLine}
          ${ruleLine}
        </div>
        ${readyBtn}
      `;
    });
  }

  // ───────────────────────── 浮层 ─────────────────────────

  /** 选这张卡刚好能凑齐哪一档羁绊（差 1 张时提示） */
  synergyHint(g, card) {
    const out = [];
    for (const t of card.tags) {
      const syn = SYNERGIES.find((s) => s.tag === t);
      if (!syn) continue;
      const n = g.tagCount[t] || 0;
      const next = syn.tiers.find((x) => x.need > n);
      if (next && next.need === n + 1) out.push(`凑齐「${TAGS[t].name}」：${next.desc}`);
    }
    return out;
  }

  renderOverlays(g) {
    // 选卡（观战者不弹）
    const me = g.me;
    const drafting = g.phase === 'draft' && !!me.draft && !this.spectator;
    const mates = g.players.filter((p) => p.id !== g.viewPid && p.online && !p.draftDone);
    const waitSig = g.playerCount > 1
      ? `${Math.ceil(g.phaseTimer)}|${g.players.filter((p) => p.draftDone).length}|${mates.map((p) => p.id).join(',')}`
      : '';
    this.put(
      'draft',
      drafting
        ? `D|${me.draft.join(',')}|${me.rerolls}|${me.pendingDrafts}|${me.locked}|${JSON.stringify(me.owned)}|${JSON.stringify(me.tagCount)}|${waitSig}`
        : 'D|',
      () => {
        this.el.ovDraft.classList.toggle('hidden', !drafting);
        if (!drafting) return;
        const bonus = me.pendingDrafts > 0;
        this.el.draftTitle.textContent = bonus ? '精英宝箱 · 额外选择一张强化' : `第 ${g.wave} 波完成 · 选择一张强化`;
        if (g.playerCount > 1) {
          const done = g.players.filter((p) => p.draftDone).length;
          this.el.draftWait.textContent =
            `全员选完才进下一波：${done} / ${g.playerCount} 已选 · ${Math.ceil(g.phaseTimer)} 秒后自动选择`;
        } else {
          this.el.draftWait.textContent = '';
        }
        this.el.draftCards.innerHTML = me.draft
          .map((id) => {
            const c = CARD_BY_ID[id];
            const r = RARITY[c.rarity];
            const n = me.owned[id] || 0;
            const locked = me.locked === id;
            const tagChips = c.tags.length
              ? `<span class="pick-tags">${c.tags
                  .map((t) => `<i style="background:${TAGS[t].color}"></i>${TAGS[t].name}`)
                  .join('')}</span>`
              : '';
            const hints = this.synergyHint(g, c)
              .map((h) => `<span class="pick-syn">${h}</span>`)
              .join('');
            // 赠卡：送给还没选完的队友（会消耗自己这一轮的选卡机会）
            const gifts = mates.length
              ? `<span class="gift-row">${mates
                  .map((p) => `<button class="btn gift-btn" data-act="gift" data-arg="${id}" data-to="${p.id}">送给 ${p.name}</button>`)
                  .join('')}</span>`
              : '';
            return `
              <div class="pick-wrap">
                <button class="pick ${c.rarity}" data-act="pick" data-arg="${id}">
                  <span class="dir"><span>${DIR_NAME[c.dir]}</span><span class="rar-${c.rarity}">${r.name}</span></span>
                  <span class="nm">${c.name}</span>
                  <span class="ds">${c.desc}</span>
                  ${tagChips}
                  ${hints}
                  <span class="stack">${c.max > 1 ? `已有 ${n} / ${c.max} 层` : '唯一'}</span>
                </button>
                <button class="btn lock-btn ${locked ? 'on' : ''}" data-act="lock" data-arg="${id}">
                  ${locked ? '已锁定 · 点击取消' : '锁定到下次选卡'}
                </button>
                ${gifts}
              </div>`;
          })
          .join('');
        this.el.btnReroll.textContent = `重随（剩 ${me.rerolls} 次）`;
        this.el.btnReroll.disabled = me.rerolls <= 0;
        this.el.btnSkip.textContent = `跳过，换 ${g.econ.skipDraftGold} 金币`;
      },
    );

    // 终局
    const ended = g.phase === 'victory' || g.phase === 'defeat';
    const dust = this.runDust;
    this.put(
      'end',
      ended
        ? `E|${g.phase}|${g.wave}|${g.stats.kills}|${g.playerCount}|${dust ? dust.gain : ''}|${this.online ? 1 : 0}`
        : 'E|',
      () => {
        this.el.ovEnd.classList.toggle('hidden', !ended);
        if (!ended) return;
        const win = g.phase === 'victory';
        const endless = !(g.waveMax > 0);
        // 出路必须两条（0.27.0）：再来一局（同配置换种子）/ 回主菜单（换英雄、地图、模式）。
        // 联机没有「主菜单」这一层 —— 离开房间就是回大厅。
        this.el.btnToMenu.classList.toggle('hidden', this.online);
        this.el.btnEndLeave.classList.toggle('hidden', !this.online);
        this.el.endNote.textContent = this.online
          ? '「再来一局」沿用这套英雄 / 地图，由房主发起；想换阵容就离开房间。'
          : '「再来一局」沿用这套英雄 / 地图 / 模式，只换随机种子。';
        this.el.endTitle.textContent = win ? '守住了' : '基地失守';
        // 无尽模式没有「通关」，只有「撑到第几波」（0.16.0）
        this.el.endSub.textContent = win
          ? `${g.waveMax} 波全部击退`
          : endless
            ? `无尽模式 · 撑到了第 ${g.wave} 波`
            : `倒在了第 ${g.wave} 波`;
        const s = g.stats;
        this.el.endStats.innerHTML = `
        <div><span>击杀</span><b>${s.kills}</b></div>
        <div><span>漏怪</span><b>${s.leaks}</b></div>
        <div><span>无伤波次</span><b>${endless ? s.noLeakWaves : `${s.noLeakWaves} / ${g.waveMax}`}</b></div>
        <div><span>累计金币</span><b>${s.goldEarned}</b></div>
        <div><span>获得强化</span><b>${s.cardsPicked} 张</b></div>
        <div><span>造成伤害</span><b>${Math.round(s.damage)}</b></div>
        ${dust ? `<div><span>本局星尘</span><b class="dust-gain">+${dust.gain}（总 ${dust.total}）</b></div>` : ''}
      `;
        // 联机：按贡献分星尘（设计文档 §8.2「贡献记账」）
        this.el.endContrib.innerHTML = g.playerCount > 1
          ? `<h3>贡献占比 <em>星尘按此分配</em></h3>
           <div class="contrib-list">
             ${g.contribution()
               .map((r) => `
                 <div class="contrib-row">
                   <i style="background:${PLAYER_COLORS[r.pid % PLAYER_COLORS.length]}"></i>
                   <span class="nm">${r.name}</span>
                   <span class="bar"><i style="width:${(r.share * 100).toFixed(1)}%;background:${PLAYER_COLORS[r.pid % PLAYER_COLORS.length]}"></i></span>
                   <b>${(r.share * 100).toFixed(1)}%</b>
                   <span class="det">伤害 ${Math.round(r.damage)} · 击杀 ${r.kills} · 花费 ${r.goldSpent} · 漏怪 ${r.leaks}</span>
                 </div>`)
               .join('')}
           </div>`
        : '';
    });
  }

  /** 顶部结算提示 */
  showSettle(s) {
    const parts = [`第 ${s.wave} 波完成`];
    parts.push(`<span class="plus">波次奖励 +${s.waveReward}</span>`);
    if (s.interest > 0) parts.push(`<span class="plus">利息 +${s.interest}</span>`);
    if (s.supportGold > 0) parts.push(`<span class="plus">辅助塔 +${s.supportGold}</span>`);
    if (s.flawless > 0) parts.push(`<span class="ok">无伤 +${s.flawless}</span>`);
    if (s.snowball > 0) parts.push(`<span class="ok">滚雪球 利息率 +${Math.round(s.snowball * 100)}%</span>`);
    if (s.bonusDraft) parts.push('<span class="ok">完美主义 额外选卡 +1</span>');
    this.el.toast.innerHTML = parts.join('　');
    this.el.toast.classList.remove('hidden');
    this.toastTimer = 110;
  }

  showNotice(text) {
    this.el.toast.innerHTML = text;
    this.el.toast.classList.remove('hidden');
    this.toastTimer = 90;
  }

  hideStart() {
    this.el.ovStart.classList.add('hidden');
  }

  /**
   * 回到主菜单（0.27.0）：关掉所有浮层、把地图换成当前所选模式的菜单背景。
   *
   * 终局浮层不能只给「再来一局」—— 想换英雄 / 地图 / 模式时，唯一的出路不该是刷新页面。
   */
  showStart() {
    this.el.ovEnd.classList.add('hidden');
    this.el.ovDraft.classList.add('hidden');
    this.el.ovLobby.classList.add('hidden');
    this.el.ovMeta.classList.add('hidden');
    this.el.ovStart.classList.remove('hidden');
    this.runDust = null;
    this.sig = {};
  }

  // ───────────────────────── 局外成长（星尘 / 永久解锁） ─────────────────────────

  /** 开始界面上的星尘数 */
  setDust(n) {
    this.el.startDust.textContent = `星尘 ${n}`;
  }

  showMeta() {
    this.el.ovMeta.classList.remove('hidden');
  }

  hideMeta() {
    this.el.ovMeta.classList.add('hidden');
  }

  /**
   * 渲染成长面板。profile 由 main.js 持有，hud 只读；
   * 价格与「还剩几级」都从 META / nextPrice 来，不在界面层算钱。
   */
  renderMeta(profile) {
    const dust = profile.stardust;
    this.el.metaDust.textContent = `星尘 ${dust}`;
    this.el.metaList.innerHTML = META_ORDER.map((id) => {
      const def = META.unlocks[id];
      const lv = profile.unlocks[id] || 0;
      const price = nextPrice(profile, id);
      const maxed = price === null;
      const canBuy = !maxed && dust >= price;
      return `
        <div class="meta-row ${lv > 0 ? 'done' : ''}">
          <span class="info">
            <b>${def.name}</b>
            <small>${def.desc}</small>
          </span>
          <span class="lv">
            <b>${def.fmt(lv)}</b>
            <span>${lv} / ${def.prices.length} 级</span>
          </span>
          <button class="btn ${canBuy ? 'primary' : ''}" data-act="unlock" data-arg="${id}" ${
            canBuy ? '' : 'disabled'
          }>${maxed ? '已满级' : `${price} 星尘`}</button>
        </div>`;
    }).join('');
  }

  // ───────────────────────── 联机大厅 ─────────────────────────

  showLobby() {
    this.el.ovStart.classList.add('hidden');
    this.el.ovLobby.classList.remove('hidden');
  }

  hideLobby() {
    this.el.ovLobby.classList.add('hidden');
  }

  /** view: 'join'（还没进房间）| 'room'（已经在房间里） */
  setLobbyView(view) {
    $('lobby-join').classList.toggle('hidden', view !== 'join');
    $('lobby-room-view').classList.toggle('hidden', view !== 'room');
  }

  setLobbyMsg(text) {
    $('lobby-msg').textContent = text || '';
  }

  setRoomMsg(text) {
    $('room-msg').textContent = text || '';
  }

  renderRoomList(rooms) {
    const el = $('lobby-rooms');
    if (!rooms.length) {
      el.innerHTML = '<p class="hint">还没有房间。点「创建房间」开一个。</p>';
      return;
    }
    el.innerHTML = rooms
      .map(
        (r) => `
        <div class="room-item">
          <b>${r.id}</b>
          <span>${r.players} 人${r.started ? ' · 对局中' : ''}</span>
          ${r.started
            ? `<button class="btn" data-room="${r.id}" data-spectate="1">观战</button>`
            : `<button class="btn" data-room="${r.id}">加入</button>`}
        </div>`,
      )
      .join('');
  }

  renderRoom(lobby, myPid, spectator = false) {
    $('room-code').textContent = lobby.room;
    $('room-seats').innerHTML = lobby.seats
      .map((s) => {
        const color = PLAYER_COLORS[s.pid % PLAYER_COLORS.length];
        const hero = HEROES[s.hero] || HEROES.pyro;
        return `
          <div class="seat">
            <i style="background:${color}"></i>
            <span class="nm">${s.name}${s.pid === myPid ? '（你）' : ''}</span>
            <span class="st ${s.online ? 'ok' : 'off'}">${s.online ? '在线' : '掉线'}</span>
            <span class="lane">${hero.name}</span>
          </div>`;
      })
      .join('');
    // 英雄只能在开局前改：对局中服务端会拒绝
    const mine = lobby.seats.find((s) => s.pid === myPid);
    if (mine && !spectator && !lobby.started) {
      this.renderRoomHeroPick(mine.hero || 'pyro', PLAYER_COLORS[myPid % PLAYER_COLORS.length]);
    } else {
      this.el.roomHero.innerHTML = '';
    }
    this.renderRoomMap(lobby.map || 'standard', lobby.started || spectator);
    $('btn-room-start').disabled = lobby.started || spectator;
  }

  /**
   * 房间选地图（0.31.0）：所有人共用一张图，所以开局前谁都能改。
   * 0.50.1：列表 = 7 张单路图（含 沼泽 / 迷雾 / 传送门 规则图）+ 3 张多路大图（`COOP_MAP_ORDER`）。
   * 规则图在 chip 上标出规则名，避免房主只看图名不知道规则。
   */
  renderRoomMap(current, locked) {
    const box = $('room-map');
    if (!box) return;
    box.innerHTML = `
      <span class="rm-label">地图</span>
      ${COOP_MAP_ORDER.map((id) => {
        const def = resolveMapDef(id);
        const big = id.startsWith('coop');
        const lanes = def ? def.lanes.length : 1;
        const rules = (def?.rules || []).map((r) => MAP_RULES[r]).filter(Boolean);
        const tag = big ? `${lanes} 路` : rules.map((r) => r.name).join('+');
        const title = `${def?.blurb || ''}${rules.length ? ` · 规则：${rules.map((r) => r.name).join(' + ')}` : ''}`;
        return `<button class="map-chip ${id === current ? 'on' : ''} ${big ? 'big' : ''}"
                  data-act="pick-room-map" data-arg="${id}" ${locked ? 'disabled' : ''}
                  title="${title || (big ? `多路大图：${lanes} 条路同时来怪` : '单路图')}">
                  ${def ? def.name : id}${tag ? `<i>${tag}</i>` : ''}
                </button>`;
      }).join('')}`;
  }

  setSpeedLabel(speed) {
    this.el.btnSpeed.textContent = `${speed}×`;
  }

  setPauseLabel(paused) {
    this.el.btnPause.textContent = paused ? '继续' : '暂停';
  }
}
