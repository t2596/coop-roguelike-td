// 确定性随机数（mulberry32）。
// 铁律：sim 内禁止使用 Math.random()，全部随机走这里。
// 同样的种子 + 同样的指令序列 = 同样的结果，这是联机同步和模拟器复现的前提。

export function makeRng(seed = 1) {
  let a = seed >>> 0;

  function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  return {
    /** [0,1) */
    next,
    /** [min, max] 闭区间整数 */
    int(min, max) {
      return min + Math.floor(next() * (max - min + 1));
    },
    /** 概率 p 命中 */
    chance(p) {
      return next() < p;
    },
    /** 从数组中随机取一个 */
    pick(arr) {
      return arr[Math.floor(next() * arr.length)];
    },
    /** 按权重抽取：items 为 [{w: 权重, ...}]，返回该元素 */
    weighted(items) {
      let total = 0;
      for (const it of items) total += it.w;
      let r = next() * total;
      for (const it of items) {
        r -= it.w;
        if (r <= 0) return it;
      }
      return items[items.length - 1];
    },
    /** 导出内部状态，用于快照 / 断线重连 */
    getState() {
      return a;
    },
    setState(s) {
      a = s >>> 0;
    },
  };
}
