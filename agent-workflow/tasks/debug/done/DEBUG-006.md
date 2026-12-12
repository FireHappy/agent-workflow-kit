## [DEBUG-006] 长时间运行后打开工作流看板导致会话卡死：面板 SSE 按会话累积占满浏览器 6 连接上限

| 字段 | 内容 |
|------|------|
| 优先级 | P0 |
| 状态 | done |
| Owner | lead |
| 协作模式 | single |
| 来源 | 用户反馈「长时间运行后打开工作流插件，会话就卡；关掉工作流又流畅」（2026-12-12） |
| 修改范围 | `dsh-awf-dashboard/lib/client.js`（账本事件 SSE 改全局单例 + 订阅引用计数）、`dsh-awf-dashboard/test/client-chunk.test.js`（DEV-244 回归）、`dsh-awf-dashboard/package.json`、`dsh-awf-dashboard/README.md`、仓库 `CHANGELOG.md` |
| 依赖 | 客户端 chunk 由宿主按磁盘内容提供（刷新页面生效）；服务端代码需重启 DSH |
| 最近更新 | 2026-12-12 |
| 完成日期 | 2026-12-12 |

### 现象
长时间运行 DSH 后，打开右侧工作流看板 → 会话打开/切换明显卡住，关掉工作流后恢复流畅；与是否首次打开无关，与运行时长正相关。

### 假设与验证

假设 1：SSE 连接占满浏览器单域 HTTP/1.1 6 连接上限，导致会话打开的所有请求永久排队。
证据：在真实 GUI 页面里手动开 6 条 `new EventSource('/awf/events')` 后 `fetch('/')` 8 秒未返回（AbortError 超时中止）；说明 6 条长连接即可饿死其余请求。
结果：**成立（机制）**。

假设 2：旧客户端每个面板各开一条 `/awf/events`，且 better-sidebar `keepMounted` 让每个打开过工作流的会话面板常驻不退订 → 连接随会话数累积。
证据：旧实现 `es = new EventSource('/awf/events')` 在面板 effect 内、仅卸载时 close；better-sidebar `keepMounted: true` 文档注释明确「Two sessions' tab1 are therefore ALIVE AT THE SAME TIME」；实测切走会话后隐藏面板仍持续轮询（旧版）。
结果：**成立**。

假设 3：服务端 8 面板同时轮询会拖垮宿主（排除项）。
证据：模拟 8 个已挂载面板按 5s 轮询打 `/awf/ledger`，同时测轻量请求：p95 40ms、max 111ms——不足以解释「卡死」。
结果：**不成立（不是主因）**。

根因：每会话面板各持一条 SSE 且 keepMounted 常驻 → 累计到浏览器 6 连接上限 → 会话打开等所有请求排队；关闭工作流释放连接 → 恢复。

### 修复方案
- 账本事件 SSE 改为**模块级全局单例**：`subscribeLedgerEvents(handler)` 共享同一 EventSource，引用计数归零才关闭。
- 保留 1.9.3 的可见性门控（隐藏面板退订 + 停轮询），两道防线叠加后无论开多少面板最多 1 条 SSE。

### 验收标准
- [x] 单测：多订阅者共享一条 EventSource、退订到 0 才关闭、退订幂等、重新订阅新开一条；`node --test` 63/63
- [x] 真实 GUI 验证：隐藏面板 0 条 SSE、0 次 ledger 轮询（刷新后新 chunk）；面板可见时 SSE 打开数 ≤1
- [x] 服务端 chunk 内容确认包含共享 SSE（完整 bundle 取回 grep `ledgerEventSource` 命中）
- [x] 重启 DSH 后实测（新端口 57333）：`/awf/ledger` 已无 freshness（服务端 1.9.3 生效）、versions.status=latest（插件 1.9.4）；刷新页面后面板可见时 `/awf/events` 仅 1 条、切走会话后 0 条
- [x] 版本号 1.9.4 + README/CHANGELOG
- [x] check_workflow、awf status、本地 commit + tag v1.9.4（禁 push）

### 结论
修复已落地并纳入 1.9.4（SSE 单例 + 引用计数 + 可见性门控）；重启后实测：服务端 1.9.3 已生效（ledger 无 freshness、事件循环不再被 git 阻塞），客户端 1.9.4 生效（面板可见 1 条 SSE、切走 0 条），连接不再随会话数累积。

### 下一步
重启 DSH 并刷新页面后，按「开多个会话 → 各打开一次工作流 → 长时间运行」复测；确认无累积 SSE（可在浏览器 Network 过滤 `awf/events`，应始终只有 1 条）。

### Execution Log
- 2026-12-12 07:16 · log · @擅长 agent 工作流框架：脚手架生成、awf 工具链、校验/发版 · 根因确认：每会话面板各持一条 /awf/events SSE，keepMounted 常驻不退订，累积到浏览器单域 6 连接上限后会话打开请求永久排队（实开 6 条 SSE 时 fetch 8s 超时）；关工作流释放连接即恢复。修复=SSE 全局单例+引用计数（DEV-244），单测 63/63、真实 GUI 验证隐藏面板 0 SSE/0 轮询；纳入 1.9.4。
- 2026-12-12 11:43 · log · @擅长 agent 工作流框架：脚手架生成、awf 工具链、校验/发版 · 重启后实测收尾：新端口 57333 服务端已无 freshness（1.9.3 生效）、versions=latest（插件 1.9.4）；刷新页面后面板可见 SSE 1 条、切走会话 0 条；连接随会话累积问题消失。v1.9.3/v1.9.4 tag 与 dev 已推送。（归档前最后一条）
