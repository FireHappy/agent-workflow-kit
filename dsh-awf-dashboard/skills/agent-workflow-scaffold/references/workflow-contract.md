# agent-workflow 共享生命周期契约

这份契约供 `dev`、`debug`、`docs` 和需要进入任务生命周期的其他流程技能共同引用。

## 任务入口

每个 Agent 在第一次修改文件、执行有副作用的命令或创建外部产物前，先完成一次三档路由判断。

### direct

只读查询、单一动作、不改变文件或外部状态、不需要测试、复核、回滚或后续跟进时使用。回复中说明跳过理由，可用 `awf route --mode direct` 留下记录。

### light

单文件、小范围、低风险变更时使用。至少记录任务目的、修改文件、验证方式和结果。可以使用任务账本，但省略不必要的方案和协作步骤。

### full

满足以下任一条件时使用。

- 修改多个文件或多个模块
- 需要编译、测试、设备验证或人工验收
- 涉及外部系统、定时任务、插件、发版或跨项目协作
- 需要多个 Agent、多个会话或多个工作日
- 存在回滚、权限或数据安全风险
- 用户明确要求开发、修复、重构、升级、发版或审查
- 原因未明确，需要诊断和证据收集

完整任务必须有任务 ID、Owner、修改范围、验收标准、验证方式和下一步。

## 共同生命周期

1. 路由。记录 `mode`、`reason`、`skill`、`task_id` 和 `outcome`。
2. 认领。任务进入 `current/` 后才允许持续修改，Owner 和范围必须明确。
3. 执行。每次修改任务正文都追加一条 `awf log`，新发现的独立问题进入 cache 或新任务。
4. 验证。使用可重复命令、最小复现或人工验收记录结果。不可验证时写明阻塞原因。
5. 复核。涉及代码、契约、外部状态或公开行为的任务进入 review。复核者独立重跑验证并核对落地证据。**复核者由实现 Worker 自己发起并指定**：必须是一个独立复核子 agent / 会话（非实现者、只读、独立重跑）；Manager 不指派复核者、只验收回执，仅在 Worker 请求或跨任务对照时协调交叉复核。复核记录必须写明复核者（子 agent 名称 / 会话 ID）与所审 `评审基线` SHA。
6. 收口。补齐结果和未解决项，刷新 `awf status`，通过 `check_workflow.sh`，再归档和本地提交。

## 工作树隔离：一任务一 worktree（写任务默认）

涉及仓库写入的任务默认**一任务一 worktree**：在目标项目基于最新主分支创建独立 worktree + 任务分支，实现、验证（check / smoke / test）和独立复核都在 worktree 内完成；只本地 commit 到任务分支，**不 push**。纯查询 / 只读、不涉及仓库写入的任务不建 worktree。

- **命名**：任务分支 `feat/<任务ID>-<slug>`（缺陷修复可 `fix/<任务ID>-<slug>`）；worktree 路径 `<repo>.worktrees/<任务ID>` 或项目约定目录，放在主仓库外，主树 `git status` 保持干净。
- **基线**：目标项目最新主分支（kit 是 `dev`，多数项目是 `main`，不要硬编码）；不动主工作树当前分支，不 reset 别人的改动。
- **任务号（跨 worktree 原子唯一）**：一任务一 worktree 后禁止手数自己分支账本的「最大号 +1」（并行 worktree 互相看不见，合并必撞号）。开工先 `awf task-id <type>` 原子取号（锁与计数放 git common dir，扫描所有 worktree / 本地分支 / 主账本已有号，按类型单调递增、永不复用）；`awf task-id --peek <type>` 只看号，`--claim <ID>` 登记已有号。`awf check` / `awf validate` 检 current/done/todo 重复任务 ID（撞号）并报错，合并前必须通过。
- **会话 cwd**：Worker 会话 cwd 保持目标项目主目录，**不要把 worktree 注册成新项目 / 新工作区**（工会、`[awf]` 会话池与 DSH 工作区分组按主目录匹配）；任务包写 worktree 路径，Worker 在 worktree 内操作（`cd <worktree> && ...` 或 `git -C <worktree> ...`）。`awf bootstrap` / `awf register` 在链接 worktree 内一律不写工会（已登记则保持主检出路径，未登记也不新建）并提示。
- **验收 → 自动合入**：**验证 + 独立复核 PASS 后自动合入，无需老板 / Manager 再次确认**：在任务分支同步最新主分支（rebase / 冲突处理）→ 合入主分支（合入前 `awf check` 无重号 FAIL）→ 主分支复跑校验 → 清理 worktree 与临时分支。用 `awf merge` 串行合入（见下「合入串行化」）；合入前确认没有别的会话正在并行改主分支指针；全程只本地操作，不 push。
- 任务块 `分支/工作区` 字段写分支名与 worktree 路径；实现、验证、复核记录落同一任务账本。

## 评审冻结快照（进入 review 前强制）

进入 `review` 前必须把改动 **commit** 到任务分支（WIP commit 可），并在任务块记录 `评审基线` = 冻结的 commit SHA；reviewer **只读该 SHA**，不读未提交的工作区。

1. 实现 + `awf verify <ID>` 最近一条为 PASS，`awf status` 刷新状态表。
2. 提交：`git -C <worktree> add -A && git -C <worktree> commit -m "<type>(<scope>): <说明>"`。
3. 冻结基线：`~/.agents/skills/agent-workflow-scaffold/bin/awf review-baseline <ID>`（写 `| 评审基线 | <sha> |` 并追加一条 `review` 日志；`--sha <commit>` 可指定，须是 HEAD 祖先）；随后 commit 这次账本改动（只允许 `agent-workflow/` 账本改动）。
4. `awf check` 对 `状态=review` 的任务强制校验：有 `评审基线`、可解析、是 HEAD 祖先、**工作区干净**、基线之后**只有 `agent-workflow/` 账本改动**。任一条不满足即 FAIL——不得带脏工作区进入 review。
5. **reviewer 只读该 SHA**：`git -C <worktree> show <sha>:<path>` / `git diff <sha>~1 <sha>`，不以工作区或实现者口述为证据；复核结论写清所审的 `评审基线` SHA。**复核者由实现 Worker 自己发起并指定**为独立复核子 agent / 会话（非实现者、只读、独立重跑）；Manager 不指派复核者、只验收，仅在 Worker 请求或跨任务对照时协调交叉复核。
6. **复核记录最小字段**（任务 `### 复核结论` 或 `memory/cache/review_*.md`）：`复核者`（独立复核子 agent 名称 / 会话 ID，非实现者）+ `评审基线` SHA + verdict + 独立重跑的命令与输出摘要；复审 delta 再写旧 → 新 SHA 与新基线。不得只写「已复核」。
7. **修复后做 old→new delta 复审**：修复 commit 后重跑 `awf review-baseline <ID>` 记录新基线并 commit；复审只看 `git diff <旧基线>..<新基线> -- . ':!agent-workflow'`（或 `git log --oneline <旧>..<新>`）的增量并重跑验证，结论写 `复审 delta`（复核者 + 旧/新基线）。旧基线是原 PASS 的审查对象，不被覆盖。

复核记录模板（最小）：

```text
### 复核结论
- 复核者：<独立复核子 agent 名称 / 会话 ID>（实现 Worker 指定，非实现者）
- 评审基线：<SHA>（复审 delta：<旧 SHA> → <新 SHA>）
- verdict：PASS | 需修改
- 独立重跑：<命令> → <输出摘要>
```

## 强制复核证据门禁（DEV-269，结构化复核记录）

> 门禁自 `2026-12-27` 起对 `状态=review` / `done` 强制，`awf check` 与 `awf verify` 都会校验；
> 完成日期早于生效日的历史 done 任务豁免（无结构化记录）；`状态=review` 一律不豁免。
> 生效日可用环境变量 `AWF_REVIEW_EVIDENCE_SINCE=YYYY-MM-DD` 覆盖（测试用）；非 git 仓库不适用。
> 自由文本「已复核」不算复核证据：Manager 验收**必须抽查** `awf review-record <ID> --json`
> 与复核记录里的 baseline SHA / 复核者 / 独立重跑输出，不能只信实现者或 Manager 回执自述。

每轮复核在任务文件里放一块机器可读 JSON（多轮修复按时间顺序追加）：

````text
<!-- awf:review:begin -->
```json
{...}
```
<!-- awf:review:end -->
````

字段（`awf review-record --template` 可直接打印模板）：

| 字段 | 说明 |
|------|------|
| `reviewer` | `{"type":"subagent\|session","name":"...","session_id":"..."}`；`name` / `session_id` 至少一个且必须能识别到具体复核者；不得等于任务 `Owner` 或 `implementer` |
| `implementer` | 实现者（必须与任务 `Owner` 一致） |
| `baseline` | 本轮复核所读的冻结 `评审基线` commit SHA（必须等于任务 `评审基线` 字段） |
| `reviewed_sha` | reviewer 实际读的 SHA，必须等于 `baseline` |
| `final_sha` | 复核通过时的 HEAD SHA（`baseline` 的后继；其后再无非账本改动） |
| `verdict` | `PASS` / `需修改`；最新一轮必须是 PASS |
| `time` | 复核时间（ISO 时间） |
| `checks` | 复核者**独立重跑**的命令：`[{"cmd":"...","exit":0,"summary":"..."}]`；每项要有 cmd / 数字 exit / 输出摘要，PASS 轮 exit 必须为 0 |
| `findings` | `[{"id":"F1","severity":"blocking\|nonblocking","status":"open\|fixed\|closed","note":"..."}]`；PASS 轮 blocking 必须闭环 |
| `delta` | 第 2 轮起必填：`{"from":"<上一轮 baseline>","to":"<本轮 baseline>"}`（old→new delta 复审） |

```sh
awf review-record <ID>            # 人类可读：轮次 / verdict / reviewer / baseline / checks / findings
awf review-record <ID> --json     # 结构化（含门禁 ok + errors）
awf review-record --template      # JSON 模板 + 放置说明
```

- **门禁规则**：`状态=review` / `done` 缺结构化记录、JSON 非法、reviewer 类型或标识缺失、
  reviewer == 实现者、最新 verdict 非 PASS、blocking finding 未闭环、缺 checks、baseline 与
  `评审基线` 字段或 `reviewed_sha` 不一致、reviewed/final SHA 无法解析或相对 HEAD 有未复审
  的非账本改动、多轮无 delta 复审 → 明确 `FAIL  <type> [<ID>] ...` 并给修复提示。
- **进入 review 的顺序**：状态=active 时 `awf verify` PASS → commit → `awf review-baseline` →
  commit 账本 → 状态改 `review` → 独立复核者读基线 SHA、独立重跑、写结构化复核记录并 commit。
  状态=review 且缺有效复核记录期间 `awf check` / `awf verify` FAIL 属预期，直到 PASS 记录落账。
- **修复回合**：`状态=review` 改回 `active` → 修复 → `awf verify` PASS → 新基线 →
  `awf review-baseline <ID>` → 复审 old→new delta → 在下一块 JSON 写 `delta` 与新的
  baseline / final_sha / checks。旧基线记录保留，不被覆盖。
- **概览**：`awf overview [--json]` 每个 current 任务带 `review_evidence`（rounds / verdict /
  reviewer / baseline / time），文本一行显示；review 任务无记录会标「⚠ 无结构化复核记录」。

## 合入串行化：同一时间只允许一个分支合入主分支

主分支指针（kit 是 `dev`，多数项目 `main`）同一时间只能被一个会话推进：并发 `git merge` 会竞态 / 丢提交 / 半合入。验证 + 独立复核 PASS 后**用 `awf merge` 串行合入**（无需等老板 / Manager 再次确认）：

```sh
~/.agents/skills/agent-workflow-scaffold/bin/awf merge <任务分支> --task <ID> \
  --worktree <worktree 路径> --json
```

流程（工具内建锁 + 回滚）：git common dir 的 `awf-merge.lock` lease 加锁（TTL 默认 1800s，`--wait` 排队）→ 任务分支 rebase 到最新主分支 → 主检出 `merge --ff-only` → **主分支复跑 gate**（`--gate` 优先，其次任务 `验证` 字段，缺省 `check_workflow.sh` + `test/smoke.sh`）→ 成功后清理 worktree 与任务分支；gate 失败自动 `reset --hard` 回合并前并保留 backup ref + worktree/分支，修复后重试。

- 需要手动拿锁 / 让路：`awf merge-lock status --json`、`awf merge-lock acquire [--ttl 秒] [--wait 秒] [--task ID]`、`merge-lock renew`、`merge-lock release`。
- **禁止多会话并发改主分支指针**：`awf-merge.lock` 被占就不要 `git merge` / `rebase` / `reset` 主分支，用 `awf merge --wait` 等；`awf overview` 的 worktree / 未合并分支区块可看现场。
- `awf overview [--json]` 一屏看全：current / review / blocked 任务、各客户端 running/idle 会话 + ctx%、[awf] 池用量、worktree / 未合并分支、超时 / 待回执、待老板拍板项。

## 结构化回执（派发 / 复核 / 收尾）

回报、复核结论、派发结果里的「回执」用固定字段（`awf-peer receipt --template` 可打印），放在结果文本的 ```json 代码块里：

| 字段 | 含义 |
|------|------|
| `target_task_id` | 目标项目任务 ID（目标项目自己的 `DEV-xxx`，不是派发票号） |
| `branch` + `worktree` | 任务分支与 worktree 绝对路径 |
| `commit` | 最终本地 commit SHA |
| `verification` | 验证命令与输出：`[{ "command", "exit_code", "output" }]` |
| `unverified` | 未验证点（没有写 `无`） |
| `capability_boundary` | 能力边界（没有写 `无`） |

`awf-peer receipt <task_id>` 从该任务 `result` 文本里提取最后一个合法回执 JSON 并写入任务 JSON 的 `receipt`；`--anchor <任务文件>` 把回执写入 `<!-- awf:receipt:start task=… -->` / `<!-- awf:receipt:end -->` 区块（无区块则追加），**Manager 侧锚点自动更新**、重复执行幂等；`--json` 输出标准化回执 + `missing` 缺字段列表。派发方据此逐项核验，不以自由文本自述为准。

### 回执 / 通知降噪（Manager 只收可行动项，DEV-267）

- **同类通知聚合**：`awf-peer inbox --digest` 按项目 / 类别把待处理项合成一条可发摘要（最终回执 / 失败 / 超时 / 需决策）；不要逐条事件、每条协调消息或每个 timeout 向 Manager 推送。
- **Manager 收件箱只留可行动项**：`awf-peer inbox [--json]` 仅列 `final_receipt` / `failure` / `timeout` / `needs_decision`（`timeout` 含 DEV-266 的 `running + wait_timeout` 等待超时，ack 状态键为 `wait_timeout`）；`needs_decision` 来自 `blocked` 或 `awf-peer send --report --needs-decision` 显式标记（完成后仍列到 `--ack`）；`running`（无 `wait_timeout`）/ `cancelled` / `superseded` / `expired` 等普通状态去 `awf overview [--json]` 或 `awf-peer status <id> --json` **拉取**。账本 gate（review / verify / handoff / blocked）看 `awf inbox`。
- **去重与已读**：同任务同状态只列一次；`awf-peer inbox --ack <task_id>` / `--ack-all` 记已读/已处理（存 `~/.agents/.awf-peer/inbox-ack.json`），之后默认隐藏且同状态不再自动回传（`reply.acked_skip`）；被取代 / 过期消息不再重复投递。`--ack` 只对可行动项生效（running 等会报错），`--ack-all` 按快照 status 落 ack（状态再变会重新出现）。
- **锚点只在关键状态变化时更新**：`awf-peer receipt <id> --anchor <票据文件>` 内容一致时不重写（输出「锚点未变化」）；只在最终完成回执、阻塞需决策、失败/超时需处理、验收 gate 时更新 Manager 账本锚点，不因每条回执新建 Manager 任务。

## 角色协议（worker_role，DEV-263）

`project.yaml` 的 `worker_role` 取值 `manager|worker|trigger`（未填 = worker），可选 `reports_to: manager`；`awf init --worker-role` 可写、`awf check` 校验、`awf projects` / `awf find` / 工会展示角色类型（保留 role 描述）。完整协议：`references/role-protocol.md`。

- **Manager**（`manager`）：唯一可跨项目派发 / 协调 / 改派 / 改优先级 / 拍板；只接升级事项（§2.1），不做具体开发。派发前确认发起方 `worker_role: manager`。
- **Worker**（`worker`）：只接单开发、验证、按回执格式回报；不跨项目派发、不自改范围 / 优先级；同项目内任务号 / 合并 / rebase / 文件范围冲突自决或走项目级 lead / 整合 owner / 分配器 / merge 锁 / Worker 间直接沟通；仅升级门槛 → 标准 `[阻塞]` 报告（问题 / 已尝试 / 候选方案 / 需谁决策，`references/blocked-report.template.md`）回报 Manager。
- **Trigger Worker**（`trigger`）：监听触发源，校验 / 去重 / 防抖 / 限流，按触发源 / 目标项目 / 优先级聚合 digest，只向 Manager 提交标准 Trigger 提案（`references/trigger-proposal.schema.json`）；不做开发、不直接派活、不改优先级 / 范围；仅 `risk: low` 且命中 Manager 预配置路由规则可自动开低风险任务票，否则升级 Manager 决策；提案中建议的项目 / 验收 / 优先级仅为建议。
- **协调分级**：Manager 不是所有问题的默认协调者。项目级 lead / 整合 owner / 分配器 / merge 锁 先处理同项目冲突；仅需求 / 范围 / 优先级 / 验收需拍板、跨项目、外部资源 / 权限、业务取舍、违规风险、项目内无解才升级 Manager（见 role-protocol §2.1）。
- 流转：触发源 → Trigger 提案（聚合 digest / 预配置低风险路由）→ Manager 决策派发 → Worker 开发验证（同项目冲突走项目级 lead 等）→ 回执 / 升级门槛 `[阻塞]` → Manager 协调 / 验收。`awf-peer send` 对非 Manager 发起方默认拒绝；Worker / Trigger 用 `awf-peer send --report --no-reply --project <Manager 项目目录> dsh:<Manager 会话> "<[阻塞] 报告 / 提案>"`；`awf-peer role --json` 查看角色。

## 路由与技能使用记录

```sh
~/.agents/skills/agent-workflow-scaffold/bin/awf route DEV-xxx \
  --mode full --skill dev --reason "修改多个技能并需要 smoke 验证" \
  --outcome "进入 current"

~/.agents/skills/agent-workflow-scaffold/bin/awf skill-event dev \
  --event complete --task-id DEV-xxx --note "完成实现并通过验证"
```

路由记录写入 `agent-workflow/tasks/routing.log`，技能事件写入 `agent-workflow/tasks/skill-usage.log`。两者用于评估触发率、遵循率、摩擦、失败和收益，不修改技能 frontmatter。

## 兼容与升级

旧任务可以继续按原账本格式完成。新建或实质更新的任务补充 `路由` 字段并记录 `awf route`。项目升级时由 `awf check` 提示缺失项，再由任务 Owner 补齐。
