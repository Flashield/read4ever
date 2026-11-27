#!/usr/bin/env bash
#
# Read4Ever 票 12（iOS 移植：模拟器跑通）Mac 人工关卡向导。
# 生成自 /wizard skill；库部分（STAGES 标记以上）请勿手改。
#
# 跑法：bash scripts/wizard/ios-sim-setup.sh
# 全程可 Ctrl-C 中断后重跑（各阶段尽量幂等：已做的会自动跳过）。

set -euo pipefail

# ──────────────────────────────────────────────────────────────────────────
# Wizard library: delightful, consistent UX, identical across every wizard.
# ──────────────────────────────────────────────────────────────────────────

if [[ -t 1 ]] && command -v tput >/dev/null 2>&1 && [[ "$(tput colors 2>/dev/null || echo 0)" -ge 8 ]]; then
  BOLD=$(tput bold); DIM=$(tput dim); RESET=$(tput sgr0)
  BLUE=$(tput setaf 4); GREEN=$(tput setaf 2); YELLOW=$(tput setaf 3)
else
  BOLD=""; DIM=""; RESET=""; BLUE=""; GREEN=""; YELLOW=""
fi

# Author sets this at the top of the stages section.
TOTAL_STAGES=0

_STAGE_INDEX=0
ENV_FILE="${ENV_FILE:-.env}"
WRITTEN_ENV=()    # KEYs written to ENV_FILE this run
WRITTEN_SECRET=() # secret NAMEs set this run
SKIPPED=()        # things we couldn't do (e.g. gh missing)

# _clear wipes the terminal so only the current step is on screen. No-op when
# output isn't a terminal, so piped logs stay readable.
_clear() {
  [[ -t 1 ]] || return 0
  if command -v tput >/dev/null 2>&1 && tput clear 2>/dev/null; then return 0; fi
  printf '\033[2J\033[3J\033[H'
}

# banner "Title" shows the opening frame: what this wizard does.
banner() {
  _clear
  printf '\n%s%s  %s%s\n' "$BOLD" "$BLUE" "$1" "$RESET"
  printf '%s  %s stages%s\n\n' "$DIM" "$TOTAL_STAGES" "$RESET"
  printf '%s  You drive the browser; this wizard tells you exactly what to do and\n' "$DIM"
  printf '  captures the values you copy back. Stop any time with Ctrl-C and re-run\n' "$DIM"
  printf '  later, since it remembers values already saved.%s\n' "$RESET"
  pause "Ready to start?"
}

# stage "Name" clears the screen, then announces a stage and shows progress.
# Clearing keeps only the current step on screen.
stage() {
  _clear
  _STAGE_INDEX=$((_STAGE_INDEX + 1))
  printf '\n%s%s▸ Stage %s/%s · %s%s\n' \
    "$BOLD" "$BLUE" "$_STAGE_INDEX" "$TOTAL_STAGES" "$1" "$RESET"
}

# say "..." prints a plain instruction line.
say()  { printf '  %s\n' "$1"; }
# step "..." is a numbered-feeling action the human takes in the browser.
step() { printf '  %s•%s %s\n' "$BLUE" "$RESET" "$1"; }
note() { printf '  %s%s%s\n' "$DIM" "$1" "$RESET"; }
warn() { printf '  %s⚠ %s%s\n' "$YELLOW" "$1" "$RESET"; }

# open_url URL opens it in the human's browser, cross-platform incl. WSL.
open_url() {
  local url="$1"
  printf '  %s↗ opening%s %s\n' "$GREEN" "$RESET" "$url"
  { if   command -v wslview     >/dev/null 2>&1; then wslview "$url"
    elif command -v explorer.exe >/dev/null 2>&1; then explorer.exe "$url"
    elif command -v xdg-open    >/dev/null 2>&1; then xdg-open "$url"
    elif command -v open        >/dev/null 2>&1; then open "$url"
    else false; fi
  } >/dev/null 2>&1 || warn "couldn't open a browser, so visit it manually: $url"
}

# pause "msg" waits for the human to confirm they've done the manual part.
pause() {
  printf '  %s%s%s ' "$DIM" "${1:-Press Enter to continue}" "$RESET"
  read -r _ || true
}

# confirm "question" is a y/N gate; returns success on yes.
confirm() {
  local reply=""
  printf '  %s? %s [y/N] ' "$YELLOW" "$1"
  read -r reply || true
  [[ "$reply" =~ ^[Yy] ]]
}

# _existing KEY: current value of KEY in ENV_FILE, if any, with write_env's single
# quotes or a plain dotenv double-quoted value undone.
_existing() {
  [[ -f "$ENV_FILE" ]] || return 1
  local line value sq="'\\''"; line=$(grep -E "^${1}=" "$ENV_FILE" | tail -n1) || return 1
  value="${line#*=}"
  if [[ "$value" == \'*\' ]]; then value="${value:1:${#value}-2}"; value="${value//"$sq"/\'}"
  elif [[ "$value" == \"*\" ]]; then
    value="${value:1:${#value}-2}"
    [[ "$value" == *[\\\$\"]* ]] && return 1   # escapes, $ or ": can't decode safely; ask again
  fi
  printf '%s' "$value"
}

# ask KEY "Prompt" reads a value into $KEY. Offers the existing .env value as
# a default on re-runs (Enter keeps it). Visible input (non-secret), edited
# with Readline. Fails at EOF with no input.
ask() {
  local key="$1" prompt="$2" current input s=$'\001' e=$'\002' p rc=0
  current=$(_existing "$key" || true)
  # Readline needs the colour codes wrapped in \001..\002 to place the cursor.
  p="  $s$BOLD$e$prompt$s$RESET$e "
  [[ -n "$current" ]] && p+="$s$DIM$e[Enter keeps current]$s$RESET$e "
  read -e -r -p "$p" input || rc=1
  if (( rc )) && [[ -z "$input" ]]; then return 1; fi
  [[ -z "$input" && -n "$current" ]] && input="$current"
  printf -v "$key" '%s' "$input"
}

# ask_secret KEY "Prompt" is like ask, but input is hidden.
ask_secret() {
  local key="$1" prompt="$2" current input rc=0
  current=$(_existing "$key" || true)
  if [[ -n "$current" ]]; then
    printf '  %s%s%s %s[Enter keeps current]%s ' "$BOLD" "$prompt" "$RESET" "$DIM" "$RESET"
  else
    printf '  %s%s%s ' "$BOLD" "$prompt" "$RESET"
  fi
  read -rs input || rc=1
  printf '\n'
  if (( rc )) && [[ -z "$input" ]]; then return 1; fi
  [[ -z "$input" && -n "$current" ]] && input="$current"
  printf -v "$key" '%s' "$input"
}

# write_env KEY VALUE upserts KEY='VALUE' into ENV_FILE (replaces any existing
# line) and sets $KEY. Idempotent. Creates ENV_FILE at mode 0600; writes through
# a symlink and keeps an existing file's mode.
write_env() {
  local key="$1" value="$2" tmp sq="'\\''"
  [[ -e "$ENV_FILE" ]] || (umask 077 && : > "$ENV_FILE")
  tmp=$(mktemp)
  grep -vE "^${key}=" "$ENV_FILE" > "$tmp" || true
  printf "%s='%s'\n" "$key" "${value//\'/$sq}" >> "$tmp"
  cat "$tmp" > "$ENV_FILE"
  rm -f "$tmp"
  printf -v "$key" '%s' "$value"
  WRITTEN_ENV+=("$key")
  printf '  %s✓ wrote%s %s → %s\n' "$GREEN" "$RESET" "$key" "$ENV_FILE"
}

# set_secret NAME VALUE sets a GitHub Actions repo secret via gh. Falls back
# to a warning (and records it) if gh is unavailable or unauthenticated.
set_secret() {
  local name="$1" value="$2"
  if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
    if printf '%s' "$value" | gh secret set "$name" >/dev/null 2>&1; then
      WRITTEN_SECRET+=("$name")
      printf '  %s✓ set%s GitHub secret %s\n' "$GREEN" "$RESET" "$name"
      return
    fi
  fi
  SKIPPED+=("GitHub secret $name (set it manually: gh secret set $name)")
  warn "skipped GitHub secret $name: gh not ready; set it later"
}

# set_var NAME VALUE sets a GitHub Actions repo variable (non-secret).
set_var() {
  local name="$1" value="$2"
  if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
    if gh variable set "$name" --body "$value" >/dev/null 2>&1; then
      printf '  %s✓ set%s GitHub variable %s\n' "$GREEN" "$RESET" "$name"
      return
    fi
  fi
  SKIPPED+=("GitHub variable $name")
  warn "skipped GitHub variable $name, gh not ready; set it later"
}

# finish clears, then shows a closing summary of everything configured.
finish() {
  _clear
  printf '\n%s%s  ✓ Setup complete%s\n' "$BOLD" "$GREEN" "$RESET"
  (( ${#WRITTEN_ENV[@]} ))    && note "wrote ${#WRITTEN_ENV[@]} value(s) to $ENV_FILE: ${WRITTEN_ENV[*]}"
  (( ${#WRITTEN_SECRET[@]} )) && note "set ${#WRITTEN_SECRET[@]} GitHub secret(s): ${WRITTEN_SECRET[*]}"
  if (( ${#SKIPPED[@]} )); then
    printf '\n'; warn "still to do by hand:"
    for s in "${SKIPPED[@]}"; do note "  - $s"; done
  fi
  printf '\n'
}

# ──────────────────────────────────────────────────────────────────────────
# STAGES: author this section. One stage() per step the human takes.
# Set TOTAL_STAGES to match the stages you write.
# Keep every stage inside run_wizard and the last line as is: bash then parses
# the whole file before the first prompt, so an edit mid-run can't break it.
# ──────────────────────────────────────────────────────────────────────────

# 路径常量：脚本在 <repo>/scripts/wizard/ 下，repo 根即上两级
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORKSPACE="$(cd "$REPO/.." && pwd)"
SAMPLE_ZIP="$WORKSPACE/样例GB18030.zip"
BUNDLE_ID="com.zhuangbin.read4ever"
PB=/usr/libexec/PlistBuddy

# 幂等写标量：Set 失败（键不存在）回退 Add
pbset() { # pbset <plist> <key> <type> <value>
  local plist="$1" key="$2" typ="$3" val="$4"
  "$PB" -c "Set :$key $val" "$plist" 2>/dev/null && return 0
  "$PB" -c "Add :$key $typ $val" "$plist"
}

run_wizard() {

TOTAL_STAGES=8

banner "Read4Ever iOS 模拟器跑通（票 12 Mac 人工关卡）"

# ── 阶段 1：预检 ──────────────────────────────────────────────────────────
stage "预检（Xcode / rust target / 磁盘 / 样例）"
command -v xcodebuild >/dev/null 2>&1 || { warn "未找到 xcodebuild，请先装完整 Xcode"; exit 1; }
say "Xcode：$(xcodebuild -version | head -1)"
if ! rustup target list --installed 2>/dev/null | grep -q aarch64-apple-ios-sim; then
  say "补装 rust target aarch64-apple-ios-sim…"
  rustup target add aarch64-apple-ios-sim
fi
say "rust target：$(rustup target list --installed | tr '\n' ' ')"
FREE_GB=$(df -g / | awk 'NR==2 {print $4}')
say "根盘可用：${FREE_GB}GB（runtime 下载约需 8GB，建议余 20GB+）"
(( FREE_GB >= 20 )) || warn "磁盘余量偏少，继续前请清理"
if [[ -d "$REPO/src-tauri/gen/apple" ]]; then
  warn "gen/apple 已存在——重跑 init 可能覆盖手改；本向导将跳过阶段 2"
fi
if [[ -f "$SAMPLE_ZIP" ]]; then
  say "样例 zip 就绪：$SAMPLE_ZIP"
else
  say "生成 GB18030 样例 zip（西游记选段，真实 GBK 字节流）…"
  python3 - "$SAMPLE_ZIP" <<'PYEOF'
import sys, zipfile
content = ('第一回 灵根育孕源流出\n\n'
 '混沌未分天地乱，茫茫渺渺无人见。\n'
 '自从盘古破鸿蒙，开辟从兹清浊辨。\n'
 '覆载至仁发明世，西游释厄欲知源。\n\n'
 '盖闻天地之数，有十二万九千六百岁为一元。\n')
with zipfile.ZipFile(sys.argv[1], 'w') as z:
    z.writestr('西游记选段.txt', content.encode('gb18030'))
PYEOF
  say "✓ 生成 $SAMPLE_ZIP"
fi
pause "预检完成，按 Enter 继续"

# ── 阶段 2：tauri ios init ────────────────────────────────────────────────
stage "tauri ios init（初始化 Xcode 工程）"
if [[ -d "$REPO/src-tauri/gen/apple" ]]; then
  note "gen/apple 已存在，跳过 init（如需重建请先删 gen/apple 再重跑）"
else
  say "运行 npm run tauri ios init …（约 1 分钟）"
  (cd "$REPO" && npm run tauri ios init)
  say "✓ 已生成："
  ls "$REPO/src-tauri/gen/apple" | sed 's/^/    /'
fi
pause "按 Enter 继续"

# ── 阶段 3：Info.plist + 部署目标 ─────────────────────────────────────────
stage "Info.plist 与部署目标（文件共享/原地打开/文档类型/方向）"
PLIST=$(find "$REPO/src-tauri/gen/apple" -name "Info.plist" ! -path "*test*" | head -1)
[[ -n "$PLIST" ]] || { warn "未找到 Info.plist——init 可能失败，回看阶段 2"; exit 1; }
say "目标 plist：$PLIST"

pbset "$PLIST" CFBundleDisplayName string "Read4Ever"
pbset "$PLIST" UIFileSharingEnabled bool true
pbset "$PLIST" LSSupportsOpeningDocumentsInPlace bool true

# 方向：iPhone 三向（iOS 不允许 iPhone 倒竖）+ iPad 四向
for KEY in UISupportedInterfaceOrientations "UISupportedInterfaceOrientations~ipad"; do
  "$PB" -c "Delete :$KEY" "$PLIST" 2>/dev/null || true
  "$PB" -c "Add :$KEY array" "$PLIST"
done
"$PB" -c "Add :UISupportedInterfaceOrientations:0 string Portrait" "$PLIST"
"$PB" -c "Add :UISupportedInterfaceOrientations:1 string LandscapeLeft" "$PLIST"
"$PB" -c "Add :UISupportedInterfaceOrientations:2 string LandscapeRight" "$PLIST"
"$PB" -c "Add :UISupportedInterfaceOrientations~ipad:0 string Portrait" "$PLIST"
"$PB" -c "Add :UISupportedInterfaceOrientations~ipad:1 string PortraitUpsideDown" "$PLIST"
"$PB" -c "Add :UISupportedInterfaceOrientations~ipad:2 string LandscapeLeft" "$PLIST"
"$PB" -c "Add :UISupportedInterfaceOrientations~ipad:3 string LandscapeRight" "$PLIST"

# 文档类型：文本 / zip / epub（「用其他应用打开」的声明；事件管线票 15 接）
"$PB" -c "Delete :CFBundleDocumentTypes" "$PLIST" 2>/dev/null || true
"$PB" -c "Add :CFBundleDocumentTypes array" "$PLIST"
"$PB" -c "Add :CFBundleDocumentTypes:0 dict" "$PLIST"
"$PB" -c "Add :CFBundleDocumentTypes:0:CFBundleTypeName string 文本或电子书" "$PLIST"
"$PB" -c "Add :CFBundleDocumentTypes:0:CFBundleTypeRole string Viewer" "$PLIST"
"$PB" -c "Add :CFBundleDocumentTypes:0:LSHandlerRank string Alternate" "$PLIST"
"$PB" -c "Add :CFBundleDocumentTypes:0:LSItemContentTypes array" "$PLIST"
"$PB" -c "Add :CFBundleDocumentTypes:0:LSItemContentTypes:0 string public.plain-text" "$PLIST"
"$PB" -c "Add :CFBundleDocumentTypes:0:LSItemContentTypes:1 string public.zip-archive" "$PLIST"
"$PB" -c "Add :CFBundleDocumentTypes:0:LSItemContentTypes:2 string org.idpf.epub-container" "$PLIST"

# ATS 例外：dev 模式 webview 加载 http://localhost:1420 需要放行明文本地回环
"$PB" -c "Delete :NSAppTransportSecurity" "$PLIST" 2>/dev/null || true
"$PB" -c "Add :NSAppTransportSecurity dict" "$PLIST"
"$PB" -c "Add :NSAppTransportSecurity:NSAllowsArbitraryLoads bool true" "$PLIST"

PROJ=$(find "$REPO/src-tauri/gen/apple" -name "project.pbxproj" | head -1)
[[ -n "$PROJ" ]] || { warn "未找到 project.pbxproj"; exit 1; }
say "部署目标 → 16.0：$PROJ"
sed -i '' 's/IPHONEOS_DEPLOYMENT_TARGET = [0-9.]*;/IPHONEOS_DEPLOYMENT_TARGET = 16.0;/g' "$PROJ"

say "校验："
say "  CFBundleDisplayName = $($PB -c 'Print :CFBundleDisplayName' "$PLIST")"
say "  UIFileSharingEnabled = $($PB -c 'Print :UIFileSharingEnabled' "$PLIST")"
say "  LSSupportsOpeningDocumentsInPlace = $($PB -c 'Print :LSSupportsOpeningDocumentsInPlace' "$PLIST")"
say "  文档类型 UTI 数 = $($PB -c 'Print :CFBundleDocumentTypes:0:LSItemContentTypes' "$PLIST" | grep -c string)"
say "  部署目标 16.0 处数 = $(grep -c 'IPHONEOS_DEPLOYMENT_TARGET = 16.0;' "$PROJ")"
pause "检查以上校验值无误后按 Enter"

# ── 阶段 4：模拟器 runtime（大下载，单独征询） ────────────────────────────
stage "iOS 模拟器 runtime（约 8GB 下载）"
if xcrun simctl list runtimes 2>/dev/null | grep -q iOS; then
  say "已有 iOS runtime，跳过下载："
  xcrun simctl list runtimes | grep iOS | sed 's/^/    /'
else
  if confirm "现在下载 iOS 平台（约 8GB，耗时 10–30 分钟，取决于网速）？"; then
    say "开始下载（进度条在下方输出，期间可离开）…"
    xcodebuild -downloadPlatform iOS
    xcrun simctl list runtimes | grep iOS | sed 's/^/  ✓ /'
  else
    warn "已跳过——后续阶段需要 runtime，随时重跑本向导"
    exit 1
  fi
fi
pause "按 Enter 继续"

# ── 阶段 5：模拟器设备 ────────────────────────────────────────────────────
stage "模拟器设备（优先 iPhone 15 Pro 刘凹屏）"
DEVICE_NAME=""
if xcrun simctl list devices 2>/dev/null | grep -q "(Booted)"; then
  DEVICE_NAME=$(xcrun simctl list devices | grep -E '\(Booted\)' | head -1 | sed 's/^[[:space:]]*//; s/ (.*//')
  say "已有已启动设备：${DEVICE_NAME}，直接复用"
elif xcrun simctl list devices available | grep -qi "iPhone"; then
  say "可用 iPhone 设备："
  xcrun simctl list devices available | grep -i "iPhone" | sed 's/^/    /'
  step "挑一台（建议 iPhone 15 Pro 刘凹屏），记住其名字；在下方输入"
  ask DEVICE_NAME "输入要用的设备名（照抄上一行括号前的名字）:"
else
  DT=$(xcrun simctl list devicetypes | grep -m1 "iPhone 15 Pro " | grep -o 'com\.apple\.CoreSimulator\.SimDeviceType\.[A-Za-z0-9-]*' || true)
  [[ -n "$DT" ]] || DT=$(xcrun simctl list devicetypes | grep -m1 "iPhone" | grep -o 'com\.apple\.CoreSimulator\.SimDeviceType\.[A-Za-z0-9-]*')
  RT=$(xcrun simctl list runtimes | grep -m1 iOS | grep -o 'com\.apple\.CoreSimulator\.SimRuntime\.[A-Za-z0-9-]*')
  say "用设备类型 $DT + runtime $RT 创建 Read4Ever-iPhone"
  xcrun simctl create "Read4Ever-iPhone" "$DT" "$RT"
  DEVICE_NAME="Read4Ever-iPhone"
fi
[[ -n "$DEVICE_NAME" ]] || { warn "没有可用设备名"; exit 1; }
say "本向导后续使用设备：$DEVICE_NAME"
pause "按 Enter 继续"

# ── 阶段 6：构建 + 安装 + 启动 ────────────────────────────────────────────
stage "构建 + 安装 + 启动（tauri 构建 + 手动灌 assets 绕 archive 坑）"
# 模拟器包架构跟宿主走：Intel=x86_64，Apple Silicon=aarch64-sim（tauri 简写体系）
SIM_TARGET=x86_64
[[ "$(uname -m)" == "arm64" ]] && SIM_TARGET=aarch64-sim
say "已知坑（2026-11-27 Intel Mac 实测）：tauri 的 archive 步骤在无签名团队时失败"
say "（目标歧义落回真机路径），但其『构建』阶段正常产出模拟器 .app；且 dev 构建"
say "不灌包内 assets（前端为空会白屏）。路径：build 拿产物（archive 失败属预期）"
say "→ npm run build 后把 dist 灌进包内 assets → simctl 安装启动。"
say ""
say "① tauri ios build --debug --target ${SIM_TARGET}（增量 1–3 分钟）…"
(cd "$REPO" && npm run tauri ios build -- --debug --target "$SIM_TARGET" > /tmp/rb_ios_devbuild.log 2>&1) || true
grep -q "BUILD SUCCEEDED\|ARCHIVE FAILED" /tmp/rb_ios_devbuild.log || { warn "构建未完成，日志末尾："; tail -15 /tmp/rb_ios_devbuild.log | sed 's/^/    /'; exit 1; }
say "   ✓ 构建阶段完成（随后的 archive 失败已忽略）"

say "② 前端灌装（npm run build → dist 灌进包内 assets）…"
APP=$(ls -d "$HOME/Library/Developer/Xcode/DerivedData/"Read4Ever-*/Build/Products/debug-iphonesimulator/Read4Ever.app 2>/dev/null | head -1)
[[ -n "$APP" ]] || { warn "未找到 Read4Ever.app（DerivedData）"; exit 1; }
(cd "$REPO" && npm run build > /dev/null) && cp -R "$REPO/dist/" "$APP/assets/"
say "   ✓ $APP"

say "③ 装进模拟器并启动…"
xcrun simctl boot "$DEVICE_NAME" 2>/dev/null || true
open -a Simulator
sleep 6
xcrun simctl install booted "$APP"
xcrun simctl launch booted "$BUNDLE_ID"
say "   ✓ 已启动 ${BUNDLE_ID}（自包含包，无需 vite）"
say ""
note "   GB18030 快速实证（可选）：用启动参数直接开样例 zip——"
note "   xcrun simctl launch booted $BUNDLE_ID \"$SAMPLE_ZIP\""
note "   拖入手势走同一打开管线（RunEvent::Opened / argv 均收敛到 openPath）"
pause "看到应用在模拟器里启动后，回到这里按 Enter"

# ── 阶段 7：人工验证 ──────────────────────────────────────────────────────
stage "人工验证（拖入 zip → GB18030 解码 + 安全区目检 + spike a–d）"
step "把 Finder 里的样例 zip 拖进模拟器窗口：$SAMPLE_ZIP"
note "   （Finder 前往 $WORKSPACE 可找到；也可用任何中文 zip 电子书）"
note "   预期：应用收到系统打开事件，自动列出 zip 条目或直接打开，中文正常无乱码"
say ""
step "刘凹屏安全区目检：菜单栏/工具栏不被刘海与圆角遮挡；状态栏时间电量可见；"
note "   横屏再看一眼（刘海侧工具栏不贴边即可）"
say ""
note "──── spike a–d（结论告诉 Claude 回写 spec，各约 30 分钟内的快检）────"
step "spike a｜picker 返回串格式：工具栏「打开」选一个文件 → 标签右键"
note "   「复制文件路径」→ 粘贴给 Claude。以 /private/var/.../Caches/ 开头 ="
note "   iOS picker 拷 Caches 副本 + file:// 前缀已被剥除"
step "spike b｜.rbplugin 经 Caches 副本可读性：先在 Mac 上 npm run build:plugins"
note "   出 .rbplugin，把包拖进模拟器装进『文件』App，再应用内插件面板安装；"
note "   装成功 = Rust 可直读 Caches 副本（结论：先导入再装是否必要）"
step "spike c｜save() 写「我的 iPhone」：打开一本书 → 菜单另存为 →"
note "   看保存面板能否选『我的 iPhone』并写成功（Phase 4 另存为路线依据）"
step "spike d｜UTType 过滤器生效性：「打开」对话框里看 .txt/.zip 之外的"
note "   文件（如拖一张 png 进模拟器）是否被置灰/隐藏（过滤器是否真过滤）"
say ""
note "   拖入无反应的备用路径：模拟器打开『文件』App → 找到 Read4Ever 条目"
note "   （UIFileSharingEnabled 已生效的话）→ 长按 zip → 共享 → 用 Read4Ever 打开"
say ""
if confirm "拖入后中文解码正常且安全区可用？"; then
  say "✓ 记录为通过"
else
  warn "记下现象（截图/文字）回到 Claude Code 反馈，由 Claude 排查"
fi
pause "按 Enter 收尾"

# ── 阶段 8：收尾指引 ──────────────────────────────────────────────────────
stage "收尾：回到 Claude Code"
note "验证通过后回到 Claude Code 说『票 12 跑完了 + 现象』，Claude 会接手："
note "  - .gitignore：提交 gen/apple，排除 xcuserdata/xcuserstate/build/DerivedData"
note "  - package.json 补 ios:dev / ios:build / ios:open 脚本"
note "  - README/AGENTS 补 Mac 工作流；spike 结论回写 spec"
note "  - 四项门禁复跑 + 提交 + 关票 12"
note ""
note "日常开发循环（热重载）：npm run tauri ios dev"
finish
}

run_wizard "$@"; exit
