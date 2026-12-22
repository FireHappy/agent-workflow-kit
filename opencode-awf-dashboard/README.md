# opencode-awf-dashboard

OpenCode Desktop GUI 插件：在会话右侧区域提供只读的 **Agent Workflow** 看板，读取当前会话工作区的 `agent-workflow` 账本。

与 `dsh-awf-dashboard`、`codex-awf-dashboard` 使用同一份账本契约（`bin/awf` 的解析规则）：

- 当前任务：ID / 类型 / 优先级 / 状态 / Owner / 最近更新 / 停滞(≥3天)与逾期(≥7天)徽章 / 验收进度
- 待办：开发 / 调试 / 文档三态切换与数量徽章，行内展示 ID / 优先级 / 描述 / 登记日期 / 验收进度
- 最近完成：全局按完成日期倒序（同日按任务 ID 数值倒序）前 5 条
- 项目卡：项目名、插件版本（`vX.Y.Z`，与 `plugin.toml` 一致）、定位、路径、`status.md` 新鲜度（status.md mtime ≥ 各账本文件 mtime，500ms 容差）
- 任务/归档详情：点击任意行在看板内查看任务 Markdown 原文（旧形态 `todo.md` 表格行、缺详细块的归档退回摘要行），也可「打开源文件」在标签页打开；详情打开期间账本重载会同步刷新详情内容
- 未初始化项目：显示引导卡（提示让 agent 运行 `awf init`），可重新检查；读取失败（权限/服务错误）显示错误横幅 + 重试，不伪装成未初始化
- 自动刷新：监听 `Workspace.FileChanged`（防抖 200ms，加载中收到变化会在加载完成后补跑一次）+ 面板获得焦点时刷新 + 项目卡右上角刷新按钮；按 `mtime:size` 缓存文件文本（LRU 上限 2048），未变化的文件不重复读取

写操作（认领任务、归档、编辑任务字段）不在看板内执行，仍由对话中的 agent 按工作流技能完成，与 `dsh-awf-dashboard` 1.9.x 只读看板保持同一原则：**账本是唯一事实源，程序只读渲染，写操作收敛到 agent**。

## 安装

`opencode-awf-dashboard` 是 OpenCode V2 的 GUI 插件包（`plugin.toml`，contract `1.22`，通过 `package.json` 的 `./gui-experimental` 导出）。`plugin.toml` 的 schema 随宿主包 `@opencode/plugin` 提供（`node_modules/@opencode/plugin/gui-experimental/plugin.schema.json`），本仓库不内嵌 `node_modules`；需要在编辑器里校验时本地安装 `@opencode/plugin@2.x` 即可。

### 方式一：写进全局配置（推荐）

在 `~/.config/opencode/opencode.json(c)` 的 `plugins` 里加入本目录（绝对路径或相对配置文件的路径）：

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["/绝对路径/agent-workflow-kit/opencode-awf-dashboard"]
}
```

保存后 OpenCode 会热加载配置；若未出现，可在 **Settings → Extensions → Plugins** 点 **Reload** 或重启 OpenCode Desktop。首次加载第三方插件时应用会列出它请求的能力（本插件不请求任何特权能力）。

### 方式二：放进全局插件目录

```sh
ln -s /绝对路径/agent-workflow-kit/opencode-awf-dashboard ~/.config/opencode/plugins/opencode-awf-dashboard
```

OpenCode Desktop 会自动发现 `~/.config/opencode/plugins/` 下的本地插件目录。

> 注意：插件 id 取包名 `opencode-awf-dashboard`（与目录名一致），`plugin.toml` 里的 `id = "awf-dashboard"` 用于命令前缀/面板标识。

## 使用

- 在会话里输入 `/awf`，或在命令面板执行 **打开 Agent Workflow 看板**（命令 id `awf-dashboard.open`），即可在会话右侧区域打开 **Agent Workflow** 面板。
- 面板自动跟随当前会话的 `props.directory`（工作区目录），换会话即读取对应项目的账本。
- 点击「当前任务 / 待办 / 最近完成」中的任意一行进入任务详情；详情页「返回」回到看板，「打开源文件」在会话标签页打开对应 `.md`。
- 滚动布局对齐 DSH 看板：当前任务列表限高 320、待办列表限高 280，各自区域内独立滚动（不额外加右内边距，未出现滚动条时 item 保持整宽；滚动条出现时两个列表同宽对齐），主面板保留兜底滚动；源码/详情单独滚动。
- 账本由对话里的 agent 更新（`awf log` / `awf status` / 归档移动等），文件变化后看板自动刷新；也可点项目卡右上角刷新按钮。

## 目录

```text
opencode-awf-dashboard/
├── gui/
│   ├── plugin.toml     # Desktop GUI 插件清单（contract 1.22，entry=init.js）
│   ├── init.js         # window half：注册命令与面板、加载状态、FileChanged 刷新
│   ├── view.js         # 纯函数：状态 → ui.* 节点树（当前任务/待办/最近完成/详情）
│   ├── ledger.js       # 纯 JS 账本解析器（与 bin/awf / codex / dsh 同契约）
│   └── workspace.js    # Workspace 服务适配层：异步列举/读取 → 账本快照
├── test/
│   ├── ledger.test.js  # 解析/排序/新鲜度/派生字段单测
│   ├── workspace.test.js # 目录式与旧形态快照、任务详情读取单测
│   └── plugin.test.js  # 模拟宿主加载 init.js：命令/面板注册、渲染、刷新、详情
└── README.md
```

## 开发与测试

```sh
cd opencode-awf-dashboard
npm test        # node --test test/*.test.js（纯 Node，无需 OpenCode 运行时）
```

设计约束：

- GUI 插件运行在 OpenCode Desktop 的沙箱 VM 中，不能使用 `node:fs` / `child_process`；所有文件读取都通过宿主 `Workspace` 服务（`ListDirAsync` / `ReadFileAsync`），不申请 `workspace-write`、`process` 等能力。
- `gui/init.js` 是 CommonJS 入口，`require("@opencode/plugin")` 与 `require("@opencode/ui")` 由宿主在运行时解析；单测通过替换模块加载桩模拟宿主。
- 账本解析规则以 `agent-workflow-kit` 的 `dsh-awf-dashboard/skills/agent-workflow-scaffold/bin/awf` 为准；修改解析规则时同步更新本插件与 `codex-awf-dashboard`。
