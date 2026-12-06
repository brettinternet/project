#!/usr/bin/env bash
set -euo pipefail

# Hum must own this shell directly, not a Task/Varlock wrapper that could exit
# before cleanup finishes. Each command still gets the scoped Varlock environment.
logs_pid=""

cleanup() {
  trap '' INT TERM EXIT
  if [ -n "$logs_pid" ]; then
    kill "$logs_pid" 2>/dev/null || true
    wait "$logs_pid" 2>/dev/null || true
  fi
  mise exec -- task server:compose:services:down
}

on_signal() {
  local code="$1"
  if [ -n "$logs_pid" ]; then
    kill "$logs_pid" 2>/dev/null || true
  fi
  exit "$code"
}

trap cleanup EXIT
trap 'on_signal 130' INT
trap 'on_signal 143' TERM

mise exec -- task server:compose:wait
mise exec -- task server:compose:logs &
logs_pid=$!
wait "$logs_pid"
