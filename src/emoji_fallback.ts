/* emoji 兜底字体注入（2026-11-28 诊断定案，见 styles.css 末尾注释）：
   iOS 26.3.1 模拟器 runtime 字体路径 bug 使一切 WebView 的系统 emoji 回退链断裂，
   emoji 图标全豆腐；真机/桌面不受影响。
   检测不能用 document.fonts.check——该 WKWebView 对 'Apple Color Emoji' 恒报 true
   （字体已注册但回退链坏死，实测谎报）；改用 canvas 判定：以系统 emoji 字体画 📖
   读回像素，零彩色像素即判定损坏。
   该 WebKit 对 webfont 变体序列（fmt14）一律绕行走坏死的系统 emoji 栈（实测显式
   映射也无效），故注入环境下一并剥离 VS16——裸码点由兜底字体同款彩色 SVG 字形
   渲染，观感不变。检测不通过时本模块零行为、零网络请求。 */

function systemEmojiBroken(): boolean {
  try {
    const c = document.createElement("canvas");
    c.width = 48;
    c.height = 48;
    const ctx = c.getContext("2d");
    if (!ctx) return false;
    ctx.font = '40px "Apple Color Emoji"';
    ctx.fillText("📖", 2, 40);
    const d = ctx.getImageData(0, 0, 48, 48).data;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i + 1], b = d[i + 2];
      if (Math.max(Math.abs(r - g), Math.abs(g - b), Math.abs(r - b)) > 40) {
        return false; // 彩色字形渲染成功 → 系统 emoji 正常
      }
    }
    return true; // 零彩色像素 → emoji 呈现损坏，需要兜底
  } catch {
    return false; // canvas 不可用的环境不处理
  }
}

function stripVS16(root: Node): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n as Text;
    if (t.data.includes("\uFE0F")) t.data = t.data.split("\uFE0F").join("");
  }
}

export function initEmojiFallback(): void {
  if (!systemEmojiBroken()) return;
  document.body.classList.add("emoji-fb");
  stripVS16(document.body);
  const observer = new MutationObserver((muts) => {
    for (const m of muts) {
      m.addedNodes.forEach((n) => stripVS16(n));
      if (m.type === "characterData") {
        const t = m.target as Text;
        if (t.data.includes("\uFE0F")) t.data = t.data.split("\uFE0F").join("");
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
}
