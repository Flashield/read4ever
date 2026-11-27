# Read4Ever — 仓库级 Agent 说明

工作区级约定见 `../AGENTS.md`（在版本控制之外）；本文件只记仓库内的 Agent 技能配置。

## 编码规则

- **路径是不透明令牌，TS 不得拼路径**：后端返回的路径（普通路径、zip 复合串 `"zip路径::条目名"`、`smb://` 串、书库存储令牌如 `"."`/`"Inbox/书.txt"`）只能原样保存并原样传回 invoke。移动端书库存储路径是相对令牌（iOS 容器路径每次启动变化，见 `src-tauri/src/pathmap.rs`），TS 拼接 `/`/`\` 或截取重组都会产生跨启动失效的坏路径；需要新路径（书库根等）一律加后端命令查询（票 14）。

## Agent skills

### Issue tracker

GitHub Issues（仓库 Flashield/read4ever，经 gh CLI 读写）。See `docs/agents/issue-tracker.md`.

### Triage labels

默认五角色标签，标签名与角色同名。See `docs/agents/triage-labels.md`.

### Domain docs

单上下文：仓库根 `GLOSSARY.md` + `docs/adr/`。See `docs/agents/domain.md`.
