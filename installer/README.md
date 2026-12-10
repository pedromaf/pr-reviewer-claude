# Windows installer (experiment)

Builds `PR-Reviewer-Setup-<version>.exe`, which installs the app for the current
user with no administrator rights. The user does not need Node or git installed.

```powershell
powershell -ExecutionPolicy Bypass -File installer\build.ps1
```

The build needs Node and npm, the .NET SDK and Inno Setup 6
(`winget install JRSoftware.InnoSetup`). The result lands in `installer\out\`.

## What gets installed

In `%LOCALAPPDATA%\Programs\PR Reviewer`:

- `PR Reviewer.exe`: a small window that hosts the interface in WebView2, the
  Edge engine that ships with Windows 10 and 11. It starts the server if it is
  not running, shows the interface, and opens links to providers in the default
  browser. Only one window runs at a time; opening it again brings that window
  to the front.
- `app\`: the server sources, the built interface and the two packages the
  server needs at runtime (`hono`, `@hono/node-server`).
- `runtime\node`: the Node build the release was tested with, checked against
  the SHA-256 that nodejs.org publishes.
- `runtime\git`: MinGit from Git for Windows, checked against the digest GitHub
  publishes for it. The server finds it first on `PATH`.

The installer adds a Start menu entry and, optionally, a desktop shortcut and
**Start with Windows**. That option runs `PR Reviewer.exe --background`, which
starts the server without a window, so notifications arrive with the window
closed.

Data stays in `%LOCALAPPDATA%\pr-reviewer`, the same folder as a run from the
repository, and is kept on uninstall. The server's output goes to
`desktop-server.log` and `desktop-server.err.log` there.

## Launcher commands

| Command | Effect |
|---|---|
| `PR Reviewer.exe` | Starts the server if needed and opens the window |
| `PR Reviewer.exe --background` | Starts the server if needed, no window |
| `PR Reviewer.exe --stop` | Stops the server, only if it runs on this installation's Node |

Installing over an existing installation and uninstalling run `--stop` first.
`--stop` checks the `runtime` that `/api/health` reports, so it never stops a
server started from a clone of the repository on the same port.

## Known gaps

- The installer is not signed, so SmartScreen warns before it runs.
- Clicking a Windows notification opens the browser, not the window, and the
  notification shows Windows PowerShell as its source.
- If a server from a clone of the repository is already running on the port,
  the window shows that server.
- Claude Code (and its login) and Docker are not installed. The app shows what
  is missing in Settings, as it does today.
