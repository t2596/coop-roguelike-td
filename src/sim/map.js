// 地图：数据驱动 + 多路支持。
//
// 重构说明（CHANGELOG 0.5.0）：
//   旧版把 MAP_W / PATH / SLOTS / BASE_POS / HERO_SPAWN 写成模块级常量，
//   game.js 与 renderer.js 直接 import。多路地图、多地图、联机分路都要求
//   地图可参数化，因此改成 createMap(def) 返回实例：
//     · Game 持有 this.map 引用，渲染层从 game.map 读，不再 import 常量
//     · 地图由「路（lane）」组成，每路有独立的路径、塔位、英雄出生点、出口
//     · 塔位 id 全局唯一且连续（跨路累加），指令 build(slotId) 不用改签名
//     · 基地血量是全局的（game.baseHp），每路只是画一个出口
//
// 铁律：本文件不 import config.js / game.js，保持「纯数据 + 纯几何」，
//       这样地图可以被任意模式、任意人数复用。

/**
 * 两点距离的平方。与地图无关的纯函数，所以保留为模块级导出
 * （game.js 里有十几处调用，不需要改成 map.dist2）。
 */
export function dist2(ax, ay, bx, by) {
  const dx = ax - bx;
  const dy = ay - by;
  return dx * dx + dy * dy;
}

/**
 * 地图定义表。新增地图只在这里加一条，不要改 createMap。
 *
 * 字段：
 *   id / name        标识与显示名
 *   diff / blurb     难度标签（easy / normal / hard）与一句话卖点，只给界面用
 *   w / h            逻辑画布尺寸（渲染层等比缩放到实际像素）
 *   lanes[]          路，每路：
 *     path[]         路径拐点（怪物沿折线行进）
 *     base           出口坐标（漏怪判定点）
 *     heroSpawn      英雄出生点
 *     slots[]        固定塔位坐标（id 由 createMap 自动分配，不要手写）
 */
/**
 * 联机的「单象限路」（0.23.0）：一个 960×540 的格子里，从**左边缘**进、走到**右下角**。
 *
 * 这是 `coopMapDef` 平铺的基础单元：右列水平镜像、下排垂直镜像之后，
 * 四路的终点都落在整张地图的正中央（彼此相距 40px），所以四路能共用一座城堡。
 * 前 7 段与标准局完全相同（玩家认识那个形状），只把最后一段从「右边缘」折向**内角**。
 *
 * 最后那个塔位 (860,460) 是**合流位**：它离内角只有 80px，四路在这个位置彼此很近，
 * 所以「一个塔位打到隔壁那路的怪」在联机里是成立的（塔的索敌本来就不看路）。
 */
const COOP_QUADRANT_LANE = {
  path: [
    { x: -20, y: 130 },
    { x: 230, y: 130 },
    { x: 230, y: 410 },
    { x: 500, y: 410 },
    { x: 500, y: 130 },
    { x: 760, y: 130 },
    { x: 760, y: 380 },
    { x: 940, y: 380 },
    /** 折向内角：四路在这里汇入中央城堡 */
    { x: 940, y: 520 },
  ],
  /** 单象限内的默认出口（真正的地图由 coopMapDef 改写成中央坐标） */
  base: { x: 940, y: 520 },
  heroSpawn: { x: 180, y: 130 },
  slots: [
    { x: 115, y: 65 },
    { x: 115, y: 200 },
    { x: 305, y: 190 },
    { x: 155, y: 300 },
    { x: 305, y: 340 },
    { x: 365, y: 475 },
    { x: 365, y: 340 },
    { x: 575, y: 340 },
    { x: 425, y: 215 },
    { x: 630, y: 65 },
    { x: 630, y: 200 },
    { x: 835, y: 240 },
    /** 合流位：离内角 80px，能扫到隔壁那路的末段 */
    { x: 860, y: 460 },
  ],
};

/**
 * 把一条路定义按水平中线镜像（y → h - y）。Plus 的上下两路就是这么来的：
 * 写一条，另一条自动对称，**两路长度 / 塔位数量 / 出口完全一致**，
 * 不会出现「手写第二条时把某个塔位放歪了」这种只在平衡数据里才看得见的错。
 *
 * @param {object} lane 路定义（path / base / heroSpawn / slots）
 * @param {number} h 画布高度（镜像轴 = h/2）
 */
function mirrorLane(lane, h) {
  const my = (y) => h - y;
  return {
    path: lane.path.map((p) => ({ x: p.x, y: my(p.y) })),
    base: { x: lane.base.x, y: my(lane.base.y) },
    heroSpawn: { x: lane.heroSpawn.x, y: my(lane.heroSpawn.y) },
    slots: lane.slots.map((s) => ({ x: s.x, y: my(s.y) })),
  };
}

/**
 * Plus 的「上半路」（0.22.0）。下半路由它镜像得来。
 *
 * 设计意图 ——「两路出怪、中间一个家」：
 *   · 前 7 段完全复用标准局的几何（玩家已经认识那个形状），
 *   · 关键改动是把出口从「右边缘」改成「地图中心」：最后一段从 (760,380) 折回来，
 *     沿 y=470 走到 x=480，再向下 35px 汇入中央城堡。
 *   · 上半路的终点 (480,505) 与下半路的终点 (480,575) 隔着 70px，中间就是那座唯一的城堡。
 *     所以**两路是往一个家里灌的**，而不是各守各的家。
 *   · 副作用（正是这张图的玩法）：每路最后一个塔位 (620,520) / (620,560) 落在**合流点旁边**，
 *     两条路的末段都在它 150 射程内——「一个塔位打两条路」就是 Plus 的策略核心。
 */
const PLUS_LANE_A = {
  path: [
    { x: -20, y: 130 },
    { x: 230, y: 130 },
    { x: 230, y: 410 },
    { x: 500, y: 410 },
    { x: 500, y: 130 },
    { x: 760, y: 130 },
    { x: 760, y: 380 },
    { x: 760, y: 470 },
    { x: 480, y: 470 },
    { x: 480, y: 505 },
  ],
  /** 两路共用的城堡（同一坐标 → 渲染层只画一次） */
  base: { x: 480, y: 540 },
  heroSpawn: { x: 180, y: 130 },
  slots: [
    { x: 115, y: 65 },
    { x: 115, y: 200 },
    { x: 305, y: 190 },
    { x: 155, y: 300 },
    { x: 305, y: 340 },
    { x: 365, y: 475 },
    { x: 365, y: 340 },
    { x: 575, y: 340 },
    { x: 425, y: 215 },
    { x: 630, y: 65 },
    { x: 630, y: 200 },
    { x: 835, y: 240 },
    /** 合流点旁边的「双路塔位」：两条路的末段都在它 150 射程内（见文件头的说明） */
    { x: 620, y: 520 },
  ],
};

export const MAP_DEFS = {
  /**
   * 标准局：单路 960×540，12 个塔位。
   * 坐标与重构前逐个一致（selftest 有断言锁住），所以标准局行为完全不变。
   */
  standard: {
    id: 'standard',
    name: '标准单路',
    diff: 'normal',
    blurb: '12 个塔位的一条折线，所有平衡数据的基线',
    w: 960,
    h: 540,
    lanes: [
      {
        path: [
          { x: -20, y: 130 },
          { x: 230, y: 130 },
          { x: 230, y: 410 },
          { x: 500, y: 410 },
          { x: 500, y: 130 },
          { x: 760, y: 130 },
          { x: 760, y: 380 },
          { x: 940, y: 380 },
        ],
        base: { x: 930, y: 380 },
        heroSpawn: { x: 180, y: 130 },
        slots: [
          { x: 115, y: 65 },
          { x: 115, y: 200 },
          { x: 305, y: 190 },
          { x: 155, y: 300 },
          { x: 305, y: 340 },
          { x: 365, y: 475 },
          { x: 365, y: 340 },
          { x: 575, y: 340 },
          { x: 425, y: 215 },
          { x: 630, y: 65 },
          { x: 630, y: 200 },
          { x: 835, y: 240 },
        ],
      },
    ],
  },

  /**
   * 蛇径（0.13.0）：单路长走廊，三层蛇形盘绕。
   *
   * 设计意图 ——「一条路走三遍」：中间那条走廊既在「上带」塔位的射程里，
   * 又在「下带」塔位的射程里，所以**一个塔位能罩住两条走廊**。
   * 塔位的覆盖率因此天然高于标准局（单塔最高 540px、平均 459px；标准局平均 345px），
   * 但可用塔位只有 8 个（正好等于 `ECON.baseSlotCap`），没得挑：
   * 想多上塔也没位置，只能把每座塔升级。
   *
   * 难度定位：**偏轻松**（0.13.0 的 AI 300 局 78.7%，标准局 70.3%）。
   * 路径长度 2840（标准局 1770 的 1.6 倍），怪物在一座塔的射程里停留更久，
   * 所以同样一座塔能打出更多伤害。
   * **hpMul 现在挂在下面的矿坑规则上**（1.41 → 1.25）：0.34.0 给它加了规则之后，
   * 这两个数字是**一起扫出来的**，只改一个必然翻车。
   */
  serpent: {
    id: 'serpent',
    name: '蛇径',
    /**
     * 难度标签（0.34.0 按实测重填）：原来是 `easy`（78.7%），挂上矿坑规则并重扫 hpMul 之后
     * 是 65.3%，与其余四张图同一档 —— 标签必须跟着实测走（§10.5），不能留着旧印象。
     */
    diff: 'normal',
    blurb: '三层蛇形长路，塔位能同时罩住两条道，但只有 8 个位置',
    /**
     * 地图规则（0.34.0，§10.6）：**矿坑** —— 塔位最少的一张图，把 2 个塔位变成岩壁最对口。
     * 8 个塔位里保留 6 个、藏起 2 个（`rockPerLane: 6`），逼玩家在「开凿」和「升塔」之间选。
     */
    rules: ['mine'],
    rockPerLane: 6,
    /** 地图专属 Boss（0.39.0）：矿坑 → 钻地巨虫 */
    boss: 'burrower',
    /**
     * 0.34.0：**1.41 → 1.25**。矿坑规则拿走了 2/8 个塔位（−25% 产能）并要花 300/450 开凿，
     * 实测同一 hpMul 下 73.3% → **20.7%**（150 局）。扫参到 1.25 才回到 62.0%。
     * 这条曲线照旧极陡：1.20 → 77.3 / 1.25 → 62.0 / 1.30 → 48.0。
     */
    hpMul: 1.19,
    w: 960,
    h: 540,
    lanes: [
      {
        path: [
          { x: -20, y: 90 },
          { x: 900, y: 90 },
          { x: 900, y: 230 },
          { x: 80, y: 230 },
          { x: 80, y: 370 },
          { x: 900, y: 370 },
        ],
        base: { x: 890, y: 370 },
        heroSpawn: { x: 150, y: 160 },
        slots: [
          { x: 170, y: 160 },
          { x: 430, y: 160 },
          { x: 690, y: 160 },
          { x: 300, y: 300 },
          { x: 560, y: 300 },
          { x: 820, y: 300 },
          { x: 170, y: 40 },
          { x: 700, y: 455 },
        ],
      },
    ],
  },

  /**
   * 交叉口（0.13.0）：路径自交一次，中段被两条走廊共用。
   *
   * 设计意图 ——「一塔打两遍」：路从左边横穿到右侧后折返向上、向左、再向下，
   * 那条竖直段在 (240, 270) 处**穿过**入口横段。怪物因此把那个路口走两遍，
   * 造在路口附近的塔（第 0–4 号塔位）能对同一只怪物输出两次。
   * 代价是路径总长只有 2260 而塔位有 10 个：位置比数量重要。
   *
   * 难度定位：**标准**（AI 300 局 60.3%，标准局 70.3%）。
   * 它的难度几乎全在「塔位选得好不好」：路口附近那两个塔位的覆盖率是外围塔位的 2 倍，
   * 把它们当普通位置用，这张图会比标准局难。
   */
  crossroads: {
    id: 'crossroads',
    name: '交叉口',
    diff: 'normal',
    blurb: '路径自交一次，路口附近的塔位能对同一只怪输出两遍',
    /**
     * 地图规则（0.34.0）：**税关** —— 路径自交，收费站放在路口最自然：
     * 怪在路口被收一次费、同时挨两遍打，这张图的「钱与输出」是绑在一起的。
     */
    rules: ['toll'],
    /** 地图专属 Boss（0.39.0）：税关 → 收税官 */
    boss: 'taxman',
    /**
     * 0.34.0：**1.47 → 0.70**。税关的「漏怪扣双倍血」是这张图的身份，但它极狠 ——
     * 同 hpMul 下 45.3% → **0.7%**（150 局），因为单机本身就是「经常只剩 3 点基地血」的形状，
     * 把失败阈值砍半等于直接判负。所以这张图改成「怪更脆、但漏一只等于漏两只」：
     * 扫参 0.90 → 34.7 / 0.75 → 59.3 / 0.70 → 65.3 / 0.60 → 66.7。
     * 副作用是它成了「平均剩余基地血最高」（12.8）的一张图 —— 要么全守住，要么很快死。
     */
    hpMul: 0.90,
    w: 960,
    h: 540,
    lanes: [
      {
        path: [
          { x: -20, y: 270 },
          { x: 620, y: 270 },
          { x: 620, y: 100 },
          { x: 240, y: 100 },
          { x: 240, y: 470 },
          { x: 940, y: 470 },
        ],
        base: { x: 930, y: 470 },
        heroSpawn: { x: 120, y: 200 },
        slots: [
          { x: 170, y: 185 },
          { x: 330, y: 185 },
          { x: 470, y: 185 },
          { x: 170, y: 440 },
          { x: 330, y: 370 },
          { x: 500, y: 370 },
          { x: 700, y: 370 },
          { x: 860, y: 370 },
          { x: 400, y: 40 },
          { x: 600, y: 40 },
        ],
      },
    ],
  },

  /**
   * 隘口（0.13.0）：最短的一局，路径只有 1150（标准局的 65%），塔位 7 个。
   *
   * 设计意图 ——「没时间」：怪物从入场到基地只走 1150px，同样一座塔能开火的
   * 窗口只有标准局的 65%；塔位又只给 7 个（`baseSlotCap` 是 8，所以有一个
   * 名额永远空着）。它逼的是**开局就把输出拉满**：先建塔还是先攒利息的分歧在这里最痛。
   *
   * 难度定位：**偏难**（AI 300 局 46.3%，标准局 70.3%）。
   *
   * ⚠️ hpMul 0.80 是**补偿**不是放水：路径短了 35%，如果怪物生命按标准局算，
   * 这张图会掉到个位数（0.13.0 实测 2.5%），等于不可玩。补到 46% 之后，它仍然是
   * 三张新图里最难的那张——短路径带来的「没时间」体感靠 hpMul 换不回来。
   * （0.14.0 加大招后英雄整体变强，这个值从 0.68 抬到 0.80 才维持同样的难度。）
   */
  gauntlet: {
    id: 'gauntlet',
    name: '隘口',
    /** 难度标签（0.34.0）：原来是 `hard`（46.3%），挂上墓园并重扫 hpMul 后是 65.7% → 同档 */
    diff: 'normal',
    blurb: '最短的路径 + 只有 7 个塔位，没时间给你慢慢发育',
    /**
     * 地图规则（0.34.0）：**墓园** —— 路径最短，后段复活最狠：「杀得快」在这张图上吃亏，
     * 考验的是节奏控制而不是纯输出。
     */
    rules: ['graveyard'],
    /** 地图专属 Boss（0.39.0）：墓园 → 死灵法师 */
    boss: 'necromancer',
    /**
     * 0.34.0：**0.80 → 0.62**。墓园让「杀得快」反而吃亏：30% 的击杀会在 85% 处复活一只
     * 40% 血的骷髅，等于把这一波的有效生命放大约 12%。同 hpMul 下 70.0% → **8.7%**（150 局）。
     * 扫参 0.65 → 56.0 / 0.70 → 38.7 / 0.75 → 23.3，定在 0.62（≈62%）。
     */
    hpMul: 0.52,
    w: 960,
    h: 540,
    lanes: [
      {
        path: [
          { x: -20, y: 300 },
          { x: 420, y: 300 },
          { x: 420, y: 110 },
          { x: 940, y: 110 },
        ],
        base: { x: 930, y: 110 },
        heroSpawn: { x: 150, y: 380 },
        slots: [
          { x: 150, y: 190 },
          { x: 330, y: 190 },
          { x: 240, y: 420 },
          { x: 560, y: 20 },
          { x: 760, y: 20 },
          { x: 700, y: 210 },
          { x: 900, y: 210 },
        ],
      },
    ],
  },

  /**
   * 沼泽（0.34.0）：**第一条带规则的新图**。
   *
   * 规则 = `swamp`（减速 / 冻结 / 瘫痪 ×0.5、毒伤 +50%），所以它的打法与前四张图完全不同：
   * 冰塔在这张图上几乎废掉，毒塔 + 炮塔才是主力。几何本身是「一块湿地两条浅滩」，
   * 路径 2020px（标准局 1770 的 1.14 倍），12 个塔位，`hpMul` 先给 1、落地后按实测扫。
   */
  swamp: {
    id: 'swamp',
    name: '沼泽',
    diff: 'normal',
    blurb: '控制效果减半、毒伤 +50%：冰塔在这张图上不好使',
    rules: ['swamp'],
    /** 地图专属 Boss（0.39.0）：沼泽 → 沼泽巨兽 */
    boss: 'bogbeast',
    /**
     * 0.34.0：hpMul **1 → 1.08**。沼泽的几何本身很舒服（2020px、12 塔位、单路），
     * 控制减半只值 2 个点（84.7% → 82.7%）：AI 的打法本来就不靠控制。
     * 扫参 1.05 → 72.0 / 1.08 → 64.0 / 1.12 → 43.3，定在 1.08。
     */
    hpMul: 1.08,
    w: 960,
    h: 540,
    lanes: [
      {
        path: [
          { x: -20, y: 100 },
          { x: 300, y: 100 },
          { x: 300, y: 300 },
          { x: 120, y: 300 },
          { x: 120, y: 460 },
          { x: 620, y: 460 },
          { x: 620, y: 260 },
          { x: 860, y: 260 },
          { x: 860, y: 120 },
          { x: 940, y: 120 },
        ],
        base: { x: 930, y: 120 },
        heroSpawn: { x: 220, y: 200 },
        slots: [
          { x: 180, y: 40 },
          { x: 180, y: 190 },
          { x: 380, y: 190 },
          { x: 230, y: 380 },
          { x: 400, y: 380 },
          { x: 540, y: 380 },
          { x: 500, y: 190 },
          { x: 720, y: 190 },
          { x: 760, y: 370 },
          { x: 915, y: 210 },
          { x: 60, y: 240 },
          { x: 700, y: 45 },
        ],
      },
    ],
  },

  /**
   * 迷雾（0.34.0，②-c）：**第一条靠「看得见」而不是「打得动」的图**。
   *
   * 规则 = 只有照明范围内的地面怪能被塔锁定（英雄 200px + 辅助塔光环）。
   * 几何是「四段长走廊」：每段都有一侧没有塔位覆盖，逼你把英雄和辅助塔当成「灯」来摆。
   * 路径 2200px，12 个塔位。`hpMul` 落地后按实测扫。
   */
  fog: {
    id: 'fog',
    name: '迷雾',
    diff: 'normal',
    blurb: '看不见就打不着：英雄与辅助塔是这台图上的「灯」',
    rules: ['fog'],
    /** 地图专属 Boss（0.39.0）：迷雾 → 暗影 */
    boss: 'shadow',
    /** 0.34.0：无规则时 89.3%、挂上迷雾后 77.3%（150 局）→ 扫到 1.04 才回到 65.3% */
    hpMul: 1.04,
    w: 960,
    h: 540,
    lanes: [
      {
        path: [
          { x: -20, y: 90 },
          { x: 620, y: 90 },
          { x: 620, y: 250 },
          { x: 160, y: 250 },
          { x: 160, y: 410 },
          { x: 940, y: 410 },
        ],
        base: { x: 930, y: 410 },
        heroSpawn: { x: 300, y: 170 },
        slots: [
          { x: 120, y: 20 },
          { x: 400, y: 20 },
          { x: 700, y: 20 },
          { x: 120, y: 170 },
          { x: 380, y: 170 },
          { x: 700, y: 170 },
          { x: 60, y: 330 },
          { x: 330, y: 330 },
          { x: 560, y: 330 },
          { x: 860, y: 330 },
          { x: 480, y: 480 },
          { x: 860, y: 480 },
        ],
      },
    ],
  },

  /**
   * 传送门（0.34.0，②-c）：路径 40% 处瞬移到 65%，考「塔位分布」。
   *
   * 几何上那两次折返就是为了让**门前后各有一段长路**：门前（0–40%）和门后（65–100%）
   * 必须都有塔，否则被跳过的 25% 就是不设防的真空。路径 1950px，12 个塔位。
   */
  portal: {
    id: 'portal',
    name: '传送门',
    diff: 'normal',
    blurb: '路径中段有座门：前 40% 与后 35% 得分开放塔',
    rules: ['portal'],
    /** 地图专属 Boss（0.39.0）：传送门 → 折跃者 */
    boss: 'warper',
    /** 0.34.0：无规则时 98.0%、挂上传送门后 59.3%（150 局）→ 0.98 定在 65.3% */
    hpMul: 0.84,
    w: 960,
    h: 540,
    lanes: [
      {
        path: [
          { x: -20, y: 300 },
          { x: 300, y: 300 },
          { x: 300, y: 110 },
          { x: 740, y: 110 },
          { x: 740, y: 300 },
          { x: 520, y: 300 },
          { x: 520, y: 470 },
          { x: 940, y: 470 },
        ],
        base: { x: 930, y: 470 },
        heroSpawn: { x: 160, y: 380 },
        slots: [
          { x: 120, y: 200 },
          { x: 220, y: 200 },
          { x: 400, y: 200 },
          { x: 560, y: 200 },
          { x: 660, y: 200 },
          { x: 840, y: 200 },
          { x: 400, y: 380 },
          { x: 620, y: 380 },
          { x: 760, y: 380 },
          { x: 880, y: 380 },
          { x: 240, y: 470 },
          { x: 400, y: 20 },
        ],
      },
    ],
  },

  /**
   * Plus 模式专用地图（0.22.0）：**两路出怪、中间一个家**。
   *
   * 为什么不是「联机 2 路的平移」（0.22.0 的第一版就是那样，用户一眼就看出来不对）：
   * 平移出来的是**两个家、两个门**，那是「两个人各守一路」的形状；单机一个人守两路时，
   * 正确的形状是「两路往一个中央城堡里灌」——门有两个，家只有一个。
   *
   * 几何：960×1080，上半路复用标准局的前 7 段，末段折回中心；下半路是它的镜像。
   * 两路末端相距 70px，中间就是唯一的城堡（`lanes[0].base === lanes[1].base`）。
   * 两路各自 1995px（标准局 1770 的 1.13 倍），24 个塔位（12 × 2）。
   */
  plus: {
    id: 'plus',
    name: '两路合流',
    diff: 'normal',
    blurb: '两路出怪、中间一个家；合流点附近的塔能同时打到两条路',
    w: 960,
    h: 1080,
    lanes: [PLUS_LANE_A, mirrorLane(PLUS_LANE_A, 1080)],
  },
};

/**
 * 单机可选地图的顺序（界面按这个顺序列）。
 * 联机**不用**这张表：联机地图由 coopMapDef(n) 按人数算出来（见下）。
 */
export const MAP_ORDER = ['standard', 'serpent', 'crossroads', 'gauntlet', 'swamp', 'fog', 'portal'];
// ⚠️ plus 故意不在里面：它是**模式专用地图**（选 Plus 才用），不能出现在单机选图列表里。

/**
 * 3 人局「T 形」的两条路（0.25.0，地图 1920×1440，每格 960×720）。
 *
 * 0.24.0 的 T 形是在 1920×1080 上「挤」出来的：竖笔只能塞进 960×540 的格子，
 * 于是绕了两个弯才够长（还被用户吐槽「把第三条路卷起来了」）。
 * 0.25.0 把地图放大到 1920×1440（格子 960×720），三条路都能铺开：
 *   · 上左 / 上右两条「臂」各 3100px（`COOP3_ARM_LANE`，上右是它的水平镜像）
 *   · 下中「竖笔」3140px（`COOP3_STEM_LANE`，从底边进、终点在格子顶边中点 = 地图正中）
 * 三条路等长 ≈ 每路的开火窗口一致，联机公平性靠这个。
 *
 * 塔位同样是脚本按「离路 ≥52、彼此 ≥118、覆盖最长」贪心挑的（不是手摆的）。
 */
const COOP3_ARM_LANE = {
  path: [
    { x: -20, y: 120 },
    { x: 900, y: 120 },
    { x: 900, y: 360 },
    { x: 120, y: 360 },
    { x: 120, y: 600 },
    { x: 940, y: 600 },
    /** 折向内侧角：三条路在这里汇入中央城堡 */
    { x: 940, y: 700 },
  ],
  base: { x: 940, y: 700 },
  heroSpawn: { x: 140, y: 40 },
  slots: [
    { x: 208, y: 480 },
    { x: 800, y: 240 },
    { x: 808, y: 656 },
    { x: 200, y: 240 },
    { x: 320, y: 240 },
    { x: 360, y: 480 },
    { x: 440, y: 240 },
    { x: 480, y: 480 },
    { x: 560, y: 240 },
    { x: 600, y: 480 },
    { x: 680, y: 240 },
    { x: 720, y: 480 },
    { x: 840, y: 480 },
    { x: 64, y: 472 },
  ],
};

const COOP3_STEM_LANE = {
  path: [
    { x: 140, y: 760 },
    { x: 140, y: 640 },
    { x: 820, y: 640 },
    { x: 820, y: 500 },
    { x: 140, y: 500 },
    { x: 140, y: 360 },
    { x: 820, y: 360 },
    { x: 820, y: 220 },
    { x: 480, y: 220 },
    /** 终点 = 中央城堡（格子顶边中点 = 整张地图正中） */
    { x: 480, y: 0 },
  ],
  base: { x: 480, y: 0 },
  heroSpawn: { x: 60, y: 690 },
  slots: [
    { x: 272, y: 424 },
    { x: 688, y: 288 },
    { x: 688, y: 568 },
    { x: 232, y: 568 },
    { x: 704, y: 416 },
    { x: 560, y: 272 },
    { x: 352, y: 568 },
    { x: 392, y: 416 },
    { x: 472, y: 568 },
    { x: 512, y: 416 },
    { x: 440, y: 264 },
    { x: 576, y: 112 },
    { x: 824, y: 416 },
    { x: 272, y: 696 },
  ],
};

/**
 * 联机地图生成器（阶段三；0.23.0 改成「多门 → 中央一座城」，0.24.0 给 3 人局换成 T 形）。
 *
 * 1 人 → 标准局（原样，平衡基线不动）
 * 2 人 → 直接用 Plus 的合流图（上下两路汇到中央）
 * 3 人 → **T 形**：上左、上右、下中三路汇到中央（左、右、下三个方向）
 * 4 人 → 2×2 四角：四路从外角进，向正中央汇合，四路**共用一座城堡**
 *
 * 为什么 3 人要单独排（0.24.0）：2×2 的排法在 3 人时右下角是空的，
 * 合流之后那块空地特别显眼（「怎么缺了一角」）。T 形用满画布、左右对称，
 * 三路分别从左、右、下进城，读起来是「三面来敌、共守一城」。
 *
 * 现在所有人数都是**一个门一座城**（`base` 全写成中央坐标，渲染层按坐标去重只画一座城堡）。
 *
 * **0.31.0 起这张图不再「按人数生成」**：联机是「所有人在同一张图上」，这几张图变成
 * 联机房间可以选的「多人专用大图」（`COOP_MAP_ORDER`），2 个人也能选 4 路图（更难）。
 * 每张图自带 `hpMul`：那是**几何难度**（路越长，每座塔开火时间越长 → 要抬生命）。
 * 旧的 `COOP.hpMul` 表（0.31.0 的 1.30 / 1.74 / 1.18）就下沉到这里；0.49.2 重扫后为 1.25 / 1.40 / 1.08。
 * 人数和路数不相等时由 `Game` 的公式补（见 config.js 的 `COOP.hpByRatio`）。
 *
 * @param {number} n 路数（1–4）
 */

/**
 * 扫参用：临时覆盖 coopMapDef 的几何生命倍率（0.49.2 联机曲线重扫）。
 * 正常游玩 / 测试里恒为 null；`tools/balance.mjs --coophp <值>` 会把它设成数字。
 * 与 `balance.mjs` 的 `--hpmul`（覆盖 COOP.hpByRatio）/ `--maphp`（覆盖 MAP_DEFS[x].hpMul）是同一类工具。
 */
export const COOP_GEO_HP = { override: null };

export function coopMapDef(n) {
  /**
   * 几何难度（0.31.0 从 `COOP.hpMul` 下沉到这里）。
   * 2 人图就是 Plus 的合流图（两路 1995px + 合流位，塔能打隔壁路）；
   * 3 人 T 形每路 3100px（开火时间长了 1.6 倍）；
   * 4 人四象限每路 1910px、各守一角。
   *
   * ⚠️ 0.49.2 重扫（v2.1 之后 20 波两幕 / 考题系数 / Boss 阶段化让旧值全崩）：
   *    2 人 1.30 → **1.25**（42.0% → 57.3%，300 局）
   *    3 人 1.74 → **1.40**（ 6.7% → 57.7%，300 局）
   *    4 人 1.18 → **1.08**（22.0% → 53.7%，300 局）
   * 这条曲线极陡（3 人：1.45→46.7% / 1.42→50.8% / 1.40→58.3% / 1.38→63.3%，各 120 局），
   * 所以定点后要跑 300 局复核，别再凭感觉挪。
   */
  const geoHp = COOP_GEO_HP.override ?? { 1: 1, 2: 1.25, 3: 1.4, 4: 1.08 }[n] ?? 1;
  if (n === 1) return { ...MAP_DEFS.standard, id: 'coop1', name: '合作 1 路', hpMul: geoHp };
  if (n === 2) return { ...MAP_DEFS.plus, id: 'coop2', name: '合作 2 路', hpMul: geoHp };

  /** 把一个「格子内的路」搬到全局坐标，并按需镜像；出口统一写成中央城堡 */
  const place = (lane, ox, oy, cellW, cellH, cx, cy, mirrorX = false, mirrorY = false) => {
    const fx = (x) => (mirrorX ? ox + (cellW - x) : ox + x);
    const fy = (y) => (mirrorY ? oy + (cellH - y) : oy + y);
    return {
      path: lane.path.map((p) => ({ x: fx(p.x), y: fy(p.y) })),
      base: { x: cx, y: cy },
      heroSpawn: { x: fx(lane.heroSpawn.x), y: fy(lane.heroSpawn.y) },
      slots: lane.slots.map((s) => ({ x: fx(s.x), y: fy(s.y) })),
    };
  };

  if (n === 3) {
    // T 形（0.25.0）：1920×1440，格子 960×720。上左 / 上右 / 下中，三路 ≈3100px 等长
    const CW = 960;
    const CH = 720;
    const W = CW * 2;
    const H = CH * 2;
    const cx = W / 2;
    const cy = H / 2;
    return {
      id: 'coop3',
      name: '合作 3 路（T 形）',
      w: W,
      h: H,
      hpMul: geoHp,
      lanes: [
        place(COOP3_ARM_LANE, 0, 0, CW, CH, cx, cy),
        place(COOP3_ARM_LANE, CW, 0, CW, CH, cx, cy, true),
        // 竖笔的格子横向居中，终点正好落在 W/2
        place(COOP3_STEM_LANE, W / 2 - CW / 2, CH, CW, CH, cx, cy),
      ],
    };
  }

  // 4 人：1920×1080 的 2×2 四角，右列水平镜像、下排垂直镜像
  const CW = 960;
  const CH = 540;
  const W = CW * 2;
  const H = CH * 2;
  const cx = W / 2;
  const cy = H / 2;
  const lanes = [];
  for (let i = 0; i < n; i++) {
    const col = i % 2;
    const row = Math.floor(i / 2);
    lanes.push(
      place(COOP_QUADRANT_LANE, col * CW, row * CH, CW, CH, cx, cy, col === 1, row === 1),
    );
  }

  return { id: `coop${n}`, name: `合作 ${n} 路`, w: W, h: H, lanes, hpMul: geoHp };
}

/**
 * 联机房间可选的地图（0.31.0）：4 张单机手工图 + 3 张多人专用大图。
 * 单机选图只用 `MAP_ORDER`（4 张），这里多出来的是「多路同时来怪」的大战场。
 */
export const COOP_MAP_ORDER = ['standard', 'serpent', 'crossroads', 'gauntlet', 'coop2', 'coop3', 'coop4'];

/**
 * 按 id 取地图定义（单机图 + 联机大图统一入口）。
 * `coop2/3/4` 走 `coopMapDef(n)`，其余走 `MAP_DEFS`。未知 id 返回 null（调用方决定怎么兜底）。
 */
export function resolveMapDef(id) {
  const m = /^coop([1-4])$/.exec(String(id || ''));
  if (m) return coopMapDef(Number(m[1]));
  return MAP_DEFS[id] || null;
}

/**
 * 把一条路的定义编译成运行时结构：算路径长度、每段起点累计距离、分配塔位 id。
 *
 * `rockFrom`（0.34.0）：从第几个塔位起算「岩壁」（矿坑规则）。岩壁塔位仍然有 id
 * 和坐标，只是 `build()` 会拒绝、要花金币 `excavate()` 之后才能用 ——
 * 「初始只有 6 个塔位」是这么实现的，不改任何一张地图的几何。
 */
function buildLane(laneDef, laneId, slotOffset, rockFrom = Infinity) {
  const path = laneDef.path.map((p) => ({ x: p.x, y: p.y }));
  if (path.length < 2) throw new Error(`地图路 ${laneId} 的路径至少需要 2 个拐点`);

  const segStart = [0];
  for (let i = 1; i < path.length; i++) {
    segStart.push(segStart[i - 1] + Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y));
  }
  const pathLen = segStart[segStart.length - 1];

  const slots = laneDef.slots.map((s, i) => ({
    id: slotOffset + i,
    lane: laneId,
    x: s.x,
    y: s.y,
    /** 岩壁（矿坑规则）：开凿前不能建塔 */
    ...(i >= rockFrom ? { rock: true } : {}),
  }));

  return {
    id: laneId,
    path,
    segStart,
    pathLen,
    slots,
    base: { x: laneDef.base.x, y: laneDef.base.y },
    heroSpawn: { x: laneDef.heroSpawn.x, y: laneDef.heroSpawn.y },
  };
}

/**
 * 创建一个地图实例。
 * @param {string|object} defOrId MAP_DEFS 的 key，或一份完整的地图定义
 */
export function createMap(defOrId) {
  const def = typeof defOrId === 'string' ? MAP_DEFS[defOrId] : defOrId;
  if (!def) throw new Error(`未知地图：${defOrId}`);
  if (!Array.isArray(def.lanes) || def.lanes.length === 0) {
    throw new Error(`地图 ${def.id} 至少需要 1 条路`);
  }

  const lanes = [];
  const slots = [];
  let offset = 0;
  /** 矿坑规则：每路前 `rockPerLane` 个是天然塔位，其余是岩壁 */
  const hasMine = Array.isArray(def.rules) && def.rules.includes('mine');
  const rockFrom = hasMine ? (def.rockPerLane ?? 6) : Infinity;
  def.lanes.forEach((laneDef, i) => {
    const lane = buildLane(laneDef, i, offset, rockFrom);
    lanes.push(lane);
    slots.push(...lane.slots);
    offset += lane.slots.length;
  });

  return {
    id: def.id,
    name: def.name || def.id,
    w: def.w,
    h: def.h,
    /**
     * 地图难度调节器（0.13.0）：这张图的怪物生命倍率。
     * 缺省 1（标准局与联机地图恒为 1 —— 单机平衡基线不能被地图改动影响）。
     * 为什么需要它：路径长度 / 塔位覆盖对通关率的影响是**刀刃式**的
     * （1770px → 63.7%，2840px → 100%，1150px → 2.5%），只靠调几何根本落不进
     * 「40%–75% 可玩带」，而且每次改一个塔位就会翻车。所以几何决定**节奏**，
     * 这个倍率决定**难度**，两者分开调。
     */
    hpMul: Number(def.hpMul) > 0 ? Number(def.hpMul) : 1,
    /**
     * 地图规则 id 列表（0.34.0，§10.6）。
     * **规则是地图的属性、不进快照字段**：客户端和服务器用同一份地图定义，
     * 所以规则天然一致（联机零协议改动）。至于「岩壁挖了几个」这种**运行时状态**
     * 才需要进快照（`game.excavated`）。
     */
    rules: Array.isArray(def.rules) ? [...def.rules] : [],
    /** 地图专属 Boss（0.39.0）：没写就是 null，`bossForWave` 再从 BOSS_ORDER 里按 seed 抽 */
    boss: def.boss || null,
    lanes,
    /** 全部塔位，id 全局唯一且连续（0..n-1），按路顺序排列 */
    slots,

    /** 全局塔位 id → 塔位；不存在返回 null */
    slotById(id) {
      if (!Number.isInteger(id) || id < 0 || id >= slots.length) return null;
      return slots[id];
    },

    /**
     * 某条路上距离起点 dist 处的坐标与朝向。
     * dist 超出范围时夹到两端（与重构前的行为一致）。
     */
    pointAt(laneId, dist) {
      const lane = lanes[laneId];
      if (!lane) throw new Error(`地图 ${def.id} 没有第 ${laneId} 路`);
      const { path, segStart, pathLen } = lane;
      if (dist <= 0) {
        return { x: path[0].x, y: path[0].y, dirX: 1, dirY: 0 };
      }
      if (dist >= pathLen) {
        const last = path[path.length - 1];
        const prev = path[path.length - 2];
        const d = Math.hypot(last.x - prev.x, last.y - prev.y) || 1;
        return {
          x: last.x,
          y: last.y,
          dirX: (last.x - prev.x) / d,
          dirY: (last.y - prev.y) / d,
        };
      }
      let i = 1;
      while (i < segStart.length - 1 && segStart[i] < dist) i++;
      const a = path[i - 1];
      const b = path[i];
      const segLen = segStart[i] - segStart[i - 1] || 1;
      const t = (dist - segStart[i - 1]) / segLen;
      return {
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        dirX: (b.x - a.x) / segLen,
        dirY: (b.y - a.y) / segLen,
      };
    },

    /** 把坐标限制在地图内（留边 margin） */
    clamp(x, y, margin = 16) {
      return {
        x: Math.max(margin, Math.min(def.w - margin, x)),
        y: Math.max(margin, Math.min(def.h - margin, y)),
      };
    },
  };
}
