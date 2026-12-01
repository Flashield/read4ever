/* SVG 图标助手（视觉现代化二期 #24）：index.html 顶部 sprite（<symbol id="i-*">）的
   TS 侧复用入口。外壳 #22 与数据区 #24 共用同一套 lucide 线性图标，currentColor 随
   主题染色；<use> 是单条 shadow 引用，树/列表逐行引用不撑 DOM。
   新增图标：从 lucide-static 对应 SVG 拷内部元素成 <symbol> 进 index.html。 */

/** 图标 HTML 片段（innerHTML 模板串场景用）：iconHtml("i-folder") */
export function iconHtml(name: string, cls = ""): string {
  return `<svg class="icon${cls ? " " + cls : ""}"><use href="#${name}"/></svg>`;
}

/** 图标元素（createElement 场景用），返回值 append 到容器即可 */
export function iconEl(name: string, cls = ""): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "icon" + (cls ? " " + cls : ""));
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", "#" + name);
  svg.appendChild(use);
  return svg;
}
