#!/bin/zsh

set -euo pipefail

readonly PROJECT_DIR="/Users/petriky/Documents/instadlmm"
readonly LOG_DIR="$PROJECT_DIR/.local"
readonly LOG_FILE="$LOG_DIR/launcher.log"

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

node_bin="$(resolve_node)" || {
  print -u2 -- "Node.js could not be found. Install Node.js and reopen InstaDLMM."
  exit 1
}

/bin/mkdir -p "$LOG_DIR"
cd "$PROJECT_DIR"
print -- "[$(/bin/date -u '+%Y-%m-%dT%H:%M:%SZ')] Starting InstaDLMM in Terminal" | /usr/bin/tee -a "$LOG_FILE"
"$node_bin" --env-file-if-exists=.env dist-server/server/index.js 2>&1 | /usr/bin/tee -a "$LOG_FILE"
