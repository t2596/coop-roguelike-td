# HANDOFF — 项目接手入口

> **任何接手本项目的 Agent / 开发者，先读这一份，再读 `docs/CHANGELOG.md` 的最新几条。**
> 设计依据见根目录 `联机肉鸽塔防-设计文档.md`（下称「设计文档」）。

---

## 1. 项目一句话

1–4 人合作肉鸽塔防网页游戏。**当前处于阶段四：单机与联机都能完整玩一局；商店、局外成长、多英雄都已完成。**

阶段划分（详见设计文档 §12）：
1. 阶段一 单机核心循环：1 英雄、4 塔、10 波、30 张卡 ✅
2. 阶段二 肉鸽深度：羁绊、牌库锁定、辅助塔、精英词条、卡池 47 张 ✅
3. 阶段三 联机：房间、分路、同步、赠卡、观战、断线重连 ✅
4. **阶段四（已做完）** 长线：**商店 ✅、局外成长 ✅、多英雄 ✅（含专属卡）、多地图 ✅**（4 张单机图）；卡池 55 张

> 阶段一为了让「抽卡决策影响胜负」成立，已**提前实现**了利息、稀有度、精英与 Boss 波。
> 阶段二原本还包含「地图数据驱动重构」，已在 0.5.0 完成（多路 / Plus / 联机分路的地基）。
> 阶段三的联机规则**推翻了设计文档 §8.2 的两条**（资源卡 ÷N、共享基地固定 20 血），
> 原因见 CHANGELOG 0.7.0 的「数值调整」——**先读那段再改联机数值**。

---

## 2. 怎么跑

```bash
# 单机：起静态服务器后打开 http://localhost:5173
node tools/serve.mjs

# 联机：起联机服务器（同时伺服静态文件 + /ws），打开 http://localhost:5174
node server/server.mjs
```

改完代码必须跑这四道关（见 §3.0）：

```bash
node tools/selftest.mjs             # sim 逻辑断言（556 项）
node tools/balance.mjs --runs 300   # 单机无头 AI 对局，看通关率是否失衡
node tools/nettest.mjs              # 联机协议 / 防作弊（自己起服务器，70 项）
node tools/e2e.mjs                  # 真实浏览器冒烟（自己起服务器 + Chrome，155 项）
node tools/balance.mjs --coop 4     # 联机平衡（1–4 人各跑一次）
node tools/balance.mjs --runs 300 --shop off   # 关掉 AI 购物再跑一遍，用来判断商店定价是否公平
node tools/balance.mjs --runs 300 --map serpent   # 换一张地图（改地图几何 / 改 hpMul 后必跑）
```

改美术 / 特效时用这两个（**美术必须看着验收**，e2e 只验行为不看长相）：

```bash
node tools/shot.mjs --url tools/art-gallery.html --shot gallery   # 全部精灵的 SVG 画廊
node tools/shot.mjs --url index.html --bot 30000 --shot mid       # 让 bot 自动打 30 秒再截图
node tools/shot.mjs --url index.html --bot 30000 --fps 3000       # 顺便测帧率
```

无构建步骤、无第三方依赖。浏览器要求支持 ES2022 与 Canvas 2D。
`e2e.mjs` / `shot.mjs` 需要本机有 Chrome（可用环境变量 `CHROME_PATH` 指定路径）。

---

## 3. 架构铁律（不可违背）

### 3.0 四道验证关（改完代码必须全过）

| 关卡 | 命令 | 拦什么 |
|---|---|---|
| 逻辑断言 | `node tools/selftest.mjs`（587 项） | 静默逻辑错误（不报错但机制失效，如某个三元表达式返回 0） |
| 单机平衡 | `node tools/balance.mjs --runs 300 --stats [--hero <id>] [--grant/--unlock <ids>] [--map <id>] [--only <策略>]` | 数值改崩（全策略 0% 或 100%）；`--shop off` 对比商店、`--grant` 验收单组卡有没有效果、`--map` 逐张验地图 |
| **联机协议** | `node tools/nettest.mjs`（70 项） | 指令白名单、pid 伪造、跨路建塔、快照同步、商店库存、选英雄、断线重连 |
| 浏览器接线 | `node tools/e2e.mjs`（157 项） | 渲染 / 坐标换算 / 事件绑定 / 联机接线 / 商店 / 局外成长 / 英雄与地图选择 |

**`selftest.mjs` 是最重要的一道。** 本项目已经吃过一次教训：`heroAtk()` 里一个三元表达式返回了 `0` 而不是 `1`，英雄普攻伤害恒为 0、「狂热」卡永远不生效，但游戏不报错、不崩溃，只是数据悄悄不对。这种 bug 靠肉眼和试玩都很难发现，靠断言一行就能拦住。**新增机制时顺手补断言。**

**改了联机数值还要加跑** `node tools/balance.mjs --coop 1..4`——联机难度曲线和 `HP_GROWTH` 一样陡。

**⚠️ 记平衡数字必须连同「AI 指纹」一起记**（`--stats` 的最后两列）。
0.18.0 的审计证明了：通关率不是游戏的性质，是「游戏 + `balance.mjs` 里这套 AI + 这组种子」的性质——
`reserve` 一个常数能摆动 15 个点，一条抽卡偏好能摆动 28 个点。**指纹变了，数字就不可比**，
不管 `src/` 有没有动过。详见 CHANGELOG 0.18.0。

### 3.1 逻辑与渲染彻底分离

```
src/sim/      纯逻辑。不 import 任何 DOM / Canvas / window / document。
              可在 Node 里直接运行。输入 = 随机种子 + 指令序列，输出 = 状态。
src/net/      联机协议。同样不碰 DOM（Node 服务器与浏览器共用）。
src/render/   只读 sim 状态做插值渲染。不得反向修改 sim 状态。
src/ui/       DOM 界面。所有对游戏的修改必须通过 Game 暴露的指令方法。
server/       Node 服务器：WebSocket + 房间 + 静态文件。
```

**为什么**：同一套 `sim/` 要同时服务三个场景——浏览器单机、Node 服务器联机、无头平衡性模拟器。任何一处让 `sim/` 沾上 DOM，后面联机和模拟器都做不了。这是本项目最重要的技术决策。

**自查方法**：`node tools/selftest.mjs` 和 `node tools/balance.mjs` 能跑通，就说明 `sim/` 是干净的；
`node tools/nettest.mjs` 能跑通，就说明 `src/net/` 也是干净的。

### 3.2 服务器权威（阶段三已落地）

所有指令（建塔 / 升级 / 出售 / 移动英雄 / 放技能 / 选卡 / 赠卡）都是**方法调用**，不直接改状态。
指令内部做合法性校验（金币、塔位、阶段、归属）。

联机时：
- 客户端只发 `COMMANDS` 白名单里的指令，参数个数与类型都要过 `validateCommand`；
- **发起者 pid 由服务器按连接填**，消息里带什么 pid 字段都不作数；
- 客户端持有的是**副本 Game**，只被 `applySnapshot` 覆盖，**从不 tick**——改它只能骗自己。

> ✅ `window.__td` 已在 0.7.0 彻底移除，`e2e.mjs` 也改成不读任何全局对象。
> **不要为了方便测试再把权威状态挂回 window。**

### 3.3 确定性模拟

- 固定步长 `DT = 1/20` 秒，逻辑 20 tick/s，渲染用累加器解耦并做亚帧外推
- 全部随机走 `src/sim/rng.js`（mulberry32），**禁止使用 `Math.random()`**（`main.js` 里生成种子除外）
- 同样的种子 + 同样的指令序列 = 同样的结果。这是联机同步和模拟器复现的前提。`selftest.mjs` 有对应断言。
- 服务器的 `TD_SPEED` / `Room.speed` **只改墙上时钟节奏，不改 tick 步长**，所以快进不影响确定性。

### 3.4 坐标变换只有一个来源

逻辑画布尺寸取自地图（标准局 `960 x 540`，2 人联机 `960 x 1080`，3/4 人 `1920 x 1080`），实际画布比例不一定是 16:9。渲染层用 `computeXf()` 做**等比缩放 + 居中**，并提供互逆的 `toLogical()` / `toClient()`。

**任何「逻辑坐标 ↔ 屏幕坐标」的换算都必须走这两个方法**，不要自己拿 `rect.width / 960` 去算——那样在有留边时会点歪，也会漏掉联机地图尺寸不同的事实。`selftest` / `e2e` 里有互逆性断言。

### 3.5 渲染层出错不许打断主循环（0.25.2 加的硬规矩）

**背景**：0.25.2 之前，烈焰术士放大招会直接把整个游戏卡死。根因是 `drawZones` 把陨石「落地进度」
算成了负数（第三颗 `until` 在 1.25 秒后，而窗口写死 1 秒），`ctx.arc()` 收到负半径抛
`IndexSizeError`；异常从 `draw()` 冒出来，`frame()` 末尾的 `requestAnimationFrame(frame)` 没执行，
**主循环彻底断掉**——sim 和渲染在同一个循环里，所以两者一起停。见 CHANGELOG 0.25.2。

两条必须遵守的规矩：

1. **画之前先夹参数**。Canvas 的 `arc` / `ellipse` / `createRadialGradient` 对负半径是**抛异常**，
   不是忽略。任何「进度 × 尺寸」「剩余时间 / 总时长」算出来的半径、alpha、颜色分量，
   一律 `clamp(...)` 到合法区间再画。
2. **一帧的异常不许打断循环**。`main.js` 的 `frame()` 是 `try { frameBody(now) } catch { 记一笔 } finally { requestAnimationFrame(frame) }`。
   渲染崩了玩家只掉一帧，不会卡死；但**仍然 `console.error` 并累加 `canvas.dataset.frameErrors`**，
   所以 `e2e` 的「控制台无 error」照样会失败 —— 玩家不该被卡死，开发必须知道。

**「画面有没有卡死」是可断言的**：`canvas.dataset.frames` 只在**一帧完整跑完**后 +1
（纯只读镜像，和 `dataset.cam` 一个性质）。e2e 就是靠它在放大招后跨过第三颗落地来验的。

**第三条（0.27.0 踩出来的）：界面层的 `put()` 会先把签名写掉，再渲染。**
所以渲染函数里一次异常（比如 `this.el.xxx` 是 `null`）会让这个面板**永久冻在半渲染状态**，
下一帧也不会重试。改 `index.html` 的 id / 结构时，必须同时检查 `hud.js` 构造函数里的 `this.el` 映射：
**用到的节点和 id 一一对上，缺一个就是整块面板静默变空。** 0.27.0 的终局浮层就是这么坏的
（`<p class="hint end-note">` 漏了 `id="end-note"` → 标题停在默认的「胜利」、统计全空），
`e2e` 的「失败结算显示倒在了第 N 波」抓到。

---

## 4. 目录结构

```
index.html              页面骨架（开始界面 / 联机大厅 / 选卡 / 终局浮层）
src/main.js             ★ 入口：会话（本地 / 远程）、主循环、输入绑定、指令分发 dispatch()
src/sim/config.js       ★ 全部数值表：英雄、塔、怪物、波次、经济、MODES、TAGS、词条、COOP、PLAYER_COLORS
src/sim/rng.js          确定性随机数
src/sim/map.js          ★ MAP_DEFS（4 张单机图）+ MAP_ORDER + createMap(def) + coopMapDef(n)（联机 N 路地图生成）
src/sim/cards.js        ★ 58 张卡牌定义（含 tags / heroOnly / unlockTower 与 apply）+ SYNERGIES 羁绊
src/sim/game.js         ★ 状态机 + tick + 全部指令方法；多玩家、兼容访问器、贡献记账、商店
src/meta/profile.js     ★ 局外成长：星尘公式 + 存档读写（storage 注入）+ 永久解锁（不碰 DOM）
src/net/protocol.js     ★ 协议：指令白名单 + 快照序列化 / 反序列化（Node 与浏览器共用）
src/net/client.js       浏览器端 WebSocket 客户端（自动重连 + 指令回执）
src/render/renderer.js  ★ Canvas 2D 渲染：离屏背景缓存、粒子特效、塔转向、怪物状态（只读 sim 状态）
src/render/art.js       ★ 美术库：全部精灵的 SVG 路径数据 + Path2D 绘制 + svgMarkup()（界面 / 画廊共用）
src/audio/sfx.js        ★ 音效：WebAudio 合成（无音频文件），事件驱动 + 节流 + 声像 + 可选生成式音乐
src/ui/hud.js           DOM 界面：HUD / 队友面板 / 大厅 / 选卡 / 羁绊 / 终局贡献（图标用 art.js 的 svgMarkup）
src/ui/style.css        样式
server/ws.mjs           零依赖 WebSocket 服务器（手写 RFC 6455 子集）
server/room.mjs         ★ 房间：座位 / 观战 / 逻辑循环 / 指令校验 / 快照广播 / 断线重连
server/server.mjs       静态文件 + /api/rooms + /healthz + /ws
tools/serve.mjs         零依赖静态服务器（单机用）
tools/selftest.mjs      ★ sim 逻辑断言（646 项）
tools/balance.mjs       ★ 无头 AI 对局模拟器（单机 6 策略 + `--coop N` 联机 + `--map <id>` 换地图 + `--only` 只跑一个策略 + `--shop off`）
tools/nettest.mjs       ★ 联机集成测试（70 项，自己起服务器）
tools/e2e.mjs           真实浏览器端到端冒烟测试（189 项，自己起服务器 + Chrome）
tools/shot.mjs          截图 / 帧率工具（美术验收用，含单机自动打牌 bot）
tools/art-gallery.html  全部精灵的 SVG 画廊（?size=170 放大看细节）
tools/tower-showcase.html  开发工具：真实 Game + Renderer 里直接建出三座解锁塔（截图 / 特效验收，不是游戏入口）
e2e-shots/              e2e 截图输出（可随时删）
shots/                  shot.mjs 截图输出（可随时删）
docs/HANDOFF.md         本文件
docs/CHANGELOG.md       改动记录（append-only）
联机肉鸽塔防-设计文档.md  设计蓝图
```

★ = 改动频率高，改前先看 CHANGELOG。

**0.7.0 新增了 6 个文件**（`src/net/` 两个、`server/` 三个、`tools/nettest.mjs` 一个），
**0.8.0 新增了 4 个**（`src/render/art.js`、`src/audio/sfx.js`、`tools/shot.mjs`、`tools/art-gallery.html`）。
**0.9.0（商店）没有新增任何文件**：`config.js` 加表、`game.js` 加方法、`art.js` 加图标、`hud.js` 加面板。
**0.10.0（局外成长）只加了 1 个**：`src/meta/profile.js`——因为存档与成长规则既不属于 sim
（sim 的输入必须只有「种子 + 指令」，不能读 localStorage），也不属于 ui（要能在 Node 里被断言）。
**0.17.0（三座解锁塔）只加了 1 个开发工具页**（`tools/tower-showcase.html`）：三座塔要靠抽卡才到手、自动截图拍不到它们，所以单独做一个「真实 Game + Renderer」的展示页；塔本身仍然落在 `config.js` / `cards.js` / `game.js` / `art.js` / `hud.js` 里。
**0.11.0（多英雄）没有新增文件**：英雄表在 `config.js`、技能分派在 `game.js`、两个新精灵在 `art.js`、
选择器在 `hud.js`。
美术与音效各自独立成文件是刻意的：它们体量大、迭代频繁，且**不会影响任何数值**。
之后新增机制仍然优先「加字段 / 加表」而不是「加文件」，否则目录会随版本膨胀。

---

## 5. 核心概念速查

| 概念 | 说明 |
|---|---|
| 阶段 phase | `prep` 备战 → `combat` 战斗 → `settle` 结算 → `draft` 选卡 → 回到 `prep`；终局 `victory` / `defeat` |
| 指令 command | 对游戏的唯一修改入口，全部在 `Game` 类上 |
| 事件 event | sim 产生、渲染层消费的一次性表现数据（`game.events`），渲染层读完后清空 |
| 利息 | 每波结算按存款给 10%（上限 60），资源卡的价值来源 |
| 塔位 slot | 每张地图自带一组固定塔位（标准局 12 个、隘口只有 7 个）；基础塔位**上限**恒为 8，「扩建」卡 +2 |
| 稀有度 | common / rare / epic / legend，抽卡权重 60 / 28 / 10 / 2 |
| 方向 dir | hero / tower / econ，每次选卡三个方向各出 1 张 |
| 地图 map | `createMap(def)` 返回的**实例**，`Game` 持有 `this.map`。含 `w / h / lanes[] / slots[] / hpMul` 与 `slotById / pointAt(lane, dist) / clamp`。**不要 import map.js 的常量**（已全部删除）。单机用 `new Game({ map: 'serpent' })` 选图（`MAP_ORDER` 是可选列表），联机忽略这个参数、由人数生成 |
| 路 lane | 地图由路组成，每路有独立路径、塔位、出口、英雄出生点。塔位 id 全局连续，怪物与塔都带 `lane` 字段。**0.23.0 起联机 / Plus 的「出口」可以共用**：多路的 `base` 写成同一个坐标，渲染层按坐标去重只画一座城堡 |
| 模式 mode | `config.js` 的 `MODES` 表（**三个都已启用**：standard / endless / plus）。`Game({ mode })` 决定经济、波数、抽卡次数、是否无尽、几路 |
| 路数 laneCount | `game.laneCount`（0.22.0）= **地图的路数**：联机地图由人数生成，所以 = 人数；单机 Plus 用 `MAP_DEFS.plus`，所以 = 2；其余 = 1。**经济与基地血按它放大**（不是按人数）。单机多路模式用 `mode.map` 指向自己的地图并忽略 `opts.map` |
| 一人一路 | `build()` / `moveTower()` 的路限制是**玩家规则**：`playerCount > 1` 时才限制。单机 Plus 一个人守两路，两路都能建；渲染层也不再把「非本人那路」的塔位画成半透明 |
| 共用城堡 | `MAP_DEFS.plus` 的两条路 `base` 坐标相同（都在地图中央）。`renderer.drawBase()` 按坐标**去重**，所以只画一座城堡、一块血量牌 |
| 经济 econ | `game.econ = { ...ECON, ...mode.econ }`。**改经济数值改 `ECON`，Plus 的覆盖项改 `MODES.plus.econ`** |
| 标签 tag | 卡牌的 `tags` 字段，取值见 `config.js` 的 `TAGS`。**跨方向**：英雄卡和塔防卡可以带同一个标签 |
| 羁绊 synergy | `cards.js` 的 `SYNERGIES`，每个标签 2 档（门槛 2 / 3）。**按「不同卡牌」计数**，叠层不重复算。`game.tagCount` / `game.synergyTier` 是状态，`syncSynergy()` 重算并激活新档位 |
| 锁定 lock | `game.lockCard(id)`。锁定后该卡出现在后续每次 `rollDraft()` 结果里（重随也保留），直到被选走或叠满。同时只能锁 1 张 |
| 辅助塔 support | 第 5 种塔，不攻击。`SUPPORT_LEVEL` 定义各等级光环与产金；光环**取范围内最强的一座，不叠加**；产金只在 `endWave()` 结算 |
| 解锁塔 unlock | 狙击 / 电磁 / 传送陷阱**不在基础塔池里**，要先抽到解锁卡。`config.js` 的 `TOWER_UNLOCK` 是「塔 → 卡 id」，`game.unlockedTowers(pid)` 由 `owned` 派生（**不要另存 `mods` 字段**）。`build()` 会校验；建塔菜单与数字键 1–8 都读这张表。不要直接 import `TOWER_ORDER` 去画建塔菜单（那是**全部** 8 座塔，给美术画廊用的），用 `BASE_TOWER_ORDER` 或 `game.unlockedTowers()` |
| 传送陷阱 trap | 不攻击，`t.cd` 到 0 时把范围内**最靠前 `maxTargets` 个**地面敌人沿路径往回推 `push × 路径长度`。推送距离按 `t.lane` 的路径长度算；同一敌人 `TRAP_IMMUNE`（15s）内只吃一次，否则慢速怪会被永久锁在陷阱前。Boss 只推 `bossPush`（6%） |
| 瘫痪 stun | 电磁塔的 `stun` 只停移动（`m.stunUntil`），**不打断近战**——与冰塔 3 级冻结完全同义。`controlImmune` 词条的怪免疫 |
| 词条 trait | `config.js` 的 `TRAITS`。精英从 `ELITE_TRAIT_POOL` 随机挂 `ELITE_TRAIT_COUNT = 2` 个；`game.waveTraits(n)` 按波确定性生成并缓存，**预告与实际出怪一致** |
| 玩家 player | `game.players[]`，每人一套 mods / 卡牌 / 英雄 / 统计 / 路。`game.viewPid` 是当前视角，`hero` / `mods` / `owned` / `draft` 等访问器都转发到 `players[viewPid]` |
| 作用域视图 view | `game.viewOf(pid)`：卡牌 `apply` 收到的是它而不是 Game。`mods.hero/tower/build/draft` 个人，`mods.econ` + `gold` + `stats` 全队，`rerolls` 个人 |
| 路归属 lane | 只能在自己那路建塔 / 移动塔（`build` / `moveTower` 校验）。英雄不受限，可以跨路支援 |
| 共享池 shared pool | 金币、基地血量按人数 ×N（`scaleEcon` + `BASE_HP * playerCount`）。资源卡数值**不缩放**（`econDiv` 恒等） |
| 快照 snapshot | 服务器每 2 tick 广播一次；客户端 `applySnapshot(replica, snap)` 灌进副本 Game。副本从不 tick |
| 指令白名单 | `src/net/protocol.js` 的 `COMMANDS`。不在表里的一律拒绝；`setOnline` / `reset` 故意不在表里 |
| 贡献 contribution | `game.contribution()` 按 `COOP.contrib` 权重算每人得分与占比，终局用来分星尘 |
| 掉线补偿 | 掉线超过 `COOP.offlineGrace`（60s）后，该路怪物生命 ×`COOP.offlineHpMul`（0.5） |
| 精灵 sprite | `src/render/art.js` 的 `SPRITES`。每个精灵是若干**图层**，每层是一段 SVG 路径数据 + 颜色 + 可选动画（`bob` / `walk` / `sway` / `flap` / `pulse` / `spin` / `flicker`）。画到 Canvas 用 `drawSprite()`（内部缓存 Path2D），给 DOM 用 `svgMarkup()` / `towerIcon()` |
| 调色板 palette | 颜色写成 `'@main'` / `'@dark'` / `'@light'` 时从 palette 取；palette 没给就按 `main` 自动推深浅。**怪物与英雄的 `main` 由渲染层传入**（`MONSTERS[type].color` / `PLAYER_COLORS`），所以改配色只改 `config.js` |
| 塔等级外观 | 塔的 2 / 3 级不是换图，而是图层带 `lv: 2` / `lv: 3`，`drawSprite(..., { level })` 时才画出来 |
| 背景缓存 | 草地 / 土路 / 鹅卵石 / 装饰物画进一张离屏画布，每帧只 `drawImage` 一次。地图或画布尺寸变了才重画（`renderer.bg`）。装饰物按地图 id 确定性撒点，避开路 / 塔位 / 基地 / 出生点 |
| 粒子 fx | `renderer.fx` 数组，元素有 `kind`（`proj` 弹道 / `bolt` 闪电 / `ring` / `flash` / `spark` / `puff` / `sprite` / `text` / `decal` 焦痕）。全部由 `consume(events)` 生成，**只读 sim 事件，不改 sim** |
| 音效 sfx | `src/audio/sfx.js`。`Sfx.consume(events, game)` 把同一批事件翻译成音效；界面操作直接 `sfx.play(name)`。每个音效有最小间隔（节流）与全局发声上限，按事件 x 坐标做左右声像 |
| 商店 shop | `game.shop = { wave, items: [{id, stock}] }`。每个**备战阶段**刷新一次（`beginShop()`），只有备战阶段能买。货架**全队共享**（金币本来就是共享池） |
| 商品 item | `config.js` 的 `SHOP_ITEMS`。`effect` 决定结算（card 随机卡 / gear 永久装备 / slot 塔位 / reroll 重随 / hero 英雄属性），价格 = `price × 买家 mods.shop.priceMul × 通胀` |
| 秘卷 scroll | 花金币买「随机 1 张该方向的卡」，走 `applyCardTo()`，**与选卡同一条路径**（算羁绊、算已获得强化）。`scroll_any`（重铸秘卷）是**常备商品**：任意方向、永远在货架最后一行 |
| 每局限购 runLimit | 按**买家**计（`players[i].shopBought`）；货架库存（每波 1 件）负责限制总量。**`runLimit: 0` = 可反复买**，此时价格会通胀（见下一条） |
| 商店通胀 rampPerBuy | `SHOP.rampPerBuy = 0.5`：`runLimit === 0` 的商品（三种秘卷 / 两种符文 / 重铸秘卷）每买一次贵 50%。`shopPrice()` 里算，界面与 AI 都读它。**这是「金币的晚期出口」**，没有它后期 2000 金币只能烂在手里 |
| 常备商品 alwaysItems | `SHOP.alwaysItems = ['scroll_any']`。不参与随机上架、固定追加在货架最后。没有它出口就是「看运气」——实测 econ 一局只买得到 1–2 件 |
| 塔等级 level | 塔 1–4 级，`MAX_TOWER_LEVEL = 4`（0.19.0）。3 级质变从 3 级起一直生效（代码用 `>= 3`）。**第 4 级是刻意做贵的「金币出口」**：2.6× 造价换 +42%，性价比约等于新建塔的 1/4 |
| 黑市 / 打折卡 | 黑市 → 货架 4 格 + 解锁进阶商品（回响残页 / 龙心护符）；打折卡 → 自己买的价格 ×0.75 |
| 星尘 stardust | 局外成长货币。每局结算按「到达波次 / 击杀 / 无伤波次 / 通关」发放，公式在 `config.js` 的 `META.stardust`；联机按**贡献占比**分 |
| 存档 profile | `localStorage` 的 `td.profile`，读写全在 `src/meta/profile.js`（storage 由调用方注入，所以 Node 能测）。坏档一律退回空档，**不拦人进游戏** |
| 局外加成 meta | `metaBonuses(profile)` → `{ startGoldBonus, extraRerolls }`，只作为 `new Game({ meta })` 的入参。**不传就是原样**，所以 balance / 服务器不受影响 |
| 等级 level | 解锁项的已买次数。价格是数组（`META.unlocks[x].prices`），买了第 n 级就是 `prices[n]` |
| 发星尘时机 | `main.js` 的 `awardStardust()`：`phase` 变成 victory / defeat 时发，`session.awarded` 保证**每局只发一次** |
| 英雄 hero | `config.js` 的 `HEROES`（pyro / ranger / guardian），每名玩家一个。`players[i].heroId` 决定一切派生属性 |
| 英雄定义 heroDef | **所有英雄属性都要走 `game.heroDef(pid)`**，不要直接读 `HERO`（那是 pyro 的兼容别名，只留给旧代码） |
| 技能 kind | `abilities[x].kind` 决定结算：`fireball` / `firestorm`（区域魔法）/ `multishot`（多目标）/ `rain`（区域物理）/ `quake`（范围伤害+眩晕）/ `roar`（增益，不需要目标）/ `meteorStorm`（大招：沿路径连砸陨石） |
| 战吼 roar | `game.roarMul(x, y, pid)`：范围内**自己的**塔攻速倍率，取最强不叠加，与辅助塔光环同一条规则 |
| 英雄专属卡 heroOnly | 卡牌上的 `heroOnly: '<英雄id>'`，`rollDraft` 与 `rollScrollCard` 都会过滤，别的英雄不会抽到。目前共 8 张（pyro 2 / ranger 3 / guardian 3） |
| 专属卡数值 | `config.js` 的 `HERO_CARD`（箭雨减速 / 余震区域 / 重锤击晕）；卡上的 `apply` 只写 `mods.hero` 的开关与层数，结算在 `game.js` |
| 大招 ult | `abilities.r`，带 `ult: true`。三英雄各一个，**只能手动放**（键盘 R / 技能坞的 R 按钮）。冷却字段 `rCd`，技能 id → 字段的映射在 `game.js` 的 `ABILITY_CD_FIELD` |
| 技能自动施放 autoCast | `players[i].autoCast`（默认开），由 `game.autoCastStep(pid)` 在 `tick()` 的战斗分支里执行。**只放 Q / W，永不放 R**；掉线的玩家不放。指令 `setAutoCast`（参数 0 / 1） |
| 技能组 skill-dock | `index.html` 的 `#skill-dock`（`#app` 的直接子元素）+ `hud.renderSkills()`。**0.27.0 起固定在屏幕底部居中**（`left:50%` + `translateX(-50%)` + `bottom:10px`），**不再跟着英雄走** —— 0.26.0 试过跟随，实机证明操作按钮必须可预期。结构只在英雄 / 阶段 / 倒地 / 开关 / 金币（倒地时）变化时重建，冷却与复活倒计时每帧只改文本与条高（每帧重建会让正在按的那一指丢点击） |
| 倒地复活 revive | 英雄倒地时**技能坞整块换成**「复活 · N 金币」+「Ns 后自动复活」。复活按钮不在英雄芯片上（英雄可能不在视野里 / 被弹窗盖住）。`reviveCost()` 随 `reviveCount` 涨价；不买也会在 `reviveTime` 后自动复活 |
| 系统按钮 sys-menu | 右下角 `#sys`：宽屏是一排（倍速 / 暂停 / 重开 / 离开房间 / 音效 / 音乐），**≤1100px 宽或 ≤560px 高时收成一枚「⋯」**（`#btn-sys` + `#sys-panel`，点面板里的按钮或点别处自动收起）。判据用宽度 / 高度而不是 `pointer: coarse`（自动化模拟不出来） |
| 界面锚点 anchor | `main.js` 的 `syncAnchors(g, drawDt)` 每帧用 `renderer.toClient` 算出英雄脚下与选中塔位的屏幕坐标，交给 `hud.setAnchors()`。**换算只走渲染层**，不要自己拿 `rect.width / 960` 算。0.27.0 起只剩「英雄名字芯片 + 塔位弹窗」两件 |
| 抽屉 drawer | `#drawer-shop`（右缘）/ `#drawer-owned`（左缘），`hud.toggleDrawer()` 开合，两个互斥。展开状态只记在内存里（`hud.open`），不是存档 |
| 就地弹窗 ctx-pop | `#sec-context` 挂在 `#ctx-anchor` 里：选中塔位 / 塔才显示，贴在那个点右边（放不下翻到左边）。尺寸只在内容变化后量一次（`hud.needMeasure`） |
| 英雄芯片 hero-chip | 只显示头像 + 名字 + 等级（倒地时是「倒地 Ns」），**没有任何按钮**，整块 `pointer-events: none` —— 所以它压住塔位也不影响点击。≤720px 宽度下整块隐藏 |
| 终局出路 toMenu | `actions.toMenu()`（0.27.0）：终局浮层的「回主菜单 · 换英雄 / 地图」调它 —— 结束会话、地图换回当前模式的菜单背景、视角复位、隐藏技能坞、`hud.showStart()` 关掉所有浮层。联机没有这一层，终局显示「离开房间」走 `leaveRoom()` |
| 相机 cam | `renderer.cam = { z, cx, cy }`：z 是「相对刚好装下整张地图」的倍率（1–3），(cx, cy) 是画布中心对着地图上的哪一点。**只影响 `computeXf()`**，所以 `toLogical` / `toClient` 不用改就跟着缩放走 |
| 缩放 / 平移 | `renderer.zoomTo(z, clientX, clientY)` / `panClient(dx, dy)` / `resetView()` / `clampCam()`；手势层在 `main.js`（双指捏合 + 单指拖动 + 滚轮 + 复位按钮） |
| 背景缓存 | `renderer.bg = { canvas, xf, at }`：按**某一次的变换**画好，缩放 / 平移时按「旧变换 → 新变换」的差值贴上去（`draw()` 里算 `k = s / bg.xf.s`），并在 90ms 节流后按新变换重建 |
| 画布坐标镜像 | `canvas.dataset.cam = "s,ox,oy"`（每帧只在变化时写）。**只读、纯表现数据**，给 e2e 做逻辑坐标 → 屏幕坐标换算；不要往里写任何游戏状态 |
| 竖屏提示 | `#rotate-tip`，CSS 媒体查询 `(max-width: 1000px) and (orientation: portrait)` 控制显隐；点 ✕ 写 `td.rotateTip=1` 永久关闭 |
| 模式 mode | `config.js` 的 `MODES`（standard / endless 已启用；plus 仍未启用）。`Game({ mode })` 决定经济、波数、抽卡次数与是否无尽 |
| 无尽模式 endless | `MODES.endless`。`waveMax = 0` 表示**没有上限**（界面据此显示「第 N 波」、结算永不判胜利）；第 11 波起由 `game.waveGroups()` 循环模板 + 数量微涨生成，每 `bossEvery` 波补 Boss |
| 无尽星尘 | `stardustFor({ mode:'endless', wave })` 会加 `endlessPerWave × max(0, wave − 10)`；标准局不吃这条 |

---

## 6. 文档纪律（强制）

**每一次改动都必须留下文档。** 上下文被压缩、换 Agent、隔几天回来，只能靠文档重建认知。

| 改动类型 | 必须更新 |
|---|---|
| 任何代码改动 | `docs/CHANGELOG.md` 追加一条（日期 + 改了什么 + 为什么 + 影响哪些文件） |
| 新增/删除文件、改目录结构 | `docs/HANDOFF.md` §4 目录结构 |
| 改了数值 | `docs/CHANGELOG.md` 记录调整前后数值与理由 |
| 做了技术选型或架构决定 | `docs/CHANGELOG.md` 的「决策」小节，写清备选方案和放弃理由 |
| 改了玩法规则 | 设计文档对应章节 + CHANGELOG |
| 发现但没修的问题 | `docs/HANDOFF.md` §8 已知问题 |

**CHANGELOG 只追加，不删改历史条目。** 写错了就在下面补一条更正。

**条目格式**：

```markdown
## [版本] YYYY-MM-DD — 一句话标题

### 新增 / 变更 / 修复 / 决策
- 做了什么（涉及文件）
- 为什么这么做

### 验证
- 怎么确认它是对的（命令 / 现象）
```

---

### 6.1 每个阶段做完必须推到 GitHub（用户要求，2026-12-06 起）

**一个阶段 = 一次完整的「实现 + 四道验证关 + 文档」闭环。阶段做完的最后一步不是写 CHANGELOG，而是推送。**

顺序固定，不要跳步：

```bash
# 1) 四道关全过（selftest / nettest / e2e / balance 该跑的都跑）
node tools/selftest.mjs && node tools/nettest.mjs && node tools/e2e.mjs

# 2) 文档写完（CHANGELOG / HANDOFF / 设计文档 / memory 四件套）

# 3) 提交 + 推送（github.com 偶尔连不上，失败就重试一两次）
git add -A
git commit -m "<阶段标题>：<一句话成果>"
git push origin main
```

- **提交信息写「成果 + 关键数字」**，不要写「update」：例如
  `0.25.0：3 人局改成 1920×1440 T 形长路（coop3 68.7%）`。
- **推完要确认**：`git status -sb` 显示 `## main...origin/main`（无 `ahead`）。
  如果这次动了静态资源，再等 30–60 秒让 GitHub Pages 重建（`gh api .../pages/builds/latest` 看 `status: built`）。
- **一个阶段一个提交**：不要把两个阶段的改动混在一个 commit 里，那样 `CHANGELOG` 和提交历史就对不上了。
- **推不上去不是「可以不推」的理由**：先把提交留在本地，重试几次；仍然失败就在 HANDOFF §8 记一条待补推，
  下次开工第一件事就是补推。

---

## 7. 当前状态

**阶段四已做完：商店 / 局外成长 / 多英雄（含专属卡）/ 多地图全部落地。单机与联机都可以完整玩一局。**

**界面（0.26.0 重排 / 0.27.0 修位置）**：整个视口就是地图（画布铺满），界面拆成浮在地图上的小件 —— 左上状态条、
右上波次预告 + 开战按钮、右缘商店抽屉、左缘强化抽屉、**底部居中的技能坞（Q / W / R + 自动）**、
英雄脚下的名字芯片、塔位旁的建塔 / 升级 / 出售弹窗、右下系统按钮（窄屏收成一枚「⋯」）。
旧的「顶栏 + 画布 + 右侧 300px 面板」三段式已删除（`#panel` / `#panel-tabs` 不存在了）。

**一条硬规矩（0.27.0）**：**跟着实体走的只能是信息，不能是操作。** 血条 / 名字跟着英雄走是「就近阅读」；
技能按钮跟着英雄走就是「移动靶」—— 0.26.0 试过，实机反馈是「碍事」。操作按钮一律固定，
位置按拇指落点排（底部中间 = 技能，右下角 = 系统）。

**单机**：10 波 + 精英 + Boss、**8 种塔**（5 座基础塔 + 3 座抽卡解锁，均可升 **4 级**）、3 个英雄（开局选，普攻 + Q + W + R 大招）、**58 张卡**三选一（含 8 张英雄专属卡）、**4 张地图开局选**、6 条羁绊（标签跨方向，门槛 2 / 3）、牌库锁定、精英随机 2 词条 + 提前一波预告、利息、稀有度、重随 / 跳过、塔位上限、**备战阶段商店**、1×/2×/3× 变速、暂停、重开。

**联机**（1–4 人 = 1–4 路）：创建 / 加入房间（4 位房间号）、房间列表、观战、准备就绪、只能建自己那路的塔、共享金币池与基地血量、选卡同步（20s 窗口，超时自动选第一张）、赠卡、队友面板、终局贡献占比、断线凭 token 重连、掉线补偿、离开房间。

**设计决策已定稿**（2026-12-04，设计文档 v0.2）：固定塔位、固定路径、扁平矢量美术、短局（标准局 10 波 / 9–16 分钟）+ 无尽 + Plus 模式、1/2/3/4 人 = 1/2/3/4 路、**联机金币共享**。详见设计文档 §13.3 与 CHANGELOG 0.4.0。

**美术与音效（0.8.0）**：全部角色 / 塔 / 装饰 / 弹道用 SVG 路径数据重画（`src/render/art.js`），
地图换成草地 + 土路 + 装饰物并铺满整个画布（不再有黑边），加了弹道 / 爆炸 / 冰霜 / 毒雾 / 闪电 / 陨石 / 飘字 / 震屏等攻击特效，
塔会转向目标并后坐，怪物有冰冻 / 中毒 / 灼烧外观；音效全部 WebAudio 合成（`src/audio/sfx.js`），含可选的生成式背景音乐。
**美术改动不影响任何数值**——0.8.0 之后单机 300 局通关率与 0.6.0 仍然逐位相同。

**商店（0.9.0）**：每个备战阶段刷新 3 格货架（黑市 → 4 格 + 进阶商品），用金币买
「随机卡秘卷 / 全塔永久加成 / 塔位 / 重随 / 英雄属性」。货架**全队共享**，买到的归购买者；
打折卡只影响自己看到的价格。**商店常驻，不再由黑市解锁**（理由见 CHANGELOG 0.9.0「决策」）。

**局外成长（0.10.0）**：每局结束按「到达波次 / 击杀 / 无伤波次 / 通关」发星尘，
存 `localStorage` 的 `td.profile`。星尘买两项永久解锁：**起始金币 +20 ×5 级**、**重随 +1 ×3 级**。
**只在单机开局生效**——联机时服务器不持有你的存档，而且共享金币池下 +20 会变成全队 +20×N。
联机只**发**星尘（按贡献占比）。

**多英雄（0.11.0 / 0.12.0）**：三名英雄 —— 烈焰术士（范围爆发）/ 游侠（单体高 DPS）/ 守卫（控制 / 坦克）。
单机在开始界面选、联机在房间选（开局前，局中不能换），**三个都直接开放**，不用星尘解锁。
每名玩家一个英雄，技能按 `abilities[x].kind` 结算，联机 `init` 带 `heroes` 让客户端建副本。
**英雄专属卡共 8 张**（pyro 2 / ranger 3 / guardian 3），别的英雄抽不到。

**⚠️ 联机推翻了两条设计文档 §8.2 的规则**（0.7.0 实测后改的）：
资源卡数值**不 ÷N**、共享基地血量**按人数 ×N**。原因与扫参数据见 CHANGELOG 0.7.0「数值调整」。
**改联机数值前必须先读那一段**，否则会重蹈「2 人局 0% 通关」的覆辙。

**多地图（0.13.0）**：4 张单机地图 —— 标准单路（12 塔位 / 1770 路径）、蛇径（长路 2840 / 8 塔位、
塔位夹两条道）、交叉口（路径自交 / 10 塔位 / 路口能打两遍）、隘口（短路 1150 / 7 塔位）。
开始界面选图（缩略图按 `MAP_DEFS` 现画），选择记进存档。**每张图自带 `hpMul` 调难度**
（标准局与联机地图恒为 1）——几何是指数级的难度开关，只靠几何调不进可玩带，这一点和
`HP_GROWTH` / `COOP.hpMul` 一样属于「看数字不看感觉」的数值，**改地图必须跑 `balance.mjs --map <id>`**。
**联机不能选图**（固定标准单路平铺，人数 = 路数）。

**触屏 UI + 技能自动化 + 大招（0.14.0）**：
- **手机 / 平板可玩**：`#app` 不再写死 `min-width: 1180px`。≤1000px 右栏变底部抽屉 + 标签页
  （英雄 / 商店 / 强化 / 战况 + 收起），浮层改为铺满视口；`(pointer: coarse)` 下按钮 ≥ 40px、
  塔位判定 22 → 28 逻辑像素。断点与理由见 CHANGELOG 0.14.0。
- **技能坞**（画布底部的 Q / W / R + 自动开关）：技能从这里放，不再塞在右栏（手机上翻抽屉够不着）。
- **面板折叠**：点任意卡片标题收起 / 展开；窄屏还能把整块面板压成一行标签。
- **技能自动施放**（默认开，只放 Q / W）：`game.autoCastStep()` 在 sim 里跑，所以联机一致、可被测试。
- **三英雄大招**（陨石雨 / 箭雨风暴 / 天罚）：只能手动放，一局 2–3 次。
- **协议 v4**：`setAutoCast` 进白名单，快照带 `autoCast`。

**横屏提示 + 地图缩放（0.15.0）**：
- **横屏提示**：窄屏 + 竖屏时画布左上角出现「横屏操作更顺手 ✕」，关一次就记住（`td.rotateTip`）。
- **缩放 1×–3×**：双指捏合、滚轮（以光标为锚点）、放大后单指拖动平移、右下角「复位」。
  相机只改 `computeXf()`，所以 `toLogical` / `toClient` 一行没动就跟着缩放走。
- **相机操作结束后吞掉那次 click**，否则拖完地图会顺手把英雄派过去。
- **横屏手机改回左右分栏**（`≤1000px and landscape and max-height: 560px`）：底部抽屉在 844×390 上
  会把画布压成 135px 高，所以横屏走「右栏 260px + 画布占满」。
- 缩放 / 平移的交互规则与背景缓存策略见 CHANGELOG 0.15.0 与 §5「相机 cam」。

**无尽模式（0.16.0）**：
- **`MODES.endless` 已启用**：前 10 波与标准局逐位相同，第 11 波起循环复用 `WAVES` 模板 + 数量微涨，
  每 5 波补 Boss（数量随波次增加），生命继续吃 `HP_GROWTH`，**永不判胜利**（`waveMax = 0`）。
- **开始界面能选模式**（标准局 / 无尽），选择记进 `profile.mode`。联机仍是标准局。
- **星尘**：无尽超过第 10 波每波 +5（否则深层无尽反而不如标准局通关划算）。
- **实测**（100 局 balanced）：平均撑到 **12.9 波**（中位 13 / 最好 16），9.0 分钟一局。
  这是 `HP_GROWTH = 1.38` 的必然结果——金币只按波次线性涨，指数生命迟早吃掉它。

**卡池补齐：三座解锁塔（0.17.0）**：
- **狙击塔**（220 / 50 伤害 / 0.5 次每秒 / 射程 280 / 对 Boss ×2 / 3 级穿甲）、
  **电磁塔**（210 / 5 魔法 / 0.6 次每秒 / 电弧连锁 4 个 / 瘫痪 0.3s）、
  **传送陷阱**（170 / 每 15s 把最靠前 2 个敌人推回 12% 路程 / Boss 6%）。
- **先抽卡再解锁**：三张解锁卡（稀有 / 稀有 / 史诗）各带一笔 ≈ 造价的金币，
  因为塔位上限只有 8，第 6 波之后抽到「解锁」卡否则就是纯废牌（实测 -10.7 个点，补金币后恢复）。
- **解锁状态由 `owned` 派生**（`game.unlockedTowers()`），协议没动。
- 卡池 **55 → 58**，设计文档 §6.4 的 52 张原清单**全部到齐**。

**Plus 模式（0.22.0）**：单机双路（复用联机的 2 路地图），一个人守两路；4 选 1 + 4 次重随 +
稀有度 ×1.5 + 塔位 16 + 起始金币 900。`--mode plus`：混搭 68.0% / 7.1 分钟。

**三段收尾（0.19–0.21）**：金币出口 → 资源卡数值 → 塔卡工程折扣，把「纯经济流 31% → 42%」、
「纯塔防 39% → 48.7%」补齐；现在单一方向 42.0–51.7，混搭 63.7。

**技能坞固定 + 终局出路（0.27.0，纯界面，`src/sim/` 未动）**：技能坞从「跟着英雄走」改回**屏幕底部居中**，
复活按钮也搬进去（倒地时整块换成「复活 · N 金币」+ 自动复活倒计时）；窄屏系统按钮收进「⋯」；
终局浮层加「回主菜单 · 换英雄 / 地图」（联机是「离开房间」）。**平衡数字不受影响**（sim 一行未改）。

下一步：**难度收紧**（见 §8 的 balanced 爬升警告：> 70% 就必须动手），或者内容创新（新机制而不是新数值）。

**验证状态**（2026-12-06，CHANGELOG 0.27.0）：
- `selftest.mjs` **646 项**全过（643 → +3：3 人局 1920×1440 / 三路等长 3100·3140 / 每路 14 塔位）
- `balance.mjs --runs 300 --stats`（标准局，pyro）：混搭 **63.7%** / 英雄 51.7% / 羁绊 49.3% /
  塔防 48.7% / 随机 48.3% / 经济 **42.0%**
- 三座解锁塔（`--unlock`，0.17.0 量的，对照当时的 55.7%）：狙击 +7.6 / 电磁 +7.3 / 陷阱 +10.3
- `balance.mjs --mode plus --runs 300`（0.22.0 新）：混搭 **68.0%** / 塔防 74.3 / 羁绊 52.7 /
  随机 40.3 / 英雄 40.0 / 经济 18.7（8.4 分钟 / 320 击杀）
- `balance.mjs --map`（300 局 balanced）：蛇径 78.0% / 隘口 71.0% / 交叉口 48.3%（标准局 63.7%）
- `balance.mjs --coop 1..4 --runs 300`：**63.7 / 67.3 / 68.7 / 70.0%**（0.25.0 把 3 人局放大到 1920×1440 后重扫 `hpMul[3]` = 1.74）
- `balance.mjs --mode endless --only balanced --runs 100`：**12.1 波**（中位 13 / 最好 15）
- `nettest.mjs` **70 项**全过（协议没动）
- `e2e.mjs` **189 项**全过（0.27.0 从 169 → 189：技能坞贴底居中 / 英雄走开后原地不动 / 不压系统按钮 /
  「⋯」开合与技能坞让位 / 终局两条出路 / 回主菜单后换图换英雄再开一局；删掉 0.26.0 的「技能组贴在英雄脚下」）

**基线漂移已在 0.18.0 审完（结论：测量工具的问题，不是游戏回归）**。
一句话：**通关率是「游戏 + `balance.mjs` 的 AI + 种子」三者共同的性质，而 AI 从来没有版本号。**
证据：`reserve` 一个常数 → balanced 37%–69.5%；一条抽卡偏好 → 27.3% ↔ 55.7%；
`--maphp 0.95` 就把 balanced 拉回 69.0 / econ 41.0（记录是 70.3 / 45.0）。
所以「70.3 → 55.7」完全落在「工具变了」的量级里，**被抄了三遍的那组数字已退役**。
现在记录基线必须连 **AI 指纹**（`--stats` 最后两列）一起记。详见 CHANGELOG 0.18.0。

**⚠️ 0.13.0 → 0.14.0 的基线变化是「内容效应」不是回归**：把大招 CD 临时改成 9999（等于关掉）再跑，
balanced 回到 **63.0%**，与 0.13.0 的 63.7 在噪声范围内 —— 提升全部来自大招本身。
（0.18.0 在现在的底子上重测是 55.7 → 41.7，差值 14 个点，量级一致。）

**⚠️ 基线从 68.7% 变成 63.7% 是「内容效应」不是回归**：把新增的黑市 / 打折卡从卡池摘掉再跑，
6 个策略逐位回到 68.7 / 39.7 / 37.3 / 37.7 / 37.3 / 46.0。详见 CHANGELOG 0.9.0「数值调整」。
**以后新增内容改变基线时，先用这个「摘掉新内容再跑一遍」的方法分清内容效应与代码回归。**

**单机平衡形状（0.21.0）**：混搭 63.7% 最优，单一方向 42.0%（经济）–51.7%（英雄）都不是最优，
羁绊 49.3% 高于任何单一方向但不统治。**塔防（48.7%）与英雄（51.7%）已基本持平**，见 §8。

---

## 8. 已知问题与待办

**✅ 基线漂移已结案（0.18.0）：不是游戏回归，是测量工具没有版本化**

- 查过的事实：怪物 / 塔 / 经济 / 波次的数据表与设计文档**逐格一致**；0.16.0 的 556 条 selftest 断言
  在这一版仍然全过（现 587 条）；`--maphp 0.95` 就能把 balanced 拉回 69.0 / econ 41.0（记录 70.3 / 45.0），
  即两个状态大约差「5% 的等效怪物生命」。
- **但 5% 完全可能是工具造成的**：`reserve` 一个常数 → balanced 37%–69.5%；一条抽卡偏好 → 27.3% ↔ 55.7%。
  AI 从来没有版本号，而 0.14 / 0.15 / 0.16 记的是**同一组数**（后两版没重跑过）。
- **处置**：那组旧数字**退役**；基线改记为 0.18.0 的一组（含 AI 指纹）；顺手修了两个工具 bug
  （`SHOP_PREF.econ` 买从不使用的重随卷轴 → econ 14.3→27.3；联机 AI 少放一个大招 → 1–4 人 38.7/36.3/29.7/35.0
  → 55.7/55.7/65.0/65.7）。**`src/` 一个字节都没动。**
- **遗留**：5% 的等效差没能定位到具体一行（没有版本控制、没有 0.16 的备份）。要彻底分开「游戏」和「AI」，
  得有一个「固定种子 + 固定指令脚本」的基准局（不经过 AI），见下面「数值层」最后一条。

**🟡 因为审计而暴露、已经处理掉的三个缺口**
- **金币没有晚期出口 → 0.19.0 补上**：塔 4 级 + 可重复购买的商品（秘卷 / 符文，越买越贵）+
  常备「重铸秘卷」。**但出口的天花板很低**：把「钱→卡」的汇率降到 60 金币一张，econ 也只涨 0.7 个点；
  利息上限翻三倍只涨 2 个点——因为 econ 缺的是「乘区」，不是「花钱的地方」。
- **经济卡偏弱 → 0.20.0 补上**：5 张给钱卡 + 连杀奖励各提 +8~10%，纯经济流 **31.0% → 42.0%**。
  **代价与警示**：这条曲线极陡（资源卡产出 ×1.1 就差 12 个点、×2 直接 93%），
  所以以后任何影响早期金币的改动（起始金币 / 利息 / 赏金）都要重新校准这 5 张卡。
- **塔卡缺本金 → 0.21.0 补上**：每张塔卡附带「工程折扣」造价 ×0.985（可叠），纯塔防 **39.0% → 48.7%**。
  **实测过反方案**：直接发钱对混搭的加成比塔防还大（混搭也拿塔卡且不缺钱），所以选了乘在张数上的折扣。

**🟡 还没处理的缺口**
- **⚠️ 混搭在持续爬升（63.7%）**：55.7（0.17）→ 57.0（0.19）→ 59.0（0.20）→ 63.7（0.21）。
  每轮只 +2~5，四轮 +8。**约定触发线：balanced > 70% 就必须收紧难度**（`HP_GROWTH` 1.38 → 1.39，
  或先用 `--maphp` 折算要收紧多少），而不是继续加内容。
- **塔防/经济两条流现在都靠「造价便宜 / 钱多」赢，玩法仍单一**：塔防是「多建一级」，
  经济是「建塔→升级→买符文」。真正的机制差异（比如塔的形态变化、存款即战力）还没做。
- **地图难度没跟着重调**：标准 63.7% 时，蛇径 78.0 / 隘口 71.0 都偏高（0.13.0 的 `hpMul` 是按 63.7
  之前调的一次）。要做就一次统一的 `--maphp` 扫描，别一张一张改。
- **`COOP.hpMul` 已重扫到 0.25.0**（联机地图改版之后）：现在是 1 / **1.30** / **1.74** / **1.18**，
  1–4 人 **63.7 / 67.3 / 68.7 / 70.0%**。3 人局倍率特别高是因为它的路最长（3100px）。
  要动就一次只动 0.02–0.03 并重测四个数。
- **英雄之间的强度差要重测**：0.14.0 量的 pyro 70.3 / ranger 53.3 / guardian 58.0 已随旧基线一起退役。

**代码层**
- 服务器没有鉴权 / 限流 / 房间数上限，**公网部署前必须补**。
- 客户端只按「距上一份快照多久」外推，高延迟下怪物位置会有可见抖动。
- **联机星尘是客户端算 + 本地存的，可以改 `localStorage` 刷**：现阶段没有账号体系，服务器认不出人。
  **公网部署前必须改成账号 + 服务器存档**（设计文档 §11.1 原本就是这个方向）。
- **联机不应用局外加成**（只有单机吃 `meta`），玩家可能觉得「成长白买了」。
- **竖屏仍然吃亏**（0.15.0）：能放大到 3× 看细节，但整张图的战术视野只有横屏的一半，塔位密集的图建议横屏。
  缩放**不持久化**（换图 / 刷新 / 重开都回 1×），没有双击缩放 / 惯性滑动 / 缩放动画。
  缩放瞬间（手指还在动）背景按旧图放大，会略糊，松手 90ms 内恢复。
- **`:has()` 依赖**：技能组 / 英雄芯片 / 就地弹窗在浮层打开时靠 `:has(.overlay:not(.hidden))` 隐藏，需要 Chrome 105+ / Safari 15.4+；
  老浏览器上它会盖在浮层上（不影响逻辑）。
- **相机是纯客户端的**：联机时各看各的视角（这是对的），但观战看到的也是自己的视角。
- **大招只有手动**，玩家容易忘。三个英雄的强度差也大（旧基线 pyro 70.3% / ranger 53.3% / guardian 58.0%
  已于 0.18.0 退役，**要重测**）。

**局外成长层（0.10.0）**
- 只有 2 项解锁；「新卡进牌库 / 新英雄」都在等前置系统（卡池分层会改抽卡池 = 改平衡基线），
  「新地图」已随 0.13.0 做出 4 张图，但**故意没做成星尘解锁**（与「三英雄免费」一致，见 CHANGELOG 0.13.0 决策表）。
- 星尘曲线与解锁价格是**估算**的（一局约 130 点），缺真人对局样本。
- 没有「重置存档」入口（只能手动清 `localStorage`）；调试可用 `resetProfile(storage)`。
- 存档只有本地一份，**换设备 / 换浏览器 = 从零开始**。
- 成长面板没有动画，买成功只有 toast + 收银音。

**美术 / 音效层（0.8.0）**
- **浏览器要求先有用户手势才能出声**：第一次点击 / 按键之前所有音效都是空操作（`sfx.unlock()` 挂在 `pointerdown` / `keydown` 上）。所以自动化截图里听不到声音，这是预期行为。
- **背景音乐默认关**（`localStorage` 的 `td.music`），音效默认开（`td.sfx`）。音乐是简单的生成式五声音阶，够用但谈不上好听。
- 特效用 `Math.random()`（纯表现，不影响 sim 确定性），所以**同一局的两次回放特效轨迹不同**——这是刻意的，不要改成 sim 的 rng。
- 塔的朝向来自 `tracer` 事件（按坐标反查塔），**联机时如果快照丢事件，塔会保持上一次朝向**；不影响伤害。
- 怪物造型是按 `MONSTERS[type].color` 染色的：`config.js` 里改颜色会自动同步到画面，但**新增怪物类型必须同时在 `art.js` 里加 `m_<type>`**，否则那只怪会不可见（`drawSprite` 对缺失精灵是静默跳过）。
- 装饰物密度是按 42px 网格撒的，4 人局（1920×1080）会撒出很多树，低配机器上背景缓存要重画一次（约几十毫秒，只在改窗口大小时发生）。
- 音效没有做「按距离衰减」，只做了左右声像；多路地图里远处的战斗和近处一样响。

**商店层（0.9.0）**
- **AI 每局只买约 2 件**（锋刃 0.50 / 疾风 0.47 / 扩建 0.40 / 塔防秘卷 0.27 / 英雄秘卷 0.23 / 财富秘卷 0.10 件每局）：它把金币优先给建塔与升级，商店只吃「剩下的钱」。真人更可能把商店当主循环，**真人收益可能高于模拟**。
- **货架可能一波全是买不起的**（第 1 波 300 金币遇上 240/240/180 三件）。没有「保底一件便宜货」。
- **商店在右缘抽屉里**（0.26.0）：默认收起，备战阶段标签高亮 + 角标提示；点开才占地方。非备战阶段抽屉里只留一句说明。
- **打折卡只影响自己**：联机共享货架时两个玩家看到的价格不同（各自显示自己的价），这是刻意的。
- 某方向的卡全部叠满时，该方向秘卷会拒绝购买（不扣钱），但这件商品仍占着货架格子。
- 商店没有音效区分（买什么都是同一个收银音）。

**英雄层（0.11.0 / 0.12.0）**
- **游侠联机 4 人 76.3%**，略高于 45%–75% 的目标带（多目标 + 长射程 + 高攻速在 4 路棋盘上很吃香）。
- **守卫的纯英雄流只有 19.7%**：它是辅助定位，单人只玩英雄会很难（定位写在开始界面的卡片上）。
- **AI 量不出专属卡的价值**（它按方向挑卡），只能用 `--grant` 验「有没有效果」；真人价值要靠试玩。
- 专属卡共 8 张，但**分布不均**：pyro 2 / ranger 3 / guardian 3，且 pyro 的两张都在稀有 / 史诗档。
- 专属卡没有在卡面标「XX 专属」（别的英雄抽不到，标了多余，但看攻略的玩家会犯嘀咕）。
- **联机选英雄不记忆**（每次进房间默认 pyro）；单机会记进存档。
- `HERO` 兼容别名（= `HEROES.pyro`）还留着，新代码不要用。

**数值层**
- `HP_GROWTH` 曲线极陡：1.36 时各策略 86%–99%，1.40 时降到 0%–49%。**改动它必须重跑 `balance.mjs`**，凭感觉调会直接翻车。
- **`COOP.hpMul` 曲线同样极陡**：0.23.0 的新几何下 2 人局 ×1.25 是 80.5%、×1.35 是 51.0%（现在用 ×1.30 = 67.3%）。**改动必须重跑 `--coop 1..4` 全部人数，且一次只动 0.02–0.03。**
- 辅助塔数值是扫参定的（见 CHANGELOG 0.6.0「数值调整」）：最初 15% 光环 / 25 金币时，AI 建辅助塔反而比不建低 2–12 个百分点，因为塔位上限 8 才是紧约束。**再调辅助塔数值前先读这条。**
- **商店商品价格也是扫参定的**（CHANGELOG 0.9.0）：定价目标是「一件商品 ≈ 同等金币的塔」，用 `--shop off` 对比开关商店的通关率来验证公平性。**改价格或商品效果必须重跑两种模式。**
- 平衡数据全部来自 AI。AI 的建塔位置按覆盖率最优选、英雄操作粗糙、不会用锁定、**不会跨路支援也不会赠卡**，真人实际难度可能与模拟不符（联机因此刻意调得略偏易）。
- **⚠️ 通关率是「游戏 + AI + 种子」共同的性质**（0.18.0 的教训）：AI 的 `reserve` 一个常数能摆动 15 个点，
  一条抽卡偏好能摆动 28 个点。**记数字必须连 `--stats` 的 AI 指纹、`--runs`、`--seed`、`--only` 一起记**，
  否则半年后没人能判断「是游戏变了还是工具变了」。
- **缺一个「AI 无关」的基准局**：现在所有平衡数据都要经过 AI，于是「游戏难度」和「AI 强弱」永远缠在一起。
  想彻底分开，得写一个「固定种子 + 固定建塔脚本 + 不用 AI」的基准（例如固定 8 塔摆位，量 10 波结束时剩余基地血），
  它的数字才是纯粹的游戏难度。**这是 0.18.0 留下的最大工具缺口。**

**玩法层**
- **联机没有匹配 / 好友系统**：房间号要手动发给队友。
- **联机不支持中途加入**（只能观战）。这是有意的：中途加入会破坏「每人一路」的资源模型。
- **卡池已补齐到 58 张**（0.17.0）：设计文档 §6.4 那张按单英雄算的 52 张清单**全部到齐**，
  多出来的 6 张是多英雄之后补的专属卡。三座解锁塔（狙击 / 电磁 / 传送陷阱）的**塔信息面板与 3 级质变**
  只在 selftest 里验过数值，没有 e2e / 截图覆盖（解锁要走真实抽卡，e2e 拿不到稳定牌序）。
- **三座新塔不在自动截图里**：`tools/shot.mjs` 的 bot `types` 列表还是基础 5 塔，要拍新塔得先让 bot 抽到解锁卡
  （或者给 bot 加一个「直接建」的调试入口——注意不要往 `window` 上挂游戏状态）。
- **Plus 模式（0.22.0 已做）**：单机双路，用**模式专用地图** `MAP_DEFS.plus`（「两路出怪、中间一个家」，
  960×1080，两路各 1995px / 各 13 塔位，合流到中央唯一一座城堡）。
  `--mode plus --runs 300`：混搭 **68.0%**（8.4 分钟）。**地图演示 [`shots/plus-mode.png`](shots/plus-mode.png)。**
  ⚠️ 两路天然惩罚单英雄流（40.0%）与纯经济流（18.7%），塔卡在 Plus 里最值钱（74.3%）——见 CHANGELOG 0.22.0。
  ⚠️ **第一版曾经直接复用联机的 `coopMapDef(2)`，那是「两个门 + 两个家」（一人守一路的形状），单机看起来是错的。**
- **联机地图（0.23.0 → 0.25.0）**：`coopMapDef(n)` 现在都是「多门 → 中央一座城」。
  1 人 = 标准局；**2 人 = Plus 合流图**；**3 人 = T 形 1920×1440**（上左 / 上右 / 下中，每路 ≈3100px / 14 塔位，
  竖笔从底边进）；**4 人 = 2×2 四角汇聚**。所有路 `base` 都写成地图中央 → 渲染层去重只画一座城堡。
  演示：`tools/map-preview.html?coop=3`（开发页）与 [`shots/map-coop3-1440.png`](shots/map-coop3-1440.png)。
  `--coop 1..4 --runs 300` → 63.7 / 67.3 / 68.7 / 70.0%。
- **相机（0.25.0）**：默认「全图」，但**塔精灵不到 20 CSS px 时开局自动放大**（`renderer.defaultViewFor`，
  上限 4×）；联机对焦自己那路、单机对焦地图中心；`SLOT_HIT` 按绝对缩放折算（屏幕空间容差）；
  放大后画布外的漏怪有**边缘箭头**（每路一个 + 数量）。桌面行为完全没变。
- **多地图只在单机生效**：联机固定用 `coopMapDef(n)` 生成的合流图。另外三张图**只在 pyro 上调过**，
  ranger / guardian 的地图胜率没测（英雄权重在长图 / 短图上不一样，隘口尤其可疑）。
- **无尽模式（0.16.0 已做）的边界**：只跑到 ~12 波（`HP_GROWTH` 是硬约束，地图只影响每波长短、
  不影响能撑几波：0.16.0 量的是标准 12.9 / 蛇径 13.1 / 隘口 11.4，0.17.0 在漂移后的底子上是 12.0）；
  **联机不能开无尽**；无尽没有排行榜 / 历史最好成绩；无尽终局文案没被 e2e 覆盖（跑一局太久）。
- **阶段四已全部完成**（商店 / 局外成长 / 多英雄 / 多地图），**无尽模式也做完了**（0.16.0），
  **卡池也补齐了**（0.17.0），**Plus 模式也做完了**（0.22.0）。三段「阶段四」收尾（经济 / 塔卡 / Plus）之后
  **下一次只该做「难度收紧」或内容创新，不要再加数值型内容**（见 §8 的 balanced 爬升警告）。
- 剩余待定项（设计文档 §13.2）：无尽要不要给单独的
  生命曲线（现在沿用 `HP_GROWTH`，所以只撑到 ~12 波）。
  **联机怪物生命的人数倍率已在 0.7.0 定稿**（1 / 1.04 / 1.07 / 1.11），但 0.21.0 实测 1–4 人
  是 63.7 / 64.3 / 74.3 / 66.3%（都在 45–75 带内，3 人偏上限）。
- 羁绊按「不同卡牌」计数，界面已标注，但新手可能仍会误以为叠层也算。
- 辅助塔光环范围固定画成虚线圈，辅助塔多了会互相遮挡；可以改成只在选中时画。

**界面（0.27.0 之后）**
- **窄屏的「⋯」是权宜之计**：倍速 / 暂停 / 重开 / 音效 / 音乐在手机上都是低频操作，
  下一步应该只留倍速 + 暂停，其余进一个「设置」浮层。
- **底部技能坞会盖住地图最下面一条**（横屏手机约 74px；桌面上正好在地图留边里）。
- **英雄倒地时技能坞的复活态没有自动化覆盖**：要让英雄确定性死亡，得先在 sim 里留一个「造成伤害」的
  测试入口，或者加一个 `tools/` 探针页。0.27.0 用探针（3× 不建塔 + 自动选卡，标准局 170s / 无尽 240s）
  都没等到英雄死亡 —— 烈焰术士自动施放太能打（5 波内杀 41–47 只）。**改这段代码要人工验一次。**
- **终局浮层在 390×844 上要滚动**才能看完（7 项统计 + 两个按钮 + 说明）。

---

## 9. 发布 / 部署（2026-12-06）

| 项 | 值 |
|---|---|
| 仓库 | <https://github.com/t2596/coop-roguelike-td>（**公开**，MIT） |
| 在线试玩 | <https://t2596.github.io/coop-roguelike-td/>（GitHub Pages，`main` 分支根目录，静态托管） |
| 默认分支 | `main`（首次提交 `a441ad3`） |

**Pages 只能跑单机**：它只托管静态文件，没有 `/ws` 与 `/api/rooms`。
联机必须有人起 `node server/server.mjs`（默认 5174），把地址发给队友。

**仓库里有什么 / 没什么**：`src/ server/ tools/ index.html docs/ README.md LICENSE` 等都进仓库；
`shots/`（16.7MB 截图）、`e2e-shots/`、`.workbuddy/`（工具状态）由 `.gitignore` 排除，
README 用的 7 张图压到 JPEG 放在 `docs/images/`（共 0.87MB）。`.gitattributes` 统一 LF。

**这台机器上的两个坑**（下次推代码直接看这里）：

1. `~/.ssh/config` 的 ACL 不对（`ssh` 报 *Bad owner or permissions*），所以 SSH 走不通；
   当前用的是 **gh CLI 的 HTTPS 凭据**（`gh auth login --web` 设备码，存在 keyring 里）。
   `gh` 是 `winget install GitHub.cli --scope user` 装的，路径在
   `%LOCALAPPDATA%\Microsoft\WinGet\Packages\GitHub.cli_*\bin\gh.exe`（新开的 shell 才在 PATH 里）。
2. **`github.com` 偶尔连不上**（`curl https://github.com` 超时、`git push` 报
   *Failed to connect to github.com port 443*），但 `api.github.com` 与 `*.github.io` 通常还通。
   遇到就**直接重试一两次**——实测第二次就成功，不需要改任何配置。

**改完代码怎么发**：

```bash
git add -A && git commit -m "..."     # 提交信息写成果 + 关键数字
git push origin main                  # 失败就重试；Pages 会在 30–60 秒内自动重建
```

> 📌 **这是每个阶段的最后一步，不是可选项**——规则见 §6.1。推完用 `git status -sb` 确认没有 `ahead`。

---

## 10. 常见改动入口

| 我想… | 去改 |
|---|---|
| 调塔 / 英雄 / 怪物数值 | `src/sim/config.js` |
| 改难度曲线 | `src/sim/config.js` 的 `HP_GROWTH`，**改完必须跑 balance** |
| 加一张卡 | `src/sim/cards.js`（加定义 + `tags` + `apply`），并给 `selftest.mjs` 补断言 |
| 加 / 改一条羁绊 | `src/sim/cards.js` 的 `SYNERGIES`（`apply`）+ `config.js` 的 `SYNERGY_FX`（数值） |
| 加一个标签 | `config.js` 的 `TAGS` + `cards.js` 的 `SYNERGIES`，并给至少「最高门槛」张卡打上这个标签（selftest 会检查） |
| 加一个词条 | `config.js` 的 `TRAITS`（`apply` 改怪物实例）+ `ELITE_TRAIT_POOL` |
| 调辅助塔 | `config.js` 的 `SUPPORT_LEVEL` 与 `TOWERS.support.range`，**改完必须跑 balance** |
| **调塔的等级上限 / 第 4 级** | `config.js` 的 `MAX_TOWER_LEVEL`，以及 `TOWER_LEVEL_MUL` / `TOWER_LEVEL_RANGE` / `TOWER_UPGRADE_COST`（**三个数组必须一起扩**，少一个会让 `towerStats` 读到 `undefined` → NaN 伤害）。3 级质变靠 `t.level >= 3` 延续。改完跑 `balance` |
| **调商店通胀 / 常备商品** | `config.js` 的 `SHOP.rampPerBuy`（每买一次涨多少）与 `SHOP.alwaysItems`（常备哪几件）。加常备商品要同步改 `hud.renderShop` 的行数逻辑与 `selftest`/`e2e` 的格数断言（现在是 `baseSlots + alwaysItems.length`）。**这是「金币的晚期出口」**，改之前先读 CHANGELOG 0.19.0 的四条反例 |
| **调塔卡的工程折扣** | `config.js` 的 `TOWER_CARD_COST_MUL`（默认 0.985，每张塔卡乘一次）。**改完只跑 `--only tower,balanced` 就够快**，但要连 `TRADE-OFF` 一起看：这个折扣同时影响「廉价建材」「扩建图纸」「4 级塔」三个系统，混搭也会吃到（它同样拿塔卡）。发钱方案（`TOWER_CARD_FUNDS`）实测对混搭更有利，已经试过并放弃，见 CHANGELOG 0.21.0 |
| **看一张地图长什么样** | `tools/map-preview.html?coop=3` / `?mode=plus` / `?map=serpent`（开发页，真实 `Game` + `Renderer` 画静态地形与塔位）。**加 `&zoom=3&spawn=0.62,0.9` 还能验「放大后画布外的危险指示」**。联机地图是按人数算的，**别靠脑补**——0.22.0 就是因为脑补几何返工过一次 |
| **调相机 / 初始倍率** | `src/render/renderer.js` 的 `TOWER_PX`（34）、`READABLE_PX`（20）、`ZOOM_MAX`（4）、`defaultViewFor()`、`focusFor()`。改完**桌面（z=1）行为必须不变**，跑 `e2e` 验「桌面开局不自动放大」+ 手机段「窄屏开局自动放大」 |
| **加一座塔** | `config.js` 的 `TOWERS` 加一条（`cost / dmg / rate / range / dmgType / canHitFlying`，不攻击的塔用 `dmg: 0, rate: 0` + 自己的字段如 `cd`）→ 放进 `TOWER_ORDER`（**要在建塔菜单里出现就同时加进 `BASE_TOWER_ORDER`**）→ `TOWER_LV3` 加 3 级质变 → `towerStats()` 加派生字段 → `towerAttack()` 加 `t.type` 分支（或像陷阱那样单独一个方法）→ `art.js` 加 `t_<type>_base` / `t_<type>_top` 精灵与 `SPRITE_GROUPS` → `hud.js` 的塔信息面板加行 → selftest 补断言 |
| **加一张解锁卡（新塔靠抽卡到手）** | `cards.js` 加一条卡（`unlockTower: '<塔id>'`）→ `config.js` 的 `TOWER_UNLOCK` 加映射 → **`apply` 里给一笔 ≈ 造价的金币**（塔位上限 8，第 6 波后抽到解锁卡否则是废牌，实测 -10.7 个点）。解锁状态由 `owned` 派生，**不要往 `mods` 里再存一份**。验收：`balance.mjs --unlock <塔>` 看塔的强度、`--grant <卡id>` 看整张卡 |
| **改 `balance.mjs` 的 AI / 记新的平衡基线** | 改完先跑 `--runs 300 --stats`，把 **AI 指纹**（最后两列）和通关率一起记进 CHANGELOG；指纹变了就说明「数字不可与旧版本比较」。诊断用 `--trace <策略>`（逐波均值）看「从第几波开始崩」。**别直接把上一版那 6 个数抄下来**——0.17.0 的漂移就是这么来的 |
| **调传送陷阱** | `config.js` 的 `TOWERS.trap`（`cd` / `push` / `bossPush` / `maxTargets`）+ `TRAP_IMMUNE`。**两个旋钮都要看**：`push` 决定单次效果，`maxTargets` 决定一次影响几个；第一版「一推一片」把一局从 6.6 分钟拉到 15.9 分钟（见 CHANGELOG 0.17.0）。改完跑 `balance.mjs --unlock trap` |
| **调商店价格 / 商品数值** | `config.js` 的 `SHOP_ITEMS`，**改完必须跑 `balance.mjs` 与 `balance.mjs --shop off` 两种** |
| **调英雄数值 / 技能** | `config.js` 的 `HEROES`；**改完必须跑 `balance.mjs --hero <id>`，而且三个英雄都要跑** |
| **加一个英雄** | `config.js` 的 `HEROES` 加一条（含 `abilities` 里两个技能的 `kind`）→ `HERO_ORDER` 加 id → `art.js` 加 `hero_<id>` 精灵 → `kinds` 若需要新机制则在 `game.js` 的 `cast()` 加 `case` → selftest 补断言 |
| **给某个英雄加专属卡** | `cards.js` 里给卡加 `heroOnly: '<id>'`（`rollDraft` / `rollScrollCard` 会自动过滤）；需要新机制就加 `config.js` 的 `HERO_CARD` 数值 + `mods.hero` 字段 + `game.js` 里读它 |
| **调星尘公式 / 解锁价格** | `config.js` 的 `META`（`stardust` / `unlocks`）；改了等级数要同时想 `PROFILE_VERSION` 迁移 |
| **加一项局外解锁** | `config.js` 的 `META.unlocks` 加一条（`prices` / `step` / `fmt`）→ `src/meta/profile.js` 的 `metaBonuses()` 加分支 → `game.js` 里消费这个加成 → `hud.js` 的 `renderMeta()` 不用改（它读表）|
| **改存档结构 / 加字段** | `src/meta/profile.js` 的 `emptyProfile` / `normalizeProfile`，并**升 `PROFILE_VERSION`**；`normalizeProfile` 必须能吃掉老档 |
| **加一件商店商品** | `config.js` 的 `SHOP_ITEMS` 加一条（含 `effect` / `price` / `runLimit` / `icon`）→ `game.js` 的 `applyShopItem()` 加对应 `effect` 分支 → `art.js` 加图标（或复用 `i_scroll` 这类现成图标）→ `selftest.mjs` 补断言 |
| **改商店规则 / 货架刷新** | `game.js` 的「商店」段（`beginShop` / `shopEligible` / `shopPrice` / `buyShopItem`）；**改完跑 nettest（快照字段）** |
| 改波次编排 | `src/sim/config.js` 的 `WAVES` |
| 加一个新阶段 / 新机制 | `src/sim/game.js` |
| 改画面表现 | `src/render/renderer.js` |
| **改 / 加一个角色或塔的造型** | `src/render/art.js` 的 `SPRITES`（加图层 = 加一段 SVG 路径）。改完用 `node tools/shot.mjs --url tools/art-gallery.html --shot gallery` 看效果 |
| **改 / 加攻击特效** | `src/render/renderer.js` 的 `consume(events)`（事件 → 粒子）+ `drawFx`（粒子怎么画）。**不要为了特效改 sim 事件** |
| **改 / 加音效** | `src/audio/sfx.js` 的 `SOUNDS` 表（合成参数）+ `consume()` 的事件映射；界面音在 `src/main.js` 的 `actions` 里 `sfx.play()` |
| 改界面布局 | `src/ui/hud.js` + `src/ui/style.css` + `index.html`。**0.26.0 起没有右栏了**：整个视口就是地图，界面是浮在地图上的小件（见 §5「界面锚点 / 抽屉 / 就地弹窗」）。位置由 `main.js` 的 `syncAnchors()` 每帧算好交给 `hud.setAnchors()`。**0.27.0 起操作按钮一律固定**（技能坞底部居中、系统按钮右下；跟着英雄走的只有名字芯片）——别再把按钮挂到跟随锚点上。改完用 `shot.mjs --size 390x844` / `--size 844x390` / 默认桌面各看一眼，并跑 `e2e.mjs`（有一整节手机视口断言） |
| **改 / 加一个技能或大招** | `config.js` 的 `HEROES[x].abilities`（`kind` 决定结算，`ult: true` 会变成手动大招）；新 `kind` 要在 `game.js` 的 `cast()` 加分支。**改完跑三个英雄的 `balance.mjs --hero <id>`** |
| **改自动施放的规则** | `game.js` 的 `autoCastStep(pid)`。它现在是「好了就放」，**别让它开始判断局势**——那就变成 AI 了，难度与平衡都会被悄悄改掉（见 CHANGELOG 0.14.0 决策表） |
| **改缩放 / 手势** | `renderer.js` 的 `cam` / `zoomTo` / `panClient` / `clampCam`（数学都在 `computeXf`）+ `main.js` 的手势层。**别在 UI 层另算一套坐标**——`toLogical` / `toClient` 是唯一的坐标入口，缩放必须从 `computeXf` 走进去。改完跑 `e2e.mjs`（有「放大后点塔位仍然点中」这条断言兜底） |
| 加一个新指令 | `src/sim/game.js` 加方法 → `src/main.js` 的 `actions` 加回调 → `hud.js` 加按钮 |
| 改地图 / 加路径 / 改塔位 | `src/sim/map.js` 的 `MAP_DEFS`（**加地图只加一条定义，不要改 `createMap`**，然后在 `MAP_ORDER` 里自然出现并出现在选图界面）；联机地图改 `coopMapDef(n)`。**改完必须跑 `node tools/balance.mjs --map <id> --runs 300`**，几何对通关率是指数级的 |
| 调某张图的难度 | 改那张图的 `hpMul`（1 = 标准局难度，越小越难）。不要靠挪塔位来调难度——几何一变，之前的数据全部作废 |
| 地图缩略图 / 选图界面 | `src/ui/hud.js` 的 `renderMapPick` + `mapThumb`（按 `MAP_DEFS` 现画 SVG，加地图不用补图） |
| 加一个模式 / 改 Plus | `src/sim/config.js` 的 `MODES`（`enabled: true` 前先确认玩法已实现，见 §8）。新模式会自动出现在开始界面的模式选择里（`MODE_ORDER`）。**多路模式只要写 `lanes: N`**（0.22.0）：`Game` 会自动用 `coopMapDef(N)` 建图、按路数放大经济与基地血、忽略 `opts.map`。改完跑 `balance.mjs --mode <id>` |
| **改无尽模式** | `game.js` 的 `waveGroups(n)`（`n > WAVES.length` 的分支）+ `MODES.endless.bossEvery`；生命曲线**故意沿用 `HP_GROWTH`**，改它等于改标准局基线。验收看 `balance.mjs --mode endless` 的「均 / 中位 / 最好」 |
| 调模式的经济 / 难度 | `src/sim/config.js` 的 `MODES[x].econ` / `monsterHpMul` / `rarityBoost`；**标准局改 `ECON`** |
| **加一条联机指令** | `src/sim/game.js` 加方法（带 `pid` 形参）→ `src/net/protocol.js` 的 `COMMANDS` 加白名单（**改了快照字段就升 `PROTOCOL_VERSION`**）→ `src/main.js` 的 `actions` 加回调 → `hud.js` 加按钮 → `nettest.mjs` 补断言 |
| **改联机数值 / 联机地图** | 数值在 `src/sim/config.js` 的 `COOP`；地图在 `src/sim/map.js` 的 `coopMapDef` + `COOP_QUADRANT_LANE`。**两者强耦合**：改几何必须重扫 `balance.mjs --coop 1..4`（0.23.0 因为改成合流图，四个倍率全换了）。先读 CHANGELOG 0.23.0 |
| **改服务器 / 房间逻辑** | `server/room.mjs`（座位、循环、指令校验、广播）；改完跑 `nettest.mjs` |
| **改协议 / 快照字段** | `src/net/protocol.js` 的 `buildSnapshot` 与 `applySnapshot` **必须同时改**，否则客户端副本会缺字段 |

**加新机制的推荐顺序**：先在 `sim/` 实现 → `selftest.mjs` 补断言 → `balance.mjs` 确认没破坏平衡 → 再接渲染和界面。顺序反了容易做出「界面能点但逻辑没生效」的东西。

**加新卡的检查清单**：`id` 唯一 → `dir` / `rarity` / `max` 合法 → `tags` 里的标签都在 `TAGS` 里且不重复 → `apply` 只改 `g.mods`（资源卡可以额外加 `g.gold` 与 `g.stats.goldEarned`）→ 跑 `selftest.mjs`。
