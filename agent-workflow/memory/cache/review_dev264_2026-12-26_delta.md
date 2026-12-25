# DEV-264 独立复核记录 · old→new delta 复审

| 字段 | 内容 |
|------|------|
| 复核者 | review-dev264（独立复核，未参与实现） |
| 被复核对象 | worktree `/Users/chenlin/Documents/GitHub/agent-workflow-kit.worktrees/DEV-264`，分支 `feat/DEV-264-process-optimizations` |
| 旧基线 | `afac6e1267da7aa7e055633e4af7350d0e84820a` |
| **新基线（只读该 SHA）** | `957ff9d4e66ec74b1a5333bbfb8524a6869d3b87` |
| 复核时 HEAD | `a122e94`（新基线后仅 2 个账本文件：`agent-workflow/tasks/dev/current/DEV-264.md`、`tasks/status.md`，+6/-2；代码与 957ff9d 相同） |
| delta 范围 | `git diff afac6e1..957ff9d`（10 files, +247/−33；其中 957ff9d 修复提交 7 files, +227/−22） |
| 复审时间 | 2026-12-26 06:15 ~ 06:20 CST |
| Verdict | **通过** |

## 结论

首轮 1 个阻塞 F1 + 8 个非阻塞 F2–F9 已逐条核实闭环；新基线 `957ff9d` 重跑 `awf check` / smoke / node test 全过（smoke **304/0**、node **53/0**）；手测 merge-lock 锁 JSON（无锁/持锁/过期）、overview 在 worktree 内的 sessions/pools/peer、anchor 双任务块、`--supersede` 对 cancelled 的前置报错（不产生新任务）、governed 状态回传可达性，全部符合预期。**无新阻塞项，Verdict = 通过。**

**注意**：本记录写入后 tree 变 dirty（仅本文件 untracked），`awf check` 的 review 脏检查会 FAIL；主线 commit 本记录（`agent-workflow/` 下账本改动）后恢复通过，无需改代码。

## delta 改动文件（`git diff --stat afac6e1..957ff9d`）

```
 agent-workflow/memory/cache/review_dev264_2026-12-26.md    | 135 +++++
 agent-workflow/tasks/dev/current/DEV-264.md               |  21 +-
 agent-workflow/tasks/dev/current/README.md                |   2 +-
 agent-workflow/tasks/status.md                            |   8 +-
 dsh-awf-dashboard/skills/agent-dispatch/SKILL.md           |   6 +-
 dsh-awf-dashboard/skills/agent-dispatch/scripts/awf-peer  |  33 ++++-
 dsh-awf-dashboard/skills/agent-workflow-scaffold/bin/awf  |  42 ++++--
 dsh-awf-dashboard/skills/agent-workflow-scaffold/references/workflow-contract.md | 2 +-
 dsh-awf-dashboard/test/awf-peer.test.js                    |  16 ++
 test/smoke.sh                                              |  15 +++
 10 files changed, 247 insertions(+), 33 deletions(-)
```

## F1–F9 逐条闭环核对

| 项 | 结论 | 新基线位置 | 核对依据 |
|----|------|------------|----------|
| F1 merge-lock 无锁 JSON 非法 | ✅ 已闭环 | `awf:3633` `merge_lock_json` 重写：`locked/expired/exp` 变量，空时 `exp=0`；`awf:3570-3573` 写入 `pid`/`host` | 工作树内无锁：`{"locked":false,…,"expires_epoch":0,"expired":false}` → Python `json.load` OK；临时克隆持锁：`locked:true, pid:"33052", host:"MacBook-Pro-2.local", expires_epoch:1798237032 (int)` → parse OK；释放后 `locked:false, exp:0`；TTL 1s 过期后 `locked:true, expired:true` → parse OK。smoke 新增持锁+无锁两条 `json.load` 严格断言 |
| F2 `--append --worker` 示例矛盾 | ✅ 已闭环 | `agent-dispatch/SKILL.md:211` | 示例改为 `send --ticket … --append "补充内容"`，注释「不加 --worker/--pool：复用原任务的目标会话」；全文无残留错误示例（旧文本只在首轮复核记录里） |
| F3 merge 锁 TTL 默认值文档 600 vs 代码 1800 | ✅ 已闭环 | `workflow-contract.md:71` | 改为「TTL 默认 1800s」，与 `awf:3653/3697/3717` 的 `ttl=1800` 一致 |
| F4 TTL 可组合 `1h30m` 文档不实 | ✅ 已闭环 | `agent-dispatch/SKILL.md:222` | 改为「**单个数值+单位**；不支持 `1h30m` 这类组合写法」，与 `parse_ttl` 的 `re.fullmatch` 一致 |
| F5 governed 状态不回传、governed 分支死代码 | ✅ 已闭环 | `awf-peer:3620` 白名单 `("done","error","timeout") + GOVERNED_STATUSES` | 实测：给 cancelled 任务设 reply 后 `wait`，任务 JSON `reply.last_attempt_status="cancelled"`（已进入发送路径；假 session 报 session/not-found 记录在 last_error）→ governed 分支可达、sent_statuses 幂等逻辑仍保留 |
| F6 `--supersede` 对不可取代旧任务留孤儿任务 | ✅ 已闭环 | `awf-peer:4194-4198` dispatch 前 `load_task(args.supersede)` 校验 done/error 与 governed（superseded 除外，与 `mark_superseded` 允许 superseded 幂等返回一致） | 临时 home：cancelled 任务 `q-cancel`（ticket DEV-900）`send --supersede q-cancel` → rc=1「任务 q-cancel 已 cancelled，不能再标 superseded」；tasks 目录文件数 3→3（q-a、q-b、q-cancel），无新孤儿任务。node 测试新增 stderr 断言 |
| F7 worktree 内 overview sessions/pools/peer 为空 | ✅ 已闭环 | `awf:4053-4059` 用 `git worktree list --porcelain` 第一项 realpath 作 `peer_root`（输出新增 `peer_project`）；list/pool/peer 过滤都用 peer_root | 在 DEV-264 worktree 内 `awf overview --json`：`project`=worktree、`peer_project`=主仓库；sessions `{dsh:(3 running,87 idle), opencode:(0,2), claude:(0,7), codex:(0,1)}`（之前全空）；pools dsh 5/2/3、opencode 1、claude 4；peer_tasks `{timeout:28, awaiting_receipt:9, running:62}`（之前全 0）；tasks 2/1/0、decision 1、worktrees 3、unmerged 2；严格 `json.load` 通过 |
| F8 pid/host 空 + `--no-peer` 文案 | ✅ 已闭环 | `awf:3570-3573`；`awf:3984` `PEER_MISSING` | 持锁 JSON pid=33052 host=MacBook-Pro-2.local（非空）；`overview --json --no-peer` 的 `peer_tasks.error` / `sessions.error` = 「已跳过（--no-peer）」 |
| F9 receipt anchor 只换首块会覆盖别的任务 | ✅ 已闭环 | `awf-peer:4053` `update_receipt_anchor(path, block, task_id="")` 按 `<!-- awf:receipt:start task=<id> -->` 定位并只替换该块，未找到则追加 | 临时 home：anchor 空 → receipt q-a（块1）→ receipt q-b（块2）→ 块数 2；再 `receipt q-a` → 块数仍 2、两个 `task=` 标记都在、Intro 行保留；node 测试新增双块断言 |

## 独立重跑（新基线工作树，当前 HEAD `a122e94`，代码=957ff9d）

```
$ ./agent-workflow/check_workflow.sh
→ 全部检查通过（exit 0）

$ bash test/smoke.sh
→ 通过 304 项，失败 0 项（exit 0；首轮 301，+3 条严格 JSON 断言全过）

$ node --test dsh-awf-dashboard/test/awf-peer.test.js
→ tests 53 / pass 53 / fail 0（含新增 F6/F9 断言）
```

## 手测补充（临时目录独立克隆 / 临时 `AWF_PEER_HOME`，未污染 worktree）

- **merge-lock `--json`**：真实 worktree 无锁 → `locked:false, expires_epoch:0`（exit 0，JSON parse OK）；临时克隆中 `acquire --ttl 60 --task T1 --json` → `locked:true, pid:"33052", host:"MacBook-Pro-2.local", expires_epoch:1798237032`；`status --json` 同值；`release` 后 `locked:false, exp:0`；`acquire --ttl 1` 后 sleep 2 → `locked:true, expired:true`（parse OK）。
- **overview（worktree 内）**：`peer_project` 归一化生效，sessions/pools/peer_tasks 非空（数字见 F7 行）；顶层键含 `peer_project` 与原有全部键。
- **anchor 双任务块**：见 F9 行（2 块共存、按 task 更新、重复运行幂等、非回执正文保留）。
- **`--supersede` cancelled**：见 F6 行（rc=1、tasks 数不变）。
- **governed 回传可达**：见 F5 行（cancelled 任务 wait 触发 `last_attempt_status=cancelled`；发送失败仍按原逻辑记 `last_error` 不抛）。
- **回归抽查**：`TERMINAL_STATUSES` 仍无引用；`refresh_task` 早返回不含 timeout、late-completion 逻辑未动；`awf check` 的 DEV-262 重号门禁与评审基线 gate 未在 delta 中被改动。

## 新 findings（delta 引入/遗留）

均 **非阻塞**，不影响通过：

- **N1（非阻塞，账本文案）** `agent-workflow/tasks/dev/current/DEV-264.md:17` 的「下一步」字段仍写旧基线 `afac6e1…`（第 18 行 `评审基线` 已更新为 `957ff9d`）。建议主线提交本记录时顺手把「下一步」改成 957ff9d/复审状态，避免后续读者混淆。
- **N2（非阻塞，注释）** `awf-peer:3615` `deliver_reply` 的 docstring 仍写「任务进入终态（done/error/timeout）时回投发起会话」，F5 修复后也回投 governed 状态，注释可同步（不影响行为）。

## 剩余风险 / 非阻塞项

- F5 的 governed 回传仅通过「wait 触发发送尝试」验证可达性（假 session 报错被按原逻辑记入 last_error）；未在真实 DSH/OpenCode/Codex 会话上等待并接收治理回传消息。
- overview 的 `peer_root` 取 `git worktree list --porcelain` 第一项作为主检出；裸仓库/特殊 worktree 布局未测（常规仓库 + linked worktree 已测）。
- 本轮只审 `afac6e1..957ff9d` 的 delta 与两道回归抽查，未重做首轮全量对照表（首轮结论见 `review_dev264_2026-12-26.md`）。
- 复核只读基线 SHA 的代码；未改实现、未 push、未动主仓库 dev 或他人文件；仅新建本 delta 记录文件。
