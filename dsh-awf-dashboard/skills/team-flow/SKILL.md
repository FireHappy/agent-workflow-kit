---
name: team-flow
description: agent-workflow 团队执行流程（AgentTeams 适配）：三轨（docs/dev/debug）、质量合同、两级复核与队长职责。
whenToUse: 任务需多角色/多会话协办、可并行拆分、需独立复核，或按 AgentTeams 三轨组织团队执行时——自动加载本技能。
lifecycle: active
owner: agent-workflow-kit
introduced: 2026-11-08
last_reviewed: 2026-12-06
review_after: 2027-01-06
successor: null
retirement_reason: null
metrics: trigger_rate, decomposition_success_rate, coordination_overhead, team_rework_rate, user_reminders
---

# agent-workflow · 团队执行（技能）

> 由 agent-workflow-scaffold 主技能路由加载（AGENTS.md 开工顺序按任务类型强制加载本技能）。
> 团队任务和 awf 账本是两套状态，必须显式对齐（先登记、再建队）。

## 团队协作（可选）

目标 harness 支持多角色/多会话时，可按三条轨道组织当前工作区内的团队（docs / dev / debug）。本技能不依赖任何团队插件，本节只在目标 harness 具备该能力时生效。

> 本文件随 `agent-workflow-scaffold` 技能分发（仓库根即技能目录），但不进入 `templates/`、不随 `awf init` 写进每个新项目——由使用方按需采用。
> 主规范仍是 `agent-workflow/README.md`、共享生命周期契约和各流程技能。本文件只规定当前工作区内什么时候、怎么把主线交给团队。
> 三条轨道分别加载 `docs/SKILL.md`、`dev/SKILL.md`、`debug/SKILL.md`，不复制生命周期规则。

## 0. 与账本的关系：先登记，再建队

团队任务和 awf 账本是两套状态，必须显式对齐：

1. **建队前**把主任务写进 `agent-workflow/tasks/<type>/current.md`：`Owner=队长`、`协作模式=team`、`来源任务=<团队名>`
2. 团队名用 `<任务ID>-<slug>`（如 `<任务ID>-team-flow`），归档后能按 ID 检索
3. 成员**不写** `tasks/**`；只报告改动文件、命令输出、目标 HEAD
4. 收尾时由队长把团队产出写进账本并归档：**归档 → check → awf status → commit**；归档前按「收工三步」补完最后一条 `awf log`（改正文 → 记一条 → 回读末行；执行记录只由 awf 追加，禁止手改）
5. `.agent-teams/` 不入库；对账依据是 `.dispatch/log.md` + 账本 + `git log`

这一步是原来最大的缺口：团队"完成"很容易，账本里却查不到对应记录。

## 0.5. 一任务一 worktree（团队共用任务工作树；写任务默认）

涉及仓库写入的团队任务同样默认**一任务一 worktree**：队长在登记账本后、建队前，在目标项目基于最新主分支创建 worktree + 任务分支（`feat/<任务ID>-<slug>`，路径 `<repo>.worktrees/<任务ID>` 或项目约定目录；基线 kit 是 `dev`、多数项目 `main`，不要硬编码）。实现、验证（check / smoke / test）与独立复核都在这个 worktree 内完成。任务号必须先用目标项目的 `awf task-id <type>` 原子分配（跨 worktree 共享锁，禁手数分支账本最大号 +1）；`awf check` 会检重号。

1. **一个任务只用一棵工作树**：队长建好并把 worktree 路径写进任务块 `分支/工作区` 与成员任务；成员不各自另建 worktree，不在主检出切分支
2. **成员会话 cwd 保持目标项目主目录**：不要把 worktree 注册成新项目 / 新工作区（工会、`[awf]` 会话池与 DSH 工作区分组按主目录匹配）；成员在 worktree 内操作（`cd <worktree> && ...` / `git -C <worktree> ...`）
3. **只本地 commit 到任务分支，不 push**；reviewer 在同一个 worktree 内独立重跑验证命令；**reviewer 由实现 Worker（队长）自己指定**为独立复核子 agent / 会话（非实现者、只读、独立重跑）；Manager 不指派复核者、只验收，仅在 Worker 请求或跨任务对照时协调交叉复核
4. **验证 + 独立复核 PASS 后自动合入**（无需再等老板 / Manager 确认）：用 `awf merge <分支> --task <ID> --worktree <path>` 串行合入（`awf-merge.lock` lease 锁 → rebase 最新主分支 → `merge --ff-only` → 主分支复跑 gate → 清理 worktree/分支；**禁止多会话并发改主分支指针**）
5. **例外**：纯查询 / 只读、不改仓库的任务不建 worktree；跨仓库任务仍走 `agent-dispatch/SKILL.md`（用它的派发任务包模板）

## 0.6. 角色边界（worker_role，DEV-263）

角色由项目 `agent-workflow/project.yaml` 的 `worker_role` 决定（`manager|worker|trigger`，未填 = worker），完整协议与模板见 `agent-workflow-scaffold/references/role-protocol.md`。

- **队长**（team-flow 内）只能在**当前已授权任务范围**内做拆解、复核与收尾，**不等同于 `manager` 角色**；跨项目派发、改派、改优先级只由 Manager（`worker_role: manager`）。
- **协调分级（role-protocol §2.1）**：Manager 不是所有问题的默认协调者。Worker 自决技术实现 / 测试 / 文档 / 修复；同项目任务号 / 合并 / rebase / 文件范围冲突先走项目级 lead / 整合 owner / 分配器 / merge 锁或 Worker 间直接沟通，不默认上报 Manager。仅需求不清 / 范围 / 优先级 / 验收需拍板、跨项目、外部资源 / 权限、业务取舍、违规风险、项目内无解 → 标准 **`[阻塞]` 报告**（问题 / 已尝试 / 候选方案 / 需谁决策）回报 Manager（`references/blocked-report.template.md`）。
- **Worker**：只接单开发、验证、回报；不跨项目派活、不自改范围 / 优先级；升级门槛内按 `[阻塞]` 报告回报 Manager，不自行拍板。
- **Trigger Worker**：监听触发源 → 校验 / 去重 / 防抖 / 限流 → 按触发源 / 目标项目 / 优先级聚合 digest，只向 Manager 提交标准化**任务提案**（`references/trigger-proposal.schema.json`）；不做开发、不直接派活、不改优先级 / 范围；仅 `risk: low` 且命中 Manager 预配置路由规则可自动开低风险任务票，否则升级 Manager 决策；提案里的目标项目 / 验收 / 优先级**仅为建议**。
- `awf-peer send` 对非 Manager 发起方默认拒绝；回报 / 提案用 `awf-peer send --report --no-reply --project <Manager 项目目录> dsh:<Manager 会话> "<[阻塞] 报告 / 提案>"`。团队内成员不做 `awf-peer` 跨项目派发。
- 开工前用 `awf-peer role --json` 确认本项目 `worker_role`；本项目是 worker 且任务需要跨项目协调 → 回报 Manager，不自行派发。

## 1. 什么时候用

- 多文件、跨模块、需要独立复核的改动
- 诊断类问题有 2 个以上可并行验证的假设
- 文档要作为后续开发的契约（先 docs 后 dev）

**不用**：一句话文案、单文件小修、纯查询、跑一次校验。为这类任务开团队，协调成本大于收益。

## 2. 三条轨道

### 轨道 A：docs（文档 / 契约）

适用 `docs/SKILL.md`。

```text
docs（撰写）
  └─> docs-review（事实核对：代码路径、链接、过期信息）
        └─> archive（队长归档 + 提交）
```

- 成员：`doc-writer` + `fact-checker`（1 人可完成时不开队）
- 硬性要求：结论必须给 `file:line`；不确定标「待确认」；审阅必须实际打开被引用的文件
- 账本：`tasks/docs/`，ID `DOCS-xxx`

### 轨道 B：dev（功能开发，默认主力）

适用 `dev/SKILL.md`（review 子流程见 `review/SKILL.md`）。

```text
docs（设计/契约，可裁剪）
  └─> dev（在任务 worktree 内实现，不 commit）
        └─> review-test（独立复核 + 独立重跑验证）
              └─> archive（文档回填 + 队长提交）
```

- 成员：`doc-writer`（可省）+ `implementer` + `reviewer`。**复核者由实现 Worker（队长）自己指定**为独立复核子 agent / 会话（非实现者、只读、独立重跑）；Manager 不指派复核者、只验收，仅在 Worker 请求或跨任务对照时协调交叉复核
- 硬性要求：实现只改声明范围；验证命令必须实际执行；review 必须独立重跑，禁止只读自我报告
- 账本：`tasks/dev/`，ID `DEV-xxx`

### 轨道 C：debug（缺陷 / 异常）

适用 `debug/SKILL.md`。核心是假设可证伪，不是堆日志。

```text
hypothesis-a（假设 1 验证）┐
hypothesis-b（假设 2 验证）┤─> fix（根因修复 + 回归）
                          ┘        └─> verify（独立复核 + 回归范围确认）
                                        └─> archive（复盘入 history）
```

- 成员：`diagnoser` ×2（各自独立假设）+ `implementer` + `verifier`
- 硬性要求：每条假设写「假设 / 证据 / 证伪方法 / 结果」；根因未明确不得大范围改代码；verify 要跑**相关回归**而不只是原复现
- 账本：`tasks/debug/`，ID `DEBUG-xxx`

## 跨项目边界

跨项目任务由 `agent-dispatch/SKILL.md` 承载。本技能只负责当前工作区内的本地团队拆分、成员协作、质量合同和队长收尾。

---

## 3. 质量合同：让插件当门禁

约定靠自觉，合同靠机制。非平凡改动优先用插件的 quality kind，而不是普通 work 任务：

| 用途 | 用法 |
|---|---|
| B 轨实现 | `kind=implementation`，把改动范围写 `inScope`、验证命令写 `verify`，验收写 `acceptance` |
| B/C 轨复核 | `kind=review`，`reviewedTaskId` 指回实现任务 |
| C 轨独立验证 | `kind=verification`，同样带 `verify` 命令 |

关键收益：**review 判 `needs_revision` 时，插件自动补 `repair` + 下一轮 review**，不要手工把 findings 变成新任务、更不要重排整条 DAG。手工补任务会丢掉 attempt 归属和重试计数。

纯文档、纯查询不要上 quality 合同——字段成本高于收益。

## 3.5 两级复核：速度与风险分级（默认走快速车道）

复核成本按改动风险分级，避免小改动也走满 review 循环：

| 轨道 | 适用 | 流程 | reviewer 轮 |
|---|---|---|---|
| **A 全量架构复核** | 架构级：工作流契约、AGENTS/模板结构、跨项目规则、命令默认行为、会话模型 | 实现（附 diff）→ review → 有 blocker 才 repair → 复审 | 完整（至多 1 次返工） |
| **B 快速车道（默认）** | 新增功能 / 小调整（新选项、bug fix、文档、机械任务） | 实现**必须自带测试进 smoke** + 自检门禁 → captain 快验（看 diff + 跑测试）→ 直接收尾 | 0 轮 |

### 快速车道的自检门禁（声称完成前必须贴输出）

```sh
bash test/smoke.sh            # 新增功能必须带新断言
python3 -m py_compile "${AGENTS_HOME:-$HOME/.agents}/skills/agent-dispatch/scripts/awf-peer"
bash -n bin/awf test/smoke.sh
./agent-workflow/check_workflow.sh
git diff --check
```

加上针对性 grep（如模板 harness 专有词）。grep 能查出来的问题不许到 reviewer 手里。

### 评审冻结快照（团队复核，强制）

- **复核者由实现 Worker（队长）自己指定**为独立复核子 agent / 会话（非实现者、只读、独立重跑）；Manager 不指派复核者、只验收，仅在 Worker 请求或跨任务对照时协调交叉复核。
- 复核记录（任务 `### 复核结论` 或 `memory/cache/review_*.md`）必须写明 **复核者（子 agent 名称 / 会话 ID）** 与 `评审基线` SHA（复审 delta 写旧 → 新 SHA）。
- 进入 review 前必须先 **commit**（WIP commit 可），`awf review-baseline <ID>` 记录 `评审基线` SHA；`awf check` 对 review 任务校验脏工作区 / 缺基线 / 基线后非账本改动。
- reviewer 只读该 SHA（`git show <sha>:<path>`），不读未提交工作区；可在同一 worktree 内独立重跑验证，但结论对应 `评审基线`。
- 修复后旧→新 delta 复审：`git diff <旧基线>..<新基线> -- . ':!agent-workflow'` + 重跑验证，写 `复审 delta`。
- 合入串行：`awf merge` 内建 merge 锁；队长确认没有并发改主分支指针，不要多人同时 `git merge`。
- **结构化复核记录（DEV-269 强制）**：`状态=review` / `done` 的任务文件要有 `<!-- awf:review:begin -->` … `<!-- awf:review:end -->` 包裹的 JSON 复核块（reviewer{type,name,session_id} / implementer / baseline / reviewed_sha / final_sha / verdict / time / checks[{cmd,exit,summary}] / findings；第 2 轮起 delta{from,to}）；`awf check` / `awf verify` 会校验，缺失/矛盾/只写「已复核」→ FAIL。查看 `awf review-record <ID> [--json]`，模板 `--template`。

### A 类的复核要增量

- 实现者在任务回执里附 `git diff` 摘要 + 自检输出
- reviewer 看 diff 与关键门禁，不重读全部文档
- 返回 values：**只有 blocker/medium 影响正确性才 needs_revision**；low/措辞类记入「后续清单」，合并下次处理，不单独返工

### 测试归属：谁用谁的校验

| 场景 | 用谁的测试 | 含什么 |
|---|---|---|
| 当前工作区的 kit 开发 | **kit 的 smoke + check_workflow** + py_compile/bash -n | 新功能必须自带断言进 smoke |
| 目标仓库任务 | 交给 `agent-dispatch/SKILL.md` | 当前团队不直接修改目标仓库 |

> kit 冒烟测试只对当前工作区开发负责。跨仓库任务的校验由目标项目会话完成。

> 判定依据是「框架测试套件能否兜底」：测试绿 + diff 合理 → B；涉及契约/默认行为/安全 → A。拿不准问用户。

## 4. 队长职责（三轨通用，不可下放）

1. 开工前登记账本（见 §0），并按 §0.5 建任务 worktree + 任务分支（写任务；只读例外）
2. 建队前贴 3 行计划摘要（目标 / 轨道与成员 / 验收）；team 启动使用 `approval=automatic`（用户已授权），不再 staged 审批，发现方向错误立即叫停或改任务
3. 账本只由队长写；成员只报告
4. 收尾顺序固定：**归档 → `check_workflow.sh` → `awf status` → 本地 commit**
5. 成员"完成"不等于验收通过；关键命令队长自己复跑
6. 禁止 push
7. 团队终态后归档，不留悬空 attempt
8. 账本动作只由用户指令触发：**不主动建任务**；「删除」只认用户原话 + 二次确认；暂停 / 取消 / 结案不互相替代，含糊先反问（结案 = 完成归档，取消 = 作废归档并写明原因；完整触发表见 `skills/dev/SKILL.md`「人类授权纪律」）
9. 角色边界：队长只在当前已授权任务范围内协调；同项目任务号 / 合并 / rebase / 文件范围冲突走项目级 lead / 整合 owner / 分配器 / merge 锁或 Worker 间直接沟通，不默认上报 Manager；仅升级门槛（§0.6 → role-protocol §2.1）才按 `[阻塞]` 报告回报 Manager；跨项目派发 / 改派 / 改优先级只由 Manager

## 5. 成本与约束

- 同一时间只开 **1 个团队**；成员 **2–3 人**
- 成员各自长上下文独立计费；并行的前提是真的有独立工作，不是"人多显得快"
- 建队前必贴 3 行计划摘要供用户核对；team 启动使用 `approval=automatic`（用户已授权）：跳过 staged 审批直接执行，发现方向错误可立即叫停或改任务
- 跨项目任务转交 `agent-dispatch/SKILL.md`，当前团队不直接承载

## 6. 默认路由：先判目标仓库，再选通道

任务路由先回答「目标仓库是否 == 当前工作区」，**不要在选通道前默认建队**（与入口模板「任务路由」一致）：

1. **目标仓库 == 当前工作区**（本仓库任务）：
   - 小任务（单行修改、只读查询、跑一次校验）：单会话直接完成，回复里说明原因；
   - 可并行拆分（多模块、修改范围不重叠、共享写点明确、需要独立复核）：建队执行。
2. 目标仓库不是当前工作区时，转交 `agent-dispatch/SKILL.md`。

需求进入后按此顺序处理：

1. **澄清**（只在需求有歧义时）→ 2. **完成共享契约的路由判断** → 3. **贴 3 行计划摘要**（目标 / 轨道与成员 / 验收）→ 4. **自动建队并执行**（`approval=automatic`，用户已授权，跳过 staged 审批）→ 5. 成员后台执行
6. 主对话继续处理当前工作区的只读分析和需求澄清 → 7. 报告回来后由队长汇总与验收

约束：

- 同一时间只开 1 个团队；新需求排队，不并行开第二个队
- 跳过条件：小任务（单行修改、只读查询、跑一次校验）、团队不可用、协调成本高于任务本身（建队开销大于任务）——直接做，并在回复里说明原因
- 本仓库内的建队使用 `approval=automatic`（用户已授权）：跳过 staged 审批直接执行；建队后仍贴 3 行计划摘要，发现方向错误立即叫停或改任务
- 计划创建本身必须很短：目标、轨道、成员、DAG、验收命令；不在主对话里替成员干活
- 主对话不得修改成员正在改的文件；冲突时排队
- 跨项目任务转交 `agent-dispatch/SKILL.md`，不在团队里设 dispatcher 成员层

## 7. 发起口令

```text
用 AgentTeams 按 team-flow/SKILL.md 执行：<一句话目标>
```

队长据此贴 3 行计划摘要（轨道 + 成员 + DAG + 质量合同）并自动建队（`approval=automatic`，用户已授权）；建队后仍可立即叫停或改任务。

## 8. 附录：计划模板（复制后改）

```text
目标：<一句话交付物>
轨道：B/dev
成员：implementer（实现）、reviewer（独立复核，由实现 Worker 自己指定；Manager 不指派）

t1 实现：kind=implementation
  inScope: <文件/目录>
  verify: <必须实际执行的命令>
  acceptance: <可判定的结果>

t2 复核：kind=review，deps=t1，reviewedTaskId=t1
  要求：独立重跑 verify；输出 verdict + findings + 复核者（子 agent/会话 ID）+ 评审基线 SHA；并在任务文件追加结构化复核 JSON 块（awf:review:begin/end，字段见 workflow-contract「强制复核证据门禁」）

队长：建队前登记 <type>-xxx；收尾归档 → check → status → commit
```
