---
name: review
description: agent-workflow 复核流程（复核→通过/需修改→修复→复审→归档）：独立复核、verdict 判定、findings 追踪与复审闭环。
whenToUse: 开发任务完成待审、需对实现独立复核、或需 review 门禁判定（pass/needs_revision/reject）时——自动加载本技能。
lifecycle: active
owner: agent-workflow-kit
introduced: 2026-11-04
last_reviewed: 2026-12-06
review_after: 2027-01-06
successor: null
retirement_reason: null
metrics: trigger_rate, adherence_rate, finding_rate, escaped_defect_rate, user_reminders
---

# agent-workflow · 复核（技能）

> 由 agent-workflow-scaffold 主技能路由加载（AGENTS.md 开工顺序按任务类型强制加载本技能）。
> 项目内无 workflow 副本：本技能是 `~/.agents/skills/review` 指向的唯一技能源，更新后按安装流程刷新技能入口。
> 共同生命周期与三档任务入口见 `agent-workflow-scaffold/references/workflow-contract.md`。
> 路径约定：以下 `tasks/`、`memory/`、`skills/`、`project.yaml` 均为目标项目 `agent-workflow/` 下的相对路径。

## 适用场景

开发完成待审（dev 子流程，随 dev 一起加载）。复核必须独立重跑验证命令。

## 执行步骤

> review 是 `dev` 的子流程，不单独作为主流程使用。
> 主规范：`../README.md`

---

## 目标

在开发任务归档和提交前，系统性检查正确性、回归风险与设计边界，而不是只做样式浏览。

---

## 触发条件

- 任意 `dev` 任务在归档前
- 任意 `debug` 修复在归档前（改动涉及共享代码时）
- 用户明确要求审查开发任务

## Step 0：取待审清单（审批收件箱）

```sh
~/.agents/skills/agent-workflow-scaffold/bin/awf inbox
```

`review` / `verify` / `handoff` / `blocked` 都是等人拍板的 gate，一次看全，
不必翻遍各会话找"哪个任务在等我"。`--json` 供程序消费。

进入复核前先确认该任务已有 `### Verification` 记录且最近一条为 `PASS`：

```sh
~/.agents/skills/agent-workflow-scaffold/bin/awf verify <ID>   # 复核者独立重跑；状态=review 且缺有效结构化复核记录时此命令会 FAIL（门禁）——先直接重跑验证命令，复核记录落账（PASS）后它也通过
```

**复核者由实现 Worker 自己发起并指定（Manager 不指派）**：实现 Worker 发起独立复核子 agent / 会话（非实现者、只读、独立重跑验证）作为复核者；Manager 不指派复核者、只验收复核回执，仅在 Worker 请求或跨任务对照时协调交叉复核。复核记录必须写明**复核者（子 agent 名称 / 会话 ID）**与所审 `评审基线` SHA。

**评审冻结快照（必查）**：任务块必须有 `| 评审基线 | <SHA> |`；`awf check` 会拦截缺基线、非 HEAD 祖先、工作区 dirty、基线后非账本改动。复核者只读该 SHA，不读工作区：

```sh
~/.agents/skills/agent-workflow-scaffold/bin/awf check | grep 评审基线
git -C <worktree> diff --stat <基线>~1 <基线>   # 审查范围 = 冻结快照
git -C <worktree> show <基线>:<path>          # 只看冻结内容
```

复核结论写清所审 `评审基线` SHA。修复后复审做 **old→new delta**：`git -C <worktree> diff <旧基线>..<新基线> -- . ':!agent-workflow'` + 重跑 `awf verify`，结论写 `复审 delta`（新基线用 `awf review-baseline <ID>` 重新记录）。

对「已完成 / 已升级 / 已发布 / 已合并」类声明，复核者还要按 `dev` 技能 6.0「落地证据门」独立核对磁盘（文件版本/mtime、`git log`、产物存在性），不接受只有命令返回或实现者自述。

**结构化复核记录（DEV-269 强制）**：`状态=review` / `done` 必须有机器可读的复核记录，否则 `awf check` / `awf verify` 直接 FAIL（`FAIL  <type> [<ID>] ...`）。每个复核回合在任务文件里追加：

````markdown
<!-- awf:review:begin -->
```json
{...}
```
<!-- awf:review:end -->
````

字段与模板见 `workflow-contract.md`「强制复核证据门禁（DEV-269）」；`awf review-record <ID>` 查看（`--json` 程序化、`--template` 打印模板）。至少写：`reviewer{type,name,session_id}`（不得等于 Owner/实现者）、`implementer`、`baseline`（=任务 `评审基线`）、`reviewed_sha`（=baseline）、`final_sha`（复核通过时 HEAD，之后无非账本改动）、`verdict: PASS`、`time`、`checks[{cmd,exit,summary}]`（独立重跑，PASS 轮 exit 全 0）、`findings`（blocking 必须闭环）；第 2 轮起 `delta{from,to}`（old→new 复审）。自由文本「已复核」不算证据。

判定：**通过 → 归档（done）**；**需修改 → 状态改回 `active` 并写明 findings**。

---

## Step 1：确认范围

先明确：

- 来源任务 ID
- **评审基线 SHA**（任务块 `评审基线` 字段；用 `git diff --stat <基线>~1 <基线>` 取冻结改动集合，不用未提交工作区）
- 改动文件集合（`git diff --stat` / `git status`）
- 预期行为或修复目标
- 未完成的验证项

信息不全时，先回源任务补齐，再开始 review。

---

## Step 2：逐项审查

优先级从高到低：

1. 正确性：逻辑、边界、空值、异常路径
2. 回归风险：调用方是否同步更新、兼容性是否明确
3. 错误处理与资源释放
4. 并发、生命周期、状态一致性
5. 可维护性：是否引入无必要的抽象或重复实现

涉及接口或协议时额外检查：

- 调用方与被调用方是否同时更新
- 兼容层是否明确，是否需要迁移说明
- 文档或示例是否需要同步

---

## Step 3：结论

复核记录（任务 `### 复核结论` 或 `memory/cache/review_*.md`）**必须写明**：**复核者**（独立复核子 agent 名称 / 会话 ID，由实现 Worker 指定、非实现者）· **评审基线** SHA（复审 delta 写旧 → 新 SHA + 新基线）· verdict · 独立重跑的命令与输出摘要；同时在任务文件追加上述**结构化 JSON 复核块**（`awf check` / `awf verify` 门禁依赖它，自由文本不能替代）。不得只写「已复核」。

必须二选一：

**通过**：说明已检查范围，列出剩余风险（如有），然后在来源任务记录 review 结论，并按「收工三步」记一条 `awf log <ID> --type review` 后回读末行（改正文必配 log，见 `skills/dev/SKILL.md`）。

**不通过**：逐条给出位置、风险、原因、建议修复方向，写入 `../memory/cache/review_<主题>_<YYYY-MM-DD>.md`；**必须主动回执派发方**（问题清单 + 修复计划，细则见 `skills/dev/SKILL.md` Step 5 状态透明化）。

---

## Step 4：回流

- 默认不新建 `dev` 任务，审查意见回写原任务的 `current.md`
- 原任务状态从 `review` 改回 `active` 或 `blocked`，更新 `下一步` 与 `最近更新`，并按「收工三步」补一条 `awf log --type review` 后回读末行（改正文必配 log）；**状态转换即回执派发方**：修复开始 / 修复完成待复审 / 复审通过或再次不通过，每步主动回执（当前状态 / 结果 / 下一步 / 预计），不因「还在修复」而沉默（状态转换即回执派发方）
- 修复完成后**必须重新运行验证命令**，通过后才能重新进入 review；随后 commit → `awf review-baseline <ID>` 记录新基线 → 复审只看 old→new delta（`git diff <旧基线>..<新基线> -- . ':!agent-workflow'`）并在结论写 `复审 delta`
- 只有审查意见已超出原任务范围、形成独立需求时，才拆分到 `tasks/<type>/todo/`

review 本身不替代来源任务的归档与提交动作。

## 自检清单

- [ ] 按状态机推进，每步更新任务块「状态 / 最近更新 / 下一步」
- [ ] 收工三步：改正文 → `awf log` 记一条 → 回读末行；归档前完成最后一条记录（归档后只读）
- [ ] 验证命令实际执行（compile/test），命令不可用写明 `验证阻塞：<原因>` 并置 blocked
- [ ] 只读 `评审基线` SHA 复核；复审看 old→new delta 并重跑验证；结论写明基线 SHA
- [ ] 复核记录写明复核者（独立复核子 agent 名称 / 会话 ID，由实现 Worker 指定、非实现者）与评审基线 SHA；复审 delta 写旧 → 新 SHA；Manager 不指派复核者、只验收
- [ ] 任务文件有结构化复核 JSON 块（`awf review-record <ID> --json` → `ok:true`）：reviewer 非实现者、verdict PASS、checks 独立重跑、blocking findings 闭环、旧→新 delta 齐全
- [ ] 收尾：归档（补完成日期）→ 沉淀可复用结论到 memory/history、可复用脚本收敛到项目本地技能 → check_workflow.sh 通过 → awf status → 本地 commit（禁 push）

## 禁止事项

- 未验证的判断写「待确认」，不写结论
- 状态只写 active / blocked / review / verify / handoff；一个任务块只有一个 Owner
- 归档后必须跑通过校验；status.md 由 awf status 刷新才算完成
- 手改 `### Execution Log`：该节只由 `awf log` 追加，历史行不改写
- 不自动 push、不改写历史

## 无技能环境兜底

本技能不可用时，按「执行步骤」的状态机自行推进，参照目标项目 `skills/` 与 `memory/history`。
