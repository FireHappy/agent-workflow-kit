# Mac 健康检查（只读）与安全缓存维护（DEV-244）

- 日期：2026-12-06
- 任务：`agent-workflow/tasks/dev/done/DEV-244.md`
- 技能：`dsh-awf-dashboard/skills/mac-health-check/`

## 1. 需求

用户希望：

1. 开发一个技能，定期清理 Mac 缓存，让机器长时间运行更流畅；
2. 不要做危险操作，不能因为删错文件导致系统/应用崩溃；
3. 每天上班前 09:30 自动扫描一次，上班后看报告再决定是否清理；
4. 报告里列出占用内存较多的软件，供上班前判断是否关闭。

## 2. 结论先行

- **磁盘不紧张**：926.30 GB，已用 54.8%，可用 418.96 GB。清缓存对“空间”帮助有限。
- **内存/swap 压力偏高**：16 GB 物理内存，系统空闲约 44%；swap 已用 9.81 GB / 11.00 GB（89.2%）。这类卡顿优先看内存占用、后台进程和重启，**不是靠清缓存解决**。
- 清缓存可能让 App 首次启动更慢、反复重建缓存；因此本任务只做**健康检查（只读）**，不做自动清理。
- 已落地每日 09:30 只读扫描定时任务；清理必须用户明确确认后另起任务执行。

## 3. 安全设计（四道闸）

### 3.1 只读扫描

`scan.py` 只读元数据、运行固定只读命令（`sysctl`、`ps`、`memory_pressure`）：

- 不 `rm`、不 `mv`、不 `touch`、不改权限；
- 不 `sudo`；
- 不杀进程；
- 单测在临时 HOME 中验证扫描前后文件快照完全一致。

### 3.2 白名单 + 红类硬跳过

只统计显式路径；未知缓存默认黄色，不默认清理。红类永不进入候选：

- `/System`、`/Library`、`/private/var`、`/usr`、`/bin`、`/sbin`、`/etc`、`/var`；
- `~/Library/Application Support`、`~/Library/Containers`、`~/Library/Group Containers`；
- `~/Library/Keychains`、`~/Library/Mail`、`~/Library/Messages`、`~/Library/Photos`；
- `~/Documents`、`~/Desktop`、`~/Downloads`、`~/.ssh`、`~/.dsh`。

### 3.3 分级

- **绿**：开发工具缓存（npm/pip/Homebrew/Gradle/CocoaPods/SwiftPM/Cargo/Maven、Xcode DerivedData、CoreSimulator、30 天前日志）。可考虑隔离清理。
- **黄**：浏览器缓存、普通 App 缓存、废纸篓。必须退出 App 后逐项确认；废纸篓清空不可恢复。
- **红**：系统目录、App 数据、容器、钥匙串、邮件/照片、文档。永久跳过。

### 3.4 清理阶段（Phase 2，未实现）

- 默认 `dry-run`；
- 用户逐类确认后才 `--apply`；
- 用 `mv` 移到 `~/.cache-maintenance/quarantine/<timestamp>/`，不直接 `rm`；
- manifest 记录原路径/大小/时间/原因；提供 `restore`；
- 7 天后才允许手动清空；
- 路径必须 `realpath` 在白名单内，不是软链、不是家目录/根目录；
- App 正在运行则跳过。

## 4. 实现

### 4.1 技能

`dsh-awf-dashboard/skills/mac-health-check/`

- `SKILL.md`：whenToUse、命令、安全边界、报告读法、Phase 2 设计；
- `scripts/scan.py`：只读扫描器，输出 Markdown/JSON；
- `tests/test_scan.py`：4 项单测（分类、软链不跟随、超时标记、只读/红类跳过）。

扫描器能力：

- 磁盘总量/已用/可用；
- 物理内存、系统空闲百分比、swap 用量；
- Top N 内存进程（`ps`，含 PID/内存%/CPU%）；
- 缓存/日志/废纸篓大小、文件数、最近修改、进程是否在跑；
- 总时间预算（默认 45s），单目录超时标“≥”；
- `--top-caches` 控制 Markdown 表格行数（默认 30）。

### 4.2 定时任务

- 标题：`Mac 每日健康检查`
- 时间：每天 09:30 Asia/Shanghai（首次 2026-12-07 09:30+08:00）
- 目标：当前会话
- 内容：运行 `scan.py --format markdown`，发完整报告；禁止删除/移动/杀进程/sudo；失败只报错。
- 任务 ID：`schedule-600f3891-11b0-422a-923c-af327cd5be21`

## 5. 最近一次扫描结果（2026-12-06 13:52，改名后复查）

| 指标 | 数值 |
|---|---|
| 磁盘总量 | 926.30 GB |
| 磁盘可用 | 418.91 GB（已用 54.8%） |
| 物理内存 | 16.00 GB |
| 系统空闲内存 | 35% |
| Swap | 9.53 GB / 11.00 GB（86.6%） |

Top 内存进程（本次快照）：

| PID | 进程 | 内存% | CPU% |
|---|---|---|---|
| 1250 | node | 3.4 | 0.0 |
| 6783 | DeepSeek Harness Helper (Renderer) | 3.3 | 0.3 |
| 1133 | Codex (Aperitif Renderer) | 2.6 | 75.5 |
| 6817 | DeepSeek Harness | 1.9 | 0.5 |
| 60691 | Code Helper (Renderer) | 1.7 | 0.0 |
| 368 | mds_stores | 1.4 | 0.0 |
| 1227 | Codex (Aperitif Renderer) | 1.4 | 3.5 |
| 64808 | Code Helper (Renderer) | 1.4 | 0.0 |
| 849 | ChatGPT | 1.2 | 2.0 |
| 40278 | studio | 0.9 | 0.2 |

缓存候选（共 95 项，报告只显示绿类全部 + 黄类前 N）：

| 类别 | 路径 | 大小 |
|---|---|---|
| green | `~/.gradle/caches` | 5.21 GB |
| green | `~/Library/Logs`（30 天前） | 712.3 MB |
| green | `~/.npm/_cacache` | 320.5 MB |
| green | `~/Library/Caches/pnpm` | 122.3 MB |
| green | `~/.m2/repository` | 1.7 KB |
| yellow | `~/Library/Caches/com.github.GitHubClient.ShipIt` | 1.12 GB |
| yellow | `~/Library/Caches/Google` | 832.7 MB |
| yellow | `~/Library/Caches/com.unity3d.UnityEditor` | 255.9 MB |
| yellow | `~/Library/Caches/com.sogou.SGSkinManager` | 153.1 MB |
| yellow | `~/Library/Caches/vscode-cpptools` | 109.6 MB |

本次结论：磁盘仍不紧张；swap 86.6%、空闲内存 35%，压力偏高，优先关不用的 Top 内存 App 或重启，清缓存不解决卡顿。报告标题已改为「Mac 健康检查（只读）」。

## 6. 验证

- `python3 -m py_compile .../scan.py` PASS；
- `python3 -m unittest discover ...` 4/4 PASS；
- `scan.py --format json` 输出合法 JSON，exit 0；
- `bash test/smoke.sh` 通过 257 项、失败 0；
- `./agent-workflow/check_workflow.sh` 全部通过（`awf status` 后）。

## 7. 局限与下一步

- 本任务**不实现清理**，只做只读报告；清理需另建任务并逐类确认。
- 还没采集登录项（需额外权限）；当前只列 Top 内存进程。
- `du`/递归统计在超大缓存上可能超时；报告会标“≥”，可对单目录复扫。
- swap 高是当前更值得处理的问题：建议先关闭不用的 Top 内存 App、重启、检查登录项；不要期待清缓存解决卡顿。
- Phase 2 隔离清理、`restore`、`purge` 待用户确认后再做。

## 8. 命名变更

- 2026-12-06：`mac-cache-maintenance` → `mac-health-check`，中文统一「Mac 健康检查」；旧名只保留在 DEV-244 历史执行日志里。
