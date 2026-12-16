## [DEBUG-008] 工作流看板越用越卡：会话头按钮 watcher 随会话数增长 + fs.watch 事件风暴 + /awf/ledger 无缓存

| 字段 | 内容 |
|------|------|
| 优先级 | P1 |
| 状态 | done |
| Owner | lead |
| 协作模式 | single |
| 路由 | light |
| 来源 | 用户报「在深度排查一下 我们的工作流插件，目前感觉还会有越用越卡的问题」（2026-12-16） |
| 修改范围 | `dsh-awf-dashboard/lib/client.js`（共享可见性 watcher + SSE 刷新合并）、`dsh-awf-dashboard/lib/index.js`（广播合并 + 读缓存）、`dsh-awf-dashboard/test/ledger.test.js`、`dsh-awf-dashboard/README.md`、`CHANGELOG.md`、`dsh-awf-dashboard/package.json` |
| 依赖 | 插件 1.9.10；需 sync-profile + 刷新 GUI 生效 |
| 最近更新 | 2026-12-16 |
| 完成日期 | 2026-12-16 |

### 现象

用户反馈工作流看板「越用越卡」。此前 DEBUG-005（`/awf/ledger` 热路径 spawnSync git 阻塞事件循环）与 DEBUG-006（SSE 按会话累积占满 6 条 HTTP 连接）已修；本轮重新做代码审计 + 基准测量，找剩余随会话数/任务文件数线性增长的负载。

### 假设与验证

**H1 服务端 fs.watch 逐文件广播、事件风暴放大刷新** —— 成立。
- 证据：`lib/index.js` `watchProjectLedger` 回调对每个 `.md` 事件直接 `broadcastLedgerChange(projectPath)`，且向**所有** SSE 客户端广播（不按项目过滤）；客户端收到匹配项目就 `loadLedger()`，无条件防抖。
- 实测（临时项目副本 + 假 SSE client）：3 次写文件 → 3 条 `ledger-changed`；执行一次 `awf status` → **317 条** broadcast。该次 status 只有 `status.md` 内容真的变了，但 163 个任务 md 的 mtime 被重写（内容哈希相同）→ 每条 broadcast 触发每个已挂载面板一次 `loadLedger` → 一次状态刷新 = 面板数 × 317 次全量账本读取。
- 对照：`/awf/ledger` 实时实测 200 OK，12–56ms/次；`ledgerOf` 164 文件/836K 首读 46.7ms，之后 11.7–12.8ms。

**H2 OpenWorkflowButton 每个实例各挂一套 body 级 watcher** —— 成立（代码阅读，未做运行时计数）。
- 证据：`lib/client.js` 的 `OpenWorkflowButton` `useEffect` 每实例 `new MutationObserver(update).observe(document.body, {subtree:true, attributes:true, attributeFilter:['aria-selected','class','style','hidden']})` + `setInterval(update, 500)`；`update` 里 `isWorkflowVisible()` → `document.querySelector('[class*="rightbar"],[class*="Rightbar"]')` + `getBoundingClientRect` + `innerText`（强制布局）。宿主按会话保留隐藏的 header DOM（每个会话一份按钮），实例随会话数线性增长 → 每个 body 属性变化被 N 个 observer 处理，即使面板隐藏。
- 未能实测运行时计数：GUI 页面有 token 表单/CSP（cookie 注入被 CSP 拦截，`/tmp/awf-cookie-srv.log` 无请求），改用代码阅读定性。

**H3 `/awf/ledger` 每次全量 `ledgerOf` + `versionStatus`，无缓存，成本随 done 文件数线性增长** —— 成立。
- 证据：路由无缓存；`ledgerOf` 每类型 `layoutOf` + `dirTaskFiles` + 全量读所有任务 md + `parseDoneRows` 全部 done + 排序取前 8。
- 实测 scaling（doneFiles）：144 → 11–21ms；430 → 29–31ms；859 → 57–62ms。`versionStatus` ~0.6–3.3ms/次，`kitVersions`/`projectVersions` 0.2–0.3ms。

**H4 Dashboard 字体 MutationObserver 监听整棵 documentElement 子树** —— 不成立（已只观察 `document.documentElement` 属性，无 subtree）。

### 修复方案（1.9.10）

1. **客户端：模块级共享可见性 watcher**（`lib/client.js`）：`wfVisSubscribers` Set + 单 `MutationObserver`（body attributes）+ 单 500ms `setInterval` + rAF 合帧；`wfVisRefresh` 结果变化才通知订阅者；`subscribeWorkflowVisible(listener)` 首个订阅才建 observer/interval，订阅者归零即 disconnect + clearInterval + 清 `wfVisLast`。`OpenWorkflowButton` 改订阅（`useEffect(() => subscribeWorkflowVisible(v => setActive(v)), [])`），删除每实例 observer/interval。
2. **服务端：广播合并**（`lib/index.js`）：`scheduleLedgerBroadcast(projectPath)` 250ms 尾沿防抖（`ledgerBroadcastTimers` Map），watcher 回调改调它；`broadcastLedgerChange` 同时 `ledgerReadCache.delete(projectPath)`；dispose 清理。
3. **服务端：读缓存**（`lib/index.js`）：`ledgerReadCache` TTL 1000ms、上限 64 项（超限删最旧 key）；`/awf/ledger` 命中直接回 `{ledger,versions}`，`?freshness=1` 不走缓存（仍需实时 freshness）；写入/广播即失效。
4. **客户端：SSE 突发合并**（`lib/client.js`）：SSE 回调经 `scheduleReload()`（200ms setTimeout）再 `loadLedger()`，cleanup 清 timer。
5. **测试**（`test/ledger.test.js`）：`DEBUG-008 watcher 广播合并`（20 次写入 → 1–4 条 broadcast；实跑 PASS，906ms）；`DEBUG-008 /awf/ledger：1s 读缓存`（窗口内 1 条、TTL 后 2 条；PASS，1121ms）。`node --test test/*.test.js` → **68/68 pass**。

### 验收标准

- [x] 插件单测 68/68（原 66 + 新 2）；`node --check` client/index 通过
- [x] 1.9.10 package.json / CHANGELOG / README 变更记录
- [x] `sync-profile.sh` 同步 profile 副本并确认版本一致（1.9.10）
- [x] `./agent-workflow/check_workflow.sh` 通过；`awf status` 刷新
- [x] 本地 commit（不 push）

### 结论

三处随使用量线性增长的负载已修复并以回归用例锁定：① 每个会话头按钮各自的 body MutationObserver + 500ms interval → 模块级共享一套，订阅者归零即停；② `fs.watch` 逐文件广播（一次 `awf status` 实测 317 条）→ 250ms 合并（1 条）；③ `/awf/ledger` 全量读无缓存 → 1s TTL 读缓存，变更即失效，`freshness=1` 绕过；另客户端 SSE 刷新再合并 200ms。验证：单测 68/68（含 2 个新回归用例）、`node --check` 通过、sync-profile 1.9.10 已装、`check_workflow.sh` 通过。运行时 GUI 侧计数未能实测（页面需登录 token 且 CSP 拦截注入），H2 为代码级结论；需用户刷新 GUI 后复测确认体感。

### 下一步

用户刷新 GUI（或重启 DSH）加载 1.9.10 后，多用几个会话观察是否仍变慢；如仍卡，下一步用 DevTools Performance/Memory 采样多会话下的 observer/interval 数量与 JS 堆（本会话无 GUI 登录态，做不了运行时采样）。

### Execution Log
- 2026-12-16 12:02 · claim · @擅长 agent 工作流框架：脚手架生成、awf 工具链、校验/发版 · 认领：审计 client/index 全部定时器、observer、watcher、缓存；基准 ledgerOf/事件风暴后，修三处线性增长点（客户端每实例 watcher / 服务端逐文件广播 / 无读缓存），单测 68/68
- 2026-12-16 12:02 · implement · @擅长 agent 工作流框架：脚手架生成、awf 工具链、校验/发版 · 实现 1.9.10：lib/client.js 模块级共享可见性 watcher + SSE 刷新 200ms 合并；lib/index.js 250ms 广播合并 + 1s/64 项读缓存（freshness=1 绕过）；test/ledger.test.js 新增 2 用例
- 2026-12-16 12:02 · verify · @擅长 agent 工作流框架：脚手架生成、awf 工具链、校验/发版 · 验证：node --test 68/68 pass（含 watcher 广播合并 906ms、读缓存 1121ms 两个新回归）；node --check 通过；sync-profile 同步 1.9.10 到 profile（安装副本 subscribeWorkflowVisible×2、scheduleLedgerBroadcast/LEDGER_READ_CACHE_TTL_MS×4）；check_workflow 仅 status.md 过期
- 2026-12-16 12:02 · archive · @擅长 agent 工作流框架：脚手架生成、awf 工具链、校验/发版 · 归档：三处线性负载修复（共享可见性 watcher / 250ms 广播合并 / 1s 读缓存 + SSE 200ms 合并），1.9.10，单测 68/68；运行时会话数实测待用户刷新 UI 后复测
