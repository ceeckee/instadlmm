#!/bin/zsh

set -euo pipefail

readonly PROJECT_DIR="/Users/petriky/Documents/instadlmm"
readonly PORT="7580"
readonly URL="http://127.0.0.1:${PORT}/"
readonly LOG_DIR="/Users/petriky/Library/Logs/InstaDLMM"
readonly LOG_FILE="$LOG_DIR/server.log"

listener_pid() {
  /usr/sbin/lsof -tiTCP:${PORT} -sTCP:LISTEN 2>/dev/null | /usr/bin/head -1 || true
}

process_is_expected() {
  local pid="$1"
  local process_cwd process_command

  process_cwd="$(/usr/sbin/lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | /usr/bin/sed -n 's/^n//p')"
  process_command="$(/bin/ps -p "$pid" -o command= 2>/dev/null || true)"

  [[ "$process_cwd" == "$PROJECT_DIR" && "$process_command" == *"dist-server/server/index.js"* ]]
}

http_is_healthy() {
  /usr/bin/curl -fsS --max-time 2 "$URL" >/dev/null 2>&1
}

fail_launch() {
  print -u2 -- "$1"
  print -u2 -- "Log: $LOG_FILE"
  return 1
}

wait_until_ready() {
  local attempt pid

  for attempt in {1..60}; do
    pid="$(listener_pid)"
    if [[ -n "$pid" ]] && ! process_is_expected "$pid"; then
      fail_launch "Port $PORT was taken by another process while InstaDLMM was starting."
      return 1
    fi

    if [[ -n "$pid" ]] && http_is_healthy; then
      return 0
    fi

    /bin/sleep 0.5
  done

  fail_launch "InstaDLMM did not become ready within 30 seconds."
}

resolve_node() {
  local candidate

  for candidate in /Users/petriky/.local/bin/node /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node; do
    if [[ -x "$candidate" ]]; then
      print -r -- "$candidate"
      return 0
    fi
  done

  candidate="$(/bin/zsh -lic 'command -v node' 2>/dev/null | /usr/bin/tail -1 || true)"
  if [[ -n "$candidate" && -x "$candidate" ]]; then
    print -r -- "$candidate"
    return 0
  fi

  return 1
}

start_server() {
  local node_bin

  node_bin="$(resolve_node)" || {
    fail_launch "Node.js could not be found. Install Node.js and reopen InstaDLMM."
    return 1
  }

  /bin/mkdir -p "$LOG_DIR"
  print -- "[$(/bin/date -u '+%Y-%m-%dT%H:%M:%SZ')] Starting InstaDLMM" >> "$LOG_FILE"

  (
    cd "$PROJECT_DIR"
    /usr/bin/nohup "$node_bin" --env-file-if-exists=.env dist-server/server/index.js >> "$LOG_FILE" 2>&1 </dev/null &
  )
}

main() {
  local pid

  [[ -d "$PROJECT_DIR" ]] || {
    fail_launch "InstaDLMM project was not found at $PROJECT_DIR."
    return 1
  }

  pid="$(listener_pid)"
  if [[ -n "$pid" ]]; then
    if ! process_is_expected "$pid"; then
      fail_launch "Port $PORT is already used by another process. InstaDLMM left it untouched."
      return 1
    fi

    wait_until_ready
    return
  fi

  start_server
  wait_until_ready
}

if [[ "${INSTADLMM_LAUNCHER_SOURCE_ONLY:-0}" != "1" ]]; then
  main "$@"
fi
