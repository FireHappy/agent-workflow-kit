# 全局状态摘要

<!-- awf:status:begin -->
> 本区块由 `~/.agents/skills/agent-workflow-scaffold/bin/awf status` 生成，请勿手改。
> 数据来源：`tasks/<type>/<ID>.md`（单任务文件；todo/current/done README 为检索视图）。

## 当前进行中

| 工作流 | 任务ID | 优先级 | 状态 | Owner | 任务 |
|--------|--------|--------|------|-------|------|
| dev | DEV-265 | P1 | review | lead | 复核者由实现 Worker 自选独立子 agent（Manager 只验收）· 技能/模板/契约固化 + 复核记录写复核者与 baseline |
| docs | DOCS-007 | P1 | active | lead | 技能体系与工作流问题梳理（讨论稿 v0.2） |

## 等人拍板

| 工作流 | 任务ID | 优先级 | 状态 | Owner | 任务 |
|--------|--------|--------|------|-------|------|
| dev | DEV-265 | P1 | review | lead | 复核者由实现 Worker 自选独立子 agent（Manager 只验收）· 技能/模板/契约固化 + 复核记录写复核者与 baseline |

## 待处理

（无）

## 最近完成

| 工作流 | 任务ID | 优先级 | 描述 | 完成日期 |
|--------|--------|--------|------|----------|
| dev | DEV-255 | P1 | 跨客户端派发规则统一收口（DEV-005：任意客户端、任意方向） | 2026-12-26 |
| dev | DEV-257 | P1 | worktree 规范更正：验证 + 独立复核 PASS 后自动合入主分支 | 2026-12-26 |
| dev | DEV-258 | P1 | 跨客户端 [awf] 会话池 / 上限 5 / 上下文健康（OpenCode · Codex · Claude Code） | 2026-12-26 |
| dev | DEV-259 | P1 | 池上限 5 口径澄清：per (client, project) 独立计数 + 断言测试 | 2026-12-26 |
| dev | DEV-260 | P1 | Claude Code 作为 awf-peer 会话客户端与 [awf] 池适配（agent-manager DEV-010） | 2026-12-26 |
| dev | DEV-261 | P1 | awf-peer 长任务 timeout 后完成回传丢失（agent-manager DEV-011） | 2026-12-26 |
| dev | DEV-262 | P1 | 并行 worktree 下任务号原子分配 + 重号校验门禁 | 2026-12-26 |
| dev | DEV-263 | P1 | Worker 角色属性框架（Manager / Worker / Trigger Worker） | 2026-12-26 |

*最后更新：2026-12-26 06:59*
<!-- awf:status:end -->
