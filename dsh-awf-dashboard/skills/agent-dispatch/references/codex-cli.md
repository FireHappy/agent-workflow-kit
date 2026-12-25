# Codex CLI 派发参考

# Codex CLI 派发（本机非交互）

**结论先行**：本机 Codex CLI 可以非交互跑任务，支持**指定模型**和**传图**；但**不能**让它在 `codex exec` 里自己操作 GUI（computer use 在无头模式下 MCP 授权为 Unsupported）。

## 触发即派（默认策略）

命中以下任一，**直接派，不二次确认**：

- 「派给 Codex」「让 Codex 做/看/复核」「交给 Codex」
- 贴图 + 「里面写了什么 / 这个界面是什么状态 / 帮我看下截图」
- 「给我一个第二意见 / 换个模型再看看 / 交叉验证」
- 需要独立跑一遍代码审查、批量读文件做归纳（不想占用本会话上下文）
- 归属声明也算派发信号：「这些任务/以上任务都是给 Codex 的」「归 Codex」「Codex 接着做」→ 视为要你去派发，从对话上下文提取任务清单直接派；清单不完整时先把已识别的任务列出来请老板补，不许默认「与我无关、我不插手」
- **读图 / 识图任务直接派 Codex**（本会话模型无视觉，别用 OCR 硬顶）：「图里是什么 / 这个界面什么状态 / 分析截图 / 看这张图 / 帮我改图 / 生成图片 / 对比两张图」→ **识图默认按「日常任务」处理：`gpt-6-luna`（`-i` + high）**。不要因为「这是识图」就自动升 sol——识图本身不算复杂任务；只有识图任务**本身复杂**（多图对比/复杂界面分析/多步图片修改）才升 `gpt-6.2-sol`；astra 仅老板指定。视觉理解、UI 判断交给 Codex

只有越界才停：写到非工作区目录、`danger-full-access`、prompt 含密钥/凭据、单次预计超 30 分钟。

## 不适用（直接说明，别硬派）

| 场景 | 原因 |
|---|---|
| 让 Codex 自己点鼠标/键盘操作 UI | `cua_repl` / `node_repl` 在 exec 下 Auth=Unsupported，需要 ChatGPT 桌面 App 宿主 |
| 需要人工审批的破坏性动作 | 本侧 approval 被禁用，请求即被拒；`--dangerously-bypass-*` 不允许用 |
| 网页 UI 操作 | 走 DSH 自己的 `dsh_browser_*`，更稳 |
| 需要独占本机资源的构建/装机 | 走项目本地打包技能，不要借 Codex |

替代方案：DSH 截图 → `codex-run -i` 让它给判断/坐标 → DSH 侧用 osascript/AX 执行点击。

## 用法

```bash
# 文本任务（prompt 走 stdin，避免 -i 吃掉 prompt、避免 argv 超长）
printf '%s' "$PROMPT" | codex-run -C /path/to/repo --write

# 识图（默认 gpt-6-luna；prompt 走参数时注意 -i 放在最后）
codex-run -C /path/to/repo -i /tmp/shot.png "这张图里是什么界面？有哪些可点元素？给出坐标建议"

# 复杂识图（界面理解/多元素判断）才升 gpt-6.2-sol
codex-run -C /path/to/repo -m gpt-6.2-sol -e high -i /tmp/shot.png "这个界面有哪些交互状态？给出操作建议"

# 图片分析/修改（默认 luna 先分析；复杂再升 sol）
codex-run -i /tmp/before.png "分析这张图的布局问题，给出修改方案；能出图的话生成修改后的版本"

# 只读分析 / 二意见（默认 read-only）
codex-run -C /path/to/repo "独立复核这个 diff，列出你不同意的地方"

# 续跑上一次
codex-run --last "继续，把刚才第 2 点展开"
```

脚本位置：`<skill-dir>/scripts/codex-run`（`<skill-dir>` = `/Users/chenlin/.agents/skills/agent-dispatch`）。脚本自动找二进制，**不需要把 codex 加进 PATH**。

## 模型与成本

本机 provider（`~/.codex/config.toml`，custom / Rokid `aisub.rokid-inc.com/v1`，wire_api=responses）经 `/v1/models` 实测可用：

| 模型 | 用途建议 |
|---|---|
| `gpt-6-luna` | **默认**，日常任务（老板口语 `gpt-6.0-luna`，网关实名 `gpt-6-luna`） |
| `gpt-6.2-sol` | **复杂识图**、复核、**复杂任务**（老板点名「复杂」时必用） |
| `gpt-6.2-astra` | **默认禁用**：极贵，仅老板明确指定或 sol 也搞不定的极复杂场景才用（见成本刹车） |
| `gpt-6.1-sol` / `gpt-6.1-terra`、`gpt-6-sol` / `gpt-6-luna` / `gpt-6-astra` | 备选/对比 |
| `gpt-5.6-sol` / `gpt-5.6-terra` | 备选 |
| `deepseek-v4-flash` | 实测可跑（2026-12-06 探针 DS-OK）；与 DSH 本会话同款模型 |
| `deepseek-flash` / `codex-auto-review` | 网关有名单，未实测能否跑 codex 会话（待确认） |

### 智能派发（先问 DSH 能不能自己干，再按复杂度选模型类型）

**第 0 问：DSH 自己能不能干？能就自己做，不派（零额外额度）。**
- 能：读文件、改代码、跑命令、写文档、浏览器操作、mac-ocr 转写文字
- 干不了才派：看图/视觉理解（本会话无视觉）、要独立第二意见、批量独立调研、需要隔离工作区

**第 1 步：DSH 侧先做复杂度分析**（30 秒，结论给老板看一行）：
- 涉及几个文件/模块？单文件需求明确 → 简单；跨模块/改多处 → 复杂
- 要不要多步推理、架构判断、真·视觉判断？要 → 复杂
- 历史上失败/返工过吗（查任务账本、awf log、对话记录）？有 → 升一档

**第 2 步：按复杂度选 GPT 模型类型**（推理等级一律 `high`，复杂度只决定模型，不决定 effort）：

| 复杂度 | 模型 | 典型任务 |
|---|---|---|
| 简单/常规 | `gpt-6-luna` | 单文件小改、普通查询、一般分析 |
| 复杂 | `gpt-6.2-sol` | 跨文件改动、多步推理、复核、老板点名「复杂/难/重要/仔细」 |
| 疑难 | `gpt-6.2-sol` | 多次未完成、反复失败、高风险决策（astra 仅老板指定） |
| 识图（日常） | 默认 `gpt-6-luna` | 普通看图/截图转写/简单判断；复杂识图（界面理解/多元素/图片修改）才升 `gpt-6.2-sol`；astra 仅老板指定 |

**自适应升级（任务多次没完成就换更强的模型）**：
- 判定失败（exit≠0、验证命令失败、输出不完整/敷衍）→ 升模型类型重试（luna → sol）
- 同模型连续 2 次未完成 → 必须升级并换模型，不许原地重试
- **`gpt-6.2-astra` 默认禁用**：只有老板明确点名，或 sol 也搞不定且老板同意后才用；不要在升级链里默认选它
- 到 sol 仍失败 → 停下报告老板，不无限重试烧额度；跨到 astra 必须先报批
- 回执注明：**起始模型 / 升级了几次 / 最终模型**；反向也允许（sol 派出去发现简单，下次同类用 luna）

**成本刹车**：批量小活先用 luna；升级前预估重试 >2 次先报老板；探针例外用 low，别拿大任务试错：

- **`gpt-6.2-astra` 专规（老板 2026-12-06 定）**：非常消耗 token/额度 → 默认禁用，不得在常规派发、识图、复核、升级链里自动选；仅当老板明确说"用 astra"或极复杂任务且老板点头时才用。派发回执里注明是否老板指定。

```bash
printf 'Reply with exactly: PING' | codex-run -m <model> -e low -t 120   # 探针例外，用 low 省时
```

- 生效优先级：命令行 `-m` > `-p <profile>`（`~/.codex/<name>.config.toml`）> `~/.codex/config.toml` 的 `model` > 内置默认。`~/.codex/config.toml` 当前仍写 `gpt-5.6-luna`（未动，避免影响 Codex 桌面端）；`codex-run` 默认参数已改 `gpt-6-luna` + `high`，派发一律以脚本默认覆盖。
- `-m` 生效已在输出头 `model: <x>` 验证过；`~/.codex/models_cache.json` 为空，CLI 不会自行拉列表，名单只能问 provider `/v1/models`。
- 推理等级（`-c model_reasoning_effort`）：**一律 `high`**（老板定）；复杂度只决定模型类型，不决定 effort。脚本默认已是 high。
- 成本现实：high 档下单次简单问答也在 **1–2 万 tokens** 量级（实测 17.5k），复杂任务更高；只派值得的活。
- 图片修改边界：exec 下能读图/分析/给方案；**直接生成新图片文件未实测**（image_generation 工具存在，但 exec 渠道是否可用待确认）。验证前别承诺「改好图给你」，先按「分析+方案」交付。
- 模型不存在时网关报 `503 ... No available channel for model X`，不是网络故障。

## 命令底层（脚本不适用时手敲）

```bash
CODEX="/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex"
# 只读
printf '%s' "$PROMPT" | "$CODEX" exec -C "$REPO" --skip-git-repo-check \
  --sandbox read-only --ephemeral -m gpt-6-luna \
  -c 'model_reasoning_effort="high"' -o /tmp/last.md -
# 带图：-i 放最后
printf '%s' "$PROMPT" | "$CODEX" exec ... -o /tmp/last.md -i /tmp/a.png
```

- `-o <file>`：把**最后一条 agent 消息**写文件，比解析 stdout 干净。
- `--json`：事件流（进度/工具调用），需要观测执行过程时加。
- `--ephemeral`：不落 session（默认开，省磁盘）；要续跑就**去掉**它再用 `codex exec resume <id>` 或 `--last`。
- 已知坑：`-i` 是 `-i <FILE>...` 贪婪参数，**放在 prompt 后面**会把 prompt 当文件名吃掉；prompt 一律走 stdin。
- 已知无害告警：`disable_response_storage is ignored`。

## 回执与核验（硬规则）

派发完成后，向用户报五项：**状态 / 产出 / 证据 / 成本 / 核验结论**。

- Codex 说"改好了/测过了"**不算证据**；要自己看 `git diff`、跑测试、读产出文件。
- 写文件的任务，先 `git status` 确认改动范围，再决定是否接受。
- 结果与预期不符时，保留原始日志（脚本会打印日志路径），别只转述。
- 不做「派出去就不管」：长任务开后台 job，别阻塞对话。

## 失败处理

| 现象 | 处理 |
|---|---|
| `503 No available channel` | 模型名不存在或网关无渠道 → 换表内模型，别重试同一个 |
| `approval ... denied` / 卡住 | 请求审批被拒（本侧禁用）→ 降低动作破坏性（改 read-only），不要绕过 |
| 超时 | 脚本默认 600s，可 `-t` 调；超时任务改后台并拆小 |
| `Reading prompt from stdin... No prompt provided` | prompt 被 `-i` 吃掉了 → prompt 走 stdin，`-i` 放最后 |
| 输出夹杂工具调用噪音 | 加 `-o` 取最后消息；或加 `--json` 自行解析 |

## 安全

- prompt 会发往 `aisub.rokid-inc.com`，**禁止**粘贴密钥、token、客户隐私数据。
- 默认 `read-only`；写仓库必须显式 `--write`，且工作目录要在预期仓库内——写任务时 `-C` 指向任务 worktree（`<repo>.worktrees/<任务ID>`），见 `agent-dispatch/SKILL.md`「五、一任务一 worktree」。
- 绝不使用 `--dangerously-bypass-approvals-and-sandbox`。

## 记录

每次派发记一行到当前任务账本或会话记录：`通道=codex-cli`、模型、耗时、tokens、结果、是否核验通过。派发路由与验收统一遵循 `agent-dispatch/SKILL.md`。
