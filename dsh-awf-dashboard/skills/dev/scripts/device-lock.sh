#!/usr/bin/env bash
# 单台验证设备的互斥锁（跨仓库、跨会话）。
#
# 背景：开发可以并行，但验证机只有一台（例如 Station3 = 192.168.3.102）。
# 谁在跑真机验证，谁就持有该设备的锁；其它任务必须等锁释放，避免互相抢设备造成假失败。
#
# 用法：
#   device-lock.sh status [<device>]                 # 看当前谁持有
#   device-lock.sh acquire <device> [--task DEV-1] [--ttl 1800] [--note "..."]
#   device-lock.sh renew   <device> [--ttl 1800]     # 长任务续租
#   device-lock.sh release <device>                  # 结束验证必须释放
#   device-lock.sh wait    <device> [--timeout 1800] # 等空闲（每 15s 重试）
#
# 设备名建议用稳定的逻辑名：station3 / naboo-device / station3-usb。
# 锁目录：${DSH_HOME:-$HOME/.dsh}/locks
set -uo pipefail

DESH_HOME="${DSH_HOME:-$HOME/.dsh}"
LOCK_DIR="$DESH_HOME/locks"
DEFAULT_TTL="${DEVICE_LOCK_TTL:-1800}"
POLL="${DEVICE_LOCK_POLL:-15}"

die() { echo "device-lock: $*" >&2; exit 1; }
now() { date +%s; }

meta_of() { # meta_of <lockdir>
  local d="$1"
  [ -f "$d/meta" ] && cat "$d/meta"
}

is_stale() { # is_stale <lockdir> -> 0 stale
  local d="$1" exp
  exp="$(awk -F= '/^expires=/{print $2}' "$d/meta" 2>/dev/null)"
  [ -z "${exp:-}" ] && return 0           # 无 meta 视为脏锁
  [ "$exp" -lt "$(now)" ]
}

holder_line() { # holder_line <lockdir>
  local d="$1"
  awk -F= '/^(owner|host|task|note|since|expires)=/{printf "%s=%s ", $1, $2}' "$d/meta" 2>/dev/null
}

status_one() { # status_one <device>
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
  mkdir -p "$LOCK_DIR"
  if [ -n "$dev" ]; then
    status_one "$dev"; return $?
  fi
  local found=0 rc=0
  for d in "$LOCK_DIR"/*.lock; do
    [ -d "$d" ] || continue
    found=1
    local name; name="$(basename "$d" .lock)"
    status_one "$name" || rc=$?
  done
  [ "$found" -eq 0 ] && echo "（无任何设备锁）"
  return $rc
}

cmd_acquire() {
  local dev="${1:-}"; shift || true
  local task="" ttl="$DEFAULT_TTL" note=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --task) task="$2"; shift 2 ;;
      --ttl)  ttl="$2"; shift 2 ;;
      --note) note="$2"; shift 2 ;;
      *) die "未知参数：$1" ;;
    esac
  done
  [ -n "$dev" ] || die "用法：device-lock.sh acquire <device> [--task ID] [--ttl 秒]"
  mkdir -p "$LOCK_DIR"
  local d="$LOCK_DIR/$dev.lock"

  if [ -d "$d" ]; then
    if is_stale "$d"; then
      echo "device-lock: 回收过期锁 $(holder_line "$d")" >&2
      rm -rf "$d"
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
      --ttl) ttl="$2"; shift 2 ;;
      *) die "未知参数：$1" ;;
    esac
  done
  local d="$LOCK_DIR/$dev.lock"
  [ -d "$d" ] || die "[$dev] 未被锁定，无法续租"
  awk -v exp=$(( $(now) + ttl )) '
    /^expires=/{print "expires=" exp; next} {print}
  ' "$d/meta" > "$d/meta.tmp" && mv "$d/meta.tmp" "$d/meta"
  echo "device-lock: [$dev] RENEWED $(holder_line "$d")"
}

cmd_release() {
  local dev="${1:-}"
  [ -n "$dev" ] || die "用法：device-lock.sh release <device>"
  local d="$LOCK_DIR/$dev.lock"
  [ -d "$d" ] || { echo "device-lock: [$dev] 本来就没锁"; return 0; }
  rm -rf "$d"
  echo "device-lock: [$dev] RELEASED"
}

cmd_wait() {
  local dev="${1:-}"; shift || true
  local timeout=1800
  while [ $# -gt 0 ]; do
    case "$1" in
      --timeout) timeout="$2"; shift 2 ;;
      *) die "未知参数：$1" ;;
    esac
  done
  local start; start="$(now)"
  while :; do
    if cmd_acquire "$dev" --task "${AWF_TASK:-}" >/dev/null 2>&1; then
      echo "device-lock: [$dev] 等到了，已持有 $(holder_line "$LOCK_DIR/$dev.lock")"
      return 0
    fi
    if [ $(( $(now) - start )) -ge "$timeout" ]; then
      echo "device-lock: [$dev] 等待超时（${timeout}s），仍被占用：$(holder_line "$LOCK_DIR/$dev.lock")" >&2
      return 2
    fi
    echo "device-lock: [$dev] 被占用，${POLL}s 后重试：$(holder_line "$LOCK_DIR/$dev.lock")" >&2
    sleep "$POLL"
  done
}

case "${1:-}" in
  status)  shift; cmd_status "${1:-}" ;;
  acquire) shift; cmd_acquire "$@" ;;
  renew)   shift; cmd_renew "$@" ;;
  release) shift; cmd_release "${1:-}" ;;
  wait)    shift; cmd_wait "$@" ;;
  *) echo "用法：device-lock.sh {status [dev]|acquire dev [--task ID] [--ttl s]|renew dev|release dev|wait dev [--timeout s]}"; exit 1 ;;
esac
