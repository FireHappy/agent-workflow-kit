#!/usr/bin/env bash
# 单台验证设备的互斥锁（跨仓库、跨会话）。
#
# 背景：开发可以并行，但验证机只有一台（例如 Station3 = 192.168.3.102）。
# 谁在跑真机验证，谁就持有该设备的锁；其它任务必须等锁释放，避免互相抢设备造成假失败。
#
# 用法：
#   device-lock.sh status [<device>]                 # 看当前谁持有（0 FREE / 1 STALE / 2 LOCKED）
#   device-lock.sh acquire <device> [--task DEV-1] [--ttl 1800] [--note "..."]
#   device-lock.sh renew   <device> [--ttl 1800]     # 长任务续租（已过期的锁拒绝续租）
#   device-lock.sh release <device>                  # 结束验证必须释放
#   device-lock.sh wait    <device> [--timeout 1800] [--task ID] [--ttl 1800] [--note "..."]
#   device-lock.sh selftest                          # 自检（临时 DSH_HOME，不碰真实锁）
#
# 退出码：0 成功/FREE（acquire 成功、status 空闲）；1 参数或环境错误（含 status=STALE）；
#         2 被占用/冲突（status=LOCKED、acquire 抢不到、wait 超时）。
#
# 设备名只允许字母、数字与 . _ -，建议用稳定的逻辑名：station3 / naboo-device / station3-usb。
# 锁目录：${DSH_HOME:-$HOME/.dsh}/locks
# TTL 默认 1800s（DEVICE_LOCK_TTL 覆盖），wait 轮询 15s（DEVICE_LOCK_POLL 覆盖）。
set -uo pipefail

LOCK_HOME="${DSH_HOME:-$HOME/.dsh}"
LOCK_DIR="$LOCK_HOME/locks"
DEFAULT_TTL="${DEVICE_LOCK_TTL:-1800}"
POLL="${DEVICE_LOCK_POLL:-15}"
SELF="$(cd "$(dirname "$0")" 2>/dev/null && pwd)/$(basename "$0")"

die() { echo "device-lock: $*" >&2; exit 1; }
now() { date +%s; }

valid_dev() { # valid_dev <device>：非空且只含 [A-Za-z0-9._-]
  case "${1:-}" in
    ""|*[!A-Za-z0-9._-]*) return 1 ;;
  esac
  return 0
}

valid_ttl() { # valid_ttl <秒>：正整数
  case "${1:-}" in
    ""|*[!0-9]*) return 1 ;;
  esac
  [ "$1" -gt 0 ]
}

is_stale() { # is_stale <lockdir> -> 0 stale
  local d="$1" exp
  exp="$(awk -F= '/^expires=/{print $2; exit}' "$d/meta" 2>/dev/null)"
  case "${exp:-}" in
    ""|*[!0-9]*) return 0 ;;            # 无 meta 或 meta 损坏视为脏锁
  esac
  [ "$exp" -lt "$(now)" ]
}

holder_line() { # holder_line <lockdir>
  local d="$1"
  awk -F= '/^(owner|host|task|note|since|expires)=/{printf "%s=%s ", $1, $2}' "$d/meta" 2>/dev/null
}

status_one() { # status_one <device>：0 FREE / 1 STALE / 2 LOCKED
  local dev="$1" d="$LOCK_DIR/$dev.lock"
  if [ -d "$d" ]; then
    if is_stale "$d"; then
      echo "[$dev] STALE（可抢）：$(holder_line "$d")"
      return 1
    fi
    echo "[$dev] LOCKED：$(holder_line "$d")"
    return 2
  fi
  echo "[$dev] FREE"
  return 0
}

cmd_status() {
  local dev="${1:-}"
  if [ -n "$dev" ]; then
    valid_dev "$dev" || die "设备名不合法（只允许字母数字 . _ -）：$dev"
    mkdir -p "$LOCK_DIR"
    status_one "$dev"; return $?
  fi
  mkdir -p "$LOCK_DIR"
  local found=0 rc=0 v
  for d in "$LOCK_DIR"/*.lock; do
    [ -d "$d" ] || continue
    found=1
    local name; name="$(basename "$d" .lock)"
    status_one "$name"
    v=$?
    [ "$v" -gt "$rc" ] && rc="$v"
  done
  [ "$found" -eq 0 ] && echo "（无任何设备锁）"
  return "$rc"
}

cmd_acquire() {
  local dev="${1:-}"; shift || true
  local task="" ttl="$DEFAULT_TTL" note=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --task) task="${2:-}"; shift 2 ;;
      --ttl)  ttl="${2:-}"; shift 2 ;;
      --note) note="${2:-}"; shift 2 ;;
      *) die "未知参数：$1" ;;
    esac
  done
  valid_dev "$dev" || die "用法：device-lock.sh acquire <device> [--task ID] [--ttl 秒]（设备名只允许字母数字 . _ -）"
  valid_ttl "$ttl" || die "--ttl 必须是正整数秒：$ttl"
  mkdir -p "$LOCK_DIR"
  local d="$LOCK_DIR/$dev.lock"

  if [ -d "$d" ]; then
    if is_stale "$d"; then
      # 用 mv 原子挪走再删：两个进程同时回收时只有一个能成功，避免删掉对方刚建的锁
      local grave="$LOCK_DIR/.stale-$dev.$$"
      if mv "$d" "$grave" 2>/dev/null; then
        echo "device-lock: 回收过期锁 $(holder_line "$grave")" >&2
        rm -rf "$grave"
      else
        echo "device-lock: [$dev] 过期锁正被其他进程回收，请重试" >&2
        return 2
      fi
    else
      echo "device-lock: [$dev] 正被占用：$(holder_line "$d")" >&2
      return 2
    fi
  fi

  if ! mkdir "$d" 2>/dev/null; then
    echo "device-lock: [$dev] 抢占失败（别人刚拿到）" >&2
    return 2
  fi
  cat > "$d/meta" <<EOF
owner=${AWF_OWNER:-${USER:-unknown}}
host=$(hostname -s)
task=${task}
note=${note}
since=$(now)
expires=$(( $(now) + ttl ))
EOF
  echo "device-lock: [$dev] ACQUIRED $(holder_line "$d")"
}

cmd_renew() {
  local dev="${1:-}"; shift || true
  local ttl="$DEFAULT_TTL"
  while [ $# -gt 0 ]; do
    case "$1" in
      --ttl) ttl="${2:-}"; shift 2 ;;
      *) die "未知参数：$1" ;;
    esac
  done
  valid_dev "$dev" || die "用法：device-lock.sh renew <device> [--ttl 秒]"
  valid_ttl "$ttl" || die "--ttl 必须是正整数秒：$ttl"
  local d="$LOCK_DIR/$dev.lock"
  [ -d "$d" ] || die "[$dev] 未被锁定，无法续租"
  if is_stale "$d"; then
    die "[$dev] 锁已过期（$(holder_line "$d")），不能续租；请重新 acquire"
  fi
  # 注意：awk 变量不能叫 exp（macOS awk 把 exp 当内建函数，值会变成 1）
  awk -v newexp=$(( $(now) + ttl )) '
    /^expires=/{print "expires=" newexp; next} {print}
  ' "$d/meta" > "$d/meta.tmp" && mv "$d/meta.tmp" "$d/meta" || die "[$dev] 续租写入失败"
  echo "device-lock: [$dev] RENEWED $(holder_line "$d")"
}

cmd_release() {
  local dev="${1:-}"
  valid_dev "$dev" || die "用法：device-lock.sh release <device>"
  local d="$LOCK_DIR/$dev.lock"
  [ -d "$d" ] || { echo "device-lock: [$dev] 本来就没锁"; return 0; }
  rm -rf "$d"
  echo "device-lock: [$dev] RELEASED"
}

cmd_wait() {
  local dev="${1:-}"; shift || true
  local timeout=1800 task="${AWF_TASK:-}" ttl="$DEFAULT_TTL" note=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --timeout) timeout="${2:-}"; shift 2 ;;
      --task) task="${2:-}"; shift 2 ;;
      --ttl) ttl="${2:-}"; shift 2 ;;
      --note) note="${2:-}"; shift 2 ;;
      *) die "未知参数：$1" ;;
    esac
  done
  valid_dev "$dev" || die "用法：device-lock.sh wait <device> [--timeout 秒]"
  valid_ttl "$ttl" || die "--ttl 必须是正整数秒：$ttl"
  case "${timeout:-}" in ""|*[!0-9]*) die "--timeout 必须是非负整数秒：$timeout" ;; esac
  case "${POLL:-}" in ""|*[!0-9]*) die "DEVICE_LOCK_POLL 必须是正整数秒：$POLL" ;; esac
  [ "$POLL" -gt 0 ] || die "DEVICE_LOCK_POLL 必须大于 0"

  local start; start="$(now)"
  local rc
  while :; do
    cmd_acquire "$dev" --task "$task" --ttl "$ttl" --note "$note" >/dev/null 2>&1
    rc=$?
    if [ "$rc" -eq 0 ]; then
      echo "device-lock: [$dev] 等到了，已持有 $(holder_line "$LOCK_DIR/$dev.lock")"
      return 0
    fi
    [ "$rc" -ne 2 ] && die "[$dev] acquire 失败（rc=$rc）"
    if [ $(( $(now) - start )) -ge "$timeout" ]; then
      echo "device-lock: [$dev] 等待超时（${timeout}s），仍被占用：$(holder_line "$LOCK_DIR/$dev.lock")" >&2
      return 2
    fi
    echo "device-lock: [$dev] 被占用，${POLL}s 后重试：$(holder_line "$LOCK_DIR/$dev.lock")" >&2
    sleep "$POLL"
  done
}

cmd_selftest() {
  local tmp; tmp="$(mktemp -d "${TMPDIR:-/tmp}/device-lock-selftest.XXXXXX")" || die "mktemp 失败"
  trap 'rm -rf "${tmp:-}"' EXIT   # EXIT trap 在全局作用域执行，局部变量要兜底
  local dev="selftest-host" fail=0 rc
  check() { # check <说明> <实际 rc> <期望 rc>
    if [ "$2" -eq "$3" ]; then
      printf '  ok   %s（rc=%s）\n' "$1" "$2"
    else
      printf '  FAIL %s（rc=%s，期望 %s）\n' "$1" "$2" "$3"
      fail=$((fail + 1))
    fi
  }

  echo "== device-lock selftest（临时锁目录：$tmp/locks）=="
  DSH_HOME="$tmp" "$SELF" acquire "$dev" --task SELFTEST --ttl 60 >/dev/null 2>&1
  rc=$?; check "acquire" "$rc" 0
  DSH_HOME="$tmp" "$SELF" status "$dev" >/dev/null 2>&1
  rc=$?; check "status=LOCKED" "$rc" 2
  DSH_HOME="$tmp" "$SELF" acquire "$dev" --ttl 60 >/dev/null 2>&1
  rc=$?; check "冲突 acquire" "$rc" 2
  DSH_HOME="$tmp" "$SELF" renew "$dev" --ttl 60 >/dev/null 2>&1
  rc=$?; check "renew" "$rc" 0
  local exp
  exp="$(awk -F= '/^expires=/{print $2; exit}' "$tmp/locks/$dev.lock/meta")"
  [ "${exp:-0}" -ge $(( $(now) + 50 )) ]; rc=$?
  check "renew 真的延长了 expires" "$rc" 0
  DSH_HOME="$tmp" "$SELF" release "$dev" >/dev/null 2>&1
  rc=$?; check "release" "$rc" 0
  DSH_HOME="$tmp" "$SELF" status "$dev" >/dev/null 2>&1
  rc=$?; check "release 后 status=FREE" "$rc" 0
  DSH_HOME="$tmp" "$SELF" wait "$dev" --timeout 1 --ttl 60 >/dev/null 2>&1
  rc=$?; check "wait 空闲即刻获取" "$rc" 0
  DSH_HOME="$tmp" "$SELF" release "$dev" >/dev/null 2>&1

  mkdir -p "$tmp/locks/$dev.lock"
  printf 'owner=stale\nhost=h\ntask=\nnote=\nsince=1\nexpires=1\n' > "$tmp/locks/$dev.lock/meta"
  DSH_HOME="$tmp" "$SELF" status "$dev" >/dev/null 2>&1
  rc=$?; check "过期锁 status=STALE" "$rc" 1
  DSH_HOME="$tmp" "$SELF" renew "$dev" --ttl 60 >/dev/null 2>&1
  rc=$?; check "过期锁拒绝续租" "$rc" 1
  DSH_HOME="$tmp" "$SELF" acquire "$dev" --ttl 60 >/dev/null 2>&1
  rc=$?; check "过期锁回收后 acquire" "$rc" 0
  DSH_HOME="$tmp" "$SELF" release "$dev" >/dev/null 2>&1
  rc=$?; check "回收后再 release" "$rc" 0

  DSH_HOME="$tmp" "$SELF" acquire 'bad/name' >/dev/null 2>&1
  rc=$?; check "非法设备名拒绝" "$rc" 1
  DSH_HOME="$tmp" "$SELF" acquire ok-name --ttl abc >/dev/null 2>&1
  rc=$?; check "非法 ttl 拒绝" "$rc" 1

  rm -rf "$tmp"
  trap - EXIT
  if [ "$fail" -eq 0 ]; then
    echo "== selftest PASS（14 项）=="
    return 0
  fi
  echo "== selftest FAIL（$fail 项）==" >&2
  return 1
}

case "${1:-}" in
  status)  shift; cmd_status "${1:-}" ;;
  acquire) shift; cmd_acquire "$@" ;;
  renew)   shift; cmd_renew "$@" ;;
  release) shift; cmd_release "${1:-}" ;;
  wait)    shift; cmd_wait "$@" ;;
  selftest) shift; cmd_selftest ;;
  *) echo "用法：device-lock.sh {status [dev]|acquire dev [--task ID] [--ttl s] [--note 说明]|renew dev [--ttl s]|release dev|wait dev [--timeout s]|selftest}"; exit 1 ;;
esac
