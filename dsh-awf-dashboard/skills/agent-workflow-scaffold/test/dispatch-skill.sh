#!/usr/bin/env bash
# Isolated installation tests: 统一派发技能 agent-dispatch 随技能自带脚本。
# ~/.agents/skills is the only installed skill root.
set -euo pipefail
KIT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'test -n "$TMP" && test -d "$TMP" && rm -rf "$TMP"' EXIT
export DSH_HOME="$TMP/copy home"
export AGENTS_HOME="$TMP/agents home"
bash "$KIT_DIR/install.sh" copy >"$TMP/install.log" 2>&1
SKILL="$AGENTS_HOME/skills/agent-dispatch"
[ -L "$SKILL" ]
[ ! -e "$DSH_HOME/skills/agent-dispatch" ]
for f in scripts/awf-peer scripts/claude-run scripts/codex-run; do
  [ -x "$SKILL/$f" ] || { echo "FAIL: agent-dispatch 缺少可执行脚本 $f" >&2; exit 1; }
done
[ -f "$SKILL/SKILL.md" ]
[ -f "$SKILL/references/claude-code.md" ]
[ -f "$SKILL/references/codex-cli.md" ]
"$SKILL/scripts/awf-peer" --help >"$TMP/peer-help"
"$SKILL/scripts/claude-run" --help >"$TMP/claude-help"
"$SKILL/scripts/codex-run" -h >"$TMP/codex-help"
# A skill copied alone must work without scaffold, repository or global installs.
mkdir "$TMP/standalone"
cp -R "$SKILL" "$TMP/standalone/agent-dispatch"
DSH_HOME="$TMP/not-installed" "$TMP/standalone/agent-dispatch/scripts/awf-peer" --help >"$TMP/standalone-peer"
DSH_HOME="$TMP/not-installed" "$TMP/standalone/agent-dispatch/scripts/codex-run" -h >"$TMP/standalone-codex"
# Repeat install and link installation (including paths with spaces).
bash "$KIT_DIR/install.sh" copy >"$TMP/reinstall.log" 2>&1
AGENTS_HOME="$TMP/link home" bash "$KIT_DIR/install.sh" link >"$TMP/link.log" 2>&1
[ -L "$TMP/link home/skills/agent-dispatch" ]
"$TMP/link home/skills/agent-dispatch/scripts/awf-peer" --help >"$TMP/link-help"
# 文档入口统一 ~/.agents/skills/agent-dispatch
SKILL_DOC="$KIT_DIR/dsh-awf-dashboard/skills/agent-dispatch/SKILL.md"
grep -q '\${AGENTS_HOME:-\$HOME/.agents}/skills/agent-dispatch' "$SKILL_DOC"
if grep -q 'cross-project-dispatch\|awf-dispatch' "$SKILL_DOC"; then
  echo 'FAIL: agent-dispatch 技能文档仍残留旧派发入口' >&2
  exit 1
fi
printf '通过：copy/link 安装、独立复制、awf-peer / claude-run / codex-run CLI、参考文档；单派发技能。\n'
