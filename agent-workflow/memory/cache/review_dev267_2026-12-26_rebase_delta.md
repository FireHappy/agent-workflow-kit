# DEV-267 rebase delta 复核记录

- 复核者：**reviewer-dev267（独立 subagent，会话/名称 reviewer-dev267）**
- 复核类型：rebase delta 复审（只读；不改源码/账本/测试；唯一写入本记录）
- 工作区：`/Users/chenlin/Documents/GitHub/agent-workflow-kit.worktrees/DEV-267`
- 分支：`feat/DEV-267-notification-digest`；HEAD `28b9ce9a52a90b00add143f36981339651844cf2`；工作区干净
- 旧基线（已 PASS）：`59b033cce5dcae024c040c4d044066d7b175028c`
- **评审基线（本次）：`6b4492caec384b84f48a09cc280d575f948ebbd4`**（commit `6b4492c`；`28b9ce9` 仅为重冻基线账本 commit）
- rebase 目标：`dev` = `63d1e25a3ae40a3008eecd803e18a3b6ffd1e01e`（含 DEV-266）
- **结论：需修改**（R1 Medium ×1 / Blocker 0；另有 2 条 Low 台账文字观察）

## 一、范围核对（只读）

| 命令 | 结果 |
|---|---|
| `git rev-parse HEAD` / `git status --porcelain` | `28b9ce9…`，干净 |
| `git diff 6b4492c..HEAD --stat` | 仅 `agent-workflow/tasks/dev/current/DEV-267.md`（重冻基线的账本 commit） |
| `git diff 59b033c..6b4492c --stat` | 12 files +367/-63（含 DEV-266 进入 base、归档/恢复与重验） |
| `git diff dev..HEAD --stat` | 13 files +748/-22，全部为 DEV-267 自身改动：AGENTS.md、2 个 review 记录、DEV-267.md、current/README.md、routing.log、status.md、AGENTS 模板 ×2、agent-dispatch/SKILL.md、workflow-contract.md、awf-peer、awf-peer.test.js |
| `git diff --name-status dev..HEAD` | 13 项（A=2 个 review 记录 + DEV-267 账本，M=其余）；**无** README.md / docs/design.md / DEV-266 账本 / `bin/awf` 等 DEV-266 文件 → DEV-266 文档与 awf 改动未被撤 |
| `git diff dev..HEAD -- awf-peer` | 纯 DEV-267 增量：`needs_decision`、`deliver_reply` ack-skip、`_receipt_signature`、`update_receipt_anchor -> bool`、cmd_receipt 幂等、+202 行 inbox/ack 块（`inbox_ack_path` / `load_inbox_ack` / `save_inbox_ack` / `inbox_ack_lock` / `inbox_class` / `inbox_acked` / `inbox_item` / `inbox_items` / `render_inbox_digest` / `cmd_inbox`）、`inbox` 子命令、`send --needs-decision`。删除行仅为 DEV-267 替换的旧行，**没有任何 DEV-266 的 wait_timeout 行被删** |
| 函数名对账 | `comm -23 <dev 的函数名> <HEAD 的函数名>` 为空（dev 全保留）；HEAD 只多出上列 inbox/ack 相关函数 + `_receipt_signature` |
| ```python3 -m py_compile awf-peer``` | 通过（COMPILE_OK） |
| `awf-peer --help` / `awf-peer send --help` | 含 `inbox` 子命令与 `--needs-decision` |
| DEV-266 标记仍存于合并后 awf-peer | `mark_wait_timeout`(:109)、`normalize_legacy_timeout`(:121)、`record_late_completion`(:132)、`deliver_reply` 允许 `wait_timeout`(:3812)、`_wait_task_inner` 的 `deliver_reply(task, "wait_timeout", detail)`(:3693) / `mark_wait_timeout(task, timeout`(:3737)、`wait_timeout_default()`(:101) |
| 测试接缝 | dev 57 个 `test(`、旧基线 59 个、`6b4492c` 60 个；含 DEV-266 的新用例 `awf-peer: 旧 timeout JSON 在 status 查询时迁移为 running 并保留等待记录`；60 个全部运行通过 |
| 冲突解决结果 | `routing.log` 四行按时间：DEV-263 05:30 / DEV-265 06:27 / DEV-266 06:36 / DEV-267 07:25；`status.md` 由 `awf status` 重生成（含 DEV-267 review 行）；`done/README.md` 含 DEV-266 行、不含 DEV-267；`current/README.md:7` 含 DEV-267；`done/` 无 DEV-267；`git diff dev..HEAD -- routing.log` 恢复 263/265/267 三行 |
| 账本/入口新鲜度 | `check_workflow` 输出 `digest: b3d03e53` 同步通过；任务文件 `评审基线` = `6b4492ca…`；任务 `状态=review` 在 `current/`（归档后按流程回到 review，与当前状态一致） |

## 二、独立重跑（rebase 后基线）

命令（在 worktree 内）：

```sh
./agent-workflow/check_workflow.sh && bash test/smoke.sh && node --test dsh-awf-dashboard/test/awf-peer.test.js
```

结果：**EXIT=0**（输出存 `/tmp/dev267-rebase-delta-verify.log`）

- `check_workflow`：`全部检查通过`（208 行）；`dev [DEV-267] 评审基线 6b4492caec384b84f48a09cc280d575f948ebbd4（工作区干净，基线后仅账本改动）`；`AGENTS.md 入口与 project.yaml 同步（digest: b3d03e53）`
- `bash test/smoke.sh`：`通过 354 项，失败 0 项`
- `node --test dsh-awf-dashboard/test/awf-peer.test.js`：`tests 60 / pass 60 / fail 0 / skipped 0 / todo 0`，`duration_ms 67617.66`；其中 DEV-267 三条 `✔`（inbox 分类/digest/ack；ack-skip；--needs-decision）与 DEV-266 的旧 timeout 迁移用例均 `✔`
- 目标用例行：`ok dev [DEV-267] 字段完整`、`ok dev [DEV-267] 评审基线 6b4492ca…`；末尾 `✅ DEV-267 ...` 通过
- （注：台账写「peer 59」与实际 60 不一致，见 L1；实际=dev 57 + DEV-267 3 = 60，DEV-266 的 1 条已计入，**不影响通过**）

## 三、Findings

### R1 — **Medium** — rebase 合入 DEV-266 后，`wait_timeout` 任务永远不进 Manager 收件箱，`timeout` 桶事实上不可达；`deliver_reply` 的 `wait_timeout` ack-skip 也不可达

**证据（HEAD 6b4492c，行号为合并后 awf-peer）**

1. DEV-266 的 `mark_wait_timeout` 把等待超时任务保持为**运行态**：`awf-peer:109-119` → `task["status"] = "running"`；`task["wait_timeout"] = {"at","seconds","detail"}`；return `"wait_timeout"`。`_wait_task_inner` 非 dsh 超时走 `mark_wait_timeout(...)`（`:3737-3740`），dsh 分支 `deliver_reply(task, "wait_timeout", detail)`（`:3693`）。DEV-266 既有测试明确断言 `task.status == 'running'` 且 `sent_statuses == ['wait_timeout','done']`（test.js:1136-1170），并在旧 `status=timeout` 查询时迁移为 running（test.js:2823 起的「旧 timeout JSON 在 status 查询时迁移为 running 并保留等待记录」）。
2. DEV-267 的 `inbox_class` **只按 `task["status"]` 判断**：`awf-peer:4760-4776` 中 `if status in ("timeout", "wait_timeout"): return "timeout"`；`running`（即所有真实的 wait 超时任务）在 `:4776` 落到 `return None`。`inbox_items`（`:4809-4816`）以 `inbox_class(task)` 为唯一入口 → 实际 wait 超时任务不出现在 `inbox` / `--digest` / `--json`。
3. ack 侧同样对不上：`cmd_inbox` 的 `--ack` 先要求 `inbox_class(task)` 非空（`:4867-4871`），所以对 `running + wait_timeout` 任务 ack 直接 exit 1；`--ack-all` 只按 `inbox_items` 落 ack，也落不到它；即使能落，快照写的是 `task.get("status")` = `"running"`（`:4863-4875`），而 `deliver_reply` 的 ack-skip 用 `inbox_acked(task, status="wait_timeout")`（`:3819-3823`）与 `inbox_acked` 的 `want = status if status is not None else task.get("status")`（`:4779-4789`）比较时 `running ≠ wait_timeout` → skip 永远不会命中。
4. 文档/验收与实现矛盾：`dsh-awf-dashboard/skills/agent-dispatch/SKILL.md:295` 写「`timeout`（timeout / wait_timeout）」、`:297` 写「wait 超时只由 `wait` 提示一次（DEV-266 `wait_timeout`）」；`workflow-contract.md:105` 把「超时」列为 digest 汇总类别；任务 `agent-workflow/tasks/dev/current/DEV-267.md:22` 验收 `timeout|wait_timeout→timeout`。
5. 测试为何全绿没发现：DEV-267 inbox 用例（test.js:3150-3167）用的是**合成** `mk({task_id:'p-to', status:'timeout'})`（迁移前的旧形态），没有跑一条真实 wait 超时后的 `status=running + wait_timeout` 任务。且 `all_tasks()`（`:330-342`）不迁移旧 `timeout`，但 `cmd_status` → `refresh_task`（`:3609-3615`）会把旧 `timeout` 迁移成 `running + wait_timeout` 并 `save_task` → 旧的 `timeout` 项被拉取一次后也会从收件箱消失：`timeout` 类在 DEV-266 合并后**整个不可达**。
6. 这是 **rebase 引入的集成回归**：旧基线 `2d753fd` 时代等待超时写 `status=timeout`，DEV-267 分类正确；dev `63d1e25` 的 DEV-266 改为「running + `wait_timeout` 字段 + 投递状态 `wait_timeout`」后，DEV-267 的分类只跟 status 走，就漏掉了。

**手工复现（未污染工作区，临时 AWF_PEER_HOME）**

```sh
TMP=$(mktemp -d /tmp/dev267-wt-inbox-XXXXXX); mkdir -p "$TMP/tasks" "$TMP/logs"
# 写入模拟 wait 超时后的真实任务：status=running、wait_timeout{at,seconds,detail}、
# reply.sent_statuses=["wait_timeout"]（字段取自 mark_wait_timeout/_wait_task_inner）
AWF_PEER_HOME="$TMP" awf-peer inbox --json
# → "total": 0, "items": [], "counts": {}        （应出现 1 个 timeout 项）
AWF_PEER_HOME="$TMP" awf-peer inbox --ack t-wt
# → exit 1；stderr: awf-peer: 任务 t-wt 当前状态 running 不在收件箱（不是可行动项），无需 ack
AWF_PEER_HOME="$TMP" awf-peer inbox --all --json
# → total 0（连 --all 也看不到；应为 ack 后仍可回看）
```
（任务 JSON 字段：`task_id=t-wt, status=running, project=/tmp/proj-demo, title=wait timeout 后仍在跑的任务, wait_timeout={at:now-1000,seconds:1,detail:"等待超时（1s）…"}, reply={client:opencode,session_id:ses_caller,sent_statuses:["wait_timeout"]}`；临时目录 `/tmp/dev267-wt-inbox-YBejO2`，可用 `ls` 复核，非工作区文件）

**建议修法**（任选其一，但要自洽且补测试）

- 推荐（与验收标准一致）：抽出「收件箱状态」helper，如
  `def inbox_state(task): s = str(task.get("status") or ""); return "wait_timeout" if s == "running" and isinstance(task.get("wait_timeout"), dict) else s`
  - `inbox_class` 的 timeout 分支用 `inbox_state(task) in ("timeout","wait_timeout")` → `"timeout"`；
  - `inbox_item` 暴露用于 ack 的状态键（`status` 或新增 `ack_status`）= `inbox_state(task)`；
  - `cmd_inbox` 的 `--ack` / `--ack-all` 快照写 `inbox_state(task)`（wait 超时写 `"wait_timeout"`，**不要写 `"running"`**）；
  - `inbox_acked` 缺省 `want = inbox_state(task)`，与 `deliver_reply(..., status="wait_timeout")` 的显式 status 对齐；
  - 需要一个测试：真实（或按 `mark_wait_timeout` 字段构造的）`running + wait_timeout` 任务 → `inbox --json` 有 `timeout` 项 → `--ack` 成功、收件箱隐藏、`--all` 可见、ack store 写 `"wait_timeout"` → `deliver_reply` 该状态被 skip（`reply.acked_skip=="wait_timeout"`）；之后任务变 `done` 应作为 `final_receipt` 重新出现（新状态）。
- 或者相反：认定 wait 超时不属于收件箱可行动项，那就删掉 `timeout/wait_timeout` 的收件箱宣称（SKILL:295、contract:105、AC:22、`timeout` 标签），同时去掉 `deliver_reply` 的该分支 —— 但这与 AC 原文冲突，不推荐。

> 在 R1 修好前，`awf-peer inbox` 的 `timeout` 类对 DEV-266 之后的真实任务永远为空，Manager 只能靠 `wait` 的一次性回传看到等待超时，`inbox --digest` 的「超时」桶也不会被聚合。属于对验收标准的明确缺口，故定级 Medium。

### L1 — Low — 台账重验计数写成 `peer 59`，实测 60

- `agent-workflow/tasks/dev/current/DEV-267.md` 的 Execution Log 07:58 verify 行写「check/smoke 354/peer 59」；本机重跑 `node --test ...` 是 `tests 60 / pass 60`（dev 分支 57 + DEV-267 3 = 60；含 DEV-266 的 1 条新用例）。属历史文字，不影响通过；建议把 59 改为 60 或注明。
- 证据：`git show dev:...test.js | grep -c "^test("` = 57；旧基线 59；`6b4492c`/HEAD = 60；`node --test` 输出 `tests 60 / pass 60`。

### L2 — Low — 台账「下一步」与验收勾选落后于当前 review 状态

- `DEV-267.md` 的 `### 下一步` 仍写「已归档 done；reviewer-dev267 delta 复审 PASS（旧 a5a6554 → 新基线 59b033c）。下一步：awf merge 入 dev…」，未提 rebase 后回到 review 与本次 rebase delta 复审。
- 验收标准第 5 条已勾 `[x]`，但其中「归档 done；awf merge 入 dev 并清理 worktree」目前尚未发生（当前 `review`，`current/DEV-267.md` 存在，worktree 仍在）。建议在完成修复/重验后一并把文案与勾选对齐当前状态（或先取消该勾，待 merge 后再勾）。

## 四、复核结论

- **Verdict：需修改**（仅 R1 一项 Medium，需改 awf-peer 分类/ack 状态键并补真实 `wait_timeout → inbox → ack → ack-skip` 用例；L1/L2 为可顺手修正的账本文字）。
- 其余 rebase 冲突解决与范围核对**无新增问题**：相对 dev 仅 DEV-267 改动、DEV-266 的 `mark_wait_timeout` / `normalize_legacy_timeout` / `record_late_completion` / `wait_timeout` 回传全部保留（awf-peer 为 auto-merge，无丢行）、routing.log 四行有序、status.md 已重生成、done/current 索引正确、digest `b3d03e53` 新鲜、基线 `6b4492ca…` 一致、独立全量重跑 EXIT=0（smoke 354/0、peer 60/0）。
- 修复后请重跑全量验证、重冻基线，再来一轮 old→new delta 复审。

（本记录是本次唯一写入的文件，未改动任何源码/账本/测试，未 commit。）
