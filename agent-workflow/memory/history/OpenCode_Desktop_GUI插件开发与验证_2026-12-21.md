# OpenCode Desktop GUI 插件开发与验证（DEV-249，2026-12-21）

## 结论

`agent-workflow-kit` 新增 `opencode-awf-dashboard`，作为 OpenCode V2 Desktop 的 GUI 插件（`plugin.toml`，contract 1.22）提供只读工作流看板。与 `dsh-awf-dashboard` / `codex-awf-dashboard` 共用同一账本解析契约，但只读取、不写账本（写操作仍由对话里的 agent 执行）。

## 关键设计

- **包结构**：`package.json` 的 `exports["./gui-experimental"] = "./gui/plugin.toml"`；`gui/` 下放 `plugin.toml + init.js + view.js + ledger.js + workspace.js`，加载器自动打包这 5 个文件。
- **入口**：OpenCode Desktop 的 `.js` GUI 插件用 CommonJS（`require("@opencode/plugin")` / `require("@opencode/ui")` / `require("./x.js")` / `module.exports = plugin.defineWindow(...)`），不需要构建步骤；`.ts/.tsx` 才用 ESM。
- **读文件**：GUI 插件运行在沙箱 VM，不能使用 `node:fs`；只能调用宿主 `ctx.GetService("Workspace")` 的 `StatAsync` / `ListDirAsync` / `ReadFileAsync` / `OpenFile`，以及 `FileChanged.Connect`。插件不申请任何 capabilities。
- **纯解析**：`gui/ledger.js` 只做「快照 → 账本」的纯变换（与 `bin/awf` 同规则：注释跳过、目录式/旧形态、done 行式+块式合并、最近完成日期倒序+同日 ID 数值倒序、500ms 新鲜度容差）；`gui/workspace.js` 负责把 Workspace API 适配成快照。
- **只读看板**：命令 `awf-dashboard.open`（slash `/awf`）打开面板 `dashboard`；展示项目卡（含骨架版本/新鲜度）、当前任务（含停滞/逾期/验收进度）、待办类型 tabs（开发/调试/文档 + 计数）、最近完成前 8；点击行进入详情（含旧形态 todo/done 摘要回退与「打开源文件」）。
- **刷新**：`FileChanged` 只关心路径含 `agent-workflow` 的事件，200ms 防抖；`onFocus` 与手动刷新按钮也会重载；加载中收到变化用 `entry.dirty` 在加载完成后补跑一次；详情打开期间重载成功后同步重读详情原文。

## 可复用验证手段

1. **真实加载器验证（不修改全局配置）**：在临时项目 `/tmp/awf-proj/.opencode/opencode.json` 写 `{"plugins":["/绝对路径/opencode-awf-dashboard"]}`，然后查运行中的 OpenCode 2.6.6 服务：
   - `opencode api get '/api/plugin?location[directory]=/tmp/awf-proj'` → 确认 `features.gui=true`、`state.status=active`；
   - `opencode api get '/api/plugin/gui?id=opencode-awf-dashboard&include=files&location[directory]=/tmp/awf-proj'` → 返回 `manifest`、`revision`、`files` 全量内容与 `filesError=null`。
   - 本机也可软链到 `~/.config/opencode/plugins/` 做全局发现。
2. **契约类型检查**：用 `@opencode/plugin@2.6.6` 的 `gui-experimental/opencode.d.ts` + `tsconfig.json`，临时 tsconfig（`allowJs/checkJs`，`strict:false`）跑 `tsc --noEmit`，能抓住无效的 `ui.*` props（例如 `UiIconButtonProps` 没有 `loading`，`loading` 只在 `UiButtonProps`）。
3. **宿主桩单测**：Node 测试里用 `Module._load` 拦截 `@opencode/plugin` 与 `@opencode/ui`，用普通对象模拟 `ui.*` 节点树；伪造 `ctx`（`CreateSignal`/`AddPanel`/`AddCommand`/`GetService`）、`Workspace` 与全局 `task`，覆盖注册、渲染、tabs 切换、点击详情/返回、FileChanged、刷新、未初始化引导、错误横幅、旧形态降级与缓存。

## 踩坑记录

- 旧形态 `todo.md` 是表格行、没有 `## [ID]` 任务块：详情读取不能只给 done 做摘要回退，todo 也要（`rowSummaryMarkdown`），且 `todoRow` 要透传 `desc/date/prio/fileName`。
- `onFocus` 会先于 `render` 触发；如果只在 `render` 里「目录变化时清空详情」，`onFocus` 先把 `currentDir` 改成新目录后 `render` 不再触发清理，切回旧项目会重现旧详情。统一走 `switchDirectory()`。
- 读取失败与未初始化必须分开：用 `StatAsync(project.yaml)` 探测存在性；权限/服务异常上抛显示错误横幅 + 重试，不能把 `ListDirAsync` 的捕获异常一律当作 `[]`（误显示初始化引导）。
- 详情原文不受文件文本缓存控制（直接 `readTaskDetail` 读取），否则 FileChanged 刷新账本后详情会停留在缓存快照。
- 目录式任务 ID 以块内 `## [ID]` 为准，但磁盘文件名可能不同；详情引用带 `fileName` 优先（校验文件名白名单防穿越）。
- GUI 插件 `ui.*` 节点不接受无效 props 时可能静默忽略或报错，升级 OpenCode 后要用新 d.ts 重跑类型检查。

## 已知非阻塞项 / 后续

- 单任务文件 `ReadFileAsync` 失败目前被静默过滤（该任务从看板消失，不显示整页错误）；项目/目录级错误已显示横幅。
- 远端/wasm 宿主的 `modified/size` 可能为 0，此时文件缓存自动禁用（正确性优先，性能下降）。
- 真实 Desktop 窗口的视觉验收（布局、`ui.markdown`、打开源文件标签页）仍需人工打开 `/awf` 确认。
