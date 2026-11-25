/* 播放窗口缩放引擎（src/windowfit.ts）的场景验收：把引擎连同假窗口、假 DOM 打包进 node 跑，
   逐场景断言窗口调用序列。真实窗口行为（窗口管理器、装饰、缩放比）仍需桌面端手测。
   用法：node scripts/verify/verify_windowfit.mjs（临时断言脚本，不入 CI） */

import { build } from "esbuild";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = fileURLToPath(new URL("../..", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "r4e-windowfit-"));

/* ---------- 假窗口（顶替 @tauri-apps/api/window） ---------- */

writeFileSync(
  join(tmp, "fake_window.ts"),
  `
export const fake = {
  inner: { width: 1000, height: 720 }, // 客户区（物理像素）
  pos: { x: 100, y: 60 }, // 外框左上角
  deco: { w: 16, h: 39 }, // 窗框
  fullscreen: false,
  maximized: false,
  monitor: null,
  calls: [] as string[],
  landDelay: 0, // 落地延迟（毫秒）：>0 模拟「promise 已决、窗口尚未变」
  onLanded: null as null | (() => void),
};
let live: { inner: { width: number; height: number }; pos: { x: number; y: number } } | null = null;
function land() {
  if (!live) return;
  const changed =
    live.inner.width !== fake.inner.width ||
    live.inner.height !== fake.inner.height ||
    live.pos.x !== fake.pos.x ||
    live.pos.y !== fake.pos.y;
  Object.assign(fake.inner, live.inner);
  Object.assign(fake.pos, live.pos);
  live = null;
  if (changed) fake.onLanded?.();
}
export class PhysicalSize {
  constructor(public width: number, public height: number) {}
}
export class PhysicalPosition {
  constructor(public x: number, public y: number) {}
}
const api = {
  outerPosition: async () => new PhysicalPosition(fake.pos.x, fake.pos.y),
  innerSize: async () => new PhysicalSize(fake.inner.width, fake.inner.height),
  outerSize: async () => new PhysicalSize(fake.inner.width + fake.deco.w, fake.inner.height + fake.deco.h),
  isFullscreen: async () => fake.fullscreen,
  isMaximized: async () => fake.maximized,
  setSize: async (s: PhysicalSize) => {
    fake.calls.push(\`setSize:\${s.width}x\${s.height}\`);
    live = { inner: { width: s.width, height: s.height }, pos: live?.pos ?? { ...fake.pos } };
    if (fake.landDelay > 0) setTimeout(land, fake.landDelay);
    else land();
  },
  setPosition: async (p: PhysicalPosition) => {
    fake.calls.push(\`setPosition:\${p.x},\${p.y}\`);
    live = { inner: live?.inner ?? { ...fake.inner }, pos: { x: p.x, y: p.y } };
    if (fake.landDelay > 0) setTimeout(land, fake.landDelay);
    else land();
  },
  unmaximize: async () => {
    fake.calls.push("unmaximize");
    fake.maximized = false;
    fake.inner = { width: 1000, height: 720 }; // 系统记住的还原尺寸
    fake.pos = { x: 100, y: 60 };
  },
  maximize: async () => {
    fake.calls.push("maximize");
    fake.maximized = true;
  },
};
export function getCurrentWindow() {
  return api;
}
export function currentMonitor() {
  return Promise.resolve(fake.monitor);
}
`
);

const out = await build({
  stdin: {
    contents:
      'export { computeFit, fit, release } from "./src/windowfit.ts";\n' +
      `export { fake } from ${JSON.stringify(join(tmp, "fake_window.ts"))};`,
    resolveDir: repo,
    loader: "ts",
  },
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
  alias: { "@tauri-apps/api/window": join(tmp, "fake_window.ts") },
  logLevel: "silent",
});
writeFileSync(join(tmp, "bundle.mjs"), out.outputFiles[0].text);

/* ---------- 假 DOM ---------- */

const winListeners = new Map();
const docListeners = new Map();
const bodyClasses = new Set();
const observers = [];
const listen = (map, type, fn) => map.set(type, [...(map.get(type) ?? []), fn]);
const fire = (map, type) => (map.get(type) ?? []).forEach((fn) => fn({ type }));

globalThis.window = globalThis;
window.addEventListener = (type, fn) => listen(winListeners, type, fn);
window.devicePixelRatio = 1;
globalThis.document = {
  fullscreenElement: null,
  body: {
    classList: {
      contains: (c) => bodyClasses.has(c),
      add: (...cs) => cs.forEach((c) => bodyClasses.add(c)),
      remove: (...cs) => cs.forEach((c) => bodyClasses.delete(c)),
    },
  },
  addEventListener: (type, fn) => listen(docListeners, type, fn),
};
globalThis.ResizeObserver = class {
  constructor(cb) {
    this.cb = cb;
    this.el = null;
    observers.push(this);
  }
  observe(el) {
    this.el = el;
  }
  disconnect() {
    this.el = null;
  }
};

const { computeFit, fit, release, fake } = await import(pathToFileURL(join(tmp, "bundle.mjs")).href);

/* ---------- 场景工具 ---------- */

const WORK = { position: { x: 0, y: 40 }, size: { width: 2560, height: 1400 } };
let dpr = 1;
const setDpr = (v) => {
  dpr = v;
  window.devicePixelRatio = v; // 引擎读的是它
};
let chrome = { w: 200, h: 150 }; // 客户区里显示区以外的界面占位（CSS 像素）
const stageOf = () => ({
  getBoundingClientRect: () => ({
    width: Math.max(0, fake.inner.width / dpr - chrome.w),
    height: Math.max(0, fake.inner.height / dpr - chrome.h),
  }),
});

/** 窗口变化已渲染：派发 resize，并通知观察着显示区的 ResizeObserver（浏览器里在后续帧） */
const render = () => {
  fire(winListeners, "resize");
  observers.filter((o) => o.el).forEach((o) => o.cb([]));
};
fake.onLanded = () => setTimeout(render, 0);
const modeEvent = () => fire(docListeners, "rb-fullscreen-changed");

const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms)); // SETTLE_MS(120) 之后
const cool = () => settle(900); // 越过 FORCE_MS(800)：之后的尺寸变化才算用户所为
let failures = 0;
let checks = 0;
function check(name, actual, expected) {
  checks++;
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    failures++;
    console.log(`  ✗ ${name}\n      实际: ${a}\n      预期: ${e}`);
  } else {
    console.log(`  ✓ ${name}`);
  }
}
const section = (title) => console.log(`\n[${title}]`);
const inner = () => [fake.inner.width, fake.inner.height];
const pos = () => [fake.pos.x, fake.pos.y];

function reset() {
  fake.calls = [];
  fake.inner = { width: 1000, height: 720 };
  fake.pos = { x: 100, y: 60 };
  fake.deco = { w: 16, h: 39 };
  fake.fullscreen = false;
  fake.maximized = false;
  fake.monitor = WORK;
  fake.landDelay = 0;
  setDpr(1);
  chrome = { w: 200, h: 150 };
  bodyClasses.clear();
}

/** 一个借用者：记下接管回调次数（借用者切回适应窗口再 release 一次，应为空操作） */
function borrower() {
  const b = { token: {}, takeovers: 0, outcomes: [] };
  b.run = (w, h, factor) =>
    fit({
      token: b.token,
      stage: stageOf(),
      contentW: w,
      contentH: h,
      factor,
      onTakeover: () => {
        b.takeovers++;
        release(b.token);
      },
    }).then((r) => b.outcomes.push(r));
  return b;
}

/* 系统进出全屏：窗口铺满屏幕 / 回到全屏前的尺寸 */
let preFs = null;
const enterFs = () => {
  preFs = { ...fake.inner };
  fake.fullscreen = true;
  bodyClasses.add("fs-immersive");
  fake.inner = { width: 2560, height: 1400 };
  modeEvent();
  render();
};
const exitFs = () => {
  fake.fullscreen = false;
  bodyClasses.clear();
  if (preFs) fake.inner = preFs;
  modeEvent();
  render();
};

try {
  /* ========== 纯计算 ========== */
  section("computeFit 纯计算");
  {
    const base = { contentW: 1920, contentH: 1080, factor: 1, dpr: 2, win: { x: 300, y: 200, w: 2000, h: 1400 }, stageW: 900, stageH: 600, decoW: 16, decoH: 39 };
    // 界面占位 = 2000 − 900×2 = 200 宽、1400 − 600×2 = 200 高；目标客户区 = 内容 + 界面占位
    check("2x 屏 1:1（内容按物理像素，界面占位换算后原样加上）", computeFit(base), { x: 300, y: 200, w: 2120, h: 1280, clamped: false });
    check("50% 档", computeFit({ ...base, factor: 0.5 }), { x: 300, y: 200, w: 1160, h: 740, clamped: false });
    const work = { x: 0, y: 40, w: 2560, h: 1400 };
    // 200%：想要 4040×2360 → 钳到 2560−16、1400−39；右/下出屏 → 平移到 (0, 40)
    check("200% 超屏：钳到工作区并平移回来", computeFit({ ...base, factor: 2, work }), { x: 0, y: 40, w: 2544, h: 1361, clamped: true });
    // 尺寸没超屏但底部出屏（200+1280+39 > 1440）：只把 y 平移回工作区
    check("尺寸不超屏、底部出屏：只平移 y", computeFit({ ...base, factor: 1, work }), { x: 300, y: 121, w: 2120, h: 1280, clamped: false });
    check("小视频 50% 不设下限", computeFit({ ...base, contentW: 320, contentH: 180, factor: 0.5 }), { x: 300, y: 200, w: 360, h: 290, clamped: false });
  }

  /* ========== 引擎 ========== */
  section("选档位：窗口按视频原始尺寸调整，之后不再反复改动");
  reset();
  {
    const b = borrower();
    await b.run(1280, 720, 1);
    check("目标客户区 = 1280+200 × 720+150", fake.calls, ["setSize:1480x870"]);
    check("结果", b.outcomes, [{ clamped: false, applied: true }]);
    await settle();
    check("对账收敛：没有多余的窗口调用", fake.calls, ["setSize:1480x870"]);
    check("显示区恰为视频尺寸", stageOf().getBoundingClientRect().width, 1280);
    check("未接管", b.takeovers, 0);
    release(b.token);
    await settle();
  }

  section("切回适应窗口：立即还原借用前的窗口");
  reset();
  {
    release({}); // 不是借用者：空操作
    const b = borrower();
    await b.run(1280, 720, 1);
    fake.calls = [];
    release(b.token);
    await settle();
    check("还原尺寸与位置", { calls: fake.calls, inner: inner(), pos: pos() }, { calls: ["setSize:1000x720"], inner: [1000, 720], pos: [100, 60] });
    release(b.token);
    await settle(200);
    check("重复还原为空操作", fake.calls, ["setSize:1000x720"]);
  }

  section("进出无边框：显示区随界面占位变化，窗口自动重算保持档位");
  reset();
  {
    const b = borrower();
    await b.run(1280, 720, 1);
    fake.calls = [];
    // 进无边框：各栏隐藏、窗框消失；设本平台外框不变、客户区长大窗框那么多
    chrome = { w: 0, h: 0 };
    fake.deco = { w: 0, h: 0 };
    fake.inner = { width: 1496, height: 909 };
    render(); // 窗口先变、显示形态事件后到（最不利的顺序）
    await new Promise((r) => setTimeout(r, 30));
    bodyClasses.add("fs-immersive", "borderless");
    modeEvent();
    await settle();
    check("进无边框后窗口外框 = 视频尺寸（真 1:1）", fake.calls, ["setSize:1280x720"]);
    check("显示区", stageOf().getBoundingClientRect().width, 1280);
    check("未接管", b.takeovers, 0);

    fake.calls = [];
    bodyClasses.clear(); // 退无边框：事件先到、窗口后变
    modeEvent();
    chrome = { w: 200, h: 150 };
    fake.deco = { w: 16, h: 39 };
    render();
    await settle();
    check("退无边框后补回界面占位", fake.calls, ["setSize:1480x870"]);
    check("未接管", b.takeovers, 0);
    release(b.token);
    await settle();
  }

  section("侧栏/面板开合（窗口没变、显示区变了）：窗口补齐");
  reset();
  {
    const b = borrower();
    await b.run(1280, 720, 1);
    fake.calls = [];
    chrome = { w: 500, h: 150 }; // 打开 300px 的右侧面板
    render();
    await settle();
    check("窗口加宽 300，显示区不变", fake.calls, ["setSize:1780x870"]);
    check("显示区", stageOf().getBoundingClientRect().width, 1280);
    chrome = { w: 200, h: 150 };
    render();
    await settle();
    check("面板关闭收回", fake.calls, ["setSize:1780x870", "setSize:1480x870"]);
    release(b.token);
    await settle();
  }

  section("手动改窗口（拖边缘）：视为接管，静默回适应窗口，离开时不再还原");
  reset();
  {
    const b = borrower();
    await b.run(1280, 720, 1);
    await cool();
    fake.calls = [];
    fake.inner = { width: 1200, height: 800 };
    render();
    await settle();
    check("接管回调一次", b.takeovers, 1);
    check("接管后引擎不动窗口", fake.calls, []);
    release(b.token);
    await settle();
    check("离开时不还原", { calls: fake.calls, inner: inner() }, { calls: [], inner: [1200, 800] });
    chrome = { w: 300, h: 150 };
    render();
    await settle();
    check("接管后显示区变化不再补算", { calls: fake.calls, stage: stageOf().getBoundingClientRect().width }, { calls: [], stage: 900 });
  }

  section("最大化窗口（用户行为）：同属接管");
  reset();
  {
    const b = borrower();
    await b.run(1280, 720, 1);
    await cool();
    fake.calls = [];
    fake.maximized = true;
    fake.inner = { width: 2560, height: 1400 };
    render();
    await settle();
    check("接管回调一次、不动窗口、保持最大化", { takeovers: b.takeovers, calls: fake.calls, maximized: fake.maximized }, { takeovers: 1, calls: [], maximized: true });
  }

  section("引擎自己改动窗口后的 resize 不被当成接管（promise 已决、窗口 30ms 后才落地）");
  reset();
  {
    fake.landDelay = 30;
    const b = borrower();
    await b.run(1280, 720, 1);
    await cool();
    check("最终尺寸正确", inner(), [1480, 870]);
    check("未接管", b.takeovers, 0);
    check("没有多余改动", fake.calls, ["setSize:1480x870"]);
    release(b.token);
    await settle();
  }

  section("视频间交接：切到另一个带档位的视频，不先还原再借用，借用前的窗口保留");
  reset();
  {
    const a = borrower();
    await a.run(1280, 720, 1);
    fake.calls = [];
    const c = borrower();
    release(a.token);
    await c.run(320, 180, 2); // 同一拍内交接：640+200 × 360+150
    await settle();
    check("交接只按新视频调一次", fake.calls, ["setSize:840x510"]);
    release(c.token);
    await settle();
    check("最终还原到最开始的窗口", { calls: fake.calls, inner: inner(), pos: pos() }, { calls: ["setSize:840x510", "setSize:1000x720"], inner: [1000, 720], pos: [100, 60] });
    check("都没被接管", [a.takeovers, c.takeovers], [0, 0]);
  }

  section("全屏：期间挂起不动窗口，档位保留，退出全屏续上；全屏中离开视频则退出全屏后还原");
  reset();
  {
    const b = borrower();
    fake.fullscreen = true; // 已经全屏时选档位
    bodyClasses.add("fs-immersive");
    await b.run(1280, 720, 1);
    await settle();
    check("全屏中选档位不动窗口", fake.calls, []);
    preFs = { width: 1000, height: 720 };
    exitFs();
    await settle();
    check("退出全屏后按档位调整", fake.calls, ["setSize:1480x870"]);

    fake.calls = [];
    enterFs();
    await settle();
    check("进全屏不动窗口", fake.calls, []);
    release(b.token);
    await settle(400);
    check("全屏中离开视频：暂不还原", fake.calls, []);
    exitFs();
    await settle(400);
    check("退出全屏后还原", fake.calls, ["setSize:1000x720"]);
    check("未接管", b.takeovers, 0);
  }

  section("借用前是最大化的窗口：先还原成普通窗口再按档位调整，离开时恢复最大化");
  reset();
  {
    fake.maximized = true;
    fake.inner = { width: 2560, height: 1400 };
    fake.pos = { x: 0, y: 40 };
    const b = borrower();
    await b.run(1280, 720, 1);
    await settle();
    check("调用序列", fake.calls, ["unmaximize", "setSize:1480x870"]);
    fake.calls = [];
    release(b.token);
    await settle();
    check("还原尺寸后重新最大化", fake.calls, ["setSize:1000x720", "maximize"]);
    check("最大化状态", fake.maximized, true);
  }

  section("超出屏幕：钳到工作区（不含任务栏），左上角仅因出屏而平移，结果带 clamped");
  reset();
  {
    const b = borrower();
    await b.run(3840, 2160, 1);
    await settle();
    check("调用", fake.calls, ["setSize:2544x1361", "setPosition:0,40"]);
    check("结果", b.outcomes, [{ clamped: true, applied: true }]);
    release(b.token);
    await settle();
    check("还原（含位置）", { calls: fake.calls, inner: inner(), pos: pos() }, { calls: ["setSize:2544x1361", "setPosition:0,40", "setSize:1000x720", "setPosition:100,60"], inner: [1000, 720], pos: [100, 60] });
  }

  section("跨缩放比不同的屏幕：物理尺寸变了但属对账重算，不判接管");
  reset();
  {
    const b = borrower();
    await b.run(1280, 720, 1);
    await cool();
    fake.calls = [];
    setDpr(2); // 挪到 2x 屏：CSS 尺寸不变、物理尺寸翻倍
    fake.inner = { width: 2960, height: 1740 };
    render();
    await settle(500);
    check("按 2x 重算（1280 + 200×2 × 720 + 150×2）", fake.calls, ["setSize:1680x1020"]);
    check("显示区 CSS 尺寸 = 1280/2", stageOf().getBoundingClientRect().width, 640);
    check("未接管", b.takeovers, 0);
    release(b.token);
    await settle();
  }

  section("连播换到分辨率不同的视频 / 换档位：按新参数重算");
  reset();
  {
    const b = borrower();
    await b.run(1280, 720, 1);
    await settle();
    fake.calls = [];
    await b.run(1920, 1080, 0.5); // 新视频 1080p，档位 50%
    await settle();
    check("目标 = 960+200 × 540+150", fake.calls, ["setSize:1160x690"]);
    release(b.token);
    await settle();
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} 项通过`);
if (failures) {
  console.log("失败");
  process.exit(1);
}
