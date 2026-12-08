// 音效：全部用 WebAudio **合成**，不引入任何音频文件（守住「无第三方依赖」的铁律）。
//
// 结构：
//   master（总音量）─┬─ sfx   音效总线
//                    └─ music 音乐总线
//
// 三条设计约束：
//   1. 浏览器要求用户手势后才能出声，所以 unlock() 挂在第一次点击 / 按键上；
//      在那之前所有 play() 都是空操作，不会报错。
//   2. 一局里有几十座塔同时开火，所以每个音效都有**最小间隔**（节流）和全局发声数上限，
//      否则会糊成噪音、还会把音频线程拖爆。
//   3. 按事件的 x 坐标做左右声像，多路地图里能听出是哪一路在打。
//
// 事件 → 音效的映射在 consume()；界面操作（点按钮、报错）直接调 play()。

const STORE_SFX = 'td.sfx';
const STORE_MUSIC = 'td.music';

/** 每个音效的最小间隔（秒）。没列出的用 DEFAULT_GAP。 */
const GAP = {
  arrow: 0.05, cannon: 0.09, ice: 0.07, poison: 0.09, fire: 0.07, zap: 0.07,
  boom: 0.08, coin: 0.07, death: 0.05, hit: 0.05, build: 0.05,
};
const DEFAULT_GAP = 0.03;
const MAX_VOICES = 28;

function loadFlag(key, def) {
  try {
    const v = localStorage.getItem(key);
    return v == null ? def : v === '1';
  } catch {
    return def;
  }
}

function saveFlag(key, on) {
  try {
    localStorage.setItem(key, on ? '1' : '0');
  } catch {
    /* 隐私模式下 localStorage 可能不可用，忽略 */
  }
}

export class Sfx {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.sfxBus = null;
    this.musicBus = null;
    this.noiseBuf = null;
    this.enabled = loadFlag(STORE_SFX, true);
    this.music = loadFlag(STORE_MUSIC, false);
    this.last = new Map();
    this.voices = 0;
    this.musicTimer = null;
    this.nextNote = 0;
    this.step = 0;
    /** 观战 / 联机时音量略低 */
    this.remote = false;
  }

  // ───────────────────────── 生命周期 ─────────────────────────

  /** 首次用户手势时调用：建 AudioContext 并恢复。重复调用无害。 */
  unlock() {
    try {
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        this.ctx = new AC();
        this.master = this.ctx.createGain();
        this.master.gain.value = 0.6;
        this.master.connect(this.ctx.destination);
        this.sfxBus = this.ctx.createGain();
        this.sfxBus.gain.value = this.enabled ? 1 : 0;
        this.sfxBus.connect(this.master);
        this.musicBus = this.ctx.createGain();
        this.musicBus.gain.value = this.music ? 0.55 : 0;
        this.musicBus.connect(this.master);
        this.noiseBuf = this.makeNoise();
      }
      if (this.ctx.state === 'suspended') this.ctx.resume();
      if (this.music) this.startMusic();
    } catch {
      this.ctx = null;
    }
  }

  makeNoise() {
    const len = this.ctx.sampleRate;
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  }

  setEnabled(on) {
    this.enabled = on;
    saveFlag(STORE_SFX, on);
    if (this.sfxBus) this.sfxBus.gain.value = on ? 1 : 0;
  }

  setMusic(on) {
    this.music = on;
    saveFlag(STORE_MUSIC, on);
    if (this.musicBus) this.musicBus.gain.value = on ? 0.55 : 0;
    if (on) {
      this.unlock();
      this.startMusic();
    } else {
      this.stopMusic();
    }
  }

  toggle() {
    this.setEnabled(!this.enabled);
    return this.enabled;
  }

  toggleMusic() {
    this.setMusic(!this.music);
    return this.music;
  }

  // ───────────────────────── 合成基础件 ─────────────────────────

  out(node, pan, bus) {
    const dest = bus || this.sfxBus;
    if (pan && this.ctx.createStereoPanner) {
      const p = this.ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, pan));
      node.connect(p);
      p.connect(dest);
    } else {
      node.connect(dest);
    }
  }

  /** 一个带包络的振荡器 */
  tone(o) {
    const ctx = this.ctx;
    const t = ctx.currentTime + (o.at || 0);
    const a = o.a ?? 0.005;
    const osc = ctx.createOscillator();
    osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(o.f, t);
    if (o.f2) osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.f2), t + a + o.dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(o.vol, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + o.dur);
    osc.connect(g);
    this.out(g, o.pan, o.bus);
    osc.start(t);
    osc.stop(t + a + o.dur + 0.03);
    this.voices++;
    osc.onended = () => {
      this.voices--;
    };
  }

  /** 一段滤波噪声 */
  noise(o) {
    const ctx = this.ctx;
    const t = ctx.currentTime + (o.at || 0);
    const a = o.a ?? 0.004;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const filt = ctx.createBiquadFilter();
    filt.type = o.type || 'lowpass';
    filt.frequency.setValueAtTime(o.f, t);
    if (o.f2) filt.frequency.exponentialRampToValueAtTime(Math.max(30, o.f2), t + a + o.dur);
    filt.Q.value = o.q ?? 0.9;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(o.vol, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + o.dur);
    src.connect(filt);
    filt.connect(g);
    this.out(g, o.pan, o.bus);
    src.start(t, Math.random() * 0.6);
    src.stop(t + a + o.dur + 0.03);
    this.voices++;
    src.onended = () => {
      this.voices--;
    };
  }

  // ───────────────────────── 音效表 ─────────────────────────

  /**
   * 播放一个音效。
   * @param {string} name
   * @param {number} [pan=0] -1..1
   * @param {number} [k=1]   音量系数（观战 / 远路时调小）
   */
  play(name, pan = 0, k = 1) {
    if (!this.ctx || !this.enabled || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const gap = GAP[name] ?? DEFAULT_GAP;
    const prev = this.last.get(name) ?? -9;
    if (now - prev < gap) return;
    if (this.voices > MAX_VOICES) return;
    this.last.set(name, now);
    const fn = SOUNDS[name];
    if (!fn) return;
    try {
      fn(this, pan, k);
    } catch {
      /* 音频出错绝不能影响游戏 */
    }
  }

  // ───────────────────────── 事件驱动 ─────────────────────────

  /** 把 sim 事件翻译成音效。事件队列由 main.js 在传给本方法后清空。 */
  consume(events, game) {
    if (!this.ctx || !this.enabled) return;
    const w = game.map.w;
    const panOf = (x) => (x == null ? 0 : ((x - w / 2) / (w / 2)) * 0.7);
    const me = game.viewPid;
    for (const e of events) {
      const pan = panOf(e.x ?? e.x2 ?? null);
      switch (e.t) {
        case 'tracer':
          if (e.kind === 'arrow') this.play('arrow', pan);
          else if (e.kind === 'shell') this.play('cannon', pan);
          else if (e.kind === 'ice') this.play('ice', pan);
          else if (e.kind === 'poison') this.play('poison', pan);
          else if (e.kind === 'chain') this.play('zap', pan);
          else this.play('fire', pan);
          break;
        case 'boom':
          if (e.kind === 'meteor') this.play('meteor', pan);
          else this.play('boom', pan);
          break;
        case 'gold': this.play('coin', pan); break;
        // 商店购物：收银声（panel 音，不按坐标声像）
        case 'buy': this.play('coin', 0); break;
        case 'death': this.play(e.boss || e.monsterType === 'boss' ? 'bossDie' : 'death', pan); break;
        case 'leak': this.play('leak', pan); break;
        case 'build': this.play('build', pan); break;
        case 'upgrade': this.play('upgrade', pan); break;
        case 'sell': this.play('sell', pan); break;
        // 融合（0.33.0）：不同于升级的上行琶音——融合是「两座变一座」，
        // 所以两段音高先并到一起，再一起往上走一格。
        case 'fuse': this.play('fuse', pan); break;
        case 'move': this.play('move', pan); break;
        // 地图规则（0.34.0）：开凿岩壁 = 镐头砸石头；墓园复活 = 低沉的地面翻动
        case 'excavate': this.play('build', pan); break;
        case 'raise': this.play('summon', pan); break;
        // 结构向敌人 / 行为词条（0.36.0）：各自映射到最近的现成音色，
        // **不为每个事件新写合成器** —— 它们出现频率低，音色区分度不如画面重要。
        case 'eaten': this.play('sell', pan); break;
        case 'silence': this.play('lock', pan); break;
        case 'shieldUp': this.play('freeze', pan); break;
        case 'shieldBreak': this.play('boom', pan); break;
        case 'inherit': this.play('summon', pan); break;
        case 'steal': this.play('buy', pan); break;
        case 'reflect': this.play('hit', pan); break;
        // Boss 转阶段（0.37.0）：一声低沉的「变阵」，和普通受击区别明显
        case 'phase': this.play('quake', pan); break;
        case 'decoy': this.play('blink', pan); break;
        case 'decoyFade': this.play('blink', pan); break;
        case 'freeze': this.play('freeze', pan); break;
        case 'totem': this.play('totem', pan); break;
        case 'quake': this.play('quake', pan); break;
        case 'heroDown': this.play('heroDown', pan); break;
        case 'heroRevive': this.play('revive', pan); break;
        case 'summon': this.play('summon', pan); break;
        // 虚空行者瞬移（0.29.0）：一声由高到低的「抽空」+ 一点上扬，听起来像位置被抹掉又贴回来
        case 'blink': this.play('blink', pan); break;
        case 'chest': this.play('chest', pan); break;
        case 'cast': this.play('cast', pan); break;
        case 'meteorCast': this.play('cast', pan); break;
        case 'waveStart': this.play('waveStart'); break;
        case 'prepStart': this.play('prep'); break;
        case 'settle': this.play('settle'); break;
        case 'draft': if ((e.pid ?? me) === me) this.play('draft'); break;
        case 'card': if ((e.pid ?? me) === me) this.play('card'); break;
        case 'synergy': if ((e.pid ?? me) === me) this.play('synergy'); break;
        case 'gift': this.play('gift'); break;
        case 'victory': this.play('victory'); break;
        case 'defeat': this.play('defeat'); break;
        default: break;
      }
    }
  }

  // ───────────────────────── 背景音乐（生成式） ─────────────────────────

  startMusic() {
    if (this.musicTimer || !this.ctx) return;
    this.nextNote = this.ctx.currentTime + 0.15;
    this.step = 0;
    this.musicTimer = setInterval(() => this.schedule(), 110);
  }

  stopMusic() {
    if (this.musicTimer) clearInterval(this.musicTimer);
    this.musicTimer = null;
  }

  schedule() {
    const ctx = this.ctx;
    if (!ctx || !this.music || ctx.state !== 'running') return;
    // 标签页切到后台再回来时，别补播一大串
    if (this.nextNote < ctx.currentTime - 0.5) this.nextNote = ctx.currentTime + 0.1;
    while (this.nextNote < ctx.currentTime + 0.45) {
      this.playStep(this.step++, this.nextNote);
      this.nextNote += 0.3;
    }
  }

  playStep(i, t) {
    const at = t - this.ctx.currentTime;
    const bar = Math.floor(i / 16);
    const roots = [220, 174.61, 196, 164.81]; // Am – F – G – Em
    const root = roots[bar % roots.length];
    const pent = [0, 3, 5, 7, 10, 12];
    const bus = this.musicBus;
    if (i % 16 === 0) {
      // 铺底和弦
      this.tone({ f: root / 2, dur: 4.4, vol: 0.05, a: 0.5, at, bus });
      this.tone({ f: root * 0.75, dur: 4.4, vol: 0.035, a: 0.6, at, bus });
      this.tone({ f: root * 1.5, dur: 4.4, vol: 0.02, a: 0.8, at, bus });
    }
    if (i % 8 === 0) this.tone({ type: 'triangle', f: root / 2, dur: 0.5, vol: 0.06, at, bus });
    // 旋律：五声音阶上的随机游走
    if (i % 2 === 0 && Math.random() < 0.62) {
      const n = pent[Math.floor(Math.random() * pent.length)];
      const f = root * 2 ** (n / 12) * (Math.random() < 0.25 ? 2 : 1);
      this.tone({ type: 'triangle', f, dur: 0.42, vol: 0.03, a: 0.01, at, bus });
    }
  }
}

// ───────────────────────── 音色表 ─────────────────────────
// 每个函数接 (sfx, pan, k)，k 是音量系数。

const SOUNDS = {
  // ── 界面 ──
  click: (s, p, k) => s.tone({ type: 'square', f: 700, f2: 900, dur: 0.04, vol: 0.05 * k, pan: p }),
  error: (s, p, k) => {
    s.tone({ type: 'sawtooth', f: 190, f2: 120, dur: 0.2, vol: 0.11 * k, pan: p });
    s.noise({ f: 300, dur: 0.12, vol: 0.05 * k, pan: p });
  },
  build: (s, p, k) => {
    s.noise({ f: 500, f2: 180, dur: 0.14, vol: 0.16 * k, pan: p });
    s.tone({ type: 'triangle', f: 210, f2: 330, dur: 0.12, vol: 0.14 * k, pan: p });
    s.tone({ type: 'triangle', f: 660, dur: 0.08, vol: 0.05 * k, at: 0.07, pan: p });
  },
  upgrade: (s, p, k) => {
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) =>
      s.tone({ type: 'triangle', f, dur: 0.16, vol: 0.09 * k, at: i * 0.06, pan: p }));
  },
  sell: (s, p, k) => {
    s.tone({ type: 'square', f: 1200, f2: 900, dur: 0.07, vol: 0.06 * k, pan: p });
    s.tone({ type: 'square', f: 1000, f2: 700, dur: 0.09, vol: 0.06 * k, at: 0.08, pan: p });
  },
  fuse: (s, p, k) => {
    // 两个音高同时起（两座塔），0.12s 后并成一个更高的音（合一）
    s.tone({ type: 'triangle', f: 392, dur: 0.12, vol: 0.07 * k, pan: p });
    s.tone({ type: 'triangle', f: 494, dur: 0.12, vol: 0.07 * k, pan: p });
    s.tone({ type: 'triangle', f: 783.99, dur: 0.26, vol: 0.1 * k, at: 0.12, pan: p });
    s.noise({ type: 'bandpass', f: 1400, f2: 2600, dur: 0.2, vol: 0.05 * k, q: 1.6, at: 0.1, pan: p });
  },
  move: (s, p, k) => s.noise({ type: 'bandpass', f: 400, f2: 900, dur: 0.12, vol: 0.06 * k, q: 1.4, pan: p }),
  ready: (s, p, k) => {
    s.tone({ type: 'triangle', f: 523.25, dur: 0.12, vol: 0.09 * k, pan: p });
    s.tone({ type: 'triangle', f: 783.99, dur: 0.2, vol: 0.09 * k, at: 0.09, pan: p });
  },
  draft: (s, p, k) => {
    s.tone({ type: 'sine', f: 660, dur: 0.1, vol: 0.06 * k, pan: p });
    s.tone({ type: 'sine', f: 990, dur: 0.18, vol: 0.06 * k, at: 0.07, pan: p });
  },
  card: (s, p, k) => {
    s.tone({ type: 'triangle', f: 784, dur: 0.1, vol: 0.1 * k, pan: p });
    s.tone({ type: 'triangle', f: 1174.66, dur: 0.24, vol: 0.09 * k, at: 0.07, pan: p });
  },
  lock: (s, p, k) => {
    s.tone({ type: 'square', f: 440, dur: 0.06, vol: 0.06 * k, pan: p });
    s.tone({ type: 'square', f: 330, dur: 0.09, vol: 0.06 * k, at: 0.07, pan: p });
  },
  reroll: (s, p, k) => {
    s.noise({ type: 'bandpass', f: 500, f2: 2400, dur: 0.22, vol: 0.07 * k, q: 2, pan: p });
    [0, 0.06, 0.12].forEach((at, i) => s.tone({ type: 'square', f: 500 + i * 180, dur: 0.04, vol: 0.05 * k, at, pan: p }));
  },
  skip: (s, p, k) => s.tone({ type: 'triangle', f: 330, f2: 220, dur: 0.14, vol: 0.08 * k, pan: p }),
  gift: (s, p, k) => {
    s.tone({ type: 'triangle', f: 784, dur: 0.1, vol: 0.08 * k, pan: p });
    s.tone({ type: 'triangle', f: 1046.5, dur: 0.22, vol: 0.08 * k, at: 0.08, pan: p });
  },
  synergy: (s, p, k) => {
    [659.25, 830.61, 987.77, 1318.5].forEach((f, i) =>
      s.tone({ type: 'sine', f, dur: 0.5, vol: 0.06 * k, at: i * 0.05, pan: p }));
  },
  settle: (s, p, k) => {
    s.tone({ type: 'triangle', f: 587.33, dur: 0.14, vol: 0.07 * k, pan: p });
    s.tone({ type: 'triangle', f: 880, dur: 0.26, vol: 0.07 * k, at: 0.1, pan: p });
  },
  prep: (s, p, k) => s.tone({ type: 'sine', f: 440, f2: 520, dur: 0.18, vol: 0.05 * k, pan: p }),
  waveStart: (s, p, k) => {
    // 号角：两个锯齿波叠一点低通
    s.tone({ type: 'sawtooth', f: 196, dur: 0.5, vol: 0.09 * k, a: 0.03, pan: p });
    s.tone({ type: 'sawtooth', f: 293.66, dur: 0.5, vol: 0.07 * k, a: 0.03, at: 0.02, pan: p });
  },
  victory: (s, p, k) => {
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) =>
      s.tone({ type: 'triangle', f, dur: 0.3, vol: 0.12 * k, at: i * 0.13, pan: p }));
    [523.25, 659.25, 783.99].forEach((f) =>
      s.tone({ type: 'sine', f, dur: 1.2, vol: 0.07 * k, at: 0.55, a: 0.05, pan: p }));
  },
  defeat: (s, p, k) => {
    [392, 349.23, 311.13, 261.63].forEach((f, i) =>
      s.tone({ type: 'sawtooth', f, dur: 0.4, vol: 0.08 * k, at: i * 0.2, pan: p }));
  },

  // ── 战斗 ──
  arrow: (s, p, k) => {
    s.noise({ type: 'bandpass', f: 2200, f2: 900, dur: 0.07, vol: 0.07 * k, q: 2.2, pan: p });
    s.tone({ type: 'triangle', f: 950, f2: 480, dur: 0.05, vol: 0.03 * k, pan: p });
  },
  cannon: (s, p, k) => {
    s.noise({ f: 380, f2: 90, dur: 0.26, vol: 0.24 * k, pan: p });
    s.tone({ f: 130, f2: 48, dur: 0.24, vol: 0.24 * k, pan: p });
  },
  boom: (s, p, k) => {
    s.noise({ f: 900, f2: 110, dur: 0.34, vol: 0.2 * k, pan: p });
    s.tone({ f: 95, f2: 42, dur: 0.3, vol: 0.2 * k, pan: p });
  },
  meteor: (s, p, k) => {
    s.noise({ f: 240, f2: 60, dur: 0.8, vol: 0.3 * k, pan: p });
    s.tone({ f: 62, f2: 30, dur: 0.8, vol: 0.3 * k, pan: p });
    s.noise({ type: 'highpass', f: 1800, dur: 0.3, vol: 0.05 * k, at: 0.05, pan: p });
  },
  ice: (s, p, k) => {
    s.tone({ f: 1900, f2: 2500, dur: 0.07, vol: 0.045 * k, pan: p });
    s.tone({ type: 'triangle', f: 2700, dur: 0.05, vol: 0.03 * k, at: 0.03, pan: p });
  },
  freeze: (s, p, k) => {
    [2400, 2000, 1600].forEach((f, i) => s.tone({ f, dur: 0.09, vol: 0.06 * k, at: i * 0.04, pan: p }));
    s.noise({ type: 'highpass', f: 3200, dur: 0.16, vol: 0.04 * k, pan: p });
  },
  poison: (s, p, k) => {
    s.tone({ f: 320, f2: 170, dur: 0.12, vol: 0.06 * k, pan: p });
    s.tone({ f: 480, f2: 720, dur: 0.06, vol: 0.04 * k, at: 0.06, pan: p });
  },
  fire: (s, p, k) => {
    s.noise({ type: 'bandpass', f: 600, f2: 1700, dur: 0.13, vol: 0.08 * k, q: 1.2, pan: p });
    s.tone({ f: 240, f2: 130, dur: 0.12, vol: 0.05 * k, pan: p });
  },
  zap: (s, p, k) => {
    s.tone({ type: 'sawtooth', f: 1500, f2: 400, dur: 0.09, vol: 0.05 * k, pan: p });
    s.noise({ type: 'highpass', f: 2600, dur: 0.08, vol: 0.05 * k, pan: p });
  },
  cast: (s, p, k) => {
    s.tone({ f: 300, f2: 700, dur: 0.18, vol: 0.07 * k, pan: p });
    s.noise({ type: 'bandpass', f: 800, f2: 2000, dur: 0.2, vol: 0.05 * k, q: 1.5, pan: p });
  },
  coin: (s, p, k) => {
    s.tone({ type: 'square', f: 987.77, dur: 0.05, vol: 0.035 * k, pan: p });
    s.tone({ type: 'square', f: 1318.5, dur: 0.16, vol: 0.035 * k, at: 0.05, pan: p });
  },
  death: (s, p, k) => {
    s.tone({ f: 420, f2: 150, dur: 0.12, vol: 0.06 * k, pan: p });
    s.noise({ type: 'highpass', f: 1500, dur: 0.06, vol: 0.03 * k, pan: p });
  },
  bossDie: (s, p, k) => {
    s.noise({ f: 500, f2: 60, dur: 1.1, vol: 0.3 * k, pan: p });
    s.tone({ f: 110, f2: 30, dur: 1.1, vol: 0.28 * k, pan: p });
    [392, 311.13, 261.63].forEach((f, i) => s.tone({ type: 'triangle', f, dur: 0.4, vol: 0.08 * k, at: 0.2 + i * 0.15, pan: p }));
  },
  leak: (s, p, k) => {
    s.tone({ type: 'sawtooth', f: 240, f2: 110, dur: 0.34, vol: 0.16 * k, pan: p });
    s.tone({ type: 'square', f: 160, dur: 0.1, vol: 0.09 * k, at: 0.16, pan: p });
    s.noise({ f: 600, f2: 150, dur: 0.3, vol: 0.1 * k, pan: p });
  },
  quake: (s, p, k) => {
    s.tone({ f: 70, f2: 32, dur: 0.7, vol: 0.3 * k, pan: p });
    s.noise({ f: 160, dur: 0.6, vol: 0.22 * k, pan: p });
  },
  totem: (s, p, k) => {
    s.tone({ type: 'sine', f: 880, dur: 0.3, vol: 0.07 * k, pan: p });
    s.tone({ type: 'sine', f: 1318.5, dur: 0.4, vol: 0.06 * k, at: 0.08, pan: p });
  },
  heroDown: (s, p, k) => {
    [440, 349.23, 261.63].forEach((f, i) => s.tone({ type: 'triangle', f, dur: 0.22, vol: 0.1 * k, at: i * 0.12, pan: p }));
  },
  revive: (s, p, k) => {
    [392, 523.25, 659.25].forEach((f, i) => s.tone({ type: 'sine', f, dur: 0.24, vol: 0.09 * k, at: i * 0.09, pan: p }));
  },
  summon: (s, p, k) => {
    s.tone({ f: 300, f2: 600, dur: 0.2, vol: 0.07 * k, pan: p });
    s.noise({ type: 'bandpass', f: 900, f2: 1800, dur: 0.2, vol: 0.04 * k, q: 2, pan: p });
  },
  blink: (s, p, k) => {
    s.noise({ type: 'bandpass', f: 2600, f2: 320, dur: 0.26, vol: 0.08 * k, q: 3, pan: p });
    s.tone({ type: 'sine', f: 170, f2: 640, dur: 0.2, vol: 0.05 * k, pan: p });
  },
  chest: (s, p, k) => {
    [659.25, 783.99, 987.77, 1318.5].forEach((f, i) =>
      s.tone({ type: 'triangle', f, dur: 0.22, vol: 0.09 * k, at: i * 0.07, pan: p }));
  },
};
