#!/bin/bash
# NanoClaw log rotation script.
# Rotates nanoclaw.log and nanoclaw.error.log when they exceed 10MB.
# Keeps up to 5 compressed backups. Restarts the service if rotation occurred.

LOG_DIR="/Users/callmejoh/nanoclaw/logs"
MAX_BYTES=$((10 * 1024 * 1024))  # 10MB
MAX_KEEP=5
ROTATED=0

rotate_file() {
  local logfile="$1"
  [ -f "$logfile" ] || return
  local size
  size=$(stat -f%z "$logfile" 2>/dev/null || echo 0)
  [ "$size" -lt "$MAX_BYTES" ] && return

  echo "[rotate-logs] Rotating $logfile (${size} bytes)"

  # Shift old backups: .5 → deleted, .4.gz → .5.gz, etc.
  for i in $(seq $((MAX_KEEP - 1)) -1 1); do
    local src="${logfile}.${i}.gz"
    local dst="${logfile}.$((i + 1)).gz"
    [ -f "$src" ] && mv "$src" "$dst"
  done

  # Compress and rotate current log
  gzip -c "$logfile" > "${logfile}.1.gz"
  : > "$logfile"  # Truncate in-place (preserves fd held by launchd)

  ROTATED=1
}

rotate_file "$LOG_DIR/nanoclaw.log"
rotate_file "$LOG_DIR/nanoclaw.error.log"

# Restart service so the process gets a fresh file descriptor
if [ "$ROTATED" -eq 1 ]; then
  echo "[rotate-logs] Restarting nanoclaw service"
  launchctl kickstart -k "gui/$(id -u)/com.nanoclaw"
fi
