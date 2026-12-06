---
name: mac-health-check
description: Mac 健康检查（只读）：扫描磁盘、内存/swap、Top 内存进程和缓存分级（绿/黄/红），默认不删除任何文件；清理必须人工确认并走隔离区。
whenToUse: Mac 变慢、磁盘/内存占用排查、缓存清理前体检、每日 09:30 Mac 健康检查报告、判断哪些 App 占内存可关闭。只读扫描，不直接删系统文件、不杀进程。
lifecycle: experimental
owner: agent-workflow-kit
introduced: 2026-12-06
last_reviewed: 2026-12-06
review_after: 2027-01-06
successor: null
retirement_reason: null
metrics: trigger_rate, adherence_rate, report_delivery_rate, false_positive_rate, user_reminders
---

# mac-health-check · Mac 健康检查（只读）

> Phase 1 只做**只读扫描**。本技能不会删除、移动、写入任何文件，也不会关闭进程。
> 清理是独立的人工确认步骤；在用户明确选择类别并确认之前，不得执行。

## 适用场景

- 用户说「Mac 越来越卡/缓存太多/帮我清一下」；
- 每日上班前 09:30 自动体检，用户上班后看报告；
- 需要知道哪些 App 占内存、哪些缓存大、哪些可以清；
- **不适用**：直接清系统缓存、`sudo purge`、批量 `rm -rf ~/Library/Caches/*`。

## 快速使用

```sh
# 人类可读报告（默认）
python3 ~/.agents/skills/mac-health-check/scripts/scan.py

# 机器可读
python3 ~/.agents/skills/mac-health-check/scripts/scan.py --format json

# 限制时间预算（大缓存目录扫描会更慢）
python3 ~/.agents/skills/mac-health-check/scripts/scan.py --time-budget 60 --top 10
```

脚本只读元数据、运行固定只读命令（`sysctl`、`ps`、`memory_pressure`），不调用 shell，不写文件。

## 报告怎么读

- **磁盘不紧张时，不要为了“流畅”清缓存**：macOS 缓存大多会自动回收，清空反而让 App 首次启动更慢。
- **内存/swap 压力高**：优先关闭 Top 内存 App 或重启；清缓存帮助有限。
- **绿类**：开发工具缓存（npm/pip/Homebrew/Gradle/CocoaPods/SwiftPM/Cargo/Maven、Xcode DerivedData、CoreSimulator、30 天前日志）。可考虑隔离清理。
- **黄类**：浏览器缓存、普通 App 缓存、废纸篓。必须退出 App 后逐项确认；废纸篓清空不可恢复。
- **红类**：系统目录、App 数据、容器、钥匙串、邮件/照片、文档。**永不进入清理候选。**

## 安全边界（硬约束）

1. 只读；不 `rm`、不 `mv`、不 `touch`、不改权限、不 `sudo`。
2. 不杀进程；只列出 Top 内存进程，由用户决定是否关闭。
3. 只统计显式路径；未知缓存默认黄，不默认清理。
4. 红类路径硬编码跳过：`/System`、`/Library`、`/private/var`、`/usr`、`/bin`、`/sbin`、`/etc`、`/var`，以及 `~/Library/Application Support`、`~/Library/Containers`、`~/Library/Group Containers`、`~/Library/Keychains`、`~/Library/Mail`、`~/Library/Messages`、`~/Library/Photos`、`~/Documents`、`~/Desktop`、`~/Downloads`、`~/.ssh`、`~/.dsh`。
5. 扫描有总时间预算；大目录超时标“≥”（下限），不阻塞。
6. 清理若将来实现，必须：默认 dry-run → 用户逐类确认 → `mv` 到隔离区（可 restore）→ 7 天后才可手动清空。**禁止直接 `rm -rf`。**

## 每日 09:30 定时任务

定时任务只运行本技能 scan，不运行任何清理：

```text
只读运行 python3 ~/.agents/skills/mac-health-check/scripts/scan.py --format markdown
把报告发到会话；不得删除/移动文件、不得杀进程；失败则报告错误。
```

- 时区：Asia/Shanghai；目标：当前会话（或专用“Mac 每日健康检查”会话）。
- 清理永远等用户上班后确认；定时任务不自动执行 clean。

## Phase 2（未实现，需单独任务）

- `clean --dry-run` 打印候选；`--apply --category green` 才移动；
- 隔离目录 `~/.cache-maintenance/quarantine/<timestamp>/`，manifest 记录原路径/大小/时间/原因；
- `restore` 还原；`purge --older-than 7d` 需二次确认；
- 路径 `realpath` 必须在白名单、不是软链、不是家目录/根目录；App 在跑则跳过；
- 测试覆盖：软链逃逸、路径穿越、运行中跳过、restore、重复执行。

## 自检

- [ ] 只读运行，无删除/移动/写入
- [ ] 报告含磁盘、内存/swap、Top 内存进程、缓存分类
- [ ] 红类没有被列为候选
- [ ] 定时任务 prompt 明确只读
- [ ] 清理需另起任务并由用户确认
