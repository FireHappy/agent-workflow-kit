# DEV-267 rebase delta 复审记录（第 2 轮：R1 修复 old→new delta）

- 复核者：**reviewer-dev267（独立 subagent，会话/名称 reviewer-dev267）**
- 复核类型：old→new delta 复审（只读；唯一写入本记录，不改源码/账本/测试）
- 工作区：`/Users/chenlin/Documents/GitHub/agent-workflow-kit.worktrees/DEV-267`
- 分支：`feat/DEV-267-notification-digest`；HEAD `8e2133a616ad39f2aeb1f0409f7069b51be27daa`；工作区干净
- 上轮评审基线（6b4492c 轮，需修改）：`6b4492caec384b84f48a09cc280d575f948ebbd4`
- **评审基线（本轮）：`5e370244f22de616e6ad70d6743e2768d4d9e600`**（commit `5e37024` fix R1；之后 `e5e9b3b` 重冻基线、`8e2133a` 仅账本 L1）
- dev = `63d1e25a3ae40a3008eecd803e18a3b6ffd1e01e`
- **结论：PASS**（R1 关闭、L2 关闭；L1 更正仍差一处分步计数；未引入新问题；2 条 Low 台账文字建议随归档 commit 修正，不阻塞）

## 一、范围核对（只读）

- `git diff 6b4492c..5e37024 --stat` → **7 files changed, 202 insertions(+), 12 deletions(-)**：
  - `awf-peer`（+19/-5）、`awf-peer.test.js`（+64/-0）、`SKILL.md`（+1/-1）、`workflow-contract.md`（+1/-1）、`tasks/dev/current/DEV-267.md`（+13/-4）、`tasks/status.md`（+1/-1）、`memory/cache/review_dev267_2026-12-26_rebase_delta.md`（新增 103，上轮复核记录）
  - 除上列 + 账本/复核记录外**无别处改动**；`agent-workflow/memory/cache/review_dev267_2026-12-26_rebase_delta_2.md`（本文件）是唯一新增。
- `git diff 5e37024..HEAD --name-only` → 仅 `agent-workflow/tasks/dev/current/DEV-267.md`、`agent-workflow/tasks/status.md`（L1 更正 + 基线账本；无代码/测试变化）
- HEAD 账本：`评审基线 | 5e370244f22de616e6ad70d6743e2768d4d9e600`（第 18 行）；验收第 5 条已改回 `[ ]`；`下一步` 字段/段已改为 review 状态文案。
- `git status --porcelain` 初始为空；写入本记录后仅本记录 untracked。

## 二、独立重跑（新基线 5e37024）

```sh
./agent-workflow/check_workflow.sh && bash test/smoke.sh && node --test dsh-awf-dashboard/test/awf-peer.test.js
```

**EXIT = 0**，日志 `/tmp/dev267-rebase-delta2-verify.log`：

- `check_workflow`：`全部检查通过`（208 行）；`ok dev [DEV-267] 评审基线 5e370244f22de616e6ad70d6743e2768d4d9e600（工作区干净，基线后仅账本改动）`（194 行）；`AGENTS.md 入口与 project.yaml 同步（digest: b3d03e53）`
- `bash test/smoke.sh`：`通过 354 项，失败 0 项`（568 行）
- `node --test dsh-awf-dashboard/test/awf-peer.test.js`：**`tests 61 / pass 61 / fail 0 / skipped 0 / todo 0`**，`duration_ms 72455.11`（630-637 行）
  - 4 条 DEV-267 用例全 `✔`：inbox 分类/digest/ack（626）、ack-skip（627）、--needs-decision（628）、**新 `wait_timeout 进 Manager 收件箱并可 ack（DEV-266 running + wait_timeout，R1）`（629，5563ms）**
  - DEV-266 的 `旧 timeout JSON 在 status 查询时迁移为 running 并保留等待记录` 仍通过；历史用例无回归
- 计数对账：`git show <rev>:...test.js | grep -c "^test("` → dev 57、`6b4492c` 60、`5e37024` **61**、HEAD 61（新增 fixture 用例 +1）

## 三、R1 关闭核验

### 代码（HEAD 5e37024）

- 新增 `inbox_state(task)`（awf-peer:4760-4773）：`status in ("timeout","wait_timeout")` → `"wait_timeout"`；`status == "running" and task.get("wait_timeout")` → `"wait_timeout"`；否则原 status。
- 四个消费点全部改为有效状态：
  - `inbox_class`（:4774-4790）`status = inbox_state(task) or ""`，`timeout` 分类改为 `if status == "wait_timeout"`；cancelled/superseded/expired 先排除、needs_decision 优先、done/error/blocked 分支保持原语义；
  - `inbox_item`（:4805+）`"status": inbox_state(task)`；
  - `inbox_acked`（:4793-4803）缺省 `want = inbox_state(task)`；
  - `cmd_inbox --ack` 快照 `targets[task_id] = inbox_state(task)`（`--ack-all` 走 `item["status"]`，也已为有效状态）。
- `deliver_reply`（:3807-3835）：`inbox_acked(task, status="wait_timeout")` 现在与 ack store 的 `"wait_timeout"` 匹配 → `reply.acked_skip="wait_timeout"` 命中并 return（在 `status in sent` 之后）。
- `inbox_acked()` 仅两处调用：`deliver_reply` 传显式 status（:3819），`inbox_items` 不传（:4837，用缺省 `inbox_state`）；无其它调用点遗漏。
- 排序/聚合/文本展示用 `item["status"]`（render_inbox_digest :4864、cmd_inbox 文本 :4925、timeout 桶按 class）→ 显示 `wait_timeout` 一致。
- 文档一致：`SKILL.md:295` 改为 `timeout`（`wait_timeout`，含 DEV-266 的 `running + wait_timeout`），`running`（无 wait_timeout）不进收件箱；`workflow-contract.md:106` 同口径并写明 ack 状态键为 `wait_timeout`。
- 测试新增 `awf-peer.test.js:3299-3361`：「DEV-267 wait_timeout 进 Manager 收件箱并可 ack（DEV-266 running + wait_timeout，R1）」：真实 `send --wait --timeout 1`（`FAKE_OC_RUN_DELAY=5`）→ 断言 `task.status=='running'` 且 `task.wait_timeout` 存在 → inbox 有 `class=timeout`、`status=wait_timeout` → `--ack` exit 0 且 store `status=='wait_timeout'` → 默认 inbox 隐藏 → 清空 `reply.sent_statuses` 后再次 `wait --timeout 1` 得 exit 2、`reply.acked_skip=='wait_timeout'`、回调数仍为 1（未重复回传）→ 最终 done 时回调 2 次、inbox 重新出现 `class=final_receipt`、`status=done`。

### 手工复现（独立于测试，临时 AWF_PEER_HOME）

任务 JSON：`status=running`、`wait_timeout={at,seconds:1,detail}`、`reply.sent_statuses=["wait_timeout"]`（`/tmp/dev267-wt2-inbox-hGS1yR`）：

```
inbox --json            → total 1 {'timeout': 1} [('t-wt','timeout','wait_timeout')]
inbox --digest          → [超时需处理] 1 项 → t-wt · wait_timeout · …
inbox --ack t-wt        → 已标记已处理：t-wt  rc=0
inbox-ack.json          → {"t-wt": {"status": "wait_timeout", "at": 1798244174549}}
inbox --json（默认）    → total 0
inbox --all --json      → total 1 [('t-wt','timeout','wait_timeout')]
task 改 status=done     → total 1 {'final_receipt': 1} [('t-wt','final_receipt','done')]
```

→ 上轮 R1 的「进不了收件箱 / ack exit 1 / store 存 running / ack-skip 不命中 / done 后看不到」全部反转，行为与 AC、SKILL:295、contract:106 一致。

## 四、Findings（本轮）

无 Blocker / Medium。R1 关闭，L2 关闭。剩余 2 条 Low（台账历史文字，不阻塞）：

- **L3 — Low — 台账「peer 60」在加入新 fixture 用例后应为 61**：`DEV-267.md` 08:11 review 日志行（「peer 60」）与 08:12 L1 更正行（「实测 peer 60」）仍为 60；实际 `git show 5e37024:...test.js | grep -c "^test("` = 61，`node --test` = `tests 61 / pass 61`（新增 wait_timeout 用例 +1）。07:58 的「peer 59→60」更正本身正确（rebase 后 60）；建议把 08:11/08:12 两处的 60 改成 61（或注明计数时点），随归档 commit 改掉即可。
- **L4 — Low — `下一步` 文案里的基线仍写 6b4492c**：字段/段落已改为 review 状态（L2 已修），但括号里「review（基线 6b4492c）/ review 中（基线 6b4492c）」比当前 `评审基线` 字段（5e37024）落后一拍；下一步动作已是「送 reviewer-dev267 delta 复审」。建议归档时顺手把括号基线改为 5e37024 / 删掉旧基线。

## 五、回归与其它核验

- `inbox_state` 对普通状态无副作用：done→final_receipt、error→failure、blocked/needs_decision→needs_decision、cancelled/superseded/expired（即使标过 needs_decision）→ 排除、running 且无 wait_timeout→排除 / `--ack` 仍 exit 1；DEV-267 原三条用例与 DEV-266 全部用例通过。
- `--ack-all` 快照仍用 `item.get("status")`（现为 inbox_state）→ wait_timeout 任务落 `"wait_timeout"`，与 `deliver_reply` 的 `inbox_acked(status="wait_timeout")` 对齐。
- `needs_decision + wait_timeout`：分类仍 needs_decision（优先），ack 状态键 `wait_timeout`，done 后因状态键变 `done` 重新出现 → 与原 F2「完成后仍留到 ack」一致，无冲突。
- 边界：只有 `wait_timeout` 字段残留 → 后续 `running` 仍归 timeout 直到 ack，语义符合「同状态只提示一次」；旧 ack store 里写 `running` 的历史记录不会误挡新 `wait_timeout` 提示（预期）。
- `git diff 59b033c..5e37024` 扰动仍限于 DEV-267 改动；DEV-266 的 `mark_wait_timeout` / `normalize_legacy_timeout` / `record_late_completion` / `wait_timeout` 回传未动；`dev..HEAD` 仍只 DEV-267 13 文件。
- 未发现修复引入的新问题（重点 inbox/ack/`deliver_reply`/DEV-266 wait_timeout 语义）。

## 六、复核结论

- **Verdict：PASS**。R1（Medium）关闭：真实 `running + wait_timeout` 进管理器收件箱 `timeout` 桶、ack 存 `wait_timeout`、`deliver_reply` ack-skip 命中、done 后以 `final_receipt` 重新出现；独立重跑 EXIT 0（check / smoke 354/0 / peer 61/0）。
- 非阻塞：L3（台账把 60 写成 61 的计数更正）、L4（`下一步` 括号里的旧基线号）建议在归档 commit 顺手改。
- 已 PASS 可继续：commit 本记录 → 归档 done → awf merge 入 dev（之后把验收第 5 条勾上）。

（本记录是本次唯一写入的文件；未改任何源码/账本/测试，未 commit。）
