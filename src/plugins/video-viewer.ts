/* 视频查看插件：播放常见视频格式（含 zip 内视频）。
   基础功能：播放/暂停、进度条跳转、时间显示、倍速、音量/静音、全屏、
   同目录/同压缩包内上一个/下一个、自动连播、重开续播（>3 秒才恢复，播完清除）、
   最小化到托盘仍播放（可选，仅托盘路径豁免暂停）。
   播放窗口缩放（windowfit.ts）：按视频原生尺寸的 50%/100%/150%/200% 调整应用窗口
   （100% = 像素 1:1），默认「适应窗口」不动窗口，每次打开都从适应窗口开始；
   离开视频视图窗口还原，期间手动改窗口即让位回适应窗口；全屏下不可用，无边框照常。
   大文件：声明 wantsStream——本地文件、本地 zip 存储型条目与 SMB 远程普通文件走宿主 read4ever-stream://
   协议（HTTP Range 分块，2GB+ 不整读内存），流式失败（远程 zip 条目、压缩条目等）自动回退字节整读。
   移动端就绪（docs/iOS移植方案.md D3/D4）：<video playsinline>、纯点击交互、
   触屏隐藏音量控件与播放窗口缩放入口（iOS 音量由系统控制；无可由应用调整的窗口）、
   全屏走宿主公共沉浸模块（fullscreen.ts）；自动播放被策略拒绝时静默停在首帧。
   多实例：视图态全部迁入 VideoView 类（每个标签页独立实例）；
   用户偏好（自动连播/倍速）保持模块级共享。 */
import * as app from "../app";
import { toggle as fsToggle } from "../fullscreen";
import * as mediaDock from "../mediaDock";
import { showDropdown } from "../dropdown";
import { isTouch } from "../platform";
import * as windowFit from "../windowfit";
import { activeViewId, instanceOf, pluginSetting, setPluginSetting } from "./registry";
import { iconHtml } from "../icons";
import type { MenuItemDef } from "../dropdown";
import type { PluginOpenContext, PluginViewInstance, Read4EverPlugin } from "./types";

const PID = "video-viewer";
const EXTENSIONS = [".mp4", ".m4v", ".webm", ".mov", ".ogv", ".mkv"];

const MIME: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".ogv": "video/ogg",
  ".mkv": "video/x-matroska",
};

const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];

/* 播放窗口缩放档位（相对视频原生尺寸的倍数）；0 = 适应窗口（不动窗口） */
const WIN_SCALES = [0.5, 1, 1.5, 2];
const winScaleLabel = (k: number): string => (k === 1 ? "100%（原始大小）" : `${k * 100}%`);

/* 固定设置（持久化于 settings.pluginSettings；模块级共享用户偏好） */
let autoplayNext = pluginSetting<boolean>(PID, "autoplayNext", true);
let defaultRate = pluginSetting<number>(PID, "rate", 1);
let trayKeepPlaying = pluginSetting<boolean>(PID, "trayKeepPlaying", false); // 最小化到托盘仍播放：仅托盘路径豁免全停

/* ========== 续播位置（模块级共享：path → 秒；上限 300 条，Map 插入序淘汰最旧） ========== */

const positions = new Map<string, number>();
try {
  const raw = pluginSetting<string>(PID, "positions", "");
  if (raw) {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      for (const [k, v] of Object.entries(parsed as Record<string, number>))
        if (typeof v === "number" && v > 0) positions.set(k, v);
  }
} catch {
  /* 损坏忽略：无续播 */
}
let positionsDirty = false;

function setPosition(path: string, sec: number): void {
  positions.delete(path); // 重插到 Map 尾部 = 最近使用
  positions.set(path, sec);
  while (positions.size > 300) {
    const oldest = positions.keys().next().value;
    if (oldest === undefined) break;
    positions.delete(oldest);
  }
  positionsDirty = true;
}

function clearPosition(path: string): void {
  if (positions.delete(path)) {
    positionsDirty = true;
    persistPositions();
  }
}

function persistPositions(): void {
  if (!positionsDirty) return;
  positionsDirty = false;
  setPluginSetting(PID, "positions", JSON.stringify(Object.fromEntries(positions)));
}

/** 菜单动作的视图侧落点：当前激活视图若为本插件的实例则返回之
 *  （无视图/其他插件视图激活时为 null，菜单只改设置不动视图，与旧版行为一致） */
function liveView(): VideoView | null {
  const inst = instanceOf(activeViewId());
  return inst instanceof VideoView ? inst : null;
}

/** 播放窗口缩放选项（顶栏下拉与插件菜单共用）；note 非空 = 当前不可用：全部禁用并在末尾说明 */
function winScaleItems(cur: () => number, pick: (k: number) => void, note: string | null): MenuItemDef[] {
  const items: MenuItemDef[] = [
    { label: "适应窗口", checked: () => cur() === 0, disabled: !!note, action: () => pick(0) },
    ...WIN_SCALES.map((k) => ({
      label: winScaleLabel(k),
      checked: () => cur() === k,
      disabled: !!note,
      action: () => pick(k),
    })),
  ];
  return note ? [...items, { sep: true }, { label: note, disabled: true }] : items;
}

const baseName = (p: string): string => p.split(/[\\/]/).filter(Boolean).pop() || p;

const extMime = (p: string): string => {
  const m = p.toLowerCase().match(/\.[a-z0-9]+$/);
  return (m && MIME[m[0]]) || "video/mp4";
};

const fmtTime = (sec: number): string => {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const s = Math.floor(sec % 60);
  const m = Math.floor((sec / 60) % 60);
  const h = Math.floor(sec / 3600);
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  return (h > 0 ? `${h}:` : "") + `${mm}:${String(s).padStart(2, "0")}`;
};

/* ========== 视图实例 ========== */

class VideoView implements PluginViewInstance {
  viewId = "";
  private ctx: PluginOpenContext | null = null;
  private video: HTMLVideoElement | null = null;
  private globalIdx = 0;
  private loadedPath = ""; // video 元素当前实际加载的媒体路径（与 UI 展示路径的职责区分）
  private lastSlot = -1; // 15 秒槽位：播放中按槽落盘续播位置
  private seeking = false; // 用户正在拖进度条：timeupdate 暂不回写滑杆
  private sessionEl: HTMLElement | null = null; // 媒体坞完整控制行（挂在 #media-dock，不在 host 内）
  private mdPlay: HTMLButtonElement | null = null;
  private mdCur: HTMLElement | null = null;
  private mdProgress: HTMLInputElement | null = null;
  private mdDur: HTMLElement | null = null;
  private currentStream = false; // 当前视频是否走流式 URL（错误回退判断用）
  private urlCache = new Map<string, string>();
  private streamFailed = new Set<string>(); // 流式失败的目标（压缩 zip 条目等）：会话内回退整读
  /** 流式失败后的自愈重试标记（每路径每次失败至多重试一次；元数据成功加载即重置） */
  private streamRetried = new Set<string>();
  private activeVisible = false; // 仅激活 tab 的实例响应键盘
  private winScale = 0; // 播放窗口缩放档位（0 = 适应窗口）：每次打开从适应窗口开始，不跨会话保留

  /* ========== DOM 查询（实例面板内） ========== */

  private q<T extends Element>(sel: string): T | null {
    return this.ctx ? (this.ctx.host.querySelector(sel) as T | null) : null;
  }

  /* ========== 字节 / URL ========== */

  private async ensureUrl(path: string): Promise<string> {
    const hit = this.urlCache.get(path);
    if (hit) return hit;
    const c = this.ctx;
    if (!c) throw new Error("视图已关闭");
    const bytes = await c.loadBytes(path);
    if (!this.ctx) throw new Error("视图已关闭"); // 等待期间被关闭：不创建 URL
    const blob = new Blob([bytes.slice().buffer as ArrayBuffer], { type: extMime(path) });
    const url = URL.createObjectURL(blob);
    this.urlCache.set(path, url);
    if (this.urlCache.size > 4) {
      // 淘汰最旧的非当前条目
      const cur = this.ctx.siblings[this.globalIdx];
      const oldest = [...this.urlCache.keys()].find((k) => k !== cur);
      if (oldest) {
        const u = this.urlCache.get(oldest);
        this.urlCache.delete(oldest);
        if (u) URL.revokeObjectURL(u);
      }
    }
    return url;
  }

  /* ========== 加载与切换 ========== */

  private async loadVideo(index: number, autoplay: boolean): Promise<void> {
    if (!this.ctx || !this.video) return;
    this.saveCurrentPosition(); // 切换/重载：落盘上一视频位置
    this.globalIdx = Math.max(0, Math.min(index, this.ctx.siblings.length - 1));
    const path = this.ctx.siblings[this.globalIdx] || this.ctx.path;
    try {
      // 优先流式（2GB+ 文件按 Range 分块拉取，本地/本地 zip 存储型条目/SMB 普通文件）；失败过/不可流式（远程 zip 条目、浏览器演示）→ 字节整读
      const stream = !this.streamFailed.has(path) ? this.ctx.streamUrlFor?.(path) ?? null : null;
      const url = stream ?? (await this.ensureUrl(path));
      if (!this.ctx || !this.video) return;
      this.currentStream = !!stream;
      this.video.src = url;
      this.loadedPath = path; // src 提交点：自此暂停/槽位/播完落盘均归属新视频
      this.ctx.path = path; // 回写宿主实例表：activeFilePath/tabForPath/启动恢复描述随之指向新视频（图片插件同款）
      this.lastSlot = -1;
      this.video.playbackRate = defaultRate;
      this.hideError();
      this.updateLabels();
      this.syncStatus();
      mediaDock.update(this.viewId, { title: baseName(path) }); // 连播/手动切换后迷你条标题跟随
      // 续播：位置 >3 秒才跳转并提示（跨视图/标签页共享，按 path 索引）
      const pos = positions.get(path);
      if (pos && pos > 3) {
        const v = this.video;
        const seek = () => {
          if (this.video === v && this.loadedPath === path) {
            try {
              v.currentTime = pos;
              app.toast(`已续播 ${fmtTime(pos)}`);
            } catch {
              /* 已切走 */
            }
          }
        };
        if (v.readyState >= 1) seek();
        else v.addEventListener("loadedmetadata", seek, { once: true });
      }
      if (autoplay) {
        try {
          await this.video.play();
        } catch {
          /* 自动播放被拒（移动端策略）：停在首帧，点击播放按钮开始 */
        }
      }
    } catch (e) {
      this.showError(`无法读取视频：${String(e)}`);
    }
  }

  /** 上一个/下一个；fromEnded=true 表示播完自动连播（越界只提示不重复报） */
  private async nav(delta: number, fromEnded = false): Promise<void> {
    if (!this.ctx) return;
    const target = this.globalIdx + delta;
    if (target < 0) {
      app.toast("已经是第一个视频");
      return;
    }
    if (target >= this.ctx.siblings.length) {
      app.toast(fromEnded ? "播放结束：后面没有更多视频了" : "已经是最后一个视频");
      return;
    }
    // 保持播放状态：手动切换与连播都继续播
    const wasPlaying = fromEnded || !(this.video?.paused ?? true);
    await this.loadVideo(target, wasPlaying);
  }

  /** 记录当前视频播放位置（ended 不记——播完的视频重开从头播） */
  private saveCurrentPosition(): void {
    const p = this.loadedPath;
    if (!this.video || !p || this.video.ended || this.video.currentTime <= 0) return;
    setPosition(p, this.video.currentTime);
  }

  togglePlay(): void {
    if (!this.video) return;
    if (this.video.paused || this.video.ended) void this.video.play().catch(() => {});
    else this.video.pause();
  }

  navFile(delta: number): void {
    void this.nav(delta);
  }

  isPlaying(): boolean {
    return !!this.video && !this.video.paused && !this.video.ended;
  }

  /** 仅激活 tab 的实例接收全局事件（键盘）；后台实例挂起。
   *  切走时还原播放窗口缩放借用的窗口；切回带档位的视频按档位重新借用。 */
  setActive(on: boolean): void {
    this.activeVisible = on;
    if (on) this.applyWinScale();
    else windowFit.release(this);
  }

  /* ========== 播放窗口缩放（引擎见 windowfit.ts） ========== */

  /** 视频原生尺寸（像素）；元数据未就绪返回 null */
  private nativeSize(): { w: number; h: number } | null {
    const v = this.video;
    return v && v.videoWidth > 0 && v.videoHeight > 0 ? { w: v.videoWidth, h: v.videoHeight } : null;
  }

  getWinScale(): number {
    return this.winScale;
  }

  /** 选档位：0 = 适应窗口（立即还原窗口）；元数据未就绪时提示并保持原档位 */
  setWinScale(k: number): void {
    if (k !== 0 && !this.nativeSize()) {
      app.toast("视频尺寸未就绪，稍后再试");
      return;
    }
    this.winScale = k;
    if (k === 0) windowFit.release(this);
    else this.applyWinScale();
    this.syncVideoScale();
    this.syncWinScaleUI();
  }

  /** 档位下让画面随舞台放大到「视频 × 档位」（默认样式只限制不放大，大档位下画面会原尺寸居中）。
   *  上限由内联 max-width/max-height 给出：被屏幕钳制或受窗口最小尺寸限制时舞台比目标大，
   *  画面也不会超过档位。适应窗口恢复默认样式。 */
  private syncVideoScale(): void {
    const v = this.video;
    const n = this.nativeSize();
    if (this.winScale > 0 && n) {
      const dpr = window.devicePixelRatio || 1; // 画面 CSS 尺寸 × 它 = 物理像素，与引擎同一口径
      v!.classList.add("vv-video-scaled");
      v!.style.maxWidth = `${(n.w * this.winScale) / dpr}px`;
      v!.style.maxHeight = `${(n.h * this.winScale) / dpr}px`;
    } else if (v) {
      v.classList.remove("vv-video-scaled");
      v.style.maxWidth = "";
      v.style.maxHeight = "";
    }
  }

  /** 按当前档位调整窗口（仅激活视图；适应窗口不动窗口）。
   *  选档位、换视频、切回本视图后各调一次；进出无边框/侧栏开合的补算由引擎自己对账。 */
  private applyWinScale(): void {
    const n = this.nativeSize();
    const stage = this.q<HTMLElement>(".vv-stage");
    const k = this.winScale;
    if (k === 0 || !n || !stage || !this.activeVisible) return;
    windowFit
      .fit({
        token: this,
        stage,
        contentW: n.w,
        contentH: n.h,
        factor: k,
        onTakeover: () => {
          if (this.winScale === 0) return;
          this.winScale = 0; // 用户手动改了窗口尺寸：静默切回适应窗口
          this.syncVideoScale();
          this.syncWinScaleUI();
        },
      })
      .then((r) => {
        if (r.clamped) app.toast("超出屏幕，窗口已按屏幕可用大小调整");
      })
      .catch((e) => {
        console.error("[video] 播放窗口缩放失败:", e);
        app.toast("播放窗口调整失败");
        if (this.winScale === k) this.setWinScale(0); // 没调成：档位不留在界面上
      });
  }

  private syncWinScaleUI(): void {
    const btn = this.q<HTMLElement>('button[data-act="winsize"]');
    if (!btn) return;
    btn.textContent = this.winScale === 0 ? "适应窗口" : `${this.winScale * 100}%`;
    btn.title =
      this.winScale === 0
        ? "播放窗口：适应窗口（不动窗口）。点击可按视频原始尺寸调整窗口"
        : `播放窗口：${winScaleLabel(this.winScale)}。点击切换`;
  }

  /** 顶栏下拉；全屏下窗口尺寸归系统管，选项禁用 */
  private showWinScaleMenu(anchor: HTMLElement): void {
    const r = anchor.getBoundingClientRect();
    showDropdown(
      [
        { label: "播放窗口", disabled: true },
        { sep: true },
        ...winScaleItems(
          () => this.winScale,
          (k) => this.setWinScale(k),
          app.isFullscreen() ? "全屏下不可用" : null
        ),
      ],
      r.left,
      r.bottom + 4
    );
  }

  private toggleMute(btn: HTMLElement): void {
    if (!this.video) return;
    this.video.muted = !this.video.muted;
    btn.innerHTML = this.video.muted || this.video.volume === 0 ? iconHtml("i-volume-x") : iconHtml("i-volume-2");
  }

  private bumpVolume(d: number): void {
    if (!this.video) return;
    this.video.volume = Math.min(1, Math.max(0, this.video.volume + d));
    const vol = this.q<HTMLInputElement>(".vv-volume");
    if (vol) vol.value = String(this.video.volume);
    const muteBtn = this.q<HTMLElement>('button[data-act="mute"]');
    if (muteBtn) muteBtn.innerHTML = this.video.muted || this.video.volume === 0 ? iconHtml("i-volume-x") : iconHtml("i-volume-2");
  }

  /** 全屏走公共沉浸模块：播放区随宿主铺满，插件栏吸附屏幕边缘碰边呼出；
     触屏下 requestFullscreen 被拒自动降级纯 CSS 沉浸（触屏 media query 保底常显插件栏） */
  private async toggleFullscreen(): Promise<void> {
    await fsToggle();
  }

  /* ========== 标签与状态上报 ========== */

  private updateLabels(): void {
    if (!this.ctx) return;
    const path = this.ctx.siblings[this.globalIdx] || this.ctx.path;
    const nameEl = this.q<HTMLElement>(".vv-name");
    if (nameEl) {
      nameEl.textContent = baseName(path);
      nameEl.title = path;
    }
    const pageEl = this.q<HTMLElement>(".vv-page");
    if (pageEl)
      pageEl.textContent =
        this.ctx.siblings.length > 1 ? `${this.globalIdx + 1}/${this.ctx.siblings.length}` : "";
  }

  /** 向宿主上报：窗口标题/右上角=打开的文件（zip 显示 zip 名），状态栏文件格=当前视频、
   *  位置格=播放时间、模式格=播放状态+倍速、显示格=连播状态。 */
  private syncStatus(): void {
    if (!this.ctx || !this.video) return;
    const path = this.ctx.siblings[this.globalIdx] || this.ctx.path;
    const m = path.match(/^(.+\.zip)::/i);
    const playing = !this.video.paused && !this.video.ended;
    const state = playing ? "播放中" : this.video.ended ? "已播完" : "已暂停";
    this.ctx.setStatus({
      title: baseName(m ? m[1] : path),
      file: baseName(path),
      encoding: this.video.videoWidth
        ? `${this.ctx.ext.replace(".", "").toUpperCase()} ${this.video.videoWidth}×${this.video.videoHeight}`
        : undefined,
      position: `${fmtTime(this.video.currentTime)} / ${fmtTime(this.video.duration)}`,
      mode: `${state} ${this.video.playbackRate}×`,
      display: autoplayNext ? "连播开" : "连播关",
    });
  }

  private showError(text: string): void {
    const el = this.q<HTMLElement>(".vv-error");
    if (!el) return;
    el.textContent = text;
    el.classList.remove("hidden");
  }

  private hideError(): void {
    this.q<HTMLElement>(".vv-error")?.classList.add("hidden");
  }

  /* ========== 键盘（插件视图内；桌面增强，触屏全部功能有按钮可达） ========== */

  /** 类字段箭头函数：注册/移除引用同一函数对象，且 this 恒绑定本实例 */
  private readonly onKey = (e: KeyboardEvent): void => {
    if (!this.activeVisible) return; // 后台实例不响应键盘
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA" || t.isContentEditable))
      return;
    switch (e.key) {
      case "ArrowLeft":
        if (this.video) this.video.currentTime = Math.max(0, this.video.currentTime - 5);
        break;
      case "ArrowRight":
        if (this.video && Number.isFinite(this.video.duration))
          this.video.currentTime = Math.min(this.video.duration, this.video.currentTime + 5);
        break;
      case "ArrowUp":
        e.preventDefault();
        this.bumpVolume(0.1);
        break;
      case "ArrowDown":
        e.preventDefault();
        this.bumpVolume(-0.1);
        break;
      case "f":
      case "F":
        void this.toggleFullscreen();
        break;
    }
  };

  /* ========== 视图构建 ========== */

  private buildView(): void {
    if (!this.ctx) return;
    this.ctx.host.innerHTML = `
    <div class="vv">
      <div class="vv-bar plugin-topbar">
        <span class="vv-name"></span>
        <span class="vv-page"></span>
        <span class="vv-spacer"></span>
        <button data-act="prev" title="上一个视频">${iconHtml("i-chevron-left")}</button>
        <button data-act="next" title="下一个视频">${iconHtml("i-chevron-right")}</button>
        <span class="vv-sep"></span>
        <button data-act="play" title="播放/暂停（Space）">${iconHtml("i-play")}</button>
        <select class="vv-rate" title="播放倍速">
          ${RATES.map((r) => `<option value="${r}">${r}×</option>`).join("")}
        </select>
        <button data-act="mute" title="静音">${iconHtml("i-volume-2")}</button>
        <input class="vv-volume" type="range" min="0" max="1" step="0.05" value="1" title="音量（↑/↓）" />
        <span class="vv-sep"></span>
        <button data-act="winsize" class="vv-winsize" title="播放窗口">适应窗口</button>
        <button data-act="fs" title="全屏（F）">${iconHtml("i-maximize")}</button>
        <button data-act="close" title="关闭视频，回到文本">${iconHtml("i-x")}</button>
      </div>
      <div class="vv-stage">
        <video class="vv-video" playsinline preload="metadata"></video>
        <div class="vv-error hidden"></div>
      </div>
    </div>`;

    this.video = this.q<HTMLVideoElement>(".vv-video")!;
    const video = this.video;

    this.ctx.host.querySelector(".vv-bar")?.addEventListener("click", (e) => {
      const btn = (e.target as HTMLElement).closest("button[data-act]") as HTMLElement | null;
      if (!btn) return;
      switch (btn.dataset.act) {
        case "prev": void this.nav(-1); break;
        case "next": void this.nav(1); break;
        case "play": this.ctx?.togglePlayback(); break; // 走宿主入口：暂停×无边框联动统一生效
        case "mute": this.toggleMute(btn); break;
        case "winsize": this.showWinScaleMenu(btn); break;
        case "fs": void this.toggleFullscreen(); break;
        case "close": this.ctx?.closeView(); break;
      }
    });

    const rateSel = this.q<HTMLSelectElement>(".vv-rate")!;
    rateSel.value = String(defaultRate);
    rateSel.addEventListener("change", () => {
      defaultRate = Number(rateSel.value) || 1;
      setPluginSetting(PID, "rate", defaultRate);
      if (this.video) this.video.playbackRate = defaultRate;
      this.syncStatus();
    });

    this.q<HTMLInputElement>(".vv-volume")!.addEventListener("input", (e) => {
      if (!this.video) return;
      this.video.volume = Number((e.target as HTMLInputElement).value);
      const muteBtn = this.q<HTMLElement>('button[data-act="mute"]');
      if (muteBtn) muteBtn.innerHTML = this.video.muted || this.video.volume === 0 ? iconHtml("i-volume-x") : iconHtml("i-volume-2");
    });

    video.addEventListener("timeupdate", () => {
      if (!this.video || !this.ctx) return;
      if (!this.seeking && Number.isFinite(video.duration) && video.duration > 0 && this.mdProgress)
        this.mdProgress.value = String(Math.round((video.currentTime / video.duration) * 1000));
      if (this.mdCur) this.mdCur.textContent = fmtTime(video.currentTime);
      if (this.mdDur) this.mdDur.textContent = fmtTime(video.duration);
      if (!video.paused && Number.isFinite(video.duration) && video.duration > 0) {
        const slot = Math.floor(video.currentTime / 15);
        if (slot !== this.lastSlot) {
          this.lastSlot = slot;
          this.saveCurrentPosition();
          persistPositions();
        }
      }
      this.syncStatus();
    });

    video.addEventListener("loadedmetadata", () => {
      const p = this.ctx?.siblings[this.globalIdx] || this.ctx?.path;
      if (p) this.streamRetried.delete(p); // 新一轮请求真拿到数据：恢复一次重试机会
      if (this.mdDur && this.video) this.mdDur.textContent = fmtTime(this.video.duration);
      this.syncStatus();
      this.syncVideoScale();
      this.applyWinScale(); // 连播/手动换到分辨率不同的视频：按新视频原生尺寸重算
    });

    const syncPlayBtn = () => {
      const btn = this.q<HTMLElement>('button[data-act="play"]');
      if (btn && this.video) btn.innerHTML = this.video.paused ? iconHtml("i-play") : iconHtml("i-pause");
      if (this.mdPlay && this.video) this.mdPlay.innerHTML = this.video.paused ? iconHtml("i-play") : iconHtml("i-pause");
      mediaDock.refresh(); // 同步刷新迷你条播放态
      this.ctx?.setKeepAwake(!!this.video && !this.video.paused && !this.video.ended); // 播放中保持常亮（幂等）
      this.syncStatus();
    };
    video.addEventListener("play", syncPlayBtn);
    video.addEventListener("pause", () => {
      if (this.video && !this.video.ended) this.saveCurrentPosition(); // ended 也发 pause：播完不记位置
      persistPositions();
      syncPlayBtn();
    });
    video.addEventListener("ended", () => {
      syncPlayBtn();
      clearPosition(this.loadedPath); // 播完的视频重开从头播
      if (autoplayNext) void this.nav(1, true);
    });
    video.addEventListener("error", () => {
      // 流式失败（如压缩 zip 条目、协议不可用、网络抖动）→ 先原样重试一次躲过瞬时抖动
      //（SMB 断线自愈在「下一次请求」才生效）；仍失败则记忆并回退字节整读；再失败按编码不支持提示
      const p = this.ctx?.siblings[this.globalIdx] || this.ctx?.path;
      if (this.currentStream && this.video && p && !this.streamFailed.has(p)) {
        if (!this.streamRetried.has(p)) {
          this.streamRetried.add(p);
          void this.loadVideo(this.globalIdx, !this.video.paused);
          return;
        }
        this.streamFailed.add(p);
        void this.loadVideo(this.globalIdx, !this.video.paused);
        return;
      }
      this.showError("无法播放：浏览器不支持该视频编码（如部分 mkv / AVI 编码）。");
      this.syncStatus();
    });

    window.addEventListener("keydown", this.onKey);
    this.initStageTap();
    this.syncWinScaleUI();
  }

  /* ========== 触屏：点按画面 = 播放/暂停（票 20，与阅读区中央点按同语义） ========== */

  /** 仅触屏挂载；位移阈值让路系统手势，≥500ms 长按不触发（无对应语义，防误触）。
   *  走 ctx.togglePlayback 宿主入口：暂停/继续与托盘、无边框联动统一生效 */
  private initStageTap(): void {
    if (!isTouch()) return;
    const stage = this.q<HTMLElement>(".vv-stage");
    if (!stage) return;
    let sx = 0;
    let sy = 0;
    let st = 0;
    stage.addEventListener("touchstart", (e) => {
      if (e.touches.length !== 1) {
        st = 0; // 第二指落下（缩放等系统手势）：不成点按
        return;
      }
      const t = e.touches[0];
      sx = t.clientX;
      sy = t.clientY;
      st = Date.now();
    }, { passive: true });
    stage.addEventListener("touchend", (e) => {
      if (!st || e.touches.length > 0) return;
      const t = e.changedTouches[0];
      const tap = Date.now() - st < 500 && Math.hypot(t.clientX - sx, t.clientY - sy) < 10;
      st = 0;
      if (!tap) return;
      e.preventDefault(); // 识别吃掉的手势不合成鼠标事件
      this.ctx?.togglePlayback();
    }, { passive: false });
  }

  /** 媒体坞会话控件：完整控制行（播放/进度/时间），由 dock 负责挂载/摘除。
   *  控件活在 dock 里、不在 ctx.host 内，故用直接引用而非 q() */
  private buildSession(): void {
    const el = document.createElement("div");
    el.className = "md-session";
    el.innerHTML = `
      <button class="md-play" title="播放/暂停（Space）">${iconHtml("i-play")}</button>
      <span class="md-cur">0:00</span>
      <input class="md-progress" type="range" min="0" max="1000" step="1" value="0" title="播放进度（←/→ 快退/快进 5 秒）" />
      <span class="md-dur">0:00</span>`;
    this.mdPlay = el.querySelector(".md-play");
    this.mdCur = el.querySelector(".md-cur");
    this.mdProgress = el.querySelector(".md-progress");
    this.mdDur = el.querySelector(".md-dur");
    this.mdPlay!.addEventListener("click", () => this.ctx?.togglePlayback()); // 宿主入口：联动统一生效
    const progress = this.mdProgress!;
    progress.addEventListener("pointerdown", () => (this.seeking = true));
    progress.addEventListener("input", () => {
      const v = this.video;
      if (v && Number.isFinite(v.duration) && v.duration > 0)
        v.currentTime = (Number(progress.value) / 1000) * v.duration;
    });
    progress.addEventListener("change", () => (this.seeking = false));
    progress.addEventListener("pointerup", () => (this.seeking = false));
    progress.addEventListener("lostpointercapture", () => (this.seeking = false)); // 双保险：指针捕获丢失时解锁
    this.sessionEl = el;
  }

  /* ========== 实例生命周期 ========== */

  open(c: PluginOpenContext): void {
    this.ctx = c;
    this.viewId = c.viewId;
    this.globalIdx = Math.max(0, Math.min(c.siblingIndex, c.siblings.length - 1));
    this.buildView();
    this.buildSession();
    const startPath = c.siblings[this.globalIdx] || c.path;
    mediaDock.attach({
      id: c.viewId,
      kind: "video",
      title: baseName(startPath),
      element: this.sessionEl!,
      isPlaying: () => this.isPlaying(),
    });
    c.setKeepAwake(false); // 同实例换文件重开：重置常亮持有（play 事件会重新持有）
    void this.loadVideo(this.globalIdx, true);
  }

  deactivate(): void {
    windowFit.release(this); // 视图关闭：还原播放窗口缩放借用的窗口
    this.saveCurrentPosition(); // 关视图：落盘位置
    persistPositions();
    mediaDock.detach(this.viewId); // registry closeView 亦会 detach，此处幂等兜底
    this.sessionEl = null;
    this.mdPlay = null;
    this.mdCur = null;
    this.mdProgress = null;
    this.mdDur = null;
    window.removeEventListener("keydown", this.onKey);
    if (this.video) {
      this.video.pause();
      this.video.removeAttribute("src");
      this.video.load();
    }
    for (const u of this.urlCache.values()) URL.revokeObjectURL(u);
    this.urlCache.clear();
    this.streamFailed.clear();
    this.streamRetried.clear(); // 会话残留标记不清会导致重开文件时首次错误跳过重试直降级
    this.currentStream = false;
    this.video = null;
    this.ctx = null;
  }

  /* ========== 插件固定设置菜单的视图侧同步 ========== */

  /** 菜单改默认倍速后的同步（无存活实例时 menu 侧跳过，等同旧版 video 为 null 的空转） */
  applyMenuRate(r: number): void {
    if (this.video) this.video.playbackRate = r;
    const sel = this.q<HTMLSelectElement>(".vv-rate");
    if (sel) sel.value = String(r);
    this.syncStatus();
  }

  /** 菜单切换自动连播后的状态栏同步 */
  applyMenuSync(): void {
    this.syncStatus();
  }
}

/* ========== 插件固定设置菜单（外层"视频查看"由注册表包装） ========== */

function menu(): MenuItemDef[] {
  return [
    {
      label: "自动连播",
      checked: () => autoplayNext,
      action: () => {
        autoplayNext = !autoplayNext;
        setPluginSetting(PID, "autoplayNext", autoplayNext);
        liveView()?.applyMenuSync();
        app.toast(autoplayNext ? "自动连播：播完接续下一个视频" : "已关闭自动连播");
      },
    },
    {
      label: "默认倍速",
      children: () =>
        RATES.map((r) => ({
          label: `${r}×`,
          checked: () => defaultRate === r,
          action: () => {
            defaultRate = r;
            setPluginSetting(PID, "rate", r);
            liveView()?.applyMenuRate(r);
          },
        })),
    },
    {
      label: "播放窗口",
      children: () => {
        const v = liveView();
        return winScaleItems(
          () => v?.getWinScale() ?? 0,
          (k) => v?.setWinScale(k),
          app.isFullscreen() ? "全屏下不可用" : v ? null : "没有正在查看的视频"
        );
      },
    },
    {
      label: "最小化托盘仍播放",
      checked: () => trayKeepPlaying,
      action: () => {
        trayKeepPlaying = !trayKeepPlaying;
        setPluginSetting(PID, "trayKeepPlaying", trayKeepPlaying);
        app.toast(trayKeepPlaying ? "最小化到托盘时视频将继续播放" : "最小化到托盘时视频将暂停");
      },
    },
  ];
}

/* ========== 插件定义 ========== */

export const videoViewerPlugin: Read4EverPlugin = {
  id: PID,
  name: "视频查看",
  version: "1.6.0",
  description:
    "播放常见视频格式（含 zip 内视频）：播放/暂停、进度条跳转、倍速、音量/静音、全屏，播放窗口缩放（按视频原始尺寸的 50%/100%/150%/200% 调整窗口，默认适应窗口，无边框下照常），同目录/同压缩包内上一个/下一个与自动连播，重开自动续播上次位置（>3 秒才恢复，播完清除），可选「最小化托盘仍播放」托盘后台续播；2GB+ 大文件走宿主流式协议按需分块（本地文件、本地 zip 存储型条目与 SMB 远程普通文件；远程 zip 条目回退整读）；支持多标签页多实例",
  extensions: EXTENSIONS,
  wantsStream: true,
  trayPlaybackExempt: () => trayKeepPlaying,
  menu,
  createView: () => new VideoView(),
};
