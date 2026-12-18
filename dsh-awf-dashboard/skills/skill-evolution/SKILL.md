---
name: skill-evolution
description: 每日自省 / 技能进化流程：挖反复出现或长期未解决的问题与工作流卡壳点，证据分级、排序，再设计新技能或改进旧技能，验证后交付报告。
whenToUse: 用户要求每日/定期复盘、总结「一直解决不了/反复出现」的问题、把踩坑沉淀成技能，或明确要求「设计新技能/改进旧技能」时——自动加载本技能。
lifecycle: active
owner: agent-workflow-kit
introduced: 2026-12-06
last_reviewed: 2026-12-06
review_after: 2027-01-06
successor: null
retirement_reason: null
metrics: event_coverage, adherence_rate, friction_rate, improvement_rate, retired_skill_count
---

# agent-workflow · 每日自省 / 技能进化

> 目标：把「上次踩过的坑」变成「下次自动执行的硬规则」，而不是写一篇看完就忘的复盘。
> 路径约定：`tasks/`、`memory/`、`skills/` 指目标项目 `agent-workflow/` 下的相对路径；报告目录按项目约定（kit 为根 `docs/`，无约定时用 `agent-workflow/reports/`）。

## 适用场景

- 每日 / 每周定时自省
- 同一类 bug 修过又复发，或长期绕过
- 技能/工作流使用中卡壳、误用、反复 handoff
- 想把 `memory/history` 里的一次性教训升级成技能里的硬闸

## 核心原则

1. **证据先于设计**：每个候选问题必须有可复核证据（文件:行、日期、命令输出）；无证据只进「待观察」，不进排序表。
2. **复发 > 单次**：优先「修过又复发」「一直绕过」；单次事故只有影响面足够大才入选。
3. **只改能自动执行的**：每条改进必须落到 SKILL.md 的步骤/硬闸/自检，或 `scripts/` 的可执行检查；不写口号。
4. **一次一处**：每个技能一次只加 1–2 条硬规则；规则膨胀到没人读等于没加。
5. **改完必验证**：技能里引用的命令要真跑；新技能 frontmatter 三件套齐全、能被路由命中。
6. **生命周期有证据**：技能状态由使用事件、任务结果和维护成本共同决定，不按行数或最近提交时间直接淘汰。

## 执行步骤

### Step 1：收料（按优先级）

1. `.dispatch/log.md`：G4、会话不醒/僵尸、假完成、降级 handoff
2. `agent-workflow/tasks/*/done/*.md`：最近 60 天，重点看「异常登记」「未落地」「待确认」
3. `agent-workflow/memory/history/*.md`：同类主题的过往结论（修复类先读过去修法）
4. `~/.memory/log.md` + `~/.memory/skills/*.md`：跨项目复发与个人技能页的「局限/未解决」
5. 当前技能 `scripts/` 与最近 `git log`：文档声称的改动是否真的落地

只读脚本：`scripts/mine.sh [仓库根] [记忆库]`，一次输出上面几类的计数与最近条目，不写文件。

### Step 2：建问题表

先读 `../memory/skill-proposals.md`：未决/已接受/已拒绝的提案带进本期，**同一主题沿用原 ID**；无新证据不得换个说法重提。新提案用 `SP-YYYYMMDD-NN`，每天最多 3 个。

| 问题 | 证据（文件:行/日期） | 频次/持续 | 分类 | 现有兜底 | 缺口 |
|---|---|---|---|---|---|

- 分类：**A** 已解决且有兜底 / **B** 修过又复发 / **C** 一直绕过 / **D** 流程摩擦
- 排序权重：复发次数 × 影响面 × 兜底缺口；同分优先「能自动检查」的

同时建立技能评估表：

| 技能 | 生命周期 | 触发次数 | 完成次数 | 摩擦/失败 | 用户提醒 | 返工/收益 | 下一次复审 |
|---|---|---:|---:|---:|---:|---|---|
| `<skill>` | active / experimental / deprecated / retired | `skill-usage.log` | `skill-usage.log` | `skill-usage.log` | 事件 note | 任务与报告证据 | frontmatter |

指标来源优先使用 `agent-workflow/tasks/skill-usage.log`，再用任务日志、验证记录和报告补充。数据不足时写「待观察」，不写成淘汰结论。

### Step 2.5：更新提案台账（强制）

- 台账文件：`../memory/skill-proposals.md`；状态与字段以文件头为准。
- 新提案取 `SP-YYYYMMDD-NN`；同主题只沿用旧 ID，并在「最近复提」列更新日期。
- 用户说「做/试」→ `accepted`，建任务并把任务号写进决议列；做完并验证 → `done`，补验证与 commit；说「不做」→ `rejected`；无回应 → `pending`。
- 报告必须有「台账更新」一行：新增哪些 ID、沿用了哪些 ID、哪些状态变化；未决项不得从报告里消失。

### Step 3：定改进落点（三选一）

1. **改旧技能**：在失败发生的那一步加硬闸（停止条件 / 证据要求 / 回滚点），不要只写进「原则」段。
2. **加可执行检查**：能脚本化的写成 `scripts/*.sh`，挂到现有 verify / check 流程；不能自动化的写成清单项。
3. **建新技能**：只在新问题域与现有技能不重叠时建；frontmatter 必须有 `name` / `description` / `whenToUse`，且 `whenToUse` 写触发语而不是内容摘要。

每周对每个技能做一次决策。仍有明确任务覆盖且结果稳定时保留。模型、harness、命令或仓库结构变化导致遵循率下降时适配。职责边界重叠时合并。已有替代方案时标记 `deprecated`，保留迁移提示并停止新增能力。完成退役条件后标记 `retired`，移出正常安装和路由目录并保留历史记录。

技能退役前必须确认没有唯一调用方，已有替代技能或需求已经消失，入口、测试和文档引用已清理，`retirement_reason` 与迁移路径已记录，并完成至少一个复审周期的 `deprecated` 缓冲。

### Step 4：实施与验证

- 技能源通过 `~/.agents/skills/*` 软链生效，修改仓库源后无需复制安装。安装入口或链接失效时再运行 `./install.sh`
- 真跑技能里引用的命令（至少 `--help` / `--dry-run`），把输出摘要留档
- 跑 `./agent-workflow/check_workflow.sh` 与 `awf status`
- 报告里写「改前证据 → 改后验证」，不能只写「已改」
- 记录技能事件：`awf skill-event <skill> --event trigger|complete|skip|friction|failure --note "..." [--task-id ID]`；收尾用 `complete`，卡壳用 `friction`。

### Step 5：报告模板

`docs/skill-evolution-YYYY-MM-DD.md`（或项目报告目录）：

1. **结论摘要**（3 条以内，先给判断）
2. **问题排序表**（Step 2，带证据）
3. **改动清单**（文件:行 + 改了什么 + 为什么）
4. **验证证据**（命令 + 输出摘要 + PASS/FAIL）
5. **提案台账更新**（新增/沿用 ID + 状态变化）
6. **未解决 / 待观察**（含原因与下一步；必须诚实留一条）
7. **明日候选**（最多 3 条，按优先级）

### Step 6：收尾

- 报告归档到项目报告目录
- 可复用结论 → `memory/history/<主题>_<YYYY-MM-DD>.md`
- 更新 `memory/skill-proposals.md`：当日提案、用户接受项的状态；accepted 链接任务，done 填验证与 commit
- 账本归档 → `awf status` → `check_workflow.sh` → 本地 commit（禁止 push）
- 有跨会话价值时做记忆库 digest

## 硬闸（防自嗨）

- 没有证据的问题不进排序表。
- 没有验证的改动不写「已解决」。
- 同一问题连续 2 轮改进仍复发 → 停止加规则，改为「搭可重复测试」或标 `blocked`。
- 报告必须有一条「本次没解决 / 没验证」的诚实条目。
- 同一提案无新证据不得重复提出；未决提案必须沿用台账 ID，不得换名重提。
- 不为了凑数新建技能；旧技能能加一条硬闸解决，就不新建。
- 没有使用事件或任务结果时，技能只能标记为 `experimental` 或「待观察」，不能直接标记 `deprecated` 或 `retired`。
- `deprecated` 技能必须填写 `successor` 或明确记录无替代方案，`retired` 技能必须完成引用清理和迁移验证。

## 自检清单

- [ ] 每个问题都有证据（文件:行/日期/命令），没有证据的移到「待观察」
- [ ] 改动落在步骤/硬闸/自检/脚本，不是「加强意识」
- [ ] 新技能 frontmatter 三件套齐全，`whenToUse` 可命中
- [ ] 技能引用的命令真跑过，失败也如实记录
- [ ] `check_workflow.sh` 通过、`awf status` 已刷新
- [ ] 报告含未解决项与明日候选
- [ ] 已读/写 `memory/skill-proposals.md`，报告列出新增/沿用 ID 与状态变化
- [ ] 技能评估包含触发、遵循、摩擦、结果和下一次复审时间
- [ ] 生命周期变化同步 frontmatter、迁移说明、测试和引用

## 无技能环境兜底

按 Step 1–6 手动推进：先列证据表，再挑「能自动检查」的一两条改进，验证后写报告。
