#!/bin/zsh

set -euo pipefail

readonly SCRIPT_DIR="${0:A:h}"
readonly SOURCE_APPLESCRIPT="$SCRIPT_DIR/InstaDLMM.applescript"
readonly SOURCE_LAUNCHER="$SCRIPT_DIR/launch-macos.sh"
readonly APPLICATIONS_DIR="/Users/petriky/Applications"
readonly TARGET_APP="$APPLICATIONS_DIR/InstaDLMM.app"

build_dir="$(/usr/bin/mktemp -d /tmp/instadlmm-app.XXXXXX)"
readonly BUILD_DIR="$build_dir"
readonly BUILT_APP="$BUILD_DIR/InstaDLMM.app"

cleanup() {
  if [[ -n "${BUILD_DIR:-}" && "$BUILD_DIR" == /tmp/instadlmm-app.* && -d "$BUILD_DIR" ]]; then
    /bin/rm -rf -- "$BUILD_DIR"
  fi
}
trap cleanup EXIT

set_plist_value() {
  local key="$1"
  local type="$2"
  local value="$3"
  local plist="$BUILT_APP/Contents/Info.plist"

  if ! /usr/libexec/PlistBuddy -c "Set :$key $value" "$plist" >/dev/null 2>&1; then
    /usr/libexec/PlistBuddy -c "Add :$key $type $value" "$plist" >/dev/null
  fi
}

[[ -f "$SOURCE_APPLESCRIPT" ]] || {
  print -u2 -- "AppleScript source was not found at $SOURCE_APPLESCRIPT"
  exit 1
}
[[ -x "$SOURCE_LAUNCHER" ]] || {
  print -u2 -- "Launcher was not found or is not executable at $SOURCE_LAUNCHER"
  exit 1
}

/usr/bin/osacompile -s -o "$BUILT_APP" "$SOURCE_APPLESCRIPT"
/bin/mkdir -p "$BUILT_APP/Contents/Resources"
/bin/cp -X "$SOURCE_LAUNCHER" "$BUILT_APP/Contents/Resources/launch-macos.sh"
/bin/chmod +x "$BUILT_APP/Contents/Resources/launch-macos.sh"
set_plist_value "CFBundleName" "string" "InstaDLMM"
set_plist_value "CFBundleDisplayName" "string" "InstaDLMM"
set_plist_value "CFBundleIdentifier" "string" "local.instadlmm.launcher"
set_plist_value "LSUIElement" "bool" "true"
/usr/bin/codesign --force --sign - "$BUILT_APP" >/dev/null

/bin/mkdir -p "$APPLICATIONS_DIR"
/usr/bin/ditto "$BUILT_APP" "$TARGET_APP"
/usr/bin/touch "$TARGET_APP"
/usr/bin/mdimport "$TARGET_APP" >/dev/null 2>&1 || true

print -- "Installed $TARGET_APP"
