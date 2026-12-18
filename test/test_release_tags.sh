#!/usr/bin/env bash
# DEV-248：测试多仓 Release tag 一致性检查脚本（只读、临时仓库）
set -u

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
SCRIPT="$ROOT/dsh-awf-dashboard/skills/release/scripts/check-release-tags.sh"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/awf-release-tags.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

pass=0
fail=0
ok() { pass=$((pass + 1)); printf 'ok    %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf 'FAIL  %s\n' "$1"; }

make_repo() {
  local d="$1" n="$2"
  mkdir -p "$d"
  git -C "$d" init -q
  git -C "$d" config user.email "test@example.com"
  git -C "$d" config user.name "Test"
  printf '%s\n' "$n" > "$d/README.md"
  git -C "$d" add README.md
  git -C "$d" commit -q -m "init $n"
  git -C "$d" tag -a v1.0.0 -m "release v1.0.0"
  git init -q --bare "$TMP/$n-remote.git"
  git -C "$d" remote add origin "$TMP/$n-remote.git"
  git -C "$d" push -q --tags origin
}

make_repo "$TMP/a" a
make_repo "$TMP/b" b
A="$TMP/a"
B="$TMP/b"
ASHA="$(git -C "$A" rev-parse --short=8 HEAD)"
BSHA="$(git -C "$B" rev-parse --short=8 HEAD)"

if [ ! -x "$SCRIPT" ]; then
  bad "check-release-tags.sh 不可执行"
else
  ok "check-release-tags.sh 可执行"
fi

if bash "$SCRIPT" v1.0.0 --repo "$A=$ASHA" --repo "$B=$BSHA" > "$TMP/out1" 2>&1; then
  ok "本地 tag + expected 匹配"
else
  bad "本地 tag + expected 匹配 (rc=$?)"; cat "$TMP/out1"
fi

if bash "$SCRIPT" v1.0.0 --repo "$A=$ASHA" --repo "$B=$BSHA" --remote > "$TMP/out2" 2>&1; then
  ok "remote tag 与本地一致"
else
  bad "remote tag 与本地一致 (rc=$?)"; cat "$TMP/out2"
fi

if bash "$SCRIPT" v1.0.0 --repo "$A=deadbeef" --repo "$B=$BSHA" > "$TMP/out3" 2>&1; then
  bad "expected 不匹配应失败"
else
  ok "expected 不匹配返回非 0"
fi

if bash "$SCRIPT" v9.9.9 --repo "$A" --repo "$B" > "$TMP/out4" 2>&1; then
  bad "缺 tag 应失败"
else
  ok "缺 tag 返回非 0"
fi

printf '# comment\n%s=%s\n%s=%s\n' "$A" "$ASHA" "$B" "$BSHA" > "$TMP/manifest.txt"
if bash "$SCRIPT" v1.0.0 --manifest "$TMP/manifest.txt" > "$TMP/out5" 2>&1; then
  ok "manifest 读取"
else
  bad "manifest 读取 (rc=$?)"; cat "$TMP/out5"
fi

printf '通过 %d 项，失败 %d 项\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
