#!/bin/zsh

set -euo pipefail

SCRIPT_DIR="${0:A:h}"
LAUNCHER="$SCRIPT_DIR/launch-macos.sh"
PORT="7580"
URL="http://127.0.0.1:${PORT}/"

fail() {
  print -u2 -- "launcher test failed: $1"
  exit 1
}

[[ -x "$LAUNCHER" ]] || fail "$LAUNCHER is not executable"
/bin/zsh -n "$LAUNCHER"

INSTADLMM_LAUNCHER_SOURCE_ONLY=1 source "$LAUNCHER"
if process_is_expected "$$"; then
  fail "test shell was incorrectly classified as InstaDLMM"
fi

[[ -z "${TERMINAL_COMMAND:-}" ]] || fail "launcher still uses a Terminal command"
/usr/bin/grep -q '/usr/bin/nohup' "$LAUNCHER" || fail "launcher does not start the server silently"
if /usr/bin/grep -q '/usr/bin/open.*TERMINAL_COMMAND' "$LAUNCHER"; then
  fail "launcher still opens Terminal"
fi

INSTALLER="$SCRIPT_DIR/install-macos-app.sh"
/usr/bin/grep -q 'osacompile -s' "$INSTALLER" || fail "installer does not build a stay-open app"
/usr/bin/grep -q 'Contents/Resources/launch-macos.sh' "$INSTALLER" || fail "launcher is not bundled inside the app"

before_pid="$(/usr/sbin/lsof -tiTCP:${PORT} -sTCP:LISTEN | /usr/bin/head -1)"
[[ -n "$before_pid" ]] || fail "InstaDLMM must already be running on port $PORT for the reuse check"

"$LAUNCHER"

after_pid="$(/usr/sbin/lsof -tiTCP:${PORT} -sTCP:LISTEN | /usr/bin/head -1)"
[[ "$before_pid" == "$after_pid" ]] || fail "launcher replaced the healthy server"
/usr/bin/curl -fsS --max-time 2 "$URL" >/dev/null || fail "InstaDLMM did not return HTTP success"

print -- "launcher reuse checks passed"
