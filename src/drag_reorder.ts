/* 触屏长按拖动重排的纯函数核（票 18 D11；audio-viewer 使用，验收脚本直测）。
   口径与桌面 HTML5 DnD 的 dropTo(to) 对齐：to 是「源行移除后」的最终落点下标。 */

/** 指针纵坐标 → 插入位 p∈[0..n]：中点在 y 之上的行数（y 压过行中点即视为插到其后） */
export function insertionIndex(mids: number[], y: number): number {
  let p = 0;
  while (p < mids.length && y >= mids[p]) p++;
  return p;
}

/** 插入位 → dropTo 的 to：插入位在源行之后时，源行移除使落点左移一格 */
export function targetIndex(insertAt: number, from: number): number {
  return insertAt > from ? insertAt - 1 : insertAt;
}
