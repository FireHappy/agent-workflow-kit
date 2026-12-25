# Claude Code CLI 派发参考

# claude-code — 把任务派给本机 Claude Code CLI

**入口**：`<skill-dir>/scripts/claude-run`（`<skill-dir>` = `/Users/chenlin/.agents/skills/agent-dispatch`）。
**CLI**：`/opt/homebrew/bin/claude`（Claude Code 2.1.353；走 `~/.claude/settings.json` 的 env，网关 `http://127.0.0.1:15721`）。2026-12-21 实测通过；网关没起时请求会失败。

## 模型：默认 = 我们的派发会话模型

- 脚本**每次调用时现场读** `~/.dsh/profiles/desktop/cordis.patch.yml` 的 `agent-default-model`（`provider/model/reasoningEffort`，当前 `rokid / deepseek-v4-flash / high`），把 `model` 和 `reasoningEffort` 直接作为 `--model` / `--effort` 传给 Claude Code。
- **DSH 默认模型一改，这里自动跟随**，不要硬编码模型名。
- 不要用 `sonnet` / `opus` 这类别名：CC Switch 的 opus 映射是 `gpt-6.2-sol`，和派发会话不一致。要换模型就显式 `-m <模型id>`（脚本会自己解析，如 `-m gpt-6.2-sol`）。
- 环境变量覆盖：`CLAUDE_RUN_MODEL` / `CLAUDE_RUN_EFFORT`；`CLAUDE_BIN` 指二进制。

## 用法

```bash
CLAUDE_RUN=~/.agents/skills/agent-dispatch/scripts/claude-run

# 只读（默认）：Read/Grep/Glob，不能写文件、不能跑 Bash
printf '%s' "$PROMPT" | "$CLAUDE_RUN" -C /path/to/repo

# 位置参数也行
"$CLAUDE_RUN" -C /path/to/repo "读一下 agent-workflow/tasks/status.md，总结当前 active 任务"

# 可写（显式）：Edit/Write/Bash 放行，才允许改仓库
"$CLAUDE_RUN" -C /path/to/repo --write "修掉这个报错并跑测试"

# 续跑同一会话（session_id 在摘要行）
"$CLAUDE_RUN" --resume <session-id> "把刚才那个改成 xxx"

# 看完整 JSON（含 usage / modelUsage / total_cost_usd）
"$CLAUDE_RUN" -C /path/to/repo --json "..." | jq '{session_id,result,num_turns,total_cost_usd,usage}'
```

**输出契约**：stdout = `result` 文本（`--json` 时原始 JSON）；stderr = 摘要行
`[claude-run] session=... model=... turns=... wall=...s tokens=in/out cost=... log=...`。
`-o FILE` 把原始 JSON 落盘；日志（含 prompt）在 `${TMPDIR:-/tmp}/claude-run-*.log`。

**权限档**：

| 档 | 传参 | 能做 |
|---|---|---|
| 默认只读 | `--permission-mode dontAsk --tools Read,Grep,Glob` | 读文件 / 搜索；不能写、不能跑 Bash |
| `--write` | `--permission-mode acceptEdits --allowedTools Read,Write,Edit,Glob,Grep,Bash` | 改文件 + 跑 Bash（相当于 codex 的 workspace-write） |

- **默认只读**；要改仓库必须显式 `--write`，且 `-C` 指向目标仓库——写任务时指向任务 worktree（`<repo>.worktrees/<任务ID>`），见 `agent-dispatch/SKILL.md`「五、一任务一 worktree」。
- 本技能**不提供** `--dangerously-skip-permissions` 开关；`--permission-mode bypassPermissions` 也不要手敲。
- `-t 秒` 超时（默认 900）；`--max-turns N`；退出码 0 成功 / 1 参数或环境错误 / 2 Claude 失败 / 124 超时。

## 触发即派

用户说「让 Claude Code 做 X」「问问 Claude」「claude code 跑一下」→ 直接派，不二次确认。任务包只写：目标 / 约束 / 验收；分析留给它。

不适用：需要交互式 GUI 点来点去的任务（用 `computer-use` 直接操作 Claude 窗口）、要图片生成的任务。

## 回执与核验（硬规则）

派发完成后向用户报五项：**状态 / 产出 / 证据 / 成本 / 核验结论**。

- Claude 说「改好了 / 测过了」**不算证据**：自己看 `git status` / `git diff`、跑测试、读产出文件。
- 写文件的任务，先确认改动范围落在预期仓库内，再决定是否接受。
- 结果与预期不符时保留原始日志（摘要行里有 log 路径），别只转述。
- 长任务放后台 job，别阻塞对话。

## 已知坑（2026-12-21 实测）

- stderr 里的 `[claude-code:unrecognized_model] {"model":"deepseek-v4-flash",...}` 和 auto-mode classifier 计费提示是本地网关接第三方模型的**无害告警**，不是失败；看 exit code 和 JSON 的 `result` / `is_error`。
- `--output-format json` 输出单个 JSON 对象；流式（`stream-json`）没在本技能里用——要看过程自己加。
- 默认只读档下模型**不能跑 Bash**（`--tools` 只有 Read/Grep/Glob）；要它跑命令/测试就加 `--write`，或者自己另加 allowedTools 变体。
- `--resume <session-id>` 与 `--write` 的组合还没实测过（只读续跑已验）；不确定时先只读试一次。
- 首次调用较慢（启动 + 读 settings env）；`--effort high` 比 low 多花时间。
- 图片：在 prompt 里给绝对路径，让它用 Read 工具读（Read 支持图片）；没有专门的 `--image` 参数。

## 安全

- prompt 会经本地网关发往 `aisub.rokid-inc.com` 的模型端点——**别贴密钥、token、客户隐私**。
- 默认只读；`--write` 时才给 Edit/Write/Bash。
- 不要把 `~/.claude/settings.json` 的 token 打印出来。

## 记录

每次派发记一行：`通道=claude-code`、模型（摘要行里的 model）、耗时、tokens、结果、是否核验通过。
派发路由与验收统一遵循 `agent-dispatch/SKILL.md`。
