## [AGENTS-001] 修正「工作流不上传 = 不启用」的误导表述（派发单 KIT-AGENTS-001）

| 字段 | 内容 |
|------|------|
| 优先级 | P1 |
| 状态 | done |
| Owner | lead |
| 协作模式 | 单会话 |
| 来源任务 | 跨项目派发 KIT-AGENTS-001（派发方会话 session-e61e210b-bb8d-42c8-a611-c5c61f31a1ea）：rokid_system_components 的 AGENTS.md 顶部曾把「工作流不纳入 git」写成「不启用工作流」，导致后续 agent 误判并绕过任务账本；要求 awf 维护方从 kit 源头统一措辞 |
| 修改范围 | `dsh-awf-dashboard/skills/agent-workflow-scaffold/templates/AGENTS.md.tmpl`、`agent-workflow/templates/AGENTS.md.tmpl`、`templates/README.md`、`agent-workflow/README.md`、`dsh-awf-dashboard/skills/agent-workflow-scaffold/SKILL.md`、`bin/awf` 的 `--gitignore` / `awf gitignore` 文案、kit 根 `README.md`；明确不改 rokid_system_components |
| 依赖 | 无 |
| 路由 | full |
| 最近更新 | 2026-12-11 |
| 完成日期 | 2026-12-11 |
| 目标 | kit 仓库存在统一、明确的规范表述：工作流「本机保留、不入 git、不上传，但照常启用」；落地到 AGENTS 模板、规范正文与初始化文案，避免后续 agent 误判为工作流未启用 |
| 验收标准 | 1) AGENTS 模板与规范文档出现明确的「入库 ≠ 启用」文案；2) `awf init --gitignore` / `awf gitignore` 的 CLI 提示同步；3) `bash -n` 语法校验通过；4) `./agent-workflow/check_workflow.sh` 通过；5) 只允许本地 commit、禁止 push，`git status --short` 无本任务遗留 |

### 下一步

已归档结案：本地 commit 完成后回执派发方，等待派发方核验。

### 说明

- 本任务只改 kit 仓库的模板/文档/文案，不修改任何目标项目的 `AGENTS.md`（包括 rokid_system_components）。
- 不做全局 push，不做框架版本 bump（沿用 kit 既有做法：模板/文档措辞修订不触发存量项目强制升级）。
- 并发约定：账本登记与 commit 使用票据任务编号 `AGENTS-001`。

### Verification
- 2026-12-11 17:53 · PASS · exit=0 · 命令：bash -n dsh-awf-dashboard/skills/agent-workflow-scaffold/bin/awf && bash -n install.sh && bash -n test/smoke.sh && bash -n test/upgrade.sh && python3 -m py_compile dsh-awf-dashboard/skills/cross-project-dispatch/scripts/awf-dispatch && bash test/smoke.sh
  - 摘要：ok D-216-t1 旧 todo 迁移生成的骨架含 Execution Log 节 通过 257 项，失败 0 项

### 结论

- kit 统一表述已落地：工作流「本机保留、不入 git、不上传，但照常启用」，并明确「据此绕过任务账本属于流程违规」。
- 落点：AGENTS 模板（生成器 + 模板树各一份）、`templates/README.md`、`agent-workflow/README.md`、根 `README.md`、`agent-workflow-scaffold/SKILL.md` 第 4 步、`bin/awf` 的 usage / `--gitignore` / `gitignore` 提示、kit 自身 `AGENTS.md`（`awf bootstrap` 刷新）。
- 边界：不修改 rokid_system_components 任何文件；只本地 commit、未 push；不 bump FRAMEWORK_VERSION（措辞修订，存量项目下次 `awf bootstrap` 即获得新说明）。
- 验证：`awf verify` PASS（compile + smoke 257 项，exit=0）；`check_workflow.sh` 全部通过；临时项目 `awf init --gitignore` 渲染实测含新文案。

### Execution Log
- 2026-12-11 17:52 · log · @擅长 agent 工作流框架：脚手架生成、awf 工具链、校验/发版 · 实现完成：AGENTS 模板(onboard/kit 两份)顶部加「工作流照常启用、入库不影响启用」说明；templates/README.md 与 agent-workflow/README.md 新增「入库策略（本机私有 ≠ 不启用）」节；根 README 加「忽略 ≠ 不启用」段；SKILL.md 与 bin/awf（usage/init/gitignore 提示）同步措辞。待执行 awf verify 与归档。
- 2026-12-11 17:53 · PASS · exit=0 · 命令：bash -n dsh-awf-dashboard/skills/agent-workflow-scaffold/bin/awf && bash -n install.sh && bash -n test/smoke.sh && bash -n test/upgrade.sh && python3 -m py_compile dsh-awf-dashboard/skills/cross-project-dispatch/scripts/awf-dispatch && bash test/smoke.sh
  - 摘要：ok D-216-t1 旧 todo 迁移生成的骨架含 Execution Log 节 通过 257 项，失败 0 项
- 2026-12-11 17:53 · verify · @擅长 agent 工作流框架：脚手架生成、awf 工具链、校验/发版 · 校验 PASS（exit=0）：bash -n dsh-awf-dashboard/skills/agent-workflow-scaffold/bin/awf && bash -n install.sh && bash -n test/smoke.sh && bash -n test/upgrade.sh && python3 -m py_compile dsh-awf-dashboard/skills/cross-project-dispatch/scripts/awf-dispatch && bash test/smoke.sh
- 2026-12-11 17:53 · log · @擅长 agent 工作流框架：脚手架生成、awf 工具链、校验/发版 · 归档结案：状态 done，完成日期 2026-12-11；awf verify PASS（compile+smoke 257 项）与 check_workflow.sh 均通过。
