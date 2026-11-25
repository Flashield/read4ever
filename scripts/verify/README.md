# 验收脚本

对功能行为的浏览器/端到端验收，供改功能前后手动回归。均为临时断言脚本，不入 CI。

## 脚本

| 脚本 | 验什么 | 怎么跑 |
|---|---|---|
| `verify_drag_sysopen.py` | 拖拽多文件打开（悬停提示/跳过提示/批量规则/上限）与演示模式的系统拖拽模拟 | `npm run dev` 后 `python3 -I scripts/verify/verify_drag_sysopen.py` |
| `verify_tab_menu.py` | 标签右键菜单三项与文件夹栏定位（本地/远程/失败提示） | 同上 |
| `e2e_sysopen.sh <二进制>` | 真实二进制的系统打开请求：冷启动参数、第二实例转发、重启先恢复再打开 | `npm run build && cd src-tauri && cargo build && bash scripts/verify/e2e_sysopen.sh "$PWD/target/debug/Read4Ever"` |

## 已知坑（脚本已绕开，改脚本前先读）

- **先重启 dev 服务器再跑**：vite 服务器经历过文件编辑后，页面里 `import("/src/app.ts")` 会拿到未 boot 的第二实例（`state.store` 为 null）——失效模块带 `?t=` 与裸 URL 分叉，与页面是否新加载无关。重启后裸 import 与 boot 同实例。
- **本 Chromium 合成拖拽缺陷**：`DataTransfer` 连次 `items.add(File)` 会合并成一个逗号拼接名的文件，且 `files` 属性不可用 `defineProperty` 遮蔽。多文件批量用 `DROP_DIRECT` 直调 `app.openExternalPaths`（映射同 mock 适配器），单文件派发真实 DragEvent 锻炼适配器。
- **直调的 promise 别返回给 `page.evaluate`**：zip 选择弹层要等脚本点击，evaluate 等它就死锁。
- **e2e bash 脚手架**：辅助函数定义在内层 `bash -c` 里（`export -f` 带 here-doc 会被导入损坏；`tabs` 撞系统 `/usr/bin/tabs`）；`bash -c` 的位置参数在函数体内取不到，先进普通变量；存档是缩进 JSON，判定按 JSON 解析不要 grep 紧凑格式；二进制路径写绝对路径（cwd 会漂）。
- **页面加载后 boot 约需 1 秒**才挂好监听。
