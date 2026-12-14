# Windows installer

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
starts the server and sits in the tray without a window, so notifications
arrive with the window closed.

## Window and tray

The window draws its own title bar in the app's colours, with its own minimize,
maximize and close buttons. It follows the page's theme: dark by default, white
when the page switches to light. The frame is still the system one, so dragging,
double-click to maximize, snapping, resizing from every edge, the system menu,
the rounded corners and the shadow work as in any window. The buttons are drawn
by the launcher, since Windows only lets an app choose a light or dark version of
its own.

While the launcher runs it shows an icon in the tray. Clicking it opens the
window; its menu opens the window, quits, and, once a choice was remembered,
asks again on the next close.

Closing the window asks whether to keep running in the background or quit,
with **Remember my choice**. Keeping it running closes the window for real, so
WebView2 gives its memory back, and leaves the server and the tray icon; the
first time, a balloon says where the app went. Quitting stops the server and the
launcher. When an agent is working or has pull requests queued, the dialog says
quitting interrupts that work, and a remembered quit asks for confirmation in
that case only. The app's own **Quit** button stops the server and ends the
launcher too.

The choice lives in `HKCU\Software\PR Reviewer` (`CloseAction`: `ask`,
`background` or `quit`), next to the window's last size and position.

One launcher runs per installation folder. Opening the app again signals the
running launcher, which shows its window; a second `--background` exits
quietly.

Data stays in `%LOCALAPPDATA%\pr-reviewer`, the same folder as a run from the
repository, and is kept on uninstall. The server's output goes to
`desktop-server.log` and `desktop-server.err.log` there. An `app\config.json`
with `dataDir` or `port` moves the launcher's logs and WebView2 profile along
with the server, so a second copy never writes into the first one's folder.

## Launcher commands

| Command | Effect |
|---|---|
| `PR Reviewer.exe` | Starts the server if needed and opens the window |
| `PR Reviewer.exe --background` | Starts the server if needed, tray icon only |
| `PR Reviewer.exe --stop` | Ends the running launcher, then stops the server only if it runs on this installation's Node |

Installing over an existing installation and uninstalling run `--stop` first.
`--stop` checks the `runtime` that `/api/health` reports, so it never stops a
server started from a clone of the repository on the same port. Quitting from
the window or the tray stops whichever server the window shows, like the app's
own Quit button.

## Notifications

When the window's launcher starts the server, Windows notifications show PR
Reviewer, with its icon, as their source, and clicking one opens the window on
that pull request (or brings it forward if it is already open). The installer
registers a `pr-reviewer://` link for this. A server started from a clone of
the repository keeps the browser links.

## Known gaps

- The installer is not signed, so SmartScreen warns before it runs.
- If a server from a clone of the repository is already running on the port,
  the window shows that server.
- Claude Code (and its login) and Docker are not installed. The app shows what
  is missing in Settings, as it does today.
