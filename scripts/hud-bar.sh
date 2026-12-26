#!/usr/bin/env bash
set -euo pipefail

PLUGIN_DIR="$(cd "$(dirname "$0")/.." && pwd)"
BIN="$PLUGIN_DIR/bin/usage-hud-bar"
WATCH_PATTERN="$PLUGIN_DIR/bin/server.mjs --watch"
DATA_DIR="$PLUGIN_DIR/.data"
PID_FILE="$DATA_DIR/hud-bar.pid"
NODE_BIN="$(command -v node || echo /opt/homebrew/bin/node)"

mkdir -p "$DATA_DIR"

running_pids() {
  local found=()
  if [ -f "$PID_FILE" ]; then
    local file_pid
    file_pid="$(cat "$PID_FILE" 2>/dev/null || true)"
    if [ -n "$file_pid" ] && kill -0 "$file_pid" 2>/dev/null; then
      found+=("$file_pid")
    fi
  fi
  local p
  while IFS= read -r p; do
    if [ -n "$p" ] && [ "$p" != "$$" ] && [ "$p" != "$PPID" ]; then
      local dup=0
      for existing in "${found[@]:-}"; do
        if [ "$existing" = "$p" ]; then
          dup=1
          break
        fi
      done
      if [ "$dup" -eq 0 ]; then
        found+=("$p")
      fi
    fi
  done < <(pgrep -f "$BIN" 2>/dev/null || true)

  if [ "${#found[@]}" -gt 0 ]; then
    printf "%s\n" "${found[@]}"
  fi
}

cmd="${1:-start}"

case "$cmd" in
  start)
    pids="$(running_pids)"
    if [ -n "$pids" ]; then
      first_pid="$(printf "%s\n" "$pids" | head -n 1)"
      echo "$first_pid" > "$PID_FILE"
      joined="$(printf "%s\n" "$pids" | paste -sd ',' -)"
      echo "Usage HUD Bar already running (PID $joined)"
      exit 0
    fi
    nohup "$BIN" \
      "--node=$NODE_BIN" \
      "--server=$PLUGIN_DIR/bin/server.mjs" \
      "--html=$PLUGIN_DIR/dist/app.html" \
      "--data_dir=$DATA_DIR" \
      >/dev/null 2>&1 &
    echo $! > "$PID_FILE"
    echo "Started Usage HUD Bar (PID $!)"
    ;;
  stop)
    pids="$(running_pids)"
    if [ -n "$pids" ]; then
      while IFS= read -r p; do
        [ -n "$p" ] && kill "$p" 2>/dev/null || true
      done <<< "$pids"
      pkill -f "$WATCH_PATTERN" 2>/dev/null || true
      for _ in 1 2 3 4 5; do
        [ -z "$(running_pids)" ] && break
        sleep 0.1
      done
      rm -f "$PID_FILE"
      echo "Stopped Usage HUD Bar"
    else
      pkill -f "$WATCH_PATTERN" 2>/dev/null || true
      rm -f "$PID_FILE"
      echo "Usage HUD Bar was not running"
    fi
    ;;
  restart)
    "$0" stop >/dev/null 2>&1 || true
    sleep 0.2
    "$0" start
    ;;
  status)
    pids="$(running_pids)"
    if [ -n "$pids" ]; then
      joined="$(printf "%s\n" "$pids" | paste -sd ',' -)"
      echo "running (PID $joined)"
    else
      echo "stopped"
      exit 1
    fi
    ;;
  *)
    echo "Usage: $0 {start|stop|restart|status}" >&2
    exit 2
    ;;
esac
