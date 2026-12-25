# 角色协议：Manager / Worker / Trigger Worker（DEV-263）

> 老板原话：「我们可以给我们的 worker 增加角色属性，例如我们可以暂时有 manager worker trigger worker，只负责任务开发，以及结果反馈，他不负责任务的协调，如果开发中遇到问题，他应该汇报给 manager 让他进行协调处理，trigger worker 你来补充下」。
>
> 本文是三类角色的共享契约：职责、禁止项、`[阻塞]` 报告与 Trigger 提案格式、流转与校验。
> 由 `agent-workflow-scaffold` 的 `role-protocol.md` 统一维护，并在
> `AGENTS.md.tmpl`、`agent-dispatch` / `team-flow` / `agent-workflow-scaffold` 技能、
> `workflow-contract.md` 与各项目 `AGENTS.md` 中引用（不重复定义）。

## 1. 角色元数据（唯一事实源：`agent-workflow/project.yaml`）

```yaml
# 角色类型：manager | worker | trigger；不填 / 空值 = worker（存量项目兼容）
worker_role: worker
# 可选：回报对象，目前只允许 manager；不填默认 manager
reports_to: manager
```

| worker_role | 名称 | 一句话职责 | 禁止 |
|---|---|---|---|
| `manager` | Manager（调度方） | 分析需求、拆分、归属判断、派发、协调冲突阻塞、跟踪验收汇报；**唯一**可协调 / 改派 / 改优先级 / 派发 | 不做具体开发（自执行需审批） |
| `worker` | Worker | 只接单开发、验证、按回执格式反馈结果（回报发起方，默认 Manager） | 不派活、不协调其他 Worker、不自改范围 / 优先级；不得绕过 Manager 做取舍 |
| `trigger` | Trigger Worker | 监听外部 / 定时 / 事件触发源（cron、IM / DingTalk、告警、webhook、CI / PR、文件变化、巡检等），做校验、去重 / 幂等、防抖 / 限流，生成标准化任务提案上报 Manager 决策；维护触发配置与触发日志 | 不做开发、不直接派活、不改优先级 / 范围；异常只回报 Manager |

- **未填 `worker_role` 的存量项目视作 `worker`**（`awf projects` / `awf find` / `awf-peer role` 一致）。
- `awf check` 校验：`worker_role` 只允许 `manager|worker|trigger`；`reports_to` 目前只允许 `manager`，非法值 FAIL。
- 展示（保留 `role` 描述 / worker 名牌）：`awf projects` 增「角色类型」列；`awf find` 输出
  `id<TAB>路径<TAB>角色<TAB>角色类型`（第 3 列仍是 role 描述，兼容旧消费方）；工会
  `~/.agents/AGENTS.md` 表格增「角色类型」列。
- 可执行查询：`awf-peer role [--project <dir>] [--json]` 返回 `worker_role` / `reports_to` /
  `caller_worker_role` / `dispatch_allowed`（退出码 1 = 值非法）。

### 三个示例

```yaml
# agent-manager：唯一协调方，可派发
worker_role: manager
```

```yaml
# default-worker：Manager 专属兜底 Worker，只接单开发并回报 Manager
worker_role: worker
reports_to: manager
```

```yaml
# trigger-worker（Trigger Worker）：只向 Manager 提交任务提案
worker_role: trigger
reports_to: manager
```

`default-worker.json` 等 Worker 配置同步标注：

```json
{
  "name": "default-worker",
  "worker_role": "worker",
  "reports_to": "manager"
}
```

> 各项目实际配置（`agent-manager` 的 `project.yaml` / `default-worker.json`、trigger 项目）由各自
> 项目的 Owner 维护；本仓库只提供规范与示例（kit 是 Worker，不能替其他项目改文件）。

## 2. 流转

```
触发源(cron/IM/告警/webhook/CI/PR/文件/巡检)
   └─ Trigger Worker：校验 → 去重/幂等 → 防抖/限流 → 触发日志
        └─ 标准 Trigger 提案 ──► Manager 决策（采纳/驳回/延后）
                                      └─ 采纳后由 Manager 派发给 Worker

Manager：分析需求 → 拆分/归属判断 → 派发 Worker → 跟踪 → 验收汇报
   └─ Worker：接单 → 开发/验证 → 按回执格式回报（改动 / commit / 验证输出 / 未验证点）
        └─ 遇需求不清 / 依赖冲突 / 权限 / 方案取舍
              └─ 标准 [阻塞] 报告 ──► Manager 协调（澄清/改派/改优先级/拍板）→ 继续
                                      （Worker 不自行协调其他 Worker、不自改范围/优先级）

Trigger 异常（触发源不可用、校验失败、去重异常、限流触发等）──► 回报 Manager（可附 [阻塞] 报告）
```

- **Manager 是唯一派发 / 协调 / 改派 / 改优先级的一方**；Worker 与 Trigger Worker 只向 Manager 回报 / 提案。
- Worker 的**结果反馈**按现有回执格式回报发起方（默认 Manager，`reports_to`）：目标项目任务 ID、改动、commit、验证输出、未验证点。
- Trigger 的**日常运行**（定时轮询、去重、触发日志）可自治；**任务立项 / 派发 / 优先级 / 范围**只由 Manager 决定，提案里的目标项目 / 验收 / 优先级**仅为建议**。
- 团队内（team-flow）队长可在已授权任务范围内做团队内分解与复核；跨项目派发、改派、改优先级仍只由 Manager，`worker_role` 的边界不变。

### 权限校验（`awf-peer`）

`awf-peer send` 先读**发起方 cwd 所在项目**（向上找 `agent-workflow/project.yaml`）的 `worker_role`：

| 发起方角色 | `awf-peer send`（派发） | `awf-peer send --report` |
|---|---|---|
| `manager` | 允许 | 允许 |
| `worker` | **拒绝**（提示：不派发、不协调、回报用 `[阻塞]` / 回执） | 仅当 `--project` 指向 `worker_role: manager` 的项目时允许（向 Manager 回报） |
| `trigger` | **拒绝**（提示：只向 Manager 提交提案） | 仅当 `--project` 指向 `worker_role: manager` 的项目时允许（向 Manager 提案） |
| 未填 / 无法识别 | 按 `worker` 处理（拒绝派发） | 同上 |

- 拒绝信息会说明角色、禁止项、应走的 `[阻塞]` 报告 / Trigger 提案模板、Manager 项目目录修正方法。
- 自动回传（Worker 结果回执）走 `awf-peer` 内部回投，不经 `send` 门禁。
- 紧急迁移逃生口 `AWF_PEER_ROLE_GATE=0` 仅跳过门禁并 stderr 警告（不推荐、需 Manager 同意）。
- 若发起项目确为 Manager：在它的 `agent-workflow/project.yaml` 写 `worker_role: manager`。

命令示例（`send` 的目标会话必填；`--no-reply` 只发送、不挂回传 watcher）：

```sh
# Worker / Trigger 向 Manager 回报（cwd = 自己的项目；--project 指向 manager 项目）
awf-peer send --report --no-reply --project ~/Documents/GitHub/agent-manager \
  dsh:<manager-session> "[阻塞] <一句话阻塞点> …"
# Manager 正常派发（cwd = manager 项目，worker_role: manager）
awf-peer send --pool "<任务包>" --project <目标项目目录>
# 查角色：worker_role / reports_to / caller_worker_role / dispatch_allowed
awf-peer role --project . --json
```

## 3. 标准 `[阻塞]` 报告（Worker → Manager）

Worker 遇到**需求不清 / 依赖冲突 / 权限 / 方案取舍**（或任何需要协调的阻塞）时，**不要自己拍板或找其他 Worker 协调**，按下面格式回报 Manager：

```md
[阻塞] <一句话阻塞点>

- 任务：<目标项目任务 ID / 票据 / worktree 分支>
- 类型：需求不清 | 依赖冲突 | 权限 | 方案取舍 | 其他
- 事实：<证据：命令 / 输出 / 文件:行号 / 链接>
- 已尝试：<已做过什么、为什么走不通>
- 需要 Manager 协调：<要谁决定什么、需要什么资源>
- 备选方案：<A / B 及取舍；没有就写「无」>
- 影响：<不处理会卡住什么、时间敏感度>
- 回报对象：<Manager 会话 / caller>
```

- 可复制模板：`blocked-report.template.md`（同目录）。
- 机器可读 schema：`blocked-report.schema.json`（`kind: "blocked"`；`blocker_type` 枚举同上；
  `facts` 至少 1 条；`reported_to` 必填）。
- 报告发出后保持原状态等待 Manager 裁决；期间只做 Manager 已授权的范围内工作，不擅自换方案、改范围或改优先级。

### 结果回执（Worker → 发起方 / Manager）

```md
[回执] <任务 ID> <完成 | 部分完成 | 失败>
- 改动：<文件 / 范围>
- commit：<本地 commit hash（不 push）>
- 验证输出：<命令 + 结果摘要>
- 未验证点 / 遗留：<…>
```

## 4. Trigger 任务提案（Trigger Worker → Manager）

Trigger Worker 校验、去重 / 幂等、防抖 / 限流后，向 Manager 提交标准化**建议**（不是派发、不是决策）：

必填字段：

| 字段 | 含义 |
|---|---|
| `schema_version` | 固定 `"1"` |
| `trigger_id` | 触发 ID（同一次触发唯一，幂等键） |
| `source` | 来源：`type`（cron / im / dingtalk / alert / webhook / ci / pr / file / patrol / other）+ `name`（必填）+ `ref`（可选原始链接 / 事件 ID） |
| `raw_content` | 原始内容（保留原文；敏感信息可脱敏后附注） |
| `occurred_at` | 事件发生时间（ISO 8601） |
| `dedupe_key` | 去重键（同键在窗口内只提一次） |
| `validation` | `passed`（boolean）+ `checks`（至少 1 条校验记录） |
| `suggestion` | **仅建议**：`target_project`、`acceptance_criteria`（至少 1 条）、`priority`（P0\|P1\|P2\|P3）、`rationale` |
| `expected_response_by` | 期望 Manager 响应时限（ISO 8601 截止时间） |

常用可选字段：`title`、`triggered_at`、`status`（固定 `"proposed"`）、`dedupe`（`window_seconds` / `occurrences` / `suppressed_count`）。

- JSON Schema：`trigger-proposal.schema.json`（draft 2020-12）。
- 示例：`trigger-proposal.example.json`。
- `suggestion` 中的目标项目 / 验收 / 优先级 **只是建议**，由 Manager 决策派发；Trigger Worker 不改优先级 / 范围、不直接派活。
- 提案被采纳前不进入任务账本（由 Manager 建任务 / 派发）；去重窗口内重复触发只留触发日志，不重复提交提案。
- 异常（触发源不可用、校验失败、限流命中、触发日志写入失败等）回报 Manager；阻塞可按 §3 的 `[阻塞]` 报告附加 `trigger_id`。

## 5. 共享落点（改角色协议时同步）

- 脚手架模板：`project.yaml.tmpl`（`worker_role` / `reports_to` 字段与三示例）、`AGENTS.md.tmpl`（角色节）。
- 技能：`agent-dispatch`（派发门禁、`--report`、`role`）、`team-flow`（队长 / Worker 边界）、`agent-workflow-scaffold`（初始化与校验）。
- 共享契约：`references/workflow-contract.md`（角色协议入口）。
- 文档：根 `README.md`、`docs/design.md`、`agent-workflow/README.md`（kit 生成副本）。
- 测试：`test/smoke.sh`（元数据解析 / 展示 / 校验 / 默认 worker / 模板）、
  `dsh-awf-dashboard/test/awf-peer.test.js`（角色门禁 / `--report` / `role` 子命令）、
  `dsh-awf-dashboard/test/role-protocol.test.js`（schemas 与示例）。
