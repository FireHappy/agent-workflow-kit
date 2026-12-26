---
name: dev
description: agent-workflow 功能开发流程（认领→方案→实现→验证→Review→归档）：任务认领、状态机流转、验证与收尾规范。
whenToUse: 用户要求开发/重构/优化功能、启动 DEV-xxx 任务、或需按 agent-workflow 状态机推进开发任务时——自动加载本技能。
lifecycle: active
owner: agent-workflow-kit
introduced: 2026-11-04
last_reviewed: 2026-12-06
review_after: 2027-01-06
successor: null
retirement_reason: null
metrics: trigger_rate, adherence_rate, rework_rate, verification_rate, user_reminders
---

# agent-workflow · 功能开发（技能）

> 由 agent-workflow-scaffold 主技能路由加载（AGENTS.md 开工顺序按任务类型强制加载本技能）。
> 项目内无 workflow 副本：本技能是 `~/.agents/skills/dev` 指向的唯一技能源，更新后按安装流程刷新技能入口。
> 共同生命周期与三档任务入口见 `agent-workflow-scaffold/references/workflow-contract.md`。
> 路径约定：以下 `tasks/`、`memory/`、`skills/`、`project.yaml` 均为目标项目 `agent-workflow/` 下的相对路径。

## 适用场景

功能开发 / 重构 / 优化。需要时触发 debug 或 docs 子流程。

## 执行步骤

> 状态入口：`../tasks/dev/`
> 主规范：`../README.md`
> 校验命令：见 `../project.yaml`

---

## 目标

把需求推进到「已实现 + 已验证 + 已 review + 已归档」，需要时触发 debug 或 docs 子流程。

---

## 授权与执行记录（规则块，强制）

### 人类授权纪律（触发语义）

账本动作只由用户的明确指令触发；**agent 不主动建任务**，也不替用户改任务归属。用户话说得含糊（如「做完了」「不用了」）时先反问，不自行推断成结案、取消或删除。

| 用户意图（原话） | agent 动作 | 边界 |
|---|---|---|
| 建任务：「建/开一个任务」「先记一下」「登记 DEV-xxx」 | 在 `tasks/<type>/todo/` 或 `current/` 建任务块，写明修改范围与验收标准 | 没点名不建；讨论、查询、顺手小改都不算；可问一次「要不要建个台账？」，同会话不重复问 |
| 认领/继续：「我来做」「继续 X」 | `todo/` → `current/`，状态改 `active` | 不替用户认领别的任务 |
| 暂停：「卡住了」「先放一放」「暂停一下」 | 记录阻塞点与解除条件，状态保持 `active`/`blocked`；**暂停 ≠ 取消 ≠ 结案** | 不删文件、不写 `done`、不写完成日期 |
| 恢复：「重新开始」「继续做」 | `blocked` → `active`，更新下一步 | — |
| 结案：「结案」「完成」「归档」 | 先补完正文与最后一条 `awf log` → 移入 `done/`，状态 `done` + 完成日期 | 「做完了」这类含糊表述先反问；结案 = 完成 |
| 取消：「取消」「不做了」「作废」 | 同样归档进 `done/`（状态 `done` + 完成日期），正文结论写明「取消/作废」及原因 | **取消 = 未完成结案，不是完成**；不写「已完成」，不静默删文件 |
| 删除：「删除」 | **只认用户原话「删除」**；先复述要删的任务文件与影响，**二次确认**后才删，删后跑 `awf status` 刷新索引 | 「取消」「结束」「清掉」不等于删除；删除不可恢复，能取消就不删 |
| 交回/换人：「交回」「换人做」 | 改 Owner 或退回 `todo/`，记录交接原因 | 不擅自改派 |
| 查询：「有哪些任务」「上周做了什么」 | 只读 `tasks/status.md` / `awf status` / 任务文件 | 不写账本、不建任务 |

### 执行记录：收工三步

**改正文必配一条 log**：任务文档正文（状态 / 最近更新 / 下一步 / 结论 / 阻塞）每改一次，就追加一条执行记录；执行记录只增不改，**禁止手改** `### Execution Log` 节。

1. **改正文**：更新 `current/<ID>.md`（状态、最近更新、下一步、结论）
2. **记一条**：

   ```sh
   ~/.agents/skills/agent-workflow-scaffold/bin/awf log <ID> --note "改了什么/结论" --type <claim|implement|verify|review|archive>
   ```

3. **回读末行**：读回该任务 `### Execution Log` 节的最后一行，确认已追加且格式为 `- YYYY-MM-DD HH:MM · 类型 · @谁 · 说明`：

   ```sh
   sed -n '/^### Execution Log/,$p' agent-workflow/tasks/<type>/current/<ID>.md | tail -n 1
   ```

- `<ID>` 可省略：仅当 `current/` 恰有一个进行中任务时自动推断；`--note` 必填（也可把说明作为末尾位置参数）
- 无 `### Execution Log` 节时 `awf log` 自动在文末补；已有节则插到该节末尾；`--owner` 默认取 `AWF_OWNER` / `AWF_AGENT` → `project.yaml` 的 role/name → `$USER`
- **已归档（`done/`）任务拒绝追加**：归档前完成最后一条记录，归档后只读
- 回读发现内容/格式不对：用 `awf log` 再记一条说明，不手改历史行

---

## Step 0：开工环境（一任务一 worktree · 设备锁）

### 0.1 一任务一 worktree（写任务默认；只读例外）

**涉及仓库写入的任务默认一任务一 worktree**：在目标项目基于最新主分支创建独立 worktree + 任务分支，实现、验证（check / smoke / test / `awf verify`）与独立复核都在 worktree 内完成；只本地 commit 到任务分支，**不 push**。**纯查询 / 只读、不改文件的任务不建 worktree**。

1. 开工先看：`git -C <repo> branch --show-current`、`git status --short`、`git worktree list`——确认主分支、别人的未提交改动和已占用的 worktree；不擅自切主检出分支、不 reset 别人的工作区。
2. 任务涉及的**每个仓库**各建一个 worktree + 任务分支，基线用该仓库最新主分支（kit 是 `dev`，多数项目 `main`，不要硬编码；确有远端且允许时可先 `git fetch`）：

   ```sh
   git -C <repo> worktree add ../<repo>.worktrees/<任务ID> -b feat/<任务ID>-<slug> <主分支>
   ```

   - 路径 `<repo>.worktrees/<任务ID>`（放仓库外，主树 `git status` 保持干净）；分支 `feat/<任务ID>-<slug>`（缺陷可用 `fix/<任务ID>-<slug>`）；
   - 分支已存在（任务续跑 / 从别处接手）不加 `-b`：`git -C <repo> worktree add <path> <branch>`；
   - 跨仓库任务（如 MRC server + Unity SDK + 示例工程）= 每个仓库一个 worktree，不要在一个仓库改完再拷文件；
   - 同一分支只能被一个 worktree 检出；开工前先看 `git worktree list`，别人占着的检出不要动、不要 `git switch`。
3. **Worker 会话 cwd 保持目标项目主目录**：不要把 worktree 注册成新项目 / 新工作区（`awf register` / DSH 工作区 / 工会都按主目录匹配，`[awf]` 会话池还按 cwd 复用）。任务包写 worktree 绝对路径，进入后在 worktree 内操作（`cd <worktree> && ...` 或 `git -C <worktree> ...`）。在链接 worktree 内跑 `awf bootstrap` / `awf register` 一律不写工会（已登记则保持主检出登记，未登记也不新建）并提示；要新增 / 刷新工会回主目录跑 `awf register`。
4. 实现、验证、独立复核都在 worktree 内进行；提交只到任务分支，本地 commit，不 push。
- 验证 + 独立复核 PASS 后按 0.3 用 `awf merge` **串行自动合入**并清理 worktree 与临时分支（无需再等老板 / Manager 确认）。破坏性操作（reset/rebase/tag 移动）前先留保险分支 `backup/<task>-<date>`。
6. **任务号只能由 `awf task-id <type>` 原子分配**：一任务一 worktree 后，各分支的账本互相看不见，**禁止**看自己分支「最大号 +1」手数取号（并行 worktree 合并必撞号）；开工先 `awf task-id dev`（或 docs/debug）取号再建 worktree + 账本，`--peek` 只看号、`--claim <ID>` 登记已有号。`awf check` / `awf validate` 检 current/done/todo 重复任务 ID，合并前必须无重号。

### 0.1b 评审冻结快照（进入 review 前强制）

- 进入 `review` 前**必须 commit** 到任务分支（WIP commit 可），并 `awf review-baseline <ID>` 记录 `评审基线` = 冻结 SHA（`awf check` 校验：有基线、是 HEAD 祖先、工作区干净、基线后仅 `agent-workflow/` 账本改动）；随后 commit 这次账本改动。
- reviewer **只读该 SHA**（`git show <sha>:<path>` / `git diff <sha>~1 <sha>`），不读工作区；复核结论写明所审基线。**复核者由实现 Worker 自己发起并指定**为独立复核子 agent / 会话（非实现者、只读、独立重跑）；Manager 不指派复核者、只验收，仅在 Worker 请求或跨任务对照时协调交叉复核。复核记录写明 **复核者（子 agent 名称 / 会话 ID）** 与 `评审基线` SHA。
- 修复 commit 后重记新基线，复审只看 `git diff <旧基线>..<新基线> -- . ':!agent-workflow'` 的 old→new delta 并重跑验证。
- **结构化复核记录（DEV-269 强制）**：`状态=review` / `done` 的任务文件里必须有 `<!-- awf:review:begin -->` … `<!-- awf:review:end -->` 包裹的 JSON 复核块（`reviewer{type,name,session_id}` / `implementer` / `baseline` / `reviewed_sha` / `final_sha` / `verdict` / `time` / `checks[{cmd,exit,summary}]` / `findings`；第 2 轮起 `delta{from,to}`），`awf check` 与 `awf verify` 都会校验，缺/矛盾/只写「已复核」→ `FAIL  <type> [<ID>] ...`。查看：`awf review-record <ID>`（`--json` 门禁结果，`--template` 打印模板）。生效日 2026-12-27，早于此日完成的历史 done 任务豁免。
- 细则见 `agent-workflow-scaffold/references/workflow-contract.md`「评审冻结快照」与「强制复核证据门禁（DEV-269）」。

### 0.2 验证设备加锁（单机串行，强制）

开发可以并行，**验证机只有一台**。任何真机验证（装包、跑测试、抓日志、录音录屏）前必须持锁：

```sh
LOCK=~/.agents/skills/dev/scripts/device-lock.sh   # 软链到 kit 源目录，改源即生效
$LOCK status                                       # 看谁在占（0 FREE / 1 STALE / 2 LOCKED）
$LOCK acquire station3 --task DEV-xxx --ttl 1800   # 抢锁
$LOCK renew station3 --ttl 1800                    # 长任务续租（过期锁拒绝续租）
$LOCK release station3                             # 结束必释放
$LOCK wait station3 --timeout 1800 --task DEV-xxx  # 抢不到就等，或先做不需要设备的活
$LOCK selftest                                     # 自检 14 项（临时 DSH_HOME，不碰真实锁）
```

- **退出码**：`0` 成功（acquire 拿到 / status FREE）；`1` 参数或环境错误（含 status=STALE）；`2` 被占用（status=LOCKED / acquire 抢不到 / wait 超时）——脚本里直接判 rc，别解析中文输出；
- 锁目录 `${DSH_HOME:-$HOME/.dsh}/locks`；每个锁目录里的 `meta` 记录 owner / host / task / note / since / expires；TTL 默认 1800s（`DEVICE_LOCK_TTL` 覆盖），`wait` 轮询间隔默认 15s（`DEVICE_LOCK_POLL` 覆盖）；
- 抢不到就 `wait`，或先做不需要设备的活（改代码、补单测、写文档）；**不要抢设备、不要并行装包**——会互相打断、产生假失败；
- 过期锁（进程崩溃没释放）由下次 `acquire` 自动回收（`mv` 原子挪走后清理，并发回收只有一个赢家），不手删别人的锁；`renew` 不能续租已过期的锁，重新 `acquire` 即可；
- 设备名用稳定逻辑名（`station3`），只允许字母数字与 `. _ -`，不要用 IP 当名字；
- `~/.agents/skills/dev` 是 kit 仓库 `dsh-awf-dashboard/skills/dev/` 的软链（`./install.sh` 生成），改 kit 源即生效，不需要重装。

### 0.3 完成后自动合入并清理（验证 + 独立复核 PASS 后，强制）

在任务 worktree 里做完、验证通过并取得独立复核 PASS 后：

1. 在 worktree 内提交到任务分支：`git -C <worktree> add -A && git -C <worktree> commit -m "<type>(<scope>): <说明>"`；
2. **不 push、不打 tag**；回报用户：目标项目任务 ID、账本状态、worktree 路径与分支名、提交号、验证结果、未验证点；
3. **验证 + 独立复核 PASS 后自动合入主分支并清理，无需再等老板 / Manager 确认**：
   - 用 `awf merge` 串行合入（内建 git common dir 的 `awf-merge.lock` lease 锁，禁止多会话并发改主分支指针）：

     ```sh
     awf merge <任务分支> --task <ID> --worktree <worktree> --json
     ```

   - 工具流程 = 加锁（`--wait` 排队）→ 任务分支 rebase 最新主分支 → 主检出 `merge --ff-only` → **主分支复跑 gate**（`--gate` 优先，其次任务 `验证` 字段，缺省 `check_workflow.sh` + `test/smoke.sh`）→ 成功清理 worktree 与任务分支；gate 失败自动 `reset --hard` 回合并前、保留 worktree/分支与 backup ref，修复后重试；
   - 需要手动 / 排错：`awf merge-lock status --json`、`merge-lock acquire [--ttl 秒] [--wait 秒] [--task ID]`、`merge-lock renew`、`merge-lock release`；锁被占就等，不要手跑 `git merge/rebase/reset` 主分支；
   - 等价手动流程（必须先持 `awf merge-lock acquire` 锁并释放）：rebase → `merge --ff-only` → 主分支复跑校验 → 清理 worktree 与分支；
   - 合入后回报最终 commit hash、主分支校验输出与未验证点。

> 「主分支」按项目定：多数项目是 `main`，kit 仓库是 `dev`——不要硬编码 `main`。

---

## Step 1：认领

1. 从 `../tasks/dev/todo/`（todo/README.md 检索）或用户指令确认任务，分配唯一 `DEV-xxx`（**用户点名才建新任务**，见「人类授权纪律」）；新号必须用 `awf task-id dev` 原子分配（跨 worktree 共享锁；禁手数分支账本最大号 +1）
2. 认领：把 `todo/DEV-xxx.md` 移到 `current/DEV-xxx.md` 并把 `| 状态 |` 改为 `active`；文件至少包含：优先级、状态、Owner、协作模式、来源任务、修改范围、依赖、最近更新、目标、验收标准、下一步；目录索引 `README.md` 由 `awf status` 重生成，不要手改
3. 需求不清晰时先澄清，不进入实现

---

## Step 2：方案

- 单 agent、小范围改动：直接实现
- 跨模块或多人并行：先拆子任务，写清修改范围与共享写点
- 根因或依赖不明：先补分析，不要盲改
- 优先复用现有模块，做最小闭环变更，并写明风险与验证方式

详细设计写 `../docs/`，`current/DEV-xxx.md` 里只留 2-6 行摘要。

---

## Step 3：实现

- 优先改已有文件，避免无必要的新抽象
- 发现新问题先记到 `../memory/cache/`，避免主任务上下文丢失
- 发现阻塞依赖：状态改 `blocked`，写清阻塞点与解除条件
- 并行时严格遵守各自的修改范围
- 每改一次任务正文，按「收工三步」补一条 `awf log` 并回读末行（**改正文必配 log**）

如果本质上是缺陷排查，创建 `debug` 子任务，不要把它写成 dev 的日志堆。

---

## Step 4：验证（强制）

用 **Script 校验节点**跑，而不是靠记忆敲命令：

```sh
# 不指定 ID 时仅在 current/ 恰有一个任务时推断
~/.agents/skills/agent-workflow-scaffold/bin/awf verify <ID>
```

- 取命令：任务块 `| 验证 | <命令> |` 字段优先，未声明则回退 `project.yaml` 的 `compile` + `test`
- 结果落 `### Verification` 记录（时间 · PASS|FAIL · exit · 命令 · 摘要），并同步一条 `verify` 类型 Execution Log
- **PASS 退出 0，FAIL 非零**；`--dry-run` 先看要跑什么，`--cmd` 可临时指定
- 状态进 `review` 前必须有最近一条 PASS 记录，否则 `awf check` 失败
- 进 `review` 前还要 commit + `awf review-baseline <ID>` 记录 `评审基线` SHA；`awf check` 会拦截 dirty 工作区 / 缺基线 / 基线后非账本改动（见 0.1b）

要求：

- 写完代码立即验证，不能等到 review 阶段
- 验证在任务 worktree 内跑（`cd <worktree>` 或 `git -C <worktree>` 定位），结果只对应本任务分支的代码
- 每个开发任务至少有一条可重复的验证方式（测试、编译、最小复现）
- 命令不可用时，在任务块写 `验证阻塞：<原因>`，状态改 `blocked`（不要伪造 PASS）
- 通过后状态改 `review`

---

## Step 5：Review

所有 dev 任务归档前必须进入 `review` 子流程（见 `review.md`）。

- 不通过：留在当前 dev 任务修复，状态改回 `active` / `blocked`，修复后重新验证再复审
- **状态透明化**：每个状态转换（review 不通过 / 修复开始 / 修复完成待复审 / 复审通过或再次不通过 / 归档完成）**主动回执派发方**（当前状态 / 结果 / 下一步 / 预计），时机不晚于转换后一回合（向派发方简要回执：当前状态 / 结果 / 下一步 / 预计）
- 不新建任务，除非审查意见已演变成独立需求
- **复核者由实现 Worker 自己发起并指定**：独立复核子 agent / 会话（非实现者、只读、独立重跑验证），单人开发时至少换一次会话（或隔时）复核；Manager 不指派复核者、只验收，仅在 Worker 请求或跨任务对照时协调交叉复核
- 独立复核也在同一任务 worktree 内重跑（不切回主检出），结论对应任务分支的 HEAD
- **reviewer 只读 `评审基线` SHA**（`git show <sha>:<path>` / `git diff <sha>~1 <sha>`），不读工作区、不看实现者自述；复核结论写清所审基线 SHA
- **复核记录写明 复核者（子 agent 名称 / 会话 ID）与 `评审基线` SHA**（复审 delta 写旧 → 新 SHA 与新基线）
- **修复后 old→new delta 复审**：修复 commit → `awf review-baseline <ID>` 记新基线 → `git diff <旧基线>..<新基线> -- . ':!agent-workflow'` 只审增量 + 重跑验证 → 结论写 `复审 delta`
- 复核必须**独立重跑** `project.yaml` 的验证命令，不能只读实现者的自述
- 回归范围：除原任务外，至少覆盖被改动模块的相关测试；无法覆盖时写明理由

---

## Step 6：归档

### 6.0 落地证据门（强制，防「声称完成」）

在写 `done` / 回复「已完成」之前，对每个「已升级 / 已安装 / 已发布 / 已合并 / 已改配置」的声明，必须给出磁盘实况证据，不能只引用命令返回或记忆：

- 文件：路径 + 实际内容/版本行 + mtime；
- 仓库：`git -C <repo> log --oneline -1` + `git status --short` + 当前分支；
- 产物：路径 + 存在性 + 时间 + 大小/哈希；
- 多目标批量：逐目标一行 `目标 | 实际版本/文件 | 证据 | PASS/FAIL`；任一 FAIL 不得写「全部完成」。

证据分级沿用 debug 技能：verified / observed / inferred / unverified；只有 verified 才能写「已完成」，其余写「待确认」或置 blocked。

反例（DEV-240，2026-11-23 记录）：派发结论称「7/7 项目升至 1.6.0」，复查磁盘 11 个项目全部仍是 1.5.2，git log/reflog 无痕迹——典型只信命令返回、未逐目标核验。

1. 归档：把 `current/DEV-xxx.md` 移到 `done/DEV-xxx.md`，状态字段改 `done` 并补 `| 完成日期 | YYYY-MM-DD |`（索引由 `awf status` 重生成；迁移旧形态大文件也由 `awf status` 自动拆（含块大文件 → 单任务文件，todo 表行 → 待办文件），旧 `done.md`/`todo.md`/`current.md` 会被移除）。**归档前**补完正文 → 最后一条 `awf log` → 回读末行；归档后任务只读，`awf log` 会拒绝追加
2. 有**可复用结论**（根因/修法/决策/踩坑）→ 追加或新建 `../memory/history/<主题>_<YYYY-MM-DD>.md`（标准见 `../memory/README.md`）；有**新写的可复用脚本/命令** → 收敛为项目本地技能 `../skills/<name>/`（构建/调试等流程，同名覆盖全局；统一技能目录，不再新建 tools/）
3. 清理对应 `../memory/cache/`
4. 运行 `./agent-workflow/check_workflow.sh` 通过
5. 运行 `~/.agents/skills/agent-workflow-scaffold/bin/awf status` 刷新摘要
6. 记录技能事件：`~/.agents/skills/agent-workflow-scaffold/bin/awf skill-event dev --event complete --task-id DEV-xxx --note "..."`；过程卡壳用 `--event friction` 说明原因
7. 提交一次本地 git commit（**禁止 push**）

---

## 必问用户

- 需求边界不清楚
- 存在两种以上等价但影响不同的实现方案
- 依赖用户提供环境、账号、设备或业务规则
- 修改影响公开行为但预期不明确

## 自检清单

- [ ] 写任务默认一任务一 worktree + 任务分支（`feat/<任务ID>-<slug>`，基线最新主分支）；纯只读不建；不在主检出切分支做并行开发
- [ ] Worker 会话 cwd 保持目标项目主目录，worktree 不注册成新项目 / 新工作区（任务包写 worktree 路径，在 worktree 内操作）
- [ ] 真机验证前 `device-lock.sh acquire <device>`，结束 `release`；抢不到先做无设备的活
- [ ] 开发完成先提交到任务分支、回报 worktree 路径/分支/提交号；**验证 + 独立复核 PASS 后自动合入**（rebase → merge → 主分支复跑 → 清理 worktree；无需老板 / Manager 再确认；不 push）
- [ ] 按状态机推进，每步更新任务块「状态 / 最近更新 / 下一步」
- [ ] 收工三步：改正文 → `awf log` 记一条 → 回读末行；归档前完成最后一条记录（归档后只读）
- [ ] 验证命令实际执行（compile/test），命令不可用写明 `验证阻塞：<原因>` 并置 blocked
- [ ] 复核者由实现 Worker 自己指定（独立复核子 agent / 会话，非实现者、只读、独立重跑）；Manager 不指派、只验收；复核记录写明 复核者（子 agent 名称 / 会话 ID）与 评审基线 SHA
- [ ] 结构化复核 JSON 块已落账并通过 `awf review-record <ID> --json`（`ok:true`）：reviewer 非实现者 / verdict PASS / checks 独立重跑 / blocking findings 闭环 / 第 2 轮起 delta 齐全
- [ ] 写「已完成/已归档」前过落地证据门：逐目标核对磁盘/仓库实况，不达标写「待确认」或置 blocked
- [ ] 收尾：归档（补完成日期）→ 沉淀可复用结论到 memory/history、可复用脚本收敛到项目本地技能 → check_workflow.sh 通过 → awf status → 记录 skill-event（complete/friction）→ 本地 commit（禁 push）

## 禁止事项

- 未验证的判断写「待确认」，不写结论
- 状态只写 active / blocked / review / verify / handoff；一个任务块只有一个 Owner
- 归档后必须跑通过校验；status.md 由 awf status 刷新才算完成
- 手改 `### Execution Log`：该节只由 `awf log` 追加，历史行不改写
- 不主动建任务；「删除」只认用户原话 + 二次确认；暂停 / 取消 / 结案不互相替代，含糊先反问
- 不自动 push、不改写历史
- 不在主检出上切分支做并行开发；不跳过设备锁直接装包/验证；写任务完成后，worktree 分支在验证 + 独立复核 PASS 后按 0.3 自动合入主分支（无需二次确认）

## 无技能环境兜底

本技能不可用时，按「执行步骤」的状态机自行推进，参照目标项目 `skills/` 与 `memory/history`。
