// DOM 界面层：HUD、英雄面板、建塔 / 塔信息、已拥有卡牌、波次预告、选卡弹窗、结算提示、终局弹窗。
//
// 铁律：所有对游戏的修改都通过构造时传入的 actions 回调完成，本层不直接改 game 状态。
// 面板按「签名」增量重绘：签名没变就不碰 DOM，避免每帧重建导致按钮点击丢失。
//
// 联机（阶段三）：本层读的是客户端的**副本 Game**，所以和单机完全共用；
// 区别只有三处——多了队友面板、选卡时多了「送给队友」按钮、终局多了贡献占比。

import {
  TOWERS,
  TOWER_LV3,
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
} from '../sim/config.js';
import { nextPrice } from '../meta/profile.js';
import { CARD_BY_ID, DIR_NAME, SYNERGIES } from '../sim/cards.js';
import { MAP_DEFS, MAP_ORDER, createMap } from '../sim/map.js';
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

const TRAIT_NOTE = {
  armor: '护甲',
  magicResist: '魔抗',
  flying: '飞行',
  heal: '治疗',
  split: '分裂',
  blast: '自爆',
  regen: '再生',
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

    this.el = {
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
      btnSpeed: $('btn-speed'),
      btnPause: $('btn-pause'),
      btnRestart: $('btn-restart'),
      btnLeave: $('btn-leave'),
      net: $('st-net'),
      netText: $('st-net-text'),
      panel: $('panel'),
      panelTabs: $('panel-tabs'),
      skillDock: $('skill-dock'),
    };

    /**
     * 界面自身的折叠状态（0.14.0）：哪些卡片被收起、当前是哪个标签页。
     * 只记在内存里 —— 它是「这一次玩的时候我想怎么摆」，不是存档数据。
     */
    this.folded = {};
    this.tab = 'hero';
    /** 技能坞里的节点缓存：冷却每帧都在变，只改文本与高度，不重建 DOM（重建会让点击丢失） */
    this.skillNodes = null;

    this.applyTab(this.tab);

    this.bind();
  }

  bind() {
    const a = this.actions;
    $('btn-start').addEventListener('click', () => a.start());
    $('btn-restart').addEventListener('click', () => a.restart());
    $('btn-again').addEventListener('click', () => a.restart());
    $('btn-speed').addEventListener('click', () => a.toggleSpeed());
    $('btn-pause').addEventListener('click', () => a.togglePause());
    $('btn-leave').addEventListener('click', () => a.leaveRoom());
    this.el.btnReroll.addEventListener('click', () => a.reroll());
    this.el.btnSkip.addEventListener('click', () => a.skip());
    $('btn-meta').addEventListener('click', () => a.openMeta());
    $('btn-meta-close').addEventListener('click', () => a.closeMeta());

    // 面板与选卡用事件委托，重绘后按钮依然有效
    const delegate = (root) => {
      root.addEventListener('click', (ev) => {
        // 点卡片标题 = 收起 / 展开这张卡（标题没有 data-act，单独判断）。
        // 用 `.card h3` 而不是 `.card > h3`：英雄卡 / 塔信息卡的标题嵌在 .hero-head 里。
        const head = ev.target.closest('.card h3');
        if (head) {
          // 用 closest('.card') 而不是 parentElement：英雄卡的标题嵌在 .hero-head 里
          this.toggleFold(head.closest('.card'));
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
        else if (act === 'auto-cast') a.toggleAuto();
        else if (act === 'panel-tab') this.applyTab(arg);
        else if (act === 'panel-fold') this.togglePanel();
        else if (act === 'ready') a.ready();
      });
    };
    delegate($('panel'));
    // 只委托技能坞这一个容器：不要委托整个 #stage —— 浮层都在 #stage 里，
    // 那样一次点击会被两个委托各处理一次（「买一级解锁」会变成买两级）。
    delegate(this.el.skillDock);
    delegate(this.el.ovDraft);
    delegate(this.el.metaList);
    delegate(this.el.ovStart);
    delegate($('lobby-room-view'));
  }

  /** 联机 / 单机切换时调整顶部按钮与状态栏 */
  setOnline(isOnline, label = '', spectator = false) {
    this.spectator = spectator;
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

  // ───────────────────────── 折叠 / 标签页（0.14.0） ─────────────────────────

  /** 收起 / 展开一张卡；`collapsed` 类挂在 section 上，重绘 innerHTML 不会丢 */
  toggleFold(section) {
    if (!section) return;
    const id = section.id;
    this.folded[id] = !this.folded[id];
    section.classList.toggle('collapsed', this.folded[id]);
  }

  /** 窄屏切换标签页；宽屏由 CSS 忽略这个属性，六张卡照旧全展开 */
  applyTab(tab) {
    this.tab = tab;
    this.el.panel.dataset.tab = tab;
    this.el.panelTabs.querySelectorAll('.tab').forEach((b) => {
      if (b.dataset.arg) b.classList.toggle('on', b.dataset.arg === tab);
    });
  }

  /** 整块面板收起（窄屏用；宽屏照样能点，只是没什么意义） */
  togglePanel() {
    const folded = this.el.panel.classList.toggle('folded');
    const btn = this.el.panelTabs.querySelector('.tab.fold');
    if (btn) btn.textContent = folded ? '展开' : '收起';
  }

  /** 技能坞显隐：只在真的有对局（且不在看浮层）时出现，由 main.js 每帧对齐 */
  setDock(on) {
    const show = !!on;
    if (this.dockShown === show) return;
    this.dockShown = show;
    this.el.skillDock.classList.toggle('hidden', !show);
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
      const canReady = g.phase === 'prep' && !me.ready && !this.spectator;
      const readyBtn = g.phase === 'prep' && !this.spectator
        ? `<button class="btn primary block" data-act="ready" ${canReady ? '' : 'disabled'}>
             ${me.ready ? '已就绪，等待队友…' : `准备就绪（空格）· ${Math.ceil(g.phaseTimer)}s`}
           </button>`
        : '';
      this.el.team.innerHTML = `
        <h3>队伍 <em>${g.players.filter((p) => p.online).length} / ${g.playerCount} 在线 · 金币共享</em></h3>
        <div class="mate-list">${rows}</div>
        ${readyBtn}
      `;
    });
  }

  // ───────────────────────── 英雄 ─────────────────────────

  renderHero(g) {
    const h = g.hero;
    const maxHp = g.heroMaxHp();
    const def = g.heroDef(g.viewPid);
    const sig = [
      h.level, Math.ceil(h.hp), maxHp, h.dead, Math.ceil(h.reviveTimer),
      g.phase, g.gold, Math.round(g.heroAtk()),
      g.mods.hero.meteor, g.mods.hero.commanderAura, g.mods.hero.summon, h.heroId,
    ].join('|');
    this.put('hero', sig, () => {
      const ratio = maxHp > 0 ? Math.max(0, h.hp / maxHp) : 0;
      const reviveCost = g.reviveCost();
      const sprite = SPRITES[def.id === 'pyro' ? 'hero' : `hero_${def.id}`] || SPRITES.hero;
      // 技能按钮在画布底部的技能坞里（0.14.0），这里只留属性与复活
      const auto = g.players[g.viewPid].autoCast;

      this.el.hero.innerHTML = `
        <div class="hero-head">
          <span class="ico">${svgMarkup(sprite, { size: 48, palette: { main: PLAYER_COLORS[g.viewPid % PLAYER_COLORS.length] } })}</span>
          <h3>英雄 <em>${def.name} · Lv${h.level}</em></h3>
        </div>
        <div class="hpbar ${ratio <= 0.4 ? 'low' : ''}"><i style="width:${(ratio * 100).toFixed(1)}%"></i></div>
        <div class="kv">
          <div><span>生命</span><b>${Math.ceil(h.hp)} / ${maxHp}</b></div>
          <div><span>攻击</span><b>${Math.round(g.heroAtk())}</b></div>
          <div><span>击杀</span><b>${g.me.stats.kills}</b></div>
        </div>
        <p class="hint">技能在画布下方：<b>Q / W</b> ${auto ? '自动施放中' : '手动'}，<b>R</b> 大招永远手动。</p>
        ${h.dead ? `
          <p class="hint" style="margin-top:8px">英雄倒地，${Math.ceil(h.reviveTimer)} 秒后自动复活</p>
          <button class="btn primary block" data-act="revive" ${g.gold < reviveCost ? 'disabled' : ''}>
            立即复活（${reviveCost} 金币）
          </button>` : ''}
      `;
    });
  }

  // ───────────────────────── 技能坞（0.14.0） ─────────────────────────

  /**
   * 画布底部的技能坞：Q / W / R + 自动开关。
   *
   * 为什么放在画布上而不是右栏：手机上右栏是抽屉，战斗中要翻两层才够得着技能，
   * 而技能是「随时要用」的东西。放在画布底部 = 拇指自然落点，桌面上也顺手。
   *
   * 结构只在「英雄 / 阶段 / 倒地 / 自动开关」变化时重建；冷却每帧只改文本与条高 ——
   * 每帧重建 innerHTML 会让正在按下的那一指丢点击（本项目已经踩过一次）。
   */
  renderSkills(g) {
    const def = g.heroDef(g.viewPid);
    const h = g.hero;
    const p = g.players[g.viewPid];
    const canCast = (g.phase === 'combat' || g.phase === 'prep') && !h.dead && !this.spectator;
    const sig = [h.heroId, h.dead, g.phase, p.autoCast, canCast].join('|');
    this.put('skills', sig, () => {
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

  // ───────────────────────── 建塔 / 塔信息 ─────────────────────────

  renderContext(g) {
    const { slot, towerId } = this.sel;
    const tower = towerId ? g.towers.find((t) => t.id === towerId) : null;
    if (towerId && !tower) {
      this.sel = { slot: -1, towerId: 0 };
      return this.renderContext(g);
    }
    const myTowers = g.towerCountOf(g.viewPid);
    // 建塔菜单的条目数会随「解锁卡」变化，所以要进签名，不然抽到卡后菜单不刷新（0.17.0）
    const unlocked = g.unlockedTowers(g.viewPid).join(',');
    const sig = tower
      ? `T|${tower.id}|${tower.level}|${g.gold}|${g.canBuild}|${g.architectUsed}|${g.phase}|${tower.owner}|${myTowers}|${unlocked}`
      : slot >= 0
        ? `S|${slot}|${g.gold}|${g.canBuild}|${myTowers}|${g.mods.build.slotCap}|${g.mods.build.costMul}|${unlocked}`
        : `N|${g.phase}`;

    this.put('context', sig, () => {
      if (tower) {
        const def = TOWERS[tower.type];
        const st = g.towerStats(tower);
        const up = g.upgradeCost(tower);
        // 属性读塔主的 mods（塔卡只强化自己那路的塔）
        const mt = g.players[tower.owner ?? 0].mods.tower;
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
          if (st.chain > 0) rows.push(['电弧连锁', `${st.chain} 个目标（跳 ${st.jumpR}）`]);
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
        this.el.context.innerHTML = `
          <div class="hero-head">
            <span class="ico">${towerIcon(tower.type, 44, tower.level)}</span>
            <h3>${def.name} <em>Lv${tower.level} / ${MAX_TOWER_LEVEL}${mine ? '' : ' · 队友的塔'}</em></h3>
          </div>
          <div class="stat-rows">
            ${rows.map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join('')}
            <div><span>特性</span><b>${def.desc}</b></div>
            ${tower.level >= 3 ? `<div><span>3 级质变</span><b>${TOWER_LV3[tower.type].desc}</b></div>` : ''}
            ${tower.level >= MAX_TOWER_LEVEL ? '<div><span>等级</span><b>已满级（传奇）</b></div>' : ''}
          </div>
          ${up !== null
            ? `<button class="btn primary block" data-act="upgrade" data-arg="${tower.id}" ${!mine || !g.canBuild || g.gold < up ? 'disabled' : ''}>升级到 Lv${tower.level + 1}（${up} 金币）</button>`
            : '<button class="btn block" disabled>已满级</button>'}
          <button class="btn danger block" data-act="sell" data-arg="${tower.id}" ${!mine || !g.canBuild ? 'disabled' : ''}>出售（返还 ${g.sellValue(tower)} 金币）</button>
          ${canMove ? '<p class="hint" style="margin-top:8px">「建筑师」：点击任意空塔位可把这座塔挪过去（每回合一次）</p>' : ''}
        `;
        return;
      }

      if (slot >= 0) {
        const cap = g.mods.build.slotCap;
        const full = myTowers >= cap;
        // 塔卡会把造价压下来（0.21.0 的「工程折扣」），压了就明说一句，否则玩家只会觉得「价格怎么变了」
        const costMul = g.mods.build.costMul;
        this.el.context.innerHTML = `
          <h3>建塔 <em>塔位 ${slot + 1}</em></h3>
          ${full ? `<p class="hint" style="margin-bottom:8px">塔位已达上限（${cap}）。「扩建」卡可提高上限。</p>` : ''}
          ${costMul < 0.999 ? `<p class="hint" style="margin-bottom:8px">塔卡带来的工程折扣：建塔与升级费用 ×${costMul.toFixed(2)}</p>` : ''}
          <div class="build-list">
            ${g.unlockedTowers(g.viewPid).map((type) => {
              const def = TOWERS[type];
              const cost = g.buildCost(type);
              const dis = !g.canBuild || full || g.gold < cost;
              return `
                <button class="btn build-item" data-act="build" data-arg="${type}" ${dis ? 'disabled' : ''}>
                  <span class="ico">${towerIcon(type, 38, 1)}</span>
                  <span class="info">${def.name}<small>${def.desc}</small></span>
                  <span class="cost">${cost}</span>
                </button>`;
            }).join('')}
          </div>
        `;
        return;
      }

      this.el.context.innerHTML = `
        <h3>操作</h3>
        <p class="hint">
          点击空塔位建塔（选中后按 <b>1</b>–<b>8</b> 快速建），点击已建的塔升级 / 出售。<br>
          点击地面移动英雄，英雄会自动攻击。<br>
          <b>Q</b> 火球　<b>W</b> 烈焰风暴　<b>空格</b> 准备就绪<br>
          选卡时可以<b>锁定</b>一张，它会留到下次选卡。<br>
          <b>Esc</b> 取消选择
        </p>
      `;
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
      // 只有备战阶段才有购买意义。战斗 / 结算时收成一行，把右栏空间让给英雄与塔信息。
      if (g.phase !== 'prep') {
        this.el.shop.classList.add('slim');
        this.el.shop.innerHTML = `
          <h3>商店 <em>已收起</em></h3>
          <p class="hint">备战阶段开放 · 每波刷新</p>
        `;
        return;
      }
      this.el.shop.classList.remove('slim');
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
              <span class="info">${it.name}<small>${it.desc}</small></span>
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
      return `
        <button class="map-pick ${id === current ? 'on' : ''}" data-act="pick-map" data-arg="${id}" title="${def.blurb || ''}">
          ${mapThumb(def)}
          <span class="map-name">${def.name}<i style="color:${diff.color}">${diff.name}</i></span>
          <small>${meta}</small>
        </button>`;
    }).join('');
  }

  // ───────────────────────── 已拥有卡牌 ─────────────────────────

  renderOwned(g) {
    const ids = Object.keys(g.owned);
    const sig =
      ids.map((id) => `${id}:${g.owned[id]}`).join(',') +
      `|${g.rerolls}|${JSON.stringify(g.tagCount)}|${JSON.stringify(g.synergyTier)}`;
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

      this.el.owned.innerHTML = `
        <h3>已获得强化 <em>${ids.length} 种 · 重随 ${g.rerolls} 次</em></h3>
        ${ids.length ? `<div class="owned-list">${chips}</div>` : '<p class="hint">每波结束后三选一抽卡</p>'}
        <h3 style="margin-top:10px">协同羁绊 <em>不同卡牌各算 1 张</em></h3>
        <div class="syn-list">${syn}</div>
      `;
    });
  }

  // ───────────────────────── 波次预告 ─────────────────────────

  renderWave(g) {
    const sig = `${g.wave}|${g.phase}`;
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
      this.el.waveInfo.innerHTML = `
        <h3>${label} <em>第 ${showWave} 波</em></h3>
        <div class="wave-tags">${tags}</div>
        <p class="hint" style="margin-top:8px">护甲减免物理伤害，魔抗减免魔法与毒伤害，飞行兵只有箭塔、冰塔和英雄能打。精英会随机带 2 个词条。</p>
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
      ended ? `E|${g.phase}|${g.wave}|${g.stats.kills}|${g.playerCount}|${dust ? dust.gain : ''}` : 'E|',
      () => {
        this.el.ovEnd.classList.toggle('hidden', !ended);
        if (!ended) return;
        const win = g.phase === 'victory';
        const endless = !(g.waveMax > 0);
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
            <span class="lane">第 ${s.pid + 1} 路 · ${hero.name}</span>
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
    $('btn-room-start').disabled = lobby.started || spectator;
  }

  setSpeedLabel(speed) {
    this.el.btnSpeed.textContent = `${speed}×`;
  }

  setPauseLabel(paused) {
    this.el.btnPause.textContent = paused ? '继续' : '暂停';
  }
}
