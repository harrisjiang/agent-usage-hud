#!/usr/bin/env bash
set -euo pipefail

PLUGIN_DIR="$(cd "$(dirname "$0")/.." && pwd)"
BIN="$PLUGIN_DIR/bin/usage-hud-bar"
DATA_DIR="$PLUGIN_DIR/.data"
PID_FILE="$DATA_DIR/hud-bar.pid"
NODE_BIN="$(command -v node || echo /opt/homebrew/bin/node)"

mkdir -p "$DATA_DIR"

is_running() {
  if [ -f "$PID_FILE" ]; then
    local pid
    pid="$(cat "$PID_FILE" 2>/dev/null || true)"
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      return 0
    fi
  fi
  return 1
}

cmd="${1:-start}"

case "$cmd" in
  start)
    if is_running; then
      echo "Usage HUD Bar already running (PID $(cat "$PID_FILE"))"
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
    if is_running; then
      kill "$(cat "$PID_FILE")" 2>/dev/null || true
      rm -f "$PID_FILE"
      echo "Stopped Usage HUD Bar"
    else
      pkill -f "$BIN" 2>/dev/null || true
      rm -f "$PID_FILE"
      echo "Usage HUD Bar was not running"
    fi
    ;;
  restart)
    "$0" stop >/dev/null 2>&1 || true
    sleep 0.3
    "$0" start
    ;;
  status)
    if is_running; then
      echo "running (PID $(cat "$PID_FILE"))"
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
