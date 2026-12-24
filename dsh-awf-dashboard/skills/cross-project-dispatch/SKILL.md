---
name: cross-project-dispatch
description: agent-workflow 跨 agent 派发技能：轻量直发 awf-peer（OpenCode/DSH/Codex 已有会话 list/send/wait/read）+ 跨项目票据派发 awf-dispatch（G1-G4→回执→核验→归档）。
whenToUse: 用户要求把任务交给另一个项目、跨仓库协作、目标仓库≠当前工作区、或直接向已有 OpenCode/DSH/Codex 会话派发任务（awf-peer）/需 awf-dispatch 回执管理时——自动加载本技能。
lifecycle: active
owner: agent-workflow-kit
introduced: 2026-11-04
last_reviewed: 2026-12-06
review_after: 2027-01-06
successor: null
retirement_reason: null
metrics: trigger_rate, gate_pass_rate, receipt_rate, delivery_failure_rate, user_reminders
---

# agent-workflow · 跨项目派发（技能）

**适用**：把任务交给另一个项目 / 跨仓库协作 / 目标仓库 ≠ 当前工作区 / 需要 `awf-dispatch` 派发与回执管理。

**原则**：默认异步派发、必有回执、核验落地再归档。

**路径约定**：文中 `tasks/`、`memory/`、`skills/`、`project.yaml` 均指目标项目 `agent-workflow/` 下的相对路径。

## 轻量直发：awf-peer（v0，优先用）

目标已经定位到具体客户端会话（常驻 worker / 已有 OpenCode、DSH、Codex 会话）时，**直接派发，不写票据、不走 G1–G4、不写回执**；一条命令发出去，按需再取结果。

```sh
PEER="${AGENTS_HOME:-$HOME/.agents}/skills/cross-project-dispatch/scripts/awf-peer"

# 1) 列当前项目的会话（跨三个客户端，含运行状态）
"$PEER" list --project .
# 2) 直接向已有会话派发（默认异步，返回 task_id）
"$PEER" send opencode:ses_xxx "修复 xxx 并补测试"
# 2b) 按 Worker 自动选会话（匹配会话标题/session id，按客户端优先级；默认异步）
"$PEER" send --worker codex-pet "review 一下最近的修改" --project .
# 3) 等结果（或 send 时加 --wait）
"$PEER" wait p-20261224-xxxxxx --timeout 600
# 4) 读取会话最近消息 / 查看派发任务
"$PEER" read dsh:session-xxx --last 5
"$PEER" status p-20261224-xxxxxx
```

- 目标格式：`opencode:<session id>` / `dsh:<session id>` / `codex:<thread id>`
- Worker 路由优先级（`send --worker <name>`，可用 `AWF_PEER_CALLER` 指定来源、`AWF_PEER_PRIORITY` 覆盖顺序）：
  - OpenCode 发起：OpenCode → DSH → Codex
  - DSH 发起：DSH → OpenCode → Codex
  - 其他来源/无法判断：DSH → OpenCode → Codex
  - Codex 永远最低；按 `--project` 过滤，优先空闲会话，跳过 OpenCode 当前会话自身；同一 Worker 多客户端只选一个执行
- 适配器：
  - OpenCode：`opencode run --session` + `opencode api`（`/api/session/active`、消息接口）
  - DSH：GUI Web RPC（自动发现 lsof 端口 + 凭证自签 cookie；`session/list`、`session/page`、`session/prompt`）
  - Codex：`codex exec resume` + `~/.codex/sessions` 读取；结果通过 `-o` 文件取回
- 任务状态与日志在 `~/.agents/.awf-peer/`（`AWF_PEER_HOME` 可覆盖）；`send` 默认异步，`--wait` 同步；退出码：0 成功 / 1 失败 / 2 超时
- 不在会话列表里猜会话：显式 target，或用 `--worker <name>` 按会话标题匹配 + 客户端优先级选一个空闲会话；同一 task_id 续查用 `wait`/`status`

> 旧的跨项目票据流程（`awf-dispatch` + G1–G4 + 回执/账本）保留在下方，用于需要目标仓库工作流门禁、账本落账、跨仓库核验的场景。

## 随技能提供的工具

本技能自带 `scripts/awf-dispatch`（跨项目票据派发）与 `scripts/awf-peer`（轻量跨客户端会话直发），均为 Python 3 标准库，不依赖脚手架技能。下文 `awf-dispatch` 均指本技能目录下的脚本；已安装时可调用 `${AGENTS_HOME:-$HOME/.agents}/skills/cross-project-dispatch/scripts/awf-dispatch`。不提供脚手架下的旧派发入口。`DSH_HOME` 只用于 DSH 运行时状态，不用于定位技能文件。

## 四道前置门（G1–G4，缺一不可）

| 门 | 检查内容 | 不满足时 |
|---|---|---|
| G1 工作流 | 目标有 `AGENTS.md`、`agent-workflow/project.yaml`、`check_workflow.sh` | 先 `awf init`（需用户确认）；绝不向无流程仓库派发。仅「status.md 已过期」这类瞬态问题可 warning 放行 |
| G2 工作区 | 目标路径已登记为当前运行环境的本地项目（Codex `list_projects` 或 DSH 工作区列表 / `workspace.json`） | Codex 无精确项目匹配时回退 DSH；DSH 未登记则 GUI 添加、`--add-workspace` 或 handoff |
| G3 可写 | 目标无已跟踪改动、无其他 active 任务 | `--allow-dirty=tasks` 只豁免账本自我生成物（status / README / log）。active 冲突三选一：等它完 / `--allow-active` / `--new` |
| G4 通道 | Codex 可创建本地项目线程，或 DSH GUI 在线、认证有效、模型可用 | Codex 创建失败先保留原始错误；只有用户明确允许回退时才转 DSH，随后再按需回退 `--headless`（需用户同意）或 `--handoff` |

只读任务可放宽 G3，但仍建议在目标会话里执行，留下可追问的记录。

**G4 认证自愈（2026-12-06 起）**：DSH GUI 端口/authority 经常变化，桌面端 Cookies 库可能只有旧 authority 的行，甚至 0 行。`awf-dispatch` 在找不到当前 authority 的 cookie 时，会从 `~/.dsh/.credentials.yaml` 的 `client-connection/browser-session.payload.secret` 自签当前 authority 的 cookie（仅内存、不落盘、不打印）；RPC 返回 401 时自动重签一次。派发前仍先用 `--dry-run` 确认输出 `G4 通道：ok`；不要手改 Cookies 库，也不要因为旧日志里的 G4 FAIL 直接降级 handoff。

## Codex 原生通道（同一 Codex 本地主机优先）

当前会话运行在 Codex 桌面端时，若票据目标路径能被 `mcp__codex_app__list_projects` 精确匹配为本地 Git 项目，优先用 Codex 原生线程派发。具体参数、线程状态、回执和失败边界见 [references/codex-native.md](references/codex-native.md)。该通道不调用 `awf-dispatch`，也不进入 DSH 会话池。

目标路径没有精确 Codex 项目匹配、当前运行环境没有 Codex App 工具、或用户明确指定 DSH 时，才走下文的 DSH GUI/headless/handoff 路由。若已选 Codex 原生通道但 `create_thread` 失败，必须记录原始错误、禁止静默重试或重复建线程；只有拿到用户允许的 DSH 回退决定后才能切换。不得用项目名模糊匹配、当前 shell 的 `cwd` 或临时目录代替项目登记。

## 派发三规则

### 规则一：默认异步派发

只做「复用或新建目标工作区会话 → 发送任务包 → 记日志」，立即返回会话 ID，主会话不被钉住。
需要本回合结果或落地确认时，调用方**显式加 `--wait`**（配 `--timeout`）。

### 规则二：派发即启动子代理

派发动作的实质就是在目标工作区**启动一个子代理会话**，由目标 agent 独立完成并回执。
**不启用智能体团队承载派发**——没有 captain / dispatcher 成员层。
多目标就多次 `awf-dispatch`（默认异步、互不阻塞），需要结果时各自 `--wait`，或回到会话查看。

### 规则三：票据瘦身 + 分析归 worker

router 只写：**用户意图 / 硬约束 / 验收标准 / 路由裁决**。
不写执行步骤、不做前置侦察——前置分析由目标 worker 在自己会话里用目标仓库 `skills/` 与 `memory/history` 完成，有疑问返回 router 或用户决策。

## 调度方最小操作序列

1. 写票据：`.dispatch/tasks/<项目>-<ID>-<slug>.md`（只含四类信息，见「任务包」节）
2. 判断通道：Codex 桌面端且 `list_projects` 精确匹配目标路径 → 按 [Codex 原生通道](references/codex-native.md) 创建本地线程；否则执行 `awf-dispatch <目标> <票据> --dry-run` 确认 DSH G1–G4。Codex 创建失败时先记录原始错误，不自动重复创建；只有用户授权后才走 DSH 回退。
3. 派发：Codex 原生通道默认异步创建线程；DSH 路由执行 `awf-dispatch <目标> <票据>`，默认异步并返回会话信息
4. 需要落地确认：Codex 调用 `wait_threads`；DSH 加 `--wait --timeout 900`；不等待则保留线程/会话标识并按必报点收回执
5. 收尾：写 `.dispatch/log.md`（记录 `codex-native` 或 DSH 通道）→ 更新本仓库账本 → `--prune` 归档票据 → 本地 commit
6. 有依赖的目标：等上游回执「成功 + commit 已落地」后再派；失败/超时按对应通道的结果决定重试、改派或降级
7. worker 报「阻塞：需用户确认 X」：由你转述用户 → 拿到决策 → 在原 Codex 线程续发，或 DSH 用 `awf-dispatch <目标> <票据> --session <会话ID>` 续发。worker 不在目标会话内提问，决策送达前不擅自行事

## 脚本行为：每项目 [awf] ≤3（空闲复用 / 池<3 新建 / 池满排队等空闲）

`awf-dispatch` 默认异步执行（`--wait` 是显式开关）：

> 本节的 `[awf]` 会话池、DSH 复用、坏会话隔离和 DSH 去重只适用于 DSH 路由；Codex 原生线程按 [references/codex-native.md](references/codex-native.md) 的线程标识和状态管理。

1. 跑 G1–G4，打印前置检查结果
2. **每项目 [awf] 会话硬上限 ≤3（DEV-229 恢复，用户定）**：读取目标项目 cwd 下**全部未归档** `[awf]` 会话（归档台账记录的 id 除外）组成池：
   - 池内有空闲（`running=False` 且未被其他派发占用）→ 取 `updatedAt` 最新**复用并改名**（不新建）
   - 池内都忙且池数 **<3** → **新建扩充**（第 2/3 个，不等待）
   - 池内都忙且池数 **≥3** → **轮询等待任一空闲**（`--queue-timeout` 超时回执），**不新建第 4 个**
   并发安全：全局登记表（`$DSH_HOME/.awf-dispatch/sessions.json`）+ 文件锁，派发前原子占用、发送后冷却释放。`--new` 显式新建在池满 3 时拒绝（`--force` 逃生）
   - **启动确认 + 坏会话兜底（DEV-230）**：发送成功 ≠ 会话真的启动。派发后等待 `--launch-timeout` 秒（默认 15；0=关闭），以 `running=True` 或 `asOfSeq` 推进判定启动；**未启动 → 该会话写入坏会话隔离台账（`<cwd>/.dispatch/quarantine-sessions.json`，TTL 1h）+ 归档 + 自动新建会话重发一次**，仍失败则报错（不静默丢任务）
   - **复用候选健康度**：`agentAvailable=false` 或隔离期内的会话不进复用池、不占新建名额（坏会话不占 ≤3 名额）
   - **派发去重（DEV-231，幂等）**：同票据 + 同目标项目 + 同内容（`text` 的 sha256）在 24h 内只派发一次；命中在途记录 → 报错并给出原会话 ID/时间（确认重派加 `--force`，或先归档旧会话）。记录在 `$DSH_HOME/.awf-dispatch/inflight.json`（跨派发方共享，文件锁原子写），过期自动清理；`--no-dedupe` 关闭；`--session` 显式续跑不参与去重；同票据内容变化（hash 不同）放行（视为更新续派）
3. 发送任务包后立即返回会话 ID；加 `--wait` 才轮询到回合结束并确认落地
4. 把 `sessionId`、标题、模块、会话来源（复用/新建）、状态、目标 HEAD 写入 `.dispatch/log.md`
5. 打印会话信息；后续细节由用户在同一会话继续提

### 会话命名与模块

- **会话生命周期（DEV-229）**：默认复用/≤3 策略——任务完成回执核验后 `--retire-session <ID> --apply` 归档 → `dsh-session-gc quarantine --ids <ID> --apply` 移出会话目录（可恢复）→ 确认后 `dsh-session-gc trash --apply` 永久清空；旧会话归档后池计数下降，给新任务让位。
- 标题固定为 `[awf] [派发者] [任务名]`，复用时动态改名；`--title` 只作任务名喂给该格式（前缀由框架保证），已显式带 `[awf]` 前缀的原样使用（DEV-228）；模块仅用于票据分类展示
- **`--reuse` 时**：复用池 = 同一项目 cwd 下**全部未归档** `[awf]` 前缀会话，不区分派发者/模块/任务名/blank；**归档台账（`.dispatch/archived-sessions.json`）记录的会话 id 不进池**（已归档会话不参加复用与统计）
- **`--reuse`（兼容别名）**：与默认行为一致（空闲复用 / 池<3 新建 / 池满 3 等待）；`--new` 显式新建在池满 3 时拒绝（`--force` 逃生）
- 并发占用：全局登记表记录 `sessionId → {busy/cooldown, owner, until}`（同机所有派发方共享）；派发前锁内原子占用，发送成功后短冷却（10s，等宿主 running 字段更新）后释放；崩溃残留占用按 TTL（600s）自动作废
- 模块来源：`--module <名称>` > 票据可选行 `- 模块：<名称>` > 默认 `通用`
- 旧格式会话（无 `[awf]` 标记，形如 `<项目> · <任务>`）默认不迁移，只有两种情况复用并改名：
  - 该会话消息里含派发任务包标记
  - 显式加 `--allow-legacy-reuse`
- 用户自建的普通会话既无标记也无放行，不会被复用 / 改名 / 注入任务
- 选中的会话正在运行 / 池内全部忙 → 轮询等待任一空闲；`--queue-timeout`（默认 180s）超时才回执等待失败，不静默新建
- **`--session` 硬指定（SESSION-20261108 修复）**：目标忙时只等该会话空闲，**不启动整池监听、绝不改选**发送目标——此前满池时会把追问误投到池内其他空闲会话（实测 `session-23c9a97c` 串台）；显式指定语义必须严格
- 上下文压力 ≥ 0.9 只提示（不切换会话；需要新上下文时先归档旧会话或 `--force --new`）
- **默认即 ≤3 复用策略**；`--allow-over-3` 仅为历史兼容参数（no-op）
- **新建并发互斥**：同一项目的新建决策用文件锁 `.dispatch/.lock-<project>` 串行化；`--reuse` 并发方重读池后若看到刚建出的可复用会话则改复用，不重复新建（锁文件与台账都是派发方本地产物，不入库）

## 命令行参数

| 参数 | 作用 |
|---|---|
| `--wait` | 等待回合结束并确认落地（目标 commit 或账本归档）；**显式开关**，默认不等待 |
| `--timeout N` | 回合等待 + 落地等待总秒数，仅 `--wait` 生效（默认 600） |
| `--no-wait` | 默认行为的兼容别名，与 `--wait` 互斥 |
| `--reuse` | 兼容别名（默认即复用语义：空闲复用 / 池<3 新建 / 池满 3 排队等空闲） |
| `--new` | 显式新建（池未满时新建；**池满 3 拒绝第 4 个**，`--force` 逃生），与 `--reuse` 互斥 |
| `--allow-over-3` | 历史兼容参数（no-op） |
| `--allow-legacy-reuse` | 放行旧格式空闲会话迁移复用并改名 |
| `--module <名称>` | 模块名（标题 `[awf] <项目> · <模块>`） |
| `--session <id>` | 直接向指定会话发送（续跑 / 人工指定），不新建；目标忙时只等该会话，绝不改选池内其它会话 |
| `--queue-timeout N` | 池内会话全部忙时等待任一空闲的上限（默认 180s） |
| `--launch-timeout N` | 发送后确认会话已启动的等待秒数（DEV-230；默认 15；0=关闭） |
| `--no-dedupe` | 关闭派发去重（DEV-231；默认开启：同票据+同项目+同内容 24h 只派一次） |
| `--dry-run` | 只做前置检查，不创建会话 |
| `--headless` | 回退 headless（默认后台启动，`--wait` 才同步） |
| `--handoff` | 只生成交接单，不执行 |
| `--add-workspace` | 目标未登记工作区时自动登记 |
| `--team` | 任务包附加团队拆分建议，目标方自行决定是否拆队 |
| `--force` | 允许同名会话重复派发（重试/同名续派） |
| `--allow-dirty[=tasks]` | 放宽 G3（需明确知道风险）；`=tasks` 只豁免账本自我生成物，业务改动仍拒 |
| `--allow-active` | 目标已有 active 任务时仍派发（明确知道并行风险） |
| `--check-role` | 软校验目标 role 与任务关键词交集：匹配通过 / 不匹配警告 / 无 role 提示，均不硬拒 |
| `--allow-role-mismatch` | 配合 `--check-role`：静默 role 不匹配警告 |
| `--prune` | 清理已完成票据（用完即删；默认 dry-run 只打印计划） |
| `--cleanup` | 存量收敛工具：列出每项目超 3 的空闲 `[awf]` 会话（默认 dry-run 只列表；不再是运行时限流） |
| `--retire-session <id>` | 单次派发收尾：归档退役指定会话（默认 dry-run；`--apply` 经 `workspace/archiveSession` 归档并写台账）。宿主无物理删除接口，归档 ≠ 物理删除 |
| `--permission-state` | 只读查询新建会话继承的权限预设（`permission.defaultPreset`）与当前会话权限，确认 `--new` 派发的权限牌一致 |
| `--forget-archived` | 重置本地归档台账（删除 `.dispatch/archived-sessions.json`；其中会话恢复进入复用池与数量统计） |
| `--apply` | 配合 `--prune`（删除票据）、`--cleanup` 或 `--retire-session`（归档会话）：真正执行（默认只打印计划） |
| `--json` | 机器可读输出（含 `reused` 与 `sessionId`） |
| `--report` | 回执投递模式：把回执文本经通道投递到派发方会话收件箱（见「回执投递通道」） |
| `--to <id>` | 配合 `--report`：派发方会话 ID（投递目标；缺省降级写收件箱文件） |
| `--from <id>` | 配合 `--report`：来源会话 ID（默认取当前会话 env `DSH_SESSION_ID`） |
| `--text "<报告>"` | 配合 `--report`：回执文本（缺省取第一个位置参数或 stdin） |
| `--ticket <ID>` | 配合 `--report`：关联派发单/任务编号 |

手工等价操作：GUI 左侧切到目标工作区 → 打开（或新建）会话 → 粘贴任务包。效果相同，只是没有自动前置检查与日志。

## 任务包（票据）

文件：`.dispatch/tasks/<项目>-<ID>-<slug>.md`，只含四类信息：

```markdown
# <ID> <一句话目标>

- 来源：用户 | 工作流
- 类型：dev | debug | docs
- 模块：<名称>
- 路由裁决：目标=<别名> / 通道=awf-dispatch / 理由=<role 匹配说明>

## 用户意图
任务：<ID> <一句话目标>

## 硬约束
- 目标项目与任务 ID
- 修改范围：<允许改什么>
- 明确不做：<不做什么>
- 提交要求：只允许本地 commit，禁止 push
- 分析归属：前置分析在本会话内用目标仓库 skills/ 与 memory/history 完成，有疑问返回决策

## 验收标准
- [ ] <逐条可勾选，含必须实际执行的验证命令>
- [ ] 回执格式：状态 / 变更文件 / 验证结果 / commit / 阻塞
```

要点：

- 票据不写执行步骤、不做前置侦察
- 任务包不要依赖调度方上下文——目标 agent 是独立会话
- 来源=工作流时允许按需继续转派

## 必报点总表（1–11）

任一触发，目标会话必须**主动回执派发方**。异步派发同样适用。

| # | 必报点 | 内容 |
|---|---|---|
| 1 | 受理任务 | 已受理 + 对任务的理解一句话 + 计划/预计 |
| 2 | 开始执行 | 首个实质动作前：开始实施 X，预计 Y |
| 3 | 里程碑完成 | 里程碑结果 + 下一步 |
| 4 | 状态转换 | active→review / review→active：转换原因 + 结果 + 下一步 |
| 5 | review 不通过 | 问题清单 + 修复计划 + 预计 |
| 6 | 修复开始 / 修复完成待复审 | 修复内容 / 待复审 |
| 7 | 复审通过 / 再次不通过 | 复审结果 + 结论 |
| 8 | 需用户确认 | 「阻塞：需用户确认 X（问题+选项+建议+解除条件）」——不得在目标会话内提问 |
| 9 | 阻塞 / 依赖缺失 / 范围不清 | 阻塞点 + 原因 + 解除条件，保持等待、不得静默 |
| 10 | 完成 | 状态 / 产物 / commit / 验证结果 / review 结论 |
| 11 | 空闲 / 收尾 | 收尾句 + 空闲心跳（见「心跳硬约束」） |

### 回执时机（定死）

- 任一必报点触发后**一回合内**必须回执，不许拖到下一步
- 执行中途长时间无里程碑：**每 5–10 分钟**回执一次中途状态（在做 X / 已完成 Y / 预计 Z / 未卡死声明）
- 等待外部时回执「阻塞等待中」+ 已等时长，不静默

### 心跳硬约束

| 场景 | 频率 |
|---|---|
| 阻塞 / 卡点等待 | ≤5 分钟 发「仍阻塞」心跳 |
| 执行中无里程碑 | 每 5–10 分钟 中途状态 |
| 空闲（无新必报点） | ≥10 分钟 发空闲心跳（空闲 + 仍在线 + 上次动作时间 + 无卡死声明） |

- 静默等待 = 违规：记入任务账本，派发方按「疑似失联」升级（追踪 → 回执 → 上报用户决定重派 / 处分记档）
- 空闲心跳与执行中 5–10 分钟状态错峰，不叠加；阻塞态「仍阻塞」心跳优先，空闲心跳仅兜底
- 空闲心跳可「仅在有活动变化时」发，与最后状态合并防刷屏
- 正常空闲 vs 静默失联的区别 = 空闲心跳是否发出——空闲也要报

### 回执字段（固定，一项不能少）

- 当前状态：哪个必报点 / 任务状态（active / review / blocked…）
- 执行内容：完成的工作、成功与否
- 下一步：将做什么
- 预计：时间 / 是否等待外部
- （如适用）commit / 验证结果 / review 结论

### 违约后果（定死）

- 不按必报点回执 / 超时无中途状态 → 派发方按「疑似失联」处理：追问（`awf-dispatch --session` 发「状态在哪里？按必报点回执」）→ 追问无果登记滞留 → 上报用户决定重派/干预
- 「完成才报、中途全沉默」视为违约，review 时连坐
- 派发方同样受约束：收到回执必须核验 + 转达用户（如适用）+ 归档，不许只轮询不读会话

### 转派链（A→B→C）

- 必报点表对链条上每一跳都适用（C 报 B、B 报 A、汇到源头）
- 转派 ≠ 失联：转派方收到下家回执后必须继续向上游回执（「已转派 C 处理，C 回执 X」）
- 转派后 A 仍对该任务负责（跟进 / 追问 / 兜底）
- 卡点必报：卡点 = 阻塞（依赖缺失 / 外部输入 / 范围不清 / 需确认 / 工具失效 / 冲突待决 / 进程等待）→ 立即按必报点表回执上游：卡点类型 + 原因 + 已尝试 + 解除条件 + 预计
- 需用户决策的卡点逐层上抛，最终统一经 IM 送达用户

## 回执投递通道

worker 的回执**经通道投递派发方，非仅写会话**：

```sh
awf-dispatch --report --to <派发方会话ID> "<回执文本>"
```

- 派发后 prompt 会带「派发方会话」（= 运行 awf-dispatch 时所在会话的 env `DSH_SESSION_ID`）与命令示例
- 回执推送进派发方会话收件箱（inbox）并触发处理，无需轮询
- RPC 不可达 / 未注入时降级写收件箱文件：`.dispatch/reports/inbox/<来源会话ID>.md`
- 投递头（项目名 + 会话名）由 `--report` 渲染，不属于正文

## 回执正文排版规范

禁止整段长文本，必须用 Markdown 结构化。固定骨架（任何必报点通用）：

```markdown
## ✅ 完成任务（<编号> · <任务名>）

- **状态**：done（已归档）
- **执行内容**：改动清单核对 + 框架入库提交成功
- **改动范围**：
  - 框架：README / check_workflow.sh / bin×2 / templates×2
  - 入口：AGENTS.md、VERSION（锚点）
  - 账本：任务块归档
- **commit**：`<hash>`（未 push）
- **验证**：check_workflow.sh 0 FAIL（终态复跑）
- **遗留/风险**：<如有>

任务完成，会话空闲，可续发（来源会话：<会话ID>）
```

其他必报点同骨架，只换标题状态词与符号：⏳ 阻塞进行中 / ⏸ 中途状态 / 受理任务 / 开始执行任务。

## 派发方转达用户回执格式

收到回执并核验后，转达用户按固定格式（三态任选其一）：

| 状态 | 符号 |
|---|---|
| 完成 | ✅ |
| 失败 / 核验不过 | ❌ |
| 阻塞进行中 | ⏳ |

模板字段：

```markdown
## <状态符号> <任务名>（发送者：<回执请求头>）

- **执行内容**：
- **改动范围**：
- **验证**：（含「我独立重跑确认」）
- **问题 / 风险**：
- **我的处理**：已核验 + 已归档 done，无需你操作
```

## 远程办公状态（remote）

需用户确认前先判定本机熄屏状态：`awf-dispatch --screen-state`

- `off` / `locked` = 远程办公状态（remote）：用户不在电脑前，但经 IM 在线随时可决策，**不等于离线**
- 回执须注明「远程办公状态（remote），请派发端经 IM 主动、立即通知用户决策」,**不原地死等**
- 派发方收到该标记 → 立即、主动经 IM 通知用户决策，或置待决队列（账本登记防遗忘）；用户远程决策后转述续发

## 僵尸会话与落地判定

复用旧会话可能遇到「僵尸会话」：回合 16–21ms 即时结束，零 assistant 输出、零工具调用，脚本会一直等到 `--timeout`。两类可靠性判定：

### 无进展快失败（退出码 4）

回合耗时 <5s 且零输出、零工具调用 → 立即返回 4：

```
会话疑似僵尸（回合即时结束且零输出），请用 --new 重派或在 GUI 重开会话
```

`--json` 的 `zombie`、`turnSeconds`、`sessionId` 与日志状态都会标明。
**僵尸判定优先于落地**：不要在僵尸会话上继续空等，先 `--new`（或 GUI 重开）再验证。

### 等落地（回合结束 ≠ 完成）

正常回合结束后每 10s 检查目标仓库，以任务发送前一刻的初始 HEAD 为基线：

- `git rev-parse HEAD` 变化，且 `initial..HEAD` 区间内任一 commit 消息**含本任务 ID** → 落地
- 或账本 `agent-workflow/tasks/<type>/done.md` 出现任务 ID → 归档即落地
- 只有无关 commit → 不算落地

超时返回 3，状态「回合已结束但任务未落地」，不要当成功。

## 退出码与失败处理

| 退出码 | 含义 | 动作 |
|---|---|---|
| 0 | 成功（headless 下仍需按「等落地」验落地） | 核验五项回执 |
| 1 | 未预期异常 | 保留输出原样回执，不静默重试 |
| 2 | 前置门不过 / 派发失败 | 补门（init / add-workspace / 等写者），或改派、降级 handoff |
| 3 | 回合结束但任务未落地（超时） | 会话保留不杀；回 GUI 看进度，加大 `--timeout` 重派（`--force`）/ `--session` 续跑 / 改派 / 降级 |
| 4 | 疑似僵尸会话 | `--new` 重派或 GUI 重开，不要续跑同一会话 |
| 5 | headless 进程非零退出 = 执行失败（非超时） | 按 `.dispatch/headless/*.log` 排查目标侧错误后重派 |

常见错误：

| 错误 | 处理 |
|---|---|
| `workspace-missing` | Codex 先确认 `list_projects` 是否有目标绝对路径；没有则 DSH GUI 添加工作区或 `--add-workspace`；不要用 `cwd` 绕过 |
| `workflow-missing` | 先 `awf init` / 补齐 `agent-workflow/` |
| `writer-held` / `session/conflict` | 目标会话被 GUI 占用或写者冲突；切走/等待后重试 |
| `auth-required` / `connection refused` | Codex 原生通道先检查目标项目匹配和 `create_thread` 结果；保留原始错误并取得用户回退授权后，再重开 DSH GUI URL，或 `--headless` |

## 回退方案

回退由调度方决定并执行，派发链路里不设 dispatcher 成员层。

| 情况 | 回退 | 代价 |
|---|---|---|
| Codex 没有目标本地项目、当前环境无 Codex App 工具，或用户已明确允许原生线程失败后回退 | DSH GUI → `--headless` → `--handoff` | 跨运行时切换；必须在 `.dispatch/log.md` 记录失败原因，不得把 Codex `threadId` 当 DSH `sessionId` |
| GUI 未运行 / 认证失效 | 端口/authority 变化导致的 cookie 失效已由自签兜底；仅当 GUI 进程不在或凭证库不可用时，才 `--headless`（需用户同意） | 后台启动并立即返回输出路径；会话不在 GUI 工作区，用户不能直接续聊 |
| 无法创建会话 | `--handoff` | 只生成交接单，需用户手工在目标会话执行 |
| 目标未登记工作区 | `--add-workspace` 或 GUI 添加 | 否则会话落在 Ungrouped |
| 目标无工作流 | 先 `awf init` 再派发 | 不要跳过 G1 |

## 写者与账本边界

| 角色 | 写什么 |
|---|---|
| 目标 agent | 目标项目的 `tasks/**`、`status.md`、代码、commit |
| 调度方 | 只写自己的 `.dispatch/log.md`、任务文件、归档台账（`.dispatch/archived-sessions.json`）、锁文件（`.dispatch/.lock-<project>`） |

- 不要跨仓库改目标账本
- 账本与 commit 归主线（调度方）；目标项目账本由目标 agent 写，派发者不代写
- 一个任务只有一个 Owner；目标已有 active 任务时不要并行派发同一模块
- 派发生命周期：派发前在派发方账本登记「进行中开发任务」（active：目标 worker / 关联票据 / 派发时间 / 一句话目标 / 验收标准）作**兜底锚点**；回执核验通过后归档 done（补完成日期 / 结果概要 / commit 引用）

## 票据生命周期（用完即删）

- `.dispatch/tasks/*.md` 是一次性票据：派发时写入、目标完成后**删除**，不留存根（避免 `.dispatch/tasks/` 无限堆积）；主目录只留在途票据
- `.dispatch/log.md` 是永久日志，不清理
- 判定 completed：目标仓库提交消息含任务 ID，或目标账本 `agent-workflow/tasks/*/done.md` 已含该 ID；解析不到项目/任务 ID、目标非 git 仓库则判 unknown 并跳过
- 删除时机：目标必报点 10（完成回执）**且派发方核验收讫**后，不等批量全部结束——完成一个删一个（与 `skills/upgrade/SKILL.md` 同一策略）
- 特殊情况：目标门禁不通过（G1-G4 拦截）→ 票据保留至用户决策（补 init / 清理工作区 / 豁免），决策后重派或删除

```sh
"${AGENTS_HOME:-$HOME/.agents}/skills/cross-project-dispatch/scripts/awf-dispatch" --prune           # dry-run：只打印计划
"${AGENTS_HOME:-$HOME/.agents}/skills/cross-project-dispatch/scripts/awf-dispatch" --prune --apply   # 确认后真正删除（用完即删，不留存根）
```

## 满池治理（DEV-214 四件套 / DEV-229 恢复硬上限）

每项目 [awf] 会话硬上限 = **3**（用户定，DEV-229 恢复）：入池=项目下未归档 `[awf]` 会话，先校验忙碌（全局登记表+锁）；池<3 都忙→新建扩充，池满 3 都忙→排队等任一空闲，**不新建第 4 个**。`--cleanup` 仍作存量收敛工具（历史遗留的超 3 空闲会话一次性归档）。

1. **归档台账**：`--cleanup --apply` 归档的会话写入 `.dispatch/archived-sessions.json`（本地、不入库）；组装复用池 / 统计每项目 `[awf]` 会话数时**排除台账记录的会话 id**——已归档会话不再占池、不再触发等待，避免「归档后仍在池里被反复等/复用」
2. **`--new` 受上限约束（DEV-229）**：池满 3 拒绝第 4 个，`--force` 才可突破；`--allow-over-3` 仅为兼容参数（no-op）
3. **并发新建互斥**：同一项目新建决策用文件锁 `.dispatch/.lock-<project>` 串行化；第二个调用方拿到锁后**重读池再决策**——并发方刚建出的可复用会话直接改复用，不重复新建第 N+1 个
4. **`--cleanup`**：列出每项目超 3 的空闲 `[awf]` 会话（保留最近更新 3 个，运行中的超限会话跳过）；`--apply` 逐个经 `workspace/archiveSession` 归档并写入台账

```sh
"${AGENTS_HOME:-$HOME/.agents}/skills/cross-project-dispatch/scripts/awf-dispatch" --cleanup            # dry-run：只列出计划
"${AGENTS_HOME:-$HOME/.agents}/skills/cross-project-dispatch/scripts/awf-dispatch" --cleanup --apply    # 确认后归档超限空闲会话并写台账
"${AGENTS_HOME:-$HOME/.agents}/skills/cross-project-dispatch/scripts/awf-dispatch" --forget-archived    # 误归档/要恢复时重置台账
```

**DEV-215 补充**（满池实测暴露的两处修正）：
- **满池等待以返回会话为准**：`wait_session_ready` 在监听子进程返回任一空闲会话后，发送 / 改名 / 日志一律使用该返回会话（此前作用于局部变量，等待目标 ≠ 发送目标，监听白等）
- **并发记账提示**：同项目活跃 `[awf]` 会话 >1 时，任务包自动注入提示，要求目标按票据任务编号登记账本 / commit——避免多个并行 worker 自排相同 ID 造成账本互相覆盖（UXR-POOL 002/003 曾撞 DEV-091）

## 单次派发会话退役（SESSION-20261108 · 物理删除能力排查）

用户要求「每次 `--new` 新建 → 任务完成核验后**物理删除会话**」，替代复杂复用池。经宿主能力排查（DSH 0.2.2-rc.1：安装包 API 清单 + ACP 实现 + 前端菜单 + 实测），结论：**没有可用的会话物理删除能力**。

> 补证注记（DELETE-SESSION-20261108-1）：asar 中的 `session/delete` / `deleteSession` / `zDeleteSessionRequest` 全部属于第三方 `@agentclientprotocol/sdk`（ACP 协议层），不是 DSH Web RPC；DSH 自己的 ACP server（`dsh-acp`）未实现、也未声明该能力。

- **A. 语义与调用路径**：`session/delete` 是 ACP（Agent Client Protocol）的 **agent 侧**请求，由 ACP client（脚本 / 测试驱动）调用 agent，参数 `{sessionId}`（`zDeleteSessionRequest`），返回空对象；仅在 agent 于 `initialize` 声明 `sessionCapabilities.delete` 时可用。它是 JSON-RPC 会话协议（stdio/WS），**不是 MCP**（MCP 管工具），也不是 DSH dashboard 的 `/api/*` RPC。
- **B. 宿主是否实现**：**否**。`dsh-acp` 的 `initialize` 只声明 `sessionCapabilities: {close, list, resume}`，连接只注册 `session.new/list/resume/close/setConfigOption/prompt/cancel`，**没有 `deleteSession` handler**；其 README 明写 “Persistence supports listing, resuming, and closing sessions…, but deletion, forks, transcript replay, and additional directories are unsupported.”
- **C. 排除理由（不止查 destroy/purge）**：
  1. `session/delete` 字符串全在 `@agentclientprotocol/sdk`（schema / zod / AGENT_METHODS / client `deleteSession()` / 协议测试），DSH 包不引用该 client 方法；DSH Web 端点清单（`typert.host.js`）无任何 delete 端点，实测 `/api/session/delete` 404。
  2. DSH 作为 ACP agent 不实现 / 不声明 delete，客户端方法无处可调。
  3. `dsh-session-query-sqlite` 的 `_deleteSession` 只删 SQLite FTS 搜索索引行（`persisted_docs` / `temp.live_docs`），不是会话数据，也不对外暴露。
  4. `dsh-experimental-inspector` 的 `deleteSession` 是 Chrome DevTools 的 device-bound session（无关）。
  5. `it.each([... "session/delete" ...])` 是 SDK 协议测试（校验无 session header 时拒绝），不是 DSH 行为。
  6. `workspace/archiveSession` = 仅隐藏；`workspace/delete` = 删除工作区登记但**保留文件与会话**；会话右键菜单无删除；会话后端文档自述「不删除会话文件」。**DSH 侧无任何可达的物理删除路径。**
- **最接近替代（已落地命令）**：`--retire-session <会话ID> [--apply]`（仅 `[awf]` 派发会话；非派发用户会话拒绝退役）——归档 + 写本地归档台账，会话退出复用池与 GUI 分组。与物理删除的差异：**不回收磁盘、可经 `workspace/unarchiveSession` 恢复、`~/.dsh/sessions/` 仍保留**；脚本**不硬删任何文件**
- **标准流程（先归档、再删文件）**：
  1. `--new` 派发；必报点 10 完成回执；派发方核验（commit / 账本）
  2. `awf-dispatch --retire-session <ID> --apply`：归档 + 写台账（退出复用池 / GUI 分组）
  3. `dsh-session-gc quarantine --ids <ID> --apply`：会话目录 + `session_projcache` 移入 `~/.dsh/.session-trash/<ts>/`（可恢复）
  4. 确认不再需要：`dsh-session-gc trash --apply` 永久清空回收区；`--prune` 删票据
  宿主将来提供删除 RPC 后可把第 3 步替换为真删除

```sh
awf-dispatch --retire-session <会话ID>            # dry-run：打印退役计划
awf-dispatch --retire-session <会话ID> --apply    # 归档 + 写台账（非物理删除）
```

### 会话文件清理（外部移除，先归档再删）

宿主 DSH 0.2.2-rc.1 没有删除 API，官方文档说明会话文件需**外部移除**。`scripts/dsh-session-gc` 提供安全清理：

- **默认只处理 DSH 已归档会话**（`workspace.json` 的 `archivedSessionIds`）——先归档、再删文件；未归档会话需显式 `--allow-unarchived`。派发收尾用 `--ids <ID>` 精确清理刚归档的会话。
- `list --archived`：只读盘点（大小 / 年龄 / 是否运行 / 归档）。
- `quarantine --archived --apply`：移入 `~/.dsh/.session-trash/<时间戳>/`（**可恢复**），同步移走 `session_projcache`；`trash --apply` 再永久清空回收区。
- `purge --archived --yes`：跳过回收区直接永久删除（高级用法）。
- 拒绝当前会话（`$DSH_SESSION_ID`）与 `session.lock` 被 flock 持有的会话；不写 DSH `workspace.json`（运行中写会被宿主覆盖，残留 id 无害）。

```sh
dsh-session-gc list --archived                 # 只读：已归档会话与占用
dsh-session-gc quarantine --archived           # dry-run：打印计划
dsh-session-gc quarantine --archived --apply   # 移入回收区（可恢复）
dsh-session-gc trash --apply                   # 确认后永久清空回收区
```

**权限牌一致性**：DSH 在创建会话时读取 profile 的 `permission.defaultPreset`，所以 GUI 新建与 `awf-dispatch --new` 新建默认继承同一权限预设；`awf-dispatch --permission-state` 可查默认预设与当前会话权限（只读、不派发、不改设置）。会话创建接口没有权限参数，无法按单次派发单独授权。

## 验收与收尾清单

1. Codex 原生通道用 `wait_threads`，DSH 通道用 `--wait`；回合结束后检查目标 agent 回执是否含五项：状态 / 变更文件 / 验证结果 / commit / 阻塞
2. 在目标仓库独立核对（关键命令不只看目标 agent 自述）：`git log -1`、`git status`、`./agent-workflow/check_workflow.sh`
3. 记录：通道、Codex 的 `threadId/hostId/projectId` 或 DSH 的会话 ID、任务文件、状态、目标 HEAD、时间
4. 用户后续细节优先回到同一线程/会话；只有新目标或新任务才重新派发

## 禁止事项

- 派发方替目标写执行步骤、做前置侦察
- worker 在目标会话直接向用户提问（禁止 ask_user_question 等弹窗）
- 「完成才报」、中途沉默
- 静默等待超过约定心跳
- 跨仓库改目标账本
- 自动 push、改写 git history
- 同模块向已有 active 任务的会话并行派发
- 未验证的判断写成结论（应标「待确认」）

## 状态机与状态取值

- 状态只写：`active` / `blocked` / `review` / `verify` / `handoff`
- 每步更新任务块「状态 / 最近更新 / 下一步」
- 验证命令必须实际执行（compile / test）；不可用时写 `验证阻塞：<原因>` 并置 blocked
- 归档后必须跑通过校验；`status.md` 由 `awf status` 刷新才算完成

## 无技能环境兜底

本技能不可用时，按「调度方最小操作序列」自行推进，参照目标项目 `skills/` 与 `memory/history`。
