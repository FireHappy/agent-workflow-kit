## [DEBUG-005] 看板插件拖慢会话打开：/awf/ledger 热路径 spawnSync git 阻塞事件循环 + 隐藏面板持续轮询

| 字段 | 内容 |
|------|------|
| 优先级 | P1 |
| 状态 | done |
| Owner | lead |
| 协作模式 | single |
| 来源 | 用户报「打开侧边栏的工作流之后，会话打开就变慢了」→ 指定排查 dsh-awf-dashboard（2026-12-11） |
| 修改范围 | `dsh-awf-dashboard/lib/index.js`（workspaceSignal 异步化 + 缓存 + 单飞；/awf/ledger 置信度按需）、`dsh-awf-dashboard/lib/client.js`（轮询门控/15s、字体与会话头观察器收窄）、`dsh-awf-dashboard/test/ledger.test.js`（DEV-243 回归）、`dsh-awf-dashboard/package.json`、`dsh-awf-dashboard/README.md` |
| 依赖 | 无（纯 Node + 客户端 chunk）；验证需真实仓库与运行中的 DSH GUI |
| 最近更新 | 2026-12-12 |
| 完成日期 | 2026-12-12 |

### 现象
打开右侧边栏的 Agent Workflow 页签后，切换/打开会话明显变慢；关闭页签后恢复。用户怀疑是插件加载数据造成延迟。

### 假设与验证

假设 1：`/awf/ledger` 热路径里 `workspaceSignal()` 用 `spawnSync('git', ['status','--porcelain'])` 同步跑子进程，阻塞宿主 Node 事件循环，期间所有请求排队。
证据：`rokid_system_components` 冷缓存 `git status --porcelain` 实测 1.63s、热缓存 0.07s（超时上限 5s）；并发实测——ledger 请求进行中（129ms），普通 root 请求延迟从 1.5ms 涨到 102ms。
结果：**成立**。

假设 2：面板每 5s 轮询一次（`POLL_MS = 5000`，README 写的是 15s）；better-sidebar 用 `keepMounted` 保留每个会话的页签 body，切走后隐藏面板仍在后台轮询并各持一条 `/awf/events` SSE。
证据：浏览器内置探针（fetch/EventSource hook）——切走会话、面板已不可见后，`/awf/ledger` 仍每 5s 请求一次；better-sidebar `lib/client.js` 注释与 `keepMounted: true` 注册确认 body 存活。
结果：**成立**。

假设 3：客户端全局观察器过重——Dashboard 对 `document.documentElement` 挂 `subtree+childList` 的 MutationObserver（每次回调 `getComputedStyle`），会话头按钮对 body 挂 `childList` 观察器（rAF 内 `getBoundingClientRect` + `innerText`）。
证据：探针计数——10 次 DOM 变更触发 21 次 `getComputedStyle`；会话打开期间面板态 60 次，无面板 9 次。
结果：**成立（但实测单次 getComputedStyle 耗时 <0.05ms，是背景开销而非主因）**。

根因：假设 1（服务端事件循环阻塞）为主因，假设 2 放大频次；假设 3 为叠加的无效开销。

### 修复方案
- 服务端：`workspaceSignal` 改 `execFile` 异步 + 30s 进程内 TTL 缓存 + 单飞；`/awf/ledger` 默认不再计算回填置信度，改 `?freshness=1` 按需（面板 UI 已不展示置信度，仅回填动作的 reason 用到）。
- 客户端：`POLL_MS` 对齐 15s（SSE 为主通道）；用 IntersectionObserver + `document.visibilityState` 门控轮询与 SSE，隐藏时暂停、恢复时补刷新；字体观察器去掉 `subtree/childList`；会话头按钮观察器去掉 `childList`。

### 验收标准
- [x] 单测：新增 DEV-243 两项（workspaceSignal 异步/缓存；/awf/ledger 默认不带 freshness、`?freshness=1` 才返回），`node --test` 62/62 通过
- [x] 同口径性能实测（旧代码 HEAD vs 新代码，同进程同仓库）：kit 仓库 ledger 62–86ms → 22–40ms，事件循环滞后 44ms → 12ms；大仓库 68–138ms → 2–20ms，滞后 118ms → 7.6ms
- [x] `node --check lib/index.js`、`node --check lib/client.js` 通过
- [x] 安装副本同步（scripts/sync-profile.sh）；客户端 chunk 已由磁盘提供新版（服务端为启动期加载，需重启 DSH 生效）；用户确认可归档
- [x] 版本号 1.9.3 + README 变更记录
- [x] `./agent-workflow/check_workflow.sh` 通过；`awf status` 刷新 status.md
- [x] 本地 commit（禁 push）

### 结论
根因=服务端同步 git 子进程阻塞 + 隐藏面板后台轮询；修复后 ledger 不再跑 git（按需才跑，且异步+缓存），面板不可见即停轮询/SSE。实测运行中的桌面端（21:30 启动、未重启）仍返回带 freshness 的旧响应，服务端代码为启动期加载、需重启生效；客户端 chunk 由磁盘按请求提供，已是新版。

### 下一步
用户择机重启 DSH 后复测：打开工作流页签 → 切换会话确认无卡顿；Network 面板确认隐藏面板不再持续轮询。

### Execution Log
- 2026-12-11 23:50 · log · @擅长 agent 工作流框架：脚手架生成、awf 工具链、校验/发版 · 根因定位并用单测+同口径实测确认：/awf/ledger 热路径 spawnSync git 阻塞事件循环（大仓库冷缓存 1.63s/热 70ms，并发请求 1.5ms→102ms），面板 5s 轮询且 keepMounted 隐藏面板继续打服务端；改异步 execFile+30s 缓存+单飞、freshness 按需、轮询 15s+可见性门控、观察器收窄；62/62 测试通过，ledger 滞后 118→7.6ms
- 2026-12-12 07:00 · log · @擅长 agent 工作流框架：脚手架生成、awf 工具链、校验/发版 · 用户确认可归档；收尾复核：运行中桌面端进程 21:30 启动未重启（响应仍带 freshness，服务端待重启生效），客户端 chunk 由磁盘提供已是新版（含 DEV-243）。纳入 1.9.3 发版，随 tag v1.9.3 一起交付。
