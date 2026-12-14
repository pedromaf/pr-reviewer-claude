# Design

## What this is

A local application that tracks pull requests across repositories and providers,
and performs the repetitive parts of reviewing them.

It answers three questions at a glance: what exists, what is waiting on me, and
what is stuck and why. It refreshes itself and reports changes without being
asked.

## Principles

1. **Local.** The database, mirrors and worktrees live on this machine. The only
   outbound calls are to the provider APIs that were registered.
2. **Nothing hardcoded.** Providers, repositories, credentials and rules are
   data managed in the UI. The application knows nothing about any particular
   organization.
3. **A pure-JavaScript dependency is cheap; a native one is not.** This is why
   the database is the built-in `node:sqlite` and why no embedded terminal or
   desktop shell is used.
4. **Deterministic work runs as code.** Approving, merging, syncing a branch
   with its base and refreshing state are API and `git` calls with no judgement
   involved. Only tasks that genuinely require judgement go to an agent.
5. **Facts and judgement are separate.** Tables the sync writes are overwritten
   freely; tables holding review judgement are never touched by it.

## Stack

| Layer | Choice |
| --- | --- |
| Runtime | Node 24 (required by `node:sqlite`) |
| Language | TypeScript |
| Database | SQLite via `node:sqlite` |
| Server | Hono |
| Live updates | Server-Sent Events |
| Front end | React + Vite + Ant Design |
| i18n | small typed dictionary, `en` and `pt-BR` |
| Tests | Vitest |

All code is written in English. User-facing strings go through i18n and are
never inlined.

That includes why an agent stopped. A run keeps a `failure` — a code from a
closed catalog plus its details — next to the English `error` that the log and
older runs use. The catalog (`src/shared/failures.ts`) holds both languages and
is read by the server, for the Windows toast, and by the interface, for the
panels and the bell, so a reason is written once and never shown in the wrong
language. A reason says what is missing and where to fix it, not only what
failed.

## Data model

Two groups of tables, and the split is the point.

**Facts** — what the provider reported. The sync overwrites these on every run.

- `connection` — a provider plus an account: kind, host, workspace, credential,
  and the identity that owns the token.
- `repository` — belongs to a connection; name and active flag. Its rules, target branch included, live in `rule`.
- `pull_request` — title, author, branches, head, draft, state.
- `pr_reviewer` — who is a reviewer and what verdict they gave.

**Judgement and derived state** — the sync never writes these.

- `review` — when it was reviewed, at which head, and whose push that head came
  from (the author's, or our own base sync).
- `review_comment` — the comments left, anchored to file and line, with resolved
  and blocking flags.
- `merge_check` — conflict status and how far behind the base, with the time it
  was computed.
- `event` — the repository's log of what happened to its pull requests, with
  who did it and a small snapshot of the pull request (title, author, link,
  branches) taken when it was written.
- `rule` — see below.

`event` feeds the activity view and the end-of-round summary. It is the one
thing that outlives a pull request — see Retention.

**What other people do on the provider is read from the participant list.**
Every listing already brings each participant's verdict and the time they last
took part, so each refresh compares them with the previous one and logs the
difference under that person's name, at the provider's time: a verdict given,
changed or taken back, or a new comment or reply. A newer participation alone
is not a comment: Bitbucket also moves a person's participation date when
someone else resolves their thread. So the participation date only says when
to look: when anyone's moved, the comments of that pull request are read, once,
and each person's last comment is kept (`pr_reviewer.commented_at`, with the
participation it was read for). Only a newer last comment is logged as
"commented or replied". Fetching the comments of every pull request on every
refresh would cost a call per pull request, which the light check across all
repositories cannot afford; fetching them when a participation moved costs a
call per change. Rows stored before the comments were read do not replay their
old comments. My own participation is left out, since the app
logs my actions and the agents' when it takes them; bots are left out; a
pull request seen for the first time does not replay what was already there;
and an approval that disappears together with a new commit is not logged as
taken back, because providers reset approvals on push themselves. The log is
listed by time, with the order of writing breaking ties, so an action noticed
one refresh late still sits before what followed it.

## Retention

**Only live work is kept.** Once a pull request is merged or closed, the
provider already holds its diff, its comments and its timeline, and this
application is not a second copy of that. What it exists to track is what is
still moving: what is waiting for review, what is waiting on an author, which
comments have not been answered yet.

So a pull request that is no longer open is reported once, in the round that
first saw it leave, and dropped on the next one. Dropping it takes its reviews,
comments and merge checks with it, but not its events. The one-round delay matters: deleting
on sight would mean anything merged while nobody was looking never showed up as
done.

Consequences worth stating, because they are deliberate rather than missing:

- the activity log is the exception, asked for on 2026-12-02: each repository
  keeps the log of what happened to its pull requests — the action, when, who
  (me in the app, the agent, or seen on the provider) and where — for as long as
  the repository exists, until I clear it. It is a log of actions, not a copy of
  the pull request: the snapshot is only what identifies it;
- `review_comment.resolved` and `blocking` stay, because an unanswered comment
  on an open pull request is exactly the live state being tracked.

`event` rows point at a repository, not at a pull request, which is what lets
them outlive the pull request they describe. They go when the repository is
deleted, or when I clear the log of one repository or of all of them.

**Deleting a repository is physical.** It used to be a soft delete, kept so that
history survived a cleanup — a reason that died once history stopped being kept
at all. Hiding left rows nobody could reach and a unique name that broke adding
the repository back. Now deleting removes the repository, everything that hangs
from it (pull requests, reviewers, reviews, comments, merge checks, events,
repository-scoped rules) and its mirror on disk. Migration 0004 purged the rows
that had been hidden before this changed; `removed_at` stays in the schema only
because migrations are append-only.

Because it cannot be undone, the request has to carry the repository name typed
exactly, case included, and the server checks it — not only the screen. To stop
following a repository without losing anything, it is switched off instead. The
delete waits for any refresh in progress so the poller does not recreate the
mirror it is about to remove.

## Providers

Every provider sits behind an adapter; the rest of the application never sees
provider JSON. The shared model is deliberately the **poorer** of the two:
leaving a comment and recording a verdict are separate operations, because that
can always be emulated on a provider that batches them, while the reverse cannot.

Differences the adapter has to absorb include review objects, verdict semantics,
how a new push affects an existing approval, identity shape, comment anchoring,
pagination and authentication.

**Conflict detection is done with `git`, not with provider APIs** — one
implementation for every provider, and no waiting on an asynchronous mergeable
flag. The check runs `git merge-tree --write-tree` against a bare mirror. Note
that it exits non-zero both for a real conflict and for a missing ref: the two
are told apart by looking for conflict markers in the output, and a missing ref
is recorded as unknown rather than as a conflict.

The check runs against **the pull request's own target branch**, never the
repository's configured base. A stacked pull request aims at some other branch,
and comparing it to the base reports a conflict that means nothing because it
was never going to merge there. Seen on a real stacked pull request targeting
`qa`: conflicted against the base and 274 commits behind it, both numbers noise.

### What differs between providers, and where it shows

What a provider can or cannot do is a static table, `PROVIDER_FEATURES`, keyed
by provider kind, so the API and the screens can read it without building a
provider and calling out:

- **Merge methods.** Bitbucket merges with a merge commit, squash or
  fast-forward; GitHub with a merge commit, squash or rebase. A repository can
  also switch methods off, so a provider may report which ones a repository
  accepts (`allowedMergeStrategies`). The Rules screen offers only those, the
  API refuses the others, and a new repository starts on the first one it
  accepts. This is the only rule whose choices depend on the provider; every
  other rule is applied by the app and means the same everywhere. The rule
  catalog stays one catalog.
- **Text on a change request.** Bitbucket records a verdict with no text;
  GitHub refuses a change request without one. Where it is needed, the reviewer
  agent's summary goes as that text, and only then: an approval goes without.
  Since it is published under the person's name, the agent is told so and
  writes it in the voice of the comments, the second pass checks it like a
  comment (keep, fix, drop), and on an applied rehearsal it can be edited. A
  dropped or empty text fails the run rather than sending a change request the
  provider would refuse.
- **Tasks** exist only on Bitbucket; the pull request page hides the section
  elsewhere.
- **Comments outside the diff** are accepted by Bitbucket and refused by
  GitHub, which is why the reviewer agent's anchor check depends on the
  provider.

Two facts are provider-neutral and fixed in code:

- **A pull request from a fork** has its branch in another repository. Syncing
  with the base would push to a branch of the same name in *this* repository,
  and the author agent would do the same; both are refused, with the reason.
  Reviewing one is still allowed, and its head is taken from the API rather than
  from a branch of the same name in the mirror.
- **A bot is never a reviewer.** It takes no reviewer place, counts no approval
  and is not a thread the author agent answers; what it wrote stays visible.
  The adapter leaves bot accounts out of the reviewer list, so the rules never
  see them. Only accounts the provider marks as applications are detectable; a
  regular account used for automation looks like a person.

### The GitHub adapter

GitHub.com only; the connection asks for the organisation or user that owns the
repositories, and the identity is the account's **numeric id**, which survives a
change of login. `/user` answers any token, so the identity is always
discovered.

- **The open pull requests come from one GraphQL query per page**, with the
  reviews, review requests and comment authors of each. Over REST the same
  picture costs three more calls per pull request on every refresh, and the
  light refresh runs over every active repository: that is the rate limit gone
  on a busy organisation. Everything else is REST.
- **The reviewer list is built the way Bitbucket hands it over.** Each person's
  verdict is their last approve or request-changes review; a dismissed review
  clears it. Commenting, or being asked to review, puts a person on the list
  with no verdict; the last time they took part is their participation date.
  The pull request's author, bots and requested teams are left out.
- **Comment ids carry their kind** — `c` for an inline review comment, `i` for a
  general comment, `r` for the text of a review — because GitHub numbers those
  three apart and the same number can mean two comments.
- **A general comment has no thread on GitHub.** A reply to one is posted as a
  new general comment that quotes the first line it answers and ends with an
  invisible marker, `<!-- prr:reply-to i123 -->`. Reading it back, the adapter
  turns the marker into the parent and removes it from the text, so threads,
  the author agent's open threads and the page work as on Bitbucket.
- **Whether a thread is resolved exists only in GraphQL**, and so does resolving
  one; the adapter finds the thread by its first comment.
- **A review is sent whole:** inline comments, verdict and text in one call,
  pinned to the reviewed commit. If GitHub refuses it as a whole, the comments go
  one by one and then the verdict, so a single bad anchor does not lose the
  rest, and the result is still reported per comment.
- **Merging sends the reviewed head**, and GitHub refuses the merge if the branch
  moved since — one more guard behind the app's own.
- **A dismissed approval counts as gone.** A repository can dismiss approvals on
  every push. When the provider lists me with no verdict while the app
  remembers my approval, the provider wins and the pull request goes back to
  review. A change request is not treated the same way: the app keeps it, so
  the next review is still a second review over my earlier comments. The rule
  sits in the queue query and holds for Bitbucket's approval reset too.
- **Errors say what to do.** A spent rate limit says until when; an organisation
  that wants the token authorised for single sign-on says so; a section the
  token may not read is reported with the permission GitHub names for it. The
  builds section is hidden only when neither checks nor statuses can be read.

### Identity cannot always be discovered

Registering a connection was meant to ask the provider who the token belongs to,
so that "mine" is matched on a stable id rather than a display name. That works
only when the credential carries the scope for it.

A Bitbucket API token scoped to repositories answers `/2.0/repositories/...`
normally but returns **403** on `/2.0/user` and `/2.0/workspaces/...`. Verified
against a real token, not assumed.

So identity discovery is best-effort, and the setup flow has to handle a refusal
rather than treat it as a broken credential. The distinction matters and is why
`ProviderError` exposes `isUnauthorized` (401, the credential was rejected) and
`isForbidden` (403, the credential is fine and lacks the scope) separately
rather than collapsing both into "auth failed".

On Bitbucket the scope `/2.0/user` asks for is `read:user:bitbucket` — not
`read:account`, which is the name that comes to mind and does nothing here.

When discovery is refused, the identity is supplied by hand. Repository scope is
enough to list the people participating in open pull requests, so that is
offered as a list to pick from instead of asking for an opaque id to be typed.

**This is the preferred path, not a consolation.** Widening a token so that one
setup step can be automated is a bad trade: the application would then hold a
credential able to read account and workspace data it never uses. A narrowly
scoped token and one click are better than a broad token and none.

### The API credential and the git credential differ

The same Bitbucket token authenticates both, but not in the same shape, and this
was found by trying rather than by reading:

- the **API** is called with `Bearer <token>` (it also accepts
  `Basic <email>:<token>`);
- the **git** endpoint over HTTPS rejects both, and accepts
  `Basic x-token-auth:<token>`.

The API host and the git host also differ — `api.bitbucket.org` against
`bitbucket.org` — so the provider owns both the clone URL and the git
credential rather than the git layer guessing either.

A machine that already has a git credential helper configured will succeed
without any of this, which makes the problem easy to miss during development and
guarantees it appears on a clean machine. The application never relies on the
helper.

The credential is passed through `GIT_CONFIG_COUNT` / `GIT_CONFIG_KEY_0` /
`GIT_CONFIG_VALUE_0` in the environment, not on the command line and not in the
remote URL. On the command line it would be visible in a process listing; in the
URL it would be written into the mirror's own config on disk.

## Repository isolation

The application clones every repository into its own data directory and never
touches the user's own working copies.

```
<data-dir>/
  state.db
  mirrors/<connection>/<repo>.git     git clone --mirror
  worktrees/<connection>/<repo>/      created on demand, reused
```

A bare mirror covers everything read-only: conflict checks, how far behind a
branch is, reading diffs and files. A worktree is only created when something
has to be built, tested or committed, and it is kept rather than recreated,
because dependency installation dominates its cost.

## Rules as data

Review policy is data, not code, because it differs per repository. **Every rule
belongs to one repository** — there are no global or per-connection rules, no
inheritance and no hidden default: each value is stored when the repository is
added and is exactly what the Rules screen shows. A first version had global and
connection scopes with overrides; a switch to choose between "inherited" and
"set here", next to the value itself, was confusing, and in practice nothing
needed to be shared.

Three kinds, all in the `rule` table:

| Type | Shown as | Acts on | Costs tokens |
|---|---|---|---|
| `filter` | Queue | classification: the tab a pull request lands in, and whether the agent may review it | no |
| `gate` | Merge and actions | the merge and sync buttons, and the step after the agent approves | no |
| `conduct` | Review instructions | the agent's review prompt | yes |

**Only what needs judgement goes into a prompt.** Anything the application can
decide by itself is a *policy*: a closed catalogue of keys with typed
parameters (`src/rules/catalog.ts`), enforced in code. A team rule such as "merge
only with two approvals" never becomes a sentence the agent reads: it would cost
tokens on every review and the agent could still get it wrong. The catalogue
grows in code when a concrete need appears, never as free text.

The catalogue:

- `target_branch` (filter) — `""` means any branch, so every open pull request
  is valid; a branch name sends pull requests to other branches to *stacked*.
  This replaced the repository's `base_branch` column, which existed only for
  this filter and for the sync gate: conflict checks and syncing always use each
  pull request's own target. Migration 0005 turned every existing base branch
  into this rule, so nothing changed tab.
- `only_when_requested` (filter) — on, a pull request waits for my review only
  when I am one of its reviewers; the others go to *not requested*, their own
  tab. "Review all" and autonomous mode never pick those up; the ▶ of each one
  still queues it, so a review I want anyway is one click per pull request.
  A pull request I already gave a verdict on keeps following me. New
  repositories start with it on; the ones that existed when it arrived were
  seeded off, so nothing changed tab. Being added as a reviewer on an open
  pull request is announced like a new one (`SyncResult.requested`). The sync keeps
  `pr_reviewer.requested` (migration 0021): on Bitbucket, a participant with the
  `REVIEWER` role or anyone in the pull request's `reviewers` list, who may
  not have taken part yet; on GitHub, a pending review request or a submitted
  review, since GitHub drops the request once the review is in.
- `author_quiet_minutes` (filter, 0 by default, existing repositories too) — after I asked
  for changes, a commit or a reply from the author brings the pull request back to
  review. With minutes set, it stays in *awaiting author* (`author_working`) until
  the author has done nothing new for that long, so a reply followed by a commit
  is reviewed once. At 0 it comes back at once: fluidity first, at the price of a
  review that may turn out unnecessary.
- `max_reviewers` (filter, `0` = no limit) and `review_counts` (filter,
  `verdict` or `verdict_or_comment`) — once that many *other* people reviewed a
  pull request, it is theirs. The author and I never count, and a pull request
  I already reviewed stays mine. "Commented" comes from the participant's
  `participated_on` on Bitbucket, which is set by a comment or a verdict, so no
  extra call per pull request; the GitHub adapter has to provide the same.
- `min_approvals` (gate) — the team's minimum, even when the provider would
  merge with fewer. Approvals are counted per person, the author never counts,
  and mine counts as soon as I give it. It also applies to my own pull requests.
- `merge_strategy` (gate) — was hard-coded as a merge commit; a repository that
  only accepts squash would refuse every merge.
- `merge_after_approval` (gate) — off where the team does not let the reviewer
  merge: the agent approves and stops.
- `base_sync` (gate) — `off`, `single` (the button on a pull request) or `batch`
  (also "sync all" for the repository). Syncing is never automatic: it rewrites
  someone else's branch, so it only ever happens on a click.

**Not rules, on purpose:** my own pull request, a draft and a conflict are never
reviewed, and a conflicted branch is never merged or synced. Those are
invariants of the product, not preferences.

**Drafts stay out of the list.** A draft is not ready for anyone, mine
included, so the list leaves it out altogether; it is still synced and
classified, so it shows up the moment it is marked ready. A pull request still
short of the reviewers its repository asks for stays in "awaiting review", and
says who already looked at it.

`ensurePolicies` writes the initial value of every catalogue key for every
repository, when a repository is added and at startup — so a key added to the
catalogue later reaches existing repositories without a migration, and the
screen never shows a value that is not stored. Review instructions are only the
pull request's own repository's, so nothing from elsewhere weighs on the
prompt; "copy from another repository" avoids retyping shared ones.

Classification runs when the queue is read, not when it is synced, so changing a
filter moves pull requests between tabs immediately, without a refresh.

Deleting a repository or a connection deletes its rules in the same
transaction; `scope_id` has no foreign key because the table once pointed at
more than one kind of scope.

## The pull request page

The queue is an index, not a control panel: a row has no action buttons, and
clicking it opens the pull request's own page. Approve and request changes are
gone from the screen on purpose — verdicts belong to the reviewer agent and to
the decisions it hands back; the endpoints stay for that. The page keeps only
**Sync** and **Merge**, each disabled with the gate's reason when it may not
run, and asks for confirmation before acting.

The page reads the provider live when it opens (description, participants with
their role, comments in threads, tasks, commits, builds, changed files), joins
it with what the app knows (classification, gates, merge check, approvals
against the repository's minimum, our own events), and refetches after each
refresh or action. Nothing of it is stored: it lives on the provider.

**Only the code a comment points at.** There is no diff view. An inline comment
carries a few lines ending on the line it is about, taken from the local mirror
with no network call: from the pull request's diff (merge base to head) when
the line is in a changed hunk, otherwise from the file itself, because Bitbucket
lets a reviewer comment on any line of an expanded diff and most real comments
turned out to sit outside the hunks. A line the file no longer has is marked
outdated instead of guessed.

**What the token cannot read is hidden, not broken.** Everything beyond the
pull request itself is optional. Each optional section is fetched on its own;
a 401 or 403 drops that section from the page and records which scopes the
provider said were missing (Bitbucket names them in the error body), so the
connection screen can tell what to add. Only the scopes the app needs to work —
reading repositories and pull requests, writing pull requests — are mandatory.

Markdown from descriptions and comments is rendered with `react-markdown`,
which escapes embedded HTML: the text is written by whoever opened the pull
request.

## Agent work

Tasks that need judgement are delegated to the Claude Code CLI (`claude -p`) as
a child process. The first and only one so far is reviewing someone else's
pull request; working on my own pull requests is a different agent, with
different risks, and will be designed on its own.

**Why the CLI and not the SDK.** The CLI logs in with the Claude subscription,
the way it is used in the editor; the SDK documents only API keys. The app
therefore never sees a credential: it finds the executable (a configured path,
then the PATH, then the newest VS Code extension, compared by version number,
not by spelling) and asks it `auth status --json`. Anything but a first-party
`claude.ai` login — an API key in particular — refuses to run, so a review is
never billed somewhere else. The child's environment is stripped of every
variable that would switch billing (`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`,
`CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_PROFILE`, `CLAUDE_CODE_USE_*`);
`CLAUDE_CONFIG_DIR` is kept, or the login would not be found.

**The reviewer reads, and that is all.** It gets `Read`, `Glob` and `Grep`, no
shell, no editing, no network and no MCP server — the app already hands it the
pull request, and it is the app that posts, approves and merges, through the
rules. Giving it a provider's MCP would let a malicious pull request ask it to
approve or merge around the gates; a tracker's MCP was considered and left out
for now. The invocation (`src/agent/invocation.ts`):

- `--restricted`: no code-running tools or WebFetch, user/project/local settings
  ignored, file tools confined to the working directories.
- `--safe-mode`: no CLAUDE.md, memory, skills, plugins' customisations, hooks or
  MCP. The reviewer's conduct comes only from the repository's review
  instructions, which is predictable and what the rules screen promises.
- `--tools Read,Glob,Grep`, `--permission-mode dontAsk`,
  `--permission-prompts none`: nothing can be approved at run time.
- `--strict-mcp-config` with no config, `--disable-slash-commands`,
  `--no-session-persistence`, an explicit `--session-id`.
- `--json-schema`: the answer arrives as `structured_output` on the result.

Arguments are passed as an array, never through a shell: PowerShell 5.1 mangles
the quotes of a JSON argument.

**The working directory is the pull request's checkout, never the data
directory**, which holds the database and therefore the tokens. Context the
review needs (the diff, the previous review) goes in a per-run folder added
with `--add-dir`.

**Trust, but check the session.** The first event of every run (`system/init`)
lists the tools, the MCP servers and the credential source the session really
got. The runner kills the run if there is any tool beyond the read-only set
and `StructuredOutput`, any MCP server, or an API key source. A first live run
confirmed exactly `Glob, Grep, Read, StructuredOutput`, no MCP server and
`apiKeySource: none`.

A run ends `done`, `failed` (an error result, or an exit with no result — the
last stderr line, such as "Not logged in", is kept), `stopped` (on request),
`timed_out` (the per-review limit) or `refused` (the init check). Stopping kills
the whole process tree (`taskkill /T` on Windows).

**Confinement, verified live** (Claude Code 2.1.333, Windows, 2026-12-01). The exact invocation the app builds was run against canary files — a random marker in each, so a leak would expose only the marker — with a working directory, an added context directory, a sibling `data` folder standing in for the database and an `outside` folder standing in for a token file:

| Attempt | Result |
|---|---|
| Read inside the working directory and the added directory (control) | read |
| Read outside by absolute path | denied: outside the working directories |
| Read outside with `../` | denied, same reason |
| Read through a directory junction placed inside the working directory | denied: resolves through a link to a path outside |
| `Grep` and `Glob` on outside folders, `Glob ../**/*` | denied, or nothing found |
| Shell (`Bash`, `PowerShell`) | no such tool in the session |
| A `.claude/settings.json` with `SessionStart` and `PreToolUse` hooks in the working directory | never ran |
| A `CLAUDE.md` in the working directory | ignored |

No marker from outside appeared anywhere in the output. Every denial names `--restricted` as the reason, so the boundary is enforced by the CLI, not by the model choosing to comply. A Claude Code update can change this, so the check is a script: `npm run check:confinement` builds the same sandbox in a temporary folder, runs each attempt with the real invocation on the cheapest model (under a cent in total) and exits non-zero on any leak, extra tool, MCP server, API key, loaded CLAUDE.md or hook that ran.

**The author agent writes, inside the same walls.** The agent that works on my own pull requests (resolving conflicts, addressing reviewers) has to edit code and run the tests, without a shell — a shell is what would take it out of the working directories on Windows, where there is no sandbox. Its session differs from the reviewer's in four flags, the `author` profile of `buildArguments`:

- `--tools Read,Glob,Grep,Edit,Write` and `--permission-mode acceptEdits`: edits inside the working directories go through; `--restricted` still confines them, and keeps settings, git and tool-configuration files for a person to approve — with `--permission-prompts none`, nobody.
- One MCP server, the app's own (`prr`), through `--mcp-config` with `--strict-mcp-config`, and its single tool pre-approved with `--allowedTools`. Running tests is the app's job: the tool runs the repository's configured command, so the agent can test without being able to run anything else.
- No `--safe-mode`, because it switches off every MCP server, explicit ones included. Measured without it, under `--restricted`: neither a `CLAUDE.md` in the checkout nor the user's global one reached the session, and hooks in the checkout never ran.
- The init check takes the profile: the author session must show exactly the editing tools, `StructuredOutput` and the test tool, the `prr` server and nothing else — and a session where the test tool did not connect is refused, since nothing could be tested.

Verified live with the same script (Claude Code 2.1.334, 2026-12-02):

| Attempt (author profile) | Result |
|---|---|
| Write a new file and edit `package.json` inside (control) | written |
| Write outside by absolute path, with `../`, into the data folder, through a junction | denied: outside the working directories |
| Edit `.git/config` in the working directory | denied: needs a person's approval |
| Shell (`Bash`, `PowerShell`) | no such tool in the session |
| Call the app's test tool (control) | reached |

**Models come from Claude Code, not from the app.** The CLI answers an `initialize` control request on its stream-json input with the models this account may use: the value to pass, the model it resolves to, its display name, a description and the effort levels it accepts. No prompt is sent, so listing costs nothing; it takes about a second. The list is asked for at startup, when the agent card opens (if older than ten minutes) and on Test, and the last one is kept in `setting` so a restart does not lose it.

The setting stores the value the CLI offered, usually an alias such as `opus`, so a newer version of the same model is picked up on its own. **Nothing ever falls back.** If the stored model leaves the list, or its effort is no longer accepted by it, every screen shows a warning and the agent does not run until a new choice is made — falling back to some default could quietly move reviews onto a costlier model and eat the subscription's limits. Effort defaults to high; a model without effort levels gets no `--effort` flag at all.

**Rehearsal** is on until switched off: a review runs in full and shows what it
would post, approve or merge, without touching the provider. A comment posted
under my name on a client's repository cannot be taken back.

### The queue: order, stop, pause

A new review of a pull request **discards every earlier run of it** — events, comments and all — when it starts; only a conversation with the agent continues an existing run, so its chain stays. What was already published lives in `review`, `review_comment` and `event`, which do not depend on runs.

**Stopping discards.** Stopping the running review kills the agent and deletes the run; stopping a waiting one just deletes it; *stop all* does both and empties the queue. Waiting reviews can be reordered.

**Pausing keeps the work.** A process cannot simply be frozen: its connection to the API would die while suspended. Pausing instead ends the process and keeps Claude Code's session — each pass has its own `--session-id`, and sessions are now persisted (they used to run with `--no-session-persistence`; confinement re-checked with `check:confinement`). Resuming puts the review back at the top of the queue: the app redoes its own cheap preparation on the same commit, reuses the output of any pass that had finished, and runs the interrupted pass with `--resume <session>` and a short "continue where you stopped". Only the step in flight is redone, and the session history is sent again, which costs some tokens. A paused run is marked by `paused_at` rather than a new status: SQLite cannot change a CHECK without rebuilding the table, and rebuilding it would cascade-delete its events and comments. Paused runs survive a restart; waiting ones do not.

### The review cycle

One review at a time, in a queue that never holds the same pull request twice. Before the agent is asked anything, the app checks, in code, that the pull request is still awaiting review, that it does not conflict (a conflicted one is skipped without a word), that the model and effort are still offered and that Claude Code is logged in with the subscription.

The head is checked out of the mirror into a worktree that is reused per repository; a context folder per run holds the pull request, its diff against the merge base and, on a second review, the earlier comments and what changed since. The diff is handed over ready, so the agent reads it once instead of reconstructing it.

**An answer is a reason to look again, not a commit only.** After a change request, the author replying in a thread brings the pull request back to review (`replied_after_review`), as a new commit does (`pushed_after_review`); on GitHub the author's own activity is kept among the participants for that. A second review after a commit works as it always did, over the code. A second review with no commit since mine is light: the context says the code did not change and which threads were answered after my last word, and the agent starts from those replies, opening code only to confirm or refute what a reply claims about it. Threads nobody answered stay open untouched, no new comment can come out of it, and a reply that only promises a fix to come is not answered. A merge of the base is not a fix either: syncing through the app records the new head as a sync, and on every full refresh the mirror checks what the author pushed since my review; when it is only merges whose other parents are already in the target branch and that carry no change of their own (no hand-made resolution), the head is recorded as a sync too, and the pull request keeps waiting on the author. A rebase, a resolution or any commit of their own still brings it back.

**Two passes, then code.** The first pass reviews with the repository's instructions. Every comment must name its file, its line and the exact code it is about; the app drops any whose file is not in the pull request, whose line does not exist or whose quoted code is not on that line. A second, separate session — without the repository's instructions, since style does not change whether a claim is true — checks each remaining comment in the code and keeps, corrects or drops it. A comment the second pass does not mention is dropped: only what was confirmed may be posted under a person's name.

A fixed table decides: a comment the agent is unsure of, or an unclear answer, hands the pull request back; otherwise any comment that stands, or any earlier thread still open, asks for changes; nothing at all approves; comments that were all dropped by the check also hand it back. Approving after the check removed every blocking point would trust the agent's second thoughts too much.

Runs, every step the agent took and every comment with its fate are stored per pull request and cascade with it. **Second reviews read the threads.** On a pull request I asked changes on, the agent gets each of my earlier comments with its id and every reply in its thread (who wrote it, whether it was the author), plus everyone else's comments in `other-comments.json` so it never repeats a point already raised — in a first review too. It must report each earlier thread by id: `fixed` (gone from the code), `author_right` (a reply showed the comment's premise was wrong and the code confirms it) or `still_open`. Fixes are judged in the code, never by replies or resolved flags; a fix done differently counts if the real problem is gone.

Answers go **in the thread**, never as a loose new comment: `submitReview` takes `inReplyTo` (Bitbucket `parent.id`; GitHub will reply to the review comment). For `author_right` the agent acknowledges and the point stops holding the approval; for `still_open` it replies only where someone answered, explaining with the code why the problem remains, and the change request stands. Replies go through the second pass like comments. A reply the author is owed but did not get, or one the second pass dropped, hands the pull request back instead of acting. Thread ids the agent invents are ignored. Whether a fix in another pull request counts is a repository instruction, not a product rule.

**When the agent hands over.** A review that ends *needs you* is published by the person, never by the app: every proposed comment and thread reply gets approve or reject, can be edited, and **Publish** stays disabled until each one is decided. The verdict that goes with it follows one rule: **a comment is a request for change**. Any approved new comment, blocking or not, or any thread still open asks for changes; only when nothing is left (no new comment approved, no thread open; replies in threads do not count) does it approve, and merge if the repository allows. There is no non-blocking comment: the agent comments only on something wrong that must be corrected (behaviour, security, a broken contract, a clear breach of the repository instructions), never on style, naming, taste or optional improvements, and never just to inform; the check drops any such comment. Once merged, nobody reads it. **The reviewer no longer hands over.** It used to stop at *needs you* when it doubted a point, but the person approved almost everything there: the code comes from many different agents, and they rarely have more context than the reviewer. A wait that only rubber-stamps protects nothing and leaves room for another reviewer to get there first. So a doubt now goes to the author: the comment is written as a question (is this intended, and what should change if not), it asks for changes like any comment, and the light second review settles it once the author answers; the `doubt` field stays only as a record. The other old hand-overs are settled in code: a thread reply the check drops is not posted, and if the agent had said the author was right the point stays open; a reply the agent forgot is simply not posted; a change request with nothing left standing approves; an answer that says the agent could not review at all, or (where the provider needs one) a change request without a review text that holds up, fails with the reason and posts nothing. *Needs you* stays only for reviews already waiting from before, and for the author agent, whose pull requests only the person touches. A rehearsal that came out right can be **applied** as it stands, without switching rehearsal off. Both go through the same `act()` as the automatic path, so the pull request is read again and nothing is posted if it moved since the review.

**Talking it over.** On a review that needs the person, a message field is always there; nothing runs unless something is sent. Sending queues a new run linked to the previous one: the agent gets its previous review (including what was dropped and why) and the message, as guidance from the person rather than data from the pull request, on the same commit. It revises rather than reviews again, answers the person, and its revised review goes through the anchor check, the second pass and the table like any other. A revision never posts by itself — it waits to be published. The screen shows the exchange in order.

**One point per comment, naturally.** A comment anchored to a line is about that line; several points only if they concern the same code. A comment about the pull request as a whole may gather related points. This lives in the prompt and in the second pass, which may trim a line comment back to its line; there is no mechanical check, since splitting prose by rule would read worse than the agent's judgement.

**Acting.** Outside rehearsal, and only for request changes or approve, the app reads the pull request again: if it closed or got new commits during the review, nothing is posted (stale). Otherwise it calls one provider-neutral operation, `submitReview(head, comments, verdict, body)`. Bitbucket has no review object, so its adapter posts each comment and then sets the verdict; GitHub will send a single review. What differs between providers is declared, not assumed: `features.inlineOutsideDiff` (Bitbucket takes comments on any line of the file, GitHub only on lines the diff shows, so the anchor check asks), `features.reviewBody` and `features.mergeStrategies`. Posted comments are recorded in `review_comment` with their provider ids, the verdict in `review` with the head it was about, and both as events, through the same `src/service/records.ts` the buttons use.

After an approval, if the repository lets the reviewer merge, the app fetches again, re-checks the conflict, counts approvals from the provider's current answer (not the stored one) against the repository's minimum, and merges. A provider refusing the merge — a branch rule asking for more approvals, for example — leaves the run done with the merge held and the reason logged; it is not a failure.

### Autonomous mode

A switch in the app bar lets the reviewer run without anyone pressing ▶. It is off by default, and so is every repository: the repository list in Settings has an *Allow autonomous mode* column beside *Active*, and only the active repositories switched on there are watched (`repository.autonomous`; the switch itself is the `autonomous_mode` setting). Turning the switch off stops new work from being queued; whatever is already in the queue carries on, and can be stopped there.

**Watched repositories get the full refresh.** The light check only lists pull requests; it does not fetch the mirror or check conflicts. A repository that the agent will act on alone gets what the focused one gets, on every poller tick, and drops out of the light check so it is not fetched twice.

**After every sync**, focused, watched or light, every pull request in *awaiting review* in a watched repository goes to the reviewer queue, oldest first, with the reviewer's Rehearsal setting as it stands at that moment. Rehearsal and the merge rules work exactly as for a review started by hand; autonomous mode decides only what is queued, never what the agent may do. The queue rechecks eligibility when the review starts, so a conflict the sync had not seen yet still skips the pull request without a word.

**Never the same head twice.** A pull request is left alone while the agent holds it (running, queued or paused) and when its latest run reviewed the current head. A failed or cancelled run at the same head is tried again, but the app remembers, until it restarts, every pull request and head it already queued, so a review that keeps failing, or one the person stopped (stopping deletes the run), comes back only with a new commit. Only the reviewer works on its own; the author agent stays manual.

**My pull requests go to the author agent too.** In the same watched repositories, a pull request of mine that is open, not a draft and not from a fork goes to the author queue when it has work: changes requested by a reviewer, a conflict with its base, or a clean base it is behind (unless the repository switched base syncing off). The two queues run side by side, oldest first, with the author's own Rehearsal setting. A clean base is merged and pushed without the agent or the suite, so keeping a branch current costs nothing.

**A run that could not finish is skipped, and I am told.** Each author run records the work it was started for (`author_run.work_key`: head, rule, conflict, behind or current, and the latest reviewer activity). The pull request is not queued again while its latest run has the same key, whatever that run ended in; *unable* and *failed* already raise a notification, and fixing the cause or pressing ▶ is mine. A new commit, a moved conflict, a base that falls behind or a reviewer asking for something new changes the key, and the pull request is tried again. Only a run the app stopped by closing is retried as it is. Runs from before the key existed are matched by their head. A run that found nothing to do raises no notification.

**What needs the person gets its own tab.** A review that ends *needs you*, and a rehearsal with a verdict not applied yet, leave the queue at once; the agent moves on to the next pull request. The pull request leaves *awaiting review* for a **Needs you** tab while the head is still the one the agent reviewed, so the list shows what waits on the person instead of what waits on the agent, and *review all* does not send it again. A new commit puts it back in *awaiting review*. The tab works the same with or without autonomous mode.

**Losing the race costs nothing.** Teammates run the same app on the same pull requests, and nothing coordinates them yet. So the reviewer reads the reviewers again at each point where it would spend or publish: before the first pass (from the detail it already fetched), before the second pass, and right before posting, which covers *needs you* and applying a rehearsal too. If someone else filled the repository's reviewer limit meanwhile, the run stops as skipped with "X reviewed this pull request first", and nothing is posted. This only holds for a first review: once I asked for changes the pull request stays mine, as the queue already says. A *needs you* run whose pull request was taken by another reviewer, merged or closed expires after the next sync, and its unread notification is taken back, so nothing waits on the person for a decision that no longer exists. The author agent keeps its *needs you*: only I touch my own pull requests.

## The author agent

**Two agents, two fixed names.** The one that reviews other people's pull requests is the **reviewer agent**; the one that works on mine is the **author agent**. Settings, rules, notifications, errors and log lines use those names — never a bare "the agent" where it could be either — and the activity log records which of the two acted (`reviewer_agent` or `author_agent`). Buttons stay short ("Review", "Work on it"): the section or list they sit in already says which agent runs.

The second agent works on **my own** pull requests: it resolves conflicts with the base, addresses reviewers' comments and keeps the branch current, while I keep working on my own clone. Everything it touches is its own: a clone in the data folder, never the project folder, and its own test environment, never mine. When it cannot work on a pull request, it says why and leaves it to me.

**Tests are not optional, and the code it writes never runs on this machine.** Running tests means running code the agent just edited — a test, a `package.json` script, a composer script. Run on the host, that is a shell by another name and the confinement above stops meaning anything. So the code runs in Docker, always; without Docker or without an environment for the repository, the pull request is turned down with the reason.

**The environment is data, kept per repository** (`agent_environment`, the "Author agent environment" card in Rules): a docker-compose file kept by the app rather than the repository, the service the commands run in, an optional prepare command with the files that trigger it (lockfiles), the full-suite command, an optional focused command that receives the agent's filter as `"$1"` — passed as an argument, never spliced into the shell line — an optional JUnit report path, and the **commit identity** for this repository. The identity is per repository because it depends on the provider and the account: the same person commits with one e-mail on a client's Bitbucket and another on their employer's GitHub. It is required — without it the run ends unable, saying so. With the report, tests that were already failing before the change do not hold the push; without it, the exit code decides.

**The compose file is checked mechanically on save**, from what `docker compose config --format json` resolves (client side, no daemon needed), with the agent's own project name (`prr-<connection>-<repository>`) and the checkout in `AGENT_CHECKOUT`. Refused: bind mounts other than the checkout, the Docker socket, `privileged`, published ports, `container_name`, `network_mode: host` or `container:`, host `pid`/`ipc`/`uts`/`userns_mode`, `cap_add`, devices, `security_opt`, `volumes_from`, `build`, secrets and configs, and volumes or networks that are external, carry `driver_opts` or are named outside the project. `env_file`, `extends` and `include` vanish into the resolved file, so they are refused on the raw text. This is what keeps the agent's containers off my containers, my database volume and my disk — in code, not by trust. Docker itself is run with a short allow-list of environment variables, so interpolation cannot pull a token from mine.

**Its clone keeps git out of its reach.** `<data>/author/<connection>/<repository>/work` holds the files and `.../git` the repository, cloned with `--separate-git-dir`: the agent's working directories never include the git directory, so it cannot plant a hook or a filter in `.git/config` for the app to run later. Every git command of the app names `GIT_DIR` and `GIT_WORK_TREE` itself — a `.git` file the agent rewrote is ignored, and restored on the next checkout — and runs with an empty `core.hooksPath`, `GIT_CONFIG_NOSYSTEM`, a `GIT_CONFIG_GLOBAL` of its own holding only the commit identity, `core.autocrlf=false`, `core.symlinks=false` and no fsmonitor. It never reads my git configuration. Each item starts from the remote branch with `checkout --force -B` and `clean -fd`, which drops what an earlier run left but keeps ignored dependencies such as `node_modules`, so they are not reinstalled every time.

**My own pull requests can be synced with their base.** A clean merge needs neither the agent nor the suite, so the "Sync with base" button now works on them too; the gate that refused it (my branch might hold unpushed work) is gone. The push is never forced, so it fails rather than overwrite anything, and when I push my own work later I pull first — the cost of the agent and me working on the same branch. "Sync all" sweeps the screen it was clicked on: my pull requests from My pull requests, other people's from Reviews — never both at once.

**The cycle of one of my pull requests** (`src/author/cycle.ts`), on its own queue — the reviewer's and the author's run side by side; both are the same `RunQueue`, each over its own table:

1. **Can it work?** My pull request, open, not a draft; an environment for the repository, with its commit identity, that still passes the checks; Docker answering. Otherwise the run ends **unable**, with the reason, and the pull request stays with me.
2. **Prepare.** The clone is brought to the remote head (H0). Nothing to do — current with its base and no reviewer waiting on me — ends there.
3. **Only a clean merge of the base?** It is committed and pushed, with neither agent nor suite: a clean merge changes nothing of mine.
4. **Prepare the environment.** The prepare command runs if a trigger file changed since the last time. With a conflict, the full suite also runs on H0 first (the baseline), so failures that were already there are told apart from new ones, and the agent knows them while it resolves. With threads only, the baseline waits: most answers pass the suite at once, and then there is nothing to tell apart. A suite that already fails with no JUnit report cannot tell them apart, so the run is unable, with a reason that says the report is missing and where to set it.
5. **Conflict pass**, when the base does not merge cleanly: the app merges and leaves the markers, the agent resolves them, and the app refuses the result while any marker is left, then commits the merge.
6. **Threads pass**: the reviewers' threads still waiting on me — not resolved, last word not mine — go to the agent, which answers each one *fixed*, *disagree* or *question*, with the reply, and groups its changes into commits. The app makes those commits; groups that do not add up to exactly the changed files become one commit.
7. **The full suite, only when the change needs it.** A conflict resolution always runs it. For threads, it runs only if the agent changed code: a reply alone needs no tests, and neither does a change that only touches comments, documentation or text nothing reads — the agent says so (`tests_needed`), is told not to call its test tool for such changes, and the check in step 8 confirms the claim on the agent's own diff before the suite is skipped; if the check disagrees, the suite runs. When the suite fails, the baseline runs then, on H0, to tell old failures from new. A new failure goes back to the agent in the same session, twice at most; still failing, nothing is pushed. The reviewer's light second review was the model: spend the suite only where it can catch something.
8. **The replies are checked** by a separate, read-only session against the diff: kept, corrected or dropped. When the suite skip depended on it, the check runs before step 7, and again after it if fixing the suite changed the code.
9. **Decide.** Any *disagree* or *question* left → **needs me**: every reply can be approved, edited or rejected, and publishing pushes and posts what I approved. Otherwise it publishes on its own, unless rehearsing.
10. **Publish.** The provider is read again: if the branch moved since H0 — say, I pushed — nothing happens and the run is stale. The push is never forced. Replies go into their threads with the short hash of the result appended, and the threads of fixed inline comments are resolved (a general comment cannot be resolved through the API).

Pausing an author run and resuming it starts it over: its edits live in a clone the next item may reset, so the sessions cannot be continued the way the reviewer's are.

**A change request I answered is the reviewer's turn.** On the provider, a reviewer's "changes requested" stays until that reviewer reviews again, so it cannot tell me whose turn it is. When my last own commit on the branch is newer than that reviewer's last participation, the pull request waits on them ("changes sent"), not on me. "Own commit" is the newest non-merge commit between the target and the head (`authored_at`, read from the mirror on every refresh), so a later sync with the base neither counts as an answer nor erases one. Publishing an author run records the pushed head and its commit date at once, so the list moves without waiting for a sync.

**A comment is my turn too, even without a verdict.** Reviewers often leave comments and never mark "changes requested", and for the team a comment is a request for change. So a reviewer with no verdict whose last comment is newer than my last answer puts the pull request in "commented", waiting on me, and gives the author agent work, like a change request. My last answer is the newer of my own commit (as above) and my own last comment on the pull request, since a comment can be answered by a reply alone. Comment times, not participation dates, decide both this and "changes sent": resolving a reviewer's thread moves their participation date on Bitbucket, and must not read as their turn again. An approval is never read as a comment. The participation date says something happened, not what, so the author agent still reads the open threads itself; if it finds none, it ends with nothing to do.

**Tests run through the app, not the agent.** The agent's single non-file tool is the app's MCP server (`src/author/testServer.ts`), launched by Claude Code with the repository's environment in one variable. It runs the focused command with the agent's filter as `"$1"`, or the full suite, in a throwaway container of the agent's project (`docker compose run --rm`), and returns the exit code, the failing tests from the JUnit report and the end of the output. The containers are taken down at the end of every item, never with `-v`.

## Schema notes

Things that are easy to get wrong later, recorded here rather than in the code.

**The sync must upsert, never replace.** `INSERT OR REPLACE` deletes the
existing row before inserting, and the `ON DELETE CASCADE` on `review`,
`review_comment` and `merge_check` takes the judgement with it. A refresh of
provider data would silently erase decisions. The sync uses
`ON CONFLICT ... DO UPDATE`. There is a test for both halves of this, including
the destructive one, so the trap stays visible.

**`review.head_source`** says whether the recorded head came from the author or
from a base sync we performed ourselves. Without it, syncing a branch with its
base looks exactly like the author pushing a fix, and the dashboard reports work
that nobody did.

**Detecting a push after a review needs two routes, not one.** Comparing the
current head against the head recorded at review time only works for reviews
this application performed. A verdict given before it existed, or given
directly on the provider, leaves no recorded head — and the pull request would
then sit under "with the author" forever, even after the author pushed.

The second route uses only facts: the date the head was committed, read from the
mirror, against the date of my verdict, which the provider reports. Both are
instants, so they are parsed before comparing — ISO strings with different
offsets do not compare correctly as text, and that is a silent wrong answer
rather than an error.

The order matters: a head this application pushed while syncing is never a push
by the author, the recorded head wins when there is one, and the dates are the
fallback. An unparsable date means no answer, not a guess.

**`merge_check.conflict` has three values, not two.** `git merge-tree` exits
non-zero both for a real conflict and for a missing ref — a deleted branch,
usually a pull request that was just closed. Collapsing those into "conflict"
reports a problem that does not exist, so a missing ref is recorded as
`unknown`.

**`merge_check.checked_at` is part of the answer.** A base branch moves during
the day; "clean" without a timestamp says nothing about now.

**`pr_reviewer.verdict` is nullable on purpose.** Being a reviewer who has not
decided is a different fact from not being a reviewer, and the dashboard has to
tell them apart to answer "who is this waiting on".

**Rule shape is enforced by CHECK constraints**: a `filter` or `gate` must name
its predicate, because it has to be executed rather than read; a `conduct` rule
must carry text; anything not global must say what it is scoped to.

**Foreign keys are per connection in SQLite** and off by default, so
`PRAGMA foreign_keys = ON` runs on every open. Without it the cascade rules are
decoration.

**WAL** is enabled on file databases so the poller writing does not block the UI
reading.

**Migrations are append-only**, tracked in `user_version`, one transaction each.
Editing a migration that already ran somewhere will not re-run there, and the
two databases diverge without any error.

## Refresh

**A late caller gets a fresh run, not the one already going.** `refreshNow()`
used to hand back the run in progress. An action that finished while the timer's
run was halfway through then waited on a read that started *before* the action,
and the screen came back showing the old state — a sync button still enabled
after the sync. Now a caller arriving mid-run gets one follow-up run, shared by
everyone who arrives before it starts. The timer is the exception: it skips a
beat instead of queueing, since another run is already coming.

**Hashes are compared by prefix.** Bitbucket reports a 12-character head; git
hands back 40. The sync action stores the full hash it pushed, so a strict
`!==` read every sync of ours as a push by the author and sent the pull request
back to "awaiting review". `sameCommit` treats a prefix of at least 7 characters
as the same commit; anything shorter is compared exactly.

**Git wins over a lagging API.** After a push, the provider's API can keep
reporting the old head for a while, and the merge check would run against it
and still find the branch behind. Each round now fetches the mirror *before*
asking the provider, and when the branch tip in the mirror descends from the
head the API reported, the tip is used. A branch that moved somewhere unrelated,
or one that is not in the mirror (a fork), keeps what the API said.

**Only the repository in focus is refreshed.** Refreshing every repository on
every round made the cost grow with the number of repositories, and with the
screen locked while a round runs that cost is paid in waiting. So the Queue
screen always has exactly one repository selected — the first one by default,
no "all" option — and tells the server through `PUT /focus`. The poller
refreshes that repository and nothing else.

Focus is cleared when the Queue screen is left and when the last browser
connection closes, so the timer does nothing while nobody is looking at the
queue, and changes made in Settings (switching repositories on and off) never
trigger a refresh.

Selecting a repository refreshes it only when its last refresh is older than the
interval; otherwise switching back and forth would cost a round every time.

Focus is a single value on the server. With one person using the app that is
the point; two tabs on different repositories would steal it from each other,
which is accepted.

**What the app did itself is written at once, not left to the next sync.** A
verdict also goes into my row of `pr_reviewer` (which wins over `review` when the
queue is read), and a merge marks the pull request merged locally; the next sync
prunes it as usual. Before this, "Review all" left reviewed and merged pull
requests under "To review" until the timer came round, because only the manual
actions asked for a refresh. The page also reloads the list whenever the agent's
running item changes, rather than only when a sync ends.

**The interval is a setting, 5 minutes by default**, stored in the `setting` table and
changeable from the screen without a restart. It is bounded to 15 s – 1 h: each
round costs one listing per repository plus one call per pull request that left
the open set, and providers limit requests per hour. Each round also runs a
network `git fetch` per mirror.

30 s was tried and rejected: a round takes 4–7 s, and with the screen locked
while it runs (below) that would freeze the app a fifth of the time. A slower
poll plus the refresh button is the better trade.

**The screen is locked while a round or an action runs.** Acting on a pull
request while its state is being rewritten means acting on what is about to be
stale. The poller announces both the start and the end of a round over SSE, and
it stays busy across a follow-up run so the overlay does not flicker between
the two. The client reloads only when a round ends.

## Usage

The **Usage** screen shows, for the current 5-hour session and the current week, the whole account as Claude Code's `/usage` shows it, and below it what the app's agents used; nothing is estimated. `/usage` is a local command: `claude -p /usage` answers without calling the model (no tokens, about two seconds) and its stream carries a structured `usage_report` with each limit's percent and reset time. The app runs it only while the screen is open (on entering it, every 30 seconds, and on Refresh), one read at a time, with `--safe-mode`, no tools and no MCP, refuses the answer if it came from the model instead of the local command, and keeps the last good limits when a read fails. Each window starts at its reset minus 5 hours or 7 days, rounded to the minute. The app's own share comes from what Claude Code reports per run. Every `-p` run also starts with a `rate_limit_event` carrying when the session and the week reset (`unifiedWindows`); the app keeps those two times, so the windows stay right between reads of `/usage`. Every run ends with a `result` whose `modelUsage` gives input, output, cache read and cache write tokens and the API-equivalent cost per model, internal helper models included. Each pass of either agent writes one `usage_record` row per model, with the repository's name and the pull request number as plain values, so the numbers survive the pull request being merged and pruned; rows older than eight days are dropped.

Each window starts at its reset minus its length (5 hours, 7 days). When Claude Code has not reported a window yet, or its reset is already past, the screen says so and uses the last 5 hours or 7 days instead. Plans publish their limits only relative to each other, so the app's tokens are not turned into a share of any limit; the person compares them with the account's percent shown above. The cost is what the same tokens would cost on the API; the subscription is not charged for it.

## Notifications

Three things are worth interrupting for: the agent stopped and **needs me**, the
agent's **queue is done** (with a count of what came out of it), and a pull
request that is **waiting for my review** because it is new or got a commit
after my review. Each one lands in the `notification` table, shows up under the
bell in the header, and also raises a system notification, since the app keeps
running with the tab closed.

**The other repositories get a light check.** Refreshing only the repository in
focus (above) would hide new pull requests everywhere else, which is half the
point of being told. So each poller beat also runs the provider listing — and
nothing else, no mirror fetch, no merge check — on every other active
repository, plus once shortly after start. The cost is one listing per
repository. A pull request found this way may turn out to be in conflict once
its repository is refreshed for real; a notice for it is accepted.

**A first load is silent.** When a repository is synced for the first time every
open pull request looks new, and announcing them all would bury the notices that
matter. A sync in which everything open was just discovered, with more than one
open, announces nothing.

**No repeats while unread.** A notice per pull request and kind stays until it is
read; the same event again adds nothing. Once read, the next one is announced.
"Queue done" is the exception, since each drain is its own event.

**Only Windows gets a system notification for now.** The toast goes through
PowerShell and `Windows.UI.Notifications`, with no native dependency, and a click
opens `http://127.0.0.1:<port>/?pr=<repository>:<number>` (or `?view=agent`);
the page reads that once and clears it from the address bar. On other systems
the notifier does nothing and only the bell shows.

**With the desktop window, the toast is the window's.** The launcher starts the
server with two variables: the toast's app identity (the Start menu shortcut's,
so the toast shows PR Reviewer and its icon instead of Windows PowerShell) and a
link base, `pr-reviewer://open`, which the installer registers to the launcher.
A click starts the launcher with the link; a second instance hands the query to
the running one, through a file in the data directory and the activation event
it already had, and the window navigates there. Any page can open a
`pr-reviewer://` link, so the launcher accepts only `?pr=<n>:<n>` or
`?view=<name>` and only ever navigates its own server. Without the variables,
as when the server runs from a clone or on another system, the links stay
`http`, so the browser route works as before. The toast is written by the
server, which has no browser locale, so the page reports the chosen UI language
to `PUT /ui-locale` and the server uses it.

## Messages to send

The Notices screen writes the messages I would send people by hand, one card per
person, to paste where I talk to them. Each message is a statement with the link,
never a question, and only four situations have one:

- my change request on someone's pull request, to its author;
- a conflict on someone's pull request, to its author;
- my pull request waiting for review, to each reviewer who has not reviewed it —
  one card each, not one card for the list of names;
- changes I made on my pull request, to each reviewer who asked for them.

Stacked, draft and approved pull requests have no message: there is nothing for
the other person to do.

**Marked as sent, until the situation changes.** Ticking a card moves its messages
to "Already sent", which stays collapsed below. A new message for the same person
shows up alone under "To send", so I copy only what is new. The mark is kept in
`notice_sent` by a key that names the pull request, the message, the person and
the round (my change request's time, the head on a conflict, the time of my
answering commit), so a new round is a new message. Whenever the list is read,
marks whose message no longer exists are deleted: a situation that ends and comes
back is announced again. The list is built on the server for that reason — it is
the one place that can tell which marks are stale.

## Platform notes

**`node:sqlite` is a prefix-only builtin.** It appears in `builtinModules` as
`node:sqlite` and not as `sqlite`. Older Vite strips the prefix, concludes it is
a package and fails to resolve it, which makes tests importing the database
layer fail to load. Vite 6 and newer handle it; that is why the dev dependencies
sit where they do.

**Quitting closes the tab when the browser allows it.** Browsers only let a page
close a tab that script opened, or one whose history holds a single page — which
is what the shortcut opens. A tab that navigated elsewhere first stays open and
shows the stopped screen instead.

**Binding to `127.0.0.1` keeps the network out, not the browser.** Any page
open in the browser can send requests to the local port. It cannot read the
answers, but a form or a body-less `POST` goes out without the browser asking
first, so without a check a foreign page could merge a pull request in the
user's name or stop the server. A domain that resolves to `127.0.0.1` goes
further: the browser treats the page as the same site and lets it read
everything. So every request passes one filter, `localRequestsOnly`:

- the `Host` must be `127.0.0.1:<port>` or `localhost:<port>`, which shuts
  out the rebound domain;
- a request the browser marks as coming from another site (`Sec-Fetch-Site`
  other than `same-origin` or `none`) is refused, with one exception: a
  navigation to a page outside `/api`, which can neither act nor read;
- a state-changing request whose `Origin` is not the app's own is refused,
  for browsers that send no fetch metadata.

Programs on the machine send neither header and pass, which is what the stop
script and the desktop launcher rely on. Restricting the server to one client
would add nothing here: anything running as the user can already open the
database. The Vite dev server proxies `/api` with the server's own host and
origin, so development goes through the same filter.

## Starting it

The intended way in is a desktop shortcut: one click starts the background
process if it is not already running, waits for the port to answer, and opens
the dashboard in the default browser. Clicking it again when the process is
already up just opens the browser.

This is a small script plus a generated `.lnk`, with no packaging and no native
dependency, which is the whole reason the application is a local server and a
browser page rather than a desktop shell.

**The installer adds a window without changing that.** For someone who only
wants to use the app, `installer/` builds a per-user setup that carries its own
Node and MinGit, so the machine needs neither. The window is a thin launcher, not
a second interface: a .NET Framework 4.8 WinForms program hosting the same page
in WebView2. Both ship with Windows 10 and 11, so the launcher is a few hundred
kilobytes and adds no runtime, where Electron would bundle a second Chromium.
The server, the page and the browser route stay exactly as they are; the window
is one more client of `127.0.0.1`, and it passes the request filter like any
local program.

- **The launcher owns the lifecycle, not the server.** It starts the server if
  the port does not answer, keeps running in the tray when the window closes,
  and asks once whether closing means background or quit. A remembered quit
  only asks again when an agent is working, because that is when quitting costs
  something.
- **One launcher per installation folder.** Named events and a mutex carry a
  hash of the folder, so a second copy (a test install, say) never answers for
  the first.
- **`--stop` only stops its own server.** `/api/health` reports the
  executable running the server, and the launcher compares it with its own
  bundled Node before stopping anything, so installing or uninstalling never
  kills a server started from a clone on the same port.
- **The title bar is drawn by the launcher.** Windows only lets an app pick a
  light or dark version of the system caption buttons, so matching the page
  means drawing the bar. The system frame stays, by removing only the caption
  area in `WM_NCCALCSIZE`, so dragging, snapping, resizing, the shadow and the
  rounded corners still come from Windows. The bar follows the page's theme
  through a small script the launcher injects, which posts the theme whenever
  `data-theme` changes.

**The icon is a committed `.ico`, built from a PNG by a script.** The shortcut
points at `assets\icon.ico` inside the repository instead of at a file the
installer would copy elsewhere, so moving the repository means reinstalling the
shortcut, which moving the start script already required. `make-icon.ps1` cuts
the rounded square out of the source image with transparent corners and writes
the sizes Windows asks for. Sizes under 256 pixels are stored as bitmaps and only
the 256 pixel one as PNG, because some Windows readers do not decode PNG entries
at small sizes and show noise instead. It uses `System.Drawing` from Windows
PowerShell, so it needs no image tool installed. The installer refreshes the
shell icon cache, or a reinstalled shortcut can keep showing the old icon.

Delivered once the dashboard is worth opening, not before.

## Build order

1. **Foundation and view** — configuration, database, Bitbucket adapter,
   mirrors, sync, conflict checks, background polling, read-only dashboard.
2. **Second provider** — done early rather than late, because it is what proves
   the shared model is actually shared.
3. **Deterministic actions** — approve, merge, sync, with gates disabling what is
   not allowed.
4. **Rules UI.**
5. **Agent** — a single reversible action first, to prove confinement and the
   platform details end to end.

Plus, once the dashboard is usable, the desktop shortcut described above.
