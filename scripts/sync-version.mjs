/* 版本单源同步：唯一真源 = src-tauri/tauri.conf.json 的 "version"。
   派生改写 iOS 工程两处硬编码版本（gen/apple/project.yml 与 Read4Ever_iOS/Info.plist 的
   CFBundleShortVersionString / CFBundleVersion，任意旧值正则匹配）；值已等于真源时零写入。
   Cargo.toml / package.json 的 version 是静态占位（0.1.0），运行时与构建期均不消费
   （tauri-codegen / tauri-build / bundler 一律优先读 conf），不在此脚本管辖。
   由 tauri.conf.json 的 beforeDevCommand / beforeBuildCommand 自动执行；
   也可手动跑：node scripts/sync-version.mjs */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const confPath = join(root, "src-tauri", "tauri.conf.json");

// 语义化版本校验（日期式版本如 26.12.2 合法）：拒绝先导零——cargo/npm 的 semver
// 解析器都报 invalid leading zero（26.12.02 翻车实录），在此提前拦下
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

const conf = JSON.parse(readFileSync(confPath, "utf8"));
const version = conf.version;
if (typeof version !== "string" || !SEMVER.test(version)) {
  console.error(
    `[sync-version] tauri.conf.json 的 version 非法：${JSON.stringify(version)}——` +
      "须为无先导零的语义化版本（如 26.12.2，不能写 26.12.02）"
  );
  process.exit(1);
}

let changed = 0;

/** 按 re 找到含捕获组（当前版本值）的首个匹配，整值换新版本；已同值则零写入。
    引号感知：YAML 值带引号则保持带引号写回；比较前剥引号保证幂等（不搅 mtime） */
function patch(relPath, re, label) {
  const path = join(root, relPath);
  const before = readFileSync(path, "utf8");
  const m = before.match(re);
  if (!m) {
    console.error(`[sync-version] ${relPath} 找不到 ${label}，请人工检查`);
    process.exit(1);
  }
  const cur = m[2].replace(/^["']|["']$/g, "");
  if (cur === version) return; // 已同步
  const newVal = /^["']/.test(m[2]) ? `"${version}"` : version;
  writeFileSync(path, before.replace(m[0], m[1] + newVal + m[3]));
  changed++;
  console.log(`[sync-version] ${relPath}: ${label} ${cur} -> ${version}`);
}

/* project.yml：CFBundleShortVersionString / CFBundleVersion 两行（引号样式保持） */
const YAML_RE = (key) => new RegExp(`(\\b${key}:\\s*)(\\S[^\\n]*?)(\\s*)$`, "m");
const yml = join("src-tauri", "gen", "apple", "project.yml");
patch(yml, YAML_RE("CFBundleShortVersionString"), "CFBundleShortVersionString");
patch(yml, YAML_RE("CFBundleVersion"), "CFBundleVersion");

/* Info.plist：<key> 后随行的 <string> 值 */
const PLIST_RE = (key) =>
  new RegExp(`(<key>${key}</key>\\s*<string>)([^<]*)(</string>)`);
const plistPath = join("src-tauri", "gen", "apple", "Read4Ever_iOS", "Info.plist");
patch(plistPath, PLIST_RE("CFBundleShortVersionString"), "CFBundleShortVersionString");
patch(plistPath, PLIST_RE("CFBundleVersion"), "CFBundleVersion");

console.log(changed === 0 ? `[sync-version] 全部已是 ${version}，零改动` : `[sync-version] 完成（${changed} 处）`);
