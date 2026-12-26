#!/usr/bin/env bash
set -euo pipefail

PLUGIN_DIR="$(cd "$(dirname "$0")/.." && pwd)"
BIN="$PLUGIN_DIR/bin/usage-hud-bar"
SERVER_JS="$PLUGIN_DIR/bin/server.mjs"
HTML_FILE="$PLUGIN_DIR/dist/app.html"
WATCH_PATTERN="$SERVER_JS --watch"
DATA_DIR="$PLUGIN_DIR/.data"
PID_FILE="$DATA_DIR/hud-bar.pid"
NODE_BIN="$(command -v node || echo /opt/homebrew/bin/node)"

PLIST_LABEL="com.usage-hud.bar"
LAUNCH_AGENTS_DIR="${USAGE_HUD_LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}"
PLIST_FILE="$LAUNCH_AGENTS_DIR/$PLIST_LABEL.plist"
GUI_DOMAIN="gui/$(id -u)"
SKIP_LAUNCHCTL="${USAGE_HUD_SKIP_LAUNCHCTL:-0}"

mkdir -p "$DATA_DIR"

xml_escape() {
  local s="$1"
  s="${s//&/&amp;}"
  s="${s//</&lt;}"
  s="${s//>/&gt;}"
  printf "%s" "$s"
}

autostart_state() {
  if [ -f "$PLIST_FILE" ]; then
    printf "enabled"
  else
    printf "disabled"
  fi
}

write_plist() {
  mkdir -p "$LAUNCH_AGENTS_DIR"
  cat > "$PLIST_FILE" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$(xml_escape "$PLIST_LABEL")</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(xml_escape "$BIN")</string>
    <string>--node=$(xml_escape "$NODE_BIN")</string>
    <string>--server=$(xml_escape "$SERVER_JS")</string>
    <string>--html=$(xml_escape "$HTML_FILE")</string>
    <string>--data_dir=$(xml_escape "$DATA_DIR")</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <false/>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>LimitLoadToSessionType</key>
  <string>Aqua</string>
  <key>StandardOutPath</key>
  <string>/dev/null</string>
  <key>StandardErrorPath</key>
  <string>/dev/null</string>
</dict>
</plist>
EOF
}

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

spawn_direct() {
  nohup "$BIN" \
    "--node=$NODE_BIN" \
    "--server=$SERVER_JS" \
    "--html=$HTML_FILE" \
    "--data_dir=$DATA_DIR" \
    >/dev/null 2>&1 &
  echo $! > "$PID_FILE"
  echo "Started Usage HUD Bar (PID $!)"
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
    if [ -f "$PLIST_FILE" ] && [ "$SKIP_LAUNCHCTL" != "1" ]; then
      launchctl bootstrap "$GUI_DOMAIN" "$PLIST_FILE" >/dev/null 2>&1 || true
      launchctl kickstart -k "$GUI_DOMAIN/$PLIST_LABEL" >/dev/null 2>&1 || true
      for _ in 1 2 3 4 5; do
        pids="$(running_pids)"
        [ -n "$pids" ] && break
        sleep 0.1
      done
      if [ -n "$pids" ]; then
        first_pid="$(printf "%s\n" "$pids" | head -n 1)"
        echo "$first_pid" > "$PID_FILE"
        echo "Started Usage HUD Bar via LaunchAgent (PID $first_pid)"
        exit 0
      fi
    fi
    spawn_direct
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
  enable-autostart)
    write_plist
    if [ "$SKIP_LAUNCHCTL" != "1" ]; then
      "$0" stop >/dev/null 2>&1 || true
      launchctl bootout "$GUI_DOMAIN/$PLIST_LABEL" >/dev/null 2>&1 || true
      launchctl bootstrap "$GUI_DOMAIN" "$PLIST_FILE" >/dev/null 2>&1 || launchctl load -w "$PLIST_FILE" >/dev/null 2>&1 || true
      launchctl kickstart -k "$GUI_DOMAIN/$PLIST_LABEL" >/dev/null 2>&1 || true
      for _ in 1 2 3 4 5; do
        pids="$(running_pids)"
        [ -n "$pids" ] && break
        sleep 0.1
      done
      if [ -z "$pids" ]; then
        spawn_direct >/dev/null
        pids="$(running_pids)"
      else
        first_pid="$(printf "%s\n" "$pids" | head -n 1)"
        echo "$first_pid" > "$PID_FILE"
      fi
      joined="$(printf "%s\n" "$pids" | paste -sd ',' -)"
      echo "Autostart enabled ($PLIST_FILE) · running (PID $joined)"
    else
      echo "Autostart enabled ($PLIST_FILE)"
    fi
    ;;
  disable-autostart)
    if [ "$SKIP_LAUNCHCTL" != "1" ] && [ -f "$PLIST_FILE" ]; then
      launchctl bootout "$GUI_DOMAIN/$PLIST_LABEL" >/dev/null 2>&1 || launchctl unload "$PLIST_FILE" >/dev/null 2>&1 || true
    fi
    rm -f "$PLIST_FILE"
    echo "Autostart disabled"
    ;;
  status)
    auto="$(autostart_state)"
    pids="$(running_pids)"
    if [ -n "$pids" ]; then
      joined="$(printf "%s\n" "$pids" | paste -sd ',' -)"
      echo "running (PID $joined, autostart: $auto)"
    else
      echo "stopped (autostart: $auto)"
      exit 1
    fi
    ;;
  *)
    echo "Usage: $0 {start|stop|restart|status|enable-autostart|disable-autostart}" >&2
    exit 2
    ;;
esac
