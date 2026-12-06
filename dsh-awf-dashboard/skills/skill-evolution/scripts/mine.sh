#!/usr/bin/env bash
# skill-evolution mine.sh — 只读收集每日自省证据（不写文件）
# 用法：mine.sh [仓库根] [记忆库目录]
set -u

REPO="${1:-$(pwd)}"
MEM="${2:-$HOME/.memory}"
LOG="$REPO/.dispatch/log.md"

section() { printf '\n== %s ==\n' "$1"; }
count() { grep -c -- "$2" "$1" 2>/dev/null || true; }

section "G4 认证失败"
if [ -f "$LOG" ]; then
  printf '命中行数：%s\n' "$(count "$LOG" 'G4.*FAIL\|有效 GUI 认证 cookie')"
  grep -n -- 'G4.*FAIL\|有效 GUI 认证 cookie' "$LOG" | tail -5
else
  printf '缺少 %s\n' "$LOG"
fi

section "假完成 / 未落地"
if [ -f "$LOG" ]; then
  grep -n -- '未落地\|不成立\|声称\|异常登记' "$LOG" | tail -5
fi

section "连续盲改 / 回退"
if [ -f "$MEM/log.md" ]; then
  grep -n -- '盲改\|误诊\|回退到\|1\.7\.1' "$MEM/log.md" | tail -5
fi

section "最近归档任务"
ls -t "$REPO"/agent-workflow/tasks/*/done/*.md 2>/dev/null | head -5

section "技能里已有的防盲改 / 证据门"
grep -rn -- '盲改\|测试闭环\|硬停\|落地证据门' "$REPO"/dsh-awf-dashboard/skills 2>/dev/null | head -8

section "待确认 / 异常登记"
grep -rn -- '待确认\|异常登记\|未落地' "$REPO"/agent-workflow/tasks/*/done/*.md 2>/dev/null | tail -8
