#!/usr/bin/env bash

run_logged() {
  local log_file=$1
  local label=$2
  shift 2
  local start_ts
  start_ts=$(date +%s)
  printf '[%s] 开始: %s\n' "$(date +%H:%M:%S)" "$label"
  "$@" > "$log_file" 2>&1 &
  local pid=$!
  local tick=0
  while kill -0 "$pid" 2>/dev/null; do
    sleep 1
    tick=$((tick + 1))
    if (( tick % 10 == 0 )) && kill -0 "$pid" 2>/dev/null; then
      local elapsed=$(( $(date +%s) - start_ts ))
      local last_line=""
      if [[ -s "$log_file" ]]; then
        last_line=$(tail -n 1 "$log_file" | tr -d '\r' | cut -c1-120)
      fi
      if [[ -n "$last_line" ]]; then
        printf '[%s] 进行中 (%ss): %s | %s\n' "$(date +%H:%M:%S)" "$elapsed" "$label" "$last_line"
      else
        printf '[%s] 进行中 (%ss): %s\n' "$(date +%H:%M:%S)" "$elapsed" "$label"
      fi
    fi
  done
  local rc=0
  wait "$pid" || rc=$?
  local elapsed=$(( $(date +%s) - start_ts ))
  if [[ $rc -ne 0 ]]; then
    printf '[%s] 失败 (%ss, exit=%s): %s (日志: %s)\n' "$(date +%H:%M:%S)" "$elapsed" "$rc" "$label" "$log_file" >&2
    tail -n 30 "$log_file" >&2 || true
    return "$rc"
  fi
  printf '[%s] 完成 (%ss): %s\n' "$(date +%H:%M:%S)" "$elapsed" "$label"
}
