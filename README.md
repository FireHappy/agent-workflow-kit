# agent-workflow-kit

一套与 harness 无关的 agent 工作流脚手架：任务账本 + 流程规范 + 仓库根 `AGENTS.md` 入口 + 工会（全局项目索引）。

- **一份技能，N 个项目**：技能只提供生成器与模板，项目事实写在各自的 `project.yaml`。
- **生成器在内，入口在外**：`AGENTS.md` 是产物，落在工作流目录之外，Codex / DSH / Claude Code 都能直接读。
- **可校验**：入口带 digest，`awf check` 能发现它与事实文件脱节；`status.md` 由脚本生成。
- **跨项目会话派发**：目标有工作流且已登记工作区时，在目标工作区创建会话执行，用户可继续追问。

## 目录

```text
agent-workflow-kit/
├── AGENTS.md / CLAUDE.md    # 仓库入口与指针
├── README.md / CHANGELOG.md # 项目说明 / 变更记录
├── prompt.md                # 无 shell 环境的提示词版
├── dsh-awf-dashboard/       # DSH 插件（看板）+ **技能唯一源**
│   └── skills/              # 框架技能 agent-workflow-scaffold（SKILL.md / bin/awf / templates/ / test/）+ 8 个流程技能（同级平铺）
├── codex-awf-dashboard/     # Codex MCP App 插件（看板 + 工具）
├── opencode-awf-dashboard/  # OpenCode Desktop GUI 插件（只读工作流看板，contract 1.22）
├── test/                    # 冒烟 / 升级回归 / 工会并发测试
├── docs/design.md           # 设计取舍（含激活式 Router 协议）
├── install.sh               # 单源软链安装到 ~/.agents/skills/（唯一技能入口）
└── agent-workflow/          # kit 自身工作流账本与骨架（发布版本锚点 = dsh-awf-dashboard/package.json，DEV-219）
```

## 安装（新机器）

```bash
git clone <repo-url> ~/Documents/GitHub/agent-workflow-kit
cd ~/Documents/GitHub/agent-workflow-kit
./install.sh            # 默认单源软链接：唯一技能入口 ~/.agents/skills/
# 旧参数仍兼容：./install.sh copy  # 现在也按单源软链接处理，不再产生副本
```

install 后 DSH 会从 `~/.agents/skills/` 发现所有顶层技能：`agent-workflow-scaffold`（脚手架）+ 8 个流程技能（dev / debug / docs / review / agent-dispatch / release / team-flow / upgrade）。唯一源是插件内 `dsh-awf-dashboard/skills/`，凭 frontmatter 的 `whenToUse` 自动匹配加载——`AGENTS.md` 只需按任务类型加载对应技能，不列举清单。

## 在项目里使用

```bash
# 生成框架（空项目或已有仓库）
~/Documents/GitHub/agent-workflow-kit/dsh-awf-dashboard/skills/agent-workflow-scaffold/bin/awf init . --name "我的项目" --purpose "一句话定位"

# 改完项目事实后刷新入口
~/.agents/skills/agent-workflow-scaffold/bin/awf bootstrap

# 校验 / 状态
./agent-workflow/check_workflow.sh
~/.agents/skills/agent-workflow-scaffold/bin/awf status

# 跨 worktree 原子任务号分配（禁手数分支账本最大号 +1）
~/.agents/skills/agent-workflow-scaffold/bin/awf task-id dev

# 可执行校验（Script 节点，DEV-239）：落 Verification 记录，review 前必须有 PASS
~/.agents/skills/agent-workflow-scaffold/bin/awf verify [<ID>]
# 审批收件箱：review / verify / handoff / blocked 一处可见
~/.agents/skills/agent-workflow-scaffold/bin/awf inbox [--json]

# 跨项目派发（目标有工作流且已登记工作区；默认只发送不等待，--wait 才等待回合结束）
~/.agents/skills/agent-dispatch/scripts/awf-peer list --project .
```

生成结果：

```text
<项目>/
├── AGENTS.md                 入口（生成物，位于工作流目录之外）
├── CLAUDE.md                 Claude Code 指针
└── agent-workflow/
    ├── project.yaml          项目事实（唯一输入）
    ├── README.md             规范正文
    ├── tasks/                status + todo/current/done
    ├── memory/               cache / history
    ├── skills/               项目本地技能（可选，同名覆盖全局流程）
    ├── templates/            入口模板
    ├── bin/awf               bootstrap / check / status / register / projects / find
    └── check_workflow.sh     兼容入口

（v1.2.0 技能化：无 workflows/ 目录——流程细节在技能 agent-workflow-scaffold 的
skills/ 各流程技能，AGENTS.md 路由内联状态机 + 强制加载技能即流程入口）
```

### 忽略工作流入库（团队项目）

团队项目的共享仓库不想带本机私有工作流时，可一键把工作流写进 `.gitignore`（幂等，可重复执行）：

```bash
# 新建项目：init 时直接忽略
~/Documents/GitHub/agent-workflow-kit/dsh-awf-dashboard/skills/agent-workflow-scaffold/bin/awf init . --name "我的项目" --gitignore

# 存量项目补忽略
~/.agents/skills/agent-workflow-scaffold/bin/awf gitignore
```

忽略范围：`/agent-workflow/`、`/AGENTS.md`、`/CLAUDE.md`（根锚定，写入项目根 `.gitignore`，带固定标记行、不重复追加）。之后 `check` / `status` / `bootstrap` 等仍是本地常用命令，只是不再入库。

**忽略 ≠ 不启用**：写入 `.gitignore` 只表示**不入库、不上传**；工作流照常启用，任务账本、状态机、`check` / `status` / `bootstrap` / `awf log` 与跨项目派发都照常可用。不要把它理解为「本仓库不启用工作流」，也不要据此绕过任务账本。

## 派发（agent-dispatch）

派发统一由 `agent-dispatch` 技能处理，一个技能覆盖全部通道：

- **已有常驻 Worker / 会话优先**：`~/.agents/skills/agent-dispatch/scripts/awf-peer`
  - `list --project .` 列出当前项目在 OpenCode / DSH / Codex / Claude Code 的会话与状态（Claude Code 为 `claude --bg` 后台会话）
  - `send --worker <名称> "任务"` 按 Worker 标题/session id 匹配并自动选空闲绑定：OpenCode 发起 → OpenCode→DSH→Codex→Claude Code；DSH 发起 → DSH→OpenCode→Codex→Claude Code；Claude Code 发起 → Claude Code→DSH→OpenCode→Codex；其他来源 → DSH→OpenCode→Codex→Claude Code
  - 目标客户端没开时，`send --worker` 会自动启动 DSH / OpenCode 并等它就绪后继续按优先级查找；`AWF_PEER_AUTOSTART=0` 可关闭，`AWF_PEER_START_TIMEOUT`（默认 45s）调就绪等待，`list` 不会启动客户端
  - `send --title "<新标题>"` **只允许与 `--worker` / `--pool` 搭配，且只用于向 Worker 复用/新建会话时**、发 prompt 之前先更新该 Worker 会话的标题（DSH `session/rename` RPC、OpenCode `PATCH /api/session/{id}`、Codex app-server `thread/name/set`、Claude Code `claude --bg --resume … --name`）。给常驻 Worker 用「任务用途」作标题，后续按标题找 Worker 才不会认错。**回执/回复/直接给已有会话发消息绝不传 `--title`**；直接目标带 `--title` 会明确报错且不改标题
  - DSH 会话还必须属于 `--project` 对应的 DSH 项目工作区：`awf-peer` 先 `workspace/create` 校验，不属同一工作区时尝试 `workspace/attachSession`，当前 DSH 不支持该 RPC 就直接报错且不发送 prompt（不会直接改运行中的 `workspace.json`）
  - `send` 默认在任务完成/失败/等待超时后把结果（task_id、状态、摘要）回传到发起会话；`--reply-to <client>:<session>` 可指定，`--no-reply` 关闭；异步 watcher 默认等待 3600s（`AWF_PEER_WATCH_TIMEOUT`），同步 `--wait` / `wait` 默认等待 1800s（`AWF_PEER_WAIT_TIMEOUT`）。等待超时（退出码 2）不是失败或终态，任务仍显示 `running`：超时后继续轻量监视（`AWF_PEER_LATE_WATCH_TIMEOUT` 可调，`0` 关闭），真正完成 / 失败会再补发最终回传；也可以 `status` / `wait` 主动取回最终结果
  - 规则对任意客户端、任意方向一致（OpenCode / DSH / Codex / Claude Code 任一方发起、派给任一方）；能力差异走适配层（`--client` 可指定池/检测目标），缺能力或探测失败时明确报错，不能静默跳过。项目级 `[awf]` 复用池 / 上限 5（**per (client, project) 各 5，独立计数**）/ 上下文健康 / 超限归档重建对四端均已适配。未识别到发起会话（缺会话环境变量）时 `send` 会警告本次不会自动回传
  - Claude Code 作为会话客户端（DEV-260）：`claude:<sessionId>` 读 `~/.claude/projects/<encoded-cwd>/*.jsonl` 转录 + `claude agents --json --all` 运行态；`send` 走 `claude --bg --resume`，idle 先 `stop` 再 resume 保持同一 sessionId，busy 拒绝占用；上下文窗口是启发式估算（标 `estimated`）；没有原生归档（本地 `claude-archived.json` + stop/rm）。Claude Code 不能接收自动回传（`reply=False`）——从 Claude Code 发起须 `--no-reply` + `--wait` 或稍后 `awf-peer wait`
  - `wait <task_id>` 取结果、`read` 读最近消息、`status` 看派发任务
- **没有常驻 Worker 时**：同目录一次性 CLI
  - `claude-run -C <目标目录>`（默认只读，写需 `--write`）
  - `codex-run -C <目标目录>`（默认只读，`-i` 可识图）

跨仓库写入由目标项目自己的会话/Worker 执行，调度方不代写；当前工作区内的并行协作才用 `team-flow`。完整说明与优先级规则见技能 `dsh-awf-dashboard/skills/agent-dispatch/SKILL.md`。

## 角色属性（worker_role，DEV-263）

每个项目在 `agent-workflow/project.yaml` 里声明 `worker_role: manager|worker|trigger`（不填 = worker），可选 `reports_to: manager`；`awf init --worker-role ...` 可直接写。`awf projects` / `awf find` / 工会索引都展示「角色类型」并保留 `role` 描述。完整协议、示例（agent-manager / default-worker / trigger，含 `default-worker.json` 标注）与模板见 `dsh-awf-dashboard/skills/agent-workflow-scaffold/references/role-protocol.md`。

| worker_role | 职责 | 禁止 |
|---|---|---|
| `manager` | 分析需求 / 拆分 / 归属判断 / 派发 / **接收升级事项**并协调冲突阻塞 / 跟踪验收汇报（**唯一**跨项目派发、改派、改优先级、拍板） | 不做具体开发（自执行需审批）；不接非升级的日常进展 / 普通协调 |
| `worker` | 只接单开发、验证、按回执格式反馈结果；同项目内实现 / 测试 / 文档 / 修复自决，任务号 / 合并 / rebase / 文件范围冲突走项目级 lead / 整合 owner / 分配器 / merge 锁或 Worker 间直接沟通 | 不跨项目派活、不改范围 / 优先级、不绕过 Manager 拍板；升级门槛外不回报 Manager |
| `trigger` | Trigger Worker：监听 cron / IM / 告警 / webhook / CI / PR / 文件 / 巡检等触发源，校验 / 去重 / 幂等 / 防抖 / 限流，按触发源 / 目标项目 / 优先级聚合 digest 后向 Manager 提交标准任务提案，维护触发配置与日志；仅 `risk: low` 且命中 Manager 预配置路由规则可自动开低风险任务票 | 不做开发、不直接派活、不改优先级 / 范围；不确定 / 高风险 / 跨项目 / 需老板拍板才升级 Manager |

- **协调分级（role-protocol §2.1）**：Manager 不是所有问题的默认协调者。同项目冲突先走项目级 lead / 整合 owner / 分配器 / merge 锁或 Worker 间直接沟通；**仅**需求不清 / 范围 / 优先级 / 验收需拍板、跨项目冲突、外部资源 / 权限阻塞、方案取舍需业务决策、违背流程 / 风险、项目内已无法解决 → 升级 Manager。
- **Worker 遇阻 / 升级** → 标准 **`[阻塞]` 报告**（问题 / 已尝试 / 候选方案 / 需谁决策）回报 Manager（`references/blocked-report.template.md` + `.schema.json`）；普通进展 / 回执不刷 Manager。
- **Trigger 提案**（来源与原始内容、时间、触发 ID、去重键、建议目标项目 / 验收 / 优先级、期望响应时限）→ `references/trigger-proposal.schema.json` + `trigger-proposal.example.json`；按触发源 / 目标项目 / 优先级聚合 digest（`aggregation`），`risk` / `auto_route` 仅在 low 且命中 Manager 预配置规则时可自动开低风险任务票，不确定 / 高风险 / 跨项目 / 需老板拍板 → Manager 决策。
- **流转**：触发源 → Trigger digest 提案 → Manager 决策派发 → Worker 开发验证（同项目冲突走项目级 lead 等）→ 回执 / 升级门槛 `[阻塞]` → Manager 协调验收。
- **`awf-peer send` 角色门禁**：按发起方 cwd 项目的 `worker_role` 校验；非 manager 拒绝派发（提示走 `[阻塞]` 报告 / Trigger 提案）。Worker / Trigger 回报 Manager 用 `awf-peer send --report --no-reply --project <Manager 项目目录> dsh:<Manager 会话> "<[阻塞] 报告 / 提案>"`；`awf-peer role --json` 查看角色。`AWF_PEER_ROLE_GATE=0` 仅应急。

## 工会（全局项目索引）

**「工会」是工作流注册表的正式名称**（「工会表」「工会信息表」也认），指的就是 `awf register` 维护的全局项目索引：`~/.agents/projects.tsv`（数据）+ `~/.agents/AGENTS.md` 的受控区块（视图）。`awf projects` / `awf find` 查阅的就是工会；本文的「工会」与「全局项目索引」是同一个东西，不是两层结构。

`awf init` 默认把项目登记到工会：写入 `~/.agents/projects.tsv`，并生成 `~/.agents/AGENTS.md`（用户级上下文，DSH 在任何会话都会注入）。

登记后会自动把工会里的项目补齐到本机各 Agent 的项目目录/工作区：DSH 工作区（运行中走 Web RPC；否则写其 `workspace.json`）、OpenCode 项目表（API）、Codex（`state_5.sqlite` 的 `projects` + `project_roots`，`config.toml` 的 `[projects."<path>"]` 信任条目，并兼容补 `.codex-global-state.json`）与 Claude Code（`~/.claude.json` 的 `projects` 与 `~/.claude/projects` 项目目录）。只增不删、幂等、不破坏已有工作区/会话；客户端未安装、未运行或没有存储文件时跳过并提示。`AWF_PROJECT_SYNC=0` 关闭自动同步，`awf sync-projects [--only dsh|opencode|codex|claude] [--json]` 可手动重跑。

这层映射就是「工会项目 → 各客户端工作区」：工会是唯一事实源，客户端里已有但工会没有的项目不反向导入，也不删除。DSH 的项目工作区与旧会话是否属于同一工作区是两回事——`sync-projects` 只补项目工作区，`awf-peer send` 的目标会话若没有归入该工作区仍会被拒绝（见「派发」一节）。

```bash
awf register              # 手工补登记
awf sync-projects         # 手动把工会项目同步到客户端项目目录/工作区
awf projects              # 列出项目（含「角色类型」列，保留角色描述）
awf find 系统组件          # 别名 → 路径 → 角色 → 角色类型
```

- 重复登记按 ID upsert，不产生重复行；
- `bootstrap` 会刷新已登记项目的路径（仓库移动/改名后自愈）；
- 跳过登记：`awf init ... --no-register` 或 `AWF_NO_REGISTER=1`。

## 测试

```bash
bash test/smoke.sh        # init / check / status / bootstrap / --force / 工会（全局索引） / 派发 CLI / 迁移修复指引 / locale 回归
bash test/upgrade.sh      # awf upgrade：干净升级 / 旧账本迁移 / 自定义门禁保留 / 边界拒绝
bash test/registry-concurrency.sh  # 工会（全局索引）并发写入无丢失更新
```

冒烟测试已并入日常门禁：`awf check` 默认在校验末尾提示运行 smoke，`awf check --with-smoke` 全过后自动执行；`awf install-hooks` 可安装 git pre-commit 钩子（提交前自动跑 `check_workflow.sh`，未过即拒绝）。locale 相关说明与门禁细节见 [agent-workflow/memory/history/macOS_awk_locale_enforcement_2026-11-04.md](agent-workflow/memory/history/macOS_awk_locale_enforcement_2026-11-04.md)。

CI（GitHub Actions）在每次 push 时运行同一套测试。

## 升级已有项目

新版本发布后，已有项目的工作流不会自动更新；升级是**显式操作**（一等命令，取代「自行推断拷贝哪些文件」的隐式流程）：

```bash
/path/to/agent-workflow-kit/bin/awf upgrade <项目目录>    # 复制新框架 → bootstrap 刷新入口 → check 校验
/path/to/agent-workflow-kit/bin/awf upgrade <项目目录> --dry-run   # 只预览变更/保留清单
```

- **变更清单**：`agent-workflow/templates/AGENTS.md.tmpl`、`README.md`、`check_workflow.sh` 等骨架契约 + 登记目标骨架版 `agent-workflow/FRAMEWORK_VERSION`（v1.2.0+ 技能化：流程细节在技能，项目只随骨架版本差量同步骨架）；
- **保留清单**：`agent-workflow/project.yaml`、`tasks/**`（账本历史）、`memory/**`、`agent-workflow/skills/**` 与 `AGENTS.md` 区块外内容；
- **升级判定 = 骨架版本差量**：目标骨架版与源相同 → 默认跳过（`--force` 强刷）；不同/缺失 → 复制骨架 + 写目标 `FRAMEWORK_VERSION`。技能通过 `~/.agents/skills/*` 软链生效，不需升级项目；仅在安装入口或链接失效时运行 `./install.sh`。upgrade 不再把 kit 技能版写项目版本锚点。
- 升级后跑 `./agent-workflow/check_workflow.sh`；旧账本格式问题（归档块缺「状态」字段、旧英文表头 `| Status |`）会得到**可直接执行的修复指引**，无需推断；
- 升级流程细节（变更清单/保留清单/旧账本迁移/双版本模型）见技能 `skills/upgrade/SKILL.md`（DSH 顶层技能）。

批量升级多个项目时，每个目标在**自己的工作区会话**里执行升级；团队不承载跨仓库任务（任务路由见技能 `skills/upgrade/SKILL.md` 与 `skills/agent-dispatch/SKILL.md`）。

## 版本

- **双版本模型（DEV-205 / DEV-219）**：技能/发布版本 Skill-Version = 发布版本锚点（project.yaml 的 `version_file`，默认 `agent-workflow/VERSION`；**kit 自身 = `dsh-awf-dashboard/package.json`**，DEV-219）；骨架版本 Framework-Version = `agent-workflow/FRAMEWORK_VERSION`（固定路径，仅骨架契约——bin/awf、AGENTS.md.tmpl、project.yaml.tmpl、账本结构、check 门禁、pre-commit、README.md 骨架文件——变化时 bump；`awf upgrade` 判定与插件 outdated 消费）。
- **两版解耦**：技能更新只重装技能实体（install.sh），不触发项目全量升级；项目升级按骨架版差量判定（相同默认跳过，`--force` 强刷；不同/缺失复制骨架并登记目标骨架版）。`FRAMEWORK_VERSION` 勿放项目根（与锚点铁律同位置规范），init/upgrade 自动登记，不进 project.yaml 键、不走 version_file。
- `AGENTS.md` 受控区块会记录 `v<version>` 与 `digest`。
- 版本锚点位置：默认 `agent-workflow/VERSION`（DEV-198/SP-302：勿放项目根——macOS 大小写不敏感 FS 上根 `VERSION` 会遮蔽 libc++ `<version>` 头，Unity IL2CPP 全量构建报错；`awf check` 对根 `VERSION` 给迁移软提示）。
- 发布：`git tag v0.1.0 && git push --tags`。

## 推送

```bash
git remote add origin git@github.com:<你的账号>/agent-workflow-kit.git
git push -u origin main --tags
```

未配置 SSH 时也可用 `https://github.com/<账号>/agent-workflow-kit.git`。
