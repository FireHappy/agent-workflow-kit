# DEV-267 独立复核记录 · old→new delta 复审

**复核者：reviewer-dev267（独立 subagent，会话/名称 reviewer-dev267）**

**评审基线：59b033cce5dcae024c040c4d044066d7b175028c**（旧基线 `a5a65547ed808fb03bb8512afb0eb5dc5043a971` → 新基线 `59b033cce5dcae024c040c4d044066d7b175028c`）

| 字段 | 内容 |
|------|------|
| 复核者 | **reviewer-dev267（独立 subagent，会话/名称 reviewer-dev267）** — 非实现者，只读 delta 复审 |
| 旧评审基线 | `a5a65547ed808fb03bb8512afb0eb5dc5043a971`（首轮复核 → 需修改，F1–F6） |
| 新评审基线（只读该 SHA） | **`59b033cce5dcae024c040c4d044066d7b175028c`**（fix commit `59b033c`） |
| 被复核对象 | `/Users/chenlin/Documents/GitHub/agent-workflow-kit.worktrees/DEV-267`，分支 `feat/DEV-267-notification-digest` |
| 复核时 HEAD | `5a2ab3393f0c24c8c41a84dc553aa3221034bbdd`（`59b033c..HEAD` 仅 `agent-workflow/tasks/dev/current/DEV-267.md` +2/-1：评审基线字段更新 + 一条 review log；无代码/测试/文档改动） |
| delta 范围 | `git diff a5a6554..59b033c`（10 files changed, 249 insertions(+), 40 deletions(-)：awf-peer、peer 测试、SKILL.md、workflow-contract、AGENTS 模板×2 + `AGENTS.md` digest、DEV-267 账本、首轮复核记录） |
| 旧→新 HEAD 差异 | `git diff 59b033c..HEAD --name-only` → 仅 `agent-workflow/tasks/dev/current/DEV-267.md`（重冻基线） |
| 复审时间 | 2026-12-26 07:49 ~ 07:55 CST |
| Verdict | **PASS**（F1–F6 全部关闭；未发现新的 blocker/medium） |

## 结论

**PASS。** 在只读的新基线 `59b033c` 上独立重跑三条验证命令全部 exit 0（check「全部检查通过」、smoke 通过 354 项 / 失败 0 项、peer test 59 pass / 0 fail / 0 skipped，含新增的跨秒锚点幂等、`--needs-decision` 端到端、running ack 报错断言）。逐条核验首轮 F1–F6 的修复 diff，均为针对根因的修复而非绕过，且没有引入新的 blocker/medium：

- **F1 关闭**：`_receipt_signature` 比较归一化回执内容（忽略 `updated_at/task_id/source`），一致时保留旧 `updated_at`、不写 task；跨秒重跑实测 sha256/mtime 不变并输出「锚点未变化（内容一致，未重写）」，内容变化时仍正常更新锚点。
- **F2 关闭**：新增 `awf-peer send ... --needs-decision` → `task.needs_decision=true`（`dispatch` 池 / 非池两条路径都传）；`inbox_class` 对 `needs_decision` 优先（cancelled/superseded/expired 除外），完成后仍留到 `--ack`；SKILL/workflow-contract/AGENTS 模板写明 gate 走 `awf inbox`。
- **F3 关闭**：`--ack-all` 用 item 快照 `status` 落 ack；显式 `--ack` 走当前 load 并校验 `inbox_class`。
- **F4 关闭**：`inbox_acked(task, status=None)`，`deliver_reply` 传被投递的 `status`；实测 `task.status=starting` + ack status `timeout` 时按 `status="timeout"` 判为已读，不传时按 task.status 判否。
- **F5 关闭**：ack store 读写加 `fcntl.flock`（`inbox-ack.json.lock`，`0o600`，finally 解锁）；`--ack` 对非可行动项报错 exit 1 且不写 store。
- **F6 关闭**：新增/加强测试：锚点跨秒幂等（文本 + mtime + 文件内容）、`--needs-decision` 端到端（send → done → needs_decision → ack 消失）、running `--ack` 报错、needs_decision 优先级。peer tests 58 → 59。

非阻塞观察（不要求本轮修改）见文末。修掉首轮 F1–F6 后可归档 merge。

## 独立重跑（worktree 内，新基线 59b033c 代码；未改源码/账本/测试，未 commit）

命令（与任务 `验证` 字段一致）：

```
cd /Users/chenlin/Documents/GitHub/agent-workflow-kit.worktrees/DEV-267
./agent-workflow/check_workflow.sh && bash test/smoke.sh && node --test dsh-awf-dashboard/test/awf-peer.test.js
```

结果：**EXIT=0**（判令日志 `/tmp/dev267-delta-verify.log`）

| 段 | 结果 |
|----|------|
| `./agent-workflow/check_workflow.sh` | 「全部检查通过」；含 `AGENTS.md 入口与 project.yaml 同步（digest: b3d03e53）`、`ok dev [DEV-267] 评审基线 59b033cce5dcae024c040c4d044066d7b175028c（工作区干净，基线后仅账本改动）`、`dev [DEV-267] 字段完整` |
| `bash test/smoke.sh` | 「通过 354 项，失败 0 项」 |
| `node --test dsh-awf-dashboard/test/awf-peer.test.js` | `tests 59 / pass 59 / fail 0 / skipped 0 / todo 0`，`duration_ms 67335.458375` |

peer 测试日志中新/改的三条 DEV-267 用例均通过并执行真实断言：

- `✔ DEV-267 awf-peer inbox：只列可行动项 / digest 聚合 / ack 已读 (692.20ms)` — 含 F5 `--ack p-run` → `code=1` 且 stderr `/不在收件箱/`；F2 手造 `needs_decision:true` 的 waiting task → `class=needs_decision`。
- `✔ DEV-267 ack 后同状态不再重复自动回传（ack-skip） (1298.38ms)`。
- `✔ DEV-267 --needs-decision 报告任务归 needs_decision，完成后仍保留到 ack（F2） (1168.10ms)` — 真实 `awf-peer send ... --needs-decision --no-reply --wait` 后断言 `task.needs_decision===true`、`status==='done'`、inbox item `class==='needs_decision'`、`--ack` 后该 task 消失。
- 既有 `✔ awf-peer: 消息治理 cancel / supersede / TTL 过期 + 结构化回执解析与锚点 (1843.54ms)` 已加强：首轮渲染后 `sleep 1100ms` 再 `receipt --anchor`，断言 `rec2.code===0`、stdout 含 `/锚点未变化/`、`readFileSync(anchor)` 与之前逐字节相等、`statSync(anchor).mtimeMs` 不变、区块仅 1 个。非空跑。

运行前后 `git status --porcelain` 为空（干净）。所有手工验证只在 `/tmp` 临时 `AWF_PEER_HOME` 下做，未污染 worktree。

## F1–F6 关闭证据（逐条）

### F1 · Medium → 已关闭 · `receipt --anchor` 跨秒幂等

- 修复位置：`awf-peer:4063` 新增 `_receipt_signature`（`json.dumps(normalize_receipt(receipt), sort_keys=True, ensure_ascii=False)`）；`cmd_receipt:4274-4297` 在解析出的 `normalize_receipt(parsed)` 与已有 `task.receipt` 签名一致时 `pass`（保留旧 `updated_at`，`changed=False`），只有内容变化时才刷新 `updated_at` 并 `changed=True`；落盘条件 `if changed or not isinstance(task.get("receipt"), dict) or task.get("receipt") != fresh_receipt:` 使一致时不 `save_task`。
- 正确性：`normalize_receipt` 只挑 8 个规范字段（`receipt_version/target_task_id/branch/worktree/commit/verification/unverified/capability_boundary`+`missing`），不含 `updated_at/task_id/source`，所以「内容一致」比较语义正确；`fresh_receipt` 仍会回填旧 `updated_at/task_id/source`。全仓只有 `cmd_receipt` 写 `task["receipt"]`（4285/4296），且首次总是带 `updated_at`，正常路径不会出现缺失。
- 手工复现（临时 `AWF_PEER_HOME=/tmp/dev267-delta-anchor-jPAbQ7`，任务 `p-anchor` 的 `result` 内嵌合法回执 JSON）：
  - run1 → `锚点已更新：…/anchor.md`，sha256 `9af8b49ee88096cd858127ef0cb17f5254e54b854da6ff5148d1980f7ede1591`，mtime `1798242562`
  - sleep 2 → run2 → `锚点未变化（内容一致，未重写）：…/anchor.md`，sha256 与 mtime **完全不变**（`IDEMPOTENT-OK`）
  - 把 result 回执里的 `commit` 改成 `feedface` 后再 run3 → `锚点已更新`，锚点中出现 `feedface`（内容变化仍会更新）
- 首轮 F1 的「每次刷新 `updated_at` → 区块时间戳变 → 每次都重写」根因已消除。

### F2 · Medium → 已关闭 · `needs_decision` 可达性

- 修复位置：`dispatch(...)` 新增 `needs_decision: bool = False` 参数（`awf-peer:3503-3505`），`:3535-3537` 设 `task["needs_decision"]=True`；`cmd_send` 池路径（`:4449-4451`）与非池路径（`:4491-4493`）都传 `getattr(args,"needs_decision",False)`；`:4871-4873` 给 `send` 子命令加 `--needs-decision`。grep 全仓 `dispatch(` 仅这两处调用，均已接上。
- `inbox_class:4675-4691`：先排除 `cancelled/superseded/expired`，再 `if task.get("needs_decision"): return "needs_decision"`（优先于 done/error/timeout，完成后仍保留），之后才走 `done→final_receipt / error→failure / timeout|wait_timeout→timeout / blocked|needs_decision→needs_decision`。
- 手工验证（临时 `/tmp/dev267-delta-inbox-ZIG2y6`）：`n-run`(running,flag)、`n-done`(done,flag)、`n-cancel`(cancelled,flag)、`d`(done)、`r`(running) → inbox 列出 3 项 `[('d','final_receipt','done'), ('n-run','needs_decision','running'), ('n-done','needs_decision','done')]`，`n-cancel` 被排除（作废状态即使 flag 也不再打扰）；`--ack n-done` 后剩 `['d','n-run']`。
- 端到端测试见上（真实 `send --needs-decision`，非手造）。
- 文档：SKILL.md 第九节、workflow-contract、两份 AGENTS 模板、`AGENTS.md` digest `b3d03e53` 均写明 `needs_decision` 来自 `blocked` 或 `awf-peer send --report --needs-decision` 显式标记、完成后仍列到 `--ack`，且账本 gate 看 `awf inbox`；`awf check` 校验 digest 一致。
- 说明：`needs_decision` 优先于 done/error 是有意口径（显式标记的阻塞一直保留到 ack），已在 SKILL/合同注明；`wait_timeout` 仍是历史兼容的分类名（首轮已提，属文档措辞，未阻塞）。

### F3 · Low → 已关闭 · `--ack-all` 快照 status

- 修复位置：`cmd_inbox:4773-4804`。`--ack-all` 遍历 `inbox_items(...)` 快照，`targets[item["task_id"]] = item.get("status")` 用 item 的 `status` 落 ack（不再对同一 id 重新 load 当前状态）；显式 `--ack <id>` 才 `load_task(task_id)` 取当前状态，并先校验 `inbox_class(task)` 非空否则 `raise PeerError("任务 %s 当前状态 %s 不在收件箱…")`。
- 手工验证：`--ack-all --json` 后 `inbox-ack.json` 三条分别记的是快照时的 `done/done/running`（`n-done` 先被单独 ack 为 done），与快照一致，不再有「按新状态永久隐藏」的 TOCTOU 路径。

### F4 · Low → 已关闭 · ack 判断用被投递的 status

- 修复位置：`inbox_acked(task, store=None, status=None)`（`awf-peer:4694-4704`）`want = status if status is not None else task.get("status")`；`deliver_reply` `:3750-3753` 改 `inbox_acked(task, status=status)` 后写 `reply["acked_skip"]=status`。
- 手工验证（临时 `/tmp/dev267-delta-ack-*`，ack store `{"t1":{"status":"timeout"}}`，task `{"task_id":"t1","status":"starting"}`）：`inbox_acked(t, status="timeout")` → True；`inbox_acked(t)` → False；`inbox_acked(t, status="done")` → False。
- `deliver_reply` 顺序未变：先 `status in sent` 返回，再 ack 判断，再 `send_reply_to_caller`；acked_skip 时 `sent_statuses` 不追加、不加 `sent_at`，两个调用点（`wait_task` / `refresh_task`）随后都 `save_task`，持久化成立（ack-skip 用例验证回调计数仍为 1 且 `reply.acked_skip` 已写）。

### F5 · Low → 已关闭 · ack store 锁 / `--ack` 校验

- 修复位置：新增 `inbox_ack_lock()`（`:4660-4673`）用 `fcntl.flock(fd, LOCK_EX)`，`finally` 解锁并关 fd；`cmd_inbox` 在锁内 `load_inbox_ack() → 写 store → save_inbox_ack()`。`--ack` 对 `inbox_class(task)` 为空的 task 抛 `PeerError`。
- 手工验证：`--ack r`（running）exit=1，stderr `awf-peer: 任务 r 当前状态 running 不在收件箱（不是可行动项），无需 ack`，且 `inbox-ack.json` 未出现 `r`；ack 后目录出现 `inbox-ack.json.lock`（`0o600`，空锁文件，正常）。测试中同一断言 `code===1` + `/不在收件箱/`。
- 首轮其余 F5 小项（`--project` 子目录归一化、store 清理、acked_skip 旧值）未在本轮修，仍为 Low/可选，不阻塞；见下「非阻塞观察」。

### F6 · Low → 已关闭 · 测试加强

- `awf-peer.test.js:2879-2892`：锚点用例加 `statSync`、`sleep 1100ms` 跨秒重放、断言输出「锚点未变化」+ 文件文本 sha 相等 + `mtimeMs` 相等（首轮 F1 缺口）。
- `:3201-3212`：`--ack p-run` 报错 exit1；手造 `needs_decision:true` waiting task → `class=needs_decision`。
- `:3251-3275`：新增 `DEV-267 --needs-decision 报告任务归 needs_decision，完成后仍保留到 ack（F2）` 端到端用例。
- peer 测试 58 → 59 pass；全套重跑 59 pass / 0 fail。

## 非阻塞观察（不要求本轮修改，不构成本轮 verdict 的阻断项）

1. **`needs_decision` 覆盖终态分类**：带 flag 的任务 done 后归 `needs_decision` 而非 `final_receipt`，error 后也归 `needs_decision` 而非 `failure`。这是本轮有意的口径且 SKILL/合同已写明「完成后仍留到 `--ack`」，Manager 仍需 `--ack` 才清净。若日后希望失败优先展示，可在 `inbox_class` 里让 error 先于 flag，但当前文档一致，不阻塞。
2. **遗留回执缺 `updated_at` 的边角**：`cmd_receipt:4303` 锚点时间戳用 `fresh_receipt.get("updated_at") or now_ms()`；若某 task JSON 的 `receipt` 是手写且无 `updated_at`，F1 的签名相等分支会保留 `None`，`or now_ms()` 仍会跨秒漂移。全仓只有 `cmd_receipt` 写 `receipt` 且首次必带 `updated_at`，正常路径不可达，仅提醒不要手工造 receipt 缺字段。
3. 首轮 F5 中未修的可选项：`inbox_items` 的 `--project` 只做 `os.path.realpath` 字符串比较（未走 `normalize_project` 的 git toplevel 归一），Manager 传项目子目录时可能匹配不到；ack store 无清理；`acked_skip` 旧值残留。均为 Low/卫生项，可在后续清理，不阻塞本轮。
4. 首轮 F1 附带建议（`--json` 增加 `anchor_changed`）未做，仍仅文本模式给出「锚点已更新/未变化」；不是 finding，保持现状即可。

## 说明

- 本轮只读 `59b033c`（`59b033c..HEAD` 仅账本），未改任何源码/账本/测试，未 commit；唯一写入是本记录文件 `agent-workflow/memory/cache/review_dev267_2026-12-26_delta.md`（写入后 worktree 仅此文件 dirty 属预期；主线 commit 本记录后可归档 / merge）。
- 手工验证临时目录：`/tmp/dev267-delta-anchor-jPAbQ7`（F1）、`/tmp/dev267-delta-inbox-ZIG2y6`（F2/F3/F5）、`/tmp/dev267-delta-ack-*`（F4）。验证日志 `/tmp/dev267-delta-verify.log`。
