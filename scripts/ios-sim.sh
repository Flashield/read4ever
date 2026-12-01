#!/bin/bash
# 构建并灌装 iOS 模拟器包（Intel Mac 正式流程，2026-11-29 定案）
#
# 背景（当日诊断）：ios:dev / ios:build 的内部「Archiving app…」归档走 iphoneos 侧，
# 而 cargo-mobile2 在 Intel 上固定注入 ARCHS=x86_64（Intel 模拟器唯一架构）——设备 SDK
# 根本没有 x86_64 切片（libc++/libobjc 等全部 missing required architecture），链接必然
# 失败，该归档在此机器上物理性不可能成功（票 12 时代即如此，历来靠「借构建阶段产物」）。
# 本脚本把这条民间流程升格为正式步骤：tauri 构建（忽略预期中的归档失败）→ 前端 dist
# 灌进包内 assets → simctl 安装启动。产物自包含（tauri://localhost），无需 vite。
#
# 注意：npm run ios:dev 的热重载挂在同一归档门槛上，Intel 上不可用；改 Rust 代码后
# 重跑本脚本即可（增量 1–3 分钟）。ios:build（aarch64 真机出包）不受影响。
#
# 用法：bash scripts/ios-sim.sh ["设备名"]   （缺省弹菜单选设备；传设备名跳过菜单）
set -euo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
BUNDLE_ID=com.zhuangbin.read4ever

# 模拟器包架构跟宿主走：Intel=x86_64，Apple Silicon=aarch64-sim（tauri 简写体系）
SIM_TARGET=x86_64
[[ "$(uname -m)" == "arm64" ]] && SIM_TARGET=aarch64-sim

# 设备选择：参数直选；否则列菜单让用户选编号（选中后取 UDID 传 simctl——按行截名字会把
# "Name (UDID)" 整串传过去被拒 "Invalid device"，2026-11-29 实证；名字仅用于显示）
if [[ -n "${1:-}" ]]; then
  DEV="$1"
else
  MENU=$(xcrun simctl list devices available | awk '/-- iOS/{r=$3} /iPhone|iPad|Read4Ever/{u=""; for(i=1;i<=NF;i++){s=$i; gsub(/[()]/,"",s); if (s ~ /^[A-F0-9]{8}-/){u=s; break}} n=$0; sub(/^ +/,"",n); sub(/ *\([0-9A-F]{8}-.*$/,"",n); sub(/ \(Booted\)$/,"",n); st=(index($0,"(Booted)")>0)?"（已启动）":""; if (u!="") print r, NR, u "|" r "  " n " " st}' | sort -k1,1nr -k2,2n | cut -d' ' -f3-)
  [[ -n "$MENU" ]] || { echo "未找到可用模拟器设备（xcrun simctl list devices available 为空）"; exit 1; }
  echo "选择模拟器设备："
  i=1
  while IFS= read -r line; do
    echo "  $i) ${line#*|}"
    i=$((i+1))
  done <<< "$MENU"
  printf "编号 [1-%d]：" $((i-1))
  read -r PICK || true
  [[ "$PICK" =~ ^[0-9]+$ ]] || { echo "无效编号：${PICK:-（空）}"; exit 1; }
  LINE=$(sed -n "${PICK}p" <<< "$MENU" 2>/dev/null)
  [[ -n "$LINE" ]] || { echo "编号超出范围：$PICK"; exit 1; }
  DEV=${LINE%%|*}
  echo "已选：${LINE#*|}"
fi
echo "① tauri ios build --debug --target ${SIM_TARGET}（增量 1–3 分钟；归档失败属预期）…"
(cd "$REPO" && npm run tauri ios build -- --debug --target "$SIM_TARGET" > /tmp/r4e_ios_sim.log 2>&1) || true
grep -qE 'BUILD SUCCEEDED|ARCHIVE FAILED' /tmp/r4e_ios_sim.log || { echo "构建未完成，日志末尾："; tail -15 /tmp/r4e_ios_sim.log; exit 1; }

echo "② 定位模拟器产物（DerivedData）…"
APP=$(ls -dt "$HOME/Library/Developer/Xcode/DerivedData/"Read4Ever-*/Build/Products/debug-iphonesimulator/Read4Ever.app 2>/dev/null | head -1)
[[ -n "$APP" ]] || { echo "未找到 Read4Ever.app（DerivedData）"; exit 1; }
# 归档失败属预期，但产物必须是本轮的：二进制 mtime 距今不超过 30 分钟
MT=$(( $(date +%s) - $(stat -f %m "$APP/Read4Ever") ))
[[ $MT -lt 1800 ]] || { echo "产物已陈旧（${MT} 秒前）——本轮构建可能没产出模拟器包，看 /tmp/r4e_ios_sim.log"; exit 1; }
echo "   ✓ $APP"

echo "③ 前端灌装（npm run build → dist 灌进包内 assets）…"
# 注意（2026-11-29 实证）：前端真正生效靠第①步 tauri 构建把 dist 烘焙进二进制
# （generate_context! 编译期嵌入压缩资源，运行时不读包内 assets/ 文件——改文件+重装
# 无效、index.html 探针注入不显示）。本步只刷新包内 assets/ 死副本供产物检查，
# 且 cp -R 合并拷贝不清空、旧 hash js 会累积（无害）。改前端后必须重跑第①步。
(cd "$REPO" && npm run build > /dev/null) && cp -R "$REPO/dist/" "$APP/assets/"
echo "   ✓ assets 已更新"

echo "④ 装进模拟器并启动：$DEV"
xcrun simctl boot "$DEV" 2>/dev/null || true
open -a Simulator
xcrun simctl install "$DEV" "$APP"
xcrun simctl launch "$DEV" "$BUNDLE_ID"
echo "✓ 已启动 ${BUNDLE_ID}（自包含包，无需 vite）"
echo "  GB18030 快速实证：xcrun simctl launch \"$DEV\" $BUNDLE_ID \"<zip 路径>\""
