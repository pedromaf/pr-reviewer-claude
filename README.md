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

Early. The scaffold is in place; `docs/design.md` describes the shape of the
project and the order things are being built in.

## Requirements

- **Node 24 or newer.** The database uses the built-in `node:sqlite`, so there is
  no native module to compile.
- **git** on `PATH`.

## Running

```sh
npm install
npm start
```

The server binds to `127.0.0.1` only, and prints the port it chose.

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
