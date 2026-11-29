#!/bin/bash
# iOS 模拟器构建 ARCHS 空集陷阱回归（Intel Mac，2026-11-29 三层诊断）
#
# 陷阱链：cargo-mobile2 dev/build 注入 ARCHS=x86_64（Intel 模拟器唯一架构）→ 其内部
# 「Archiving app…」归档走 iphoneos 侧 → EXCLUDED_ARCHS[sdk=iphoneos*] 若作用于该配置
# 即把唯一架构排除成空集 → Xcode 26.3 不再导出 ARCHS 变量 → Build Rust Code 脚本的
# ${ARCHS:?} 在脚本阶段炸（"ARCHS: parameter null or not set"，exit 65）。
#
# 修复（project.yml）：① EXCLUDED_ARCHS 收进 configs.release（debug 不排除）；
# ② 脚本 ${ARCHS:?} → ${ARCHS:-x86_64} 最后防线。模拟器灌装正式流程=scripts/ios-sim.sh。
#
# 两段判据：
#   A（秒级）release+设备侧解析不变：ARCHS=arm64 且 EXCLUDED_ARCHS=x86_64 仍在（真机出包守卫）
#   B（增量 1–2 分钟）debug 探针：设备侧 Debug + 命令行 ARCHS=x86_64 归档，脚本阶段必须活过
#     ——独立探针没有父 CLI，必然止步 "failed to read .tauri/cli-options-server.json"
#     （探针天花板=绿色判据；全链路灌装验证用 npm run ios:sim）
set -u
cd "$(dirname "$0")/../../src-tauri/gen/apple" || exit 1

echo "A. release+设备侧解析守卫（秒级；注意配置名必须小写——xcodegen 生成小写名，大写会静默回退到默认配置 debug）…"
S=$(xcodebuild -project Read4Ever.xcodeproj -target Read4Ever_iOS -configuration release \
  -sdk iphoneos -showBuildSettings 2>/dev/null)
ARCHS_R=$(grep -m1 '^    ARCHS = ' <<<"$S" | sed 's/^    ARCHS = //')
EXCL_R=$(grep -m1 '^    EXCLUDED_ARCHS = ' <<<"$S" | sed 's/^    EXCLUDED_ARCHS = //')
if [[ "$ARCHS_R" == "arm64" && "$EXCL_R" == "x86_64" ]]; then
  echo "   ✓ release 侧 ARCHS=arm64、EXCLUDED_ARCHS=x86_64 仍在（真机出包不受影响）"
else
  echo "   红：release 侧解析漂移（ARCHS='$ARCHS_R' EXCLUDED_ARCHS='$EXCL_R'，期望 arm64/x86_64）"
  exit 1
fi

echo "B. debug 探针：设备侧 Debug + ARCHS=x86_64（增量 1–2 分钟）…"
LOG=$(mktemp)
xcodebuild -project Read4Ever.xcodeproj -scheme Read4Ever_iOS -configuration debug \
  -destination 'generic/platform=iOS' ARCHS=x86_64 \
  -archivePath /tmp/r4e-regression.xcarchive archive > "$LOG" 2>&1

if grep -q 'ARCHS: parameter null or not set' "$LOG"; then
  echo "   红：ARCHS 空集陷阱复发——脚本阶段被 :\? 炸掉（检查 project.yml 预构建脚本是否回退成 \${ARCHS:?}）"
  rm -f "$LOG"; exit 1
fi
if grep -q 'cli-options-server.json' "$LOG"; then
  echo "   ✓ 绿：Build Rust Code 脚本阶段活过，已跑到 tauri xcode-script（探针天花板）"
  grep -E '\*\* (ARCHIVE|BUILD) (SUCCEEDED|FAILED) \*\*' "$LOG" | tail -1 || true
  rm -f "$LOG"; exit 0
fi
echo "   红：脚本阶段失败且未到 xcode-script 天花板（非本陷阱，完整日志已存 /tmp/r4e-ios-sim-verify.log）"
cp "$LOG" /tmp/r4e-ios-sim-verify.log
grep -B2 -A10 'PhaseScriptExecution failed' "$LOG" | head -40
rm -f "$LOG"; exit 1
