#!/bin/sh
set -eu

SESSION_PATH="${XHS_SESSION:-/data/session.json}"

if [ ! -f "$SESSION_PATH" ]; then
  echo "[entrypoint] session file not found: $SESSION_PATH" >&2
  echo "[entrypoint] mount session.json at /data/session.json or set XHS_SESSION" >&2
  exit 1
fi

if [ ! -r "$SESSION_PATH" ]; then
  echo "[entrypoint] session file is not readable: $SESSION_PATH" >&2
  exit 1
fi

if [ "$(id -u)" = "0" ]; then
  mkdir -p /run/xhs
  cp "$SESSION_PATH" /run/xhs/session.json
  chown node:node /run/xhs/session.json
  chmod 600 /run/xhs/session.json
  export XHS_SESSION=/run/xhs/session.json
  exec /usr/sbin/gosu node "$@"
fi

exec "$@"
