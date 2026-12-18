#!/usr/bin/env bash
# 多仓 Release tag 一致性检查（只读）
# 用法：
#   check-release-tags.sh <tag> --repo <path>[=<expected-sha>] [--repo ...]
#                        [--manifest <file>] [--remote]
# manifest 每行：<path>[=<expected-sha>]，# 开头为注释。
# 只读检查：所有仓库都有该 tag；若给了 expected，本地 tag 必须指向它；
# 加 --remote 时再比 git ls-remote origin 的 tag 是否与本地 tag 一致。
set -u

usage() {
  sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'
}

TAG=""
REMOTE=0
MANIFEST=""
REPOS=()

add_repo() {
  REPOS+=("$1")
}

load_manifest() {
  local file="$1" line
  if [ ! -f "$file" ]; then
    printf 'ERROR: manifest 不存在: %s\n' "$file" >&2
    exit 2
  fi
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%%#*}"
    line="$(printf '%s' "$line" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"
    [ -n "$line" ] || continue
    add_repo "$line"
  done < "$file"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --repo)
      [ $# -ge 2 ] || { usage >&2; exit 2; }
      add_repo "$2"; shift 2 ;;
    --manifest)
      [ $# -ge 2 ] || { usage >&2; exit 2; }
      MANIFEST="$2"; shift 2 ;;
    --remote)
      REMOTE=1; shift ;;
    -h|--help)
      usage; exit 0 ;;
    -*)
      printf 'ERROR: 未知参数 %s\n' "$1" >&2; usage >&2; exit 2 ;;
    *)
      if [ -n "$TAG" ]; then
        printf 'ERROR: 多余参数 %s\n' "$1" >&2; usage >&2; exit 2
      fi
      TAG="$1"; shift ;;
  esac
done

if [ -z "$TAG" ]; then
  usage >&2; exit 2
fi
if ! git check-ref-format "refs/tags/$TAG" >/dev/null 2>&1; then
  printf 'ERROR: 非法 tag: %s\n' "$TAG" >&2; exit 2
fi
if [ -n "$MANIFEST" ]; then
  load_manifest "$MANIFEST"
fi
if [ "${#REPOS[@]}" -eq 0 ]; then
  printf 'ERROR: 至少需要一个 --repo 或 --manifest\n' >&2
  usage >&2; exit 2
fi

total=0
ok=0
failed=0
printf 'tag: %s\n' "$TAG"
printf '%-30s %-10s %-10s %-10s %s\n' "repo" "local" "expected" "remote" "result"

for entry in "${REPOS[@]}"; do
  total=$((total + 1))
  path="${entry%%=*}"
  expected=""
  case "$entry" in
    *=*) expected="${entry#*=}" ;;
  esac
  name="$(basename "$path")"
  result="ok"
  detail=""

  if [ ! -d "$path" ] || ! git -C "$path" rev-parse --git-dir >/dev/null 2>&1; then
    printf '%-30s %-10s %-10s %-10s %s\n' "$name" "-" "-" "-" "FAIL: not a git repo ($path)"
    failed=$((failed + 1)); continue
  fi

  local_sha="$(git -C "$path" rev-parse -q --verify "refs/tags/$TAG^{commit}" 2>/dev/null)"
  local_short="${local_sha:0:8}"
  [ -n "$local_short" ] || local_short="-"

  if [ -z "$local_sha" ]; then
    result="FAIL: tag missing"
    printf '%-30s %-10s %-10s %-10s %s\n' "$name" "-" "-" "-" "$result"
    failed=$((failed + 1)); continue
  fi

  if [ -n "$expected" ]; then
    exp_sha="$(git -C "$path" rev-parse -q --verify "${expected}^{commit}" 2>/dev/null)"
    if [ -z "$exp_sha" ]; then
      result="FAIL: expected not found"
    elif [ "$exp_sha" != "$local_sha" ]; then
      result="FAIL: tag moved"
      detail="expected=${exp_sha:0:8}"
    else
      detail="expected=${exp_sha:0:8}"
    fi
  fi

  remote_short="-"
  if [ "$REMOTE" -eq 1 ] && [ "$result" = "ok" ]; then
    remote_lines="$(git -C "$path" ls-remote origin "refs/tags/$TAG" "refs/tags/$TAG^{}" 2>/dev/null)"
    remote_rc=$?
    if [ "$remote_rc" -ne 0 ]; then
      result="FAIL: remote error"
    else
      remote_sha="$(printf '%s\n' "$remote_lines" | awk '$2 ~ /\^\{\}$/ {print $1; exit}')"
      [ -n "$remote_sha" ] || remote_sha="$(printf '%s\n' "$remote_lines" | awk 'NR==1{print $1}')"
      remote_short="${remote_sha:0:8}"
      [ -n "$remote_short" ] || remote_short="-"
      if [ -z "$remote_sha" ]; then
        result="FAIL: remote tag missing"
      elif [ "$remote_sha" != "$local_sha" ]; then
        result="FAIL: remote drift"
      fi
    fi
  fi

  if [ "$result" = "ok" ]; then
    ok=$((ok + 1))
    printf '%-30s %-10s %-10s %-10s %s\n' "$name" "$local_short" "${detail#expected=}" "$remote_short" "ok"
  else
    failed=$((failed + 1))
    if [ -n "$detail" ]; then
      printf '%-30s %-10s %-10s %-10s %s (%s)\n' "$name" "$local_short" "${detail#expected=}" "$remote_short" "$result" "$detail"
    else
      printf '%-30s %-10s %-10s %-10s %s\n' "$name" "$local_short" "-" "$remote_short" "$result"
    fi
  fi
done

if [ "$failed" -eq 0 ]; then
  printf 'PASS: %d/%d repos have tag %s%s\n' "$ok" "$total" "$TAG" "$([ "$REMOTE" -eq 1 ] && echo ' and match origin' || true)"
  exit 0
fi
printf 'FAIL: %d/%d repos failed for tag %s\n' "$failed" "$total" "$TAG"
exit 1
