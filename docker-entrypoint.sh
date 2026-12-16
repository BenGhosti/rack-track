#!/bin/sh
set -eu

PUID="${PUID:-99}"
PGID="${PGID:-100}"
UMASK="${UMASK:-077}"
DATA_DIR="${DATA_DIR:-/config}"

case "$PUID" in
	''|*[!0-9]*) echo "[RackTrack] PUID must be numeric." >&2; exit 1 ;;
esac
case "$PGID" in
	''|*[!0-9]*) echo "[RackTrack] PGID must be numeric." >&2; exit 1 ;;
esac

umask "$UMASK"

mkdir -p "$DATA_DIR" "$DATA_DIR/db" "$DATA_DIR/uploads/items" "$DATA_DIR/backups"
# Keep inventory data, database and secrets private to the app user (PUID:PGID).
chmod 700 "$DATA_DIR" "$DATA_DIR/db" "$DATA_DIR/uploads" "$DATA_DIR/uploads/items" "$DATA_DIR/backups" 2>/dev/null || true

if [ "$(id -u)" = "0" ]; then
	chown -R "$PUID:$PGID" "$DATA_DIR"
	exec gosu "$PUID:$PGID" "$@"
fi

exec "$@"
