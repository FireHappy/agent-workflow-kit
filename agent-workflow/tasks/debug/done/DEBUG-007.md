## [DEBUG-007] DSH 升级 0.3.0-rc.1 后工作流看板整包被拒/显示异常

| 字段 | 内容 |
|------|------|
| 优先级 | P0 |
| 状态 | done |
| Owner | lead |
| 协作模式 | single |
| 路由 | light |
| 来源 | 用户报「升级后我们工作流的插件显示异常了」（2026-12-13），随后要求重装插件 |
| 修改范围 | `dsh-awf-dashboard/package.json`（engines.dsh / peerDependencies 放宽到 0.3）、`dsh-awf-dashboard/lib/index.js`（移除已删除的 `ctx.connection.requestRejection` 围栏）、`dsh-awf-dashboard/lib/client.js`（图标改内联 SVG）、`dsh-awf-dashboard/test/client-chunk.test.js`、`dsh-awf-dashboard/README.md`、仓库 `CHANGELOG.md` |
| 依赖 | 宿主 DSH 0.3.0-rc.1；服务端代码需重载（plugin_manager 禁用/启用即热应用） |
| 最近更新 | 2026-12-13 |
| 完成日期 | 2026-12-13 |

### 现象
DSH 从 0.2.x 升级到 0.3.0-rc.1 后，右侧边栏「Agent Workflow」看板不显示/显示异常；`plugin_manager list_bundles` 中 `dsh-awf-dashboard` 标记 `error.code=incompatible-version`（requirements: `@deepseek-ai/dsh-client-locale`/`-ui-slots` 声明为 `^0.2.1-rc.1`）。

### 假设与验证

假设 1：整包被宿主按 peer 版本判为不兼容而跳过（不是渲染 bug）。
证据：list_bundles 的 awf 条目带 `incompatible-version`，列出两条 ^0.2.1-rc.1 要求；运行时不兼容报告只列这两条。
结果：**成立**。

假设 2：放宽版本后仍存在 0.3 变更面（服务端 API 被删）。
证据：放宽 peer + engines 后插件加载，`/awf/projects` 返回 500 `ctx.connection.requestRejection is not a function`；升级指南 v0.2.2-rc.2/connection-page-peer 明确该 API 已移除，WebServer 路由默认 `auth: 'required'`，改用准入 Peer。
结果：**成立（changed surface）**。

假设 3：客户端槽位/注册契约变化导致渲染异常。
证据：0.3 仍保留 `sidebar.right.pane.tab`、`sidebar.right.pane.tab.title`、`conversation.session.header.utilities` 与 `sidebarRightTabs` 服务；内置插件的 register 形状与本插件一致；页面 bundle 含本插件 chunk。
结果：**不成立（无需改客户端）**。

### 修复方案
- `package.json`：加 `engines.dsh: ">=0.2.1-rc.1 <0.4.0-0"`；把两个 DSH 客户端 peer 放宽到同一区间；版本 1.9.5。
- `lib/index.js`：`fence` 改为宿主默认准入（`auth: 'required'`），不再调用已移除的 `requestRejection`。
- 重装：profile 内 `pnpm add file:.../dsh-awf-dashboard`（1.9.5），再用 plugin_manager 禁用/启用 bundle 热应用。

### 验收标准
- [x] 重装后 profile 副本版本 1.9.5；plugin_manager 启用成功
- [x] `/awf/projects` `/awf/ledger` `/awf/archive` `/awf/source` 全部 200
- [x] 插件单测 63/63；`node --check` 通过
- [x] 右侧栏「新标签页」菜单出现 Agent Workflow 卡片（截图 OCR 确认）
- [x] 图标：0.3 图标符号改名（`dsw-icon-checklist-outline-regular` → `checklist-outline`）导致 `<use>` 空白；改内联 `AwfIcon`，单测 64/64
- [x] 插件页图标/元数据：新增 `icon.svg` + `locale/{en,zh}.json`，清单声明 icon 与导出；sync-profile 同步（1.9.7）
- [x] 用户确认：页签/图标显示正常（2026-12-13，「改回去了，挺好的」）
- [x] check_workflow、awf status、本地 commit（cce2739 / 8413eed / 7b9e7e7）

### 结论
0.3 升级引发的三处问题均已修复并确认：①peer 声明导致整包被拒（engines.dsh + peer 放宽）；②`requestRejection` 已删除导致路由 500（改宿主默认 auth）；③宿主图标符号改名/换套导致图标空白（内联 AwfIcon + 自带 icon.svg 与 locale 元数据）。用户确认显示正常。

### 下一步
用户打开 Agent Workflow 页签确认看板内容；若仍异常，抓取页签内实际显示与浏览器 console 错误。

### Execution Log
- 2026-12-13 15:41 · log · @擅长 agent 工作流框架：脚手架生成、awf 工具链、校验/发版 · DSH 0.3.0-rc.1 升级兼容修复：engines.dsh + peer 放宽到 <0.4.0-0，移除已删除的 requestRejection（改由 Host 默认 auth required）；profile 重装 1.9.5 + 禁用/启用 bundle 热应用；/awf/* 全部 200、单测 63/63、右栏新标签页菜单出现 Agent Workflow。
- 2026-12-13 15:45 · log · @擅长 agent 工作流框架：脚手架生成、awf 工具链、校验/发版 · 图标空白单独定位：0.3 图标 sprite 改名（checklist-outline-regular → checklist-outline），插件旧 <use> 引用渲染为空；改为内联 AwfIcon（页签 descriptor.icon + 头部按钮共用），单测 64/64，bundle 已含 AwfIcon。
- 2026-12-13 16:00 · log · @擅长 agent 工作流框架：脚手架生成、awf 工具链、校验/发版 · 补充插件显示元数据（1.9.7）：原包无图标/ locale，插件页只能回退默认图形；新增 icon.svg（36 viewBox 勾选清单）+ locale en/zh meta，清单声明 icon 与导出 ./icon、./locale/*.json，sync-profile 同步；单测 64/64。（归档前更新）
- 2026-12-13 16:03 · log · @擅长 agent 工作流框架：脚手架生成、awf 工具链、校验/发版 · 用户确认显示正常（图标/页签），归档；本次共 3 个本地提交：cce2739（0.3 兼容 peer/engines + requestRejection）、8413eed（内联图标 1.9.6）、7b9e7e7（插件页 icon.svg + locale 1.9.7）。均未 push。
