---
name: agent-workflow-scaffold
description: 在空项目或已有仓库中生成可移植的 agent 工作流框架（任务账本、流程规范、AGENTS.md 入口、awf 校验工具），不绑定 DSH/Codex/Claude 任一 harness。
whenToUse: 用户要求为新项目搭建 agent 协作流程、初始化任务账本与状态文件、生成仓库根 AGENTS.md 入口，或把现有项目接入 agent-workflow。
lifecycle: active
owner: agent-workflow-kit
introduced: 2026-11-04
last_reviewed: 2026-12-06
review_after: 2027-01-06
successor: null
retirement_reason: null
metrics: init_success_rate, route_record_rate, check_failure_rate, user_reminders
---

# agent-workflow 脚手架

本技能把一套与 harness 无关的工作流框架写入目标项目。核心分工：

- **工作流目录**（`agent-workflow/`）：规范、任务账本、生成与校验工具，可随项目复制。
- **仓库根入口**（`AGENTS.md`）：由工作流生成，落在工作流目录**之外**，任何 agent（Codex、DSH、Claude 等）都能直接读到。

生成器与产物分离，所以同一套框架可以在不同 harness 之间复用，入口文件不会成为第二份规范。

> 派发手册在技能 `agent-dispatch/SKILL.md`；插件 `skills/` 下与框架技能同级平铺，完整细则集中在该技能内。

## 前置检查

1. 确认目标目录。缺省为当前目录；空项目、已有仓库都支持。
2. 目标目录已有 `agent-workflow/project.yaml` 时，**不要覆盖**，先问用户是否 `--force`。
3. 确认本技能目录下存在 `bin/awf`、`templates/`。缺失则报告并停止，不要手写替代实现。

## 执行步骤

1. 采集最少信息（能用默认值就不要问）：
   - 项目名（默认：目录名）
   - 一句话定位（默认：`<项目名> 项目`）
   - 技术栈（默认：自动探测 `Cargo.toml` / `go.mod` / `package.json` / `pom.xml` / `gradle` / Unity `Assets`+`ProjectSettings`）
2. 运行：

   ```sh
   <技能目录>/bin/awf init <目标目录> \
     --name "项目名" \
     --purpose "一句话定位"
   ```

3. 运行校验：`cd <目标目录> && ./agent-workflow/bin/awf check`，必须退出码为 0。
4. 工会（全局项目索引，默认自动完成）

   「工会」是工作流注册表的正式名称，指 `~/.agents/projects.tsv` + `~/.agents/AGENTS.md` 的全局项目索引。
   `awf init` 会把项目写入工会（`~/.agents/projects.tsv` 与 `~/.agents/AGENTS.md` 的受控区块）；
   `awf bootstrap` 在项目已登记时自动刷新路径与别名（仓库移动/改名后无需手工处理）。
   登记后会同时自动运行 `awf sync-projects`，把工会项目补齐到本机可用的 Agent 项目目录/工作区：DSH 工作区、OpenCode 项目表、Codex（`state_5.sqlite` 的 `projects` + `project_roots`、`config.toml`，兼容 `.codex-global-state.json`）、Claude Code（`~/.claude.json` + `~/.claude/projects` 目录）。只增不删、幂等，不改已有工作区/会话；客户端未安装、未运行或没有存储时跳过并提示原因。`AWF_PROJECT_SYNC=0` 可关闭自动同步，`awf sync-projects [--only dsh|opencode|codex|claude] [--json]` 可手动重跑。

   - 不希望写入：`awf init ... --no-register` 或设置 `AWF_NO_REGISTER=1`
   - 团队项目不想把本机私有工作流提交到共享仓库：`awf init ... --gitignore`（或存量项目运行 `./agent-workflow/bin/awf gitignore` 补忽略），把 `/agent-workflow/`、`/AGENTS.md`、`/CLAUDE.md` 写进项目 `.gitignore`（幂等）。**忽略只影响入库/上传，不影响启用**——工作流照常启用，账本、校验与派发照常执行，不得据此跳过流程。
   - 手工补登记：`cd <目标目录> && ./agent-workflow/bin/awf register`
   - 检索工会：`./agent-workflow/bin/awf projects` / `awf find <别名>`
5. 向用户报告生成树，并说明下一步：
   - 编辑 `agent-workflow/project.yaml`：校验命令、并行切分、共享写点
   - 运行 `./agent-workflow/bin/awf bootstrap` 刷新 `AGENTS.md`
   - 若用户同时使用 DSH，可把 `.dsh/skills/` 指向各自流程（可选，不强制）
6. 用户确认后，按项目既有约定提交一次本地 commit；**不要 push**。

## 生成物

```text
AGENTS.md                       入口（生成物，位于工作流目录之外）
CLAUDE.md                       Claude Code 指针（已存在则不动）
agent-workflow/
├── project.yaml                项目事实（唯一输入）
├── README.md                   规范正文
├── skills/                     项目本地技能（可选，按需创建；同名覆盖全局技能，见 AGENTS.md「项目级技能」；内容按项目定制，不同项目可不同，不可跨项目照搬）
├── tasks/                      status + dev|debug|docs 的 todo/current/done
├── memory/                     cache / history
├── templates/AGENTS.md.tmpl    入口模板（供 bootstrap 重渲染）
├── bin/awf                     init / bootstrap / check / status
└── check_workflow.sh           兼容入口
```

## 自检清单

- [ ] `awf check` 退出码为 0
- [ ] `AGENTS.md` 含 `<!-- awf:begin ... digest:xxxxxxxx -->`，digest 与 `project.yaml` 一致
- [ ] `tasks/status.md` 由 `awf status` 生成，含生成说明
- [ ] `project.yaml` 的 `compile` / `test` 为空时，入口显示“未配置”而不是假命令
- [ ] 未修改用户已有的 `AGENTS.md` 区块外内容
- [ ] AGENTS.md 入口含“派发”路由 → 技能 `agent-dispatch/SKILL.md`
- [ ] 入口含“任务路由”：有团队能力时优先派发，无则单会话
- [ ] 入口含「一任务一 worktree」约定（写任务默认独立 worktree + 任务分支；纯只读例外）
- [ ] 需要跨项目发现时，`awf projects` 能列出新项目，`awf find <别名>` 能返回路径
- [ ] 初始化/登记后，本机已运行的 DSH 工作区 / OpenCode 项目表 / Codex / Claude Code 能看到新项目（未安装或未运行的客户端跳过）

## 流程手册（技能内置，v1.2.0 骨架化）

项目内不生成 `workflows/` 副本。**完整执行细节在技能**（v1.2.0 骨架化）：

| 流程 | 技能 | 状态机 |
|------|------|--------|
| dev | `dev/SKILL.md` | 认领→方案→实现→验证→Review→归档 |
| debug | `debug/SKILL.md` | 认领→诊断→收集证据→验证假设→修复→归档 |
| docs | `docs/SKILL.md` | 认领→大纲与核实→撰写→审阅→归档 |
| review | `review/SKILL.md` | 复核→通过/需修改→修复→复审→归档 |
| release | `release/SKILL.md` | 探测→bump→CHANGELOG→tag→收尾 |
| agent-dispatch | `agent-dispatch/SKILL.md` | 已有会话/Worker 优先（awf-peer）→ 一次性 CLI（claude-run/codex-run）→ 核验 |
| team-flow | `skills/team-flow/SKILL.md` | 先登记→建队→三轨→质量合同→队长收尾 |
| upgrade | `skills/upgrade/SKILL.md` | 定位→预览→执行→修复→提交（保留账本历史） |

执行任务时按任务类型**加载对应技能**（AGENTS.md 路由指向本技能，开工顺序强制加载）；
技能随仓库符号链接自动更新，项目零升级。

## 工作树约定（入口模板已写）

`templates/AGENTS.md.tmpl` 已写入「一任务一 worktree」：涉及仓库写入的任务默认在目标项目基于最新主分支建独立 worktree + 任务分支（`feat/<任务ID>-<slug>`，路径 `<repo>.worktrees/<任务ID>`），实现 / 验证 / 独立复核都在 worktree 内，只本地 commit 到任务分支、不 push；验证 + 独立复核 PASS 后自动合入主分支并清理（无需老板 / Manager 二次确认）；纯只读任务例外。Worker 会话 cwd 保持目标项目主目录，不把 worktree 注册成新项目 / 新工作区。任务号也必须走 `awf task-id <type>` 原子分配（跨 worktree 共享锁；禁手数分支账本最大号 +1）；`awf check` / `awf validate` 会检 current/done/todo 重复任务 ID（撞号）。完整规则在 `references/workflow-contract.md`「工作树隔离」与各流程技能。

## 跨项目派发

派发的**完整手册在技能 `agent-dispatch/SKILL.md`**：优先用 `scripts/awf-peer` 向已有 OpenCode/DSH/Codex/Claude Code 会话派发（按客户端优先级选 Worker；Claude Code 为 `claude --bg` 后台会话）；需要一次性 Claude Code / Codex CLI 时用同目录 `claude-run` / `codex-run`。
本入口不重复细则（见「禁止事项」）。执行派发时按 AGENTS.md 路由加载 `agent-dispatch/SKILL.md`。

## 角色属性（worker_role，DEV-263）

`project.yaml` 新增 `worker_role: manager|worker|trigger`（未填 = worker，兼容存量）与可选 `reports_to: manager`；`awf init --worker-role ...` 可直接写（缺省 worker）。三角色职责 / 禁止项、`[阻塞]` 报告与 Trigger 提案模板见 `references/role-protocol.md`（`blocked-report.template.md` / `blocked-report.schema.json` / `trigger-proposal.schema.json` / `trigger-proposal.example.json`）。

- `manager`：唯一可跨项目派发 / 协调 / 改派 / 改优先级 / 拍板；只接升级事项，不做具体开发（自执行需审批）。
- `worker`：只接单开发、验证、回报；不跨项目派发、不自改范围 / 优先级；同项目内实现 / 任务号 / 合并 / rebase / 文件范围冲突自决或走项目级 lead / 整合 owner / 分配器 / merge 锁或 Worker 间直接沟通；仅升级门槛 → `[阻塞]` 报告（问题 / 已尝试 / 候选方案 / 需谁决策）回报 Manager。
- `trigger`：监听触发源 → 校验 / 去重 / 防抖 / 限流 → 按触发源 / 目标项目 / 优先级聚合 digest，只向 Manager 提交任务提案；不做开发、不直接派发、不改优先级 / 范围；仅 `risk: low` 且命中 Manager 预配置路由规则可自动开低风险任务票，不确定 / 高风险 / 跨项目 / 需老板拍板 → Manager 决策。
- **协调分级 / 升级门槛**见 role-protocol §2.1：Manager 不是所有问题的默认协调者，同项目冲突先走项目级 lead / 整合 owner / 分配器 / merge 锁。
- `awf projects` 增「角色类型」列（保留角色描述），`awf find` 第 4 列是角色类型，工会 `~/.agents/AGENTS.md` 同样展示；`awf check` 校验非法 `worker_role` / `reports_to`。
- 示例：agent-manager = manager；default-worker = worker + reports_to: manager；trigger = trigger + reports_to: manager（配置示例含 `default-worker.json` 标注，见 role-protocol.md §1）。
- `awf-peer send` 按发起方 cwd 项目的 `worker_role` 校验：非 Manager 拒绝派发，Worker / Trigger 用 `--report` 向 Manager 项目回报 / 提案。

## 安全

`awf-peer` 只在本地读取 DSH GUI 的认证 cookie，用于本机 API；不打印、不写入任务文件或日志。不要把 cookie 粘进任何输出。

## 禁止事项

- 不要手写 `AGENTS.md` 或 `tasks/*` 来“绕过”脚本生成：入口会与 `project.yaml` 脱节
- 不要在 `AGENTS.md` 里重复技能细则正文，入口只放路由、铁律、验证命令与技能指针
- 不要自动 push、不要改写用户已有的提交历史
- 不要把某个 harness 专属概念写进生成的核心规范；DSH 适配随 `agent-dispatch` 技能的 `scripts/awf-peer` 提供，不依赖脚手架；只在需要时使用
- 不要把 Worker / Trigger 项目的 `worker_role` 写成 `manager` 来绕过 `awf-peer` 角色门禁

## 无 shell 环境

无法执行 `bin/awf` 时：

1. 读 `templates/README.md`，按原文写入目标目录（流程细节在技能，不落项目）
2. 按 `templates/project.yaml.tmpl` 渲染 `project.yaml`
3. 按 `templates/AGENTS.md.tmpl` 渲染入口，`{{DIGEST}}` 用 `sha256(project.yaml + 模板)` 前 8 位
4. 明确告知用户：本次为手工落地，后续请用 `awf check` 复核
