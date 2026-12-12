## [DOCS-008] 宠物作为全局 Manager 轻量命令入口的设计（设计稿）

| 字段 | 内容 |
|------|------|
| 优先级 | P1 |
| 状态 | done |
| Owner | lead |
| 协作模式 | 单会话 |
| 来源任务 | 用户 2026-12-06 提出：宠物 UI 作为全局 Manager 入口，向它发消息处理多项目信息；随后要求先放设计阶段、不实现、先把需求讨论/文档化 |
| 修改范围 | `agent-workflow/docs/pet-global-manager-design-2026-12-06.md`（新增/修订）+ 本账本 |
| 依赖 | 无 |
| 路由 | full |
| 最近更新 | 2026-12-12 |
| 完成日期 | 2026-12-12 |
| 目标 | 把“宠物 = 轻量命令入口（只负责唤起/收令/回执/展开，不承载信息面板）”的交互、消息协议、权限分级、数据接口与失败场景沉淀为可评审设计稿；本任务不写实现代码、不改宠物/DSH |
| 验收标准 | 1) 设计稿落在 `agent-workflow/docs/pet-global-manager-design-2026-12-06.md`；2) 覆盖宠物轻入口（唤起/收令/回执/展开）与独立 Manager 面板的交互、意图分类、派发确认、会话检索、权限与信任分级、数据来源、失败与歧义处理；3) 明确 v0/v1/v2 边界与“不实现项”；4) 用户评审通过后归档；5) `./agent-workflow/check_workflow.sh` 通过 |

### 下一步

设计稿 v0.1 已落 `agent-workflow/docs/pet-global-manager-design-2026-12-06.md`；请用户先评审 13.2 的 7 个问题（至少 1–3），评审通过后再出静态 UI mock；评审前不进入实现、不写代码。

### 交付物

- 设计稿：`agent-workflow/docs/pet-global-manager-design-2026-12-06.md`（v0.1）
- 内容：现状基线（现有宠物代码几何）、宠物轻入口四动作、独立 Manager 面板、消息协议、路由/数据/权限、v0/v1/v2、验收、风险与待拍板问题。
- 状态：待用户评审；未评审不实现。

### 说明

- 本任务是设计文档任务，不是实现任务；不新增 UI 代码、不改 `dsh-alk-pet`、不建派发器。
- 用户 2026-12-06 明确：宠物只是简易入口，不承担项目/任务/简报等信息；信息由 Manager 服务与独立面板承载。
- 与 DOCS-007 区分：DOCS-007 是技能体系/工作流问题梳理；DOCS-008 是宠物全局 Manager 的产品/交互设计。
- 建任务原因：用户指出“让整理文档却没有创建文档任务”；本任务用于修正该流程缺口，并给设计稿一个明确 Owner、验收与状态。

### 结论

取消归档（转交）：用户 2026-12-12 要求把本设计任务交回宠物项目自行处理，本仓库不再承担。已按跨项目派发流程移交 codex-pet-for-dsh：
- 票据：`.dispatch/tasks/codex-pet-for-dsh-DOCS-008-pet-manager-design.md`
- 目标会话：`session-e5e22521-41eb-4c20-bc8b-bac097805db9`（[awf] [agent-workflow-kit] [DOCS-008 宠物作为全局 Manager 轻量命令入口的设计稿移交。]）
- 设计稿：`agent-workflow/docs/pet-global-manager-design-2026-12-06.md`（保留原样，供目标复制/引用）

后续评审与修订由目标项目在其账本跟进；本仓库不再继续该设计任务，也不写实现、不改宠物项目。

### Execution Log
- 2026-12-06 15:49 · claim · @擅长 agent 工作流框架：脚手架生成、awf 工具链、校验/发版 · 认领：宠物全局 Manager 设计稿入账；先设计不实现
- 2026-12-06 15:50 · fix · @擅长 agent 工作流框架：脚手架生成、awf 工具链、校验/发版 · 按用户澄清收窄范围：宠物仅轻量命令入口，不承载信息面板
- 2026-12-06 15:53 · implement · @擅长 agent 工作流框架：脚手架生成、awf 工具链、校验/发版 · 设计稿 v0.1 落盘：现有宠物代码几何、轻入口四动作、独立 Manager 面板、消息协议、v0/v1/v2、验收与 7 个待拍板问题；待用户评审
- 2026-12-12 14:28 · cancel · @擅长 agent 工作流框架：脚手架生成、awf 工具链、校验/发版 · 取消归档（转交）：按用户要求移交 codex-pet-for-dsh（会话 session-e5e22521-41eb-4c20-bc8b-bac097805db9，票据 .dispatch/tasks/codex-pet-for-dsh-DOCS-008-pet-manager-design.md），本仓库不再处理该设计任务
