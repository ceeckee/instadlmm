# InstaDLMM macOS Launcher Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Install a Spotlight-searchable macOS app that safely starts the existing local InstaDLMM server when needed and opens it in the default browser.

**Architecture:** A repository-owned Zsh launcher owns process detection, detached startup, readiness polling, and local logging. A minimal AppleScript app calls that launcher and presents failures as native dialogs; an installer compiles the app into the user's Applications folder and refreshes Spotlight metadata.

**Tech Stack:** Zsh, AppleScript, macOS `osacompile`, existing Node.js/npm server, curl, lsof

---

## File structure

- Create `scripts/launch-macos.sh`: deterministic server reuse/start/readiness logic.
- Create `scripts/InstaDLMM.applescript`: native app entrypoint and error dialog.
- Create `scripts/install-macos-app.sh`: reproducible app-bundle compiler/installer.
- Create `scripts/launch-macos.test.sh`: focused launcher integration checks that do not access wallet data.
- Modify `package.json`: expose launcher test and installation commands.

### Task 1: Launcher behavior

**Files:**
- Create: `scripts/launch-macos.test.sh`
- Create: `scripts/launch-macos.sh`

- [ ] **Step 1: Write the launcher checks first**

Create a Zsh test that verifies the launcher file exists, parses successfully, classifies the test shell as unrelated, and reuses the real healthy InstaDLMM listener without changing its PID. The test must never read `.env`.

```zsh
#!/bin/zsh
set -euo pipefail
SCRIPT_DIR="${0:A:h}"
LAUNCHER="$SCRIPT_DIR/launch-macos.sh"
[[ -x "$LAUNCHER" ]]
/bin/zsh -n "$LAUNCHER"

INSTADLMM_LAUNCHER_SOURCE_ONLY=1 source "$LAUNCHER"
if process_is_expected "$$"; then
  print -u2 "test shell was incorrectly classified as InstaDLMM"
  exit 1
fi

before_pid="$(/usr/sbin/lsof -tiTCP:7580 -sTCP:LISTEN | /usr/bin/head -1)"
[[ -n "$before_pid" ]]
"$LAUNCHER"
after_pid="$(/usr/sbin/lsof -tiTCP:7580 -sTCP:LISTEN | /usr/bin/head -1)"
[[ "$before_pid" == "$after_pid" ]]
/usr/bin/curl -fsS --max-time 2 http://127.0.0.1:7580/ >/dev/null
```

- [ ] **Step 2: Run the check to verify the missing launcher fails**

Run: `/bin/zsh scripts/launch-macos.test.sh`

Expected: non-zero exit because `scripts/launch-macos.sh` does not exist yet.

- [ ] **Step 3: Implement the minimal launcher**

Implement fixed project/port constants, a source-only guard for testing `process_is_expected`, exact listener ownership checks using PID command and cwd, `npm` resolution from standard Homebrew/system paths plus the user's login shell, detached `npm start`, a 30-second HTTP readiness loop, and `.local/launcher.log`. Successful execution must produce no sensitive output.

```zsh
PROJECT_DIR="/Users/petriky/Documents/instadlmm"
PORT="7580"
URL="http://127.0.0.1:${PORT}/"
LOG_FILE="$PROJECT_DIR/.local/launcher.log"
```

- [ ] **Step 4: Verify syntax and healthy-process reuse**

Run: `/bin/zsh scripts/launch-macos.test.sh`

Expected: exit 0, HTTP 200, and the listener PID unchanged.

- [ ] **Step 5: Commit the launcher**

```bash
git add scripts/launch-macos.sh scripts/launch-macos.test.sh
git commit -m "feat: add safe macOS server launcher"
```

### Task 2: Native app and installer

**Files:**
- Create: `scripts/InstaDLMM.applescript`
- Create: `scripts/install-macos-app.sh`
- Modify: `package.json`

- [ ] **Step 1: Add the AppleScript app entrypoint**

The entrypoint runs only the fixed repository launcher. On success it opens `http://127.0.0.1:7580/`; on failure it displays the launcher's message and `.local/launcher.log` path.

```applescript
on run
  try
    do shell script "/bin/zsh " & quoted form of "/Users/petriky/Documents/instadlmm/scripts/launch-macos.sh"
    open location "http://127.0.0.1:7580/"
  on error errorMessage
    display dialog "InstaDLMM could not start." & return & return & errorMessage buttons {"OK"} default button "OK" with icon stop
  end try
end run
```

- [ ] **Step 2: Add the reproducible installer**

The installer compiles into a temporary directory, sets `CFBundleName`, `CFBundleDisplayName`, `CFBundleIdentifier`, and `LSUIElement`, copies the completed bundle to `/Users/petriky/Applications/InstaDLMM.app`, and refreshes its Spotlight metadata. It must not copy `.env` or repository contents into the bundle.

- [ ] **Step 3: Add package commands**

Add these scripts without changing existing commands:

```json
"launcher:test": "/bin/zsh scripts/launch-macos.test.sh",
"launcher:install": "/bin/zsh scripts/install-macos-app.sh"
```

- [ ] **Step 4: Check source syntax**

Run: `/bin/zsh -n scripts/install-macos-app.sh && /usr/bin/osacompile -o /tmp/InstaDLMM-plan-check.app scripts/InstaDLMM.applescript`

Expected: exit 0 and a valid temporary app bundle.

- [ ] **Step 5: Commit native launcher sources**

```bash
git add scripts/InstaDLMM.applescript scripts/install-macos-app.sh package.json
git commit -m "feat: package InstaDLMM as a macOS app"
```

### Task 3: Installation and end-to-end verification

**Files:**
- Generated locally, not committed: `/Users/petriky/Applications/InstaDLMM.app`
- Generated locally, ignored: `.local/launcher.log`

- [ ] **Step 1: Install the app**

Run: `npm run launcher:install`

Expected: `/Users/petriky/Applications/InstaDLMM.app` exists and `mdls` reports display name `InstaDLMM`.

- [ ] **Step 2: Verify healthy-server reuse**

Record the current listener PID, run `open /Users/petriky/Applications/InstaDLMM.app`, wait for the app to finish, then confirm HTTP 200 and the same listener PID.

- [ ] **Step 3: Verify fresh startup**

Terminate only the exact verified InstaDLMM listener from `/Users/petriky/Documents/instadlmm`, wait for port 7580 to become free, open the installed app, and confirm a new listener from the same project reaches HTTP 200 within 30 seconds.

- [ ] **Step 4: Verify idempotency and bundle safety**

Open the app again, confirm only one port-7580 listener exists, and scan the app bundle file list and strings for `.env`, `PRIVATE_KEY`, and `SECRET_KEY`. Expected: no environment file or key value is bundled.

- [ ] **Step 5: Run the focused regression gates**

Run: `npm run launcher:test && npm run typecheck && npm run build`

Expected: all commands exit 0. Existing unrelated working-tree changes remain untouched.

- [ ] **Step 6: Commit any verification-only script correction**

If verification exposed a launcher-only defect, amend only the launcher files in a new focused commit. Otherwise make no additional commit.
