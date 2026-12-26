#!/usr/bin/env bash
# awf-kit 冒烟测试：在临时目录验证 init / check / status / bootstrap / --force
# 两种形态共用一套测试：
#   - 仓库形态（KIT_DIR=仓库根）：有 AGENTS.md/README.md，全量断言
#   - 技能形态（KIT_DIR=skill/ 或 ~/.dsh/skills/agent-workflow-scaffold/）：无项目入口文件，
#     仓库级文档断言跳过（SKILL_ONLY=1 标记）
set -eu
export AWF_PROJECT_SYNC=0   # 测试用临时工会：不要同步到真实 DSH/OpenCode/Codex

KIT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
# DEV-218：技能/CLI/模板唯一源 = 插件 dsh-awf-dashboard/skills/（根 skills/bin/templates 已移除）
# 技能形态（安装后 ~/.agents/skills/agent-workflow-scaffold/）：插件层不存在，同级目录即技能库
if [ -d "$KIT_DIR/dsh-awf-dashboard/skills" ]; then
  SKILLS_DIR="$KIT_DIR/dsh-awf-dashboard/skills"
else
  SKILLS_DIR="$(cd "$KIT_DIR/.." && pwd)"
fi
SKILLS_BIN="$SKILLS_DIR/agent-workflow-scaffold/bin/awf"
SKILLS_TPL="$SKILLS_DIR/agent-workflow-scaffold/templates"
DISPATCH_SKILL_DIR="$SKILLS_DIR/agent-dispatch"
DISPATCH_SCRIPTS="$DISPATCH_SKILL_DIR/scripts"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
export DSH_AGENTS_HOME="$TMP/agents"
export DSH_HOME="$TMP/dsh"

# DEV-186 形态检测：技能形态 = 无根 AGENTS.md / README.md（项目入口文件不进技能）
if [ ! -f "$KIT_DIR/AGENTS.md" ] || [ ! -f "$KIT_DIR/README.md" ]; then
  SKILL_ONLY=1
else
  SKILL_ONLY=0
fi

PROJ="$TMP/proj"
mkdir -p "$PROJ"

pass=0
fail=0

ok() { pass=$((pass + 1)); printf 'ok    %s\n' "$*"; }
bad() {
  # DEV-186 技能形态：仓库级断言（$KIT_DIR/docs/AGENTS.md/README.md 不在技能里）失败 = 不适用，
  # 不计数；功能断言（bin/templates/skills 均在）仍正常判失败。
  if [ "${SKILL_ONLY:-0}" = "1" ] && { [ ! -f "$SKILLS_DIR/agent-dispatch/SKILL.md" ] || [ ! -f "$KIT_DIR/AGENTS.md" ]; }; then
    printf 'skip  %s（技能形态不适用）\n' "$*"
    return 0
  fi
  fail=$((fail + 1)); printf 'FAIL  %s\n' "$*"
}

assert_file() { [ -f "$1" ] && ok "存在 $2" || bad "缺少 $2"; }
assert_grep() { grep -q "$1" "$2" && ok "$3" || bad "$3"; }

# 1. init
"$SKILLS_BIN" init "$PROJ" --name "冒烟项目" --purpose "验证脚手架" >/dev/null
assert_file "$PROJ/AGENTS.md" "AGENTS.md"
assert_file "$PROJ/agent-workflow/project.yaml" "project.yaml"
assert_file "$SKILLS_BIN" "bin/awf"
assert_file "$PROJ/agent-workflow/tasks/status.md" "status.md"
assert_grep 'awf:begin v1 digest:' "$PROJ/AGENTS.md" "入口含 digest"
assert_grep '（未配置' "$PROJ/AGENTS.md" "空校验命令有回退提示"
assert_grep '技能库' "$PROJ/AGENTS.md" "入口含技能库表述（技能化形态）"
[ ! -d "$PROJ/agent-workflow/workflows" ] && ok "init 不生成 workflows/ 目录（技能化：细节在技能）" || bad "init 不应生成 workflows/ 目录"
assert_file "$PROJ/agent-workflow/FRAMEWORK_VERSION" "agent-workflow/FRAMEWORK_VERSION（init 登记骨架版）"
assert_file "$DISPATCH_SCRIPTS/awf-peer" "awf-peer"
assert_file "$DISPATCH_SCRIPTS/claude-run" "claude-run"
assert_file "$DISPATCH_SCRIPTS/codex-run" "codex-run"
assert_grep '跨项目' "$PROJ/AGENTS.md" "入口含跨项目路由"

# 1.4 gitignore：init --gitignore 写 .gitignore（根锚定+幂等）；awf gitignore 为存量项目补写
GI_PROJ="$TMP/gi-proj"
"$SKILLS_BIN" init "$GI_PROJ" --name "忽略项目" --no-register --gitignore >/dev/null
assert_grep '^/agent-workflow/$' "$GI_PROJ/.gitignore" "init --gitignore 忽略 agent-workflow/（根锚定）"
assert_grep '^/AGENTS.md$' "$GI_PROJ/.gitignore" "init --gitignore 忽略 AGENTS.md"
assert_grep '^/CLAUDE.md$' "$GI_PROJ/.gitignore" "init --gitignore 忽略 CLAUDE.md"
GI_MARK="# agent-workflow（本机私有工作流，不入库）"
[ "$(grep -cF "$GI_MARK" "$GI_PROJ/.gitignore")" = "1" ] && ok "gitignore 块含唯一标记行" || bad "gitignore 块标记行数量异常"
( cd "$GI_PROJ" && "$SKILLS_BIN" gitignore ) >/dev/null
[ "$(grep -cF "$GI_MARK" "$GI_PROJ/.gitignore")" = "1" ] && ok "awf gitignore 幂等（不重复追加）" || bad "awf gitignore 重复追加"

NOGI_PROJ="$TMP/nogi-proj"
"$SKILLS_BIN" init "$NOGI_PROJ" --name "补写项目" --no-register >/dev/null
# DEV-183：init 缺省写「本机派发产物」忽略段（dispatch 流水/回执/运行时状态，任何项目都不入库）；
# 但缺省不写「工作流私有」段（--gitignore 才写 agent-workflow/ 整体）。
assert_grep '^/.dispatch/log.md$' "$NOGI_PROJ/.gitignore" "init 缺省写派发流水忽略"
DISP_MARK="# agent-workflow（本机派发产物，不入库）"
[ "$(grep -cF "$DISP_MARK" "$NOGI_PROJ/.gitignore")" = "1" ] && ok "init 缺省写派发产物标记（唯一）" || bad "init 缺省派发产物标记异常"
[ "$(grep -cF "$GI_MARK" "$NOGI_PROJ/.gitignore")" = "0" ] && ok "init 缺省不写工作流私有段（--gitignore 专属）" || bad "init 缺省不应写工作流私有段"
printf '/node_modules/' > "$NOGI_PROJ/.gitignore"
( cd "$NOGI_PROJ" && "$SKILLS_BIN" gitignore ) >/dev/null
assert_grep '^/node_modules/$' "$NOGI_PROJ/.gitignore" "既有内容不被粘连（无换行先补行）"
assert_grep '^/agent-workflow/$' "$NOGI_PROJ/.gitignore" "awf gitignore 为存量项目补写忽略"
assert_grep '^/CLAUDE.md$' "$NOGI_PROJ/.gitignore" "无换行 .gitignore 追加块完整落行"

# 1.4 release-prep：help / 参数校验 / dry-run / 临时目录装配（不碰真实仓库）
rp_help="$("$SKILLS_BIN" release-prep --help 2>&1)"
if printf '%s\n' "$rp_help" | grep -q 'release-prep <X.Y.Z>'; then
  ok "release-prep --help 打印用法"
else
  bad "release-prep --help 未打印用法"
fi
if printf '%s\n' "$rp_help" | grep -q -- '--dry-run'; then
  ok "release-prep --help 列出 --dry-run"
else
  bad "release-prep --help 未列出 --dry-run"
fi
if printf '%s\n' "$rp_help" | grep -q '不自动 commit'; then
  ok "release-prep --help 声明不自动 commit/tag/push"
else
  bad "release-prep --help 未声明不自动 commit"
fi

bad_ver_out=""
if bad_ver_out="$("$SKILLS_BIN" release-prep 1.2 2>&1)"; then
  bad "release-prep 接受了非法版本号 1.2"
else
  ok "release-prep 拒绝非法版本号"
fi
if printf '%s\n' "$bad_ver_out" | grep -q 'X.Y.Z'; then
  ok "release-prep 非法版本号打印用法"
else
  bad "release-prep 非法版本号未打印用法"
fi
if "$SKILLS_BIN" release-prep >/dev/null 2>&1; then
  bad "release-prep 缺少版本号仍成功"
else
  ok "release-prep 缺少版本号退出非 0"
fi

make_release_fixture() {
  local dir="$1"
  mkdir -p "$dir/agent-workflow/tasks/dev" "$dir/bin" "$dir/agent-workflow/bin" "$dir/test"
  printf 'id: release-test\n' > "$dir/agent-workflow/project.yaml"
  printf '0.0.1\n' > "$dir/VERSION"
  {
    printf '# Changelog\n\n'
    printf '## [Unreleased]\n\n### Added\n- 待发版条目\n\n'
    printf '## [0.0.1] - 2026-01-01\n'
  } > "$dir/CHANGELOG.md"
  mkdir -p "$dir/agent-workflow/tasks/dev/todo" "$dir/agent-workflow/tasks/dev/current" "$dir/agent-workflow/tasks/dev/done"
  {
    printf '# 进行中 README\n\n| ID | 优先级 | 状态 | Owner | 标题 |\n|----|--------|------|-------|------|\n'
  } > "$dir/agent-workflow/tasks/dev/current/README.md"
  {
    printf '| ID | 优先级 | 标题 | 完成日期 |\n|----|--------|------|----------|\n'
    printf '| DEV-007 | P1 | 旧任务 | 2026-10-01 |\n'
  } > "$dir/agent-workflow/tasks/dev/done/README.md"
  printf '#!/bin/sh\nexit 0\n' > "$dir/bin/awf"
  printf '#!/bin/sh\nexit 0\n' > "$dir/agent-workflow/bin/awf"
  printf '#!/bin/sh\nexit 0\n' > "$dir/agent-workflow/check_workflow.sh"
  printf '#!/bin/sh\nexit 0\n' > "$dir/test/smoke.sh"
  chmod +x "$dir/bin/awf" "$dir/agent-workflow/bin/awf" \
    "$dir/agent-workflow/check_workflow.sh" "$dir/test/smoke.sh"
}

REL_DRY="$TMP/release-dry"
make_release_fixture "$REL_DRY"
dry_out="$("$SKILLS_BIN" release-prep --root "$REL_DRY" 0.4.2 --dry-run 2>&1)"
if printf '%s\n' "$dry_out" | grep -q 'init . --force --no-register'; then
  ok "release-prep --dry-run 打印 init 动作"
else
  bad "release-prep --dry-run 未打印 init 动作"
fi
if printf '%s\n' "$dry_out" | grep -q 'bootstrap'; then
  ok "release-prep --dry-run 打印 bootstrap 动作"
else
  bad "release-prep --dry-run 未打印 bootstrap 动作"
fi
if [ "$(cat "$REL_DRY/VERSION")" = "0.0.1" ] \
  && [ "$(grep -c 'Unreleased' "$REL_DRY/CHANGELOG.md")" = "1" ] \
  && ! grep -q 'release-prep 0.4.2' "$REL_DRY/agent-workflow/tasks/dev/current/README.md"; then
  ok "release-prep --dry-run 不修改文件"
else
  bad "release-prep --dry-run 修改了文件"
fi

REL="$TMP/release-real"
make_release_fixture "$REL"
if rel_out="$("$SKILLS_BIN" release-prep --root "$REL" 0.4.2 2>&1)"; then
  ok "release-prep 临时目录装配成功"
else
  bad "release-prep 临时目录装配失败：$rel_out"
fi
if [ "$(cat "$REL/VERSION")" = "0.4.2" ]; then
  ok "release-prep 写入 VERSION"
else
  bad "release-prep 未写入 VERSION"
fi
if grep -q '^## \[0.4.2\] - ' "$REL/CHANGELOG.md" && ! grep -q '^## \[Unreleased\]' "$REL/CHANGELOG.md"; then
  ok "release-prep 把 Unreleased 替换为版本标题"
else
  bad "release-prep 未正确替换 Unreleased"
fi
if [ -f "$REL/agent-workflow/tasks/dev/done/DEV-008.md" ] \
  && grep -q 'release-prep 0.4.2' "$REL/agent-workflow/tasks/dev/done/DEV-008.md" \
  && grep -q '| 状态 | done |' "$REL/agent-workflow/tasks/dev/done/DEV-008.md"; then
  ok "release-prep 自动取下一个 ID 并归档（done/DEV-008.md，状态=done）"
else
  bad "release-prep 未归档账本或 ID 不正确：$(ls "$REL/agent-workflow/tasks/dev/done/" 2>/dev/null)"
fi
if ! grep -q 'release-prep 0.4.2' "$REL/agent-workflow/tasks/dev/current/README.md"; then
  ok "release-prep 归档后清理 current.md"
else
  bad "release-prep 归档后仍残留 current.md 块"
fi
if printf '%s\n' "$rel_out" | grep -q 'git tag -a v0.4.2' \
  && printf '%s\n' "$rel_out" | grep -q 'git push origin main v0.4.2' \
  && printf '%s\n' "$rel_out" | grep -q 'release: v0.4.2（DEV-008）'; then
  ok "release-prep 打印 commit/tag/push 下一步与建议消息"
else
  bad "release-prep 下一步提示不完整"
fi
idem_out="$("$SKILLS_BIN" release-prep --root "$REL" 0.4.2 2>&1)"
if [ "$(ls "$REL/agent-workflow/tasks/dev/done/"DEV-008.md 2>/dev/null | wc -l | tr -d ' ')" = "1" ] \
  && printf '%s\n' "$idem_out" | grep -q '幂等'; then
  ok "release-prep 重复执行幂等"
else
  bad "release-prep 重复执行产生了重复账本"
fi

# 版本锚点 version_file 定向（DEV-145）：锚点写 project.yaml 的 version_file，默认根 VERSION 兼容
REL_VF="$TMP/release-vf"
make_release_fixture "$REL_VF"
printf 'id: release-vf\nversion_file: agent-workflow/VERSION\n' > "$REL_VF/agent-workflow/project.yaml"
vf_dry="$("$SKILLS_BIN" release-prep --root "$REL_VF" 0.6.0 --dry-run 2>&1)"
if printf '%s\n' "$vf_dry" | grep -q '版本锚点' && printf '%s\n' "$vf_dry" | grep -q 'agent-workflow/VERSION'; then
  ok "release-prep --dry-run 显示 version_file 锚点路径"
else
  bad "release-prep --dry-run 未显示 version_file 锚点路径：$vf_dry"
fi
if "$SKILLS_BIN" release-prep --root "$REL_VF" 0.6.0 >/dev/null 2>&1 \
  && [ "$(cat "$REL_VF/agent-workflow/VERSION" 2>/dev/null)" = "0.6.0" ] \
  && [ "$(cat "$REL_VF/VERSION")" = "0.0.1" ]; then
  ok "release-prep 写 version_file 指向的锚点（根 VERSION 不动）"
else
  bad "release-prep 未按 version_file 写锚点（agent-workflow/VERSION=[$(cat "$REL_VF/agent-workflow/VERSION" 2>/dev/null)]，根=[$(cat "$REL_VF/VERSION")]）"
fi

# DEV-198：check 对根目录 VERSION 给防踩坑软提示（迁移建议；软提示不阻塞，fails 不增）
chk_vf_out="$(cd "$REL_VF" && "$SKILLS_BIN" check 2>&1 || true)"
if printf '%s\n' "$chk_vf_out" | grep -q 'git mv VERSION agent-workflow/VERSION' \
  && printf '%s\n' "$chk_vf_out" | grep -q '残留 VERSION'; then
  ok "DEV-198 check 对根 VERSION 给迁移软提示（version_file 已指 agent-workflow/VERSION）"
else
  bad "DEV-198 check 未给根 VERSION 迁移软提示：$(printf '%s\n' "$chk_vf_out" | grep -i 'VERSION' | head -3)"
fi
chk_vf_def_out="$(cd "$REL" && "$SKILLS_BIN" check 2>&1 || true)"
if printf '%s\n' "$chk_vf_def_out" | grep -q '默认根 VERSION' \
  && printf '%s\n' "$chk_vf_def_out" | grep -q 'git mv VERSION agent-workflow/VERSION'; then
  ok "DEV-198 check 对默认根 VERSION 项目给迁移软提示（不阻塞）"
else
  bad "DEV-198 check 未对默认根 VERSION 项目给软提示：$(printf '%s\n' "$chk_vf_def_out" | grep -i 'VERSION' | head -3)"
fi

# DEV-219：JSON 版本锚点（version_file → package.json）只替换 version 字段，保留其余内容
REL_JSON="$TMP/release-json"
make_release_fixture "$REL_JSON"
printf 'id: release-json\nversion_file: package.json\n' > "$REL_JSON/agent-workflow/project.yaml"
printf '{\n  "name": "demo",\n  "version": "0.0.1",\n  "private": true,\n  "scripts": {\n    "version": "node scripts/bump.js && git add package.json"\n  }\n}\n' > "$REL_JSON/package.json"
rm -f "$REL_JSON/VERSION"
if json_out="$("$SKILLS_BIN" release-prep --root "$REL_JSON" 0.4.2 2>&1)"; then
  ok "DEV-219 release-prep JSON 锚点装配成功"
else
  bad "DEV-219 release-prep JSON 锚点装配失败：$json_out"
fi
if python3 - "$REL_JSON/package.json" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
assert d.get("version") == "0.4.2", d.get("version")
assert d.get("name") == "demo" and d.get("private") is True
assert d.get("scripts", {}).get("version") == "node scripts/bump.js && git add package.json", "scripts.version 不应被改"
PY
then
  ok "DEV-219 JSON 锚点：version 字段更新且其他字段保留"
else
  bad "DEV-219 JSON 锚点写入错误"
fi

# DEV-219：非字符串 version（"version": 1）→ release-prep 拒绝改写且原文件不变
REL_JSON_BAD="$TMP/release-json-bad"
make_release_fixture "$REL_JSON_BAD"
printf 'id: release-json-bad\nversion_file: package.json\n' > "$REL_JSON_BAD/agent-workflow/project.yaml"
printf '{\n  "name": "demo",\n  "version": 1\n}\n' > "$REL_JSON_BAD/package.json"
rm -f "$REL_JSON_BAD/VERSION"
json_bad_before="$(cat "$REL_JSON_BAD/package.json")"
if "$SKILLS_BIN" release-prep --root "$REL_JSON_BAD" 0.4.2 >/dev/null 2>&1; then
  bad "DEV-219 非字符串 version 应拒绝改写（实际成功）"
else
  ok "DEV-219 非字符串 version 拒绝改写（非零退出）"
fi
if [ "$(cat "$REL_JSON_BAD/package.json")" = "$json_bad_before" ]; then
  ok "DEV-219 拒绝改写时原文件保持不变"
else
  bad "DEV-219 拒绝改写时原文件被修改"
fi

# DEV-219：JSON 锚点缺顶层 version 键 → 拒绝改写（不得落入文本分支覆盖 JSON）
REL_JSON_NOV="$TMP/release-json-nov"
make_release_fixture "$REL_JSON_NOV"
printf 'id: release-json-nov\nversion_file: package.json\n' > "$REL_JSON_NOV/agent-workflow/project.yaml"
printf '{\n  "name": "demo",\n  "private": true\n}\n' > "$REL_JSON_NOV/package.json"
rm -f "$REL_JSON_NOV/VERSION"
json_nov_before="$(cat "$REL_JSON_NOV/package.json")"
if "$SKILLS_BIN" release-prep --root "$REL_JSON_NOV" 0.4.2 >/dev/null 2>&1; then
  bad "DEV-219 缺 version 键的 JSON 锚点应拒绝（实际成功）"
else
  ok "DEV-219 缺 version 键的 JSON 锚点拒绝改写（非零退出）"
fi
if [ "$(cat "$REL_JSON_NOV/package.json")" = "$json_nov_before" ]; then
  ok "DEV-219 缺 version 键时原 JSON 保持不变"
else
  bad "DEV-219 缺 version 键时原 JSON 被改写"
fi

# DEV-205 双版本模型：源持骨架版本 FRAMEWORK_VERSION（单行 semver，无 v 前缀）
KFF_SRC="$KIT_DIR/agent-workflow/FRAMEWORK_VERSION"
[ -f "$KFF_SRC" ] || KFF_SRC="$KIT_DIR/FRAMEWORK_VERSION"
if [ -f "$KFF_SRC" ] \
  && [ "$(wc -l < "$KFF_SRC" | tr -d ' ')" = "1" ] \
  && grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' "$KFF_SRC"; then
  ok "DEV-205 源持骨架版本 FRAMEWORK_VERSION（单行 semver，无 v 前缀）"
else
  bad "DEV-205 源 FRAMEWORK_VERSION 缺失或格式错误：$(cat "$KFF_SRC" 2>/dev/null)"
fi

# DEV-205：项目缺 agent-workflow/FRAMEWORK_VERSION → check 软提示「未登记骨架版本」（不阻塞、不增 FAIL）
HINT_PROJ="$TMP/hint-proj"
"$SKILLS_BIN" init "$HINT_PROJ" --name "软提示" --no-register >/dev/null
rm -f "$HINT_PROJ/agent-workflow/FRAMEWORK_VERSION"
if hint_out="$(cd "$HINT_PROJ" && "$SKILLS_BIN" check 2>&1)"; then
  if printf '%s\n' "$hint_out" | grep -q '未登记骨架版本'; then
    ok "DEV-205 check 对缺骨架版本项目给软提示（不阻塞）"
  else
    bad "DEV-205 check 未给缺骨架版本项目软提示：$(printf '%s\n' "$hint_out" | grep -i '骨架\|FRAMEWORK' | head -3)"
  fi
else
  bad "DEV-205 check 对缺骨架版本项目不应 FAIL（软提示不阻塞）"
fi

# 没有 Unreleased 且没有目标版本：提示手动，不报错
printf '# Changelog\n' > "$REL/CHANGELOG.md"
manual_out="$("$SKILLS_BIN" release-prep --root "$REL" 0.4.3 2>&1)"
if printf '%s\n' "$manual_out" | grep -q '手动'; then
  ok "release-prep 无 Unreleased 时提示手动"
else
  bad "release-prep 无 Unreleased 时未提示手动"
fi

# 2. check 通过
( cd "$PROJ" && ./agent-workflow/check_workflow.sh >/dev/null ) && ok "check 通过" || bad "check 未通过"

# 3. status 生成
( cd "$PROJ" && "$SKILLS_BIN" status >/dev/null )
assert_grep '## 当前进行中' "$PROJ/agent-workflow/tasks/status.md" "status 含当前进行中"

# 4. 进行中任务缺字段 → check 失败（DEV-127 目录式：current/DEV-001.md）
mkdir -p "$PROJ/agent-workflow/tasks/dev/current"
cat > "$PROJ/agent-workflow/tasks/dev/current/DEV-001.md" <<'EOF'
## [DEV-001] 缺字段

| 字段 | 内容 |
|------|------|
| 优先级 | P1 |
| 状态 | active |
EOF
if ( cd "$PROJ" && ./agent-workflow/check_workflow.sh >/dev/null 2>&1 ); then
  bad "缺字段时 check 应失败"
else
  ok "缺字段时 check 失败"
fi

# 5. 补齐字段并通过
cat > "$PROJ/agent-workflow/tasks/dev/current/DEV-001.md" <<'EOF'
## [DEV-001] 补齐字段

| 字段 | 内容 |
|------|------|
| 优先级 | P1 |
| 状态 | active |
| Owner | agent |

### 下一步
继续。
EOF
( cd "$PROJ" && "$SKILLS_BIN" status >/dev/null )
( cd "$PROJ" && ./agent-workflow/check_workflow.sh >/dev/null ) && ok "补齐后 check 通过" || bad "补齐后 check 未通过"

# 6. 事实文件变更 → 入口过期 → bootstrap 修复
sed -i '' 's|^purpose:.*|purpose: 变更后的定位|' "$PROJ/agent-workflow/project.yaml" 2>/dev/null \
  || sed -i 's|^purpose:.*|purpose: 变更后的定位|' "$PROJ/agent-workflow/project.yaml"
if ( cd "$PROJ" && ./agent-workflow/check_workflow.sh >/dev/null 2>&1 ); then
  bad "project.yaml 变更后 check 应失败"
else
  ok "project.yaml 变更后 check 失败"
fi
( cd "$PROJ" && "$SKILLS_BIN" bootstrap >/dev/null )
( cd "$PROJ" && ./agent-workflow/check_workflow.sh >/dev/null ) && ok "bootstrap 后 check 通过" || bad "bootstrap 后 check 未通过"
assert_grep '变更后的定位' "$PROJ/AGENTS.md" "入口已刷新"

# 7. --force 保留事实文件与任务账本
"$SKILLS_BIN" init "$PROJ" --name "改名" --force >/dev/null
assert_grep 'purpose: 变更后的定位' "$PROJ/agent-workflow/project.yaml" "--force 保留 project.yaml"
assert_grep 'DEV-001' "$PROJ/agent-workflow/tasks/dev/current/DEV-001.md" "--force 保留任务文件"
assert_grep '变更后的定位' "$PROJ/AGENTS.md" "--force 后入口仍同步"

# 8. 入口外内容不被覆盖
printf '\n## 团队约定\n- 保留我\n' >> "$PROJ/AGENTS.md"
( cd "$PROJ" && "$SKILLS_BIN" bootstrap >/dev/null )
assert_grep '保留我' "$PROJ/AGENTS.md" "区块外内容保留"
assert_grep 'awf:begin' "$PROJ/AGENTS.md" "受控区块仍存在"

# 9. 全局索引：init 自动登记，bootstrap 自愈刷新，--no-register 可跳过
assert_file "$DSH_AGENTS_HOME/projects.tsv" "projects.tsv"
assert_grep '冒烟项目' "$DSH_AGENTS_HOME/projects.tsv" "init 自动登记别名"
assert_grep '冒烟项目' "$DSH_AGENTS_HOME/AGENTS.md" "全局索引含别名"
( cd "$PROJ" && "$SKILLS_BIN" projects | grep -q "冒烟项目" ) && ok "projects 列出项目" || bad "projects 未列出项目"
( cd "$PROJ" && "$SKILLS_BIN" find 冒烟 | grep -q "$PROJ" ) && ok "find 返回路径" || bad "find 未返回路径"
( cd "$PROJ" && "$SKILLS_BIN" register >/dev/null )
[ "$(wc -l < "$DSH_AGENTS_HOME/projects.tsv" | tr -d ' ')" = "1" ] && ok "重复登记不产生重复行" || bad "登记出现重复行"

# bootstrap 自愈：把路径改错后刷新
sed -i '' "s|$PROJ|/wrong/path|" "$DSH_AGENTS_HOME/projects.tsv" 2>/dev/null \
  || sed -i "s|$PROJ|/wrong/path|" "$DSH_AGENTS_HOME/projects.tsv"
( cd "$PROJ" && "$SKILLS_BIN" bootstrap >/dev/null )
assert_grep "$PROJ" "$DSH_AGENTS_HOME/projects.tsv" "bootstrap 刷新索引路径"

# --no-register 跳过
"$SKILLS_BIN" init "$TMP/proj2" --name "不登记" --no-register >/dev/null
if grep -q "不登记" "$DSH_AGENTS_HOME/projects.tsv"; then
  bad "--no-register 仍写入索引"
else
  ok "--no-register 不写入索引"
fi

# 10. 受控区块缺 awf:end：bootstrap 必须失败且不改写文件
cp "$PROJ/AGENTS.md" "$PROJ/AGENTS.full"
grep -v 'awf:end' "$PROJ/AGENTS.full" > "$PROJ/AGENTS.md" || true
before_size="$(wc -c < "$PROJ/AGENTS.md" | tr -d ' ')"
if ( cd "$PROJ" && "$SKILLS_BIN" bootstrap >/dev/null 2>&1 ); then
  bad "缺少 awf:end 时 bootstrap 未失败"
else
  ok "缺少 awf:end 时 bootstrap 失败"
fi
after_size="$(wc -c < "$PROJ/AGENTS.md" | tr -d ' ')"
[ "$before_size" = "$after_size" ] && ok "bootstrap 失败时不改写文件" || bad "bootstrap 失败时仍改写了文件"
mv "$PROJ/AGENTS.full" "$PROJ/AGENTS.md"

# 11. 非法任务 ID 必须被 check 发现
cat > "$PROJ/agent-workflow/tasks/dev/current/DEV_001.md" <<'AWFBAD'
## [DEV_001] 非法 ID

| 字段 | 内容 |
|------|------|
| 状态 | active |
| Owner | agent |

### 下一步
改成 DEV-001。
AWFBAD
if ( cd "$PROJ" && ./agent-workflow/check_workflow.sh >/dev/null 2>&1 ); then
  bad "非法任务 ID 未被 check 发现"
else
  ok "非法任务 ID 被 check 发现"
fi
rm -f "$PROJ/agent-workflow/tasks/dev/current/DEV_001.md"

# 13. F1：check 校验状态枚举（非法值失败）
mkdir -p "$PROJ/agent-workflow/tasks/docs/current"
cat > "$PROJ/agent-workflow/tasks/docs/current/DOCS-100.md" <<'F1B'
## [DOCS-100] 非法状态

| 字段 | 内容 |
|------|------|
| 优先级 | P1 |
| 状态 | dream |
| Owner | t3 |

### 下一步
改正。
F1B
if out="$(cd "$PROJ" && ./agent-workflow/check_workflow.sh 2>&1)"; then
  bad "F1 非法状态值未被 check 发现"
else
  printf '%s\n' "$out" | grep -q '状态非法' && ok "F1 非法状态值被 check 拒绝" || bad "F1 非法状态值未被点名：$out"
fi
rm -f "$PROJ/agent-workflow/tasks/docs/current/DOCS-100.md"
( cd "$PROJ" && "$SKILLS_BIN" status >/dev/null )
( cd "$PROJ" && ./agent-workflow/check_workflow.sh >/dev/null ) && ok "F1 恢复合法状态后 check 通过" || bad "F1 恢复后 check 未通过"

# 14. F2：status.md 新鲜度（账本改动后未刷新 → 过期失败；DEV-127 目录式）
mkdir -p "$PROJ/agent-workflow/tasks/debug/current"
cat > "$PROJ/agent-workflow/tasks/debug/current/DEBUG-101.md" <<'F2B'
## [DEBUG-101] 新鲜度

| 字段 | 内容 |
|------|------|
| 优先级 | P1 |
| 状态 | active |
| Owner | t3 |
| 现象 | x |
| 假设 | y |
| 证伪方法 | z |

### 下一步
跑 status 后复检。
F2B
if out="$(cd "$PROJ" && ./agent-workflow/check_workflow.sh 2>&1)"; then
  bad "F2 账本改动后未刷新 status.md，check 应失败"
else
  printf '%s\n' "$out" | grep -q 'status.md 已过期' && ok "F2 status 过期被 check 发现" || bad "F2 过期信息缺失：$out"
fi
( cd "$PROJ" && "$SKILLS_BIN" status >/dev/null )
( cd "$PROJ" && ./agent-workflow/check_workflow.sh >/dev/null ) && ok "F2 刷新 status 后 check 通过" || bad "F2 刷新后 check 未通过"

# 15. F3：任务文件校验（DEV-127 目录式；非法状态/缺字段被点名）
mkdir -p "$PROJ/agent-workflow/tasks/dev/current"
cat > "$PROJ/agent-workflow/tasks/dev/current/DEV-200.md" <<'EOF'
## [DEV-200] 非法状态

| 字段 | 内容 |
|------|------|
| 优先级 | P1 |
| 状态 | xxx |
| Owner | t3 |

### 下一步
（待修）
EOF
if out="$(cd "$PROJ" && ./agent-workflow/check_workflow.sh 2>&1)"; then
  bad "F3 非法状态任务文件未被 check 发现"
else
  printf '%s\n' "$out" | grep -q 'DEV-200' && ok "F3 非法状态任务文件被 check 拒绝" || bad "F3 未点名：$out"
  printf '%s\n' "$out" | grep -q '状态非法' && ok "F3 指明状态非法" || bad "F3 未指明状态非法：$out"
fi
rm -f "$PROJ/agent-workflow/tasks/dev/current/DEV-200.md"
( cd "$PROJ" && "$SKILLS_BIN" status >/dev/null )
( cd "$PROJ" && ./agent-workflow/check_workflow.sh >/dev/null ) && ok "F3 移除非法文件后 check 通过" || bad "F3 修复后 check 未通过"
mv "$PROJ/agent-workflow/tasks/debug/done/README.md" "$PROJ/agent-workflow/tasks/debug/done/README.md.hid"
if ( cd "$PROJ" && ./agent-workflow/check_workflow.sh >/dev/null 2>&1 ); then
  bad "F3 缺 done/README.md 未被 check 发现"
else
  ok "F3 缺 done/README.md check 失败"
fi
mv "$PROJ/agent-workflow/tasks/debug/done/README.md.hid" "$PROJ/agent-workflow/tasks/debug/done/README.md"

# 15.1 F3+：旧英文表头（| Status |）→ check FAIL 且输出可直接执行的修复指引
mkdir -p "$PROJ/agent-workflow/tasks/dev/todo"
cat > "$PROJ/agent-workflow/tasks/dev/todo/DEV-102.md" <<'EOF'
## [DEV-102] 旧英文表头任务

| 字段 | 内容 |
|------|------|
| 优先级 | P1 |
| Status | done |
| Owner | t3 |
EOF
if out="$(cd "$PROJ" && ./agent-workflow/check_workflow.sh 2>&1)"; then
  bad "F3+ 旧英文表头未被 check 发现"
else
  printf '%s\n' "$out" | grep -q 'DEV-102' && ok "F3+ 点名旧表头任务" || bad "F3+ 未点名：$out"
  printf '%s\n' "$out" | grep -q 'Status' && ok "F3+ 指明旧表头 Status" || bad "F3+ 未指明 Status：$out"
  printf '%s\n' "$out" | grep -q '| 状态 |' && ok "F3+ 给出 | Status | → | 状态 | 指引" || bad "F3+ 缺修复指引：$out"
fi
sed -i '' 's/| Status |/| 状态 |/' "$PROJ/agent-workflow/tasks/dev/todo/DEV-102.md" 2>/dev/null \
  || sed -i 's/| Status |/| 状态 |/' "$PROJ/agent-workflow/tasks/dev/todo/DEV-102.md"
( cd "$PROJ" && "$SKILLS_BIN" status >/dev/null )
( cd "$PROJ" && ./agent-workflow/check_workflow.sh >/dev/null ) && ok "F3+ 按指引修复后 check 通过" || bad "F3+ 修复后 check 未通过"

# 15.2 F3+：任务文件正文引用迁移字样不污染状态列与字段检测
cat > "$PROJ/agent-workflow/tasks/dev/current/DEV-103.md" <<'EOF'
## [DEV-103] 正文含迁移字样

| 字段 | 内容 |
|------|------|
| 优先级 | P1 |
| 状态 | review |
| Owner | t3 |

### 目标
迁移指引正文：把 `| Status |` 改为 `| 状态 |`；归档块缺「状态」字段时补一行 `| 状态 | 完成 |`。

### 下一步
x

### Verification
- 2026-01-01 00:00 · PASS · exit=0 · 命令：true
  - 摘要：（DEV-239 用例桩：review 状态需有通过的校验记录）
EOF
( cd "$PROJ" && "$SKILLS_BIN" status >/dev/null )
grep -q '| dev | DEV-103 | P1 | review | t3 | 正文含迁移字样 |' "$PROJ/agent-workflow/tasks/status.md" \
  && ok "F3+ 正文引用迁移字样不污染状态列" \
  || bad "F3+ 状态列被正文污染：$(grep 'DEV-103' "$PROJ/agent-workflow/tasks/status.md")"
( cd "$PROJ" && ./agent-workflow/check_workflow.sh >/dev/null ) && ok "F3+ 正文引用迁移字样时 check 通过" || bad "F3+ 正文引用迁移字样时 check 失败"
rm -f "$PROJ/agent-workflow/tasks/dev/current/DEV-001.md" "$PROJ/agent-workflow/tasks/dev/current/DEV-103.md"
( cd "$PROJ" && "$SKILLS_BIN" status >/dev/null )

# 15.3 DEV-239：Script 校验节点（awf verify 落记录 + review 门禁）与审批箱（awf inbox）
cat > "$PROJ/agent-workflow/tasks/dev/current/DEV-501.md" <<'EOF'
## [DEV-501] 校验节点测试

| 字段 | 内容 |
|------|------|
| 优先级 | P1 |
| 状态 | review |
| Owner | t9 |

### 目标
x

### 下一步
x
EOF
( cd "$PROJ" && "$SKILLS_BIN" status >/dev/null )
if ( cd "$PROJ" && ./agent-workflow/check_workflow.sh >/dev/null 2>&1 ); then
  bad "DEV-239 review 缺校验记录仍通过 check"
else
  ok "DEV-239 review 缺校验记录被 check 拦截"
fi
if ( cd "$PROJ" && "$SKILLS_BIN" verify DEV-501 --cmd "false" >/dev/null 2>&1 ); then
  bad "DEV-239 verify 失败命令退出 0"
else
  ok "DEV-239 verify 失败命令退出非零"
fi
grep -q '· FAIL · exit=1' "$PROJ/agent-workflow/tasks/dev/current/DEV-501.md" \
  && ok "DEV-239 verify 写入 FAIL 记录" || bad "DEV-239 verify 未写入 FAIL 记录"
( cd "$PROJ" && "$SKILLS_BIN" status >/dev/null )
if ( cd "$PROJ" && ./agent-workflow/check_workflow.sh >/dev/null 2>&1 ); then
  bad "DEV-239 review 有 FAIL 记录仍通过 check"
else
  ok "DEV-239 review 有 FAIL 记录被 check 拦截"
fi
( cd "$PROJ" && "$SKILLS_BIN" verify DEV-501 --cmd "true" >/dev/null 2>&1 ) \
  && ok "DEV-239 verify 成功命令退出 0" || bad "DEV-239 verify 成功命令退出非零"
grep -q '· PASS · exit=0' "$PROJ/agent-workflow/tasks/dev/current/DEV-501.md" \
  && ok "DEV-239 verify 写入 PASS 记录" || bad "DEV-239 verify 未写入 PASS 记录"
grep -q '· verify ·' "$PROJ/agent-workflow/tasks/dev/current/DEV-501.md" \
  && ok "DEV-239 verify 同步 Execution Log" || bad "DEV-239 verify 未同步 Execution Log"
( cd "$PROJ" && "$SKILLS_BIN" status >/dev/null )
( cd "$PROJ" && ./agent-workflow/check_workflow.sh >/dev/null 2>&1 ) \
  && ok "DEV-239 review 有 PASS 记录后 check 通过" || bad "DEV-239 review 有 PASS 记录仍 check 失败"
( cd "$PROJ" && "$SKILLS_BIN" inbox ) | grep -q 'DEV-501' \
  && ok "DEV-239 inbox 列出待拍板任务" || bad "DEV-239 inbox 未列出待拍板任务"
( cd "$PROJ" && "$SKILLS_BIN" inbox --json ) | grep -q '"id":"DEV-501"' \
  && ok "DEV-239 inbox --json 输出任务 ID" || bad "DEV-239 inbox --json 缺少任务 ID"
grep -q '## 等人拍板' "$PROJ/agent-workflow/tasks/status.md" \
  && ok "DEV-239 status.md 含等人拍板区块" || bad "DEV-239 status.md 缺等人拍板区块"
if ( cd "$PROJ" && "$SKILLS_BIN" verify DEV-999 --cmd "true" >/dev/null 2>&1 ); then
  bad "DEV-239 verify 对不存在任务退出 0"
else
  ok "DEV-239 verify 对不存在任务非零退出"
fi
# DEV-239 修复：中文长输出按字节截断会切出非法 UTF-8（OpenXR-UXR DEV-088 实测）
( cd "$PROJ" && "$SKILLS_BIN" verify DEV-501 --cmd "for i in \$(seq 1 20); do printf '中文输出测试数据'; done" >/dev/null 2>&1 )
# 用 Python 解码判定（iconv 在非 tty 环境可能报 "Inappropriate ioctl" 误报）
if python3 -c "open('$PROJ/agent-workflow/tasks/dev/current/DEV-501.md','rb').read().decode('utf-8')" >/dev/null 2>&1; then
  ok "DEV-239 verify 中文长摘要保持合法 UTF-8"
else
  bad "DEV-239 verify 中文长摘要产生非法 UTF-8"
fi
rm -f "$PROJ/agent-workflow/tasks/dev/current/DEV-501.md"
( cd "$PROJ" && "$SKILLS_BIN" status >/dev/null )

# 16. F4：team-flow 文档 approval 语义统一为 automatic（无 staged 审批残留）
if grep -nE '不自己批准|用户点确认|确认后创建成员|不确认就不启动' $SKILLS_DIR/team-flow/SKILL.md >/dev/null; then
  bad "F4 team-flow 仍有 staged 审批残留：$(grep -nE '不自己批准|用户点确认|确认后创建成员|不确认就不启动' $SKILLS_DIR/team-flow/SKILL.md | tr '\n' ';')"
else
  ok "F4 team-flow 无 staged 审批残留"
fi
grep -q 'approval=automatic' $SKILLS_DIR/team-flow/SKILL.md && ok "F4 team-flow 保留 automatic 语义" || bad "F4 team-flow 无 automatic 语义"

# 17. F5：入口（AGENTS.md.tmpl）精简——只含路由与技能指针，细则全部下沉技能（不内联）
F5_PAT='必报点总表（DISPATCH-145|回执规则总表（DISPATCH-145|远程办公状态（remote|状态透明化（DISPATCH-144|回执投递通道（DISPATCH-146|空闲/收尾/自检报平安（DISPATCH-147'
if grep -qE "$F5_PAT" "$SKILLS_TPL/AGENTS.md.tmpl"; then
  bad "F5 入口模板仍内联 DISPATCH 细则：$(grep -oE "$F5_PAT" "$SKILLS_TPL/AGENTS.md.tmpl" | sort -u | tr '\n' ';')"
else
  ok "F5 入口模板无 DISPATCH 细则内联（精简为指针）"
fi
# 指针必须存在：入口指向流程技能
if grep -q '技能库' "$SKILLS_TPL/AGENTS.md.tmpl" \
  && [ -f "$SKILLS_DIR/agent-dispatch/SKILL.md" ] \
  && [ -f "$SKILLS_DIR/team-flow/SKILL.md" ]; then
  ok "F5 入口指向技能库；流程技能文件存在"
else
  bad "F5 入口未指向技能库或流程技能缺失"
fi

# 18. F6：kit 形态副本漂移被 check 拒绝（根 → agent-workflow/ 双向）
F6R="$TMP/f6kit"
"$SKILLS_BIN" init "$F6R" --name f6 --no-register >/dev/null
mkdir -p "$F6R/bin"
cp "$SKILLS_BIN" "$F6R/bin/awf"
cp -R "$SKILLS_TPL/." "$F6R/templates/"
chmod +x "$F6R/bin/awf"
if ( cd "$F6R" && ./agent-workflow/check_workflow.sh >/dev/null 2>&1 ); then
  ok "F6 副本一致时 check 通过"
else
  bad "F6 副本一致时 check 未通过"
fi
# DEV-184 技能化：workflows/ 不再生成，漂移测试改以 AGENTS.md.tmpl 为双向副本源
printf '\n> 本地补充内容\n' >> "$F6R/agent-workflow/templates/AGENTS.md.tmpl"
if out="$(cd "$F6R" && ./agent-workflow/check_workflow.sh 2>&1)"; then
  bad "F6 agent 侧模板漂移未被发现"
else
  printf '%s\n' "$out" | grep -q '副本漂移' && ok "F6 agent 侧副本漂移被 check 拒绝" || bad "F6 漂移信息缺失：$out"
fi
cp "$F6R/templates/AGENTS.md.tmpl" "$F6R/agent-workflow/templates/AGENTS.md.tmpl"
printf '\n> 模板新内容\n' >> "$F6R/templates/AGENTS.md.tmpl"
if out="$(cd "$F6R" && ./agent-workflow/check_workflow.sh 2>&1)"; then
  bad "F6 根侧模板漂移未被发现"
else
  printf '%s\n' "$out" | grep -q '副本漂移' && ok "F6 根侧模板漂移被 check 拒绝" || bad "F6 根侧漂移信息缺失"
fi
cp "$SKILLS_TPL/AGENTS.md.tmpl" "$F6R/templates/AGENTS.md.tmpl"
( cd "$F6R" && ./agent-workflow/check_workflow.sh >/dev/null ) && ok "F6 恢复同步后 check 通过" || bad "F6 恢复同步后 check 未通过"

# 19. F6：release-prep 先检测漂移再覆盖（有漂移拒绝，禁止静默回滚）
RPD="$TMP/rpdrift"
"$SKILLS_BIN" init "$RPD" --name rpdrift --no-register >/dev/null
mkdir -p "$RPD/bin" "$RPD/test"
cp "$SKILLS_BIN" "$RPD/bin/awf"
cp -R "$SKILLS_TPL/." "$RPD/templates/"
chmod +x "$RPD/bin/awf"
printf '0.0.1\n' > "$RPD/VERSION"
printf '# Changelog\n\n## [Unreleased]\n\n### Added\n- x\n' > "$RPD/CHANGELOG.md"
printf '#!/bin/sh\nexit 0\n' > "$RPD/agent-workflow/check_workflow.sh"
printf '#!/bin/sh\nexit 0\n' > "$RPD/test/smoke.sh"
chmod +x "$RPD/agent-workflow/check_workflow.sh" "$RPD/test/smoke.sh"
printf '\n> 本地发版模板改动\n' >> "$RPD/agent-workflow/templates/AGENTS.md.tmpl"
set +e
rp_out="$("$SKILLS_BIN" release-prep --root "$RPD" 0.5.0 2>&1)"
rp_code=$?
set -e
if [ "$rp_code" != "0" ] && printf '%s\n' "$rp_out" | grep -q '漂移'; then
  ok "F6 release-prep 检测漂移并拒绝覆盖"
else
  bad "F6 release-prep 未拒绝漂移（rc=${rp_code}）：$rp_out"
fi
[ "$(cat "$RPD/VERSION")" = "0.0.1" ] && ok "F6 拒绝后 VERSION 未被改写" || bad "F6 拒绝后 VERSION 被改写"
cp "$RPD/templates/AGENTS.md.tmpl" "$RPD/agent-workflow/templates/AGENTS.md.tmpl"
if ( cd "$RPD" && "$SKILLS_BIN" release-prep --root "$RPD" 0.5.0 >/dev/null 2>&1 ); then
  ok "F6 消除漂移后 release-prep 成功"
else
  bad "F6 消除漂移后 release-prep 失败"
fi

# 22. DEV-117：默认 locale 下中文任务块解析（macOS awk 20200816 en_US.UTF-8 中文 == 恒真防回归）
# 根因：en_US.UTF-8 下多字节中文 `==` 比较恒真（"状态"=="字段"→1），把
# `| 证伪方法 | z |` 的 z 误当状态 → check 报「状态非法：z」。
# 修复：awf 内所有 awk 统一以 LC_ALL=C 包装（awfk），比较退回字节语义。
mkdir -p "$PROJ/agent-workflow/tasks/debug/current"
cat > "$PROJ/agent-workflow/tasks/debug/current/DEBUG-200.md" <<'D117'
## [DEBUG-200] locale 解析回归

| 字段 | 内容 |
|------|------|
| 优先级 | P1 |
| 状态 | active |
| Owner | t |
| 现象 | x |
| 假设 | y |
| 证伪方法 | z |

### 下一步
验证默认 locale 下解析正确。
D117
( cd "$PROJ" && "$SKILLS_BIN" status >/dev/null )

dev117_locale_check() {
  # $1 = LC_ALL 值；空串 = 继承调用环境（即"默认 locale"，不强制 LC_ALL=C）
  local lc="$1" tag log
  tag="${lc:-default}"
  log="$TMP/d117-$tag.log"
  if ( cd "$PROJ" && LC_ALL="$lc" ./agent-workflow/check_workflow.sh ) >"$log" 2>&1; then
    if grep -q '状态非法：z' "$log"; then
      bad "DEV-117 [$tag] 中文任务块被误判：状态非法：z"
    else
      ok "DEV-117 [$tag] 中文任务块解析正确（证伪方法 z 不再误当状态）"
    fi
  else
    bad "DEV-117 [$tag] check 未通过（见 ${log}）"
  fi
}
dev117_locale_check ""          # 默认 locale（继承当前环境，不强制 LC_ALL=C）
if locale -a 2>/dev/null | grep -qx 'en_US.UTF-8'; then
  dev117_locale_check en_US.UTF-8   # 复现 bug 的 locale：修复后必须同样正确
else
  ok "DEV-117 跳过 en_US.UTF-8 专项（系统无该 locale）"
fi

# 22.1 check --with-smoke 开关与默认末尾提示
if "$SKILLS_BIN" check --help 2>&1 | grep -q -- '--with-smoke'; then
  ok "DEV-117 check --help 列出 --with-smoke"
else
  bad "DEV-117 check --help 未列出 --with-smoke"
fi
if ( cd "$KIT_DIR" && "$SKILLS_BIN" check ) 2>&1 | grep -q '请运行 bash test/smoke.sh'; then
  ok "DEV-117 check 默认输出末尾提示跑 smoke（kit 形态）"
else
  bad "DEV-117 check 默认未提示跑 smoke"
fi

# 22.2 install-hooks：模板存在 / 安装 / 检查 / 脏账本拒绝提交 / 卸载
assert_file "$SKILLS_TPL/pre-commit" "templates/pre-commit"
assert_file "$PROJ/agent-workflow/templates/pre-commit" "init 复制的 pre-commit 模板"
git init -q "$PROJ" 2>/dev/null || true
if ( cd "$PROJ" && "$SKILLS_BIN" install-hooks --check 2>&1 | grep -q 'NONE' ); then
  ok "DEV-117 install-hooks --check 识别未安装状态"
else
  bad "DEV-117 install-hooks --check 未识别未安装状态"
fi
if ( cd "$PROJ" && "$SKILLS_BIN" install-hooks >/dev/null 2>&1 ) \
   && [ -x "$PROJ/.git/hooks/pre-commit" ]; then
  ok "DEV-117 install-hooks 安装成功且可执行"
else
  bad "DEV-117 install-hooks 安装失败"
fi
if ( cd "$PROJ" && "$SKILLS_BIN" install-hooks --check 2>&1 | grep -q '已安装且与模板一致' ); then
  ok "DEV-117 install-hooks --check 确认已安装且与模板一致"
else
  bad "DEV-117 install-hooks --check 安装状态不符"
fi
# 构造脏账本（缺状态字段 + status 过期）→ 直接执行钩子应拒绝并输出中文提示
cat > "$PROJ/agent-workflow/tasks/dev/current/DEV-201.md" <<'D117D'
## [DEV-201] 脏块（缺状态）

| 字段 | 内容 |
|------|------|
| 优先级 | P1 |
| Owner | t |
D117D
if ( cd "$PROJ" && ./.git/hooks/pre-commit ) >"$TMP/d117-hook.log" 2>&1; then
  bad "DEV-117 脏账本未被钩子拒绝"
else
  if grep -q '拒绝本次提交' "$TMP/d117-hook.log"; then
    ok "DEV-117 钩子拒绝脏账本提交（含中文提示）"
  else
    bad "DEV-117 钩子拒绝了但缺中文提示（见 $TMP/d117-hook.log）"
  fi
fi
if ( cd "$PROJ" && "$SKILLS_BIN" install-hooks --uninstall >/dev/null 2>&1 ) \
   && [ ! -f "$PROJ/.git/hooks/pre-commit" ]; then
  ok "DEV-117 install-hooks --uninstall 卸载成功"
else
  bad "DEV-117 install-hooks --uninstall 卸载失败"
fi
rm -f "$PROJ/agent-workflow/tasks/dev/current/DEV-201.md"
( cd "$PROJ" && "$SKILLS_BIN" status >/dev/null )

# 23. DEV-118：worker 名牌（role 自述 + find/projects/register 带出）
# init 项目 yaml 无 role 键（DEV-119 后模板不再预置空 role: 行）→ find 回退 name，输出四列（DEV-263 加角色类型）
if ( cd "$PROJ" && "$SKILLS_BIN" find 冒烟 ) 2>&1 \
   | grep -Eq '^[^	]+	[^	]+	[^	]+	[^	]+$'; then
  ok "DEV-118 find 输出四列（id/路径/role/角色类型），role 缺省不报错"
else
  bad "DEV-118 find 输出未达四列或缺省 role 报错"
fi
if ( cd "$PROJ" && "$SKILLS_BIN" find 冒烟 2>&1 | grep -q '冒烟项目' ); then
  ok "DEV-118 find 缺省 role 回退到 name（冒烟项目）"
else
  bad "DEV-118 find 缺省 role 未回退到 name"
fi

# 23.1 DEV-119/121：模板源无字面空 role 键（防吞值回归）；init 缺省保留空 role 键（方案 B 跳过空值）
if grep -q '^role: *$' "$SKILLS_TPL/project.yaml.tmpl"; then
  bad "DEV-119 模板源含字面空 role: 键（会吞用户后填值）"
else
  ok "DEV-119 模板源无字面空 role: 键（防回归，改为 {{ROLE}} 占位）"
fi
if grep -q '^role: *$' "$PROJ/agent-workflow/project.yaml"; then
  ok "DEV-121 init 缺省保留空 role: 键（解析跳过空值，不报错）"
else
  bad "DEV-121 init 缺省未保留空 role 键"
fi
# 追加第二行 role（模拟用户后填）→ find 立即输出该 role，不再回退 name
printf '\nrole: 生成脚手架并维护任务账本\n' >> "$PROJ/agent-workflow/project.yaml"
( cd "$PROJ" && "$SKILLS_BIN" bootstrap >/dev/null )
if ( cd "$PROJ" && "$SKILLS_BIN" find 冒烟 | grep -q '生成脚手架并维护任务账本' ); then
  ok "DEV-119 后填 role（追加行）find 立即带出，不被空行吞掉"
else
  bad "DEV-119 后填 role 未生效（空行吞值回归）"
fi
# projects 表格含角色列并带出 role；register 报已登记名牌
if ( cd "$PROJ" && "$SKILLS_BIN" projects | grep -q '角色' ) \
   && ( cd "$PROJ" && "$SKILLS_BIN" projects | grep -q '生成脚手架并维护任务账本' ); then
  ok "DEV-118 projects 表格含「角色」列并带出 role"
else
  bad "DEV-118 projects 表格缺角色列/role"
fi
if ( cd "$PROJ" && "$SKILLS_BIN" register 2>&1 | grep -q '已登记 worker 名牌' ); then
  ok "DEV-118 register 对已有 role 项目提示已登记名牌"
else
  bad "DEV-118 register 名牌提示缺失"
fi

# 23.2 DEV-119：仅空 role / 无数值 role → find 仍回退 name（不回归）
PROJ3="$TMP/proj3"
"$SKILLS_BIN" init "$PROJ3" --name "空角色项目" >/dev/null 2>&1 || true
if ( cd "$PROJ3" && "$SKILLS_BIN" find 空角色 2>&1 | grep -q '空角色项目' ); then
  ok "DEV-119 无数值 role 时 find 回退 name（不回归）"
else
  bad "DEV-119 无数值 role 未回退 name"
fi
printf 'role: \n' >> "$PROJ3/agent-workflow/project.yaml"   # 模拟旧模板遗留空键
if ( cd "$PROJ3" && "$SKILLS_BIN" find 空角色 2>&1 | grep -q '空角色项目' ); then
  ok "DEV-119 仅空 role 键时 find 仍回退 name（解析跳过空值）"
else
  bad "DEV-119 仅空 role 键未回退 name"
fi
# 双 role 键（旧项目：空行在前、有值在后）→ 取第一个有值项
printf 'role: 双键兜底取值\n' >> "$PROJ3/agent-workflow/project.yaml"
if ( cd "$PROJ3" && "$SKILLS_BIN" find 空角色 | grep -q '双键兜底取值' ); then
  ok "DEV-119 双 role 键 yaml 取到有值项（旧项目兼容）"
else
  bad "DEV-119 双 role 键未取到有值项"
fi

# 23.3 DEV-121：init --role 初始化即登记能力名牌；缺省给出填写提示（保留空键，find 回退）
PROJ4="$TMP/proj4"
"$SKILLS_BIN" init "$PROJ4" --name "能力项目" --role "擅长冒烟测试" > "$TMP/proj4-init.log" 2>&1
if grep -q '^role: 擅长冒烟测试$' "$PROJ4/agent-workflow/project.yaml"; then
  ok "DEV-121 init --role 写入 project.yaml 的 role 字段"
else
  bad "DEV-121 init --role 未写入 role 字段"
fi
if ( cd "$PROJ4" && "$SKILLS_BIN" find 能力项目 | grep -q '擅长冒烟测试' ); then
  ok "DEV-121 init --role 后 find 立即带出能力自述"
else
  bad "DEV-121 init --role 后 find 未带出能力自述"
fi
if ( cd "$PROJ4" && ./agent-workflow/check_workflow.sh >/dev/null 2>&1 ); then
  ok "DEV-121 init --role 项目 check 通过"
else
  bad "DEV-121 init --role 项目 check 未通过"
fi
if ! grep -q '填写本项目的 worker 能力自述' "$TMP/proj4-init.log"; then
  ok "DEV-121 有 role 时 init 不输出填写提示"
else
  bad "DEV-121 有 role 时仍输出填写提示"
fi
PROJ5="$TMP/proj5"
"$SKILLS_BIN" init "$PROJ5" --name "缺省能力" > "$TMP/proj5-init.log" 2>&1
if grep -q '填写本项目的 worker 能力自述' "$TMP/proj5-init.log"; then
  ok "DEV-121 init 缺省 role 时给出填写提示"
else
  bad "DEV-121 init 缺省 role 未给填写提示"
fi
if grep -q '^role: *$' "$PROJ5/agent-workflow/project.yaml" \
   && ( cd "$PROJ5" && "$SKILLS_BIN" find 缺省能力 2>&1 | grep -q '缺省能力' ); then
  ok "DEV-121 init 缺省保留空 role 键且 find fallback name"
else
  bad "DEV-121 init 缺省空 role 键/fallback 异常"
fi

# 26. DEV-124：经验积累闭环（开工读取 + 收尾沉淀 + 项目本地技能 + check 软提示）
# 26.1 开工顺序含「读同类经验」
if grep -q '过往结论' "$SKILLS_TPL/AGENTS.md.tmpl" \
   && grep -q 'memory/history' "$SKILLS_TPL/AGENTS.md.tmpl"; then
  ok "DEV-124 开工顺序含「先读 history 同类经验」"
else
  bad "DEV-124 开工顺序缺读同类经验步骤"
fi
# 26.2 dev/debug 收尾含沉淀到 memory/history 与项目本地技能
if grep -q 'memory/history' "$SKILLS_DIR/dev/SKILL.md" \
   && grep -q 'memory/history' "$SKILLS_DIR/debug/SKILL.md" \
   && grep -q '项目本地技能' "$SKILLS_DIR/dev/SKILL.md" \
   && grep -q '项目本地技能' "$SKILLS_DIR/debug/SKILL.md"; then
  ok "DEV-124 dev/debug 收尾含沉淀 memory/history + 项目本地技能"
else
  bad "DEV-124 dev/debug 收尾缺沉淀步骤"
fi
# 26.3 init 项目 memory/README 含「可复用/何时沉淀」定义
"$SKILLS_BIN" init "$TMP/proj9" --name "积累闭环" >/dev/null 2>&1
if grep -q '可复用' "$TMP/proj9/agent-workflow/memory/README.md" \
   && grep -q '何时沉淀' "$TMP/proj9/agent-workflow/memory/README.md"; then
  ok "DEV-124 memory/README 含可复用定义与沉淀时机"
else
  bad "DEV-124 memory/README 缺可复用定义"
fi
# 26.4 init 不再生成 tools/ 目录（统一技能目录，可复用手册收敛为项目本地技能）
if [ ! -e "$TMP/proj9/agent-workflow/tools" ] \
   && grep -q '项目本地技能' "$TMP/proj9/agent-workflow/README.md"; then
  ok "DEV-124 init 不再生成 tools/（统一到项目本地技能）"
else
  bad "DEV-124 init 仍生成 tools/ 或 README 未提项目本地技能"
fi
# 26.5 check 软提示：无沉淀+≥3 归档 → 提示但 rc=0；补沉淀 → 无提示
cat >> "$TMP/proj9/agent-workflow/tasks/dev/done.md" <<'PROJ9EOF'
## [HIST-101] 造数沉淀一

| 字段 | 内容 |
|------|------|
| 优先级 | P3 |
| 状态 | 完成 |
| Owner | smoke |
| 完成日期 | 2026-11-03 |

造数归档。
| HIST-101 | P3 | 造数沉淀一 | 2026-11-03 |

## [HIST-102] 造数沉淀二

| 字段 | 内容 |
|------|------|
| 优先级 | P3 |
| 状态 | 完成 |
| Owner | smoke |
| 完成日期 | 2026-11-03 |

造数归档。
| HIST-102 | P3 | 造数沉淀二 | 2026-11-03 |

## [HIST-103] 造数沉淀三

| 字段 | 内容 |
|------|------|
| 优先级 | P3 |
| 状态 | 完成 |
| Owner | smoke |
| 完成日期 | 2026-11-03 |

造数归档。
| HIST-103 | P3 | 造数沉淀三 | 2026-11-03 |
PROJ9EOF
( cd "$TMP/proj9" && "$SKILLS_BIN" status >/dev/null 2>&1 \
  && "$SKILLS_BIN" check > "$TMP/proj9-check1.log" 2>&1 ); P9RC=$?
if [ "$P9RC" -eq 0 ] && grep -q 'memory/history/ 无沉淀' "$TMP/proj9-check1.log"; then
  ok "DEV-124 check 软提示：无沉淀+3 归档 → 提示且 rc=0"
else
  bad "DEV-124 check 软提示未出现（rc=${P9RC}"
fi
printf '# 经验沉淀\n\n- 背景：造数验证\n- 结论：软提示工作正常\n' > "$TMP/proj9/agent-workflow/memory/history/软提示验证_2026-11-04.md"
( cd "$TMP/proj9" && "$SKILLS_BIN" check > "$TMP/proj9-check2.log" 2>&1 ); P9RC2=$?
if [ "$P9RC2" -eq 0 ] && ! grep -q 'memory/history/ 无沉淀' "$TMP/proj9-check2.log"; then
  ok "DEV-124 check 软提示：有沉淀 → 提示消失（rc=0）"
else
  bad "DEV-124 check 软提示未随沉淀消失（rc=${P9RC2}"
fi

# 28. DEV-127：目录式账本生命周期（认领=current/+active；归档=done/+done/+完成日期；README 由 awf status 生成）
cat > "$PROJ/agent-workflow/tasks/dev/todo/DEV-300.md" <<'D28'
## [DEV-300] 目录式生命周期冒烟

| 字段 | 内容 |
|------|------|
| 优先级 | P2 |
| 状态 | todo |
| Owner | smoke |
| 依赖 | 无 |
| 最近更新 | 2026-11-04 |

### 目标
验证认领/归档的目录语义与 README 检索（DEV-127）。

### 验收标准
- [ ] 认领后 current/ 出现且状态 active
- [ ] 归档后 done/ 出现且状态 done + 完成日期
- [ ] 三目录 README 随 awf status 同步

### 下一步
跑 smoke。
D28
( cd "$PROJ" && "$SKILLS_BIN" status >/dev/null )
assert_grep 'DEV-300' "$PROJ/agent-workflow/tasks/dev/todo/README.md" "DEV-127 todo/README 列 DEV-300"

# 认领：文件移入 current/ + 状态改 active
mv "$PROJ/agent-workflow/tasks/dev/todo/DEV-300.md" "$PROJ/agent-workflow/tasks/dev/current/DEV-300.md"
sed -i '' 's/| 状态 | todo |/| 状态 | active |/' "$PROJ/agent-workflow/tasks/dev/current/DEV-300.md" 2>/dev/null \
  || sed -i 's/| 状态 | todo |/| 状态 | active |/' "$PROJ/agent-workflow/tasks/dev/current/DEV-300.md"
( cd "$PROJ" && "$SKILLS_BIN" status >/dev/null )
assert_grep 'DEV-300' "$PROJ/agent-workflow/tasks/dev/current/README.md" "认领后 current/README 列 DEV-300"
if grep -q 'DEV-300' "$PROJ/agent-workflow/tasks/dev/todo/README.md"; then
  bad "认领后 todo/README 不应再有 DEV-300"
else
  ok "认领后 todo/README 已移除 DEV-300"
fi

# 归档：文件移入 done/ + 状态改 done + 完成日期
mv "$PROJ/agent-workflow/tasks/dev/current/DEV-300.md" "$PROJ/agent-workflow/tasks/dev/done/DEV-300.md"
printf '| 完成日期 | %s |\n' "$(date +%Y-%m-%d 2>/dev/null || echo 2026-11-04)" >> "$PROJ/agent-workflow/tasks/dev/done/DEV-300.md"
sed -i '' 's/| 状态 | active |/| 状态 | done |/' "$PROJ/agent-workflow/tasks/dev/done/DEV-300.md" 2>/dev/null \
  || sed -i 's/| 状态 | active |/| 状态 | done |/' "$PROJ/agent-workflow/tasks/dev/done/DEV-300.md"
( cd "$PROJ" && "$SKILLS_BIN" status >/dev/null )
assert_grep 'DEV-300' "$PROJ/agent-workflow/tasks/dev/done/README.md" "归档后 done/README 列 DEV-300"
if out="$(cd "$PROJ" && ./agent-workflow/check_workflow.sh 2>&1)"; then
  ok "目录式账本生命周期后 check 通过"
else
  bad "目录式生命周期后 check 失败：$(printf '%s\n' "$out" | grep -E 'FAIL|过期' | head -3)"
fi
rm -f "$PROJ/agent-workflow/tasks/dev/done/DEV-300.md"
( cd "$PROJ" && "$SKILLS_BIN" status >/dev/null )

# 31. DEV-216 / D-216-t1：awf log 执行记录（只增不改）+ awf validate 只读体检
# 独立初始化一个干净项目，避免复用 $PROJ 中历史用例遗留的账本。
LOG_PROJ="$TMP/log-proj"
"$SKILLS_BIN" init "$LOG_PROJ" --name "体检项目" --no-register >/dev/null
LOG_TASK="$LOG_PROJ/agent-workflow/tasks/dev/current/DEV-310.md"
cat > "$LOG_TASK" <<'D31'
## [DEV-310] 执行记录与体检冒烟

| 字段 | 内容 |
|------|------|
| 优先级 | P2 |
| 状态 | active |
| Owner | smoke |
| 最近更新 | 2026-11-08 |

### 目标
验证 awf log 追加与 awf validate 只读体检。

### 验收标准
- [ ] awf log 追加两行且旧内容不丢
- [ ] 无 Execution Log 节时自动补节

### 下一步
跑 smoke。
D31
( cd "$LOG_PROJ" && "$SKILLS_BIN" status >/dev/null )

# 31.1 --help 列出用法与节名
if ( cd "$LOG_PROJ" && "$SKILLS_BIN" log --help 2>&1 ) | grep -q '### Execution Log'; then
  ok "D-216-t1 awf log --help 列出 Execution Log 用法"
else
  bad "D-216-t1 awf log --help 缺 Execution Log 用法"
fi

# 31.2 无节自动补 + 追加一条（格式：- 时间 · 类型 · @谁 · 说明）
( cd "$LOG_PROJ" && "$SKILLS_BIN" log DEV-310 --note "第一条记录" --type implement --owner smoke-test >/dev/null )
assert_grep '^### Execution Log$' "$LOG_TASK" "D-216-t1 awf log 无节自动补 Execution Log 节"
assert_grep '^### 下一步$' "$LOG_TASK" "D-216-t1 awf log 保留原有小节（只增不改）"
if grep -Eq '^- [0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2} · implement · @smoke-test · 第一条记录$' "$LOG_TASK"; then
  ok "D-216-t1 awf log 行格式=时间·类型·@谁·说明"
else
  bad "D-216-t1 awf log 行格式不符：$(grep '^- ' "$LOG_TASK" | head -2)"
fi

# 31.3 第二条追加：不覆盖第一条，顺序追加
( cd "$LOG_PROJ" && "$SKILLS_BIN" log DEV-310 --note "第二条记录" >/dev/null )
if [ "$(grep -c '^- [0-9]' "$LOG_TASK")" = "2" ] && grep -q '第一条记录' "$LOG_TASK"; then
  ok "D-216-t1 awf log 追加第二条且不覆盖旧记录"
else
  bad "D-216-t1 awf log 覆盖了旧记录或条数异常：$(grep '^- [0-9]' "$LOG_TASK")"
fi
first_ln="$(grep -n '第一条记录' "$LOG_TASK" | cut -d: -f1)"
second_ln="$(grep -n '第二条记录' "$LOG_TASK" | cut -d: -f1)"
if [ -n "$first_ln" ] && [ -n "$second_ln" ] && [ "$first_ln" -lt "$second_ln" ]; then
  ok "D-216-t1 awf log 记录按追加顺序排列"
else
  bad "D-216-t1 awf log 记录顺序异常（first=$first_ln second=${second_ln}"
fi

# 31.4 不存在任务 → 明确错误 + 非零
if out="$( cd "$LOG_PROJ" && "$SKILLS_BIN" log DEV-999 --note x 2>&1 )"; then
  bad "D-216-t1 awf log 对不存在任务未报错"
else
  case "$out" in
    *未找到任务*) ok "D-216-t1 awf log 不存在任务给明确错误并非零退出" ;;
    *) bad "D-216-t1 awf log 不存在任务错误不明确：$out" ;;
  esac
fi

# 31.5 已归档任务 → 明确错误 + 非零（拒绝追加）
DONE_TASK="$LOG_PROJ/agent-workflow/tasks/dev/done/DEV-311.md"
cat > "$DONE_TASK" <<'D31D'
## [DEV-311] 已归档任务

| 字段 | 内容 |
|------|------|
| 优先级 | P2 |
| 状态 | done |
| Owner | smoke |
| 完成日期 | 2026-11-08 |

### 目标
验证归档拒绝。

### 验收标准
- [x] 归档

### 下一步
无。
D31D
( cd "$LOG_PROJ" && "$SKILLS_BIN" status >/dev/null )
if out="$( cd "$LOG_PROJ" && "$SKILLS_BIN" log DEV-311 --note x 2>&1 )"; then
  bad "D-216-t1 awf log 对已归档任务未报错"
else
  case "$out" in
    *已归档*) ok "D-216-t1 awf log 已归档任务给明确错误并非零退出" ;;
    *) bad "D-216-t1 awf log 已归档任务错误不明确：$out" ;;
  esac
fi

# 31.6 validate：账本正常 → 退出 0
if out="$( cd "$LOG_PROJ" && "$SKILLS_BIN" validate 2>&1 )"; then
  ok "D-216-t1 awf validate 账本正常退出 0"
else
  bad "D-216-t1 awf validate 账本正常却失败：$(printf '%s\n' "$out" | head -3)"
fi

# 只读体检：validate 前后账本内容 hash 不变
ledger_hash() {
  ( cd "$1" && find agent-workflow/tasks -type f -name '*.md' | LC_ALL=C sort \
      | while IFS= read -r hf; do shasum "$hf"; done | shasum | cut -d' ' -f1 )
}
before_hash="$(ledger_hash "$LOG_PROJ")"
( cd "$LOG_PROJ" && "$SKILLS_BIN" validate >/dev/null 2>&1 ) || true
after_hash="$(ledger_hash "$LOG_PROJ")"
if [ "$before_hash" = "$after_hash" ]; then
  ok "D-216-t1 awf validate 只读（账本 hash 不变）"
else
  bad "D-216-t1 awf validate 修改了账本文件"
fi

# 31.7 状态值非法 → 非零并列出问题
sed -i '' 's/| 状态 | active |/| 状态 | doing |/' "$LOG_TASK" 2>/dev/null \
  || sed -i 's/| 状态 | active |/| 状态 | doing |/' "$LOG_TASK"
if out="$( cd "$LOG_PROJ" && "$SKILLS_BIN" validate 2>&1 )"; then
  bad "D-216-t1 awf validate 未发现非法状态"
else
  case "$out" in
    *状态非法*) ok "D-216-t1 awf validate 非法状态非零退出并列出问题" ;;
    *) bad "D-216-t1 awf validate 非法状态问题未列出：$(printf '%s\n' "$out" | head -2)" ;;
  esac
fi
sed -i '' 's/| 状态 | doing |/| 状态 | active |/' "$LOG_TASK" 2>/dev/null \
  || sed -i 's/| 状态 | doing |/| 状态 | active |/' "$LOG_TASK"

# 31.8 归档缺完成日期 → 非零并列出问题（恢复时插回字段表，不能追加到文末）
grep -v '^| 完成日期 |' "$DONE_TASK" > "$DONE_TASK.tmp" && mv "$DONE_TASK.tmp" "$DONE_TASK"
if out="$( cd "$LOG_PROJ" && "$SKILLS_BIN" validate 2>&1 )"; then
  bad "D-216-t1 awf validate 未发现缺完成日期"
else
  case "$out" in
    *缺完成日期*) ok "D-216-t1 awf validate 缺完成日期非零退出并列出问题" ;;
    *) bad "D-216-t1 awf validate 缺完成日期问题未列出：$(printf '%s\n' "$out" | head -2)" ;;
  esac
fi
awk '1; /^\| Owner \| smoke \|$/ { print "| 完成日期 | 2026-11-08 |" }' "$DONE_TASK" > "$DONE_TASK.tmp" \
  && mv "$DONE_TASK.tmp" "$DONE_TASK"

# 31.9 README 索引与文件不一致 → 非零并列出问题（不代修）
cp "$LOG_TASK" "$LOG_PROJ/agent-workflow/tasks/dev/current/DEV-312.md"
if out="$( cd "$LOG_PROJ" && "$SKILLS_BIN" validate 2>&1 )"; then
  bad "D-216-t1 awf validate 未发现 README 索引不一致"
else
  case "$out" in
    *README\ 索引缺任务\ DEV-312*) ok "D-216-t1 awf validate README 索引不一致非零退出并列出问题" ;;
    *) bad "D-216-t1 awf validate README 索引问题未列出：$(printf '%s\n' "$out" | head -3)" ;;
  esac
fi
before_hash="$(ledger_hash "$LOG_PROJ")"
( cd "$LOG_PROJ" && "$SKILLS_BIN" validate >/dev/null 2>&1 ) || true
after_hash="$(ledger_hash "$LOG_PROJ")"
if [ "$before_hash" = "$after_hash" ]; then
  ok "D-216-t1 awf validate 有问题时也不修改文件"
else
  bad "D-216-t1 awf validate 有问题时修改了文件"
fi
rm -f "$LOG_PROJ/agent-workflow/tasks/dev/current/DEV-312.md"
( cd "$LOG_PROJ" && "$SKILLS_BIN" status >/dev/null )
if out="$( cd "$LOG_PROJ" && "$SKILLS_BIN" validate 2>&1 )"; then
  ok "D-216-t1 修复后 awf validate 恢复退出 0"
else
  bad "D-216-t1 修复后 awf validate 仍失败：$(printf '%s\n' "$out" | head -3)"
fi

# 31.10 骨架生成含 Execution Log 节：release-prep 任务 + 旧 todo 迁移任务
assert_grep '^### Execution Log$' "$REL/agent-workflow/tasks/dev/done/DEV-008.md" \
  "D-216-t1 release-prep 生成的任务骨架含 Execution Log 节"
assert_grep '^### Execution Log$' "$SKILLS_TPL/README.md" \
  "D-216-t1 任务块模板含 Execution Log 节"
cat > "$LOG_PROJ/agent-workflow/tasks/dev/todo.md" <<'D31B'
# 待开发

| 任务ID | 优先级 | 描述 | 登记日期 |
|--------|--------|------|----------|
| DEV-320 | P2 | 迁移骨架冒烟 | 2026-11-08 |
D31B
( cd "$LOG_PROJ" && "$SKILLS_BIN" status >/dev/null )
if [ -f "$LOG_PROJ/agent-workflow/tasks/dev/todo/DEV-320.md" ] \
  && grep -q '^### Execution Log$' "$LOG_PROJ/agent-workflow/tasks/dev/todo/DEV-320.md"; then
  ok "D-216-t1 旧 todo 迁移生成的骨架含 Execution Log 节"
else
  bad "D-216-t1 旧 todo 迁移骨架缺 Execution Log 节"
fi
rm -f "$LOG_PROJ/agent-workflow/tasks/dev/todo/DEV-320.md"

# 清理本次用例任务并刷新索引
rm -f "$LOG_TASK" "$DONE_TASK"
( cd "$LOG_PROJ" && "$SKILLS_BIN" status >/dev/null )

# 32. DEV-247：技能复盘提案台账 + dev/docs/release 收尾 skill-event
if [ "${SKILL_ONLY:-0}" = "0" ]; then
  assert_file "$KIT_DIR/agent-workflow/memory/skill-proposals.md" "DEV-247 提案台账存在"
  assert_grep 'SP-20261216-03' "$KIT_DIR/agent-workflow/memory/skill-proposals.md" "DEV-247 台账含 skill-usage 提案 ID"
  assert_grep 'SP-20261218-02' "$KIT_DIR/agent-workflow/memory/skill-proposals.md" "DEV-247 台账含提案台账 ID"
fi
assert_grep 'skill-proposals.md' "$SKILLS_DIR/skill-evolution/SKILL.md" "DEV-247 skill-evolution 引用提案台账"
for skill in dev docs release; do
  if grep -q "awf skill-event $skill --event complete" "$SKILLS_DIR/$skill/SKILL.md" \
     && grep -q -- '--event friction' "$SKILLS_DIR/$skill/SKILL.md"; then
    ok "DEV-247 $skill 收尾含 skill-event complete/friction"
  else
    bad "DEV-247 $skill 收尾缺 skill-event complete/friction"
  fi
done

# 33. DEV-248：多仓 Release tag 一致性检查脚本 + release 技能接入
if [ "${SKILL_ONLY:-0}" = "0" ]; then
  assert_file "$KIT_DIR/dsh-awf-dashboard/skills/release/scripts/check-release-tags.sh" \
    "DEV-248 多仓 tag 检查脚本存在"
  if [ -x "$KIT_DIR/dsh-awf-dashboard/skills/release/scripts/check-release-tags.sh" ]; then
    ok "DEV-248 多仓 tag 检查脚本可执行"
  else
    bad "DEV-248 多仓 tag 检查脚本不可执行"
  fi
  assert_file "$KIT_DIR/test/test_release_tags.sh" "DEV-248 tag 检查测试存在"
fi
assert_grep 'check-release-tags.sh' "$SKILLS_DIR/release/SKILL.md" \
  "DEV-248 release 技能引用 check-release-tags.sh"
assert_grep 'ls-remote' "$SKILLS_DIR/release/SKILL.md" \
  "DEV-248 release 技能要求 push 后远端核对"
if [ -f "$KIT_DIR/test/test_release_tags.sh" ]; then
  if out="$(bash "$KIT_DIR/test/test_release_tags.sh" 2>&1)"; then
    ok "DEV-248 多仓 tag 检查测试通过（$(printf '%s\n' "$out" | tail -1)）"
  else
    bad "DEV-248 多仓 tag 检查测试失败：$(printf '%s\n' "$out" | tail -3)"
  fi
fi


# 33.5 统一派发技能 agent-dispatch（awf-peer + claude-run + codex-run）
PEER_IMPL="$DISPATCH_SCRIPTS/awf-peer"
for _tool in awf-peer claude-run codex-run; do
  assert_file "$DISPATCH_SCRIPTS/$_tool" "agent-dispatch 脚本 $_tool 存在"
  if [ -x "$DISPATCH_SCRIPTS/$_tool" ]; then
    ok "agent-dispatch $_tool 可执行"
  else
    bad "agent-dispatch $_tool 不可执行"
  fi
done
peer_help="$("$PEER_IMPL" --help 2>&1 || true)"
for sub in list send wait read status role; do
  if printf '%s\n' "$peer_help" | grep -q "$sub"; then
    ok "awf-peer --help 含 $sub"
  else
    bad "awf-peer --help 缺 $sub"
  fi
done
if "$PEER_IMPL" send --help 2>&1 | grep -q -- '--worker'; then
  ok "awf-peer send --help 含 --worker 优先级路由"
else
  bad "awf-peer send --help 缺 --worker"
fi
if "$DISPATCH_SCRIPTS/claude-run" --help >/dev/null 2>&1; then
  ok "claude-run --help"
else
  bad "claude-run --help 失败"
fi
if "$DISPATCH_SCRIPTS/codex-run" -h >/dev/null 2>&1; then
  ok "codex-run -h"
else
  bad "codex-run -h 失败"
fi
if grep -q 'awf-peer' "$DISPATCH_SKILL_DIR/SKILL.md" \
   && grep -q 'claude-run' "$DISPATCH_SKILL_DIR/SKILL.md" \
   && grep -q 'codex-run' "$DISPATCH_SKILL_DIR/SKILL.md"; then
  ok "agent-dispatch 技能统一说明 awf-peer / claude-run / codex-run"
else
  bad "agent-dispatch 技能缺少统一派发说明"
fi
if [ "${SKILL_ONLY:-0}" = "0" ] && command -v node >/dev/null 2>&1; then
  if out="$(cd "$KIT_DIR/dsh-awf-dashboard" && node --test test/awf-peer.test.js 2>&1)"; then
    ok "awf-peer 测试通过（$(printf '%s\n' "$out" | grep -E '^ℹ pass ' | tail -1)）"
  else
    bad "awf-peer 测试失败：$(printf '%s\n' "$out" | tail -3)"
  fi
  if out="$(cd "$KIT_DIR/dsh-awf-dashboard" && node --test test/role-protocol.test.js 2>&1)"; then
    ok "DEV-263 角色协议（阻塞/提案 schema 与模板）测试通过（$(printf '%s\n' "$out" | grep -E '^ℹ pass ' | tail -1)）"
  else
    bad "DEV-263 角色协议测试失败：$(printf '%s\n' "$out" | tail -3)"
  fi
fi

# 34. DEV-249：OpenCode Desktop GUI 看板插件
if [ "${SKILL_ONLY:-0}" = "0" ]; then
  assert_file "$KIT_DIR/opencode-awf-dashboard/gui/plugin.toml" "DEV-249 OpenCode 插件 manifest 存在"
  assert_file "$KIT_DIR/opencode-awf-dashboard/gui/init.js" "DEV-249 OpenCode 插件入口存在"
  assert_file "$KIT_DIR/opencode-awf-dashboard/gui/ledger.js" "DEV-249 OpenCode 账本解析器存在"
  assert_file "$KIT_DIR/opencode-awf-dashboard/test/plugin.test.js" "DEV-249 OpenCode 插件测试存在"
  assert_grep 'id = "awf-dashboard"' "$KIT_DIR/opencode-awf-dashboard/gui/plugin.toml" "DEV-249 插件 id 正确"
  assert_grep 'contract = "1.22"' "$KIT_DIR/opencode-awf-dashboard/gui/plugin.toml" "DEV-249 插件 contract 1.22"
  if command -v node >/dev/null 2>&1; then
    if out="$(cd "$KIT_DIR/opencode-awf-dashboard" && node --test test/*.test.js 2>&1)"; then
      ok "DEV-249 OpenCode 插件测试通过（$(printf '%s\n' "$out" | grep -E '^ℹ pass ' | tail -1)）"
    else
      bad "DEV-249 OpenCode 插件测试失败：$(printf '%s\n' "$out" | tail -3)"
    fi
  else
    ok "DEV-249 未检测到 node，跳过 OpenCode 插件测试"
  fi
fi

# 35. DEV-256：一任务一 worktree 规范（写任务默认）
for f in \
  "$SKILLS_DIR/agent-dispatch/SKILL.md" \
  "$SKILLS_DIR/dev/SKILL.md" \
  "$SKILLS_DIR/team-flow/SKILL.md" \
  "$SKILLS_DIR/agent-workflow-scaffold/SKILL.md" \
  "$SKILLS_DIR/agent-workflow-scaffold/references/workflow-contract.md"; do
  assert_grep '一任务一 worktree' "$f" "DEV-256 $(basename "$f") 含一任务一 worktree 规范"
done
assert_grep 'feat/<任务ID>-<slug>' "$SKILLS_DIR/agent-dispatch/SKILL.md" "DEV-256 agent-dispatch 含任务分支命名"
assert_grep '【目标项目任务 ID】' "$SKILLS_DIR/agent-dispatch/SKILL.md" "DEV-256 派发任务包模板含目标项目任务 ID"
assert_grep '【回报】' "$SKILLS_DIR/agent-dispatch/SKILL.md" "DEV-256 派发任务包模板含回报要求"
assert_grep 'cwd 保持目标项目主目录' "$SKILLS_DIR/agent-dispatch/SKILL.md" "DEV-256 agent-dispatch 写 cwd 保持主目录"
assert_grep '不 push' "$SKILLS_DIR/dev/SKILL.md" "DEV-256 dev 技能写不 push"
assert_grep '纯查询 / 只读' "$SKILLS_DIR/dev/SKILL.md" "DEV-256 dev 技能写只读例外"
assert_grep '一任务一 worktree' "$SKILLS_TPL/AGENTS.md.tmpl" "DEV-256 AGENTS.md 模板含一任务一 worktree"
assert_grep '工作树隔离' "$SKILLS_TPL/README.md" "DEV-256 README 模板含工作树隔离"
assert_grep '一任务一 worktree' "$PROJ/AGENTS.md" "DEV-256 init 生成的新项目入口含一任务一 worktree"
assert_grep '一任务一 worktree' "$PROJ/agent-workflow/README.md" "DEV-256 init 生成的新项目 README 含一任务一 worktree"
if [ "${SKILL_ONLY:-0}" = "0" ]; then
  assert_grep '一任务一 worktree' "$KIT_DIR/AGENTS.md" "DEV-256 kit 自身 AGENTS.md 入口含一任务一 worktree"
  assert_grep '一任务一 worktree' "$KIT_DIR/agent-workflow/README.md" "DEV-256 kit 自身 README 含一任务一 worktree"
fi

# 36. DEV-256：链接 worktree 内 bootstrap / register 不把工会路径改成 worktree
if command -v git >/dev/null 2>&1; then
  WT_PROJ="$TMP/wtproj"
  WT_DIR="$TMP/wtproj-wt"
  "$SKILLS_BIN" init "$WT_PROJ" --name "worktree 守卫" --no-register >/dev/null 2>&1
  ( cd "$WT_PROJ" && "$SKILLS_BIN" register >/dev/null 2>&1 )
  git -C "$WT_PROJ" init -q >/dev/null 2>&1
  git -C "$WT_PROJ" add -A >/dev/null 2>&1
  git -C "$WT_PROJ" -c user.name=awf -c user.email=awf@example.invalid -c commit.gpgsign=false \
    commit -qm init >/dev/null 2>&1
  if git -C "$WT_PROJ" worktree add "$WT_DIR" -b feat/WT-1-probe >/dev/null 2>&1; then
    ( cd "$WT_DIR" && "$SKILLS_BIN" bootstrap >/dev/null 2>&1 ); rc=$?
    if [ "$rc" -eq 0 ] && grep -Fq "| $WT_PROJ |" "$DSH_AGENTS_HOME/projects.tsv" \
       && ! grep -Fq "$WT_DIR" "$DSH_AGENTS_HOME/projects.tsv"; then
      ok "DEV-256 worktree 内 bootstrap 保持工会主检出路径（exit=0）"
    else
      bad "DEV-256 worktree 内 bootstrap 保持工会主检出路径失败（exit=$rc）"
    fi
    ( cd "$WT_DIR" && "$SKILLS_BIN" register >/dev/null 2>&1 ); rc=$?
    if [ "$rc" -eq 0 ] && grep -Fq "| $WT_PROJ |" "$DSH_AGENTS_HOME/projects.tsv" \
       && ! grep -Fq "$WT_DIR" "$DSH_AGENTS_HOME/projects.tsv"; then
      ok "DEV-256 worktree 内 register 不把 worktree 改成工会路径（exit=0）"
    else
      bad "DEV-256 worktree 内 register 把工会路径改成了 worktree（exit=$rc）"
    fi
    # 旧登记路径失效时，链接 worktree 内 register 同样不得把 worktree 写进工会
    sed -i.bak "s#| $WT_PROJ |#| $WT_PROJ-gone |#" "$DSH_AGENTS_HOME/projects.tsv"
    ( cd "$WT_DIR" && "$SKILLS_BIN" register >/dev/null 2>&1 ); rc=$?
    if [ "$rc" -eq 0 ] && grep -Fq "| $WT_PROJ-gone |" "$DSH_AGENTS_HOME/projects.tsv" \
       && ! grep -Fq "$WT_DIR" "$DSH_AGENTS_HOME/projects.tsv"; then
      ok "DEV-256 已登记路径缺失时 worktree 内 register 仍不写工会（exit=0）"
    else
      bad "DEV-256 已登记路径缺失时 worktree 内 register 把 worktree 写进了工会（exit=$rc）"
    fi
  else
    bad "DEV-256 无法创建 git worktree（smoke 环境）"
  fi
  # 未登记的项目：链接 worktree 内 register 也不得新建工会登记
  WT_UNREG="$TMP/wtunreg"
  WT_UNREG_WT="$TMP/wtunreg-wt"
  "$SKILLS_BIN" init "$WT_UNREG" --name "worktree 未登记" --no-register >/dev/null 2>&1
  git -C "$WT_UNREG" init -q >/dev/null 2>&1
  git -C "$WT_UNREG" add -A >/dev/null 2>&1
  git -C "$WT_UNREG" -c user.name=awf -c user.email=awf@example.invalid -c commit.gpgsign=false \
    commit -qm init >/dev/null 2>&1
  if git -C "$WT_UNREG" worktree add "$WT_UNREG_WT" -b feat/WT-2-probe >/dev/null 2>&1; then
    ( cd "$WT_UNREG_WT" && "$SKILLS_BIN" register >/dev/null 2>&1 ); rc=$?
    if [ "$rc" -eq 0 ] && ! grep -Fq "$WT_UNREG_WT" "$DSH_AGENTS_HOME/projects.tsv"; then
      ok "DEV-256 未登记项目的链接 worktree 内 register 不写工会（exit=0）"
    else
      bad "DEV-256 未登记项目的链接 worktree 内 register 写了工会（exit=$rc）"
    fi
  else
    bad "DEV-256 无法创建未登记项目的 git worktree（smoke 环境）"
  fi
else
  ok "DEV-256 未检测到 git，跳过 worktree 守卫测试"
fi

# 37. DEV-257：验证 + 独立复核 PASS 后自动合入（无需老板 / Manager 再次确认）
for f in \
  "$SKILLS_DIR/dev/SKILL.md" \
  "$SKILLS_DIR/agent-dispatch/SKILL.md" \
  "$SKILLS_DIR/team-flow/SKILL.md" \
  "$SKILLS_DIR/agent-workflow-scaffold/SKILL.md" \
  "$SKILLS_DIR/agent-workflow-scaffold/references/workflow-contract.md" \
  "$SKILLS_DIR/release/SKILL.md" \
  "$SKILLS_TPL/AGENTS.md.tmpl" \
  "$SKILLS_TPL/README.md"; do
  assert_grep '验证 + 独立复核 PASS 后' "$f" "DEV-257 $(basename "$f") 写验证 + 独立复核 PASS 后合入"
  assert_grep '自动合入' "$f" "DEV-257 $(basename "$f") 写自动合入"
  if grep -qE '等老板 / Manager.*(明确确认|确认才)|验收通过并等|等明确确认|等确认再合入|明确说「合吧」|推送与合并由用户明确触发|不自动 push 或合并|不自行合并主分支|合并到主干或其他分支|合并.*必须由用户明确触发' "$f"; then
    bad "DEV-257 $(basename "$f") 仍要求等确认再合并"
  else
    ok "DEV-257 $(basename "$f") 无等确认再合并措辞"
  fi
done
assert_grep '验证 + 独立复核 PASS 后自动合入主分支并清理，无需老板 / Manager 再次确认' \
  "$SKILLS_DIR/agent-dispatch/SKILL.md" "DEV-257 派发任务包边界写明自动合入"
assert_grep '验证 + 独立复核 PASS 后' "$PROJ/AGENTS.md" "DEV-257 init 生成的入口含自动合入规则"
assert_grep '验证 + 独立复核 PASS 后' "$PROJ/agent-workflow/README.md" "DEV-257 init 生成的 README 含自动合入规则"
if [ "${SKILL_ONLY:-0}" = "0" ]; then
  assert_grep '验证 + 独立复核 PASS 后' "$KIT_DIR/AGENTS.md" "DEV-257 kit 入口含自动合入规则"
  assert_grep '验证 + 独立复核 PASS 后' "$KIT_DIR/agent-workflow/README.md" "DEV-257 kit README 含自动合入规则"
fi
# 生成物与 kit 入口同样不能残留旧的「合并等用户触发」措辞
for f in "$PROJ/AGENTS.md" "$PROJ/agent-workflow/README.md" "$KIT_DIR/AGENTS.md" "$KIT_DIR/agent-workflow/README.md"; do
  [ -f "$f" ] || continue
  if grep -qE '推送与合并由用户明确触发|不自动 push 或合并|不自行合并主分支|合并到主干或其他分支|合并.*必须由用户明确触发' "$f"; then
    bad "DEV-257 $(basename "$f") 生成物仍残留旧合并门禁"
  else
    ok "DEV-257 $(basename "$f") 生成物无旧合并门禁"
  fi
done

# 38. DEV-262：跨 worktree 原子任务号分配器 awf task-id + 重号门禁
assert_grep 'awf task-id' "$SKILLS_DIR/agent-workflow-scaffold/bin/awf" "DEV-262 awf 用法含 task-id"
assert_grep 'awf task-id' "$SKILLS_DIR/dev/SKILL.md" "DEV-262 dev 技能写 awf task-id"
assert_grep 'awf task-id' "$SKILLS_DIR/agent-dispatch/SKILL.md" "DEV-262 agent-dispatch 写 awf task-id"
assert_grep 'awf task-id' "$SKILLS_DIR/team-flow/SKILL.md" "DEV-262 team-flow 写 awf task-id"
assert_grep 'awf task-id' "$SKILLS_DIR/agent-workflow-scaffold/references/workflow-contract.md" "DEV-262 workflow-contract 写 awf task-id"
assert_grep 'awf task-id <type>' "$SKILLS_TPL/AGENTS.md.tmpl" "DEV-262 AGENTS 模板写 awf task-id"
assert_grep 'Manager 派发只给 Manager 跟踪票据号' "$SKILLS_DIR/agent-dispatch/SKILL.md" "DEV-262 agent-dispatch 写 Manager 不指定任务号"
if [ "${SKILL_ONLY:-0}" = "0" ]; then
  assert_grep 'awf task-id' "$KIT_DIR/agent-workflow/README.md" "DEV-262 kit README 写 awf task-id"
  assert_grep 'awf task-id' "$KIT_DIR/AGENTS.md" "DEV-262 kit 入口含 awf task-id"
fi
if command -v git >/dev/null 2>&1; then
  TID_PROJ="$TMP/tidproj"
  TID_WT="$TMP/tidproj-wt"
  "$SKILLS_BIN" init "$TID_PROJ" --name "任务号项目" --no-register >/dev/null 2>&1
  git -C "$TID_PROJ" init -q >/dev/null 2>&1
  git -C "$TID_PROJ" add -A >/dev/null 2>&1
  git -C "$TID_PROJ" -c user.name=awf -c user.email=awf@example.invalid -c commit.gpgsign=false \
    commit -qm init >/dev/null 2>&1
  tid_peek="$( cd "$TID_PROJ" && "$SKILLS_BIN" task-id --peek dev 2>/dev/null )"
  tid_peek2="$( cd "$TID_PROJ" && "$SKILLS_BIN" task-id --peek dev 2>/dev/null )"
  if [ "$tid_peek" = "DEV-001" ] && [ "$tid_peek2" = "DEV-001" ]; then
    ok "DEV-262 --peek 返回下一个号且不占号"
  else
    bad "DEV-262 --peek 异常（$tid_peek / $tid_peek2）"
  fi
  tid_1="$( cd "$TID_PROJ" && "$SKILLS_BIN" task-id dev 2>/dev/null )"
  tid_2="$( cd "$TID_PROJ" && "$SKILLS_BIN" task-id dev 2>/dev/null )"
  if [ "$tid_1" = "DEV-001" ] && [ "$tid_2" = "DEV-002" ]; then
    ok "DEV-262 task-id 按类型单调递增（DEV-001 → DEV-002）"
  else
    bad "DEV-262 task-id 递增异常（$tid_1 / $tid_2）"
  fi
  if git -C "$TID_PROJ" worktree add "$TID_WT" -b feat/WT-tidprobe >/dev/null 2>&1; then
    mkdir -p "$TID_WT/agent-workflow/tasks/dev/current"
    printf '## [DEV-050] 别处 worktree 占号\n\n### 下一步\n- probe\n' > "$TID_WT/agent-workflow/tasks/dev/current/DEV-050.md"
    tid_wt="$( cd "$TID_WT" && "$SKILLS_BIN" task-id --peek dev 2>/dev/null )"
    if [ "$tid_wt" = "DEV-051" ]; then
      ok "DEV-262 task-id 扫描别的 worktree 未提交账本（看见 DEV-050 → 发 DEV-051）"
    else
      bad "DEV-262 task-id 没看到别的 worktree 的号（得到 $tid_wt）"
    fi
    : > "$TMP/tid-par.out"
    for i in 1 2 3 4 5 6 7 8; do
      ( cd "$TID_PROJ" && "$SKILLS_BIN" task-id dev >> "$TMP/tid-par.out" 2>/dev/null ) &
    done
    wait 2>/dev/null || true
    tid_uniq="$(sort -u "$TMP/tid-par.out" | grep -c '^DEV-[0-9]*$' || true)"
    if [ "$tid_uniq" = "8" ] && [ "$(wc -l < "$TMP/tid-par.out" | tr -d ' ')" = "8" ]; then
      ok "DEV-262 8 进程并发 task-id 取号无重号（8 个唯一号）"
    else
      bad "DEV-262 并发 task-id 取号重号或失败（unique=$tid_uniq）"
    fi
    ( cd "$TID_PROJ" && "$SKILLS_BIN" task-id --claim DEV-200 >/dev/null 2>&1 ) || true
    tid_after_claim="$( cd "$TID_PROJ" && "$SKILLS_BIN" task-id --peek dev 2>/dev/null )"
    if [ "$tid_after_claim" = "DEV-201" ]; then
      ok "DEV-262 task-id --claim 登记已占用号（claim DEV-200 → peek DEV-201）"
    else
      bad "DEV-262 task-id --claim 未抬计数（得到 $tid_after_claim）"
    fi
    tid_bad="$( cd "$TID_PROJ" && "$SKILLS_BIN" task-id --claim 'DEV-abc' 2>&1 || true )"
    if printf '%s' "$tid_bad" | grep -q '任务号格式非法' && ! printf '%s' "$tid_bad" | grep -q 'unbound'; then
      ok "DEV-262 --claim 非法格式友好报错（全角括号不再 unbound variable）"
    else
      bad "DEV-262 --claim 非法格式报错异常（$tid_bad）"
    fi
    tid_c08="$( cd "$TID_PROJ" && "$SKILLS_BIN" task-id --claim DEV-08 2>&1 || true )"
    if printf '%s' "$tid_c08" | grep -q 'DEV-008'; then
      ok "DEV-262 --claim DEV-08 前导零归一为 DEV-008"
    else
      bad "DEV-262 --claim DEV-08 前导零异常（$tid_c08）"
    fi
    tid_gcd="$( cd "$TID_PROJ" && git rev-parse --git-common-dir 2>/dev/null || true )"
    case "$tid_gcd" in /*) ;; *) tid_gcd="$TID_PROJ/$tid_gcd" ;; esac
    tid_state_dir="$tid_gcd/awf-task-id"
    mkdir -p "$tid_state_dir/lock"
    touch -t 202601010000 "$tid_state_dir/lock"
    : > "$TMP/tid-stale.out"
    for i in 1 2 3 4 5 6 7 8; do
      ( cd "$TID_PROJ" && "$SKILLS_BIN" task-id dev >> "$TMP/tid-stale.out" 2>/dev/null ) &
    done
    wait 2>/dev/null || true
    tid_stale_uniq="$(sort -u "$TMP/tid-stale.out" | grep -c '^DEV-[0-9]*$' || true)"
    if [ "$tid_stale_uniq" = "8" ] && [ "$(wc -l < "$TMP/tid-stale.out" | tr -d ' ')" = "8" ] && [ ! -d "$tid_state_dir/lock" ]; then
      ok "DEV-262 stale 锁 + 8 并发取号无重号（原子接手，锁已清）"
    else
      bad "DEV-262 stale 锁并发取号失败（unique=$tid_stale_uniq lines=$(wc -l < "$TMP/tid-stale.out" | tr -d ' ')）"
    fi
    mkdir -p "$TID_PROJ/agent-workflow/tasks/dev/current"
    printf '## [DEV-070] 撞号 A\n\n| 字段 | 内容 |\n|---|---|\n| 状态 | active |\n| Owner | probe |\n| 路由 | light |\n\n### 下一步\n- probe\n' > "$TID_PROJ/agent-workflow/tasks/dev/current/DEV-070.md"
    cp "$TID_PROJ/agent-workflow/tasks/dev/current/DEV-070.md" "$TID_PROJ/agent-workflow/tasks/dev/current/DEV-071.md"
    tid_check="$( cd "$TID_PROJ" && "$SKILLS_BIN" check 2>&1 || true )"
    if printf '%s\n' "$tid_check" | grep -q '重复任务 ID：DEV-070' && printf '%s\n' "$tid_check" | grep -q 'awf task-id'; then
      ok "DEV-262 awf check 检出重复任务 ID 并给改号指引"
    else
      bad "DEV-262 awf check 未检出重复任务 ID"
    fi
    tid_val="$( cd "$TID_PROJ" && "$SKILLS_BIN" validate 2>&1 || true )"
    if printf '%s\n' "$tid_val" | grep -q '重复任务 ID：DEV-070'; then
      ok "DEV-262 awf validate 检出重复任务 ID"
    else
      bad "DEV-262 awf validate 未检出重复任务 ID"
    fi
    rm -f "$TID_PROJ/agent-workflow/tasks/dev/current/DEV-070.md" "$TID_PROJ/agent-workflow/tasks/dev/current/DEV-071.md"
    printf '## [DEV-073] 标题号\n\n### 下一步\n- probe\n' > "$TID_PROJ/agent-workflow/tasks/dev/current/DEV-072.md"
    tid_mis="$( cd "$TID_PROJ" && "$SKILLS_BIN" check 2>&1 || true )"
    if printf '%s\n' "$tid_mis" | grep -q '文件名与标题 ID 不一致：agent-workflow/tasks/dev/current/DEV-072.md'; then
      ok "DEV-262 awf check 检出文件名/标题 ID 不一致"
    else
      bad "DEV-262 awf check 未检出文件名/标题 ID 不一致"
    fi
    tid_val_mis="$( cd "$TID_PROJ" && "$SKILLS_BIN" validate 2>&1 || true )"
    tid_val_n="$(printf '%s\n' "$tid_val_mis" | grep -c '不一致' || true)"
    if [ "$tid_val_n" = "1" ]; then
      ok "DEV-262 awf validate 只报一次文件名/标题 ID 不一致"
    else
      bad "DEV-262 awf validate 文件名/标题 ID 不一致重复报（$tid_val_n 次）"
    fi
  else
    bad "DEV-262 无法创建 task-id 测试用 git worktree（smoke 环境）"
  fi
else
  ok "DEV-262 未检测到 git，跳过 task-id 行为测试"
fi

# 38. DEV-264：评审冻结基线 / merge 串行化 / awf overview
if command -v git >/dev/null 2>&1; then
  M264="$TMP/dev264proj"
  M264_WT="$TMP/dev264proj-wt"
  M264_WT2="$TMP/dev264proj-wt2"
  "$SKILLS_BIN" init "$M264" --name "DEV-264 merge" --no-register >/dev/null 2>&1
  git -C "$M264" init -q >/dev/null 2>&1
  cat > "$M264/agent-workflow/tasks/dev/current/DEV-601.md" <<'EOF'
## [DEV-601] 评审冻结测试

| 字段 | 内容 |
|------|------|
| 优先级 | P1 |
| 状态 | review |
| Owner | t9 |

### 目标
x

### 下一步
x

### Verification
- 2026-01-01 00:00 · PASS · exit=0 · 命令：true
  - 摘要：（DEV-264 用例桩：review 状态需有通过的校验记录）
EOF
  ( cd "$M264" && "$SKILLS_BIN" status >/dev/null )
  git -C "$M264" add -A >/dev/null 2>&1
  git -C "$M264" -c user.name=awf -c user.email=awf@example.invalid -c commit.gpgsign=false \
    commit -qm init >/dev/null 2>&1
  m264_check="$( cd "$M264" && "$SKILLS_BIN" check 2>&1 || true )"
  printf '%s\n' "$m264_check" | grep -q '未记录评审基线' \
    && ok "DEV-264 review 缺评审基线被 check 拦截" \
    || bad "DEV-264 review 缺评审基线未被 check 拦截"
  if ( cd "$M264" && "$SKILLS_BIN" review-baseline DEV-601 >/dev/null 2>&1 ) \
     && grep -qE '\| 评审基线 \| [0-9a-f]{7,40} \|' "$M264/agent-workflow/tasks/dev/current/DEV-601.md"; then
    ok "DEV-264 awf review-baseline 记录 评审基线 SHA"
  else
    bad "DEV-264 awf review-baseline 未记录 评审基线 SHA"
  fi
  m264_check="$( cd "$M264" && "$SKILLS_BIN" check 2>&1 || true )"
  printf '%s\n' "$m264_check" | grep -q '工作区有未提交改动' \
    && ok "DEV-264 review 基线后未 commit 被 check 拦截" \
    || bad "DEV-264 review 基线后未 commit 未被 check 拦截"
  git -C "$M264" add -A >/dev/null 2>&1
  git -C "$M264" -c user.name=awf -c user.email=awf@example.invalid -c commit.gpgsign=false \
    commit -qm "review baseline" >/dev/null 2>&1
  m264_check="$( cd "$M264" && "$SKILLS_BIN" check 2>&1 || true )"
  printf '%s\n' "$m264_check" | grep -q '工作区干净，基线后仅账本改动' \
    && ok "DEV-264 review 基线 commit 后 check 通过" \
    || bad "DEV-264 review 基线 commit 后 check 未通过"
  printf '\n' >> "$M264/AGENTS.md"
  m264_check="$( cd "$M264" && "$SKILLS_BIN" check 2>&1 || true )"
  printf '%s\n' "$m264_check" | grep -q '工作区有未提交改动' \
    && ok "DEV-264 review 工作区脏时 check 拦截" \
    || bad "DEV-264 review 工作区脏时 check 未拦截"
  git -C "$M264" checkout -- AGENTS.md
  printf '\n' >> "$M264/AGENTS.md"
  git -C "$M264" add -A >/dev/null 2>&1
  git -C "$M264" -c user.name=awf -c user.email=awf@example.invalid -c commit.gpgsign=false \
    commit -qm "post-baseline code change" >/dev/null 2>&1
  m264_check="$( cd "$M264" && "$SKILLS_BIN" check 2>&1 || true )"
  printf '%s\n' "$m264_check" | grep -q '之后还有非账本改动' \
    && ok "DEV-264 review 基线后非账本改动被 check 拦截" \
    || bad "DEV-264 review 基线后非账本改动未被 check 拦截"
  git -C "$M264" reset --hard HEAD~1 >/dev/null 2>&1

  if git -C "$M264" worktree add "$M264_WT" -b feat/DEV-601-x >/dev/null 2>&1; then
    ( cd "$M264_WT" && printf 'feature\n' > feat.txt && git add -A \
        && git -c user.name=awf -c user.email=awf@example.invalid -c commit.gpgsign=false \
             commit -qm feat >/dev/null 2>&1 )
    M264_FSHA="$( git -C "$M264_WT" rev-parse HEAD )"
    if ( cd "$M264" && "$SKILLS_BIN" merge-lock acquire --ttl 60 --task DEV-601 >/dev/null 2>&1 ); then
      ok "DEV-264 awf merge-lock acquire 成功"
    else
      bad "DEV-264 awf merge-lock acquire 失败"
    fi
    if ( cd "$M264" && "$SKILLS_BIN" merge-lock status --json ) | python3 -c 'import json,sys; d=json.load(sys.stdin); raise SystemExit(0 if d.get("locked") is True and isinstance(d.get("expires_epoch"), int) else 1)' 2>/dev/null; then
      ok "DEV-264 awf merge-lock status --json 持锁时是合法 JSON"
    else
      bad "DEV-264 awf merge-lock status --json 持锁时不是合法 JSON"
    fi
    if ( cd "$M264" && "$SKILLS_BIN" merge-lock acquire --ttl 60 >/dev/null 2>&1 ); then
      bad "DEV-264 锁被占用时第二次 acquire 仍成功"
    else
      ok "DEV-264 lock 互斥：第二次 acquire 被拒"
    fi
    ( cd "$M264" && "$SKILLS_BIN" merge-lock release >/dev/null 2>&1 ) || true
    if ( cd "$M264" && "$SKILLS_BIN" merge-lock status --json ) | grep -q '"locked":false'; then
      ok "DEV-264 awf merge-lock release 后解锁"
    else
      bad "DEV-264 awf merge-lock release 后未解锁"
    fi
    if ( cd "$M264" && "$SKILLS_BIN" merge-lock status --json ) | python3 -c 'import json,sys; d=json.load(sys.stdin); raise SystemExit(0 if d.get("locked") is False and d.get("expires_epoch") == 0 else 1)' 2>/dev/null; then
      ok "DEV-264 awf merge-lock status --json 无锁时是合法 JSON"
    else
      bad "DEV-264 awf merge-lock status --json 无锁时不是合法 JSON"
    fi
    M264_MOUT="$( cd "$M264" && "$SKILLS_BIN" merge feat/DEV-601-x --task DEV-601 --gate "true" --json 2>&1 || true )"
    if printf '%s' "$M264_MOUT" | grep -q '"ok":true'; then
      ok "DEV-264 awf merge 串行合入返回 ok:true"
    else
      bad "DEV-264 awf merge 串行合入失败：$M264_MOUT"
    fi
    if git -C "$M264" merge-base --is-ancestor "$M264_FSHA" HEAD; then
      ok "DEV-264 awf merge 后 feature commit 进入主分支"
    else
      bad "DEV-264 awf merge 后 feature commit 未进入主分支"
    fi
    [ ! -d "$M264_WT" ] && ok "DEV-264 awf merge 后清理 worktree" || bad "DEV-264 awf merge 后未清理 worktree"
    if git -C "$M264" show-ref --verify --quiet refs/heads/feat/DEV-601-x; then
      bad "DEV-264 awf merge 后未清理任务分支"
    else
      ok "DEV-264 awf merge 后清理任务分支"
    fi
    printf '%s' "$M264_MOUT" | grep -q '"cleaned":true' \
      && ok "DEV-264 awf merge --json 报告 cleaned:true" \
      || bad "DEV-264 awf merge --json 未报告 cleaned:true"

    # gate 失败：主分支 HEAD 回滚不变，worktree/分支保留
    if git -C "$M264" worktree add "$M264_WT2" -b feat/DEV-601-gatefail >/dev/null 2>&1; then
      ( cd "$M264_WT2" && printf 'gatefail\n' > gatefail.txt && git add -A \
          && git -c user.name=awf -c user.email=awf@example.invalid -c commit.gpgsign=false \
               commit -qm gatefail >/dev/null 2>&1 )
      M264_PRE="$( git -C "$M264" rev-parse HEAD )"
      if ( cd "$M264" && "$SKILLS_BIN" merge feat/DEV-601-gatefail --gate "false" --json >/dev/null 2>&1 ); then
        bad "DEV-264 awf merge gate 失败时仍退出 0"
      else
        ok "DEV-264 awf merge gate 失败时非零退出"
      fi
      if [ "$( git -C "$M264" rev-parse HEAD )" = "$M264_PRE" ]; then
        ok "DEV-264 awf merge gate 失败后主分支 HEAD 回滚"
      else
        bad "DEV-264 awf merge gate 失败后主分支 HEAD 未回滚"
      fi
      [ -d "$M264_WT2" ] && ok "DEV-264 awf merge gate 失败保留 worktree" || bad "DEV-264 awf merge gate 失败误删 worktree"
      git -C "$M264" worktree remove --force "$M264_WT2" >/dev/null 2>&1 || true
      git -C "$M264" branch -D feat/DEV-601-gatefail >/dev/null 2>&1 || true
    else
      bad "DEV-264 无法创建 gate 失败测试的 worktree"
    fi
  else
    bad "DEV-264 无法创建 merge 测试的 git worktree"
  fi

  if ( cd "$M264" && "$SKILLS_BIN" overview --no-peer ) | grep -q 'DEV-601'; then
    ok "DEV-264 awf overview 文本面板列出任务"
  else
    bad "DEV-264 awf overview 文本面板未列出任务"
  fi
  if ( cd "$M264" && "$SKILLS_BIN" overview --json --no-peer ) | grep -q '"tasks"'; then
    ok "DEV-264 awf overview --json 输出 tasks 结构"
  else
    bad "DEV-264 awf overview --json 缺 tasks 结构"
  fi
  ( cd "$M264" && "$SKILLS_BIN" overview --json --no-peer ) | grep -q '"worktrees"' \
    && ok "DEV-264 awf overview --json 含 worktrees 区块" \
    || bad "DEV-264 awf overview --json 缺 worktrees 区块"
  if ( cd "$M264" && "$SKILLS_BIN" overview --json --no-peer ) | python3 -c 'import json,sys; d=json.load(sys.stdin); raise SystemExit(0 if all(k in d for k in ("tasks","sessions","pools","worktrees","unmerged_branches","peer_tasks")) and isinstance(d["tasks"].get("review"), list) else 1)' 2>/dev/null; then
    ok "DEV-264 awf overview --json 可被严格 JSON 解析且顶层键齐全"
  else
    bad "DEV-264 awf overview --json 不是合法 JSON 或缺顶层键"
  fi
else
  ok "DEV-264 未检测到 git，跳过 review/merge/overview 测试"
fi



# 38. DEV-263：Worker 角色属性框架（worker_role: manager / worker / trigger）
D263="$TMP/dev263"
mkdir -p "$D263"

# 39.1 init --worker-role 写元数据；三种角色示例可初始化并通过 check
"$SKILLS_BIN" init "$D263/mgr" --name "角色管理器" --role "调度方" --worker-role manager >/dev/null 2>&1 || true
if grep -q '^worker_role: manager$' "$D263/mgr/agent-workflow/project.yaml" \
   && ( cd "$D263/mgr" && "$SKILLS_BIN" check ) >/dev/null 2>&1; then
  ok "DEV-263 init --worker-role manager 写入元数据且 check 通过"
else
  bad "DEV-263 manager 角色元数据/check 失败"
fi
"$SKILLS_BIN" init "$D263/wrk" --name "角色工人" --role "只开发" --worker-role worker >/dev/null 2>&1 || true
if grep -q '^worker_role: worker$' "$D263/wrk/agent-workflow/project.yaml" \
   && grep -q '^reports_to: manager$' "$D263/wrk/agent-workflow/project.yaml"; then
  ok "DEV-263 init --worker-role worker 默认 reports_to manager"
else
  bad "DEV-263 worker init 元数据缺失"
fi
"$SKILLS_BIN" init "$D263/trg" --name "角色触发" --role "只提案" --worker-role trigger >/dev/null 2>&1 || true
if grep -q '^worker_role: trigger$' "$D263/trg/agent-workflow/project.yaml" \
   && ( cd "$D263/trg" && "$SKILLS_BIN" check ) >/dev/null 2>&1; then
  ok "DEV-263 init --worker-role trigger 写入且 check 通过"
else
  bad "DEV-263 trigger 角色元数据/check 失败"
fi
# init 内部调用安装位置的 awf register（非 worktree 版）；再用本 worktree 的 awf register 重建工会索引验证角色类型列
( cd "$D263/trg" && "$SKILLS_BIN" register >/dev/null 2>&1 ) || true

if "$SKILLS_BIN" init "$D263/bad" --name "非法角色" --worker-role boss >/dev/null 2>&1; then
  bad "DEV-263 init 非法 --worker-role 应拒绝"
else
  ok "DEV-263 init 非法 --worker-role 拒绝"
fi

# 39.2 find / projects / 工会 展示角色类型（保留 role 描述）
find_out="$(cd "$D263" && "$SKILLS_BIN" find 角色管理器 2>&1 || true)"
if printf '%s\n' "$find_out" | awk -F'\t' 'NF==4 && $3=="调度方" && $4=="manager" {found=1} END{exit !found}'; then
  ok "DEV-263 find 四列：id/路径/role 描述/角色类型"
else
  bad "DEV-263 find 角色类型展示不符：$find_out"
fi
projects_out="$(cd "$D263" && "$SKILLS_BIN" projects 2>&1 || true)"
if printf '%s\n' "$projects_out" | grep -q '| 角色类型 | 角色描述 |' \
   && printf '%s\n' "$projects_out" | grep -q '| manager | 调度方 |'; then
  ok "DEV-263 awf projects 含角色类型列并保留角色描述"
else
  bad "DEV-263 awf projects 角色展示缺失"
fi
if [ -f "$DSH_AGENTS_HOME/AGENTS.md" ] \
   && grep -q '| 角色类型 |' "$DSH_AGENTS_HOME/AGENTS.md" \
   && grep -q '| trigger |' "$DSH_AGENTS_HOME/AGENTS.md"; then
  ok "DEV-263 工会索引展示角色类型"
else
  bad "DEV-263 工会索引未展示角色类型"
fi

# 39.3 未填 worker_role 默认 worker（兼容存量）：删掉字段，find / check 仍正常
"$SKILLS_BIN" init "$D263/legacy" --name "旧版工人" --id legacy-worker --role "旧项目" >/dev/null 2>&1 || true
grep -v -E '^(worker_role|reports_to):' "$D263/legacy/agent-workflow/project.yaml" > "$D263/legacy/agent-workflow/project.yaml.tmp"
mv "$D263/legacy/agent-workflow/project.yaml.tmp" "$D263/legacy/agent-workflow/project.yaml"
( cd "$D263/legacy" && "$SKILLS_BIN" bootstrap >/dev/null 2>&1 ) || true
if grep -q '^worker_role:' "$D263/legacy/agent-workflow/project.yaml"; then
  bad "DEV-263 legacy fixture 仍含 worker_role"
else
  legacy_out="$(cd "$D263" && "$SKILLS_BIN" find legacy-worker 2>&1 || true)"
  if printf '%s\n' "$legacy_out" | awk -F'\t' 'NF==4 && $4=="worker" {found=1} END{exit !found}' \
     && ( cd "$D263/legacy" && "$SKILLS_BIN" check ) >/dev/null 2>&1; then
    ok "DEV-263 未填 worker_role 的存量项目默认 worker 且 check 通过"
  else
    bad "DEV-263 未填 worker_role 兼容失败：$legacy_out"
  fi
fi

# 39.4 非法 worker_role：check 报错
printf '\nworker_role: boss\n' >> "$D263/legacy/agent-workflow/project.yaml"
if ( cd "$D263/legacy" && "$SKILLS_BIN" check ) 2>&1 | grep -q 'worker_role 非法'; then
  ok "DEV-263 非法 worker_role 被 awf check 拒绝"
else
  bad "DEV-263 非法 worker_role 未被 awf check 拒绝"
fi

# 39.5 awf-peer role 子命令 + 角色元数据解析
role_from_worker="$(cd "$D263/wrk" && "$DISPATCH_SCRIPTS/awf-peer" role --project "$D263/mgr" --json 2>&1 || true)"
if printf '%s' "$role_from_worker" | grep -q '"worker_role": "manager"' \
   && printf '%s' "$role_from_worker" | grep -q '"caller_worker_role": "worker"' \
   && printf '%s' "$role_from_worker" | grep -q '"dispatch_allowed": false'; then
  ok "DEV-263 awf-peer role 解析发起方/目标角色与 dispatch_allowed"
else
  bad "DEV-263 awf-peer role 输出不符：$role_from_worker"
fi
role_from_manager="$(cd "$D263/mgr" && "$DISPATCH_SCRIPTS/awf-peer" role --project "$D263/mgr" --json 2>&1 || true)"
if printf '%s' "$role_from_manager" | grep -q '"dispatch_allowed": true'; then
  ok "DEV-263 awf-peer role manager 发起方 dispatch_allowed=true"
else
  bad "DEV-263 awf-peer role manager 发起方未放行：$role_from_manager"
fi

# 39.6 角色协议模板 / schema 存在且为合法 JSON
ROLE_REF="$SKILLS_DIR/agent-workflow-scaffold/references"
assert_file "$ROLE_REF/role-protocol.md" "角色协议 role-protocol.md"
assert_file "$ROLE_REF/blocked-report.template.md" "阻塞报告模板"
assert_grep '\[阻塞\]' "$ROLE_REF/blocked-report.template.md" "阻塞报告模板含 [阻塞] 标题"
assert_grep '需谁决策' "$ROLE_REF/blocked-report.template.md" "阻塞报告模板含需谁决策"
assert_grep '问题（事实）' "$ROLE_REF/blocked-report.template.md" "阻塞报告模板含问题（事实）"
assert_grep '候选方案 / 建议' "$ROLE_REF/blocked-report.template.md" "阻塞报告模板含候选方案 / 建议"
assert_grep '升级门槛' "$ROLE_REF/blocked-report.template.md" "阻塞报告模板标明仅用于升级门槛"
assert_grep '协调分级' "$ROLE_REF/role-protocol.md" "角色协议含协调分级 / 升级门槛"
assert_grep '项目级 lead' "$ROLE_REF/role-protocol.md" "角色协议含项目级 lead / 整合 owner"
assert_grep '聚合为 digest' "$ROLE_REF/role-protocol.md" "角色协议含 Trigger 聚合 digest"
for _j in blocked-report.schema.json trigger-proposal.schema.json trigger-proposal.example.json; do
  if python3 -m json.tool "$ROLE_REF/$_j" >/dev/null 2>&1; then
    ok "DEV-263 $_j 是合法 JSON"
  else
    bad "DEV-263 $_j 非合法 JSON"
  fi
done
for _k in trigger_id dedupe_key raw_content expected_response_by suggestion; do
  if grep -q "\"$_k\"" "$ROLE_REF/trigger-proposal.schema.json"; then
    ok "DEV-263 Trigger 提案 schema 含 $_k"
  else
    bad "DEV-263 Trigger 提案 schema 缺 $_k"
  fi
done
for _k in aggregation risk auto_route; do
  if grep -q "\"$_k\"" "$ROLE_REF/trigger-proposal.schema.json"; then
    ok "DEV-263 Trigger 提案 schema 含 ${_k}（聚合 / 风险分级 / 自动路由）"
  else
    bad "DEV-263 Trigger 提案 schema 缺 $_k"
  fi
done
for _k in blocker_type facts ask_manager impact reported_to; do
  if grep -q "\"$_k\"" "$ROLE_REF/blocked-report.schema.json"; then
    ok "DEV-263 阻塞报告 schema 含 $_k"
  else
    bad "DEV-263 阻塞报告 schema 缺 $_k"
  fi
done

# 39.7 共享技能/模板/文档同步角色协议
role_docs="$SKILLS_DIR/agent-dispatch/SKILL.md $SKILLS_DIR/team-flow/SKILL.md $SKILLS_DIR/agent-workflow-scaffold/SKILL.md $SKILLS_DIR/agent-workflow-scaffold/references/workflow-contract.md $SKILLS_TPL/AGENTS.md.tmpl $SKILLS_TPL/README.md"
[ -f "$KIT_DIR/README.md" ] && role_docs="$role_docs $KIT_DIR/README.md"
for _f in $role_docs; do
  if grep -q 'worker_role' "$_f" && grep -q 'Trigger' "$_f" && grep -q '升级门槛' "$_f" && grep -q '项目级 lead' "$_f"; then
    ok "DEV-263 $(basename "$_f") 同步三类角色"
  else
    bad "DEV-263 $(basename "$_f") 未同步角色协议"
  fi
done
if [ "${SKILL_ONLY:-0}" = "0" ]; then
  assert_grep 'worker_role' "$KIT_DIR/AGENTS.md" "DEV-263 kit 入口含角色协议"
  assert_grep 'worker_role' "$KIT_DIR/agent-workflow/project.yaml" "DEV-263 kit project.yaml 标注 worker 角色"
fi
assert_grep 'worker_role' "$PROJ/AGENTS.md" "DEV-263 init 生成入口含角色协议（当前项目）"
assert_grep 'worker_role' "$PROJ/agent-workflow/README.md" "DEV-263 init 生成 README 含角色协议"


# 40. DEV-269：强制复核证据门禁（结构化复核记录）
if command -v git >/dev/null 2>&1; then
  M269="$TMP/dev269proj"
  "$SKILLS_BIN" init "$M269" --name "DEV-269 review" --no-register >/dev/null 2>&1
  git -C "$M269" init -q >/dev/null 2>&1
  M269_TASK="$M269/agent-workflow/tasks/dev/current/DEV-611.md"
  cat > "$M269_TASK" <<'EOF'
## [DEV-611] 复核证据门禁测试

| 字段 | 内容 |
|------|------|
| 优先级 | P1 |
| 状态 | review |
| Owner | t9 |
| 验证 | true |

### 目标
x

### 下一步
x

### Verification
- 2026-01-01 00:00 · PASS · exit=0 · 命令：true
  - 摘要：（DEV-269 用例桩）
EOF
  ( cd "$M269" && "$SKILLS_BIN" status >/dev/null )
  git -C "$M269" add -A >/dev/null 2>&1
  git -C "$M269" -c user.name=awf -c user.email=awf@example.invalid -c commit.gpgsign=false commit -qm init >/dev/null 2>&1
  M269_OLD="$( git -C "$M269" rev-parse HEAD )"
  ( cd "$M269" && "$SKILLS_BIN" review-baseline DEV-611 >/dev/null 2>&1 ) || true
  git -C "$M269" add -A >/dev/null 2>&1
  git -C "$M269" -c user.name=awf -c user.email=awf@example.invalid -c commit.gpgsign=false commit -qm baseline >/dev/null 2>&1
  M269_BASE="$( git -C "$M269" rev-parse HEAD )"
  cp "$M269_TASK" "$TMP/dev269-base.md"

  m269_append_block() {
    { printf '\n<!-- awf:review:begin -->\n```json\n'; cat "$1"; printf '\n```\n<!-- awf:review:end -->\n'; } >> "$M269_TASK"
  }
  m269_commit() {
    git -C "$M269" add -A >/dev/null 2>&1
    git -C "$M269" -c user.name=awf -c user.email=awf@example.invalid -c commit.gpgsign=false commit -qm "$1" >/dev/null 2>&1 || true
  }

  # 40.1 缺结构化复核记录 → check FAIL
  m269_check="$( cd "$M269" && "$SKILLS_BIN" check 2>&1 || true )"
  printf '%s\n' "$m269_check" | grep -q '缺少结构化复核记录' \
    && ok "DEV-269 review 缺结构化复核记录被 check 拦截" \
    || bad "DEV-269 review 缺结构化复核记录未被 check 拦截"

  # 40.1b 正文只是提到 awf:review:begin 字样（不是真正的 <!-- --> 块）→ 仍按「缺少结构化复核记录」拦截（DEV-269 自测误报回归）
  printf '\n正文示例：行内反引号里的 `<!-- awf:review:begin -->` 与 `<!-- awf:review:end -->` 字样只是提到，不算真正的复核块。\n' >> "$M269_TASK"
  m269_prose="$( cd "$M269" && "$SKILLS_BIN" check 2>&1 || true )"
  if printf '%s\n' "$m269_prose" | grep -q '缺少结构化复核记录' \
     && ! printf '%s\n' "$m269_prose" | grep -q '区块为空或不是合法 JSON'; then
    ok "DEV-269 正文提到 awf:review:begin 字样不被误判为复核块"
  else
    bad "DEV-269 正文提到 awf:review:begin 字样被误判：$(printf '%s\n' "$m269_prose" | grep -E '复核记录(区块|JSON)' | head -2)"
  fi
  cp "$TMP/dev269-base.md" "$M269_TASK"
  m269_commit "reset prose fixture"

  # 40.2 status=review 的 awf verify 也过证据门禁（非零 + 提示）
  if ( cd "$M269" && "$SKILLS_BIN" verify DEV-611 >"$TMP/dev269-verify.out" 2>&1 ); then
    bad "DEV-269 review 状态 verify 缺复核证据仍返回 0"
  else
    grep -q '复核证据门禁未通过' "$TMP/dev269-verify.out" \
      && ok "DEV-269 review 状态 verify 缺复核证据非零退出并提示" \
      || bad "DEV-269 review 状态 verify 缺复核证据未提示"
  fi
  cp "$TMP/dev269-base.md" "$M269_TASK"
  m269_commit "reset fixture"

  # 40.3 合法 PASS 复核记录 → check 通过
  cat > "$TMP/dev269-pass.json" <<EOF
{
  "reviewer": {"type": "subagent", "name": "reviewer-dev611", "session_id": "sess-611"},
  "implementer": "t9",
  "baseline": "$M269_OLD",
  "reviewed_sha": "$M269_OLD",
  "final_sha": "$M269_BASE",
  "verdict": "PASS",
  "time": "2026-12-26T08:35:00+08:00",
  "checks": [
    {"cmd": "awf check", "exit": 0, "summary": "exit 0，全部通过"}
  ],
  "findings": []
}
EOF
  m269_append_block "$TMP/dev269-pass.json"
  m269_commit "valid review record"
  m269_check="$( cd "$M269" && "$SKILLS_BIN" check 2>&1 || true )"
  printf '%s\n' "$m269_check" | grep -q '复核证据完整' \
    && ok "DEV-269 合法 PASS 结构化复核记录 check 通过" \
    || bad "DEV-269 合法 PASS 结构化复核记录 check 未通过"

  # 40.4 awf review-record --json / --display 可解析展示
  m269_rr="$( cd "$M269" && "$SKILLS_BIN" review-record DEV-611 --json 2>&1 || true )"
  if printf '%s' "$m269_rr" | grep -q '"verdict": "PASS"' \
     && printf '%s' "$m269_rr" | grep -q '"ok": true'; then
    ok "DEV-269 awf review-record --json 可解析并含门禁结果"
  else
    bad "DEV-269 awf review-record --json 输出不符：$m269_rr"
  fi
  m269_rrd="$( cd "$M269" && "$SKILLS_BIN" review-record DEV-611 2>&1 || true )"
  printf '%s\n' "$m269_rrd" | grep -q '复核记录 · DEV-611' \
    && printf '%s\n' "$m269_rrd" | grep -q 'verdict=PASS' \
    && ok "DEV-269 awf review-record 文本展示复核记录" \
    || bad "DEV-269 awf review-record 文本展示不符：$m269_rrd"

  # 40.5 awf overview 展示复核结论（JSON + 文本）
  m269_ov="$( cd "$M269" && "$SKILLS_BIN" overview --json --no-peer 2>&1 || true )"
  if printf '%s' "$m269_ov" | grep -q '"review_evidence"' \
     && printf '%s' "$m269_ov" | grep -q '"rounds": 1' \
     && printf '%s' "$m269_ov" | grep -q 'reviewer-dev611'; then
    ok "DEV-269 awf overview --json 含 review_evidence（rounds/verdict/reviewer）"
  else
    bad "DEV-269 awf overview --json 未含复核结论"
  fi
  m269_ovt="$( cd "$M269" && "$SKILLS_BIN" overview --no-peer 2>&1 || true )"
  printf '%s\n' "$m269_ovt" | grep -q '复核 1 轮 PASS reviewer-dev611' \
    && ok "DEV-269 awf overview 文本一行显示复核结论" \
    || bad "DEV-269 awf overview 文本未显示复核结论"

  # 40.6 各种非法复核记录 → 明确 FAIL
  python3 - "$TMP/dev269-pass.json" "$TMP" "$M269_BASE" "$M269_OLD" <<'PY'
import json, sys, os
tpl = json.load(open(sys.argv[1], encoding='utf-8'))
out, base, old = sys.argv[2], sys.argv[3], sys.argv[4]

def w(name, obj):
    with open(os.path.join(out, name), 'w', encoding='utf-8') as fh:
        json.dump(obj, fh, ensure_ascii=False)

a = json.loads(json.dumps(tpl)); a['reviewer']['name'] = 't9'; w('m269-bad-reviewer.json', a)
b = json.loads(json.dumps(tpl)); b['verdict'] = '需修改'; w('m269-bad-verdict.json', b)
c = json.loads(json.dumps(tpl)); c['findings'] = [{'id': 'F1', 'severity': 'blocking', 'status': 'open'}]; w('m269-bad-finding.json', c)
d = json.loads(json.dumps(tpl)); d['checks'] = []; w('m269-bad-checks.json', d)
e = json.loads(json.dumps(tpl)); e['baseline'] = base; e['reviewed_sha'] = base; w('m269-bad-baseline.json', e)
f = json.loads(json.dumps(tpl)); f['reviewer'] = {'type': 'subagent'}; w('m269-bad-reviewerid.json', f)
PY

  m269_case() {
    cp "$TMP/dev269-base.md" "$M269_TASK"
    m269_append_block "$1"
    m269_commit "review case $2"
    M269_OUT="$( cd "$M269" && "$SKILLS_BIN" check 2>&1 || true )"
    if printf '%s\n' "$M269_OUT" | grep -q "$3"; then
      ok "DEV-269 $2 → check FAIL"
    else
      bad "DEV-269 $2 未 FAIL（grep $3）"
    fi
  }
  m269_case "$TMP/m269-bad-reviewer.json" "reviewer==implementer" '与实现者相同'
  m269_case "$TMP/m269-bad-verdict.json" "verdict=需修改 未闭环" '复核未闭环'
  m269_case "$TMP/m269-bad-finding.json" "blocking finding 未闭环" 'blocking finding F1 未闭环'
  m269_case "$TMP/m269-bad-checks.json" "缺 checks（无独立重跑证据）" '缺少 checks'
  m269_case "$TMP/m269-bad-baseline.json" "baseline 与评审基线不一致" '与任务 评审基线'
  m269_case "$TMP/m269-bad-reviewerid.json" "reviewer 缺可识别标识" 'reviewer.name 或 reviewer.session_id'

  # 40.7 多轮修复后缺 old→new delta 复审 → FAIL
  cp "$TMP/dev269-base.md" "$M269_TASK"
  m269_append_block "$TMP/dev269-pass.json"
  sed 's/reviewer-dev611/reviewer-dev611-r2/' "$TMP/dev269-pass.json" > "$TMP/m269-pass-r2.json"
  m269_append_block "$TMP/m269-pass-r2.json"
  m269_commit "two rounds without delta"
  M269_OUT="$( cd "$M269" && "$SKILLS_BIN" check 2>&1 || true )"
  printf '%s\n' "$M269_OUT" | grep -q '缺少 delta' \
    && ok "DEV-269 多轮修复后缺 delta 复审 → check FAIL" \
    || bad "DEV-269 多轮修复后缺 delta 复审未 FAIL"

  # 40.8 JSON 非法 → FAIL
  cp "$TMP/dev269-base.md" "$M269_TASK"
  printf '\n<!-- awf:review:begin -->\n```json\n{not json\n```\n<!-- awf:review:end -->\n' >> "$M269_TASK"
  m269_commit "bad json"
  M269_OUT="$( cd "$M269" && "$SKILLS_BIN" check 2>&1 || true )"
  printf '%s\n' "$M269_OUT" | grep -q '复核记录 JSON 解析失败' \
    && ok "DEV-269 复核记录 JSON 非法 → check FAIL" \
    || bad "DEV-269 复核记录 JSON 非法未 FAIL"

  # 40.9 done 门禁：完成日期 >= SINCE 的 done 任务也必须有结构化复核记录
  cp "$TMP/dev269-base.md" "$M269_TASK"
  m269_append_block "$TMP/dev269-pass.json"
  m269_commit "restore valid review record"
  M269_DONE="$M269/agent-workflow/tasks/dev/done/DEV-612.md"
  cat > "$M269_DONE" <<EOF
## [DEV-612] done 复核证据门禁测试

| 字段 | 内容 |
|------|------|
| 优先级 | P1 |
| 状态 | done |
| Owner | t9 |
| 完成日期 | 2026-12-28 |
| 评审基线 | $M269_BASE |
EOF
  ( cd "$M269" && "$SKILLS_BIN" status >/dev/null 2>&1 ) || true
  m269_commit "done fixture"
  M269_OUT="$( cd "$M269" && "$SKILLS_BIN" check 2>&1 || true )"
  printf '%s\n' "$M269_OUT" | grep -q 'DEV-612.*缺少结构化复核记录' \
    && ok "DEV-269 生效日后的 done 任务缺复核记录 → check FAIL" \
    || bad "DEV-269 done 任务缺复核记录未 FAIL"

  M269_DHEAD="$( git -C "$M269" rev-parse HEAD )"
  cat > "$TMP/dev269-done.json" <<EOF
{
  "reviewer": {"type": "subagent", "name": "reviewer-dev612", "session_id": "sess-612"},
  "implementer": "t9",
  "baseline": "$M269_BASE",
  "reviewed_sha": "$M269_BASE",
  "final_sha": "$M269_DHEAD",
  "verdict": "PASS",
  "time": "2026-12-28T10:00:00+08:00",
  "checks": [{"cmd": "awf check", "exit": 0, "summary": "exit 0"}],
  "findings": []
}
EOF
  { printf '\n<!-- awf:review:begin -->\n```json\n'; cat "$TMP/dev269-done.json"; printf '\n```\n<!-- awf:review:end -->\n'; } >> "$M269_DONE"
  m269_commit "done valid record"
  M269_OUT="$( cd "$M269" && "$SKILLS_BIN" check 2>&1 || true )"
  if printf '%s\n' "$M269_OUT" | grep -q '复核证据完整' && ! printf '%s\n' "$M269_OUT" | grep -q '^FAIL'; then
    ok "DEV-269 done 任务带合法复核记录 check 通过"
  else
    bad "DEV-269 done 任务带合法复核记录 check 未通过：$(printf '%s\n' "$M269_OUT" | grep '^FAIL' | head -3)"
  fi
fi

printf '\n通过 %d 项，失败 %d 项\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
