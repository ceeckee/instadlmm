# InstaDLMM macOS Launcher Design

## Outcome

Install a Spotlight-searchable `InstaDLMM.app` in `/Users/petriky/Applications`. Opening it must make the existing local InstaDLMM website available at `http://127.0.0.1:7580/` and open that URL in the default browser without requiring a Terminal command.

## Chosen approach

The repository will own a small shell launcher and AppleScript wrapper. An installer script will compile the wrapper into a normal macOS application bundle. This is preferred over a visible `.command` file because it behaves like an app, and over a LaunchAgent because InstaDLMM does not need to run continuously after every login.

## Components

- `scripts/launch-macos.sh`: checks the local service, starts it only when necessary, waits for HTTP readiness, and returns a useful error on failure.
- `scripts/InstaDLMM.applescript`: invokes the fixed launcher path, opens the local URL after success, and displays an error dialog after failure.
- `scripts/install-macos-app.sh`: compiles or refreshes `/Users/petriky/Applications/InstaDLMM.app` using macOS `osacompile`.

The app uses the existing production build and `npm start`; it does not create a second server implementation.

## Launch flow

1. Check whether TCP port 7580 has a listener.
2. If the listener is the InstaDLMM Node server from `/Users/petriky/Documents/instadlmm` and the HTTP health check succeeds, reuse it.
3. If another process owns port 7580, stop and show an error without killing or replacing that process.
4. If the port is free, resolve `npm` from the local macOS shell environment and start `npm start` detached in the project directory.
5. Write launcher/server output to `.local/launcher.log` and poll `http://127.0.0.1:7580/` for up to 30 seconds.
6. Open the local URL in the default browser after an HTTP success response. If readiness fails, show an error pointing to the log.

Repeated app launches are idempotent: they open the healthy existing service instead of starting another copy.

## Security and custody

- The launcher never reads, copies, prints, or modifies `.env` or private-key values.
- The server continues to bind to `127.0.0.1`; the launcher does not expose a network port externally.
- Commands and paths are fixed by the app source rather than built from browser or user input.
- An occupied port is treated as an error unless it belongs to the expected project process.
- Logs remain under the repository's ignored `.local` directory and must not be committed.

## Error handling

The launcher reports three actionable failures: port 7580 is owned by another process, `npm` cannot be found, or the server does not become healthy within 30 seconds. The macOS app shows the failure in a dialog and leaves existing processes untouched.

## Verification

- Run shell syntax checks and compile the AppleScript app.
- With the current server running, launch the app and verify it reuses the process and returns HTTP 200.
- Stop only a launcher-created test server, launch the app, and verify it starts a new server and returns HTTP 200.
- Confirm a second launch does not create a second listener.
- Inspect the app bundle and repository diff to confirm no `.env` or key material was copied.
- Confirm Spotlight metadata identifies the bundle as `InstaDLMM`.

## Definition of done

Searching for `InstaDLMM` in Spotlight and opening the app reliably opens the working local website on port 7580. Startup is silent in the normal case, errors are visible, duplicate servers are prevented, and private wallet material remains only in the existing local environment file.
