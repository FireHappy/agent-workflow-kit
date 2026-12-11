# agent-workflow 技能体系与工作流：实际应用问题梳理（讨论稿 v0.2）

| 项 | 内容 |
|---|---|
| 状态 | **讨论稿 v0.2，未定稿**；已入账 DOCS-007，定稿后归档 |
| 日期 | 2026-12-06（v0.2：按独立评审修事实层） |
| 范围 | 当前 `dsh-awf-dashboard/skills/` 下 10 个工作流技能，以及它们在真实任务中的使用方式 |
| 用途 | 作为与多个 Agent 讨论的输入：先对齐“问题是什么”，再决定“改哪些技能、怎么改” |
| 证据口径 | 只写可复核的 `file:line` 或命令输出；未验证的标「待确认」 |

---

## 0. 一句话结论

**技能数量不缺，缺的是“开工即入流程”的强制入口、单一契约、以及能力边界内的验证闭环。**
“分散”是表象；根因是每份技能都自带一套生命周期、验证口径和收尾清单，没有单一事实源，所以改一处漏三处，用的时候也容易绕过。

---

## 1. 背景

过去一段时间的实际使用中，反复出现四类现象：

1. 任务经常不是从工作流里“长出来”的，而是先在聊天里干，干到一半才补台账，或者不补；
2. 技能明明在，但开工时想不起来加载，等发现时已经按临时做法推进；
3. 做完之后没有验证，或者验证只是“实现者自己跑了一遍自己选的命令”；
4. 同一个功能多轮迭代，版本、CHANGELOG、决策理由对不上，回退时找不到基线。

这不是某个技能“写得不好”，而是技能体系缺少三个东西：**统一入口、统一契约、可执行的验证物**。本文把问题、证据和初步方向整理出来，供多 Agent 讨论。

---

## 2. 现有技能体系盘点

### 2.1 技能清单

`dsh-awf-dashboard/skills/` 下现有 10 个技能，合计约 **2059 行**：

| 技能 | 行数 | 层级 | 主要职责 | 典型触发 |
|---|---:|---|---|---|
| `agent-workflow-scaffold` | 123 | 入口 | 初始化框架、账本、AGENTS.md | 新项目 / 迁移 |
| `cross-project-dispatch` | 476 | 编排 | 跨项目派发、回执、会话池 | 目标仓库 ≠ 当前工作区 |
| `dev` | 251 | 流程 | 功能开发、状态机、验证、归档 | DEV-xxx |
| `debug` | 156 | 流程 | 排查、证据、假设、修复 | DEBUG-xxx |
| `docs` | 129 | 流程 | 文档撰写、事实核实、审阅 | DOCS-xxx |
| `release` | 328 | 流程 | 版本号、CHANGELOG、tag、回滚 | 发版 / 升级版本 |
| `review` | 124 | 流程 | 独立复核、verdict、回流 | 待审任务 |
| `team-flow` | 243 | 编排 | 多角色、三轨、质量合同 | 多会话协作 |
| `upgrade` | 132 | 元/入口 | 框架升级、旧账本迁移 | 旧版工作流 |
| `skill-evolution` | 97 | 元 | 定期复盘、技能改进 | 每日 / 定期 |

### 2.2 分层

- **入口层**：`agent-workflow-scaffold`、`upgrade` —— 负责“把工作流装起来/升上去”。
- **流程层**：`dev`、`debug`、`docs`、`release`、`review` —— 负责“一类任务怎么走”。
- **编排层**：`cross-project-dispatch`、`team-flow` —— 负责“多项目/多角色怎么协同”。
- **元层**：`skill-evolution` —— 负责“技能体系怎么自我改进”。

分层本身没问题，问题是**流程层的 dev / debug / docs 三份技能各自复制了一套“认领 → 执行 → 验证 → 归档”，review / team-flow 又局部复制了验证/派发段**，没有共享同一份契约。

### 2.3 重复度量（2026-12-06 核对）

| 重复段落 | 出现次数 | 出现的技能 |
|---|---:|---|
| `## 必问用户` | 4 | dev / debug / docs / release（各自定制，非逐字重复） |
| `## 自检清单` | 7 | scaffold / dev / debug / docs / release / review / skill-evolution |
| `## 禁止事项` | 7 | scaffold / dispatch / dev / debug / docs / release / review |
| `## 无技能环境兜底` | 7 | dispatch / dev / debug / docs / release / review / skill-evolution |
| `Step 1：认领` | 3 | dev / debug / docs |
| “验证”相关段落 | 9 | 除 team-flow 外几乎每个技能都有 |
| “review” 相关段落 | 8 | scaffold / dispatch / dev / debug / docs / release / review / team-flow |

**含义**：真正逐字重复的是“自检清单 / 禁止事项 / 无技能环境兜底”（6–7 份）；“必问用户”是各流程的定制上下文，**不应算冗余**。即便如此，同一套规则仍被抄了 3–9 份，任何一次修订都要改多处；漏一处，就会出现“这个技能说 A、那个技能说 B”。

---

## 3. 实际应用中的问题

### 3.1 任务创建没有标准入口（C 类：长期绕过）

**现象**：任务经常不是从 `tasks/` 里开始的，而是聊天里先干，干到一半才补；派发票据正文可以自由写，但头部字段有强校验，而技能模板与校验器不一致；目标侧是否建任务、建得标不标准，没有门。

**证据**：

- `awf --help` 中没有 `task new` / `new` 之类的建任务子命令（2026-12-06 核对）；建任务只有 `dsh-awf-dashboard/skills/dev/SKILL.md:39` 一行路由说明。
- `dsh-awf-dashboard/skills/dev/SKILL.md:35` 明确写「**agent 不主动建任务**」；`dev/SKILL.md:245` 再次强调。
- `dsh-awf-dashboard/skills/dev/SKILL.md:133` 要求认领时文件至少包含优先级、状态、Owner、协作模式、来源任务、修改范围、依赖、最近更新、目标、验收标准、下一步——但这是**文本要求**，没有模板、没有校验、没有 ID 分配。
- `awf check` 校验“进行中任务的必填字段”，但没有“开工前就绪门”；它实际可随时跑并同时校验 todo/current/done，不是只能收尾跑（见 `awf --help` 的 `check` 说明）。
- 派发票据并非完全自由文本：`awf-dispatch` 对头部四字段有强校验（`dsh-awf-dashboard/skills/cross-project-dispatch/scripts/awf-dispatch:195-201,219-233`）；真正的问题是技能模板只给“来源/类型/模块/路由裁决”，缺“目标项目/任务编号”两行，照模板写会被拒发（`cross-project-dispatch/SKILL.md:148-154`）。
- 现成门禁没接上：`awf validate`（只读一致性体检）与 `awf install-hooks`（pre-commit）存在，但 kit 的 `.git/hooks/pre-commit` 未安装，流程技能基本不引用；`awf --help` 里还有 `inbox` 等入口，新人不知道有这些门。

**后果**：任务没有锚点 → 范围、验收、验证命令都靠临场补 → 后面的“验证”和“review”自然没有稳定对象。

### 3.2 技能存在，但开工时用不到（B 类：修过又复发）

**现象**：`whenToUse` 写得很全，技能目录也能自动匹配，但真正开工时，第一步往往是“先改代码”，技能没被加载。

**机制**：

- 技能匹配是**被动**的：DSH 启动只注入 frontmatter 目录 + `whenToUse` 摘要，技能正文要模型主动调用 `skill` 才会加载；“注入 ≠ 加载”。
- `AGENTS.md` 要求“按任务类型只加载一个流程手册”，但没有机制检查“是否加载了”；
- 任务没建（见 3.1）时，连“该走哪个技能”的判断入口都没有。
- 技能头部还留着旧路由说法（`dev/SKILL.md:8`、`debug:8`、`docs:8` 等写“由 agent-workflow-scaffold 主技能路由加载”），与 `AGENTS.md` 的“全局技能库按 whenToUse 匹配”不一致——这本身就是同源漂移。

**后果**：技能里的原则（先证据、别盲改、完成前核磁盘）都在，但拦不住“先干起来”的惯性。`debug-build-verification-loop` 记忆页早就写过“改一两次不好就搭测试闭环”，仍然发生了 dsh-alk-pet 1.7.1–1.7.10 十轮误诊后整体回退（`~/.memory/log.md:580`）。

### 3.3 生命周期与验证口径分散、重复（B 类）

**现象**：`dev`、`debug`、`docs` 各有一份“认领 → … → 归档”；`review` 同时是 `dev` 的 Step 5、独立技能、`team-flow` 的角色；`跨项目派发` 在 `scaffold`、`dispatch`、`team-flow` 三处都有说法。

**证据**：

- 重复度量见 2.3；
- `dsh-awf-dashboard/skills/dev/SKILL.md:161`（Step 4 验证）、`:184`（Step 5 Review）、`:197`（Step 6 归档）；
- `dsh-awf-dashboard/skills/debug/SKILL.md:81`（Step 4.5 硬停）；
- `dsh-awf-dashboard/skills/review/SKILL.md:51`（复核者独立核盘）；
- `dsh-awf-dashboard/skills/team-flow/SKILL.md` 的“派发”段与 `cross-project-dispatch` 重叠。

**后果**：规则不一致；改一处漏多处；新 agent 不知道以哪份为准。

### 3.4 做完不验证，验证是“自证”（C 类）

**现象**：任务写 done 时，验证往往只是“实现者跑了自己选的命令”，不是“独立证明问题被解决”。

**机制**：

1. **验收标准由实现者自己写**：写任务时就按“我打算怎么改”定标准，天然避开难复现的路径；
2. **验证命令由实现者自己选**：`awf verify` 默认跑任务里写的那条命令，没有时回退 compile+test，记录 exit 和输出摘要（`awf verify --help`），但标准仍由实现者定；
3. **没有红灯基线**：直接看“改完是绿的”，没证明“改之前是红的”；
4. **验证物不沉淀**：这次怎么验的，下次换个任务又重来。

**案例**：DEV-240 声称「7/7 项目升至 1.6.0」，实际 11 个项目全仍 1.5.2，git log/reflog 无痕迹（`.dispatch/log.md:148`、`agent-workflow/tasks/dev/done/DEV-241.md:33`）。这是“只信命令返回、不核磁盘”的典型。

### 3.5 没有真正的独立 review（C 类）

**现象**：review 过了，但 review 者和实现者共享同一套假设、同一环境、同一批命令；没有独立构造的验证器，也没有 adversarial case。

**证据**：

- `review/SKILL.md` 要求“独立重跑”，但没要求“独立构造验证器”；
- `review/SKILL.md:51` 已补“按 dev 6.0 独立核盘”，但这仍只是“核对落地”，不是“证明问题被解决”；
- **本文自评，不是 DEV-243 的结论**：DEV-243 的 G4 只做到“改前 FAIL / 改后 ok”的对照，没有沉淀成可复用验证器；review 也是同一人。严格说只到“自证 + 对照”，不能当独立验证的样板。

**后果**：review 变成“再看一遍 diff”，拦不住“实现者理解错问题”的情况。

### 3.6 验证器难落地：设备、机器人、真实场景（结构性约束）

**现象**：很多任务的真实验证需要设备、外接机器人、真实环境，无法在本地自动化；如果要求“每个任务必须有自动验证器”，标准就定到了做不到。

**老板的表述（m00480，转述）**：验证器本身很难做，有的需要设备，甚至需要外接机器人辅助；应该做“力所能及的验证器闭环”，形成不断验证循环的开发，直到任务完成。

**缺口**：已有 `debug` 的 verified / observed / inferred / unverified 四级证据枚举（`debug/SKILL.md:95-102`，`dev/SKILL.md:208` 沿用），`debug:93` 也已有“缺闭环 → blocked、写明需要用户提供设备/日志”的人工回路雏形；但缺“任务级最低等级 + 红灯基线 + 豁免字段”，也没有“验证能力探测”和统一豁免协议。结果是：要么假装验证了，要么直接不验证。

### 3.7 迭代更新乱（B 类）

**现象**：同一个功能多轮小改散在多个会话/多个任务/甚至无任务；版本号、CHANGELOG、回滚点对不上。

**证据**：

- dsh-alk-pet 1.7.1–1.7.10 十轮误诊后整体回退到 1.7.0（`~/.memory/log.md:580`）；
- DEV-240 的批量升级假完成（见 3.4）；DEV-241 是事后纠偏并已真落地（抽样 4 个项目均为 1.6.0），不算假完成，但它是“靠人发现才纠偏”的案例；
- 模板/副本漂移：`agent-workflow/memory/history/回报规则总表_必报点_2026-11-05.md:40`、`agent-workflow/memory/history/版本锚点根VERSION遮蔽version头_SP-302_2026-11-07.md:15`。

**后果**：没有“单一任务 ID + Execution Log + 版本/CHANGELOG”作为锚点，迭代越多越乱，回退时找不到“回到哪一版、为什么”。

### 3.8 运行层摩擦（D 类，非技能设计但会放大问题）

| 现象 | 证据 | 状态 |
|---|---|---|
| DSH GUI 端口/authority 变化后 G4 认证失效，派发只能 handoff/本机直改 | `.dispatch/log.md:103,122,130,154`（2026-11-19 → 12-04） | 已于 DEV-243 加自签兜底；真实派发未跑 |
| `tasks/status.md` 过期导致 `check_workflow.sh` 红灯 | 2026-12-06 实测 `FAIL tasks/status.md 已过期`；`awf status` 后通过 | 仍靠人记得 |
| 派发会话「已 send ok 但不醒」 | `~/.memory/skills/dispatch-session-not-awake-recovery.md:19`（结论句在 :19；:2、:12 是 frontmatter/H1） | 有诊断页，无自动动作 |
| 大材料审计子代理不可靠 | 2026-12-06 DEV-243 会话 3 个只读审计子代理，12:19 启动、12:30 记录失败（约 11 分钟）后全部无收尾退出 | 未修，改主线分批 |
| 模板/工作流/技能多副本漂移 | 见 3.7 的两条 history | `check_workflow.sh` 能发现，但时机在收尾 |

### 3.9 其他同源漂移（评审补充）

- **入口文档死链**：`dsh-awf-dashboard/skills/agent-workflow-scaffold/templates/README.md:40-45` 的启动路由仍写“功能开发 → `workflows/dev.md`”等六条，但 `workflows/` 已在 DEV-184 退役；kit 的 `agent-workflow/README.md:40-45` 与下游项目同文，且 `workflows/` 目录不存在。每个 `awf init` 出来的项目，第一天就在教 agent 读不存在的文件。
- **技能安装模型过时**：`dev`/`debug`/`docs`/`release`/`review` 头部仍写“实体目录（install.sh copy 安装），更新重跑 `./install.sh`”，而 `install.sh:39,46-58` 现在就是 symlink；“技能是否生效”没有检查点。
- **版本链断点**：`FRAMEWORK_VERSION=1.6.0`、插件 `dsh-awf-dashboard/package.json` 1.9.2，但双版本模型要求的 `agent-workflow/VERSION` 不存在；`skill-evolution` Step 4 又写“改技能后重跑 install.sh”，与实际 symlink 不一致。
- **本地覆盖机制没进设计**：`AGENTS.md:30` 规定项目本地同名技能覆盖全局（OpenXR-UXR 有 build/debug/git/sdk-docs-sync/xrbi-verify，pluto 有 release）；任何合并/改名都要走这条既有机制，5.3 完全没提。
- **双插件漂移**：`codex-awf-dashboard/skills/awf-dashboard/SKILL.md` 是同一看板的另一份技能，工作树里有未提交改动；谁是源、如何同步没有约定（待确认）。
- **现成工具没被流程引用**：`awf validate`、`awf inbox`、`awf install-hooks` 存在，但流程技能基本不提，新人不知道有这些门。

---

## 4. 根因分析

1. **没有单一事实源**：生命周期、验证、review 写在多份技能里，规则不一致。
2. **没有开工强制门**：建任务、加载技能、定义验收/验证，都靠自觉。
3. **验证由实现者拥有**：标准、命令、证据都是同一方，缺少独立 oracle 和红灯基线。
4. **验证标准脱离能力边界**：要么要求完美自动化（做不到），要么没有可执行的降级/豁免协议。
5. **任务没有成为迭代锚点**：一个功能的多轮更新没有落在同一个任务 ID / Execution Log / CHANGELOG 上。

一句话：**不是技能数量问题，是“契约 + 门禁 + 可执行验证物”三件套缺失。**

---

## 5. 初步设计方向（供讨论，不是定稿）

### 5.1 一个契约（single source of truth）

新增一份契约，只写四块，所有技能引用、删除各自重复段落。**落点待定（评审 B1）**：`agent-workflow/workflow-contract.md` 只覆盖 kit 自身；要覆盖 11 个项目，二选一——放技能库单份（`~/.agents/skills/<name>/workflow-contract.md`，软链分发、随 DSH 启动可发现），或放 `templates/` 并在 `awf check` 加哈希比对。后者会新增 N 份副本（正是 2.2/3.3 批评的问题），必须先定 `FRAMEWORK_VERSION` bump（现 1.6.0）与 11 个项目 `awf upgrade` 的迁移代价。

1. **任务入口 / Definition of Ready**：什么算“该建任务”；必填字段（类型、Owner、范围、验收、验证能力、验证命令、依赖、回滚点）；不齐不许进 `active`。
2. **验证契约**：无红灯不算修；验证器从问题描述构造，不依赖补丁；分 V0–V4；验证器可复用、可审计。
3. **独立 review**：复核者先跑验证器，再补 adversarial case；不接受“重跑实现者的命令”作为独立验证。
4. **收口 / 迭代**：同一功能的每轮更新追加到同一任务 Execution Log；done 前必须有验证器 PASS + 红灯基线 + CHANGELOG/版本变更（涉及发版时）。

### 5.2 能力边界内的验证闭环（V0–V4）

| 等级 | 验证方式 | 典型手段 | 能否自动 | 证据形态 |
|---|---|---|---|---|
| V0 | 静态/编译 | 编译、lint、类型检查、配置校验 | 是 | 命令 + exit + 摘要 |
| V1 | 单元/组件 | 单测、回归测试、快照 | 是 | 测试报告 |
| V2 | 集成/模拟 | 本地集成、mock、仿真、契约测试 | 多数是 | 日志 + 断言 |
| V3 | 真机/真实设备 | 设备、机器人、真实网络/环境 | 部分 | 设备日志/截图/录像 + 人工确认 |
| V4 | 人工验收 | 真实场景试用、领域专家判断 | 否 | 验收记录 + 签字/确认 |

**与现有四级证据枚举的关系**：V0–V4 是“验证能力等级”，不是第二套结论等级。映射：V0/V1 → `verified`；V2 → `verified` + 观测记录；V3/V4 → `observed` + 人工确认。任务里仍只写 verified / observed / inferred / unverified 作为结论，避免两套同名不同义的枚举并存。

**闭环规则**：

1. 开工先探测“本任务能到哪一级”，写进任务；
2. 选当前可执行的最高级 oracle，保留红灯基线；
3. 每次改动后跑当前 oracle，直到验收矩阵每一项都有对应等级证据；
4. 够不到的那一级，显式标 `blocked` 或由用户 `waive`；禁止静默降级、禁止用 V2 证据冒充 V3；
5. 新验证器必须先在旧版本上跑出红灯，否则可能是“永远绿”的摆设。

### 5.3 技能整理（先契约，后合并）

**Phase A（推荐先做）**：抽契约 + 技能瘦身，不合并。`dev`/`debug`/`docs`/`review` 只保留各自特有步骤，生命周期和验证段落改成引用契约。

**Phase A 不是零风险（评审 B4）**：`test/smoke.sh` 对技能正文有精确文本断言（如 `:2589-2594`、`:2984-2993`），删段/改词会直接断 smoke；`verify` 已是状态枚举（active/blocked/review/verify/handoff），又与 `awf verify` 命令同名；`review/SKILL.md:19` 明确 review 是 dev 子流程。合并前先把 smoke 的文本断言降级为结构断言（标题/命令存在性），并保留 `review` 作为角色名，别把“改名”当“合并”。

**Phase B（有试点后再做）**：只合并“同一触发器”的技能：

- `agent-workflow-scaffold` + `upgrade` → 一个“框架生命周期”技能（init / upgrade / check）；
- `review` + 新增验证器规范 → 一个 `verify` 技能（独立验证 + review 门禁）；`verify` 只做复核器规范，不复用状态枚举名；
- `team-flow` 的“跨项目派发”段并回 `cross-project-dispatch`，`team-flow` 只留本地建队。

目标从 10 个收敛到 **9 个**（scaffold+upgrade 合并；review→verify 不改数量；team-flow 派发段并回 dispatch 不改数量），每个都变薄；不把 2000 行塞进一个大技能。若要压到 8，需再合并 `release` 的发版节进 `dev`，代价与收益另算。

### 5.4 强制门（让“技能在但用不到”变成“不过就过不去”）

1. 任务模板加字段：`验证能力`、`证据等级`、`红灯基线`、`豁免人`。注意：当前 `dsh-awf-dashboard/skills/agent-workflow-scaffold/templates/` 没有任务模板，`awf init` 只种 `tasks/*/{todo,current,done}/README.md`；所以要先加 `templates/TASK.md.tmpl`，让 init/upgrade 复制、check 校验。
2. `awf` 加命令：`awf task new`（按类型生成 + 校验必填）、`awf verify --evidence`（缺字段/缺红灯拒绝 PASS）；`task new` 必须文件锁 + max+1，避免并发撞号（`cross-project-dispatch/SKILL.md:400` 已记录 UXR-POOL 002/003 撞 DEV-091 的教训）。
3. `done` 闸：字段不全、无验证器 PASS、无红灯基线，拒绝归档；
4. `AGENTS.md` 开工第一步：先读契约，再决定是否建任务/加载哪个技能。

### 5.5 独立 review 的最小定义

- 验证器由“问题描述 + 验收标准”构造，不由补丁反推；
- 复核者独立跑验证器，并补至少一个 adversarial case；
- 最好由不同 agent/会话执行；做不到时，至少保留红灯基线 + 换会话重跑，并在结论里标“单人复核”；
- review 的结论只引用验证器输出和磁盘证据，不引用实现者叙述。派发场景下目标 agent 必须返回回执；复核者可以看回执，但不能把回执本身当验证证据。

---

## 6. 开放问题（给多个 Agent 讨论）

1. **“该建任务”的边界**：跨会话、多文件、要验证、要派发 → 必须建；一次性小改 → 明确“不入账”。这个边界由谁定、怎么防止刷屏？
2. **验证器归谁**：独立 agent 构造成本高；什么情况下接受“同一 agent + 红灯基线 + 换会话复核”？
3. **V3/V4 证据如何被信任**：设备日志、截图、录像、人工签字，如何防伪、如何审计？
4. **契约 vs 合并**：先抽契约（低风险）还是先合并技能（见效快但改动大）？
5. **门禁 vs 形式主义**：如何避免“为了过闸而补字段”，而不是真的验证？
6. **怎么衡量有效**：返工率、验证覆盖率、任务可追溯率、review 发现率，哪个最能说明问题？
7. **“技能没被加载”能不能技术性拦住**：在第一次工具调用前做检查？还是只能靠任务模板 + 人工抽查？

---

## 7. 证据索引

- 技能清单与行数：`dsh-awf-dashboard/skills/*/SKILL.md`（2026-12-06 `wc -l`）。
- 建任务缺失：`awf --help`（无 `task new`）；`dsh-awf-dashboard/skills/dev/SKILL.md:35,39,133,245`。
- 验证/收口：`dsh-awf-dashboard/skills/dev/SKILL.md:161,184,197,199`；`dsh-awf-dashboard/skills/debug/SKILL.md:81`；`dsh-awf-dashboard/skills/review/SKILL.md:51`。
- G4 认证：`.dispatch/log.md:103,122,130,154`。
- 假完成：`.dispatch/log.md:148`；`agent-workflow/tasks/dev/done/DEV-241.md:33`。
- 盲改回退：`~/.memory/log.md:580`。
- 模板/副本漂移：`agent-workflow/memory/history/回报规则总表_必报点_2026-11-05.md:40`；`agent-workflow/memory/history/版本锚点根VERSION遮蔽version头_SP-302_2026-11-07.md:15`。
- 派发不醒：`~/.memory/skills/dispatch-session-not-awake-recovery.md:19`。
- 本轮 G4 自愈与验证：`agent-workflow/docs/daily-skill-evolution-2026-12-06.md`；`agent-workflow/tasks/dev/done/DEV-243.md`。

---

## 8. 版本与下一步

- 本文是 **v0.2 讨论稿**，账本任务 `DOCS-007`（active）；未归档、未 commit；欢迎直接改。
- v0.2 的变化：按独立评审修了事实层——去掉“DEV-243 自述原型验证器”的误写；把“没有证据等级”改为“已有 debug 四级、缺任务级最低等级/红灯/豁免”；区分 DEV-240（假完成）与 DEV-241（纠偏成功）；统一 2.2/3.3 的“3 份生命周期”说法；Phase B 目标从 8 改为 9，并补 Phase A 会断 smoke 的风险；补派发票据头部校验、现成 awf 门禁、任务模板缺失、分发/版本/本地覆盖等漏项。
- 仍待讨论的设计争议：契约落点（技能库单份 vs templates+hash）、Phase A 的 smoke 断言改造、`verify` 与状态枚举/命令同名、验证器归属与 V3/V4 证据可信度。
- 建议讨论顺序：先确认第 3 节的问题清单是否完整、排序是否认同；再讨论第 5 节的方向；最后决定 Phase A/B 的取舍。
- 达成一致后：建 DOCS 任务 → 定稿 → 归档 → 再按任务实施 `workflow-contract.md` 与 `awf` 门禁。
