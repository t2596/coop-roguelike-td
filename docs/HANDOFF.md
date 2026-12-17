# HANDOFF — 项目接手入口

> **任何接手本项目的 Agent / 开发者，先读这一份，再读 `docs/CHANGELOG.md` 的最新几条。**
> 设计依据见根目录 `联机肉鸽塔防-设计文档.md`（下称「设计文档」）。

---

## 1. 项目一句话

1–4 人合作肉鸽塔防网页游戏。**当前版本 0.52.0**：单机与联机都能完整玩一局；**v2.1 深度扩展已全部落地**；
**0.51.0 落地了塔的专精分支（§4.8）**（协议 v16）；**0.52.0 落地了配方塔专精变种（§4.8.9，协议 v17）**——
5 张普通配方共 20 个源专精组合、经典回退、拆解清除并还原、HUD 预览与双宝石徽标。波次契约（§7.7）仍是设计稿，尚未实现。
（融合 / 配方 / 考题 / 遗物 / 重铸 / 地图规则 / 20 波两幕 / 88 张卡）。

阶段划分（详见设计文档 §12）：
1. 阶段一 单机核心循环：1 英雄、4 塔、10 波、30 张卡 ✅
2. 阶段二 肉鸽深度：羁绊、牌库锁定、辅助塔、精英词条、卡池 47 张 ✅
3. 阶段三 联机：房间、分路、同步、赠卡、观战、断线重连 ✅
4. **阶段四（已做完）** 长线：**商店 ✅、局外成长 ✅、多英雄 ✅（含专属卡）、多地图 ✅**（4 张单机图）；卡池 55 张
5. **v2.1 深度扩展（0.33–0.49，已全部实现）**：塔的融合 ① / 地图规则 ② / 敌人机制 + 考题 ③ / 配方 + 锻造卡 + 遗物 + 重铸 ④ / 20 波两幕 + 卡池 94 ⑤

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
node tools/selftest.mjs             # sim 逻辑断言（1252 项）
node tools/balance.mjs --runs 300   # 单机无头 AI 对局，看通关率是否失衡
node tools/nettest.mjs              # 联机协议 / 防作弊（自己起服务器，113 项）
node tools/e2e.mjs                  # 真实浏览器冒烟（自己起服务器 + Chrome，296 项）
node tools/balance.mjs --coop 4     # 联机平衡（1–4 人各跑一次）
node tools/balance.mjs --coop 3 --coophp 1.4 --runs 200   # 扫联机大图几何倍率（0.49.2，--maphp 够不着生成图）
node tools/balance.mjs --coop 3 --map standard --hpmul 1.8 --runs 200   # 扫 COOP.hpByRatio（人数 ≠ 路数）
node tools/balance.mjs --runs 300 --shop off   # 关掉 AI 购物再跑一遍，用来判断商店定价是否公平
node tools/balance.mjs --runs 300 --map serpent   # 换一张地图（改地图几何 / 改 hpMul 后必跑）
node tools/balance.mjs --boss brood --only balanced --runs 150   # 单独量某只 Boss 的强度
```

改美术 / 特效时用这两个（**美术必须看着验收**，e2e 只验行为不看长相）：

```bash
node tools/shot.mjs --url tools/art-gallery.html --shot gallery   # 全部精灵的 SVG 画廊
node tools/shot.mjs --url index.html --bot 30000 --shot mid       # 让 bot 自动打 30 秒再截图
node tools/shot.mjs --url index.html --bot 30000 --fps 3000       # 顺便测帧率
# 0.32.0：直接摆出「眩晕三态 + 特效样本」，配合 freeze=1 截第一帧（最亮的一瞬间）
node tools/shot.mjs --url "/tools/map-preview.html?map=gauntlet&stun=ice,shock,bash&slow=1&freeze=1&zoom=1.45" --shot stun-all
node tools/shot.mjs --url "/tools/map-preview.html?map=standard&fx=1&freeze=1" --shot fx
```

无构建步骤、无第三方依赖。浏览器要求支持 ES2022 与 Canvas 2D。
`e2e.mjs` / `shot.mjs` 需要本机有 Chrome（可用环境变量 `CHROME_PATH` 指定路径）。

---

## 3. 架构铁律（不可违背）

### 3.0 四道验证关（改完代码必须全过）

| 关卡 | 命令 | 拦什么 |
|---|---|---|
| 逻辑断言 | `node tools/selftest.mjs`（1252 项） | 静默逻辑错误（不报错但机制失效，如某个三元表达式返回 0） |
| 单机平衡 | `node tools/balance.mjs --runs 300 --stats [--hero <id>] [--grant/--unlock <ids>] [--map <id>] [--only <策略>] [--boss <id>]` | 数值改崩（全策略 0% 或 100%）；`--shop off` 对比商店、`--grant` 验收单组卡有没有效果、`--map` 逐张验地图、`--boss` 单只 Boss 的强度 |
| **联机协议** | `node tools/nettest.mjs`（113 项） | 指令白名单、参数类型、pid 伪造、跨路建塔、快照同步、商店库存、选英雄、拆解 / 跨人融合 / 遗物与重铸 / 专精选择指令、断线重连 |
| 浏览器接线 | `node tools/e2e.mjs`（296 项） | 渲染 / 坐标换算 / 事件绑定 / 联机接线 / 商店 / 局外成长 / 英雄与地图选择 / 融合拆解 / 跨人融合弹窗 / 遗物三选一 / 卡重铸 / Boss 掉落 / 专精面板与移动端 / 配方变种面板 |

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
src/sim/map.js          ★ MAP_DEFS（7 张单机图 + Plus 图）+ MAP_ORDER + createMap(def) + coopMapDef(n)（多人专用大图）+ COOP_MAP_ORDER + resolveMapDef(id)（单机/联机统一入口）
src/sim/cards.js        ★ 88 张卡牌定义（含 tags / heroOnly / unlockTower / 锻造卡 与 apply）+ SYNERGIES 羁绊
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
tools/selftest.mjs      ★ sim 逻辑断言（1252 项）
tools/balance.mjs       ★ 无头 AI 对局模拟器（单机 6 策略 + `--coop N` 联机 + `--map <id>` 换地图 + `--only` 只跑一个策略 + `--shop off`）
tools/nettest.mjs       ★ 联机集成测试（113 项，自己起服务器）
tools/e2e.mjs           真实浏览器端到端冒烟测试（296 项，自己起服务器 + Chrome）
tools/shot.mjs          截图 / 帧率工具（美术验收用，含单机自动打牌 bot）
tools/art-gallery.html  全部精灵的 SVG 画廊（?size=170 放大看细节）
tools/art-v21-draft.html  v2.1 深度扩展的**美术草案**（历史页：条目已在 0.36–0.39 搬进 src/render/art.js）
tools/tower-showcase.html  开发工具：真实 Game + Renderer 里直接建出三座解锁塔（截图 / 特效验收，不是游戏入口）
tools/hud-harness.html   开发工具：真实 Game + 真实 Hud 的测试台（e2e 用它验遗物三选一 / 卡重铸 / Boss 掉落）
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
| 地图 map | `createMap(def)` 返回的**实例**，`Game` 持有 `this.map`。含 `w / h / lanes[] / slots[] / hpMul / rules` 与 `slotById / pointAt(lane, dist) / clamp`。**不要 import map.js 的常量**（已全部删除）。单机用 `new Game({ map: 'serpent' })` 选图（`MAP_ORDER` 是可选列表）；**0.31.0 起联机也认这个参数**，由房间的 `map` 决定（`COOP_MAP_ORDER` = 4 张手工图 + 3 张多路大图），`resolveMapDef(id)` 负责把 `coop2/3/4` 解析成生成图 |
| 路 lane | 地图由路组成，每路有独立路径、塔位、出口、英雄出生点。塔位 id 全局连续，怪物与塔都带 `lane` 字段。**0.23.0 起联机 / Plus 的「出口」可以共用**：多路的 `base` 写成同一个坐标，渲染层按坐标去重只画一座城堡 |
| 模式 mode | `config.js` 的 `MODES` 表（**三个都已启用**：standard / endless / plus）。`Game({ mode })` 决定经济、波数、抽卡次数、是否无尽、几路 |
| 路数 laneCount | `game.laneCount` = **地图的路数**。0.31.0 起**与人数解耦**（4 个人守 1 条路也行）。基地血按路数放大（每路一份容错），经济按 `max(人数, 路数)` 放大。怪物生命倍率 = `COOP.hpByRatio[人数/路数]`（插值）× `map.hpMul` |
| 塔位共享 | 0.31.0 起**塔位全队共享**：谁都能在任何空塔位建塔，先到先得；每人仍受自己的 8 座上限约束。以前那条「只能建自己那一路」的规则（`build` / `moveTower` 里的 lane 校验）已删除 |
| 共用城堡 | `MAP_DEFS.plus` 的两条路 `base` 坐标相同（都在地图中央）。`renderer.drawBase()` 按坐标**去重**，所以只画一座城堡、一块血量牌 |
| 经济 econ | `game.econ = { ...ECON, ...mode.econ }`。**改经济数值改 `ECON`，Plus 的覆盖项改 `MODES.plus.econ`** |
| 标签 tag | 卡牌的 `tags` 字段，取值见 `config.js` 的 `TAGS`。**跨方向**：英雄卡和塔防卡可以带同一个标签 |
| 羁绊 synergy | `cards.js` 的 `SYNERGIES`，每个标签 2 档（门槛 2 / 3）。**按「不同卡牌」计数**，叠层不重复算。`game.tagCount` / `game.synergyTier` 是状态，`syncSynergy()` 重算并激活新档位 |
| 锁定 lock | `game.lockCard(id)`。锁定后该卡出现在后续每次 `rollDraft()` 结果里（重随也保留），直到被选走或叠满。同时只能锁 1 张 |
| 辅助塔 support | 第 5 种塔，不攻击。`SUPPORT_LEVEL` 定义各等级光环与产金；光环**取范围内最强的一座，不叠加**；产金只在 `endWave()` 结算 |
| 解锁塔 unlock | 狙击 / 电磁 / 传送陷阱**不在基础塔池里**，要先抽到解锁卡。`config.js` 的 `TOWER_UNLOCK` 是「塔 → 卡 id」，`game.unlockedTowers(pid)` 由 `owned` 派生（**不要另存 `mods` 字段**）。`build()` 会校验；建塔菜单与数字键 1–8 都读这张表。不要直接 import `TOWER_ORDER` 去画建塔菜单（那是**全部** 8 座塔，给美术画廊用的），用 `BASE_TOWER_ORDER` 或 `game.unlockedTowers()` |
| 传送陷阱 trap | 不攻击，`t.cd` 到 0 时把范围内**最靠前 `maxTargets` 个**地面敌人沿路径往回推 `push × 路径长度`。推送距离按 `t.lane` 的路径长度算；同一敌人 `TRAP_IMMUNE`（15s）内只吃一次，否则慢速怪会被永久锁在陷阱前。Boss 只推 `bossPush`（6%） |
| 瘫痪 stun | 电磁塔的 `stun` 只停移动（`m.stunUntil`），**不打断近战**——与冰塔 3 级冻结完全同义。`controlImmune` 词条的怪免疫 |
| 眩晕来源 stunKind（0.32.0） | `m.stunKind`：`'ice'` 冰塔冻结 / 霜冻羁绊、`'shock'` 电磁瘫痪、`'bash'` 英雄震地 / 重锤。**纯表现字段**，只给渲染层换外观用；所有眩晕统一走 `game.applyStun(m, dur, kind)`（新到期时间不早于旧的才覆盖来源）。**新增眩晕来源必须在这里登记 + 在 `drawMonsters` 里加对应外观**，否则又会全部画成冰壳。读不到字段（老快照）时按 `'ice'` 处理 |
| 词条 trait | `config.js` 的 `TRAITS`。精英从 `ELITE_TRAIT_POOL` 随机挂 `ELITE_TRAIT_COUNT = 2` 个；`game.waveTraits(n)` 按波确定性生成并缓存，**预告与实际出怪一致** |
| 行为词条（0.36.0） | 池 = 6 属性 + 6 行为（`summon / hidden / inherit / reflect / greedy / shield_in`）。全部落在怪物实例字段上、在 `updateMonsters` / `dealDamage` / `killMonster` 里结算。**池子翻倍会稀释强词条**（精英整体变弱，实测 balanced +1.7） |
| 结构向敌人（0.36.0） | `MONSTERS.eater / silencer / thief / shielded`。吞塔（`EATER`：半径**必须 > 塔位到路径的距离**，实测定 78；最多 1 座、返还 60%）、沉默（`SILENCER`：6 秒一次、160px、3 秒）、偷钱（`THIEF`：漏掉扣 40 金币）、护盾（`SHIELD`：30% 盾 + DoT 打不动 + 溢出减半）。**每只都必须有 `m_<type>` 精灵**，selftest 有兜底断言 |
| Boss（三只，0.29.0） | `config.js` 的 `MONSTERS.boss / brood / void`，`BOSS_ORDER = ['boss','brood','void']`。**判断「是不是 Boss」一律读 `MONSTERS[x.type].boss`，不要写 `type === 'boss'`**（狙击 ×2 / 献祭减半 / 陷阱 `bossPush` 都已这么写） |
| 第一幕 Boss 折扣（0.49.6 / 0.49.9 回调） | `ACTS[0].bossHpMul = 0.65` / `bossLeakMul = 0.5`，在 `spawnMonster` 里只对**单机 `wave === 10` 的 `def.boss`** 生效：生命 ×0.65、漏怪伤害 10→5。第 15 / 20 波和联机（`playerCount > 1`）不吃折扣 —— 联机由 `coopHpMul` / 地图 `hpMul` 负责，再叠折扣会把 2/3/4 人推到 84–88%。改后必须看 `balance.mjs` 的「Boss 诊断」三行（10 / 15 / 20 波击杀率 / 漏过率 / 平均漏血） |
| 第 9 波精英（0.49.9） | `MONSTERS.elite.hp = 240`（0.49.6 前后是 320）。第 9 波只有这一只精英；0.49.8 时它只有 38% 击杀 / 61.6% 漏过，比第 10 波 Boss 的 59.2% / 40.8% 还硬。降到 240 后 66.7% / 33.0%。以后调第 9 波先看 `balance.mjs` 的「第 9 波精英」诊断 |
| 跨人融合卡牌合并（0.49.7） | 跨人融合塔记 `t.crossFrom`；`towerMods(t)` = 发起者 + 队友的 `mods.tower`：乘区按「额外部分相加」（1+(A−1)+(B−1)），加法区相加，布尔取或，`poisonBurst` 对象取发起者，`controlMul`（地图规则）跳过。`towerOwned(t)` 合并双方 `owned`（霜矢精通 / 神铸共鸣）；`superTierNeed` 取双方较高的 forge 阶级。`crossFrom` 进快照 → **协议 v14**。AI 不会跨人融合，所以 AI 基线不变 |
| Boss 出场 | `game.bossType`：`reset()` 里用 `seed ^ 0x9e3779b9` 派生的独立随机流选一只（**不消耗主 rng**，所以不扰动抽卡）。`game.bossForWave(n)`：标准局恒为 `bossType`；无尽每 `bossEvery` 波按 `BOSS_ORDER` 循环。`waveGroups(n)` 通过 `withBoss()` 把 `WAVES` 里的占位 `'boss'` 换成真 id —— **副本 / 服务器同 seed 必须算出同一只**，否则预告和实际出怪会不一致 |
| 虫母召唤 brood | `MONSTERS.brood.summonEvery / summonCount / summonType`。计时在 `updateMonsters` 里，幼虫**先收集再生成**（不能在遍历 `monsters` 时 push）。幼虫走常规 `spawnMonster`，所以吃 `HP_GROWTH` / 地图 / 联机倍率。数量 × 单只血量就是它的全部强度 —— 改这两个值必须重跑 `--boss brood` |
| 虚空瞬移 void | `MONSTERS.void.blinkEvery / blinkPct`：每 10s `dist += pathLen × 0.15`（封顶 99%）。只改 `dist`，坐标在帧末统一重算。`slowImmune: true` 由 `applySlow()` 统一拦截 —— **所有减速都必须走 `applySlow`**，否则免疫会漏 |
| 强制 Boss | `new Game({ boss: 'brood' })`（`opts.boss`，只给 `balance.mjs --boss` 用）；非法值忽略 |
| Boss 演出 bornAt | `spawnMonster` 记 `bornAt = this.time`，渲染层做 0.35s 入场缩放（`0.45 → 1`）。**读不到时要 `Number.isFinite` 兜底**，否则 `scale` 会变 NaN（画不出来且不报错）。字段随快照走，所以联机也一致 |
| Boss 预告 telegraph | `summonTimer < 2.5s` → 虫母卵囊发绿光；`blinkTimer < 1.5s` → 虚空行者紫环收拢。**画在精灵之后**：画在之前会被身体整块盖住（0.30.0 第一版就这么错的）。两个计时器都在快照里，所以别人的路也看得到 |
| 瞬移残影 trail | `blink` 事件带 `trail`（沿路径采样 3 点，**不是直线**）。渲染层在每点留一个半透明 `m_void`（`kind: 'sprite'` 粒子）。|
| ⚠️ sprite 粒子 | `add({kind:'sprite', x, y, dur, fade})` **不传 `vx/vy` 是合法的**，但 `drawFx` 里必须 `f.vy = (f.vy ?? 0) + …`：`f.vy += …` 会把 undefined 算成 NaN，再把 `f.y` 也带成 NaN —— **不报错、也看不见**（0.30.0 踩过一次）|
| 玩家 player | `game.players[]`，每人一套 mods / 卡牌 / 英雄 / 统计 / 路。`game.viewPid` 是当前视角，`hero` / `mods` / `owned` / `draft` 等访问器都转发到 `players[viewPid]` |
| 作用域视图 view | `game.viewOf(pid)`：卡牌 `apply` 收到的是它而不是 Game。`mods.hero/tower/build/draft` 个人，`mods.econ` + `gold` + `stats` 全队，`rerolls` 个人 |
| 路归属 lane | 联机里 `p.lane` 只剩「座位号」语义（英雄出生点、选位偏好）。**建塔与移塔已经不校验路** |
| 共享池 shared pool | 金币、基地血量按 `max(人数, 路数)` / 路数 ×N（`scaleEcon` + `BASE_HP * laneCount`）。资源卡数值**不缩放**（`econDiv` 恒等） |
| 快照 snapshot | 服务器每 2 tick 广播一次；客户端 `applySnapshot(replica, snap)` 灌进副本 Game。副本从不 tick |
| 指令白名单 | `src/net/protocol.js` 的 `COMMANDS`。不在表里的一律拒绝；`setOnline` / `reset` 故意不在表里 |
| 贡献 contribution | `game.contribution()` 按 `COOP.contrib` 权重算每人得分与占比，终局用来分星尘 |
| 掉线补偿 | **全员**掉线超过 `COOP.offlineGrace`（60s）后，怪物生命 ×`COOP.offlineHpMul`（0.5）。一个人掉线不变（其他人能补位，不该因此变简单） |
| 精灵 sprite | `src/render/art.js` 的 `SPRITES`。每个精灵是若干**图层**，每层是一段 SVG 路径数据 + 颜色 + 可选动画（`bob` / `walk` / `sway` / `flap` / `pulse` / `spin` / `flicker`）。画到 Canvas 用 `drawSprite()`（内部缓存 Path2D），给 DOM 用 `svgMarkup()` / `towerIcon()` |
| 调色板 palette | 颜色写成 `'@main'` / `'@dark'` / `'@light'` 时从 palette 取；palette 没给就按 `main` 自动推深浅。**怪物与英雄的 `main` 由渲染层传入**（`MONSTERS[type].color` / `PLAYER_COLORS`），所以改配色只改 `config.js` |
| 塔等级外观 | 塔的 2 / 3 级不是换图，而是图层带 `lv: 2` / `lv: 3`，`drawSprite(..., { level })` 时才画出来 |
| 背景缓存 | 草地 / 土路 / 鹅卵石 / 装饰物画进一张离屏画布，每帧只 `drawImage` 一次。地图或画布尺寸变了才重画（`renderer.bg`）。装饰物按地图 id 确定性撒点，避开路 / 塔位 / 基地 / 出生点 |
| 地图主题（0.49.3） | `renderer.js` 的 `THEMES`（草色 / 路面 / 装饰表 / 地面细节 / 环境粒子）+ `DECOR_TABLES`（每图一张权重表），`themeOf(map)` 查表。**swamp / fog / portal / plus 以前没登记 → 全部回退成标准草原**，现在一图一景；新装饰精灵 `d_deadtree` / `d_tomb` / `d_bones` / `d_reed` / `d_lily` / `d_hay` / `d_barrel` / `d_fence` / `d_ore` / `d_runestone`。改主题只动 `renderer.js` / `art.js`，不碰 sim |
| 粒子 fx | `renderer.fx` 数组，元素有 `kind`（`proj` 弹道 / `bolt` 闪电 / `beam` 光束 / `ring` / `flash` / `shock` 实心冲击盘 / `spark` / `puff` / `sprite` / `text` / `decal` 焦痕）。全部由 `consume(events)` 生成，**只读 sim 事件，不改 sim** |
| 特效可读性（0.32.0） | 亮色特效在**浅色草地**上会糊掉，所以三条规矩：① alpha 用缓出 `1 - k²`（线性淡出时效果在生命周期一半就只剩一半亮度）；② 亮环 / 闪白 / 火花 / 闪电 / 光束先垫一层 `rgba(20,24,14,0.2~0.3)` 的**暗衬底**再画亮色；③ 需要「发光」时用 `globalCompositeOperation = 'lighter'` 叠一遍，**画完必须复位成 `source-over`**。所有半径先 `Math.max(0, …)`（负半径会让 `arc` 抛异常，0.25.2 因此卡死过） |
| 音效 sfx | `src/audio/sfx.js`。`Sfx.consume(events, game)` 把同一批事件翻译成音效；界面操作直接 `sfx.play(name)`。每个音效有最小间隔（节流）与全局发声上限，按事件 x 坐标做左右声像 |
| 商店 shop | `game.shop = { wave, items: [{id, stock}] }`。每个**备战阶段**刷新一次（`beginShop()`），只有备战阶段能买。货架**全队共享**（金币本来就是共享池） |
| 商品 item | `config.js` 的 `SHOP_ITEMS`。`effect` 决定结算（card 随机卡 / gear 永久装备 / slot 塔位 / reroll 重随 / hero 英雄属性），价格 = `price × 买家 mods.shop.priceMul × 通胀` |
| 秘卷 scroll | 花金币买「随机 1 张该方向的卡」，走 `applyCardTo()`，**与选卡同一条路径**（算羁绊、算已获得强化）。`scroll_any`（重铸秘卷）是**常备商品**：任意方向、永远在货架最后一行 |
| 每局限购 runLimit | 按**买家**计（`players[i].shopBought`）；货架库存（每波 1 件）负责限制总量。**`runLimit: 0` = 可反复买**，此时价格会通胀（见下一条） |
| 商店通胀 rampPerBuy | `SHOP.rampPerBuy = 0.5`：`runLimit === 0` 的商品（三种秘卷 / 两种符文 / 重铸秘卷）每买一次贵 50%。`shopPrice()` 里算，界面与 AI 都读它。**这是「金币的晚期出口」**，没有它后期 2000 金币只能烂在手里 |
| 常备商品 alwaysItems | `SHOP.alwaysItems = ['scroll_any']`。不参与随机上架、固定追加在货架最后。没有它出口就是「看运气」——实测 econ 一局只买得到 1–2 件 |
| 塔等级 level | 塔 1–4 级，`MAX_TOWER_LEVEL = 4`（0.19.0）。3 级质变从 3 级起一直生效（代码用 `>= 3`）。**第 4 级是刻意做贵的「金币出口」**：2.6× 造价换 +42%，性价比约等于新建塔的 1/4 |
| 融合 fuse（0.33.0） | 两座**同类型 + 同等级 + 同主人**的塔 → 结果塔 `level+1`、`fused+1`、`invested` 累加材料塔，材料塔消失、**腾一个塔位**，免费。`TOWER_TIER_MAX`(4) 是融合能到的上限（①-b 才提到 6），与 `MAX_TOWER_LEVEL`（金币上限）分家 |
| 有效阶位 P | `game.towerTier(t) = min(6, level + fused)`。**P≥3 才给 3 级质变**（`game.towerLv3Perk(t)`）——所以「Lv1+Lv1 → Lv2（P3）」会**提前**拿到质变，而金币升满的 Lv4（没融合过，P4）不会。**新加任何「3 级质变」判定都必须读 `towerTier` / `towerLv3Perk`，不要写 `t.level >= 3`** |
| 融合预览 | `game.fusePreview(t)` → `{ before, after, loss, perkUp, tierBefore, tierAfter, support }`。UI 与 AI 共用。**必须把亏损写给玩家看**（§4.6），否则玩家会以为融合是纯增益 |
| 跨类配方 RECIPES（0.40.0） | `RECIPES`（`recipeKey(a,b) → 配方塔 id`）、`RECIPE_OPEN`（开了哪几条）。`game.recipeFor(a,b)` 判定；`recipePartners(t,pid)` 给 UI 列「配方融合」按钮。**配方融合 = 换类型、不变等级、不腾塔位、不可拆解**，且配方塔**不能再配方**（只能同类融合） |
| 两幕结构 ACTS（0.41.0；0.47.0 重扫，0.49.0 `stepMul` 0.43→0.60） | `ACTS`（第一幕 1–10 / `hpGrowth 1.37`；第二幕 11–20 / `hpGrowth 1.09` + `stepMul 0.60` + `bountyMul 1.5`）、`actOf(n)`、`INTERMISSION`。**血量走 `game.waveHpMul(n)`**（`spawnMonster` 里用它，不要再写 `HP_GROWTH^wave`）；赏金走 `waveBountyMul(n)`。⚠️ `HP_GROWTH` 极陡：1.36→59.5% / 1.37→47.0% / 1.38→39.5% |
| 两幕诊断（0.47.0 · ⑤-c） | `balance.mjs` 每次已跑完的局记 `game.reachedAct2`（`wave > 10`），汇总出**过第一幕的比例 / 过一幕后的通关率 / 第二幕平均多走**。这张表只在 standard / plus 打印。**判据：过一幕后的通关率 55%–75%**；>85% = 第二幕白送 |
| 锻造卡（0.42.0 · §6.6；0.50.0 砍半） | `CARDS` 里 `dir: 'forge'` 的 **6 张**（淬火/余烬/回炉/共鸣/两张精通）；原 6 张图纸 `bp_*` 已在 0.50.0 删除。**不进三个方向**；`rollDraft` 给 25% 概率把三张之一换掉，`p.locked` 那张永不替换。`--forge off` 关掉替换（A/B 用） |
| 卡池 88 张（0.43.0 扩池；0.50.0 去图纸） | `CARDS` **88 张**（英雄 34 / 塔防 29 / 资源 19 / 锻造 6）。新增 mod 字段都在 `src/sim/game.js` 顶部的 mods 表里，加字段必须同时写 sim 钩子，否则卡是死的 |
| ⚠️ 池子稀释 | **扩池会拉低平均卡质量**（0.42 70 张 50.0% → 0.43 94 张 45.3%）。「池子的价值 = 平均值，不是最大值」—— 和 0.36 的精英词条池翻倍是同一个机理。以后加卡必须同时看 `balance.mjs --only balanced` 的单点变化 |
| 超阶 / 终极质变（0.44.0 · ①-b） | `TOWER_TIER_MAX = 6`（`MAX_TOWER_LEVEL` 仍 4）、`TOWER_SUPER`（13 座塔的 p5/p6）、`game.superTierNeed()`（forge 4 → P≥4）、`game.towerTierPerks()`。**字段名与 `towerStats()` 输出同名**，在函数末尾按 P 覆盖 —— 加新质变优先改表，不要在攻击分支里写 if |
| 融合核心 | `p.fusionCores`；Lv6 融合消耗 1 个（`fuse()` 里判）。来源：商店 `SHOP_ITEMS.fusion_core`（520 金 / 局 2 次）/ 幕间整备 |
| 拆解 dismantle（0.45.0 · ①-c；0.51.0 专精；0.52.0 变种） | `game.dismantle(towerId, pid)`：**只在备战阶段 + 必须有空塔位**。同类融合的塔拆回两座低一级的，**两座都保留目标塔原 `branch`（配方塔保留目标塔的变种）**；配方塔拆回源塔（要「回炉」卡；**清除 `recipeVariant`**，优先按 `t.recipeSources` 还原两座源塔的等级/融合层数/各自原专精，旧记录退回 `recipeFrom`）。判定与 HUD 共用 |
| 巨盾 / 集群 / 停顿怪（0.49.0 · §7.4） | MONSTERS.aegis / swarm / pauser。巨盾：game.aegisBlocks(m) 判「身后 120px」，塔的伤害在 dealDamage 里被挡（pierce 塔用 opts.ignoreAegis 穿透，英雄不受影响）。停顿怪：每 15% 路程 stunUntil 2 秒 + 给周围 110px 同伴 hasteUntil/hasteMul。集群只是编排（12hp × 20 只 × 0.15s） |
| Boss 掉落（0.48.0 · §7.5） | `game.dropBossLoot(m, pid)` 在 `killMonster` 里对 `def.boss` 调用：金币进共享池、融合核心与传说卡归击杀者（拿不到时折算金币）、终局 Boss 额外掉一个遗物三选一。数值在 `BOSS_LOOT`，明细存在 `game.lastLoot`（进快照，协议 v13） |
| 遗物 RELICS（0.46.0 · ④-d） | `config.RELICS`（8 个，每个带 `rule` / `cost`）、`RELIC_MAX = 2`、`RELIC_BOX`（商店 600 金三选一）。`game.grantRelic(id)` 落地一次性效果；持续效果（利息 / 漏怪扣钱 / 羁绊门槛 / 加时）由各自代码路径读 `game.hasRelic(id)`。**全队共享**，进快照 |
| 卡重铸 REFORGE（0.46.0 · §6.8） | `game.reforge(cardA, cardB, pid)`：两张**同稀有度** → 一张**高一级**的随机卡；消耗 1 次重随、每局 3 次。`RARITY_LADDER` 定义阶梯，传说不可再升 |
| 跨人融合（0.45.0 · §4.7 末；0.50.0 起同类也可；0.51.0 专精） | `requestFuse(myId, theirId)` / `respondFuse(reqId, accept)` / `updateFuseReq()`（30 秒超时，在 prep 的 tick 里推进）。**同类与配方都可以**（`req.mode = 'same'/'recipe'`）：同类结果升 1 级、融合层 +1（Lv6 吃发起者融合核心），**保留发起者目标塔的专精、帮助者专精丢失**；配方换形态、等级不变，**结果 `branch=null` 但 `recipeSources` 记录双方原等级/融合层/专精供拆解还原**。结果归发起者；被吞的塔 70% 折共享金币；对方拿「协锻」商店 9 折。快照 `fuseReq`，协议 **v16** |
| 塔的专精分支（0.51.0 · §4.8） | `TOWER_BRANCHES` 覆盖 8 座基础塔，各 2 条；P≥3 用 `pickBranch(towerId, branchId)` 二选一，**替换旧固定 `TOWER_LV3`**、未选无 T3、选定永久锁定。`towerHasBranches / towerBranch / towerLv3Perk` 统一判定；配方塔与增幅形态（`crafted`）不在表里，仍读 `TOWER_LV3`。`branch` / `recipeSources` 进协议 v16 快照；AI 用 `--branch A|B|smart|off`（默认 A）。300 局 balanced：A 69.3% / B 70.7%（只跑 balanced）；全策略默认 A 69.7% |
| 配方塔变种（0.52.0 · §4.8.9） | `RECIPE_VARIANTS`：5 张普通配方 × 4 个源专精组合 = 20 个变种；签名按 `TOWERS[recipe].sources` 规范顺序（如 `frostarrow` = `volley+frostburst`）。只有**两座源塔都已选专精且各自 P≥3** 才形成，否则经典（`recipeVariant=null`，旧固定 T3 不变）；变种叠加旧 T3 基线。`recipeVariantForSources()` / `towerVariant()` / `recipeVariantPreview()`；协议 **v17** 快照带 `recipeVariant`；HUD 名称/说明/预览 + 渲染层双宝石（源 A/B 顺序）。增幅形态不参与变种。扫描：`balance.mjs --recipe <配方> --variant <key|classic|auto>`（仅单机） |
| 通用伤害区域 | `zones.push({ kind: 'field', x, y, radius, dps, dmgType, until, poison? })` —— 灼烧地面 / 毒雾共用，**新增持续区域优先复用它** |
| 配方全开（0.50.0） | `game.recipeSet(pid)` 直接返回 `RECIPE_OPEN`（5 条配方 + 增幅形态，共 6 条），不再按 `owned['bp_*']` 派生；图纸卡与 `refreshRecipes` 已删除。 |
| 高级塔光环（0.50.1） | `Renderer.drawTowerAura()` 只在渲染层：Lv4 金环 / Lv5 双环十字星 / Lv6 双环八芒星 + 8 光点；`upgrade` / `fuse` 事件按 `e.level` / `e.tier` 放大冲击环、星爆与 `LvX` 浮字。不改 sim。 |
| 第 20 波终局（0.50.1） | `waveGroups(20)` 先出 7 类共 52 只满血小怪（10.2s 前出完），Boss `delay 14` 最后登场；第 15 波仍是单 Boss。改数量 / 延迟必须重跑 balanced 并更新 selftest 的 52 只 / delay 断言。 |
| 联机地图池（0.50.1） | `COOP_MAP_ORDER = [...MAP_ORDER, 'coop2','coop3','coop4']` 共 10 张（7 单路 + 3 多路）；房间 chip 用 `resolveMapDef` 显示规则名，server 校验复用同一数组。 |
| forge 羁绊 | `SYNERGIES` 里 `tag: 'forge'`，门槛 **2 / 3 / 4**（第一个 4 档羁绊）。效果分别读 `players[pid].synergyTier.forge`：`canFuseAcrossLevels`（2）/ `forgeRecipeBonus`（3）/ 神铸（4，等 ①-b） |
| 幕间整备 | `game.applyIntermission()`：第 10 波打完、`endWave()` 之前触发一次（`intermissionDone` 守）。塔位 +2 / 英雄上限 +5 / 融合核心 ×1 / 利息上限 120 / 商店免费刷新 |
| 第二幕波次 | `waveGroups(n)` 的 11–20 分支：`ACT2_BOSS_WAVES = [15, 20]` 是 Boss 波，其余走**第二套考题洗牌**（`examOrder2()`）；`bossForWave()` 在 11–20 按 `bossType` 顺延取另外两只 → **一局见三只 Boss** |
| 配方塔（5 座 + 增幅形态） | `TOWERS.frostarrow / plaguecannon / siege / superconductor / magtrap` 与 `amplifier`（都带 `crafted: true` + `sources`）。**不在 `BASE_TOWER_ORDER`、也没有 `TOWER_UNLOCK` 卡** → 建塔菜单永远不出现；5 座配方塔在 `TOWER_ORDER` 里（美术画廊 / 数值表遍历）。新的攻击分支在 `towerAttack()` 的最前面 |
| 地图规则 MAP_RULES（0.34.0） | `config.js` 的 `MAP_RULES`（id / name / desc / `apply(g)` / 自己的数值），地图定义写 `rules: ['mine']`，`createMap` 复制到 `map.rules`。`game.applyMapRules()` 在 reset 里跑一次，**只改 `players[i].mods`**；运行时用 `game.hasRule(id)` 分支。**标准局 `rules: []`** —— 它是唯一的平衡基线。规则是**地图的属性、不进快照**（两边同一份 map.js）；只有运行时状态（矿坑的 `excavated`）要进快照 |
| 矿坑 mine | 每路前 `rockPerLane`（默认 6）个是天然塔位，其余 `slot.rock = true`；`game.isRock / excavateCost（按第几个岩壁 300/450/600/800）/ excavate / rocksLeft`。`build` / `moveTower` 都拒绝岩壁。界面把岩壁画成石头 + 开凿价，点它出「开凿」面板 |
| 税关 toll | 怪走到路径 50% 处收一次费（普通 2 / 精英 20 / Boss 0，`m.tollPaid` **每只只收一次**），漏怪扣 `leakMul`（2）倍血。改 `MAP_RULES.toll` 的数值即可 |
| 沼泽 swamp | 只改 `mods.tower`：`controlMul`（减速比例 / 眩晕与冻结时长**乘**它）与 `poisonDmgMul`。`applySlow` 是先加羁绊再乘规则，`applyStun` **不砍英雄的 `bash`** |
| 墓园 graveyard | `killMonster` 末尾：地面怪 30% 在 `pathLen × 0.85` 处 `spawnMonster('skeleton')`，再把 `hp = maxHp = 原怪 maxHp × 0.4`、`bounty = 0`。**骷髅不再复活、Boss 不复活、飞行怪不复活**。新怪物必须有 `m_skeleton` 精灵 |
| Boss 阶段化（0.37.0） | `BOSS_PHASES`（每只 3 段，阈值 **66% / 33%**）。`game.updateBossPhase()` 在 `updateMonsters` 每帧检查；转阶段：**清空全部 debuff + 无敌 `PHASE_INVULN`（1 秒）** + `phase` 事件（画冲击波与「第二阶段 / 狂暴」）。P2/P3 的附加参数（震晕塔 / 召唤数 / 瞬移间隔 / 免控 / 残影 / 停 4 秒）都在 `[p2]/[p3]` 里。⚠️ `quakeEvery / blinkEvery / summonCount` 必须放在**怪物实例**上（P3 要改），不能读 `def` |
| 虚空残影 void_decoy | P2 瞬移后在起跳点生成一只 `void_decoy`：血量 = 本体 30%、速度 0、**无赏金不漏怪**、`despawnAt` 12 秒后自己消散。塔会正常锁定它（这就是「吸引火力」） |
| 英雄中毒 | `p.hero.poisonDps / poisonUntil`（0.37.0，虫母 P2 的幼虫）。近战时幼虫给英雄挂 DoT，`updateHero` 每帧扣血、毒死走 `heroDown` |
| 波次考题 EXAMS（0.38.0） | `EXAMS`（6 个标签：护甲 / 对空 / 数量 / 控制 / 结构 / 经济，每个含 `groups` 模板 + `aiOrder` + `hpCoef`）。`game.examOrder()` 用 `seed ^ 0x85ebca6b` **洗牌**（6 波正好各一次）；`examFor(n)` 查表；`examGroups()` = **通用骨架 `EXAM_SKELETON` + 考题主料**，数量先乘 `EXAM_COUNT_MUL`（管收入）再按 `examBudget()` 归一（管危险）。`forceExam(id)` 只给 `balance.mjs --exam` 用 |
| 迷雾 fog | `game.isLit(m)`：活着的英雄 200px / 任意辅助塔的光环半径（**不分主人**）/ 飞行怪恒真。塔索敌走 `findTowerTarget()`（**只有塔用**，英雄技能仍用 `findTarget`）；EMP 电弧每跳也要照明；陷阱与炮塔溅射不受限。渲染：灯光圈 + 没照亮的怪压到 42% 不透明度 |
| 传送门 portal | 走到 `pathLen × 0.4` 时 `dist = pathLen × 0.65`，**每只只触发一次**（`gatePassed`）；陷阱推回不跨门（`dist = max(dist, 0.4 × pathLen)`）。渲染：两座紫色门环 + 流动虚线 |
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
| 系统按钮 sys-menu | 右下角 `#sys`：宽屏是一排（倍速 / 暂停 / 重开 / 离开房间 / 界面 / 音效 / 音乐），**≤1100px 宽或 ≤560px 高时收成一枚「⋯」**（`#btn-sys` + `#sys-panel`，点面板外的任何地方自动收起）。判据用宽度 / 高度而不是 `pointer: coarse`（自动化模拟不出来） |
| 界面尺寸 ui-scale | `#app[data-ui]` ∈ `compact` / `normal` / `large`（0.28.0）→ CSS 变量 `--ui` = 0.84 / 1 / 1.16。浮件的字号 / 内边距 / 面板宽度全乘 `--ui`，**触屏最小点击尺寸不跟着缩**。`main.js` 的 `uiSize` 存 `localStorage` 的 `td.uiScale`（**设备偏好，不是存档**），右下「界面」按钮循环切换；没选过时跟窗口宽度自动切（`uiPinned`），选过就不再自动改 |
| 折叠 fold | 左上状态条（`#btn-hud-fold`，折起「塔位 / 联机」）与队伍面板（`.team-head`，折成一行血条点）。`hud.foldUser` 为 `null` 时跟随界面尺寸（紧凑档默认折起），玩家点过就听玩家的。**纯内存，不存盘** |
| 队伍面板 team | `renderTeam()`：收起 = 一行「队伍 2/2」+ 每人一个血条点；展开 = 名字 / 等级 / 第几路 / 塔数 / 血量条。**整块 `pointer-events: none`**，只有那条头可点 —— 展开也不会挡住塔位 |
| 状态条高度 hud-h | `#hud` 会换行（联机时多一行），界面层每 30 帧量一次写进 CSS 变量 `--hud-h`；波次预告 / 队伍面板 / 缩放指示 / 提示条都靠它定位。折叠 / 改界面尺寸时用 `hud.remeasureHud()` 立刻重量一次 |
| 界面锚点 anchor | `main.js` 的 `syncAnchors(g, drawDt)` 每帧用 `renderer.toClient` 算出英雄脚下与选中塔位的屏幕坐标，交给 `hud.setAnchors()`。**换算只走渲染层**，不要自己拿 `rect.width / 960` 算。0.27.0 起只剩「英雄名字芯片 + 塔位弹窗」两件 |
| 抽屉 drawer | `#drawer-shop`（右缘）/ `#drawer-owned`（左缘），`hud.toggleDrawer()` 开合，两个互斥。展开状态只记在内存里（`hud.open`），不是存档 |
| 就地弹窗 ctx-pop | `#sec-context` 挂在 `#ctx-anchor` 里：选中塔位 / 塔才显示，贴在那个点右边（放不下翻到左边）。尺寸只在内容变化后量一次（`hud.needMeasure`） |
| 英雄芯片 hero-chip | 只显示头像 + 名字 + 等级（倒地时是「倒地 Ns」），**没有任何按钮**，整块 `pointer-events: none` —— 所以它压住塔位也不影响点击。≤720px 宽度下整块隐藏 |
| 终局出路 toMenu | `actions.toMenu()`（0.27.0）：终局浮层的「回主菜单 · 换英雄 / 地图」调它 —— 结束会话、地图换回当前模式的菜单背景、视角复位、隐藏技能坞、`hud.showStart()` 关掉所有浮层。联机没有这一层，终局显示「离开房间」走 `leaveRoom()` |
| 相机 cam | `renderer.cam = { z, cx, cy }`：z 是「相对刚好装下整张地图」的倍率（1–3），(cx, cy) 是画布中心对着地图上的哪一点。**只影响 `computeXf()`**，所以 `toLogical` / `toClient` 不用改就跟着缩放走 |
| 缩放 / 平移 | `renderer.zoomTo(z, clientX, clientY)` / `panClient(dx, dy)` / `resetView()` / `clampCam()`；手势层在 `main.js`（双指捏合 + 单指拖动 + 滚轮 + 复位按钮） |
| 背景缓存（0.49.4 改） | `renderer.bg = { canvas, xf, at }`：按**某一次的变换**画好，缩放 / 平移时按「旧变换 → 新变换」的差值贴上去（`draw()` 里算 `k = s / bg.xf.s`）。内容按固定世界范围（`backgroundBounds`，只看地图 + 画布尺寸）生成，**缩放不会重排装饰**；手势中先垫 z=1 的整图底图 `renderer.bgBase` 防止缩小 / 平移露边；**手停 120ms 后**才按新变换重建（不再 90ms 周期重建，避免「糊 → 锐 → 糊」的闪烁） |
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

**⚠️ 本节的历史段落（0.26–0.28 的界面 / 0.8–0.28 的系统）保留原样，数字只代表当时的版本；
最新的现状是 0.52.0（配方塔专精变种）—— 下面的「单机」「联机」两段与文末「验证状态」已更新到最新。**

**阶段四已做完：商店 / 局外成长 / 多英雄（含专属卡）/ 多地图全部落地。v2.1 深度扩展（融合 / 配方 / 敌人机制与考题 /
锻造卡 + 遗物 + 重铸 / 地图规则 / 20 波两幕 / 88 张卡）也已全部落地。单机与联机都可以完整玩一局。**

**✅ 0.51.0 已落地：塔的专精分支（§4.8）**
- 8 座基础塔 P≥3 二选一（`TOWER_BRANCHES`）：箭塔连珠/穿甲、炮塔集束/重炮、冰塔霜爆/碎冰、毒塔蔓延/蚀甲、辅助塔广域/强能、狙击塔处决/标记、电磁塔连锁/过载、传送陷阱远送/回充。**P3 替换旧固定 T3**，未选没有任何 T3 效果；选定永久锁定，不提供重选。
- 同类融合保留目标塔专精、材料丢失；同类拆解两座都保留目标塔原 branch（材料已丢失的不恢复）；配方融合 `branch=null`、源专精写入 `recipeSources`（**0.52.0 起两座源塔都已选专精且各自 P≥3 时形成 `recipeVariant`，见下**）；配方拆解（回炉）按 `recipeSources` 还原两座源塔的等级 / 融合层数 / 各自原专精（跨人也一样）。配方塔与增幅形态继续用旧 `TOWER_LV3`。
- 协议 **v16**：塔快照新增 `branch` / `recipeSources`，新增 `pickBranch(towerId, branchId)` 白名单指令。HUD 塔面板 P3 二选一（选定锁定）；渲染层右上角 A 暖金菱形 / B 青绿圆形字母徽标。AI 用 `--branch A|B|smart|off`（默认 A；off 仅对照）。
- 300 局 balanced 扫参：**A 69.3% / B 70.7% / smart 68.7%**（A/B 差 1.4 点，旧 0.50.1 固定 T3 为 71.0%；off 100 局 50.0% 仅说明不选很亏）。A/B 第一幕后条件通关 86.3% / 85.8%，略超 85% 软线，后续先复扫第二幕、不要加普通怪血量。

**⏳ 尚未实现：波次契约（§7.7，设计稿）**
- 第 3–8 / 11–14 / 16–19 波备战二选一（可跳过），风险换金币 / 重随；全队共享、最后点击生效；AI 默认跳过保护基线；状态 `game.contract` 计划进快照。契约数量 / 频率 / 奖励公式仍是待确认项（§7.7.8）。

**✅ 0.52.0 已落地：配方塔专精变种（§4.8.9）**
- `RECIPE_VARIANTS`：5 张普通配方（霜矢 / 瘟疫炮 / 攻城炮 / 超导 / 磁暴陷阱）各 4 个源专精组合，共 **20 个变种**（不新增塔 id / 精灵）；增幅形态仍不参与变种。
- 形成：配方融合时两座源塔都**已选专精且各自 P≥3** → 按 `TOWERS[recipe].sources` 规范顺序生成 `recipeVariant`（与谁当目标无关）；否则为经典配方塔（`recipeVariant=null`）。经典与变种都保留旧的固定 `TOWER_LV3` 作为基线，变种叠加 1–2 条配方化效果。
- 结果与还原：本机 / 跨人配方融合都会形成变种；同类融合保留目标塔变种、材料变种丢失；配方拆解（回炉）清除变种并按 `recipeSources` 还原源塔的等级 / 融合层 / 各自原专精；拆完可重新融合形成对应变种。
- 展示与协议：HUD 标题 / 效果行显示变种名（如「霜矢塔 · 霜爆连珠」），融合按钮 / 跨人请求预览将形成的变种或「经典（未形成变种）」，拆解提示会清除变种；渲染层变种塔画两枚并排小宝石（按源塔顺序 A 金菱形 / B 青圆）。协议 **v17** 塔快照新增 `recipeVariant`。
- 强制扫描入口：`balance.mjs --recipe <配方> --variant <key|classic|auto>`（仅单机）；自动解锁源塔、升级 P3、指定 / 跳过源塔专精，凑齐同等级一对后强制配方融合。AI 默认仍不做配方融合，所以默认 300 局基线不变。

**界面（0.26.0 重排 / 0.27.0 修位置）**：整个视口就是地图（画布铺满），界面拆成浮在地图上的小件 —— 左上状态条、
右上波次预告 + 开战按钮、右缘商店抽屉、左缘强化抽屉、**底部居中的技能坞（Q / W / R + 自动）**、
英雄脚下的名字芯片、塔位旁的建塔 / 升级 / 出售弹窗、右下系统按钮（窄屏收成一枚「⋯」）。
旧的「顶栏 + 画布 + 右侧 300px 面板」三段式已删除（`#panel` / `#panel-tabs` 不存在了）。

**一条硬规矩（0.27.0）**：**跟着实体走的只能是信息，不能是操作。** 血条 / 名字跟着英雄走是「就近阅读」；
技能按钮跟着英雄走就是「移动靶」—— 0.26.0 试过，实机反馈是「碍事」。操作按钮一律固定，
位置按拇指落点排（底部中间 = 技能，右下角 = 系统）。

**手机上的信息面板（0.28.0）**：*要么折起来，要么不吃点击。* 状态条默认折起「塔位 / 联机」（右侧小箭头展开），
队伍面板默认折成一行「队伍 2/2 + 每人一个血条点」（点开看详情），而且整块 `pointer-events: none` ——
展开也不会抢走「点塔位」。浮件整体大小另有三档（紧凑 / 标准 / 大，右下「界面」切换，手机默认紧凑）。

**单机**：**20 波两幕**（第一幕 1–10 / 幕间整备 / 第二幕 11–20，第 10 / 15 / 20 波 Boss）、**波次考题 6 类**、
**13 座塔**（8 座可建 + 5 座融合塔，另有第 6 条配方「增幅形态」）、**7 种结构向怪**、**9 只 Boss**（3 只基础 + 6 只地图专属）、
3 个英雄（开局选，普攻 + Q + W + R 大招）、**88 张卡**（英雄 34 / 塔防 29 / 资源 19 / 锻造 6）+ **8 个遗物** + 卡重铸、
**7 张地图**（6 条规则）、7 条羁绊（含 forge 2/3/4 档）、牌库锁定、精英随机 2 词条 + 提前一波预告、利息、稀有度、
重随 / 跳过、塔位上限、**备战阶段商店**、1×/2×/3× 变速、暂停、重开。

**联机**（1–4 人，0.31.0 起**共用一张地图**）：创建 / 加入房间（4 位房间号）、房间选地图（7 张单路图 + 3 张多路大图，含沼泽 / 迷雾 / 传送门）、观战、准备就绪、**塔位全队共享（先到先得）**、共享金币池与基地血量、选卡同步（20s 窗口，超时自动选第一张）、赠卡、队友面板、终局贡献占比、断线凭 token 重连、掉线补偿、离开房间。

**第 10 波 Boss / 第 9 波精英（0.49.6 → 0.49.9）**：20 波两幕后 AI 300 局的「Boss 诊断」显示，第 10 波 Boss
只有 **18.5% 击杀 / 80.0% 漏进家**（第 15 / 20 波是 68.4% / 76.7%）—— 第一幕玩家战力接不住同档 Boss，
所以 0.49.6 先砍到生命 ×0.5、漏怪伤害 10→5。但 0.49.8 时 Boss 已经 59.2% 击杀 / 40.8% 漏过，
**第 9 波精英反而只有 38.0% 击杀 / 61.6% 漏过**；用户反馈「Boss 削太狠、精英更强」。
0.49.9 回调：单机第 10 波 Boss **生命 ×0.65**（漏伤仍 5），**第 9 波精英生命 320 → 240**。
最终 balanced **71.0%**：Boss **44.4% 击杀 / 55.6% 漏过 / 平均漏血 2.78**，精英 **66.7% / 33.0% / 0.99**；
两幕过第一幕 84.3% / 二幕条件 84.2%。

**高级塔美术 + 配方全开 + 跨人同类融合（0.50.0）**：
- 塔的 4 / 5 / 6 级外观由 `art.js` 的 `decorateHighTowerLevels()` 补层：4 金环、5 菱形 + 环、6 八芒星 + 环；
  地图与 `towerIcon` 共用同一套 `lv` 过滤，`drawTowers` 不再画那把对所有高等级相同的金色三角标。
  美术画廊与 e2e 都按 1–6 级检查。
- **配方抽取整体去掉**：删除 6 张 `bp_*` 图纸卡与 `BLUEPRINTS` / `refreshRecipes`，`RECIPE_OPEN` 直接包含
  5 条配方 + 增幅形态，`recipeSet()` 恒等全开；卡池 94 → **88 张**（锻造卡 12 → 6）。冰 + 电磁因此开局即可融出超导塔。
- **跨人融合允许同类**（含已融合的配方塔）：`req.mode = 'same'` 时结果升 1 级 / 融合层 +1（Lv6 消耗发起者的融合核心），
  `recipe` 模式仍是换形态、等级不变；帮助者照旧拿 70% 金币 + 商店 9 折。请求里新增 `mode`，协议升到 **v15**。
  顺带修了跨人配方塔 `recipeFrom` 先改 `type` 再记来源、导致拆解记错类型的问题。
- 纯表现层 + 抽卡池/融合规则：`balance.mjs --runs 300` 基线 71.7%（英雄 46.3 / 塔防 56.7 / 随机 49.3 / 羁绊 43.0 / 经济 42.0），
  两幕 84.3% / 85.0%；Boss / 精英诊断与 0.49.9 一致。

**高级塔特效 + 第 20 波增援 + 联机全地图（0.50.1）**：
- `Renderer.drawTowerAura()`：Lv4 金环、Lv5 双环 + 十字星点、Lv6 双环 + 旋转八芒星 + 8 光点；升级 / 融合（Lv4+）加更大的冲击环、星爆与 `LvX` 浮字。
- 第 20 波不再是单 Boss：**52 只满血小怪（7 类，密集出怪 + 治疗兵）先出（10.2s 前出完），Boss 第 14 秒最后登场**；第 15 波保持单 Boss。
  Boss 击杀 79.9→**74.8%** / 漏过 20.1→**25.2%** / 平均漏血 2.01→**2.52**；balanced 71.7→**71.0%**，两幕 84.3 / 84.2%。
- `COOP_MAP_ORDER = [...MAP_ORDER, 'coop2','coop3','coop4']`（**10 张**）：联机房间也能选沼泽 / 迷雾 / 传送门规则图；
  房间 chip 标规则名，server 直接复用同一数组。Plus 是 10 波模式，不受第 20 波改动影响（70.0%）。

**跨人融合的卡牌归属（0.49.7）**：以前结果塔只吃**发起者**的塔卡，队友的塔卡不参与（队友只拿 70% 金币 + 商店 9 折）。
现在改为合并**双方 `mods.tower`**：乘区额外部分相加、加法区相加、布尔取或；状态类卡（毒扩散 / 灼烧爆炸 / 霜冻新星）
通过怪物身上的触发标记结算，击杀者不是塔主也能触发。塔信息面板会写「与 XXX 共享塔卡加成」。实现上 `crossFrom` 进快照，
**协议 v14**；AI 不会跨人融合，所以 §8 的 AI 基线不变，收益只体现在玩家协作上限。

**手机 UI 遮挡（0.49.8）**：0.49.7 的截图复现出四类问题，已一并处理：
- 商店 / 强化打开后右缘标签会收起，内容从底部升起成 sheet（`max-height: min(62vh, 100dvh − --wave-h − 24px)`），
  右上角 `×` 关闭；打开时隐藏技能坞 / 缩放指示 / 竖屏提示，`开始这一波` 始终留在顶部。
- `#ctx-anchor` 提到 `z-index: 13`（原来 5，低于抽屉 7、波次与技能坞 8）；点地图 / 选塔会收起抽屉；
  弹窗高度扣除 `--hud-h` 与 `--dock-h`，并在底部给技能坞让位。
- 缩放指示挪到右下、技能坞上方；队伍面板折叠时宽度自适应；横屏（≤560px 高）默认收起波次详情，
  但「开始这一波」留在折叠后的面板里（`.wave-body` 之外）。
- 新增 `--wave-h` / `--dock-h` 动态测量（和 `--hud-h` 同一套每 30 帧一次）；`100dvh` + `env(safe-area-inset-bottom)` 用于底部 sheet。

**设计决策已定稿**（2026-12-04，设计文档 v0.2）：固定塔位、固定路径、扁平矢量美术、短局（标准局 20 波两幕 / 约 10–12 分钟）+ 无尽 + Plus 模式、1/2/3/4 人 = 1/2/3/4 路、**联机金币共享**。详见设计文档 §13.3 与 CHANGELOG 0.4.0。

**美术与音效（0.8.0）**：全部角色 / 塔 / 装饰 / 弹道用 SVG 路径数据重画（`src/render/art.js`），
地图换成草地 + 土路 + 装饰物并铺满整个画布（不再有黑边），加了弹道 / 爆炸 / 冰霜 / 毒雾 / 闪电 / 陨石 / 飘字 / 震屏等攻击特效，
塔会转向目标并后坐，怪物有冰冻 / 中毒 / 灼烧外观；音效全部 WebAudio 合成（`src/audio/sfx.js`），含可选的生成式背景音乐。
**美术改动不影响任何数值**——0.8.0 之后单机 300 局通关率与 0.6.0 仍然逐位相同。

**地图主题化（0.49.3）**：七张单机图不再共用一块草地 —— 每张图一套 `THEMES`（地表色 / 路面 / 装饰表 / 地面细节 / 环境粒子），
配 10 个新装饰精灵；同时重画了 v2.1 的 8 只新小怪与 6 只地图 Boss（`m_skeleton` / `m_eater` / `m_silencer` / `m_thief` /
`m_shielded` / `m_aegis` / `m_swarm` / `m_pauser`，`m_necromancer` / `m_bogbeast` / `m_burrower` / `m_taxman` / `m_shadow` / `m_warper`）。
仍然只动 `src/render/`，sim 数值零改动。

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
`HP_GROWTH` / `COOP.hpByRatio` 一样属于「看数字不看感觉」的数值，**改地图必须跑 `balance.mjs --map <id>`**。
**联机可以选图**（0.31.0；0.50.1 起 10 张）：7 张单路图（含沼泽 / 迷雾 / 传送门规则图）+ 3 张多人专用大图，房间任意玩家可选。

**触屏 UI + 技能自动化 + 大招（0.14.0）**：
- **手机 / 平板可玩**：`#app` 不再写死 `min-width: 1180px`。≤1000px 右栏变底部抽屉 + 标签页
  （英雄 / 商店 / 强化 / 战况 + 收起），浮层改为铺满视口；`(pointer: coarse)` 下按钮 ≥ 40px、
  塔位判定 22 → 28 逻辑像素。断点与理由见 CHANGELOG 0.14.0。
- **技能坞**（画布底部的 Q / W / R + 自动开关）：技能从这里放，不再塞在右栏（手机上翻抽屉够不着）。
- **面板折叠**：点任意卡片标题收起 / 展开；窄屏还能把整块面板压成一行标签。
- **技能自动施放**（默认开，只放 Q / W）：`game.autoCastStep()` 在 sim 里跑，所以联机一致、可被测试。
- **三英雄大招**（陨石雨 / 箭雨风暴 / 天罚）：只能手动放，一局 2–3 次。
- **协议 v5**（0.30.0）：`monsters[]` 加了 `bornAt` / `summonTimer` / `blinkTimer`（纯表现与预告字段）。
  v4 是 0.14.0 的 `setAutoCast` + `autoCast`。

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

**界面大小三档 + 左上角可折叠（0.28.0，纯界面）**：`#app[data-ui]` 三档（紧凑 0.84 / 标准 1 / 大 1.16）
只改 CSS 变量 `--ui`，浮件全部跟着缩；窄屏 / 触屏默认紧凑，右下「界面」按钮循环切换并存 `td.uiScale`。
状态条默认折起「塔位 / 联机」，队伍面板默认折成一行血条点，**且整块 `pointer-events: none`** ——
手机上「左上角挡住塔位」的问题从「缩小」和「不拦点击」两头一起解决。**平衡数字同样不受影响**。

**三只 Boss（0.29.0）**：设计文档 §7.3 的三只全部实现 —— 巨像（震地）/ **虫母**（每 15s 召唤 2 只幼虫）/
**虚空行者**（免疫减速 + 每 10s 瞬移 15% 路径）。标准局第 10 波按 seed 抽一只（换种子 = 换 Boss），
无尽每 5 波按 `BOSS_ORDER` 轮换。**虫母的召唤数量是这轮唯一的数值坑**：设计文档写的 6 只实测只有 17.3%，
降到 2 只 + hp 9 才回到 63.0%（详见 CHANGELOG 0.29.0 的调参表）。

**联机改成「共用一张地图」（0.31.0，模型级改动）**：人数与路数解耦，房主在房间里选图
（4 张手工图 + 3 张 `coopMapDef` 大图），**塔位全队共享**（先到先得，每人仍有 8 座上限），
金币按 max(人数, 路数) 放大、基地血按路数放大，怪物生命按 `ratio = 人数/路数` 查表
（`COOP.hpByRatio`）。几何难度下沉到地图自己的 `hpMul`（coop2/3/4 = 0.49.2 重扫后 **1.25 / 1.40 / 1.08**；
0.31.0 原值 1.3/1.74/1.18）。协议 v6。

**塔的融合 ①-a（0.33.0，深度扩展第①步）**：两座**同类型 + 同等级 + 同主人**的塔 → 结果塔 `level+1`、
`fused+1`、累计投入合并，材料塔消失并**腾出一个塔位**，免费。质变不再看等级而看**有效阶位
`P = min(6, level + fused)`**：所以「Lv1+Lv1 → Lv2（P3）」会**提前**拿到 3 级质变，而金币升满的 Lv4
（P4）不会。①-a 的上限是 `TOWER_TIER_MAX = 4`；**①-b 的 Lv5 / Lv6 要等 §10.7 的两幕结构**（10 波里融不出来）。
协议 v8（`towers[].fused`）。**实测**：balanced 62.7% → **64.3%**、塔防流 48.7% → 57.3%、
纯经济流 41.3% → 36.0%（融合砍覆盖，取舍显形）。联机基线不变（AI 在联机里不融 —— 那时腾位对团队是纯亏）。

**波次考题（0.38.0，深度扩展第③步的 ③-c）**：第 3–8 波换成「每波一道考题」——
护甲 / 对空 / 数量 / 控制 / 结构 / 经济 六个标签，**用 seed 洗牌、一局各出现一次**，预告窗写明「本波考什么」。
两个「归一化」的坑都踩过并写进了 config：**① 归一生命 ≠ 归一难度**（考题怪更少 → 赏金少 33% → 后期发育不良，
混抽只有 22%；修法是 `EXAM_COUNT_MUL` 保收入 + `hpScale` 保危险）；**② 纯考题波太特化**（撞上弱项近乎全灭；
修法是 `EXAM_SKELETON` 每波垫 6 小兵 + 3 快速兵，让考题占 ~60%）。混抽 **64.7%**（0.37.0 是 63.7%）。
⚠️ §7.6 的「各标签差 < 10 点」没达到（48–82），原因与下一步写在 CHANGELOG 0.38.0。

**地图专属 Boss（0.39.0，第③步的 ③-d —— 第 ③ 步做完）**：6 张规则图各有一个 Boss，机制和那张图的规则配对：
钻地巨虫（矿坑，跳过 15%）/ 收税官（税关，漏怪加速 + 双倍扣血）/ 死灵法师（墓园，复活尸体）/
沼泽巨兽（沼泽，免疫毒 + 回血光环）/ 暗影（迷雾，没照明锁不住）/ 折跃者（传送门，群体前传 3%）。
挂法是 `MAP_DEFS[x].boss`；标准局 / 联机大图仍按 seed 抽（基线不动）。
**6 张图的 `hpMul` 全部重扫**（考题 + 专属 Boss 叠加后原来的值全失效：隘口 28.7%、传送门 27.3%、
交叉口反而 99.3%）→ 现在是 59.5–66.0%。⚠️ 这一轮先调反过一次方向（`hpMul` 是怪物生命倍率，调高 = 更难）。

**跨类配方（0.40.0，第④步的前半）**：配方框架 + **3 条配方** —— 霜矢塔（箭+冰，控制绑在输出上）、
瘟疫炮（炮+毒，毒从单体变群体）、攻城炮（狙击+炮，一座塔覆盖两段路）。
**配方融合 = 换类型、不变等级、不腾塔位、不可拆解**；配方塔只能同类融合、不能再配方（组合数封顶 14 种塔）。
另外三条（超导 / 磁暴 / 增幅形态）与锻造卡的图纸一起做。
⚠️ **AI 不会配方融合**（它只看总 DPS，判断不了「30% 减速」值多少），所以配方塔的价值没被测量到。

**20 波两幕（0.41.0，第⑤步 ⑤-a）**：标准局从 10 波变 20 波 —— 第一幕 1–10（曲线一字不改）、
**幕间整备**（塔位 +2 / 英雄上限 +5 / 融合核心 / 利息上限 120）、第二幕 11–20（另一条考题洗牌 + 第 15/20 两场 Boss，
**一局见三只 Boss**）、赏金 ×1.5。200 局 **60.0%**（10 波时代 63.7%，长度翻倍难度持平）。
⚠️ **第二幕的 `stepMul` 是 0.36（不是 1.9）**：考题系数 0.85–2.4 让「预算」和「实际生命」差一档，
第一版 1.9 直接 0%（全场死在第 11 波）。**①-b 超阶落地后这两个数必须重扫。**

**锻造卡 + forge 羁绊（0.42.0，第④步补完）**：配方从 3 条到 **6 条**（新增超导塔范围冻结+易伤 /
磁暴陷阱推回+瘫痪 / 增幅形态「光环赌一座塔」），加上 **12 张锻造卡**（6 图纸 + 淬火/余烬/回炉/共鸣/两张精通）
与 **forge 羁绊（2/3/4 档）**。开局只有 2 条配方，其余靠图纸 —— 「这局能融什么」每局不同。
⚠️ **`--forge on` 50.0% vs `--forge off` 58.7%**：差的 8.7 个点是**测量缺口**（AI 不会配方融合，图纸对它是废牌），
不是设计缺陷。任何「AI 用不了」的系统都要有这种 A/B 开关。


**卡池 94 张（0.43.0，⑤-b）**：补 24 张常规卡（英雄 8 / 塔防 10 / 资源 6），接的是新系统而不是再堆数值。
⚠️ **扩池会稀释强度**：70 张 50.0% → 94 张 **45.3%**。「池子的价值 = 平均值，不是最大值」——
和 0.36 的精英词条池翻倍同源。下一步要么给情境卡加密度、要么标稀有降低出现率、要么砍几张。

**超阶融合 Lv5 / Lv6（0.44.0，第①步 ①-b）**：`TOWER_TIER_MAX` 4 → 6，金币仍只能买到 Lv4；
**Lv6 需要融合核心**（商店 520 / 幕间送 1）；`TOWER_SUPER` 给 13 座塔各写 P≥5 超阶 / P=6 终极；
forge「神铸」（4 张）把门槛降到 P≥4。⚠️ **AI 测不出超阶**（它不会为一座塔投 2360 金），45.3% 与 0.43 逐位相同 ——
这是第三次同类盲区（配方 / 图纸 / 超阶）：**「要主动投入一条长线」的系统，局部最优的 AI 都测不出来**。

**拆解 + 跨人融合（0.45.0，第①步 ①-c —— 第①步做完）**：拆解（同类融合拆回两座 / 配方塔要「回炉」）、
跨人融合（只能配方、结果归发起者、70% 折共享金币、对方协锻商店 9 折、30 秒超时）、协议 v11。
顺手修掉 0.44 的「P 算式怪癖」：**不改算式，给超阶加一条等级门槛**（level ≥ 4）——
AI 因此少了一条「Lv3 白嫖超阶」的路径，混搭 45.3% → **43.3%**，这是修漏洞的代价。


**遗物 + 卡重铸（0.46.0，第④步 ④-d —— 第④步做完）**：8 个遗物（规则改写 + 代价，每局最多 2 个，
遗物匣 600 金三选一 / 幕间整备送一次）+ 卡重铸（两张同稀有度 → 一张高一级，耗 1 次重随、每局 3 次）。协议 v12。
第 ④ 步的四块（配方 / 锻造卡 / forge 羁绊 / 遗物+重铸）全部落地。


**第二幕曲线重扫（0.47.0，⑤-c —— v2.1 完成）**：新增「两幕诊断」（过第一幕 / 二幕条件通关率 / 二幕多走几波）。
原曲线下**二幕条件通关 82%**（白送）；两幕一起调后定案：`HP_GROWTH` 1.38 → **1.37**、`stepMul` 0.36 → **0.43**、
幕内 1.07 → **1.09**、考题系数 ×0.91。200 局：混搭 **47.0%**，过第一幕 72.5%，二幕条件通关 **64.8%**。
⚠️ `HP_GROWTH` 0.01 就是 8–12 个点（1.36→59.5 / 1.37→47.0 / 1.38→39.5），这是第一次动这条基线。

**Boss 掉落（0.48.0 · §7.5）**：金币进共享池、融合核心与传说卡归击杀者、终局 Boss 额外掉遗物三选一 ——
「打 Boss 是赚的」直接把混搭从 47.0% 抬到 **49.5%**（设计意图内的变简单）。

**巨盾 / 集群 / 停顿怪（0.49.0 · §7.4）**：§7.4 的 7 只结构向怪**全部落地**。
⚠️ 加完三只怪后混搭一度冲到 **68%** —— 「等效生命预算」第三次翻车：新怪占了预算份额，同一波里其它怪就变薄；
最后**逐个考题重扫 `hpCoef`**（数量考 3.6 / 控制考 2.4 / 结构考 2.15）才把它们压回 55–62%，
二幕 `stepMul` 也从 0.43 抬到 **0.60**（新怪把二幕推软了）。

**设计文档 v2.1 的 ①–⑤ 五步 + Boss 掉落，逐条对完。**

**地图规则（0.34.0 / 0.35.0，深度扩展第②步 —— 已做完）**：`MAP_RULES` 表 + **6 条规则 / 7 张图** ——
**矿坑**（蛇径：6 个天然塔位，其余岩壁花金币开凿，协议 v9 带 `excavated`）、**税关**（交叉口：中段收费 +

漏怪扣双倍血）、**沼泽**（新图：控制 ×0.5、毒伤 +50%）、**墓园**（隘口：击杀 30% 复活骷髅）、
**迷雾**（新图：只有英雄 200px / 辅助塔光环里的地面怪能被塔锁定）、**传送门**（新图：40% → 65% 瞬移）。
**规则都比预期狠**（同 hpMul 下 −12 到 −45 个点），所以每张图的 `hpMul` 都重新扫过：
蛇径 1.41→1.25、交叉口 1.47→**0.70**、隘口 0.80→0.62、沼泽 1.08、迷雾 1.04、传送门 0.98。
**标准局不加规则**，300 局仍是 64.3%（与 0.33.0 逐位相同）。`balance.mjs --norules` 是这条的验收工具。

**七张图 300 局**（`--fuse late`）：标准 64.3 / 蛇径 65.3 / 交叉口 67.0 / 隘口 65.7 / 沼泽 63.0 / 迷雾 63.7 / 传送门 65.7。

**结构向敌人 + 行为词条（0.36.0，深度扩展第③步的 ③-a）**：6 个行为词条进精英池
（召唤 / 隐匿 / 传承 / 反射 / 贪婪 / 入盾），4 只「每只一个动词」的敌人
（吞噬者吞塔 / 沉默者沉默塔 / 窃贼偷钱 / 护盾怪的盾只吃直接伤害）。
**只有护盾怪与吞噬者进了波次**（第 6 波 2 只 / 第 7 波 1 只），沉默者与窃贼**每只就值 −8 个点**
（AI 不会集火，真人会）→ 留给 ③-c 的「考题波次 + 会看标签的 AI」一起上。
**吞噬者的第一版把 balanced 打到 21.3%**（冷却 1.2 秒、不限次数 → 一次穿图吃掉半个塔阵）：
「路过就吞」必须加次数上限，这条写进了 config 的注释。

**验证状态**（2026-12-17，CHANGELOG 0.52.0）：
- `selftest.mjs` **1252 项** / `nettest.mjs` **113 项** / `e2e.mjs` **296 项** 全过
- `balance.mjs --runs 300`（默认 `--branch A`）：balanced **69.7%** / hero 40.7 / tower 53.3 / random 44.0 / synergy 39.3 / econ 45.3；两幕 79.7% / 87.4%；专精 A/B 单独 300 局为 69.3% / 70.7%（差 1.4 点）。
- 0.52.0 配方变种强制扫描：见下方「配方变种首轮扫描」；AI 默认不配方融合，默认 300 局基线逻辑上不变。
- 配方变种首轮扫描（50 局 / 格；`--only balanced --recipe <配方> --variant <key|classic>`，单机 pyro / standard / seed 1000）：

| 配方 | 经典 | 组合 1 | 组合 2 | 组合 3 | 组合 4 |
|---|---:|---:|---:|---:|---:|
| 霜矢塔 | 46.0% | 霜爆连珠 64.0% | 冰棱连射 60.0% | 穿甲霜爆 72.0% | 碎冰穿甲 66.0% |
| 瘟疫炮 | 50.0% | 集束瘟疫 70.0% | 腐蚀集束 66.0% | 重疫扩散 62.0% | 重炮蚀甲 68.0% |
| 攻城炮 | 36.0% | 处决集束 42.0% | 处决重炮 40.0% | 标记集束 36.0% | 标记重炮 46.0% |
| 超导塔 | 44.0% | 连锁霜爆 52.0% | 过载霜爆 54.0% | 碎冰链 54.0% | 碎冰超载 56.0% |
| 磁暴陷阱 | 38.0% | 连锁远送 40.0% | 过载远送 40.0% | 回充连锁 40.0% | 回充过载 36.0% |

  样本误差约 ±7 点；强制经典让源塔失去专精，数字只做同一行相对参考。穿甲霜爆首轮 76% 已压到 72%；磁暴陷阱四个变种与经典 38% 几乎同档（强制 AI 用陷阱 + 电磁本身偏弱，需人工 / 更聚焦沙盒复核）。
- 平衡：`balance.mjs --runs 300` 混搭 **71.0%** / 英雄 42.7 / 塔防 55.0 / 随机 47.3 / 羁绊 42.0 / 经济 41.0；
  两幕 84.3% / 84.2%；第 20 波 Boss 74.8% / 25.2% / 2.52；第 9 波精英 66.7% 不变；Plus 仍 70.0%
- 第 20 波：52 只 / 7 类小怪（10.2s 前出完），Boss 第 14 秒登场；联机房间 10 张地图，沼泽可选中
- 美术：`shots/tower-vfx2.png`（Lv4 / Lv5 / Lv6 光环）、`shots/tower-vfx-burst.png`（升级 / 融合爆发）

**验证状态**（2026-12-17，CHANGELOG 0.50.0 —— 历史记录）：
- 美术：13 座塔 × 1–6 级 `towerIcon` 全部返回 SVG；画廊 `shots/tower-levels2.png` 可见 4 金环 / 5 菱形 / 6 八芒星与底座星环
- 配方：卡池 **88 张** / 锻造 6 张（图纸卡已删）；6 条配方开局全开；冰 + 电磁 → 超导塔
- 跨人融合：同类请求 `mode='same'`（含两座已融合的配方塔）结果升 1 级、融合层 +1、70% 折金币；协议 **v15**
- `balance.mjs --runs 300`：混搭 **71.7%** / 英雄 46.3 / 塔防 56.7 / 随机 49.3 / 羁绊 43.0 / 经济 42.0；
  两幕 84.3% / 85.0%；Boss 44.4% / 55.6% / 2.78，精英 66.7% / 33.0% / 0.99（与 0.49.9 相同）
- Plus 200 局 **70.0%**（无变化）；联机 2/3/4 人曲线未重扫（跨人同类融合只影响真人）
- `selftest.mjs` **1055 项** / `nettest.mjs` **109 项** / `e2e.mjs` **281 项** 全过（+6：两座已融合配方塔的同类跨人 UI / 服务端 / 快照）

**验证状态（2026-12-16，CHANGELOG 0.49.9 —— 历史记录）**：
- `balance.mjs --runs 300`：混搭 **71.0%** / 英雄 44.7 / 塔防 57.7 / 随机 51.0 / 羁绊 47.0 / 经济 42.0；
  两幕：过第一幕 84.3% / 二幕条件 84.2%
- 第 10 波 Boss：击杀 44.4% / 漏过 55.6% / 平均漏血 2.78（生命 ×0.65、漏伤 5，比 0.49.8 的 59.2% 击杀更硬）；
  第 9 波精英：击杀 66.7% / 漏过 33.0% / 平均漏血 0.99（生命 320 → 240，比 0.49.8 的 38.0% 击杀更软）
- `selftest.mjs` **1047 项**（+1：第 9 波精英生命 240；Boss 断言改为 ×0.65）/ `nettest.mjs` **109 项** / `e2e.mjs` **275 项** 全过
- 新工具：`balance.mjs` 的「第 9 波精英」诊断与 `--elitehp` 扫参开关

**验证状态（2026-12-16，CHANGELOG 0.49.8 —— 历史记录）**：
- 手机 390×844 / 360×640 / 320×568 / 844×390：商店与强化改为底部 sheet，不再压住波次预告；
  320×568 与 844×390 的「开始这一波」在 sheet 打开时仍可点；塔位弹窗盖在技能坞 / 抽屉之上
- `e2e.mjs` **275 项**（+3：手机 sheet 不压波次预告、「开始这一波」仍可点、关闭按钮收起商店）
  / `selftest.mjs` **1046 项** / `nettest.mjs` **109 项** 全过
- 纯 UI / 表现层：**没有改 sim 数值**；单机/联机 AI 基线不变（72.7% / 57.3-57.7-53.7%）
- 截图：`shots/ui2-360x640-shop.png` / `ui2-320x568-shop.png` / `ui2-844x390-shop.png` / `ui2-360-context.png` / `ui2-360-owned.png`

**验证状态（2026-12-15，CHANGELOG 0.49.7 —— 历史记录）**：
- `selftest.mjs` **1046 项**（+4：跨人融合记录队友、双方塔伤合并 1.7、布尔卡取或、合并属性进 `towerStats`）
  / `nettest.mjs` **109 项**（协议 v14 快照带 `crossFrom`）/ `e2e.mjs` **272 项**（+2：快照 `crossFrom === 1`、塔面板显示「协锻 / 共享塔卡」）全过
- 卡牌合并：乘区 1+(A−1)+(B−1)，加法区相加，布尔取或；状态类卡通过怪物标记结算（毒扩散 / 灼烧爆炸 / 霜冻新星）
- AI 基线不变（AI 不会跨人融合）：balanced 72.7% / 联机 57.3 / 57.7 / 53.7%；这是玩家协作上限，没有 AI 数据可量

**验证状态（2026-12-15，CHANGELOG 0.49.6 —— 历史记录）**：
- 第 10 波 Boss：击杀 **18.5% → 59.2%**，漏过 **80.0% → 40.8%**，平均漏血 **8.00 → 2.04**（漏一次 10→5）；
  第 15 / 20 波 Boss 的数值未改（到达该波的局变多，诊断 72.1% / 85.2% 击杀）
- `balance.mjs --runs 300`：混搭 **72.7%** / 英雄 46.0 / 塔防 56.7 / 随机 52.3 / 羁绊 47.0 / 经济 44.3；
  两幕：过第一幕 83.0% / 二幕条件 87.6%（偏软，§8）；联机 2/3/4 人仍 57.3 / 57.7 / 53.7%
- Plus 200 局 **68.0%**（从 45.0% 回到目标带）；`selftest.mjs` **1042 项**（+4：第 10 波 Boss 生命 / 漏伤、第 15 波保持原值）/ `nettest.mjs` **109 项** / `e2e.mjs` **270 项** 全过
- 新增工具：`balance.mjs` 的「Boss 诊断」（10 / 15 / 20 波击杀率 / 漏过率 / 漏血）、`--bosshp` / `--w10` / `--act1boss` 扫参开关

**验证状态（2026-12-15，CHANGELOG 0.49.5 —— 历史记录）**：
- 手机商店：390×844 下每条描述都能看全（不再单行省略），抽屉宽度 > 视口 60%；
  `e2e` 新增 3 条断言（手机描述换行 / 不被裁、抽屉宽度；桌面描述不被省略）
- `selftest.mjs` **1038 项** / `nettest.mjs` **109 项** / `e2e.mjs` **270 项** 全过
- 纯 UI / 表现层：**没有改任何 sim 数值**，平衡基线仍是 0.49.2 的 42.7% / 联机 57.3 / 57.7 / 53.7%

**验证状态（2026-12-15，CHANGELOG 0.49.4 —— 历史记录）**：
- 缩放稳定性：同一块世界区域 1× vs 2× 的像素差异 **33.92 → 1.74**（12,490 → 526 像素）；
  缩放中 / 缩放后的截图差异 0.37%（没有地景跳变）；桌面 / 手机手势均 60.2 fps（最慢 16.8ms）
- `selftest.mjs` **1038 项** / `nettest.mjs` **109 项** / `e2e.mjs` **267 项** 全过
- 纯表现层：**没有改任何 sim 数值**，平衡基线仍是 0.49.2 的 42.7% / 联机 57.3 / 57.7 / 53.7%

**验证状态（2026-12-15，CHANGELOG 0.49.3 —— 历史记录）**：
- `selftest.mjs` **1038 项** / `nettest.mjs` **109 项** / `e2e.mjs` **267 项** 全过（只动表现层，sim 数值零改动）
- 七张地图截图对照：`shots/art-before-*` vs `shots/art-after-*`（标准 / 蛇径 / 交叉口 / 隘口 / 沼泽 / 迷雾 / 传送门）；
  `shots/game-swamp.png` 是真游戏里的沼泽；`shots/art-gallery-after2.png` 是重画后的怪物 + 新装饰
- 地图预览页 / 画廊页无报错；沼泽 60.3 fps、传送门 60.2 fps（最慢一帧 16.8ms）
- 平衡未复测：本版**没有改任何 sim 数值**，基线仍是 0.49.2 的 42.7% / 联机 57.3 / 57.7 / 53.7%

**验证状态（2026-12-15，CHANGELOG 0.49.2 —— 历史记录）**：
- `selftest.mjs` **1038 项**全过（联机几何倍率断言同步 1.25 / 1.40 / 1.08；4 人 1 路查表标签）
- `nettest.mjs` **109 项**全过 / `e2e.mjs` **267 项**全过
- `balance.mjs --coop 2/3/4 --runs 300`（人数 = 路数）：**57.3 / 57.7 / 53.7%**；两幕诊断 86.7/66.2、92.7/62.2、83.3/64.4
- `balance.mjs --coop 2/3/4 --map standard --runs 200`（人数 ≠ 路数，ratio 2/3/4）：**58.0 / 51.5 / 57.0%**
- `--coop 4 --map coop2` 68.0% / `--coop 4 --map coop3` 53.3%（各 150 局）；`--coop 3 --map coop2` 38.7%（未重扫，见 §8）
- `--coop 3 --map standard --hpmul` 扫参：2.52→23.3% / 2.2→35.5% / 1.9→47.5% / 1.8→55.8% / 1.75→65.0% / 1.6→70.0%

**验证状态（2026-12-15，CHANGELOG 0.49.1 —— 历史记录）**：
- `selftest.mjs` **1038 项**全过（+1：拆解 / 跨人融合 / 遗物 / 重铸都在指令白名单里）
- `nettest.mjs` **109 项**全过（84 → +25：协议 v11–v12 的拆解 / 跨人融合 / 遗物与重铸指令通路；含「布尔参数被拒」回归）
- `e2e.mjs` **267 项**全过（226 → +41：单机融合→拆解、联机跨人融合双向（含浏览器点「同意」）、HUD 测试台的遗物三选一 / 卡重铸 / Boss 掉落）
- `balance.mjs --runs 300`（0.49.1 实测）：混搭 **42.7%** / 英雄 24.7 / 塔防 30.0 / 随机 24.7 / 羁绊 24.3 / 经济 18.7
- 两幕诊断：过第一幕 65.7% / 二幕条件通关 **65.0%**
- ⚠️ 联机 2 / 3 / 4 人（各 120 局）：46.7 / **7.5** / 23.3%（3、4 人远低于 45–75%，v2.1 后未重扫，见 §8）

**验证状态（2026-12-08，CHANGELOG 0.49.0 —— 历史记录）**：
- `selftest.mjs` **1037 项**全过（+14：巨盾免疫 / 穿甲穿透 / 英雄不受影响 / 停顿怪停住 + 同伴加速 / 三只怪各自进了对的考题 / 集群血量 1/4）
- `nettest.mjs` **84 项**全过（协议 v13 不变）
- `e2e.mjs` **226 项**全过
- `balance.mjs --runs 200 --fuse late`：混搭 **44.0%** / 英雄 23.0 / 塔防 30.0 / 随机 25.0 / 羁绊 20.5 / 经济 18.0
- 两幕诊断：过第一幕 66.0% / 二幕条件通关 **66.7%**
- 单标签（`--exam`）：数量考 62% / 控制考 62% / 结构考 55%

**验证状态（0.48.0 的历史记录）**：
- `selftest.mjs` **1023 项**全过（+7：掉落明细 / 传说卡折算 / 终局 Boss 掉遗物 / loot 事件）
- `nettest.mjs` **84 项**全过（协议 **v13**：`lastLoot`）
- `e2e.mjs` **226 项**全过
- `balance.mjs --runs 200 --fuse late`：混搭 **49.5%** / 英雄 40.5 / 塔防 49.0 / 随机 39.0 / 羁绊 36.0 / 经济 30.5
- 两幕诊断：过第一幕 72.5% / 二幕条件通关 **68.3%**

**验证状态（0.47.0 的历史记录）**：
- `selftest.mjs` **1016 项**全过（两幕曲线断言同步：1.37 / 0.43 / 1.09）
- `nettest.mjs` **84 项**全过（协议 v12 不变）
- `e2e.mjs` **226 项**全过
- `balance.mjs --runs 200 --fuse late`：混搭 **47.0%** / 英雄 39.0 / 塔防 48.0 / 随机 33.0 / 羁绊 35.5 / 经济 25.0
- 两幕诊断：过第一幕 **72.5%** / 二幕条件通关 **64.8%** / 二幕平均多走 8.93 波

**验证状态（0.46.0 的历史记录）**：
- `selftest.mjs` **1016 项**全过（991 → +25：8 个遗物 / 最多 2 个 / 亡者之书 / 无瑕 / 催化剂 / 贪婪之眼 / 三选一 / 重铸）
- `nettest.mjs` **84 项**全过（协议 **v12**：relics / pendingRelic / fuseReq + pickRelic / reforge）
- `e2e.mjs` **226 项**全过
- `balance.mjs --only balanced --runs 150` = **42.7%**（0.45 是 43.3%，噪声内）

**验证状态（0.45.0 的历史记录）**：
- `selftest.mjs` **991 项**全过（967 → +24：拆解三分支 / 缺空塔位被拒 / 配方塔要「回炉」/ 跨人只能配方 / 70% 折金币 / 协锻 9 折 / 30 秒过期 / 超阶等级门槛）
- `nettest.mjs` **84 项**全过（协议升到 **v11**：crafted / recipeFrom / focusId / fuseReq + 三条新指令）
- `e2e.mjs` **226 项**全过
- `balance.mjs --only balanced --runs 150` = **43.3%**（0.44 是 45.3% —— 少了一条「Lv3 白嫖超阶」的路径）

**验证状态（0.44.0 的历史记录）**：
- `selftest.mjs` **966 项**全过（950 → +16：13 座塔的 P5/P6 / 箭塔暴击 20→35→穿透 / 神铸降到 P4 / Lv6 需要并消耗融合核心）
- `nettest.mjs` **84 项**全过（协议 v10 不变 —— `level` / `fused` 本来就在快照里）
- `e2e.mjs` **226 项**全过（塔面板多了「超阶 / 终极」两行）
- `balance.mjs --only balanced --runs 150` = **45.3%**（与 0.43.0 逐位相同 —— AI 不会攒超阶塔）

**验证状态（0.43.0 的历史记录）**：
- `selftest.mjs` **948 项**全过（新卡逐条：id 唯一 / 四个方向张数 / 每张都有 apply 与 tags）
- `nettest.mjs` **84 项**全过（协议 v10 不变）
- `e2e.mjs` **226 项**全过
- `balance.mjs --only balanced --runs 150` = **45.3%**（94 张）；对照：0.42 的 70 张是 50.0%（forge on）/ 58.7%（forge off）

**验证状态（0.42.0 的历史记录）**：
- `selftest.mjs` **948 项**全过（929 → +19：12 张锻造卡 / 图纸解锁 / 开局 2 条配方 / forge 三档 / 淬火 / 余烬 / 共鸣 / towerOnly / 25% 替换率）
- `nettest.mjs` **84 项**全过（协议 v10 不变 —— 图纸解锁按 owned 派生）
- `e2e.mjs` **226 项**全过（强化抽屉 7 个羁绊；13 座塔 × 3 级图标齐全）
- `balance.mjs --only balanced --runs 150`：`--forge on` **50.0%** / `--forge off` **58.7%**（差值是 AI 用不了配方融合）

**验证状态（0.41.0 的历史记录）**：
- `selftest.mjs` **927 项**全过（908 → +19：20 波 / actOf / 两幕曲线 / 第二幕考题与洗牌 / 一局三 Boss / 幕间整备只给一次）
- `nettest.mjs` **84 项**全过（协议 v10 不变 —— 波次结构由 seed 派生）
- `e2e.mjs` **226 项**全过（Plus 模式仍是 10 波）
- `balance.mjs --runs 200 --fuse late`：混搭 **60.0%** / 英雄 44.0 / 塔防 47.5 / 随机 41.5 / 羁绊 38.5 / 经济 25.5

**验证状态（0.40.0 的历史记录）**：
- `selftest.mjs` **908 项**全过（880 → +28：配方表 / 键归一化 / 配方融合改类型不改等级 / 投入合并 / 配方塔不能再配方 / 霜矢减速 / 瘟疫群体中毒 / 攻城炮对 Boss 加成）
- `nettest.mjs` **84 项**全过（协议 v10 不变 —— 配方塔只是 `towers[].type` 换了值）
- `e2e.mjs` **226 项**全过（塔面板多了一块紫色的「配方融合」按钮组；11 座塔 × 3 级都有图标）
- `balance.mjs --only balanced --runs 150` = **64.7%**（与 0.39.0 同档 —— AI 不会配方融合）

**验证状态（0.39.0 的历史记录）**：
- `selftest.mjs` **880 项**全过（861 → +19：6 只 Boss 逐条 / 每张图挂对 Boss / 尸体复活 / 免疫毒 / 回血光环 / 钻地 / 漏怪加速 / 暗影照明 / 群体传送）
- `nettest.mjs` **84 项**全过（协议仍是 **v10**）
- `e2e.mjs` **226 项**全过
- 七张图 200 局：标准 68.0 / 蛇径 65.5 / 交叉口 64.0 / 隘口 66.0 / 沼泽 59.5 / 迷雾 60.0 / 传送门 61.5

**验证状态（0.38.0 的历史记录）**：
- `selftest.mjs` **861 项**全过（843 → +18：考题区间长度 = 标签数 / 3–8 每波都有 / 6 个标签各一次 / 同 seed 同序 / 换 seed 变序 / 总生命 = 预算 / 骨架 / 幂等 / forceExam / hpScale）
- `nettest.mjs` **84 项**全过（协议仍是 **v10** —— 考题由 seed 派生，副本自己算得出来，不用进快照）
- `e2e.mjs` **226 项**全过（顺手把「商店购买」那条断言改成两个分支都断言，条数不再随货架浮动）
- `balance.mjs --runs 200 --fuse late`：混搭 **64.7%**（0.37.0 是 63.7%）
- `balance.mjs --exam <id>`（**6 连口径，只作参考**）：护甲 82 / 对空 78 / 数量 68 / 控制 62 / 结构 48 / 经济 64

**验证状态（0.37.0 的历史记录）**：
- `selftest.mjs` **843 项**全过（819 → +24：三只 Boss 的 P2/P3 / 转阶段清 debuff / 无敌 1 秒 / 残影 / 英雄中毒）
- `nettest.mjs` **84 项**全过（协议升到 **v10**：monsters 带 `phase` / `invulnUntil`）
- `e2e.mjs` **226 项**全过
- `balance.mjs --runs 300 --fuse late`：混搭 **63.7%** / 英雄 57.3 / 塔防 51.3 / 随机 53.0 / 羁绊 54.0 / 经济 46.3
- 单只 Boss（200 局）：巨像 67.5 / 虫母 63.0 / 虚空 67.5
- **Boss 阶段化只改过程不改通关率**（±1.5 个点）—— 原因与取舍写在 CHANGELOG 0.37.0

**验证状态（0.36.0 的历史记录）**：
- `selftest.mjs` **819 项**全过（785 → +34：6 个行为词条 / 4 只结构向怪 / 护盾与 DoT / 美术兜底）
- `nettest.mjs` **84 项**全过（协议仍是 v9 —— 这批全是纯 sim 字段）
- `e2e.mjs` **226 项**全过
- `balance.mjs --runs 200 --fuse late`：混搭 **67.0%** / 英雄 59.5 / 塔防 58.0 / 随机 58.0 / 羁绊 55.5 / 经济 44.0
  （AI 指纹变了：`d746ead9`；**67.0% 已接近 70% 红线**，③-c 改波次时必须一起看）

**验证状态（0.35.0 的历史记录）**：
- `selftest.mjs` **785 项**全过（757 → +28：迷雾照明 / 索敌 / 飞行怪 / 辅助塔当灯 / 被震晕不发光；传送门 40%→65% / 只触发一次 / 推回不跨门）
- `nettest.mjs` **84 项**全过（协议仍是 v9 —— 这两条规则都是纯 sim，没有新快照字段）
- `e2e.mjs` **226 项**全过（7 张地图 / 6 个规则标 / 14 条缩略图折线）
- `balance.mjs --runs 300 --fuse late`（标准局）：混搭 **64.3%**（与 0.33.0 相同 → 标准局没被规则污染）
- 七张地图各 300 局：标准 64.3 / 蛇径 65.3 / 交叉口 67.0 / 隘口 65.7 / 沼泽 63.0 / 迷雾 63.7 / 传送门 65.7

> 下面是 0.29–0.31 那一批的历史数字，**口径与现在不同**（那时没有融合、AI 也不会开凿/融合），
> 只留作「当时是多少」的档案，**不要拿来和上面几行比较**。

- `balance.mjs --runs 300 --stats`（0.29.0 口径，标准局，pyro，三只 Boss 混抽）：混搭 **62.3%** / 英雄 51.3% /
  塔防 49.0 / 随机 47.3 / 羁绊 49.0 / 经济 **41.3%**
- `balance.mjs --boss <id> --only balanced`：巨像 **66.0%**（200 局）/ 虫母 **63.0%**（150 局）/
  虚空行者 **66.0%**（200 局）
- **三只 × 六策略**（0.30.0 补测，150 局）：最吃亏的是「塔防流打虚空行者 45.3%」，
  对照巨像 47.3% —— 差 2 个点，判定为噪声；**「免疫减速专克控制流」在 AI 上没成立**，没加补偿
- 三座解锁塔（`--unlock`，0.17.0 量的，对照当时的 55.7%）：狙击 +7.6 / 电磁 +7.3 / 陷阱 +10.3
- `balance.mjs --mode plus --only balanced --runs 300`：**68.0%**（与 0.22.0 基线一致）
- `balance.mjs --map`（0.30.0 按三 Boss 重扫，300 局 balanced）：标准 62.3 / 蛇径 76.0 / 交叉口 46.7 / 隘口 69.3
  （单 Boss 时代是 63.7 / 78.0 / 48.3 / 71.0，每张 -1.4 ~ -2.0，同一量级 → 没动任何 `hpMul`）
- `balance.mjs --coop N --boss <id>`（0.30.0，150 局）：2 人 70.0 / 74.0 / 68.7、4 人 70.0 / 68.7 / 68.0
  （虫母 2 人局 74.0 贴上限，但 4 人局 68.7，判为噪声 → 没动数值；0.31.0 换成 `COOP.hpByRatio` 之后这条被重测）
- `balance.mjs --mode endless --only balanced --runs 100`：**12.1 波**（与 0.16.0 基线一致）
- `nettest.mjs` **75 项**全过（协议升到 **v5**：`bornAt` / `summonTimer` / `blinkTimer`）
- `e2e.mjs` **209 项**全过（0.31.0 +4：房间地图选择 / 塔位共享；0.30.0 没加 e2e —— Boss 只在第 10 波出现，
  跑一局太久，改由 selftest + `map-preview.html?mon=&tick=&freeze=1` 肉眼核对）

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

> **0.52.0 注**：本节下面关于数字 / 基线的段落是 0.18–0.31 时代的审计记录（当时的数字与结论只对当时有效）。
> **当前基线（300 局，0.51.0 默认 `--branch A` 实测）**：单机混搭 **69.7%** / 英雄 40.7 / 塔防 53.3 / 随机 44.0 / 羁绊 39.3 / 经济 45.3；
> 第 10 波 Boss 击杀 44.3% / 漏过 55.7% / 平均漏血 2.79（漏一次 5 血）；第 9 波精英击杀 68.8% / 漏过 30.9% / 平均漏血 0.93。
> 第 20 波 Boss 击杀 79.5% / 漏过 20.5% / 平均漏血 2.05。两幕诊断：过第一幕 79.7% / 二幕条件通关 **87.4%**（略高于 85% 参考软线）。
> 专精分支单独对照（`--only balanced --branch ...`，种子 1000，300 局）：A **69.3%** / B **70.7%** / smart **68.7%**（A/B 差 1.4 点；`off` 100 局 50.0% 仅对照）。
> 联机（人数 = 路数）2 / 3 / 4 人 0.51.0 **未重扫**，沿用 0.49.2 的 57.3 / 57.7 / 53.7%。
> 0.49.7 的跨人融合卡牌合并只影响玩家操作，AI 不会跨人融合，所以以上基线不变。
> 0.49.8 是手机 UI 布局，同样没有动 sim 数值。
> 0.49.9 回调了第一幕 Boss（0.5→0.65）并下调第 9 波精英（320→240）；两幕条件通关回到 84.2%，仍略偏软。
> 0.50.0 去掉 6 张图纸卡后卡池变浅，balanced 从 71.0 回到 71.7%；配方全开与跨人同类融合 AI 都吃不到，AI 数据只能看抽卡池效应。
> 0.50.1 第 20 波加 52 只小怪 / Boss 延后到 14s 后 balanced 回到 71.0%，两幕 84.2%；Plus 10 波不受影响。

**✅ 0.49.1 发现的联机曲线缺口已由 0.49.2 重扫解决**
- **联机（人数 = 路数，各 300 局）**：2 / 3 / 4 人 **57.3 / 57.7 / 53.7%**（原 42.0 / 6.7 / 22.0%，目标 45–75%）。
  coop2/3/4 的几何倍率 1.30 → **1.25** / 1.74 → **1.40** / 1.18 → **1.08**；
  两幕诊断：86.7 / 66.2、92.7 / 62.2、83.3 / 64.4（过第一幕 / 二幕条件通关）。
- **联机（人数 ≠ 路数，`COOP.hpByRatio`）**：2 / 3 / 4 人守 1 路 **58.0 / 51.5 / 57.0%**（各 200 局；原 40.0 / 23.3 / 8.0%）。
  1.88 → **1.55** / 2.52 → **1.80** / 3.50 → **2.00**。附属组合 4 人 × coop2 **68.0%**、4 人 × coop3 **53.3%**（150 局）。
- ⚠️ **仍未重扫**：3 人 × coop2 **38.7%**（ratio 1.5 的线性插值偏硬）、2 人 × coop3 **0%**（ratio < 1 设计上不补偿、属自选难度）、
  其余单机图上的多人组合、无尽（21.8 波）。扫参用 `balance.mjs --coop N --map <图> --coophp <值>`（地图几何倍率）
  / `--hpmul <值>`（`COOP.hpByRatio`）。

**🟡 待重扫 / 偏软（v2.1 之后）**
- **Plus** 0.50.0 实测 **70.0%**（200 局，0.50.1 只改 20 波不影响 10 波 Plus）；**无尽**平均 21.8 波仍未重扫。
- **二幕偏软**：0.51.0 后 balanced 的二幕条件通关 **87.4%**（A/B 单独 86.3 / 85.8；旧 0.50.1 为 84.2%，仍高于 85% 参考软线）——
  下次调二幕时先看 `Boss 诊断` 第 15 / 20 波与 `stepMul`；不要用给普通怪整体加血的方式压（设计文档 §4.8.6）。
- **五张规则图的 `hpMul` / 7 张图的分图基线**在 v2.1 之后也没有重扫。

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
- **`COOP.hpByRatio`（0.31.0）**：按「每人分到几条路」查表 `{1:1, 2:1.88, 3:2.52, 4:3.5}`，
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
  缩放瞬间（手指还在动）背景按旧图放大，会略糊；松手 120ms 后按当前倍率重画（0.49.4 起装饰不再重排，缩小 / 平移也有整图底图兜底）。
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
- **`COOP.hpByRatio` 曲线同样极陡**：同一 ratio 上 2.50 → 74.0%、2.54 → 65.0%（差 2% 生命 = 9 个点）。**改动必须重跑 `--coop N --map <图>`，一次只动 0.03–0.05。**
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
- **联机不支持中途加入**（只能观战）。中途加入会破坏「所有人同一份波次进度」的模型（0.31.0 起尤其如此：
  共享地图下没有「空出来的那一路」可以补位）。
- **联机共用地图（0.31.0）的已知边界**：
  - **人少守多路很难**：2 人守 4 路（ratio 0.5）不给生命减免，属于玩家自选难度，实测未单独量；
  - **蛇径 4 人局 43.3%** 偏低（长路 + 4 个人抢 8 个塔位），是全组合里最难的一格；
  - **房间选地图谁都能改**（和选英雄一样），没有「房主」概念，人多时可能互相抢着改；
  - 钱的放大用 `max(人数, 路数)`，这个比例没有实测验证过（例如 3 人守 2 路拿 3 份钱是否偏多）；
  - `p.lane` 这个字段还留着（现在只用于英雄出生点和界面显示），语义已经从「责任区」退化成「座位号」。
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
- **联机地图（0.23.0 → 0.31.0）**：`coopMapDef(2/3/4)` 是「多门 → 中央一座城」的多人专用大图
  （2 路 = Plus 合流图；3 路 = T 形 1920×1440；4 路 = 2×2 四角）。所有路 `base` 都写成地图中央
  → 渲染层去重只画一座城堡。**0.29.0 起它们按 `hpMul` 带几何难度（1.3 / 1.74 / 1.18）**。
  演示：`tools/map-preview.html?coop=3`（开发页）与 [`shots/map-coop3-1440.png`](shots/map-coop3-1440.png)。
  **0.31.0 起联机不再「按人数生成」**：这些图变成房间可选项，`--coop N` 默认就用 `coopN` 大图。
  满员局（人 = 路）`--coop 2/3/4 --runs 300` → **68.7 / 68.0 / 69.7%**；
  **共守单路图**（`--coop N --map standard`）→ 2 人 **66.3** / 3 人 **66.3** / 4 人 **68.3%**；
  硬图 `--coop 2 --map serpent` 53.3%、`--coop 4` 43.3%。
- **相机（0.25.0）**：默认「全图」，但**塔精灵不到 20 CSS px 时开局自动放大**（`renderer.defaultViewFor`，
  上限 4×）；联机对焦自己那路、单机对焦地图中心；`SLOT_HIT` 按绝对缩放折算（屏幕空间容差）；
  放大后画布外的漏怪有**边缘箭头**（每路一个 + 数量）。桌面行为完全没变。
- **多地图（0.31.0 起联机也能用；0.50.1 扩到 10 张）**：7 张单路图（含沼泽 / 迷雾 / 传送门规则图）+ 3 张多路图都可选；三张手工图**只在 pyro 上调过**，
  ranger / guardian 的地图胜率没测（英雄权重在长图 / 短图上不一样，隘口尤其可疑）。
  联机下沼泽 / 迷雾 / 传送门的规则组合也还没按 `--coop N --map <图>` 单独扫过（只验证了服务端可选、能进入对局）。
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

**Boss（0.30.0 之后）**
- **标准局一局只见一只 Boss**（按 seed 抽）—— **这是有意的，不是待办**：一局一个 Boss 是标准局的节奏，
  三只靠「换种子 / 打无尽」去遇见。用户 0.30.0 明确说这条不用改。
- 幼虫的「爬出来」只有入场缩放 + 破壳碎光，没有方向性的出生位移（要的话属于表现层小工程）。
- 瞬移残影是 3 个固定采样点：路径拐角很急时能看出是「跳着采的」。
- 入场缩放对所有怪物生效（包括出生门刷出来的小兵）；目前看着没问题，嫌多余可以只给 `summonType` 开。
- 三只的「有效难度」仍然只按 AI 量（0.30.0 补了六策略矩阵，塔防打虚空只差 2 点）；
  真人用冰塔流打虚空会不会难受，模拟器答不了。
- 多人时每路各一只 Boss 的机制叠加只量了总通关率，没量「最差那一路」的体验。

**界面（0.27.0 之后）**
- **紧凑档只是 16% 的缩小**，真正救命的是「折叠 + 不吃点击」。下一步可以考虑
  「战斗中自动收起信息面板，备战阶段再展开」——现在还得手动折。
- **波次预告折起来时会把「开始这一波」一起藏掉**（按钮在 `h3` 之后，`.wave.collapsed > *:not(h3)` 全隐藏）。
  手机右上角那块仍是最大的单块遮挡。要改的话得让折叠态保留按钮。
- **大档在 390 宽上状态条必然折成两行**（150% 的字塞不进 390），这是预期行为，不是 bug。
- **「界面」按钮在手机上进「⋯」里**，冷启动的新玩家不一定会点开找（开始界面第 4 条规则里写了）。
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
   2026-12-07 又遇到：这次 `HTTPS_PROXY` 是空的（没被注入），直连照样超时；
   但本机代理 `127.0.0.1:7890` 是活的，于是用
   `git -c http.proxy=http://127.0.0.1:7890 -c https.proxy=http://127.0.0.1:7890 push origin main`
   一次就过。**`-c` 只影响这一次命令，不改仓库配置**，所以可以放心用。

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
| 改界面布局 | `src/ui/hud.js` + `src/ui/style.css` + `index.html`。**0.26.0 起没有右栏了**：整个视口就是地图，界面是浮在地图上的小件（见 §5「界面锚点 / 抽屉 / 就地弹窗」）。位置由 `main.js` 的 `syncAnchors()` 每帧算好交给 `hud.setAnchors()`。**0.27.0 起操作按钮一律固定**（技能坞底部居中、系统按钮右下；跟着英雄走的只有名字芯片）——别再把按钮挂到跟随锚点上。**0.28.0 起所有浮件的尺寸都乘 `--ui`**：加一个浮件就写 `calc(Npx * var(--ui))`，别写死像素；触屏最小点击尺寸用 `max(44px, …)` 兜底。改完用 `shot.mjs --size 390x844` / `--size 844x390` / 默认桌面各看一眼，并跑 `e2e.mjs`（有一整节手机视口 + 联机手机断言） |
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
