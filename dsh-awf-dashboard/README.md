# dsh-awf-dashboard

agent-workflow 工作流看板（DSH 客户端插件）：在处理需求时，在 DSH 右侧边栏的 **Agent Workflow** 页签可视化查看项目账本——当前任务状态、todo 进度、最近完成、status.md 新鲜度；并提供未初始化引导、开始任务与归档查看等交互。

## 定位（为什么做这个插件）

1. **让 agent 的开发更规范**：账本（todo → active → verify → review → 归档）是开发流程的唯一事实源，agent 的一切开发动作都遵循工作流纪律；插件把流程可视化、可强制，**判断型写操作（返回待办/删除/回退）由 agent 执行**，程序不绕过 agent 直接改账本。
2. **让用户更方便地使用 agent**：面板按钮是意图入口，用户点一下即把操作指令注入主对话 agent（sessionController.prompt），agent 干剩下的事——减少重复输入长指令；程序以账本数据状态驱动页面刷新，agent 写账本后 UI 自动反映。

架构原则：账本文件是唯一事实源，程序只做「读账本渲染 + 注入意图」，写操作收敛到 agent。

- 数据源：各项目的 `agent-workflow/tasks/{dev,debug,docs}/{todo,current,done}.md` 与 `status.md`（账本读取只读；交互写操作走下方安全路由）
- 服务端路由（全部走宿主连接认证围栏，错误统一 `{ok:false, error:{code,message}}`）：
  - `GET  /awf/projects`（全局索引）
  - `GET  /awf/ledger?path=<项目根>`（账本看板；未初始化项目返回 400 bad-request 或缺省标识，前端据此显示初始化引导）
  - `POST /awf/init`（未初始化引导：生成骨架，白名单 = 绝对路径 ∧（全局索引 ∨ 客户端上报 workspaceRoot），零外部命令）
  - `POST /awf/init/agent`（DEV-183 起初始化与升级一致：**注入主会话**由当前会话 agent 完整配置；body `{path, workspaceRoot, sessionId, gitignore?}`，`gitignore: true` 时指令附加「写入 .gitignore 忽略工作流」步骤）
  - `POST /awf/task/start`（开始任务：todo 表格行 → current.md active 任务块）
  - `GET  /awf/archive?path=&id=`（归档只读查看：done 表格行 + 完整任务块原文）
  - `POST /awf/todo`（待办 CRUD：body `{path, type, action: add|update|delete, row:{id, 优先级?, 描述?}}`；add 时 ID 需 `TYPE-xxx`、优先级 P0–P3，duplicate→409）
  - `POST /awf/task`（当前任务：body `{path, type, id, action: update|pause|resume, fields?}`；update 的 fields 用中文字段键，`描述` 映射任务块标题；pause↔blocked、resume↔active）
  - `GET  /awf/source?path=&type=&file=`（只读 .md 源文件：type 白名单 dev/debug/docs、file 白名单 todo/current/done，absPath 服务端固定拼接；→ {ok, source:{type,file,absPath,content}}）
  - `POST /awf/task/delete/dry-run` / `POST /awf/task/delete/execute`（删除任务回退：dry-run 文件清单 → 前端弹框二次确认 → execute）
  - `POST /awf/register`（DEV-035 登记当前项目：已有 agent-workflow/ 直接写全局索引；没有则先初始化骨架再登记；body `{path, workspaceRoot, local}`，白名单与 `/awf/init` 相同；`local: true` → project.yaml 写 `track: false` + `.gitignore` 追加 `# awf:local-begin` 忽略区块 `/agent-workflow/` `/AGENTS.md` `/CLAUDE.md`；顺带补齐缺失的 `scaffold_version`）
  - `POST /awf/upgrade`（DEV-035 框架升级：版本落后时向 agent 注入升级意图（不直接改文件），409 up-to-date 表示已最新；升级由 agent 执行并跑 `awf check` 验证，插件经 SSE/轮询刷新状态）
  - `GET  /awf/ledger` 响应附带 `versions`（DEV-035 版本监测；DEV-205 双版本模型：`{status: latest|outdated|unknown, installed, scaffold, latestAWF, latestRelease, latestFramework, installedFramework, skillVersion, upgradeTo}`，技能版本 `skillVersion` = 插件 `dsh-awf-dashboard/package.json` version（DEV-217 唯一信号；不再读技能实体 VERSION），骨架版本 `latestFramework`/`installedFramework` = `agent-workflow/FRAMEWORK_VERSION`（项目实例）与 `templates/FRAMEWORK_VERSION`（模板源；技能实体优先、回退 kit 仓库；outdated/upgrade 判定依据；双方骨架版可读 → 骨架差量判定，存量无骨架版 → 回退 `AWF_VERSION` 代次 → 发布版 semver → `scaffold_version`））
- 客户端：右侧边栏页签，SSE 驱动刷新 + 15s 兜底轮询（面板不可见时暂停）+ 手动刷新；只跟随当前会话项目，无项目下拉选择器
- 默认锚定：页签打开即自动选中当前 DSH 会话所属项目（见「默认锚定」一节），无需手动选择

## 技能源（插件内置，唯一开发路径，DEV-218）

`dsh-awf-dashboard/skills/` 是**全项目技能唯一源**（不再有 copy 脚本 / 副本 / manifest）：

- `skills/agent-workflow-scaffold/` ← 框架：`SKILL.md` + `bin/awf`（CLI）+ `templates/`（含 `FRAMEWORK_VERSION`）+ `test/`
- `skills/<name>/` ← 流程技能（dev/debug/docs/review/release/upgrade/team-flow/cross-project-dispatch），与框架技能同级平铺
- `package.json` 的 `files` 含 `"skills"`，随插件分发；**装插件即装工作流**。
- 仓库根不再保留 `skills/`、`bin/`、`templates/`、`SKILL.md` 副本；`install.sh` 将 `dsh-awf-dashboard/skills/` 作为唯一源，以软链接输出到 `~/.agents/skills/`（其他 agent 与 DSH 的唯一技能入口），不再写入 `~/.dsh/skills/`。

**版本契约（DEV-217）**：插件/分发版本 = 本插件 `package.json` version（唯一信号，不再读技能实体 VERSION）；骨架版本 = `templates/FRAMEWORK_VERSION`（模板变更才 bump，流程技能更新不触发项目升级）。

## 安装

```sh
# 1. 把插件装进桌面 profile（也可在设置 → 插件管理里安装）
cd ~/.dsh/profiles/desktop
pnpm add file:/绝对路径/agent-workflow-kit/dsh-awf-dashboard

# 2. 把 dsh-awf-dashboard 追加到 package.json 的 dsh.profile.bundles 数组
#    （若用 dsh plugin CLI：dsh plugin --profile desktop add dsh-awf-dashboard）

# 3. 重启 DSH（或刷新 GUI 页面，见下）
```

安装后打开右侧边栏（若没显示，点边栏右侧的栏位切换），应出现 **Agent Workflow** 页签。

## 使用

打开页签即自动加载**当前会话项目**的账本（无项目下拉选择器、无顶部工具条，不看其他项目）。DEV-044 起面板统一为**轻量行风格**：当前任务 / 待办 / 最近完成三区都是紧凑行（hairline 分隔、无卡片边框），只读展示账本事实，无任何操作按钮；写操作由 agent 在对话中执行，面板经 SSE/轮询自动反映账本变化。

- 项目卡：名称（右侧沿用原有**单一版本 chip**，显示技能版本 `v{skillVersion}`；绿色/黄色状态与点击升级仅由 `FRAMEWORK_VERSION` 对比决定，不新增技能版本 chip、不显示骨架版本号或项目残留发布版号）+ 路径（右侧**复制按钮** icon，点击复制路径）；无账本新鲜度/status.md 提示
- 当前任务（行）：ID + 类型/优先级徽章 · 标题 · 元信息行（👤 Owner / ↻ 更新时间）；
  **停滞/逾期徽章（DEV-216）**：行内联小徽章标注只读派生字段——`stale`（最近更新距今 ≥3 天）显示
  「停滞」、`overdue`（认领/最近更新距今 ≥7 天）显示「逾期」（逾期优先），无时间戳不显示；纯静态
  单行（固定 16px 行高、无动画），不改变既有任务行布局
- 待办（行）：类型 chip + ID + 描述 + 优先级，dev/debug/docs 三态切换；每个类型 tab 显示该类型未开始任务数量徽章（如「开发 2」「调试 0」，数据取自 `ledger.todoRows` 过滤计数），标题「未开始任务 · 类型」不再重复数量（tab 徽章一处即可）；数量为 0 时区块仍渲染（空态文案「该类型暂无未开始任务」），解析层兼容 4/5 列任务表格
- 最近完成（行）：✓ 日期 ID 描述，点击查看归档
- **未初始化引导**：所选项目尚未初始化 agent-workflow 时，页签显示引导卡（图标 + 文案 + 「初始化工作流（主会话）」按钮 + **「在 .gitignore 中忽略工作流」toggle**）。点击调用 `/awf/init/agent`：**注入当前会话**由 agent 读取项目上下文生成完整骨架（与升级/整理流程一致，不再用受管理子代理）；勾选 gitignore 时指令附加「把 agent-workflow/、AGENTS.md、CLAUDE.md 写入 .gitignore」步骤；成功后自动重新加载账本显示正常看板；`already-initialized` 等错误有友好提示
- **待办列表（只读）**：dev/debug/docs 三态切换器（默认 dev）展示未开始任务表格行（类型 / ID / 描述 / 优先级），无新增/编辑/删除/开始按钮；该类型无行时显示空态（「该类型暂无未开始任务」）；todo.md 是表格行格式、无 checkbox，不渲染待办进度条
- **源文件面板**（`GET /awf/source?path=&type=&file=`，服务端能力保留）：面板可查看/编辑 `.md` 原文并保存写回；DEV-044 起看板行上不再暴露「源文件」按钮（纯看板），面板仅由内部程序逻辑触发
- 最近完成：done.md 归档记录（**行式** 4/5/6 列摘要行 + **块式** `## [ID]` 任务块合并去重、块式优先；块仅统计状态=完成/取消，日期取 归档日期 > 完成日期 > 最近更新/Last Updated）全局按完成日期倒序**仅显示前 5 条**（日期 / ID / 描述排版），每条可点击弹出**归档查看**弹层（done 表格行 + 完整任务块 markdown 原文；归档未保留任务块的显示「该任务归档时未保留详细任务块，仅摘要」并仍展示摘要行与日期），可关闭返回
- **登记当前项目**（DEV-035，`POST /awf/register`）：空索引 / 未命中态不再只提示「先运行 awf register」——面板直接给出「登记当前项目」按钮（带当前会话目录提示）。已有 `agent-workflow/` 直接登记进全局索引；没有则服务端先初始化骨架再登记；成功后自动选中并加载账本。旁路「仅本地（不推送到远端）」勾选：登记时写 `track: false` + `.gitignore` 忽略区块，工作流痕迹不进 git。手动「刷新」按钮现在同时重取项目索引（修复挂载后索引陈旧不更新的问题）
- **版本监测（双版本模型，DEV-205）**：账本头部项目卡显示项目工作流与 kit 框架的版本关系（技能版本 chip 常显 `技能版本 v{skillVersion}`；骨架版本 chip `latest` 绿点「工作流已最新」/ `outdated` 黄点「工作流可升级（骨架 vX → vY）」/ `unknown` 提示登记 kit）。outdated 判定只看**骨架版本差量**（`FRAMEWORK_VERSION` semver），技能更新不触发项目 outdated；存量项目无骨架版时回退 `AWF_VERSION` 代次 → 发布版 semver 判定，upgradeTo 提示「骨架版本迁移，awf upgrade 补写」。「去升级」只注入 agent 升级意图（`POST /awf/upgrade`），升级由 agent 执行并跑 `awf check` 验证；面板不执行升级，经 SSE/轮询在 `versions.status` 变 `latest` 时自动退出「升级中」态

## 默认锚定（DEV-019）

宿主 `sidebar.right.pane.tab` 槽位（session 作用域）会向页签组件注入标准 props：
`useWorkspaces` / `useSession` / `useSessions` / `sessionId`（宿主 slot 目录 standardProps
契约）。客户端据此解析当前会话所属工作区根目录：

1. `useWorkspaces` 快照 `items[].sessionIds` 命中当前 sessionId → `item.path`（工作区根）
2. `useSessions.byId[sessionId].cwd`（会话工作目录）
3. 会话快照 cwd / better-sidebar 通道注入的 `scope.cwd`

根目录再与 `/awf/projects` 索引的 `path` 匹配（精确 → 最长前缀 → 仅在容器目录下唯一
归属时选中）；未命中索引时也直接以该根路径为目标（看板与初始化均支持
workspaceRoot 白名单，未登记项目同样能初始化/查看）。**不再有项目选择器与
localStorage 手动选择**：始终跟随当前会话，换会话即自动切换账本。

锚定结果同时作为 `workspaceRoot` 随写接口上报——未初始化项目不在全局索引里时，
服务端白名单靠它放行（`绝对路径 ∧（全局索引 ∨ workspaceRoot）`）。

## 卸载

```sh
cd ~/.dsh/profiles/desktop
pnpm remove dsh-awf-dashboard        # 若 CLI 装的：dsh plugin --profile desktop remove dsh-awf-dashboard
```

## 开发

- 解析逻辑：`src/ledger.js`（纯 Node ESM，与 `bin/awf` 的字段表行锚定规则一致，含 KIT-DEV-017 回归；DEV-022 新增骨架生成 / 任务迁移 / 归档查询 / 白名单）
- 服务端：`lib/index.js`（cordis 插件，`ctx.webServer.register` 路由；写路由走认证围栏 + 白名单，零外部命令）
- 客户端：`lib/client.js`（ModuleLoader chunk，`ctx.slots.inject('sidebar.right.pane.tab', ...)`；
  纯手写 `h()` 无构建步骤；颜色全部走 DSH 主题变量 `--dsw-alias-*` / `--dsl-*`，白天/暗色跟随）
- 可测试纯函数（导出于 module.exports，供 `client-chunk.test.js` 覆盖）：
  `resolveDefaultProject` / `resolveAnchorRoot`（默认锚定）、`detectNotInitialized`（未初始化判定）、
  `collectTodoRows`（todo 行兜底解析）、`buildDeleteView` / `deleteReasonText`（删除回退视图）、
  `runDeleteFlow`（确认后才 execute 的流程）、`runTodoAction` / `runTaskAction`（todo/任务 CRUD 请求封装）、
  `apiErrorText`（错误码 → 友好文案）、`postJson` / `getJson`（fetchImpl 可注入，mock 测试）、
  `WORKFLOW_STEPS` / `inferWorkflowStage` / `stageSummary`（流程步骤定义、阶段推断与内联摘要，纯函数）、
  `agingBadge`（DEV-216：由只读字段 stale/overdue 派生内联徽章，纯函数）
- 派生只读字段（`src/ledger.js` `deriveTaskAging`，DEV-216）：任务块 `stale`（最近更新距今 ≥3 天）、
  `overdue`（认领/最近更新距今 ≥7 天）；取不到时间戳（字段缺失或日期非法）→ `null`，不编造；
  字段抽取 comment-aware（`<!-- ... -->` 注释区间跳过，注释内旧示例不污染派生指标）
- 测试：`node --test test/ledger.test.js test/client-chunk.test.js`（无需 GUI）
- 开发中改动同步到已安装副本：`./scripts/sync-profile.sh`；刷新/重启宿主后生效
- 技能源：`dsh-awf-dashboard/skills/`（唯一开发路径，见「技能源」一节，DEV-218）

## 约束

- 不读取与账本无关的文件；`/awf/ledger` 仅接受含 `agent-workflow/project.yaml` 的绝对项目目录
- 写接口（init / task:start / delete）只做服务端白名单路径内的文件操作，**不执行任何外部命令**；删除回退严格走「dry-run 清单 → 弹框二次确认 → execute」
- 所有路由都与平台一致走宿主 Connection 认证围栏（同 /api 网关准入），未授权请求返回 403

## 变更记录

- **1.9.14**：当前任务/待办长列表隐藏滚动条外观（保留 `overflowY:auto` 滚动能力），item 恢复整宽并与分区标题对齐。
- **1.9.15**：待办类型切换器选中态调淡——选中底改用 `C.hover`（宿主 `interactive-bg-hover`，暗色 0.08 白），去掉 accent 描边，数量徽章 22%→16%、字重 700→600。
- **1.9.16**：会话头「工作流」按钮选中态调淡（`rgba(255,255,255,0.30)`→`0.10`，hover 0.34→0.16），对齐左侧 Logcat 按钮；回退 1.9.15 对 `TypeToggle` 的改动。
- **1.9.13**：去掉滚动框的固定 `paddingRight:6` 与 `scrollbar-gutter:stable`——没有滚动条时当前任务/待办 item 保持整宽不再被缩窄；滚动条出现时由滚动条自身占宽，两列表同宽对齐。
- **1.9.12**：对齐「当前任务」与「待办」两条竖向滚动条——两个滚动容器统一 `width:100%` + `border-box` + 相同 `paddingRight` + `scrollbar-gutter: stable`，消除当前任务框因 `width:100%` 叠加 padding 向右溢出造成的滚动条错位；新增滚动条对齐回归用例，单测 70/70。
- **1.9.10（DEBUG-008）**：修「越用越卡」。① 会话头「工作流」按钮高亮检测从「每实例一套 body MutationObserver + 500ms interval（各自一次性布局读取）」改为模块级共享 watcher（1 套，订阅者归零即停）；② 服务端 `fs.watch` 广播由逐文件改为 250ms 合并（一次 `awf status` 从 317 条事件 → 1 条），写入/变更同时失效读缓存；③ `/awf/ledger` 增加 1s TTL 读缓存（≤64 项，`?freshness=1` 绕过）；④ 客户端 SSE 驱动的刷新再合并 200ms。新增回归用例 2 个，单测 68/68。
- **1.9.11（DEBUG-008 续）**：`ledgerOf` 增量缓存——文件文本与 done 解析结果按「绝对路径 + `mtimeMs:size`」缓存，未变文件只 `stat` 不重读不重解析；新增 `clearLedgerCaches()`。对本仓库实测首次 45.7ms → 缓存命中 2.26ms。单测 69/69。

- **1.9.9**：看板分区标题图标重设计——当前任务 / 待办 / 最近完成不再共用同一条渐变竖条，改为三套语义色图标牌（品牌蓝·圆形播放键 / 琥珀·勾选框清单 / 成功绿·对勾圆环），计数 chip 跟随分区色调；图标为 14px 内联 SVG（`SectionIcon`）。

- **1.9.8（DEV-246）**：图标改回使用 DSH 官方图标组件。核对 0.3 的 sprite 规则（id = `dsw-icon-<glyph>-<weight>`，`ICON_SYMBOLS` 为全部 glyph × weight 生成），`dsw-icon-checklist-outline-regular` 并未删除，是我上一版判断有误。现在 `AwfIcon` 优先渲染 `@deepseek-ai/dsh-client-ui-primitives/client` 的 `IconChecklistOutlineRegular`（跟随宿主主题替换），仅在模块缺失/旧宿主时回退内联 SVG。

- **1.9.7（DEV-245 续）**：补齐插件显示元数据。新增 `icon.svg`（36 viewBox 勾选清单，插件页/插件卡使用）、`locale/en.json` 与 `locale/zh.json`（`meta.title` / `meta.description`），并在清单声明 `icon`、导出 `./icon` 与 `./locale/*.json`；`scripts/sync-profile.sh` 同步 `icon.svg` 与 `locale/`。此前插件包没有任何图标资源，插件页只能落到默认图形。

- **1.9.6（DEV-245）**：修复页签/按钮图标缺失。DSH 0.3 把宿主图标符号 `dsw-icon-checklist-outline-regular` 改名为 `checklist-outline`，插件仍用旧 `<use>` 引用 → SVG 空白、显示「没有 icon」。改为**内联 SVG**（`AwfIcon`，四段 checklist 路径），同时用于 better-sidebar 页签 `descriptor.icon` 与会话头「工作流」按钮，不再依赖宿主 sprite 命名。

- **1.9.5（DEBUG-007）**：适配 DSH 0.3.0-rc.1。DSH 升级后插件整包被 `incompatible-version` 拒绝（peer 声明为 `^0.2.1-rc.1`）→ 新增 `engines.dsh: ">=0.2.1-rc.1 <0.4.0-0"` 并把两个 DSH 客户端 peer 放宽到同一区间；同时移除 0.2.2-rc.2 起已删除的 `ctx.connection.requestRejection`（WebServer 路由现默认 `auth: 'required'`，准入由宿主完成，见 upgrade-guide/v0.2.2-rc.2/connection-page-peer）。profile 内 `pnpm add file:` 重装后路由全部 200、右栏新标签页菜单可见 Agent Workflow。

- **1.9.4（DEBUG-006）**：修复「长时间运行后打开工作流看板，会话卡死、关掉恢复」。根因：旧实现每个面板各开一条 `/awf/events` SSE，better-sidebar `keepMounted` 又让每个会话的面板常驻不退订；浏览器单域 HTTP/1.1 只有 6 条连接，SSE 累积到上限后会话打开的所有请求永久排队（实测 6 条 SSE 时普通 `fetch('/')` 8s 不返回）。修复：账本事件 SSE 改为**模块级全局单例**（`subscribeLedgerEvents` 共享一条连接，引用计数归零才关闭），与 1.9.3 的可见性门控叠加，无论开多少面板最多 1 条 SSE。

- **1.9.3（DEBUG-005）**：性能优化——打开侧边栏工作流后「会话打开变慢」。根因：`/awf/ledger` 热路径用 `spawnSync` **同步**跑 `git status --porcelain`（大仓库冷缓存实测 1.63s、热缓存 70ms，超时上限 5s），阻塞宿主 Node 事件循环，期间所有请求（含会话打开的 API 往返）排队；同时面板每 **5s** 轮询一次（与文档写的 15s 不符），better-sidebar 的 `keepMounted` 让切走的面板仍在后台轮询并各持一条 SSE。修复：git 信号改 `execFile` **异步** + 30s 进程内缓存 + 单飞；ledger 默认不再计算回填置信度（改为 `?freshness=1` 按需，面板 UI 已不展示）；轮询对齐 15s（SSE 为驱动主通道）；面板不可见（切走页签 / 收起侧栏 / 窗口后台）时暂停轮询与 SSE，重新可见时补一次刷新；字体监听去掉 `subtree/childList`（不再每次 DOM 变更触发 `getComputedStyle`）；会话头按钮观察器去掉 `childList`，减少流式输出期间的强制布局。实测（同进程同仓库）：事件循环最大滞后 44–118ms → 7–12ms；大仓库单次 ledger 68–138ms → 2–20ms。

- **1.8.2（DEBUG-004）**：修复看板误报「工作流可升级」（DSH 右侧版本条对全部已登记项目显示 outdated，例如 uxrsample `v1.1.6 → 1.8.1`）。根因两条叠加：①DEV-235 技能落点从 `~/.dsh/skills` 迁到 `~/.agents/skills` 后，插件 `skillEntityDirs()` 仍只读旧路径 → 技能实体骨架版读不到；②kit 回退路径错层（读 `<kit>/templates/FRAMEWORK_VERSION`，真实在 `<kit>/agent-workflow/templates/`）。两者使 `latestFramework` 恒为 null，判定链下滑到「项目发布版 vs 插件版本」的错误比较 → 全量误报。修复：技能实体改多候选探测（`$AGENTS_HOME/skills` 主入口 → 旧 `$DSH_HOME/skills` → kit 内置实体），kit 骨架版/AWF 脚本候选补 `agent-workflow/` 层与 kit 内置实体；新增判定守卫——项目骨架版可读而 kit 侧不可读时判 `unknown`（不可判），不再下滑误报。单测 60/60（新增 2 组），真实数据 10 个项目全部恢复 `latest`。

- **1.7.1（DEV-218）**：`dsh-awf-dashboard/skills/` 升格为**技能唯一源**（唯一开发路径）——仓库根 `skills/`、`bin/`、`templates/`、`SKILL.md` 副本全部移除；copy 脚本/测试/manifest 退役；`install.sh`、`test/`、AGENTS 模板、project.yaml 引用改指插件路径；`dispatch/` 改名 `.dispatch/`（派发任务记录，默认忽略）并同步派发技能逻辑。

- **1.7.0（DEV-217）**：内嵌技能副本**平铺布局** + 源收敛 + 版本契约（清理版号）
  - 布局：`skills/` 下框架技能 `agent-workflow-scaffold/` 与各流程技能**同级平铺**（取消 `skills/` 嵌套，侧边栏同级展示）；
  - 源收敛：copy 脚本默认源 = **kit 仓库白名单**（SKILL.md / skills/* / templates/* / test/* + bin/awf），
    不再依赖本机技能实体状态；`.agent-teams/` 等运行目录不再可能被误内嵌；manifest 不写死本机绝对路径；
  - 版本契约：插件/分发版本 = `package.json`（唯一信号）；骨架版本 = `templates/FRAMEWORK_VERSION`（模板内）；
    技能实体根 `VERSION` / 根 `FRAMEWORK_VERSION` 退役（install.sh 不再写、读点改模板）；
  - `--check` 增加版本契约漂移（manifest.source.version / frameworkVersion）与逐文件 sha256 校验。

- **1.6.0（DEV-216）**：
  > 注：本条的 `copy-workflow-assets.mjs` 副本机制与 `copy-assets.test.js` 已于 1.7.1（DEV-218）退役（技能源迁入插件 `skills/`）；以下为历史记录。
内嵌技能/awf CLI 副本（单源双形态，装插件即装工作流）+ 当前任务停滞/逾期派生指标
  - 单源双形态分发：新增 `scripts/copy-workflow-assets.mjs`（`--list` 零写入列产物 / `--copy` 幂等生成 /
    `--check` 漂移校验，退出码 1 即不一致），把技能库实体 `~/.dsh/skills/agent-workflow-scaffold`
    （含 SKILL.md / skills/* / templates/* / test/*）打进 `skills/agent-workflow-scaffold/`，并把 kit 仓库
    `bin/awf`（t1 落地的最新 CLI）覆盖进副本的 `bin/awf`——解析规则不再双份漂移，bin/awf 更新后重跑
    `--copy` 即刷新；产物清单写 `skills/manifest.json`（源路径 / 技能与骨架版本 / bin/awf sha256 / 子命令 /
    每文件 sha256）。`package.json` `files` 加入 `"skills"`、README 新增「内嵌技能/CLI 副本」一节；
    `scripts/sync-profile.sh` 同步 `skills/` 到已安装副本。
  - 停滞/逾期派生指标：`src/ledger.js` 新增 `deriveTaskAging` 纯函数——`stale`=「最近更新」（Last Updated
    兼容）距参照日 ≥3 天、`overdue`=「认领日期」（认领时间/Claimed）存在时以其计、否则以「最近更新」计，
    距参照日 ≥7 天；取不到时间戳（字段缺失或伪日期）→ `null`，不编造；ledgerOf 为每个当前任务块挂
    `stale`/`overdue` 只读字段。`lib/client.js` `TaskCard` 徽章行内联小徽章（`agingBadge` 纯函数：逾期优先
    于停滞；`awf-aging awf-aging-stale|awf-aging-overdue` 类名契约；纯静态单行、固定 16px 行高、无动画、
    不改变任务行布局）。
  - 修复轮（t7 复核项）：`deriveTaskAging` 字段抽取改为 **comment-aware**——块内 `<!-- ... -->` 区间跳过
    （含未闭合 `<!--` 延伸语义，与 parseBlocks/parseCheckItems 一致），注释内旧示例/认领日期不再污染
    派生指标；`blockFieldsCommentAware` 仅为本函数私有，`parseBlockFieldMap`/`updateTaskFields` 既有语义
    不动（有回归测试锁定）。`manifest.files` 为每个文件记录 **sha256**，`--check` 逐文件内容哈希比对
    （任一非 CLI 文件内容漂移 → 退出码 1；CLI 副本仍单独以 kit 源比对）；新增 `test/copy-assets.test.js`
    内容漂移断言（改 SKILL.md → --check 退出 1 并报 DRIFT 路径，重跑 --copy 恢复退出 0）。
  - 新增测试：`deriveTaskAging` 纯函数单测（3/7 天边界、认领基准、无时间戳/伪日期 → null、Last Updated
    英文键、正文引用锚定排除、注释区间排除）+ `ledgerOf` 端到端派生断言 + `renderLedgerBody` 渲染结构断言
    （徽章数量/类名/文案/无动画类/单行内一枚）+ `copy-assets.test.js` 内容漂移检测；`cd dsh-plugin && node --test` 全绿。
  - 版本 1.5.0 → 1.6.0；`node scripts/copy-workflow-assets.mjs --copy` 生成内嵌副本后装插件即含工作流。

- **0.3.5（DEV-179）**：当前任务行内联显示流程阶段 + 流程渲染重做（参考 AgentTeams 布局）；**0.3.6（DEV-182）**：移除流程阶段行——阶段由 status 静态映射、非真实流程数据，看板不再呈现（等真实流程数据接入后再恢复）
  - 背景：用户反馈 ①「当前任务要点击进度详情才能看到当前到哪个流程了」——阶段信息不在行内；②「流程画得太难看，参考 agent-team 的布局优化」——旧大步骤条（横向节点轨道 + 呼吸圆点/流动连线）观感差。
  - 现状核对：`WorkflowSteps` 大步骤条组件为死代码（全仓库未被调用），当前任务行（TaskCard）确实不渲染任何阶段。
  - 实现（仅前端 `lib/client.js` + 单测 + 版本号）：
    - TaskCard 行内新增固定单行「流程阶段」：阶段徽章（`流程 · <当前阶段> · <位置>/<总步数>`，如「流程 · 验证 · 4/6」）+ 迷你分段进度（完成段=状态色浅底、当前段=状态色实底+静态光圈、未到段=灰）；blocked 徽章标注「⏸ 暂停」。一瞥即知，无需点击详情。**（0.3.6 移除：status 静态映射非真实流程数据）**
    - 删除死代码大步骤条及其呼吸/流动动画 CSS（awf-breathe/awf-flow/awf-live-dot 等），阶段渲染为纯静态强调（无动画、box-shadow 光圈不影响布局），尊重 `prefers-reduced-motion`；状态色随账本状态语义（verify=绿 / review=琥珀 / active=品牌蓝 / blocked=琥珀暂停）。
    - 新增 `stageSummary` 纯函数（导出，供单测）：由 `inferWorkflowStage` 派生「流程 · 阶段 · 位置/总步数」摘要；`WORKFLOW_STEPS`/`inferWorkflowStage` 契约不变。
    - 回归不破坏：整行点击仍打开源文件详情；行高固定（阶段行为固定单行），无 hover 位移/布局跳动（DEV-026 约束）；`awf-*` 类名契约（`awf-stage`/`awf-stage-chip`/`awf-stage-segs`/`awf-stage-seg`）供断言。
  - 新增 `test/client-chunk.test.js`（ModuleLoader 桩加载 client.js，覆盖 inferWorkflowStage 各类型/状态映射与 stageSummary 摘要文本）；`node --test` 40/40 全绿。
  - 版本 0.3.4 → 0.3.5；宿主副本经 `./scripts/sync-profile.sh` 同步，重启 DSH 后生效。

- **0.3.4（DEV-178）**：版本锚点读取适配 `version_file`（kit v1.1.7 锚点迁移后不再硬编码根 VERSION）
  - 背景：kit v1.1.7（DEV-174）把版本锚点迁移为「读 project.yaml 的 `version_file`，默认根 VERSION；kit 自身 = `agent-workflow/VERSION`」。插件此前在两处硬编码根 `VERSION`（`readProjectRelease` 读项目、`kitVersions` 读 kit），锚点迁移后 kit 根 VERSION 已删——kit 最新发布版读成 null、kit 面板只显示框架代次、登记时 `scaffold_version` 无法补齐。
  - 修复：`src/ledger.js` `projectMetaFromYaml` 支持 `version_file` 键，新增 `projectVersionFile(projectPath, meta)`（与 `bin/awf project_version_file` 同口径，相对项目根解析，未配置默认根 VERSION），`readProjectRelease` 改走该解析；`lib/index.js` `kitVersions` 的 kit 最新发布版改读 `readProjectRelease(kit.path)`（自动跟随 kit 自身 version_file），与 `awf upgrade` 源版本读取（KVF）同口径。
  - 新增 2 组单测（已配置 version_file → 读其指向文件、未配置 → 默认根 VERSION），另覆盖读不到返回 null；`cd dsh-plugin && node --test` 全绿。
  - 宿主副本同步：新增 `./scripts/sync-profile.sh`（README 原引用的脚本此前并不存在），一键复制 lib/src/package.json 等到 profile 已安装副本；重启 DSH 后看板版本徽标恢复显示具体发布版（v1.1.7）。

- **0.3.3（DEBUG-002）**：最近完成同日排序修正（最新完成任务排第一）
  - 解析层（`src/ledger.js` `ledgerOf`）：recent 排序由「仅完成日期倒序」改为「**日期倒序 + 任务 ID 数值倒序**」（DEV-134 → 134）。
  - 背景：目录式账本（DEV-127）同日记录按 readdir **字母序**收集，仅有日期键时退化为字母序——kit 同日批次 DEV-115…122 排前、最新完成的 DEV-129…134 被 `slice(0,8)` 切掉，面板「最近完成」看起来全是旧任务；legacy 表格行顶部插入（最新在最小行号），解析层行号序与之相反，同日组内顺序反转。
  - 顺序发号的任务系统里 ID 数值递增 ≈ 完成先后，作为同日稳定次键（跨类型同日保留 dev→debug→docs 收集序）；`recent` 输出结构与数量不变，前端无需改动。
  - 新增 2 组单测（目录式同日 ID 倒序、legacy 同日 ID 倒序）；真实数据三项目验证（kit DEV-134 打头、uxrsample DEV-074 打头、rokid_system_components DEV-029 打头）；`cd dsh-plugin && node --test` 35/35 全绿

- **0.3.2（DEV-133）**：版本徽章显示具体发布版（v1.0.0）+ 版本判定/锚点修正 + 拷贝按钮与徽章对比度加强
  - 版本显示：项目卡版本徽章优先读「项目根 VERSION 文件」（对外发布版，如 v1.0.0），不再只显示 awf 框架代次整数（v1）；缺 VERSION 文件回退 v{代次}（旧行为兼容）
  - 版本判定：`versionStatus` 优先按「项目根 VERSION vs kit VERSION」semver 比对（与显示一致），无 VERSION 回退 AWF 代次、再回退 scaffold_version；`awf upgrade` 新增版本锚点——把 kit 的 VERSION 文件同步到目标项目根（无 VERSION 或落后时更新）
  - UI 加强：`awf-icon-btn`（项目卡/弹框拷贝按钮）24px、1.5px 边框、图标 C.sub、hover 提亮（边框+文字）、ok 态更实；版本徽章 latest 文字 C.dim→C.sub + 边框透明度 55%→72%，不再发虚
  - 测试 33/33 全绿

- **0.3.1（DEV-132）**：点击任务图标改读「该任务单文件详情」，不再打开整桶 README 索引
  - `GET /awf/source` 新增可选 `id` 查询参数：目录式账本下带 id 读 `tasks/<type>/<桶>/<ID>.md`（仅该任务内容，预览/编辑/拷贝路径均指向单文件），不带 id 仍返回桶 README 检索索引（查看整桶视图保留）
  - 前端「最近完成 / 当前任务 / 待办」行点击源文件时自动携带任务 id（`fetchSource`/`openSource` 透传）；id 非法返回 400 bad-id，目录式 404 文案带 `tasks/<type>/<桶>/<ID>` 路径提示
  - 旧形态（大文件）项目不受影响（id 忽略，语义保持）；测试 33/33 全绿（新增 2 个 DEV-132 用例）
  - 读修复保持只读：目录式 writeSource 仍拒绝直写（编辑保存由账本状态机/awf 负责）

- **0.3.0（DEV-127）**：看板账本目录式适配（tasks/<type>/{todo,current,done}/<ID>.md + README 检索索引）
  - 读路径 `ledgerOf` 目录式优先：current 桶任务文件 → 逐个块；todo 桶文件 → 验收 checkbox 进度 + ID/优先级/标题/登记日期；done 桶文件 → 块式归档（`parseDoneRows` 归档白名单加入 `done`——目录式归档任务文件的状态字段）；status.md 新鲜度按目录文件集 mtime 比较；旧形态大文件（todo.md/current.md/done.md）兼容回退，过渡期不坏
  - 写路径目录式：`startTask` 认领= todo/<ID>.md 状态改 active 后移入 current/；`returnTaskToTodo` 反向移回；`todoEdit` add/update/delete = 建/改/删任务文件；`deleteTask` 删除 = 移除 current/<ID>.md，撤销记录写 done/<ID>.md（任务文件形态）；`taskEdit` 编辑 current/<ID>.md
  - `readSource` 目录式返回桶的 README 检索索引；`writeSource` 目录式拒绝直写（索引由 `awf status` 生成，防手改）
  - `initSkeleton` 生成目录式三桶 README 骨架（与 awf render_ledger_readmes 头部一致）；status.md 数据来源文案更新
  - 测试 31/31 全绿（新增 5 个 DEV-127 目录式用例：ledgerOf / startTask / todoEdit / readSource / skeletonFiles）

- **0.2.5（DEBUG-001）**：修复 md 表格渲染重叠（长摘要列溢出覆盖相邻列）
  - 渲染层（`lib/client.js` `mdToHtml`）：表格 td 此前仅第 3 列（任务描述）允许换行，其余列一律 `white-space:nowrap`——`实现方案摘要` 列的超长文本（无空格长串：包路径 / commit hash / JSON 片段）在 `table-layout:fixed` 下不换行直接绘出单元格边界，横向覆盖 `完成日期`/`状态` 列、纵向压贴下一行（6 列归档表复现）
  - 修复：全部 td 统一 `word-break:break-word;overflow-wrap:anywhere`（去除 nowrap）；colgroup 列宽按比例归一化合计 100%（旧值 18+12+52+18+16+16=132% 溢出）；4 列 docs 型表格宽度不变（回归）
  - 验证：抽取 mdToHtml 对真实 6 列归档表合成渲染断言通过 + 单测回归 26/26 全绿

- **0.3.6+（DEV-183/DEV-212）**：初始化与升级流程一致——`/awf/init/agent` 改为**注入主会话**（不再用受管理子代理）；引导卡加「git 忽略工作流」toggle（对应 awf init --gitignore / awf gitignore）；`awf-dispatch` 仅限制**单项目 [awf] 会话 ≤3**（不设全局上限），3 个全忙时由独立监听子进程等待任一空闲后继续派发
- **0.2.4（DEV-103 等）**：看板初始化 agent 化 + 引导卡提亮
  - 初始化改走 agent 完整配置（`lib/index.js` 新增 `POST /awf/init/agent`）：受管理子代理读项目上下文（README/技术栈/结构）→ 生成完整骨架（project.yaml + AGENTS.md 区块 + workflows/templates/bin/awf + 标准 4 列账本骨架 + 初始真实任务）→ awf check/status 验证 → 回执；替代仅空模板的最小骨架
  - `buildActPrompt` 新增 init 动作分支（`INIT_AGENT_GUIDE`），`AGENT_ACTIONS` 白名单加入 init
  - 引导卡：busy 态「初始化中…」标题 + 旋转动画 + 说明已派发 agent；按钮「初始化工作流（agent 配置）」；失败显示原因
  - 引导卡说明文字提亮（EmptyState desc dim→sub），与待办/最近完成/底部提示一致
  - 单测 26/26 全绿；check_workflow 全绿

- **0.2.3（DEV-102）**：最近完成适配块式归档 + recent 全局倒序
  - 块式归档解析（`src/ledger.js` `parseDoneRows`）：新增 `## [ID] Title` 任务块形态——仅当块内 `状态` 为「完成」或「取消」计为已归档记录（active/blocked/verify/review/pending/done/archived 不算）；日期优先级 `归档日期` > `完成日期` > `最近更新`/`Last Updated`（取值的 YYYY-MM-DD 部分）；HTML 注释（`<!-- … -->`）内示例块不解析
  - 合并去重：行式 + 块式按 ID 去重、**块式优先**（近期仅以块形式归档的完成/取消项目不再从最近完成区消失）
  - recent 聚合修复（DEV-101 遗留）：全部类型（dev/debug/docs）行式+块式记录**合并后全局按完成日期倒序**再取前 8——旧逻辑 dev→debug→docs 各取 8 再拼接 slice(0,8)，dev 行多时独占全部槽位、debug/docs 更新鲜记录被截掉；`recent` 输出结构与数量不变，前端无需改动
  - 新增单测（块式完成/取消/缺日期/非归档状态/注释内块/行块去重/混合倒序 + ledgerOf 全局跨类型倒序）；`cd dsh-plugin && node --test` 26/26 全绿

- **0.2.2（DEV-101）**：最近完成区兼容多列归档行 + 倒序修正
  - 解析层（`src/ledger.js` `parseDoneRows`）：兼容 4/5/6 列归档表格行（dev/debug 6 列 `| ID | P | 标题 | 摘要 | 完成日期 | 链接 |`、docs 5 列），desc = 第 3 列，完成日期 = 行内第一个 YYYY-MM-DD（链接列含日期不抢前）；无日期行跳过
  - 排序：完成日期倒序优先，**同日按归档先后倒序**（done.md 文件靠后的行 = 越晚归档 = 排最前），面板最近完成与 status.md 摘要一致
  - `_row` 仅作排序键，返回前剔除，对外契约仍是 `{id, prio, desc, date}`
  - 新增 parseDoneRows 单测（混合 4/5/6 列、倒序、截断、无日期跳过）；`cd dsh-plugin && node --test` 18/18 全绿

- **0.2.1（DEV-100）**：待办区兼容 5 列任务表格 + 显式任务数量
  - 解析层（`src/ledger.js` `parseTodoRows`）：同时接受 4 列 `| ID | prio | desc | date |`（回归，结果与旧版一致）与 5 列 `| ID | prio | title | deps | date |`；5 列行 `desc = title`，deps 非空时并入 desc（`title（依赖 deps）`），「开始任务」生成的块与列表展示均可见依赖；表头/分隔/畸形行（ID 不合法、日期非 YYYY-MM-DD）依旧不产生任务行
  - 展示层（`lib/client.js` 待办区块）：每个类型 tab（开发/调试/文档）显示该类型未开始任务数量徽章（只取自 `ledger.todoRows` 过滤计数，0 也显示）；标题「未开始任务 · 类型」不重复数量（tab 徽章一处）；某类型数量为 0 时区块仍渲染（空态文案「该类型暂无未开始任务」）；后端契约 `ledger.todoRows` 不变
  - 新增 `test/ledger.test.js` 单测（`cd dsh-plugin && node --test`）
