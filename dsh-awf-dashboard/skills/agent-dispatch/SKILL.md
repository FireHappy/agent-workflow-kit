---
name: agent-dispatch
description: agent-workflow 统一派发技能：已有会话/Worker 派发 awf-peer（OpenCode/DSH/Codex，按客户端优先级路由）+ Claude Code CLI（claude-run）+ Codex CLI（codex-run）。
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
| 目标项目已有常驻 Worker / 会话（OpenCode / DSH / Codex） | `awf-peer` |
| 需要 Claude Code 一次性执行、分析、独立复核 | `claude-run` |
| 需要 Codex CLI 一次性执行、第二意见、读图/识图 | `codex-run` |

**原则**：直接、可追踪、结果可核验；不写票据，不设多级回执门禁。写操作必须显式指定可写模式；默认只读。

脚本目录：`${AGENTS_HOME:-$HOME/.agents}/skills/agent-dispatch/scripts/`

```sh
DISPATCH="${AGENTS_HOME:-$HOME/.agents}/skills/agent-dispatch/scripts"
```

## 一、已有会话 / Worker：awf-peer

直接向 OpenCode / DSH / Codex 的已有会话派发，任务按 `task_id` 持久化在 `~/.agents/.awf-peer/`（`AWF_PEER_HOME` 可覆盖），可异步也可等待结果。

```sh
# 列出当前项目三个客户端的会话（含状态）
"$DISPATCH/awf-peer" list --project .

# 明确指定会话派发（默认异步，返回 task_id）
"$DISPATCH/awf-peer" send opencode:ses_xxx "修复 xxx 并补测试"

# 按 Worker 自动选会话（匹配标题/session id，按优先级选空闲绑定）
"$DISPATCH/awf-peer" send --worker codex-pet "review 最近的修改" --project ~/Documents/GitHub/codex-pet-for-dsh

# 复用已有常驻会话时顺手改标题，说明它现在负责什么
"$DISPATCH/awf-peer" send --worker dsh-worker "继续处理 xxx" --title "[awf] xxx 验收" --project ~/Documents/GitHub/xxx

# 等结果 / 读最近消息 / 看派发任务
"$DISPATCH/awf-peer" wait p-20261224-xxxxxx --timeout 600
"$DISPATCH/awf-peer" read dsh:session-xxx --last 5
"$DISPATCH/awf-peer" status p-20261224-xxxxxx
```

- 目标格式：`opencode:<session id>` / `dsh:<session id>` / `codex:<thread id>`
- Worker 路由优先级（同一 Worker 可能跨多个客户端，只选一个空闲会话执行）：
  - OpenCode 发起：OpenCode → DSH → Codex
  - DSH 发起：DSH → OpenCode → Codex
  - 其他/无法判断来源：DSH → OpenCode → Codex
  - **Codex 永远最低**；OpenCode 来源会跳过当前会话自身，避免派给自己
  - 可用 `AWF_PEER_CALLER=opencode|dsh|codex` 指定来源，`AWF_PEER_PRIORITY` 覆盖顺序
- 适配器：
  - OpenCode：`opencode run --session` + `opencode api`（活跃状态、消息）
  - DSH：GUI Web RPC（自动发现端口 + 凭证自签 cookie；`session/list`、`session/page`、`session/prompt`）
  - Codex：`codex exec resume` + `~/.codex/sessions` 读取，结果从 `-o` 文件返回
- 客户端自启：`send --worker` 解析目标客户端失败时，DSH（打开 App）/ OpenCode（`opencode service start`）默认自动启动并轮询就绪（默认 45s）后继续查找；只对支持启动的客户端生效且每次选派只启动一次。`AWF_PEER_AUTOSTART=0` 关闭，`AWF_PEER_START_TIMEOUT` 调等待，`AWF_PEER_<CLIENT>_START_CMD` 覆盖启动命令；`list` 不启动客户端
- 复用会话标题：`send --title "<新标题>"` 在发 prompt 前先更新被复用会话的标题（DSH `session/rename`、OpenCode patch session API；Codex 没有标题概念），`task.title` 会落盘。常驻 Worker 被拿来做新任务时用能说明用途的标题，后续按标题找才不会认错。
- DSH 工作区归属：发送前用 `workspace/create` 校验目标会话是否在该项目的 DSH 项目工作区里；不在时尝试 `workspace/attachSession`，当前 DSH 不支持该 RPC 就直接报错并保持零 prompt（`DSH 会话 ... 是项目 ... 的「未分组」会话`）。不会直接改运行中的 `workspace.json`；请先在 DSH 把该会话加入工作区，或重启 DSH 让其归组后再派发。
- 结果回传：`send` 默认把任务完成/失败/超时的结果（task_id、状态、摘要）回传到发起会话（自动识别 `DSH_SESSION_ID` / `OPENCODE_SESSION_ID` / `CODEX_THREAD_ID`）；`--reply-to <client>:<session>` 可覆盖，`--no-reply` 关闭。异步派发由 watcher 回传（`AWF_PEER_WATCH_TIMEOUT`，默认 3600s）；同一 task+状态幂等，只回发起会话，不误投同项目的其他会话
- `send` 默认异步，`--wait` 同步；退出码：`0` 成功 / `1` 失败 / `2` 超时
- 会话保持独立；不要把任务同时派给同一 Worker 的多个客户端绑定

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

1. 先看目标项目有没有对应 Worker 会话：`"$DISPATCH/awf-peer" list --project <目标目录>`；有则 `send --worker <名称> --project <目标目录>`（按上面的客户端优先级自动选绑定）。
2. 没有常驻 Worker 时，在目标仓库里用一次性 CLI（`claude-run -C <目标目录>` 或 `codex-run -C <目标目录>`）执行，不要直接在当前会话改目标仓库。
3. 需要写代码时默认用独立 worktree/分支或在目标项目自己的会话中执行；派发方只做验收，不代写。

## 五、核验与回报

派发完成后不要只转述 agent 自述，自己核验证据：`git status` / `git diff`、测试/构建输出、产出文件。

向用户至少报告：

- **状态**：成功 / 失败 / 超时
- **产出**：改了什么 / 结论 / 文件或 commit
- **证据**：实际跑过的测试或检查结果
- **未决点**：阻塞、风险或需要用户决定的事项

## 禁止事项

- 不要在目标项目里直接改代码后冒充已派发；写入由目标会话/目标 worker 在自己的工作区完成
- 不要自动使用 `--dangerously-*` / bypass 权限；不要在 prompt 中夹带密钥/凭据
- 不要在不清楚来源时把任务同时派给同一 Worker 的多个客户端会话
- 不要把「已送达/已入队」当作「已完成」
