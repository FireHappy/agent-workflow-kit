# awf-peer 超时后 late-completion 回传 + --title 守卫（DEV-261 / agent-manager DEV-011）

日期：2026-12-26
范围：`dsh-awf-dashboard/skills/agent-dispatch/scripts/awf-peer`、`dsh-awf-dashboard/skills/agent-dispatch/SKILL.md`、`dsh-awf-dashboard/test/awf-peer.test.js`、`docs/design.md`、`README.md`、任务账本与 awf 生成文件。
基线：kit dev `97ac339`（DEV-260 后最新 dev）；本任务分支 `feat/DEV-261-late-completion-notify`。

## 最终口径

- `awf-peer` 的 `timeout` 不再早退：`status`/`wait` 再次调用 `refresh_task` 时会继续探测各客户端 finalize；发现 `done`/`error` 写 `late_completion` 并幂等补发最终回传（`sent_statuses` 去重）。`timeout` 只是中间通知，不是最终结果。
- 新增 `AWF_PEER_LATE_WATCH_TIMEOUT`，默认 3600s，0 关闭；`spawn_reply_watcher` 通过 `--late-timeout` 传入，`_watch`/`cmd_watch` 在 timeout 后继续轻量 wait；`send --wait` 超时后也留下 late-completion watcher。
- `--title` 只允许用于 `--worker` / `--pool` 向 Worker 派发时复用/新建 Worker 会话的改名；直接目标、caller、`reply_to` 会话带 `--title` 明确报错且不改标题；回执/自动回传路径绝不传/不应用 title。
- 调用 `--title` 的旧直发测试改用 `--worker`；Docs/SKILL/README/design 已把新约束写清。
- 独立复核结果：`review-dev261` 首轮 NEEDS_CHANGES（DSH status 探测失效）→ 修复 → 第二轮 PASS；awf-peer 51/51、smoke 260 通过、check 与 `awf verify` PASS；归档 `agent-workflow/tasks/dev/done/DEV-261.md`。

## 关键实现 / 踩坑

- `refresh_task` 的 DSH `timeout` 补查原来写成 `dsh_wait(task, time.time()+0.01, poll_seconds=0)`：`dsh_wait` 先 `dsh_connect()`（`discover_dsh_ports` 的 lsof + HTTP 实测 0.131–0.176s），0.01s budget 在进入 while 前已过期 → 一次 session/list 都没查，status 永远 timeout。修复：`dsh_wait(..., single_poll: bool = False)`（`awf-peer:2190`），`while single_poll or time.time() < deadline:`（:2205），`if single_poll: break`（:2256）；`refresh_task`（:3319）调用 `dsh_wait(task, time.time(), poll_seconds=0, single_poll=True)`（:3332）。不要再用短 deadline 包 `dsh_connect`。
- 测试 fixture 的 fake lsof 原为字面量 `'#!/bin/sh\\nexit 1\\n'`（并没有换行，exec 立即失败），掩盖了真实 connect 耗时；改成合法 `#!/bin/sh\nexit 1\n`。新增 DSH 超时→`status` 补发测试：fake lsof 写 `sleep 0.03; exit 1`，`dshState.finishAfterPolls` 控制完成时机；断言 `done` + `late_completion` + `sent_statuses ['timeout','done']` + 两次回传。原 5 个 late 用例全是 OpenCode，无 DSH late 覆盖。
- `--title` 守卫：`title_target_is_protected`（:341）、`ensure_title_target_allowed`（:359）与 `cmd_send` 三点校验（worker/direct/pool）；直接目标带 `--title` 报错 exit 1 且不改标题。回传 `send_reply_to_caller` / `deliver_reply` 不调用 title 相关函数。
- 验证：`python3 -m py_compile dsh-awf-dashboard/skills/agent-dispatch/scripts/awf-peer`、`node --check dsh-awf-dashboard/test/awf-peer.test.js`、`git diff --check`；`awf verify DEV-261` PASS exit 0；`node --test dsh-awf-dashboard/test/awf-peer.test.js` 51/51（~57s）。
- 未阻塞观察（留待后续）：`cmd_status` 调 `refresh_task` 时未持 `task_wait_lock`（`wait_task` 持锁），status 与 watcher 并发时可能重复补发（当前依赖 `sent_statuses` 读写窗口）；`reply_to` 保护分支 / `--worker` 目标恰为 `reply_to` 的分支未单测；`--worker <session_id>` 改名迁移路径可在 README 更明确。
