/* 词汇表用词检查（review 后补的机械门禁）：从 GLOSSARY.md 各条目的 _Avoid_ 行生成禁用词表，
   扫描仓库文本，命中即报（文件:行:词），退出码 1。
   规则：裸词条 = 全局禁用（如「拖放」）；自带括号注解的词条 = 语境禁用（如「滚屏」「定位」
   单独成词时合法），不参与全局检查。确属合理使用而误报的，加进下方 ALLOWED。 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/* 误报白名单：[词, 允许出现的路径前缀（相对仓库根，/ 分隔）] */
const ALLOWED = [
  // iOS 两份 WIP 文档早于词汇表，「已授权文件夹/信任目录」是它们记录的旧称，不回改
  ["已授权文件夹", "docs/spec/iOS移植方案.md"],
  ["已授权文件夹", "docs/adr/0002-ios"],
  ["信任目录", "docs/spec/iOS移植方案.md"],
  ["信任目录", "docs/adr/0002-ios"],
];

const glossary = readFileSync(join(root, "GLOSSARY.md"), "utf8");

/* 抽 _Avoid_ 行的禁用词：按括号深度切分词条（注解括号里可能有 、），词条自带注解的是
   语境禁用（如「滚屏」「定位」单独成词时合法）整条跳过，裸词条才是全局禁用 */
const banned = new Set();
for (const line of glossary.split(/\r?\n/)) {
  const m = /^_Avoid_:\s*(.+)$/.exec(line);
  if (!m) continue;
  const items = [];
  let cur = "";
  let depth = 0;
  for (const ch of m[1]) {
    if (ch === "（" || ch === "(") depth++;
    else if (ch === "）" || ch === ")") depth--;
    else if (depth === 0 && (ch === "、" || ch === "，" || ch === ",")) {
      items.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  items.push(cur.trim());
  for (const item of items) {
    if (item && !/[（(]/.test(item)) banned.add(item); // 带注解的词条不参与全局检查
  }
}

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (["node_modules", "target", "dist", ".git", "plugins-dev"].includes(name)) continue;
      yield* walk(p);
    } else if (/\.(ts|js|mjs|css|html|md|rs)$/.test(name)) {
      yield p;
    }
  }
}

/* 扫描范围：界面代码与注释、面向读者的文档；docs/plans 是历史计划不动 */
const SCOPES = ["src", "src-tauri/src", "index.html", "README.md", "docs/spec", "docs/adr"];
const files = SCOPES.flatMap((s) => {
  const p = join(root, s);
  try {
    const st = statSync(p);
    return st.isDirectory() ? [...walk(p)] : [p];
  } catch {
    return [];
  }
});

let hits = 0;
for (const file of files) {
  const rel = file.slice(root.length + 1).replace(/\\/g, "/");
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    for (const term of banned) {
      if (!lines[i].includes(term)) continue;
      if (ALLOWED.some(([t, prefix]) => t === term && rel.startsWith(prefix))) continue;
      hits++;
      console.log(`${rel}:${i + 1}: 禁用词「${term}」`);
    }
  }
}
if (hits) {
  console.log(`\n${hits} 处命中禁用词（语境型误报加进 scripts/check-terms.mjs 的 ALLOWED）`);
  process.exit(1);
}
console.log("词汇表用词检查通过");
