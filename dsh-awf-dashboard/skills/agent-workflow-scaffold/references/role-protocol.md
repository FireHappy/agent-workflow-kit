# 角色协议：Manager / Worker / Trigger Worker（DEV-263）

> 老板原话：「我们可以给我们的 worker 增加角色属性，例如我们可以暂时有 manager worker trigger worker，只负责任务开发，以及结果反馈，他不负责任务的协调，如果开发中遇到问题，他应该汇报给 manager 让他进行协调处理，trigger worker 你来补充下」。
>
> 本文是三类角色的共享契约：职责、禁止项、`[阻塞]` 报告与 Trigger 提案格式、流转与校验，
> 以及**协调分级 / 升级门槛**（§2.1，DEV-263 补充：不让所有事都收口到 Manager）。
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
| `manager` | Manager（调度方） | 分析需求、拆分、归属判断、派发、**接收升级事项**并协调 / 改派 / 改优先级、跟踪验收汇报；**唯一**可跨项目派发 / 改派 / 改优先级 / 拍板 | 不做具体开发（自执行需审批）；不接非升级的日常进展 / 普通协调 |
| `worker` | Worker | 只接单开发、验证、按回执格式反馈结果（回报发起方，默认 Manager）；自己任务的技术实现 / 测试 / 文档 / 修复自决；同项目内任务号 / 合并 / rebase / 文件范围冲突先用项目级 lead / 整合 owner / 分配器 / merge 锁，或 Worker 间直接沟通 | 不跨项目派活、不擅自改范围 / 优先级、不绕过 Manager 拍板；**升级门槛外不回报 Manager** |
| `trigger` | Trigger Worker | 监听外部 / 定时 / 事件触发源（cron、IM / DingTalk、告警、webhook、CI / PR、文件变化、巡检等），做校验、去重 / 幂等、防抖 / 限流，按触发源 / 目标项目 / 优先级**聚合成 digest 提案**；维护触发配置与触发日志；**可经 Manager 预配置的低风险路由规则自动开低风险任务票** | 不做开发、不直接派活、不改优先级 / 范围；不确定 / 高风险 / 跨项目 / 需老板拍板才升级 Manager |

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
   └─ Worker：接单 → 自决实现 / 验证（同项目冲突走项目级 lead / 整合 owner / 分配器 / merge 锁，或 Worker 间直接沟通）
        ├─ 完成 / 最终失败 ──► [回执] 回报发起方（默认 Manager）
        └─ 仅触发 §2.1 升级门槛 ──► 标准 [阻塞] 报告 ──► Manager 协调（澄清/改派/改优先级/拍板）→ 继续

Trigger 异常（触发源不可用、校验失败、去重异常、限流触发等）──► 回报 Manager（可附 [阻塞] 报告）
```

- **Manager 是唯一跨项目派发 / 改派 / 改优先级 / 拍板的一方**；Worker 与 Trigger Worker 不跨项目派活、不擅自改范围 / 优先级。同项目内协作按 §2.1，Worker 之间可直接沟通或走项目级 lead，不默认上报 Manager。
- Worker 的**结果反馈**按现有回执格式回报发起方（默认 Manager，`reports_to`）：目标项目任务 ID、改动、commit、验证输出、未验证点。
- Trigger 的**日常运行**（定时轮询、去重、触发日志）可自治；**任务立项 / 派发 / 优先级 / 范围**只由 Manager 决定，提案里的目标项目 / 验收 / 优先级**仅为建议**。
- 团队内（team-flow）队长可在已授权任务范围内做团队内分解与复核；跨项目派发、改派、改优先级仍只由 Manager，`worker_role` 的边界不变。

### 2.1 协调分级：升级门槛（DEV-263 补充）

**Manager 不是所有问题的默认协调者**。Worker / Trigger 先按下面分级处理，只有「升级到 Manager」的事项才占用 Manager：

| 级别 | 谁处理 | 范围 |
|---|---|---|
| L1 Worker 自决 | Worker 自己 | 自己任务的技术实现 / 测试 / 文档 / 修复 / 自行指定独立复核子 agent；同项目内任务号、文件范围、合并 / rebase 冲突优先由项目级 lead / 整合 owner / 分配器 / merge 锁或 Worker 间直接沟通协调 |
| L2 项目级 lead / 整合 owner | 该项目指定（可写进项目 AGENTS.md / 任务包） | 同项目多 Worker 之间的任务号分配、合并顺序、rebase 冲突、文件范围冲突；解决不了再升级 L3 |
| L3 升级到 Manager | Manager | ① 需求不清 / 范围 / 优先级 / 验收需拍板；② 跨项目冲突或协调；③ 外部资源 / 权限阻塞；④ 方案取舍需业务决策；⑤ 违背流程 / 风险；⑥ 项目内已无法解决 |

- Worker 只在**完成**、**最终失败**或**触发 L3 升级门槛**时回报 Manager；普通进展 / 回执 / 日常协调不刷 Manager。
- 升级 / 阻塞报告仍需带：**问题、已尝试、候选方案 / 建议、需谁决策**（`[阻塞]` 模板字段见 §3）。
- Manager 侧只保留**锚点 / 决策 / 验收**事项；不接常规进展、不接项目内日常协调。
- Trigger 聚合 / 批量化见 §4：按触发源 / 目标项目 / 优先级聚合 digest；可经 Manager **预配置**的低风险路由规则自动开低风险任务票；不确定 / 高风险 / 跨项目 / 需老板拍板才升级 Manager。

### 权限校验（`awf-peer`）

`awf-peer send` 先读**发起方 cwd 所在项目**（向上找 `agent-workflow/project.yaml`）的 `worker_role`：

| 发起方角色 | `awf-peer send`（派发） | `awf-peer send --report` |
|---|---|---|
| `manager` | 允许 | 允许 |
| `worker` | **拒绝**（提示：不派发、不协调、回报用 `[阻塞]` / 回执） | 仅当 `--project` 指向 `worker_role: manager` 的项目时允许（向 Manager 回报） |
| `trigger` | **拒绝**（提示：只向 Manager 提交提案） | 仅当 `--project` 指向 `worker_role: manager` 的项目时允许（向 Manager 提案） |
| 未填 / 无法识别 | 按 `worker` 处理（拒绝派发） | 同上 |

- 拒绝信息会说明角色、禁止项、应走的 `[阻塞]` 报告 / Trigger 提案模板、Manager 项目目录修正方法。
- `--report` 必须显式传 `<client>:<session_id>`（已有的 Manager 会话）；禁止与 `--worker` / `--pool` 同用（那会变成真正派发，非 Manager 角色一律拒绝）。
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

Worker 仅在**触发 §2.1 的升级门槛**（需求不清 / 范围 / 优先级 / 验收需拍板、跨项目冲突、外部资源 / 权限阻塞、方案取舍需业务决策、违背流程 / 风险、项目内已无法解决）时按下面格式回报 Manager。**同项目内的技术实现 / 任务号 / 合并 / rebase / 文件范围冲突**先自决或走项目级 lead / 整合 owner / 分配器 / merge 锁 / Worker 间直接沟通，不默认上报 Manager；也不得自己越过 Manager 做跨项目 / 需老板拍板的决定。报告必须带：**问题、已尝试、候选方案 / 建议、需谁决策**。

```md
[阻塞] <一句话问题 / 阻塞点>

- 任务：<目标项目任务 ID / 票据 / worktree 分支>
- 类型：需求不清 | 依赖冲突 | 权限 | 方案取舍 | 其他
- 问题（事实）：<证据：命令 / 输出 / 文件:行号 / 链接>
- 已尝试：<已做过什么、为什么走不通>
- 候选方案 / 建议：<A / B 及取舍；没有就写「无」>
- 需谁决策：<Manager / 老板 / 外部资源方 / 项目 lead 等；要决定什么、需要什么资源>
- 影响：<不处理会卡住什么、时间敏感度>
- 回报对象：<Manager 会话 / caller>
```

- 可复制模板：`blocked-report.template.md`（同目录）。
- 机器可读 schema：`blocked-report.schema.json`（`kind: "blocked"`；`blocker_type` 枚举同上；
  `facts` 至少 1 条；`reported_to` 必填）。
- 字段映射：问题 = `summary` + `facts`；已尝试 = `attempted`；候选方案 / 建议 = `options`；需谁决策 = `ask_manager`。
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

**聚合 / 批量化（优先于逐条上报）**：Trigger Worker 按**触发源 / 目标项目 / 优先级**聚合为 digest，不把每条事件单独抛 Manager。用可选字段 `aggregation` 记录：`group_key`（聚合键）、`count`、`trigger_ids`（同组触发 ID）。一次 digest 只提交一条提案；组内其余事件留在触发日志。

**风险分级与自动路由**：可选 `risk`（`low|medium|high`）与 `auto_route`（`rule_id` + `decision`）。Manager 可**预配置**低风险路由规则：仅 `risk: low` 且命中已配置 `rule_id` 时，Trigger 可按规则建低风险任务票 / 路由（`decision: "auto_task"`）；不确定 / 高风险 / 跨项目 / 需老板拍板的，一律 `decision: "manager_decision"` 升级 Manager。`auto_route` 只是按 Manager 既有授权执行，Trigger Worker 仍不改优先级 / 范围、不直接派活。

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
