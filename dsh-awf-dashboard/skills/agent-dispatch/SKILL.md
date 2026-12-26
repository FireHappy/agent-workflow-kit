---
name: agent-dispatch
description: agent-workflow 统一派发技能：已有会话/Worker 派发 awf-peer（OpenCode/DSH/Codex/Claude Code，按客户端优先级路由）+ 一次性 Claude Code CLI（claude-run）+ Codex CLI（codex-run）。
whenToUse: 需要把任务交给另一个项目/仓库、另一个客户端会话或常驻 Worker，或派给本机 Claude Code / Codex CLI 执行、复核、识图时——自动加载本技能。
lifecycle: active
owner: agent-workflow-kit
introduced: 2026-12-25
last_reviewed: 2026-12-25
review_after: 2027-03-25
successor: null
retirement_reason: null
metrics: trigger_rate, dispatch_success_rate, verification_catch_rate, avg_tokens
---

# agent-workflow · 统一派发（技能）

一个技能覆盖所有派发通道，先选通道，再执行：

| 场景 | 通道 |
|---|---|
| 目标项目已有常驻 Worker / 会话（OpenCode / DSH / Codex / Claude Code 后台会话） | `awf-peer` |
| 需要 Claude Code 一次性执行、分析、独立复核 | `claude-run` |
| 需要 Codex CLI 一次性执行、第二意见、读图/识图 | `codex-run` |

**原则**：直接、可追踪、结果可核验；不写票据，不设多级回执门禁。写操作必须显式指定可写模式；默认只读。

脚本目录：`${AGENTS_HOME:-$HOME/.agents}/skills/agent-dispatch/scripts/`

```sh
DISPATCH="${AGENTS_HOME:-$HOME/.agents}/skills/agent-dispatch/scripts"
```

## 零、角色与派发权限（DEV-263）

角色由**发起方 cwd 项目**的 `agent-workflow/project.yaml` 决定：`worker_role: manager|worker|trigger`（未填 / 空 = worker），可选 `reports_to: manager`。完整协议与模板（`[阻塞]` 报告 / Trigger 提案 schema）见 `~/.agents/skills/agent-workflow-scaffold/references/role-protocol.md`。

| 角色 | 可以 | 禁止 |
|---|---|---|
| **Manager** (`manager`) | 分析需求、拆分、归属判断、派发、**接收升级事项**并协调 / 改派 / 改优先级、跟踪验收汇报（**唯一**跨项目派发 / 拍板） | 不做具体开发（自执行需审批）；不接非升级的日常进展 / 普通协调 |
| **Worker** (`worker`) | 接单开发、验证、按回执格式回报发起方（默认 Manager）；同项目内实现 / 测试 / 文档 / 修复自决，任务号 / 合并 / rebase / 文件范围冲突先走项目级 lead / 整合 owner / 分配器 / merge 锁或 Worker 间直接沟通 | 不跨项目派活、不自改范围 / 优先级、不绕过 Manager 拍板；**升级门槛外不回报 Manager** |
| **Trigger Worker** (`trigger`) | 监听触发源（cron / IM / 告警 / webhook / CI / PR / 文件 / 巡检等），校验、去重 / 幂等、防抖 / 限流，按触发源 / 目标项目 / 优先级**聚合成 digest 提案**，维护触发配置与触发日志；可经 Manager 预配置低风险路由规则自动开低风险任务票 | 不做开发、不直接派发、不改优先级 / 范围；不确定 / 高风险 / 跨项目 / 需老板拍板才升级 Manager |

- **协调分级（role-protocol §2.1）**：Manager 不是所有问题的默认协调者。Worker 自决自己任务的技术实现 / 测试 / 文档 / 修复；同项目任务号 / 合并 / rebase / 文件范围冲突先走项目级 lead / 整合 owner / 分配器 / merge 锁或 Worker 间直接沟通。**仅**需求不清 / 范围 / 优先级 / 验收需拍板、跨项目冲突、外部资源 / 权限阻塞、方案取舍需业务决策、违背流程 / 风险、项目内已无法解决 → 标准 **`[阻塞]` 报告**回报 Manager（问题 / 已尝试 / 候选方案 / 需谁决策）。普通进展 / 回执不刷 Manager。模板 `references/blocked-report.template.md`（机器可读 `blocked-report.schema.json`）。
- Trigger Worker 只向 Manager 提交**提案**（建议目标项目 / 验收 / 优先级 / 期望响应时限**仅为建议**）：`references/trigger-proposal.schema.json` + `trigger-proposal.example.json`。**按触发源 / 目标项目 / 优先级聚合 digest**（`aggregation`），不逐条抛 Manager；仅 `risk: low` 且命中 Manager 预配置 `auto_route.rule_id` 才可按规则自动开低风险任务票（`decision: auto_task`），不确定 / 高风险 / 跨项目 / 需老板拍板 → `manager_decision` 升级 Manager。
- **`awf-peer send` 默认角色门禁**：发起方 `worker_role` 非 `manager` → 拒绝派发并提示走 `[阻塞]` 报告 / Trigger 提案。Worker / Trigger 回报 Manager 用 `awf-peer send --report --no-reply --project <Manager 项目目录> dsh:<Manager 会话> "<[阻塞] 报告 / 提案>"`（`--report` 只允许指向 `worker_role: manager` 的项目）；Manager 项目须在其 `project.yaml` 写 `worker_role: manager`。自动回传的 Worker 回执不受门禁影响。
- 查看角色：`"$DISPATCH/awf-peer" role --project . --json` → `worker_role` / `reports_to` / `dispatch_allowed`。
- 迁移应急：`AWF_PEER_ROLE_GATE=0` 跳过门禁（stderr 警告，仅 Manager 同意时）。

## 一、已有会话 / Worker：awf-peer

直接向 OpenCode / DSH / Codex / Claude Code 的已有会话派发（Claude Code 使用 `claude --bg` 后台会话），任务按 `task_id` 持久化在 `~/.agents/.awf-peer/`（`AWF_PEER_HOME` 可覆盖），可异步也可等待结果。

```sh
# 列出当前项目四个客户端的会话（含状态）
"$DISPATCH/awf-peer" list --project .

# 明确指定会话派发（默认异步，返回 task_id）
"$DISPATCH/awf-peer" send opencode:ses_xxx "修复 xxx 并补测试"

# 按 Worker 自动选会话（匹配标题/session id，按优先级选空闲绑定）
"$DISPATCH/awf-peer" send --worker codex-pet "review 最近的修改" --project ~/Documents/GitHub/codex-pet-for-dsh

# 复用已有常驻会话时顺手改标题，说明它现在负责什么
"$DISPATCH/awf-peer" send --worker dsh-worker "继续处理 xxx" --title "[awf] xxx 验收" --project ~/Documents/GitHub/xxx

# 看项目级 [awf] 会话复用池；有 idle 就用 send --pool 自动复用（无需手挑 session）
# --client 默认 dsh，可选 opencode / codex / claude：四个客户端同一套池规则（池来源走各自适配层）
"$DISPATCH/awf-peer" pool --project ~/Documents/GitHub/xxx --client dsh   # 显示 ctx 占用、阈值、可复用/上限
"$DISPATCH/awf-peer" send --pool "<任务包正文>" --project ~/Documents/GitHub/xxx --sender agent-manager --client dsh
# 池内全 busy 且未满 5：自动新建 [awf] 会话并派发；满 5 才 --pool-wait 等空闲（默认 300s；0 不等）；ctx 到回收线自动归档旧 idle 再新建
# 同样的池规则对 OpenCode / Codex / Claude Code 生效：--client opencode / --client codex / --client claude

# 等结果 / 读最近消息 / 看派发任务
"$DISPATCH/awf-peer" wait p-20261224-xxxxxx --timeout 600
"$DISPATCH/awf-peer" read dsh:session-xxx --last 5
"$DISPATCH/awf-peer" status p-20261224-xxxxxx
```

- 目标格式：`opencode:<session id>` / `dsh:<session id>` / `codex:<thread id>` / `claude:<session id>`（Claude Code 接受完整 sessionId、agents 短 id 或唯一 ≥8 位前缀，落盘统一为完整 id）
- Worker 路由优先级（同一 Worker 可能跨多个客户端，只选一个空闲会话执行）：
  - OpenCode 发起：OpenCode → DSH → Codex → Claude Code
  - DSH 发起：DSH → OpenCode → Codex → Claude Code
  - Claude Code 发起：Claude Code → DSH → OpenCode → Codex
  - 其他/无法判断来源（含 Codex 发起）：DSH → OpenCode → Codex → Claude Code
- 可用 `AWF_PEER_CALLER=opencode|dsh|codex|claude` 指定来源，`AWF_PEER_PRIORITY` 覆盖顺序；`--worker` 路由时 OpenCode 来源会跳过当前会话自身，避免派给自己（池快照的 `skipped_self` 另对 DSH / Claude Code 排除当前会话自身）
- 适配器：
  - OpenCode：`opencode run --session` + `opencode api`（活跃状态、消息）
  - DSH：GUI Web RPC（自动发现端口 + 凭证自签 cookie；`session/list`、`session/page`、`session/prompt`）
  - Codex：`codex exec resume` + `~/.codex/sessions` 读取，结果从 `-o` 文件返回
- Claude Code：`~/.claude/projects/<encoded-cwd>/<sessionId>.jsonl` 读转录（cwd / 标题 / usage / user / assistant 消息）、`claude agents --json --all` 判后台会话运行态；发送 `claude --bg --resume <sessionId>`，新建 `claude --bg --name <标题>`。Claude CLI 没有向运行中会话追加消息的接口（`reply=False`），且对仍在 agents 列表中的 idle 会话 `--resume` 会复制成新 sessionId → awf-peer 先 `claude stop <short>` 再 `--bg --resume` 保持同一会话；busy 直接拒绝占用
- 客户端自启：`send --worker` 解析目标客户端失败时，DSH（打开 App）/ OpenCode（`opencode service start`）默认自动启动并轮询就绪（默认 45s）后继续查找；只对支持启动的客户端生效且每次选派只启动一次（Claude Code 暂不自动启动，但本地转录可 `list` / 派发）。`AWF_PEER_AUTOSTART=0` 关闭，`AWF_PEER_START_TIMEOUT` 调等待，`AWF_PEER_<CLIENT>_START_CMD` 覆盖启动命令；`list` 不启动客户端
- 复用会话标题：`--title` **只允许与 `--worker` / `--pool` 搭配，用于向 Worker 派发时复用/新建 Worker 会话**，在发 prompt 前先更新该 Worker 会话的标题（DSH `session/rename`、OpenCode `PATCH /api/session/{id}`、Codex `codex app-server` 的 `thread/name/set`、Claude Code `claude --bg --resume <sid> --name <标题>`），`task.title` 会落盘。常驻 Worker 被拿来做新任务时用能说明用途的标题，后续按标题找才不会认错。**回执/回复/直接 `send <client>:<session_id>` 绝不传 `--title`**：直接目标带 `--title` 会明确报错且不改标题；自动回传路径不带 title 改名。
- DSH 工作区归属：发送前用 `workspace/create` 校验目标会话是否在该项目的 DSH 项目工作区里；不在时尝试 `workspace/attachSession`，当前 DSH 不支持该 RPC 就直接报错并保持零 prompt（`DSH 会话 ... 是项目 ... 的「未分组」会话`）。不会直接改运行中的 `workspace.json`；请先在 DSH 把该会话加入工作区，或重启 DSH 让其归组后再派发。
- 结果回传：`send` 默认把任务完成/失败/等待超时的结果（task_id、状态、摘要）回传到发起会话（自动识别 `DSH_SESSION_ID` / `OPENCODE_SESSION_ID` / `CODEX_THREAD_ID`；Claude Code 有 `CLAUDE_SESSION_ID` / `CLAUDE_CODE_SESSION_ID`，但**无回传接口，见下方能力边界，发起方必须 `--no-reply`**）；`--reply-to <client>:<session>` 可覆盖，`--no-reply` 关闭。异步派发由 watcher 回传（`AWF_PEER_WATCH_TIMEOUT`，默认 3600s）；同一 task+状态幂等，只回发起会话，不误投同项目的其他会话
- **等待超时不是任务终态**：`--wait` / `wait` 退出码 2 只表示调用方停止等待，任务仍显示 `running`；回传先发「等待超时」，之后继续做轻量 late-completion 监视（`AWF_PEER_LATE_WATCH_TIMEOUT`，默认 3600s，`0` 关闭；异步 send 的 watcher 和 `--wait` 超时后都适用）：目标真正完成 / 失败时补发最终回传，迟到终态记在 `task.late_completion`。也可随时 `awf-peer status <task_id>` 或 `awf-peer wait <task_id>` 主动探测并补发。等待超时与最终 `done` / `error` 各自幂等；超时后真正失败只回 `error`，不会冒充 `done`。
- `AWF_PEER_WAIT_TIMEOUT` 只控制同步 `send --wait`、`wait` 和 watcher 首段等待默认值（1800s）；`AWF_PEER_WATCH_TIMEOUT` 控制异步 send watcher 首段等待（默认 3600s）；`AWF_PEER_LATE_WATCH_TIMEOUT` 控制首段超时后的轻量监视窗口。
- `send` 默认异步，`--wait` 同步；退出码：`0` 成功 / `1` 失败 / `2` 超时
- 会话保持独立；不要把任务同时派给同一 Worker 的多个客户端绑定

### 项目级 [awf] 会话复用池（`pool` / `send --pool`）

跨项目派发不需要（也不应该）由 Manager 手挑具体 session：每个项目自己的历史 `[awf]` 会话就是它的复用池。

- **池的判定**（`awf-peer pool --project <目录> [--client dsh|opencode|codex|claude]`）：**当前 `--client` 这个客户端**在目标项目里「会话目录 / cwd 属于目标项目、标题以 `[awf]` 开头、未归档、不是当前会话自身」的会话。历史派发者段（`[im]` / `[uxrsample]` / `[rokidsystemcomponent]` …）不影响。`--client` 默认 `dsh`；`pool` / `send --pool` 都用它选客户端。**池按 (client, project) 各算各的：一个快照只含该客户端，不合并其它客户端**。池快照分桶：idle / running / claimed / ungrouped / archived / skipped_self；`pool_total` = 该客户端在目标项目下的未归档 [awf] 会话总数（含 ungrouped / skipped_self，只排除 archived），`reusable_total` = idle + running + claimed（可调度候选）。
- **各客户端池来源（适配层）**：
  - **DSH**：`session/list`（cwd 过滤）+ DSH 项目工作区 `sessionIds` 归组（不在 → `ungrouped` 桶）；归档读 `$DSH_HOME/storages/workspace.json` → `global.archivedSessionIds`（DSH 只在 `workspace/follow` 流里暴露归档集）；running 看会话行 `running`；改标题 `session/rename`；新建 `session/create {workspaceId}`；归档 `workspace/archiveSession`；ctx 用 `session/projections` 的 `contextPressure`（`pressureTokens` / `projectedTokens` / `contextWindow`）。
  - **OpenCode**：`GET /api/session?limit=200`（不带 directory：全量拉取后按 realpath 归属过滤，避免 symlink 项目漏会话；`cursor` 是对象 `{previous,next}` 取 `next` 翻页；含归档，按 `time.archived` 判档；有 `parentID` 的子会话忽略）；running 看 `GET /api/session/active`；改标题 / 归档 `PATCH /api/session/{id}`（`{title}` / `{archived:true}`）；ctx 看 `GET /api/experimental/session/{id}/context/usage`（`estimatedTotal` / `window.limit`）；新建 `POST /api/session`（`title` + `location.directory`）。
  - **Codex**：`$CODEX_HOME/state_5.sqlite` 的 `threads` 表（`id` / `name` / `cwd` / `archived` / `rollout_path` / `updated_at`）；running 看该会话 rollout 最后事件（`task_started` 类 → running）；改标题走 `codex app-server` JSON-RPC `thread/name/set`（`{threadId, name}`）；新建 `thread/start`（`{cwd}`，再改名）；归档 `codex archive <id>`；ctx 看 rollout 最近 `token_count` 的 `last_token_usage.total_tokens` / `model_context_window`。
  - **Claude Code**：只扫 `$CLAUDE_CONFIG_DIR/projects/<encoded-cwd>/<sessionId>.jsonl` 的顶层会话转录（`AWF_CLAUDE_HOME` 可覆盖，默认 `~/.claude`），`cwd` 判项目归属，标题取最近 `custom-title` / `agent-name` / `slug`；`claude agents --json --all` 的 `status=busy` 判 running。发送时用 `claude --bg --resume <sid> --name <标题>` 落地 `--title`；新建 `claude --bg --name <标题>`（无 prompt，返回 idle 后台会话）；归档没有原生接口——`awf-peer` 记 `$AWF_PEER_HOME/claude-archived.json` 并 `claude stop`（若在册）+ `claude rm <short>`（转录保留，仍在磁盘但不再选）。ctx 取转录最新 assistant `message.usage`（`input_tokens` + `cache_creation_input_tokens` + `cache_read_input_tokens`）；**CLI 转录没有 `contextWindow` 字段**，窗口按模型名启发式（`claude-*` 200k，`[1m]` / 未知模型 1M，`AWF_CLAUDE_CONTEXT_WINDOW` 可覆盖）并标 `estimated: true`。
- **自动复用**（`send --pool "<任务包正文>" --project <目录> [--client <客户端>]`）：自动挑 `updated_at` 最新的健康空闲会话 → 先把标题改成 `[awf] [当前派发者] [任务短标题]`（各客户端适配层）→ 再派发任务包。派发者默认取任务包的「派发者：」行，否则取当前目录名，可用 `--sender` 覆盖；短标题默认取「任务：」行 / Markdown 标题 / 首行，可用 `--title` 覆盖（显式 `[awf]…` 原样使用）。`task.pool` 落盘 `sender` / `title` / `previous_title` / `workspace_id`（DSH 有）/ `claim` / `created` / `archived`。
- **不重复占用**：`running` 的会话永不被选中、也不会被改名占用；派发后客户端 `running` 尚未翻转的，写本地 claim（`$AWF_PEER_HOME/pool_claims.json`，TTL `AWF_PEER_POOL_CLAIM_TTL` 默认 120s）挡住下一次选取；任务 `done` / `error` 才释放 claim；等待超时仍是 `status=running`，保持 claim 到 TTL。同一项目的池选取用文件锁串行，两个并发派发不会命中同一个 idle 会话。
- **上下文健康（ctx）**：`list` / `pool` 与 `--json` 都给出上下文占用，统一成 `pressureTokens` / `contextWindow`（DSH `contextPressure`；OpenCode context usage 的 `estimatedTotal` / `window.limit`；Codex `token_count` 的 `last_token_usage.total_tokens` / `model_context_window`；Claude Code 转录 assistant usage 的 input + cache tokens，窗口是启发式估算并标 `estimated`）。默认阈值：告警 ≥70%、回收 ≥80%，或 `projectedTokens + 任务包估算` ≥ 窗口 ×（1 − 15% 安全余量）→ reclaim。可用 `AWF_PEER_CONTEXT_WARN` / `AWF_PEER_CONTEXT_RECLAIM` / `AWF_PEER_CONTEXT_SAFETY_MARGIN` 或 `$AWF_PEER_HOME/config.json` 的 `contextWarnPercent` / `contextReclaimPercent` / `contextSafetyMarginPercent` 覆盖。
- **复用顺序**：先选健康 idle（`ok` 优先于 `warn`，同档 `updated_at` 新的优先）→ 改名 → 派发。若只剩 `reclaim` 的 idle（过长/超余量）：先归档它（DSH `workspace/archiveSession` / OpenCode `PATCH archived:true` / Codex `codex archive` / Claude Code `claude stop` + `rm` + 本地退役记账）→ 按客户端新建 `[awf]` 会话（DSH `session/create {workspaceId}`；OpenCode `POST /api/session`；Codex `thread/start`；Claude Code `claude --bg --name <标题>`）→ 改名 → 派发（`task.pool.created=true`，`task.pool.archived` 记归档 id）。
- **上限 5 是 per (client, project)：每个客户端在同一项目各 5 个，不是跨客户端合计 5**（老板 2026-12-26 明确：「每个 agent 同一个项目的会话数量上限是 5 不是总的」）。`pool_total` = 该 `--client` 在目标项目下的所有未归档 `[awf]` 会话（含 idle / running / claimed / ungrouped / skipped_self；只排除 archived），用于上限判断；`reusable_total` = idle + running + claimed，用于可调度候选。超过 5 时先归档过线/最旧的 idle 直到 ≤5（`AWF_PEER_POOL_LIMIT` / config `poolLimit` 可覆盖，默认 5）。**空闲不足时：无健康 idle 且 `pool_total < limit` → 自动新建一个 `[awf]` 会话并派发（`task.pool.created=true`）；`pool_total >= limit` → 满 5，才等待空闲**（不新建第 6 个）；archived 绝不计入、绝不复用。**各客户端独立计数、独立新建/等待：DSH 在同一项目已有 5 个非归档 [awf] 不挡 OpenCode / Codex / Claude Code 在该项目复用或新建自己的会话，反之亦然；不会把多个客户端的会话合并成一个总数 5 的池**。
- **无 idle**（没有 idle 会话：池空 / 全 busy / 都已归档 / 未归组）：若 `pool_total < limit` → 新建 `[awf]` 会话直接派发（不等待）；若 `pool_total >= limit`（满 5）→ 按 `--pool-wait` 等空闲（`--wait` 时默认取 `--timeout`；`0` 不等），等到就复用；超时退出码 1，stderr 给候选（`running` / `claimed` / `ungrouped` 各是谁，以及 `archived` 名单）；`--json` 时 stdout 给 `{"ok": false, "reason": "no-idle", "pool": {...}}`（含 `idle` / `running` / `claimed` / `ungrouped` / `archived` / `skipped_self` 桶、`pool_total` 与 `reusable_total`）；若池已满 5 且只剩 ungrouped → `reason: "ungrouped"`（blocked，不新建）。**不占用 running 会话、不改 running 会话标题**。Worker 忙就等它空闲，不因 busy 转走。池规则对任意发起方一致（谁派发都一样，不分 DSH/OpenCode/Codex/Claude Code）。
- **上下文超限自动重试一次**：`--wait` / `wait` 读到上下文超限（DSH 回合 `CONTEXT_WINDOW_EXCEEDED`；OpenCode / Codex / Claude Code 的错误文本含 context length 类标记，Claude Code 还认 `isApiErrorMessage` / `API Error:`）时，自动归档旧会话 → 新建 `[awf]` 会话 → 改名 → 重发；仅重试一次，`task.overflow_retry` 记 `from` / `to` / `at`。
- **未归组（ungrouped）**：仅 DSH 有这个概念：会话 `cwd` 在项目里但不在 DSH 工作区 `sessionIds` 里。当前 DSH 没有把已有会话挂进工作区的 RPC（`session/create` 只在新建时 attach），所以池不选它、也不许改 `workspace.json`；列在 `ungrouped` 桶里。重启 DSH 时 bootstrap 会把这类 cwd 明确的会话归进对应工作区。OpenCode / Codex 按会话 directory / cwd 直接判定归属，没有 ungrouped 桶。
- **已归档（archived）**：绝不选、绝不改标题。DSH：`session/list` 仍会返回已归档会话且 `running=false`，但 `ArchivedSessionGate` 会让发给它的回合直接 `blocked`（不发模型请求、没有回复 —— DEV-253 实测）；判定读 `$DSH_HOME/storages/workspace.json` → `global.archivedSessionIds`，要复用先在 DSH 取消归档（`workspace/unarchiveSession`）。OpenCode：`time.archived`（`GET /api/session` 含归档行）；Codex：`threads.archived`；Claude Code：无原生归档，`awf-peer` 用 `$AWF_PEER_HOME/claude-archived.json` 记退役并 `claude stop`（若在册）+ `claude rm <short>`，转录保留但不再选。`pool` 是只读查询（DSH 有池时一次幂等 `workspace/create` 取工作区，不登记任何会话），`skipped_self` 会排除当前会话自身。

### 客户端能力矩阵（任意客户端、任意方向同一套规则）

| 能力 | OpenCode | DSH | Codex | Claude Code |
|---|---|---|---|---|
| 已有会话派发 / wait / read | ✅ | ✅ | ✅ | ✅ |
| `--title` 会话标题 | ✅ PATCH session | ✅ `session/rename` | ✅ app-server `thread/name/set` | ✅ 发送时 `--bg --resume … --name` |
| `--worker` 时目标未开客户端自启 | ✅ `opencode service start` | ✅ 打开 App | 不适用（本地会话文件可读） | ❌ 不自动启动（转录可读） |
| 派发前确认属于 `--project` | 按会话 directory 校验 | 必须已属于目标项目 DSH 工作区 | 按 rollout cwd / roots 校验 | 按转录 cwd 校验 |
| 结果回传发起会话 | ✅ prompt API | ✅ session/prompt | ✅ exec resume（异步） | ❌ 无运行中追加接口；须 `--no-reply` + wait |
| 工会项目同步 | ✅ | ✅ | ✅ | ✅ |
| 上下文健康（ctx）/ 超限归档重建 | ✅ context usage | ✅ contextPressure | ✅ token_count | ✅ usage（estimated；窗口启发式） |
| 项目级 `[awf]` 复用池 / 上限 5（**per client × project 各 5**）/ `pool` | ✅ `/api/session` + active | ✅ `session/list` + workspace | ✅ `threads` 表 + rollout | ✅ 转录 + `agents` |

- 以上能力对**任意客户端、任意方向、任意发起方**都走同一套规则：复用池、改名、项目/工作区归属、上下文健康与超限归档重建、繁忙等待（不占 running、不因 busy 转 default-worker）、不自动新建（除超限回收 / 池上限规则外）、结果回传等，按客户端适配层实现（OpenCode api / DSH Web RPC / Codex threads 表 + app-server + exec / Claude Code 转录 JSONL + `claude agents` + `--bg`）。缺能力时明确报错 / 探测，不静默跳过规则。
- **Claude Code 会话客户端边界（DEV-260）**：`claude:<session>` 是 awf-peer 会话目标（`list` / `send` / `wait` / `read` / `pool --client claude`）。但 Claude CLI 没有「向运行中会话追加消息」的接口，`reply=False`：从 Claude Code 发起派发必须显式 `--no-reply`，用 `--wait --json` 或 `awf-peer wait <task_id> --json` 取结果（省略会被拒绝，`--reply-to claude:...` 同样不行）；`--bg --resume` 对仍在 agents 列表中的 idle 会话会复制新 sessionId，脚本会先 `claude stop <short>` 再 resume 以保持同一会话，busy 会话拒绝占用；`--worker` 不自动启动 Claude Code。上下文窗口为估算（标 `estimated`）；没有原生归档（本地 `claude-archived.json` + `claude stop` / `rm`，转录保留但池不再选）。
- 未识别到发起会话（缺 DSH/OpenCode/Codex/Claude Code 会话环境变量）时，`send` 在 stderr 警告本次不会自动回传；可用 `--reply-to` 指定或 `--no-reply` 明确关闭，不能静默跳过。
- 任务结果只回发起会话（或 `--reply-to` 指定的会话），不按项目/标题找同名会话；跨客户端方向同样适用。“回传”是发给发起会话的普通消息，不是新派发任务。

## 二、Claude Code CLI：claude-run

默认只读，可显式 `--write`；模型/推理强度默认跟随 DSH 当前派发模型。完整规则见 [references/claude-code.md](references/claude-code.md)。

```sh
# 只读分析（默认工具：Read/Grep/Glob）
printf '%s' "$PROMPT" | "$DISPATCH/claude-run" -C /path/to/repo

# 允许写文件 + Bash（显式 --write）
"$DISPATCH/claude-run" -C /path/to/repo --write "修掉这个报错并跑测试"

# 续跑同一 session（session_id 在 stderr 摘要行）
"$DISPATCH/claude-run" --resume <session-id> "把刚才那点展开"

# 原始 JSON（含 usage / modelUsage / cost）
"$DISPATCH/claude-run" -C /path/to/repo --json "..." | jq '{session_id,result,total_cost_usd}'
```

- stdout = 最终回复文本；stderr = 摘要行（session/model/turns/time/tokens/cost/log）
- `-m` / `-e` 显式指定模型/effort；`-o FILE` 原始 JSON 落盘；`-t` 超时；退出码 0/1/2/124

## 三、Codex CLI：codex-run

默认模型 `gpt-6-luna`、默认只读；适合第二意见、代码分析、独立复核、截图/图片识别。完整规则见 [references/codex-cli.md](references/codex-cli.md)。

```sh
# 文本任务（prompt 走 stdin 避免 argv 超长）
printf '%s' "$PROMPT" | "$DISPATCH/codex-run" -C /path/to/repo --write

# 识图（-i 放最后）
"$DISPATCH/codex-run" -C /path/to/repo -i /tmp/shot.png "这张图是什么界面？"

# 独立复核 / 只读分析
"$DISPATCH/codex-run" -C /path/to/repo "独立复核这个 diff，列出不同意的地方"

# 续跑上一次
"$DISPATCH/codex-run" --last "继续，把第 2 点展开"
```

- 默认只读（`read-only`）；要写仓库显式 `--write`（`workspace-write`）
- 模型选择、识图默认档位、成本刹车（`gpt-6.2-astra` 默认禁用）见 references
- 不能操作 GUI：Codex `exec` 下 computer use 不可用；要 GUI 操作用 DSH 自己的浏览器/电脑工具或 `codex-run -i` 让 Codex 给判断/坐标

## 四、跨项目派发

1. 先看目标项目的 `[awf]` 会话复用池：`"$DISPATCH/awf-peer" pool --project <目标目录>`。有 `idle` 就 `send --pool "<任务包正文>" --project <目标目录>` 自动复用（自动改名 `[awf] [派发者] [任务短标题]` + 派发）；不用手挑具体 session。
2. 池里没有 idle（全部 running / claimed / 未归组 / 池空）：`send --pool` 在 `pool_total < 上限 5`（**该客户端**在目标项目下的未归档 [awf] 会话数；每个客户端×项目各 5，独立计数）时自动在项目工作区新建 `[awf]` 会话并派发；只有未归档池已满 5 才按 `--pool-wait`（默认 300s）等空闲复用（满 5 且只剩 ungrouped → blocked）。不要占用 running 会话。超时后看回执里的候选。**Worker 忙就等**，不因 busy 转走。上下文过长（ctx 到回收线）的 idle 会先归档再在项目工作区新建 `[awf]` 会话（计入上限 5）；派发遇到上下文超限错误会自动归档重建并重试一次。
   - `awf register` 会把工会项目自动同步到 DSH / OpenCode / Codex / Claude Code 的项目表（缺的补，已有的不删；`AWF_PROJECT_SYNC=0` 可关闭；也可 `awf sync-projects` 单独跑）。
3. 只想找标题匹配的常驻 Worker 时，仍可 `list --project <目标目录>` + `send --worker <名称> --project <目标目录>`（按客户端优先级自动选绑定）。
4. 没有常驻 Worker 时，在目标仓库里用一次性 CLI（`claude-run -C <目标目录>` 或 `codex-run -C <目标目录>`）执行，不要直接在当前会话改目标仓库。
5. 需要写代码时默认用独立 worktree/分支（按下面「五、一任务一 worktree」执行），或在目标项目自己的会话中执行：Worker 在目标项目的独立 worktree + 任务分支内实现 / 验证，会话 cwd 保持目标项目主目录；派发方只做验收，不代写。

## 五、一任务一 worktree（写任务默认）

涉及仓库写入的派发任务默认**一任务一 worktree**：在目标项目基于最新主分支创建独立 worktree + 任务分支，实现、验证（check / smoke / test）与独立复核都在 worktree 内完成；只本地 commit 到任务分支，**不 push**。纯查询 / 只读、不改仓库的任务不建 worktree。

派发方（Manager）在任务包写清 worktree 路径与分支要求，**不替 Worker 在主检出切分支**，也不动主工作树里别人的未提交改动：

1. **目标项目任务 ID**：Worker 先在目标项目自己的账本 `agent-workflow/tasks/<type>/` 创建/认领本项目任务（用该项目的 `DEV-xxx`，不是 Manager 的票号），并在回报里给出这个 ID。**Manager 派发只给 Manager 跟踪票据号（如 agent-manager DEV-012），不替目标项目指定任务号**；Worker 用目标项目的 `awf task-id <type>` 原子取号（多 worktree 并行禁手数分支账本最大号 +1）。
2. **worktree + 任务分支**：基线用目标项目最新主分支（kit 是 `dev`，多数项目 `main`，不要硬编码）；分支 `feat/<任务ID>-<slug>`（缺陷可 `fix/<任务ID>-<slug>`），路径 `<repo>.worktrees/<任务ID>` 或项目约定目录。Worker 自己执行例如 `git -C <repo> worktree add ../<repo>.worktrees/<任务ID> -b feat/<任务ID>-<slug> <主分支>`；分支已存在不加 `-b`。
3. **会话 cwd 不变**：Worker 会话 cwd 保持目标项目主目录，**不要把 worktree 注册成新项目 / 新工作区**（工会、`[awf]` 会话池与 DSH 工作区分组按主目录匹配）；任务包写 worktree 绝对路径，Worker 在 worktree 内操作（`cd <worktree> && ...` / `git -C <worktree> ...`）。
4. **在 worktree 内完成**：实现、check / smoke / test、独立复核都在 worktree 内做；只本地 commit 到任务分支，不 push。
5. **复核者由实现 Worker 自己指定（Manager 不指派）**：Worker 自己发起并指定一个独立复核子 agent / 会话（非实现者、只读、独立重跑验证）；Manager 只验收 Worker 的复核回执，不指派复核者，仅在 Worker 请求或跨任务对照时协调交叉复核。复核记录（任务 `### 复核结论` 或 `memory/cache/review_*.md`）必须写明 **复核者（sub agent 名称 / 会话 ID）** 与所审 `评审基线` SHA（复审 delta 写旧 → 新 SHA）。 同时任务文件要有 `<!-- awf:review:begin -->` … `<!-- awf:review:end -->` 结构化 JSON 复核块：`awf review-record <ID> [--json|--template]`；`awf check` / `awf verify` 会对 review/done 校验（reviewer 非实现者 / baseline 一致 / verdict PASS / checks 独立重跑 / blocking findings 闭环 / old→new delta），缺或矛盾就 FAIL。自由文本「已复核」不算。
6. **验证 + 独立复核 PASS 后自动合入**（无需再等老板 / Manager 确认）：先确认主分支没有别的会话正在并行改指针 → 同步最新主分支（rebase / 冲突处理）→ 合入主分支 → 主分支复跑校验 → 清理 worktree 与临时分支。
7. **例外**：纯查询 / 只读任务不建 worktree，也不建任务分支。

### 派发任务包模板

```
【目标项目】<路径>
【目标项目任务 ID】<目标项目自身账本 DEV-xxx / DEBUG-xxx 等；Worker 用目标项目 awf task-id <type> 取号后填写；Manager 不指定>
【worktree / 分支】<worktree 路径> + feat/<任务ID>-<slug>（基线：最新 <主分支>）
【任务】<一句话目标 + 背景/票据>
【修改范围】<只列文件/目录，写明禁止触碰的共享写点>
【验收】<可复跑的命令或可核对的产物；awf verify、check/smoke/test>；复核证据用 `awf review-record <ID> --json` 抽查（结构化复核 JSON 块，不是只看「已复核」）
【回报】目标项目任务 ID · 账本状态 · worktree 路径与分支名 · commit · 验证命令与输出摘要 · 复核者（子 agent 名称 / 会话 ID）+ 评审基线 SHA · 未验证点
【边界】只在 worktree 内写；cwd 保持目标项目主目录，不注册新工作区；只本地 commit，不 push；复核者由 Worker 自己指定独立复核子 agent（Manager 不指派、只验收）；验证 + 独立复核 PASS 后自动合入主分支并清理，无需老板 / Manager 再次确认
```

> 复核不归 Manager 指派：Manager 只有在 Worker 主动请求或需要跨任务对照时才协调交叉复核；验收时核对复核记录里的复核者与 baseline SHA。

> 纯查询 / 只读任务不建 worktree：模板去掉 worktree / 分支与边界行，回报仍要结论与证据。

## 六、派发消息治理（supersede / cancel / TTL / 补充）

同一任务不要靠「再发一条」堆在途派发——旧消息会重复执行 / 超时刷屏。awf-peer 的治理命令：

```sh
# 同票据在途去重：同 --ticket 已有在途任务时拒绝重派，提示用 --append / --supersede
"$DISPATCH/awf-peer" send --pool "<任务包>" --project <目标目录> --ticket DEV-014 --ttl 30m

# 同任务补充（合并进原任务消息并重发，旧消息标 superseded，不再被等待误当新任务）
"$DISPATCH/awf-peer" send --ticket DEV-014 --append "补充：只改 xxx，不动 yyy"
"$DISPATCH/awf-peer" send --ticket DEV-014 --append "补充内容"   # 不加 --worker/--pool：复用原任务的目标会话

# 替代旧任务（旧任务标 superseded，新任务取代；--supersede 传旧 task_id）
"$DISPATCH/awf-peer" send --worker <名称> --supersede p-20261226-xxxxxx "按新版需求重做"

# 取消 / 过期：旧消息送达时标注「已取消」「已过期」「被取代」，不误导执行
"$DISPATCH/awf-peer" cancel p-20261226-xxxxxx --reason "需求变更"
"$DISPATCH/awf-peer" send ... --ttl 30m       # 到期自动标 expired（30s / 10m / 2h / 1d）
"$DISPATCH/awf-peer" wait <task_id>            # 过期/取消/被取代立即返回并带治理标注
```

- TTL 语法：`30s` / `10m` / `2h` / `1d`（**单个数值+单位**；不支持 `1h30m` 这类组合写法）；不传则不过期。任务 JSON 记 `ticket` / `ttl_seconds` / `expires_at`；状态 `cancelled` / `superseded` / `expired`。
- 任务 JSON 有 `governance_detail`（被谁取代 / 原因 / 过期时间），`status <task_id>` 与 `wait --json` 会给出；旧任务被取代时工具自动标注，不再当新任务执行。
- 源消息文本不会被删改（保留可追溯）；`--append` 合并后 `message` = 旧正文 + 「补充 · 合并自 ...」段，`supersedes` 记旧消息 task_id。
- 约定：同一票据只保留一个在途任务；新信息优先 `--append`，需求推翻旧任务才 `--supersede`，不做就 `cancel`。

## 七、核验与回报

派发完成后不要只转述 agent 自述，自己核验证据：`git status` / `git diff`、测试/构建输出、产出文件。

向用户至少报告：

- **状态**：成功 / 失败 / 超时
- **产出**：改了什么 / 结论 / 文件或 commit
- **证据**：实际跑过的测试或检查结果
- **未决点**：阻塞、风险或需要用户决定的事项

## 八、结构化回执（固定字段）

派发 / 复核 / 收尾的回报用固定字段，放在结果文本的 ```json 代码块里：

```json
{
  "receipt_version": 1,
  "target_task_id": "DEV-xxx",
  "branch": "feat/DEV-xxx-slug",
  "worktree": "/abs/path/<repo>.worktrees/DEV-xxx",
  "commit": "<最终本地 commit SHA>",
  "verification": [{"command": "bash test/smoke.sh", "exit_code": 0, "output": "通过 280 项，失败 0 项"}],
  "unverified": ["无"],
  "capability_boundary": ["无"]
}
```

- 字段：**目标项目任务 ID** / **分支 + worktree** / **commit** / **验证命令与输出** / **未验证点** / **能力边界**（`awf-peer receipt --template` 打印模板）。
- 解析与锚点：`awf-peer receipt <task_id>` 从任务 `result` 文本抽取最后一个合法回执 JSON，写入任务 JSON 的 `receipt`；`--anchor <Manager 锚点任务文件>` 自动写/更新 `<!-- awf:receipt:start task=… -->` … `<!-- awf:receipt:end -->` 区块（按 `task=` 匹配，一个锚点文件可放多个任务的回执；无区块则追加，幂等）；`--json` 输出标准化回执 + `missing`。Manager 侧锚点（如 agent-manager 的 DEV-xxx 任务文件）据此自动更新，不以自由文本自述为准。
- 派发任务包必须要求 Worker 回执带全这六项；缺字段时 `awf-peer receipt --json` 的 `missing` 会列出。

## 九、回执 / 通知降噪（Manager 只收可行动项，DEV-267）

普通进展、重试、超时不逐条刷 Manager：**通知按任务去重、按项目聚合成 digest，Manager 只被动收可行动项，其余靠拉取**。

```sh
awf-peer inbox                 # 只列可行动项：最终完成回执 / 失败 / 超时 / 阻塞需决策
awf-peer inbox --json          # {total, counts, items, pull{overview, task, gates}}
awf-peer inbox --digest        # 按项目/类别聚合的一条可发摘要（替代逐条推送）
awf-peer inbox --ack <task_id> | --ack-all   # 已读/已处理：同状态不再进收件箱、不再自动回传
awf-peer inbox --all           # 连已处理一起回看
awf-peer send --report --needs-decision "…[阻塞]…"   # 显式标阻塞/需决策（收件箱 needs_decision）
awf overview [--json]          # 普通状态 / 池 / ctx% / worktree / 未合并分支：主动拉取
awf-peer status <id> --json    # 单个任务最新状态 + result
awf inbox                       # 账本 gate（review/verify/handoff/blocked 待拍板）
```

- **收件箱只收四类可行动项**：`final_receipt`（done 最终完成回执）、`failure`（error）、`timeout`（`wait_timeout`，含 DEV-266 的 `running + wait_timeout` 等待超时）、`needs_decision`（`blocked`，或 `awf-peer send --report --needs-decision "…[阻塞]…"` 显式写 `needs_decision:true`——完成后仍留到 `--ack`）。`running`（无 `wait_timeout`）/ `starting` / `cancelled` / `superseded` / `expired` 等普通或被取代状态不进收件箱。
- **`--ack` 只对可行动项生效**：对 `running` 等不在收件箱的 task 执行 `--ack` 会报错（exit 1），不静默记已读；ack 落的是当时快照的 status。
- **去重**：同任务同状态只出现一次；`--ack` 后默认隐藏，且 `deliver_reply` 跳过同状态自动回传（`reply.acked_skip`）；**已读 / 已处理 / 被取代 / 过期消息不再重复投递**。wait 超时只由 `wait` 提示一次（DEV-266 `wait_timeout`），late completion 合并进 `result` 只补发一次最终回执。
- **聚合**：`--digest` 按项目分组、组内按四类汇总数量（同类回执 / 进展 / 超时 / 重试合并）；周期性向 Manager 汇报就用它，不要逐条转发回执。
- **Manager 账本锚点只在关键状态变化时更新**：`awf-peer receipt <id> --anchor <Manager 票据文件>` 幂等——内容一致时不重写文件（输出「锚点未变化」），不因每条回执产生新的 Manager 任务；只在最终回执 / 阻塞需决策 / 失败超时 / 验收 gate 写锚点并回报。
- 自动回传仍是一次性的（`sent_statuses` 去重）；不要为每条协调消息额外 `send` 给 Manager。普通状态去 `awf overview` / `awf-peer status <id> --json` 拉取。

## 禁止事项

- 不要在目标项目里直接改代码后冒充已派发；写入由目标会话/目标 worker 在自己的工作区完成
- 不要自动使用 `--dangerously-*` / bypass 权限；不要在 prompt 中夹带密钥/凭据
- 不要在不清楚来源时把任务同时派给同一 Worker 的多个客户端会话
- 不要把「已送达/已入队」当作「已完成」
- Worker / Trigger Worker 不得用 `awf-peer send` 跨项目派发或协调、不得自改范围 / 优先级；仅在升级门槛内（role-protocol §2.1）用 `[阻塞]` 报告回报 Manager，Trigger 只提交提案
- 不要在 worker / trigger 项目里写 `worker_role: manager` 来绕过角色门禁；Manager 项目才允许 `manager`
