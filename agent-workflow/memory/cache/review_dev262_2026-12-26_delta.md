# DEV-262 独立复核记录（delta 复审）

| 字段 | 内容 |
|------|------|
| 复核者 | review-dev262（本会话 session id：`32692765-2490-44c8-87a1-fa44cf90a8be`） |
| 被复核者 | session-0513380d（实现者） |
| 被复核对象 | worktree `/Users/chenlin/Documents/GitHub/agent-workflow-kit.worktrees/DEV-262`，分支 `feat/DEV-262-task-id-allocator` |
| 基线 | HEAD `97ac339d0a08cd3ca50dc518d6ddb4625e0e1e13`（dev；其 tree `b140352913ddd0c04034b3cffaae27e2496a79f4`） |
| 复核快照 | tree `53571bdd7f1bb01108470166cc528459412e627d`（`git write-tree` 实测相同；工作区相对 index 无改动，`git diff --stat` 为空） |
| 复核时间 | 2026-12-26 05:39:44 ~ 05:46 CST（Asia/Shanghai） |
| 复审性质 | 首审 7b6d37fc（verdict 需修改，F1–F6）后的 delta 复审 |
| Verdict | **通过** |

## 结论

首审 F1–F6 六项均确认已修复且修复正确；独立重跑 `check_workflow.sh` / `test/smoke.sh` / `npm test` 全部通过；独立复现首审场景（4 linked worktree + 预置 stale 锁 + 8 并发 `awf task-id dev`）连续 10 轮无重号、无残留锁。无阻塞问题，**Verdict = 通过**。

复核全程只读：未修改任何实现文件 / 文档 / 账本，未 `git add` / commit / push；仅在 `agent-workflow/memory/cache/` 新建本复核记录文件（untracked）。

## F1–F6 逐项核对（行号均为 `dsh-awf-dashboard/skills/agent-workflow-scaffold/bin/awf`）

| 项 | 结论 | 位置 | 核对依据 |
|----|------|------|----------|
| F1 stale 锁回收竞态 | ✅ 已修 | `task_id_lock()` 608–635（guard 615–617、二次判陈旧 618、`mv "$lock" "$lock.stale.$$"` 619、清 guard+重试 620–623、guard 遗弃清理 627–629） | guard 目录把「判陈旧 + mv 接手」串行化；只有 `mkdir "$guard"` 成功的等待者才会二次判陈旧并挪锁，其他等待者 mkdir 失败直接跳过睡眠；mv 原子接手后 `continue` 重新竞争 mkdir lock。独立复现见下，10 轮 × 8 并发 + 10 轮 × 16 并发均 0 重号 |
| F6 等满 30s 才回收 | ✅ 已修 | 615–616（`i % 20` 判陈旧）、631（`sleep 0.05`） | 每 20 轮 ≈ 1s 抽查 stale；实测预置 stale 锁单进程接手 1.39s，8 并发整批 2.81–3.08s（修复前 30s） |
| F2 全角括号被当变量名（set -u） | ✅ 已修 | 613 `${lock}（`、664 `${claim}（`、688 `${type}（`、1415 `${declared}（` | 全文件 `grep -nE '\$[A-Za-z_][A-Za-z0-9_]*（'` 无残留；`awf task-id --claim DEV-abc` 实测中文友好报错 exit 1，无 `unbound variable` |
| F3 `--claim DEV-08` 前导 0 | ✅ 已修 | 666–668 `num=$((10#$num))` + `printf '%s-%03d'` | 实测 `--claim DEV-08` 输出 `已登记已占用号：DEV-008`（exit 0） |
| F4 validate 不一致报两次 | ✅ 已修 | `task_id_duplicates` 718–719 `dups_only`、747–749 过滤 `MISMATCH`；validate 3347 `task_id_duplicates dups-only`；`validate_task_file` 3220 报一次 | 实测 `validate` 输出含「不一致」仅 1 行（`标题 ID 与文件名不一致：标题 [DEV-091] / 文件 DEV-090`）；`check` 也只报 1 行；重复 ID 在 validate/check 里仍各报 1 条 |
| F5 `.awf-task-id.tmp` 固定名 | ✅ 已修 | 720 `mktemp "${TMPDIR:-/tmp}/awf-task-id.XXXXXX"` | 全文件已无 `awf-task-id.tmp` 固定名；临时文件用完 `rm -f "$tmp"`（744） |

## 独立重跑（自己在 worktree 内执行）

```
$ ./agent-workflow/check_workflow.sh
→ 全部检查通过（exit 0）

$ bash test/smoke.sh
→ 通过 281 项，失败 0 项（exit 0）

$ (cd dsh-awf-dashboard && npm test)
→ tests 115 / pass 115 / fail 0 / cancelled 0 / skipped 0 / todo 0（exit 0）

$ bash -n dsh-awf-dashboard/skills/agent-workflow-scaffold/bin/awf && bash -n test/smoke.sh
→ OK
```

smoke §38（`test/smoke.sh:1517-1641`）新增 4 项断言确实覆盖本轮修复：

- 1580 附近 `--claim 非法格式友好报错（全角括号不再 unbound variable）` → F2
- 1586 附近 `--claim DEV-08 前导零归一为 DEV-008` → F3
- 1602 附近 `stale 锁 + 8 并发取号无重号（原子接手，锁已清）` → F1/F6
- 1632 附近 `awf validate 只报一次文件名/标题 ID 不一致` → F4

## 独立 F1 复现（首审场景，不复用实现者结果）

临时目录内自建：`awf init` 建项目 → `git init` → commit → `git worktree add` 建 4 个 linked worktree（wt1..wt4，分支 b1..b4）。在 `proj/.git/awf-task-id/`（git common dir）预置 `lock/` 并 `touch -t 202601010000 lock` 使其陈旧。每个并发进程从 4 个 worktree 之一（i%4）执行 `awf task-id dev`。

| 场景 | 结果 |
|------|------|
| stale 锁 + 8 并发 × 10 轮 | 每轮 8 行 / 8 个唯一号；号段连续不重号 `DEV-001 … DEV-080`；每轮耗时 2.81–3.08s；`lock` / `lock.stale.*` / `lock.guard` 均无残留 |
| stale 锁 + 16 并发 × 5 轮 | 每轮 lines=16 / unique=16；无残留锁 |
| 无 stale 锁（正常竞争）+ 16 并发 × 5 轮 | 每轮 lines=16 / unique=16；无残留锁 |
| 单个 stale 锁 → 单进程接手耗时 | 1.39s，返回 `DEV-082`，lock 已清 |

（额外 16 并发合计 10 轮 160 个号，同样全部唯一；4 个 linked worktree 均参与。）

## 其他独立行为验证

- `awf task-id --claim DEV-08` → `已登记已占用号：DEV-008`，exit 0；之后 `--peek dev` 正常给下一个号（计数取 max 语义不变）。
- 非法 claim：`--claim DEV-abc` → `FAIL  任务号格式非法：DEV-abc（应如 DEV-262）` exit 1；`--claim dev-12` 同样友好报错；`--claim` 缺值 → `FAIL  --claim 缺少数值`；未知类型 → `FAIL  未知任务类型：weird!（用 dev / debug / docs）`。均无 unbound variable。
- 文件名 / 标题不一致：建 `DEV-090.md`（标题 `## [DEV-091]`）→ `awf validate` 中「不一致」出现 **1** 次；`awf check` 也 1 次。
- 重号门禁：`DEV-100.md` + 复制为 `DEV-102.md`（标题同为 DEV-100）→ `validate` 与 `check` 都报 `重复任务 ID：DEV-100 同时出现在 2 个任务文件：…`，带 `awf task-id <type>` 改号指引；validate exit 1。
- 链接 worktree 子目录调用（`wt3/agent-workflow`）→ `--peek dev` 正常返回；`--json --peek docs` → `{"id":"DOCS-001","type":"DOCS","number":1,"peek":true}`；`--json docs` → `"peek":false`。

## 文档 / 模板 / 契约 / 账本一致性

- 18 files / +513 −11 与任务范围一致：awf、smoke、dev / team-flow / agent-dispatch / scaffold SKILL、workflow-contract、两份 AGENTS 模板、两份 README、根 README、账本与 history。
- `workflow-contract` 已写入「跨 worktree 原子取号」「合入前 awf check 无重号 FAIL」；`agent-dispatch` 写「Manager 不替目标项目指定任务号，Worker 用 awf task-id」；smoke 有对应文档断言（1518–1527）。
- `DEV-262.md` 已记录 F1–F6 修复与 281/0 重跑（第 35、50 行）；`status.md` 与 `current/README.md` 已同步；`awf status` 生成物新鲜（check_workflow 通过）。
- 非阻塞观察：`agent-workflow/memory/history/任务号跨worktree原子分配_重号门禁_DEV-262_2026-12-26.md:25` 仍记「277 项 0 失败」，未记本轮 F1–F6 修复（history 是首版快照）。建议合并前顺手同步一句（不影响结论）。

## 残余风险（非阻塞，不改变 Verdict）

1. **2 分钟年龄判陈旧仍不防「仍存活的慢持锁者」**：`task_id_lock` 的 guard 只串行化回收者，不与持锁者的释放（634 / 675 / 703 的 `rmdir`）和写计数（700 的 `last-$prefix`）协调。若某个真实持锁进程被 SIGSTOP 或扫描超大仓库 >2 分钟后仍在运行，回收者会接手其锁并可能发号；旧持锁者恢复后写 `last` 可能回退、`rmdir` 可能删掉后继者的锁。需要人为暂停 >2 分钟才能触发（非首审 F1 场景）；正常 `--peek` 在 kit 实测约 0.23s（0.226s）。建议后续给锁加 owner token / epoch 或续租时间戳。本轮不复现、不阻塞。
2. `task_id_scan` 只在当前 worktree 同时看文件名与 `## [ID]` 标题；其它 worktree / 分支树只按文件名提取（mismatch 文件本身无效，会被 check 检出），非阻塞。
3. `--json` 对 `--claim` 不生效（帮助文案已注明仅分配 / peek），非阻塞。
