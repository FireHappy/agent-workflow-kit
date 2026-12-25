# 设计说明

## 一句话

把「项目事实」与「生成物」分开：事实写在项目里，入口和状态由工具生成，生成结果可校验。

## 三层结构

| 层 | 位置 | 内容 | 谁维护 |
|---|---|---|---|
| 框架 | `agent-workflow/` | 规范正文、工作流、账本、工具 | 技能生成后随项目演进 |
| 事实 | `agent-workflow/project.yaml` | 名字、别名、校验命令、并行切分、共享写点 | 人 |
| 入口 | `<repo>/AGENTS.md` | 开工顺序、铁律、验证命令、并行提示 | `awf bootstrap` 生成 |

全局还有一层：工作流注册表（正式名称「工会」，即全局项目索引）——`~/.agents/projects.tsv`（数据）与 `~/.agents/AGENTS.md`（视图），用于跨项目定位。

## 为什么入口是产物

1. 各 harness 只读仓库里的文件；入口必须落在仓库根，不能放在技能目录里。
2. 入口里的规则是通用的，事实是每个项目不同的；用模板 + 变量把两者分开，避免手写漂移。
3. 入口带 `digest`：事实或模板变了但没重建，`awf check` 直接失败。

```text
<!-- awf:begin v1 digest:xxxxxxxx -->
...（受控区块）
<!-- awf:end -->
```

`bootstrap` 只替换区块内部，区块外由人自由编辑，因此“团队约定”不会被覆盖。

## 为什么 status 是产物

`tasks/status.md` 是 `tasks/*/current.md`、`todo.md`、`done.md` 的投影。手抄三份必然漂移，所以：

- `awf status` 生成 `<!-- awf:status:begin -->` 区块；
- 区块外保留“已验证功能 / 临时记录”等人工内容；
- 归档前必须跑 `check`，失败即不算完成。

## 校验策略

`awf check` 检查四类：

1. 框架文件齐全（入口、事实、五份流程、模板、状态）。
2. `AGENTS.md` 的 digest 与 `project.yaml` + 模板一致。
3. 每个进行中任务块包含 `状态` / `Owner` / `下一步`。
4. 迁移类 FAIL（归档块缺「状态」、旧英文表头 `| Status |`）输出**可直接执行的修复指引**，agent 无需推断。
5. 退出码 = 失败项数量，可直接给 pre-commit / CI 用。

确定性检查优先于“请记得更新”这类文字约束。

## 工会（全局项目索引）

**「工会」是工作流注册表的正式名称**（「工会表」「工会信息表」也认）：它指的就是全局项目索引，即 `awf register` 维护的 `~/.agents/projects.tsv`（数据）+ `~/.agents/AGENTS.md`（视图）；`awf projects` / `awf find` 查阅的也是它。「工会」与「全局索引」「全局项目索引」是同一个东西，不是两层结构；旧称「工作群」不再使用（用户 2026-12-25 定名，DEV-250）。

- 数据：`~/.agents/projects.tsv`，一行一个项目（`id | 别名 | 路径 | 入口`）。
- 视图：`~/.agents/AGENTS.md`，由 `awf register` 渲染，DSH 作为用户级上下文注入。
- 自愈：`awf init` 自动登记；`bootstrap` 只刷新已登记项目的路径，避免意外写入。
- 客户端项目同步：`awf init` / `awf register`（以及已登记项目的 `awf bootstrap`）写工会后自动运行 `awf sync-projects`，把工会项目补齐到本机可用的 Agent 项目目录/工作区：DSH 工作区（运行中优先 Web RPC `workspace/create`，否则原子写 `workspace.json`）、OpenCode project 表（API）、Codex（`state_5.sqlite` 的 `projects` + `project_roots`，`config.toml` trust，兼容 `.codex-global-state.json`）、Claude Code（`~/.claude.json` projects + `~/.claude/projects` 目录）。只增不删、幂等、不改已有会话；客户端未装/未运行/没有存储时跳过；`AWF_PROJECT_SYNC=0` 关闭自动同步，可用 `awf sync-projects --only ...` 单独重跑。

索引只放指针，不放项目细节；它是上下文里最泛化的一层，必须保持小。

## 并行约定

`project.yaml` 的 `scopes` 描述可并行单元，`serialized` 描述任何并行单元都不得同时修改的文件（如 `manifest.json`、`tasks/**`）。

配套原则：账本单写者。子任务只返回结果，由主线合并 `current.md`，避免多写者冲突。

## 派发（agent-dispatch）

派发统一收口到一个技能 `agent-dispatch`，不再维护票据、G1–G4 门、必报点或会话池。

- **优先已有会话 / Worker**：`scripts/awf-peer` 直接向本机已在运行的 OpenCode / DSH / Codex / Claude Code 会话派发（Claude Code 为 `claude --bg` 后台会话）；会话保持独立，不合并、不复制历史。
- **Worker 路由优先级**：OpenCode 发起 → OpenCode → DSH → Codex → Claude Code；DSH 发起 → DSH → OpenCode → Codex → Claude Code；Claude Code 发起 → Claude Code → DSH → OpenCode → Codex；其他来源 → DSH → OpenCode → Codex → Claude Code。按 `--project` 过滤并优先空闲会话，同一 Worker 只选一个客户端绑定执行。
- **一次性回退**：没有常驻 Worker 时，用同技能 `scripts/claude-run`（Claude Code CLI）或 `scripts/codex-run`（Codex CLI，含读图/第二意见）在目标目录执行；默认只读，写操作显式 `--write`。
- **客户端自启**：`send --worker` 解析目标客户端失败时，DSH / OpenCode 默认自动启动（DSH 打开 App，OpenCode `opencode service start`）并轮询就绪后继续查找；每个客户端每次选派只尝试一次，`AWF_PEER_AUTOSTART=0` 关闭、`AWF_PEER_START_TIMEOUT`（默认 45s）控制等待，`list` 保持只读不启动。
- **复用会话标题**：`--title` **只允许与 `--worker` / `--pool` 搭配，用于向 Worker 派发时复用/新建 Worker 会话**，在发 prompt 前更新该 Worker 会话的标题（DSH `session/rename`、OpenCode `PATCH /api/session/{id}`、Codex `codex app-server` 的 `thread/name/set`），`task.title` 落盘。派发常量 Worker 时用一个说清任务用途的标题，避免后续按标题匹配找错会话。**回执 / 回复 / 直接 `send <client>:<session_id>` 绝不传 `--title`**（直接目标带 `--title` 会明确报错且不改标题；自动回传路径不带 title 改名）。
- **客户端能力适配（任意方向一致）**：OpenCode / DSH / Codex / Claude Code 任一方发起、派给任一方都遵守同一套标题、工作区、繁忙等待与回传约束，不因方向放宽；各客户端的差异集中在 `CLIENT_CAPABILITIES` 适配层（标题、池、上下文、归档各有对应 API）；缺能力或探测失败时明确报错，不能静默跳过。**项目级 `[awf]` 复用池 / 上限 5（per (client, project) 各 5，独立计数，不合并跨客户端总池）/ 上下文健康 / 超限归档重建对 DSH / OpenCode / Codex / Claude Code 四端均已适配**（`pool --client <客户端>`）；Claude Code 的 `reply=False`（CLI 不能向运行中会话追加消息）与无原生归档、估算上下文等边界见 `agent-dispatch/SKILL.md`「客户端能力矩阵」。未识别到发起会话会警告不会自动回传，可用 `--reply-to` 指定或 `--no-reply` 关闭。
- **派发前项目归属校验**：DSH 要求会话必须属于目标项目工作区；OpenCode 按会话 `directory`、Codex 按 rollout `cwd` / `runtime_workspace_roots`、Claude Code 按转录 `cwd` 在派发前确认属于 `--project`，不属于就直接报错且不派发（`--worker` / `--pool` 的列表筛选不能替代这一步）。
- **DSH 工作区归属**：DSH 发送前用 `workspace/create` RPC 校验会话确实属于 `--project` 的项目工作区；不在时尝试 `workspace/attachSession`，不支持该 RPC 就明确报「未分组」阻断并保持零 prompt，不直接写运行中的 `workspace.json`。这层是「工会项目 → 客户端工作区」映射的消费侧校验，项目工作区存在不等于会话已归属。
- **结果回传**：`send` 默认把任务的完成/失败/超时结果（task_id、状态、摘要）回传到发起会话，发起方自动从 `DSH_SESSION_ID` / `OPENCODE_SESSION_ID` / `CODEX_THREAD_ID` 识别（Claude Code 的 `CLAUDE_SESSION_ID` / `CLAUDE_CODE_SESSION_ID` 也能识别，但 Claude CLI 不能向运行中会话追加消息 —— 发起方必须 `--no-reply` 并用 `--wait` / `wait` 取结果），`--reply-to` 可覆盖、`--no-reply` 关闭；异步派发也会起 watcher 回传（默认监听 3600s，`AWF_PEER_WATCH_TIMEOUT`）。回传只发发起会话，同一 task+状态幂等去重，失败/超时也不会误投给同项目其他会话。**等待超时不是任务终态**：退出码 2 仅表示本次等待超时，任务仍显示 running，之后继续轻量 late-completion 监视（`AWF_PEER_WAIT_TIMEOUT` 默认 1800s；`AWF_PEER_LATE_WATCH_TIMEOUT` 默认 3600s，`0` 关闭），真正完成 / 失败会再补发最终回传，`status` / `wait` 也能主动探测并补发；迟到终态记在 `task.late_completion`，超时后真正失败只回 `error`。
- **验收**：派发方自己核验 `git status` / `git diff`、测试/构建输出与产出文件；不把“已送达/已入队”当“已完成”。
- **工具自包含**：脚本随 `agent-dispatch` 技能分发，不写进项目；项目内不生成派发器副本。

## worker 名牌（role）

worker/router 对偶模型下，每个已登记项目是网络中的一个 worker；寻址（id / aliases / 路径）已通，但 router 检索工会时看不到「这个 worker 是干嘛的」。DEV-118 引入可选的 **role** 字段作为 worker 名牌（一句话自述）：

- **怎么填**：在项目 `agent-workflow/project.yaml` 加一行 `role: <一句话：这个 worker 主要承担什么>`；由各项目自己注册（`awf register` 即完成名牌登记，无需改索引）。**init 即登记（DEV-121）**：`awf init --role "能力自述"` 初始化时就把能力写入 `role:` 键（模板 `{{ROLE}}` 占位）；缺省保留空 `role:` 键并在完成提示中给出填写指引。模板不预置**字面**空 `role:` 键（避免空键行被解析器当成「有值前的占位」吞掉后填值，DEV-119）；`yaml_get` 只取**非空值**的匹配行，空键/双 role 键自动跳过、取第一个有值项，向前兼容（初始化后的角色可随时补充，立即生效，无需 re-register）。
- **单一事实源**：role 只存在 yaml，不改 `~/.agents/projects.tsv` 列结构——索引只放指针，避免索引漂移（role 改了不用 re-register，寻址时实时读 yaml）。
- **怎么带出**：`awf find <别名|ID>` 输出 `id\t路径\t角色`；`awf projects` 表格含「角色」列；两者 role 缺省回退到 `name`，再缺省输出 `-`，向后兼容。
- **register 提示**：登记时无 role 输出填写提示，有 role 输出「已登记 worker 名牌」。
- **router 怎么用**：检索工会（`awf find` / `awf projects`）时角色说明随行带出，路由决策更精准；**权限（ACL / scopes 校验 / actions 白名单）本轮明确不做**，role 只是可读名牌，无校验语义。（DEV-263 起：可读名牌 `role` 仍无校验语义；带校验语义的是 `worker_role`，见下节。）
- **DEV-263 角色类型**：`project.yaml` 新增 `worker_role: manager|worker|trigger`（未填 = worker）与可选 `reports_to: manager`。`awf projects` 增「角色类型」列（保留角色描述）、`awf find` 输出 `id\t路径\t角色\t角色类型`、工会 `~/.agents/AGENTS.md` 同列；`awf check` 校验非法值。三角色职责/禁止项、`[阻塞]` 报告与 Trigger 提案 schema、流转、示例见 `dsh-awf-dashboard/skills/agent-workflow-scaffold/references/role-protocol.md`。`awf-peer send` 按发起方 cwd 项目角色做门禁（Manager 唯一派发；Worker/Trigger 用 `--report` 向 Manager 项目回报）。**协调分级（DEV-263 补充）**：Manager 不是所有问题的默认协调者；Worker 自决同项目实现 / 任务号 / 合并 / rebase 冲突（项目级 lead / 整合 owner / 分配器 / merge 锁 / Worker 间直接沟通），仅需求 / 范围 / 优先级 / 验收拍板、跨项目、外部权限、业务取舍、违规风险、项目内无解才升级 Manager；Trigger 按触发源 / 目标项目 / 优先级聚合 digest，仅 `risk: low` 且命中 Manager 预配置路由规则可自动开低风险任务票（role-protocol §2.1 / §4）。
- **派发票据**：票据头「目标项目：<别名>（<绝对路径>）」仍是唯一目标来源；「目标 worker：<别名>」别名寻址与路径语义会引入第二条寻址线，影响面大，本轮只做文档说明不强改解析——需要角色信息时在寻址侧（find/projects）带出即可。

## 经验/工具积累闭环（worker 记忆）

每个 worker 有 `agent-workflow/memory/{cache,history}/`（短期证据 / 长期结论）与 `agent-workflow/skills/`（项目本地技能，可复用流程与脚本）。DEV-124 把它串成闭环（**流程引导，非硬门禁**）：

```text
开工：先读 history 同类经验（修复类读修法、生成类读教训）
  │
  ▼
执行任务（current.md → done.md）
  │
  ▼
收尾：可复用结论（根因/修法/决策/坑）→ history/<主题>_<日期>.md
      可复用流程/脚本 → 项目本地技能 skills/<name>/（构建/调试等；同名覆盖全局流程）
  ▼
check 软提示（只提示不 FAIL）：归档 ≥3 但 history 空 → 建议沉淀
```

- **沉淀时机**：任务归档时、问题解决后、发现反直觉行为时；**可复用 = 根因与修法 / 技术决策 / 踩坑与规避 / 可复用命令**四类，一次性琐事不存（存 cache 或删除），标准见 `memory/README.md`。
- **技能沉淀**：可复用手册/脚本收敛为项目本地技能 `agent-workflow/skills/<name>/SKILL.md`（构建/调试/发版等流程；同名覆盖全局技能），统一技能目录、不再新建 `tools/`；`awf upgrade` 保留 memory 与 skills 不覆盖。
- **软校验**：`awf check` 在归档 ≥3 且 history 无沉淀 / 无项目本地技能时输出「提示」（say，不计入 FAIL）；有沉淀后提示消失。**明确不做**：强制门禁、跨 worker 经验共享（写工会属后续 r/w 边界议题）、自动升级脚本为工具。

## 版本

`VERSION` 是技能版本；入口区块记录 `v<version>`。升级项目是一等操作：`awf upgrade <目录>` 复制框架文件 → `bootstrap` 刷新入口 → `check` 校验，保留 `project.yaml` / `tasks/**` / `memory/**` / `agent-workflow/skills/**`；步骤与验收见 `docs/upgrade.md`。
