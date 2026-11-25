#!/bin/bash
# 系统打开请求 Linux 端到端（真实二进制）：冷启动带文件参数、已运行时第二实例转发、重启先恢复再打开。
# 用法：e2e_linux.sh <二进制路径>
# 外层建隔离的临时数据目录并开私有 D-Bus 会话；内层在该总线的同一 Xvfb 显示下跑实例。
# 辅助函数一律定义在内层脚本里：export -f 的函数带 here-doc 时子 bash 导入会损坏，
# 且 tabs 与系统的 /usr/bin/tabs 重名，导入失败时会静默落到它。
set -u
APP="$1"; W=/tmp/rb-e2e
if [ "${2:-}" = "--inner" ]; then
  export XDG_DATA_HOME="$W/data" XDG_CONFIG_HOME="$W/config" XDG_CACHE_HOME="$W/cache"
  export WEBKIT_DISABLE_DMABUF_RENDERER=1 WEBKIT_DISABLE_COMPOSITING_MODE=1
  xvfb-run -a -s "-screen 0 1280x800x24" bash -c '
    STORE="$1/data/com.zhuangbin.read4ever/read4ever.json"
    RTABS_PY="$1/tabs.py" # 函数体内取不到 -c 脚本的位置参数，先进普通变量
    tabs() { python3 -I -X utf8 "$RTABS_PY" "$STORE"; }
    wait_store() { for _ in $(seq 1 240); do grep -q "$1" "$STORE" 2>/dev/null && return 0; sleep 0.5; done; return 1; }
    run_and_wait() { # $2 文件名；启动一个实例并等它的路径落到存档里，返回实例 pid（全局 PID）
      "$0" "$1/books/$2" >/dev/null 2>&1 </dev/null &
      PID=$!
      wait_store "$2"
    }
    if run_and_wait "$1" 冷启动.txt; then echo "PASS  冷启动：启动后打开了参数里的文件  tabs=[$(tabs)]"; else echo "FAIL  冷启动未打开文件  tabs=[$(tabs)]"; fi
    # 第二实例在首实例已退出时会顶上成为常驻实例：加超时，脚本不至于挂死
    timeout 60 "$0" "$1/books/转发.txt" --not-a-file-flag >/dev/null 2>&1 </dev/null; RC=$?
    if kill -0 $PID 2>/dev/null && wait_store 转发.txt && [ "$RC" = 0 ]; then echo "PASS  已运行：第二实例把文件转交给第一实例  tabs=[$(tabs)]"; else echo "FAIL  转发失败 rc=$RC tabs=[$(tabs)]"; fi
    if grep -q "not-a-file-flag" "$STORE" 2>/dev/null; then echo "FAIL  非路径参数被当成文件"; else echo "PASS  非路径参数被忽略"; fi
    kill $PID 2>/dev/null; wait $PID 2>/dev/null
    if run_and_wait "$1" 第三个.txt && [ "$(tabs)" = "冷启动.txt | 转发.txt | 第三个.txt" ]; then echo "PASS  重启：先恢复上次的标签页再打开新文件  tabs=[$(tabs)]"; else echo "FAIL  重启后的标签页不对  tabs=[$(tabs)]"; fi
    kill $PID 2>/dev/null; wait $PID 2>/dev/null
  ' "$APP" "$W"
  exit
fi
rm -rf "$W"; mkdir -p "$W/books" "$W/data" "$W/config" "$W/cache"
printf '冷启动\n' > "$W/books/冷启动.txt"
printf '转发\n' > "$W/books/转发.txt"
printf '第三个\n' > "$W/books/第三个.txt"
cat > "$W/tabs.py" <<'PY'
import json, sys
try:
    d = json.load(open(sys.argv[1]))
    print(" | ".join(t["path"].rsplit("/", 1)[-1] for t in d["settings"]["tabs"]))
except Exception:
    print("<无法读取>")
PY
# 会话总线的服务激活噪声另存，stdout 只留 PASS/FAIL
dbus-run-session -- bash "$0" "$APP" --inner 2> "$W/dbus.log"
