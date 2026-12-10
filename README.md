# pr-reviewer

A local dashboard for pull requests across several repositories and providers:
what is waiting for review, what is blocked, and why.

It runs entirely on your machine. Nothing leaves it except calls to the provider
APIs you register.

## Why

Tracking review work across repositories usually means keeping the state in your
head or in a scratch file: which pull requests exist, which ones you already
reviewed, which are stuck behind a conflict, a draft flag or another reviewer.
This keeps that state in one place, refreshes it on its own, and tells you when
something changes.

## Status

Version 1.1, in daily use on Windows with Bitbucket Cloud, now with a Windows
installer and its own window. The GitHub adapter is covered by tests but has not
reviewed a pull request live yet. `docs/design.md` describes how it works and
why.

## Installing on Windows

Download `PR-Reviewer-Setup-<version>.exe` from the repository's Releases page
and run it. It installs for the current user, with no administrator rights, and
brings its own Node and git, so nothing else is needed to open the app. It adds a
Start menu entry, and optionally a desktop shortcut and **Start with Windows**.
The app opens in its own window, keeps running in the tray when the window
closes, and asks what to do the first time you close it. The agents still need
Claude Code signed in, and the author agent needs Docker.

`installer/README.md` covers building the installer, what it installs and the
launcher's commands.

## Requirements

To run from the repository instead:

- **Node 24 or newer.** The database uses the built-in `node:sqlite`, so there is
  no native module to compile.
- **git** on `PATH`.

## Running

On Windows, create a desktop shortcut once:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-shortcut.ps1
```

From then on, one click starts the server if it is not already up, waits for it
to answer, and opens the dashboard. Clicking again just opens the browser.

Add `-AtLogon` to also register a scheduled task that keeps it running in the
background from login, so the queue is already current when you open it.

The shortcut uses `assets\icon.ico`. To change the icon, replace
`assets\icon-source.png` and run `scripts\make-icon.ps1` (its `-Left`, `-Top`,
`-Right`, `-Bottom` and `-Radius` parameters say where the rounded square sits
in the source image), then install the shortcut again. The same run writes the
browser tab icon, `web\public\favicon.png`.

Without the shortcut:

```sh
npm install
npm run build
npm start
```

The server binds to `127.0.0.1` only, and prints the port it chose. It also refuses
requests that another website sends through your browser, so only the app's own
page and programs on your machine can use it.

On first run there is nothing to show: open **Settings**, add a connection with
a provider token, then add the repositories to watch.

## Configuration

`config.json`, next to `package.json`, is optional and holds only what has to be
known before the database opens:

```json
{
  "dataDir": "C:/Users/you/AppData/Local/pr-reviewer",
  "port": 4319
}
```

Everything else — connections, repositories, credentials and rules — is managed
inside the application, not in a file.

`config.json` is git-ignored, because it describes one machine.

## Data directory

The database, the repository mirrors and the worktrees live **outside** this
repository, under your user profile by default. That separation is deliberate:
the mirrors hold other people's source code, and it must not be possible to
commit them here by accident.

## Tests

```sh
npm test
npm run typecheck
```
