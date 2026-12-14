import { beforeEach, describe, expect, it } from "vitest";

import { AgentQueue } from "../src/agent/queue.ts";
import { createRun, getRun, updateRun } from "../src/agent/runs.ts";
import { createAuthorRun, getAuthorRun, NOTHING_TO_DO, updateAuthorRun } from "../src/author/runs.ts";
import { openDatabase, type Database } from "../src/db/database.ts";
import { createConnection, createRepository, setSetting } from "../src/db/store.ts";
import { setPolicy } from "../src/rules/store.ts";
import { Notifications, toastFor, UI_LOCALE_KEY } from "../src/service/notifications.ts";
import { createNotifier, notificationLinkBase, toastXml, type Toast } from "../src/service/notifier.ts";
import { Poller } from "../src/service/poller.ts";
import type { RefreshOutcome } from "../src/service/refresh.ts";

const NOW = "2026-12-02T12:00:00.000Z";

function seed(): { db: Database; repositoryId: number; toasts: Toast[]; notifications: Notifications } {
  const db = openDatabase(":memory:");
  const connectionId = createConnection(
    db,
    { provider: "bitbucket", host: "h", workspace: "w", label: "l", identityRef: "me", identityName: "Me", token: "t" },
    NOW,
  );
  const repositoryId = createRepository(db, { connectionId, name: "app" }, NOW);
  setPolicy(db, "only_when_requested", repositoryId, false, NOW);
  for (const [number, author] of [
    [7, "author"],
    [8, "me"],
  ] as const) {
    db.prepare(
      `INSERT INTO pull_request (repository_id, number, title, author_ref, source_branch, target_branch, head, url, draft, state, created_at, seen_at)
       VALUES (?, ?, 'Add search', ?, 'feature', 'main', 'abc', 'u', 0, 'open', ?, ?)`,
    ).run(repositoryId, number, author, NOW, NOW);
  }
  const toasts: Toast[] = [];
  const notifications = new Notifications(db, { kind: "none", show: (toast) => toasts.push(toast) }, "http://127.0.0.1:4319");
  return { db, repositoryId, toasts, notifications };
}

const outcome = (repositoryId: number, discovered: number[], pushed: number[], open = 5, requested: number[] = []): RefreshOutcome => ({
  repository: "app",
  repositoryId,
  checked: 0,
  error: null,
  sync: { repositoryId, open, discovered, pushed, requested, departed: [], pruned: [] },
});

describe("Notifications", () => {
  let context: ReturnType<typeof seed>;
  beforeEach(() => {
    context = seed();
  });

  it("announces a new or updated pull request that is waiting for review, and not my own", () => {
    const { notifications, repositoryId, toasts } = context;

    notifications.fromSync([outcome(repositoryId, [7, 8], [])]);

    expect(notifications.list().map((item) => [item.kind, item.number, item.detail["reason"]])).toEqual([["to_review", 7, "new"]]);
    expect(toasts).toEqual([{ title: "Novo PR para revisar", body: "app #7 — Add search", url: "http://127.0.0.1:4319/?pr=1:7" }]);
  });

  it("announces as new a pull request I was just asked to review", () => {
    const { notifications, repositoryId, toasts } = context;

    notifications.fromSync([outcome(repositoryId, [], [], 5, [7])]);

    expect(notifications.list().map((item) => [item.kind, item.number, item.detail["reason"]])).toEqual([["to_review", 7, "new"]]);
    expect(toasts.map((toast) => toast.title)).toEqual(["Novo PR para revisar"]);
  });

  it("stays quiet when the author agent found nothing to do, and speaks when it did something", () => {
    const { db, notifications, repositoryId } = context;
    const idle = createAuthorRun(db, repositoryId, 7, false, NOW);
    updateAuthorRun(db, idle, { status: "done", reason: NOTHING_TO_DO });
    notifications.fromAuthorRun(getAuthorRun(db, idle)!);
    expect(notifications.list()).toEqual([]);

    const worked = createAuthorRun(db, repositoryId, 8, false, NOW);
    updateAuthorRun(db, worked, { status: "done" });
    notifications.fromAuthorRun(getAuthorRun(db, worked)!);
    expect(notifications.list().map((item) => [item.kind, item.number])).toEqual([["author_done", 8]]);
  });

  it("says in the interface language why the author agent could not work", () => {
    const row = {
      id: 1,
      kind: "author_unable" as const,
      repositoryId: 1,
      number: 5,
      label: "app #5 — My change",
      detail: { reason: "english text", code: "baseline_failing_without_junit", params: "{}" },
      createdAt: NOW,
      readAt: null,
    };

    expect(toastFor(row, "pt-BR", "http://x").body).toMatch(/^app #5 — My change — A suíte de testes já falha neste PR antes de qualquer mudança do agente/);
    expect(toastFor(row, "en", "http://x").body).toMatch(/— The test suite already fails on this pull request/);
    expect(toastFor({ ...row, detail: { reason: "an old reason" } }, "pt-BR", "http://x").body).toBe("app #5 — My change — an old reason");
  });

  it("does not repeat what is still unread, and announces again once read", () => {
    const { notifications, repositoryId } = context;
    notifications.fromSync([outcome(repositoryId, [], [7])]);
    notifications.fromSync([outcome(repositoryId, [], [7])]);
    expect(notifications.unread()).toBe(1);

    notifications.read(notifications.list()[0]!.id);
    notifications.fromSync([outcome(repositoryId, [], [7])]);
    expect(notifications.unread()).toBe(1);
    expect(notifications.list()).toHaveLength(2);
  });

  it("stays quiet on a repository's first load, when everything looks new", () => {
    const { notifications, repositoryId } = context;

    notifications.fromSync([outcome(repositoryId, [7, 8], [], 2)]);

    expect(notifications.list()).toEqual([]);
  });

  it("says when the agent needs me and when its queue is done, in the chosen language", () => {
    const { db, notifications, repositoryId, toasts } = context;
    setSetting(db, UI_LOCALE_KEY, "en", NOW);
    const runId = createRun(db, repositoryId, 7, "review", true, NOW);
    updateRun(db, runId, { status: "needs_you" });

    notifications.fromRun(getRun(db, runId)!);
    notifications.queueDone([getRun(db, runId)!]);

    expect(toasts.map((toast) => toast.title)).toEqual(["The reviewer agent needs you", "The reviewer agent's queue is done"]);
    expect(toasts[1]).toMatchObject({ body: "1 reviewed, 1 need you", url: "http://127.0.0.1:4319/?view=agent" });
    notifications.readAll();
    expect(notifications.unread()).toBe(0);
  });

  it("takes back the unread call for help on a pull request whose review expired, and nothing else", () => {
    const { notifications, repositoryId } = context;
    notifications.add({ kind: "needs_you", repositoryId, number: 7, label: "app #7", detail: {} });
    notifications.add({ kind: "needs_you", repositoryId, number: 8, label: "app #8", detail: {} });

    notifications.dismiss("needs_you", repositoryId, 7);

    expect(notifications.list().map((row) => row.number)).toEqual([8]);
  });

  it("clears everything, read or not", () => {
    const { notifications, repositoryId } = context;
    notifications.fromSync([outcome(repositoryId, [], [7])]);
    notifications.queueDone([]);
    const changes: number[] = [];
    notifications.onChange((unread) => changes.push(unread));

    notifications.clear();

    expect(notifications.list()).toEqual([]);
    expect(changes).toEqual([0]);
  });
});

describe("toasts", () => {
  it("escapes what goes into the toast", () => {
    expect(toastXml({ title: 'a<b>&"c"', body: "x", url: "http://h/?pr=1:2&y" })).toContain("a&lt;b&gt;&amp;&quot;c&quot;");
  });

  it("only knows how to notify on Windows", () => {
    expect(createNotifier("win32").kind).toBe("windows");
    expect(createNotifier("linux").kind).toBe("none");
    expect(createNotifier("darwin").kind).toBe("none");
  });

  it("links to the desktop window when the desktop app started the server, and to the browser otherwise", () => {
    expect(notificationLinkBase(4319, {})).toBe("http://127.0.0.1:4319");
    expect(notificationLinkBase(4319, { PR_REVIEWER_LINK_BASE: "pr-reviewer://open/" })).toBe("pr-reviewer://open");
    expect(notificationLinkBase(4319, { PR_REVIEWER_LINK_BASE: "x\" onload=\"y" })).toBe("http://127.0.0.1:4319");
    expect(toastFor({ id: 1, kind: "to_review", repositoryId: 3, number: 7, label: "x", detail: {}, createdAt: NOW, readAt: null }, "en", "pr-reviewer://open").url).toBe(
      "pr-reviewer://open/?pr=3:7",
    );
  });

  it("names an updated pull request differently from a new one", () => {
    const row = { id: 1, kind: "to_review" as const, repositoryId: 1, number: 2, label: "x", detail: { reason: "updated" }, createdAt: NOW, readAt: null };
    expect(toastFor(row, "pt-BR", "http://h").title).toBe("PR atualizado para revisar");
  });
});

describe("Poller light check", () => {
  it("syncs the other repositories lightly and reports what came back", async () => {
    const { db } = seed();
    const calls: { ids: number[] | undefined; light: boolean | undefined }[] = [];
    const reported: RefreshOutcome[][] = [];
    const poller = new Poller(db, {
      dataDir: "unused",
      refresh: async (_db, options) => {
        calls.push({ ids: options.repositoryIds, light: options.light });
        return [];
      },
      lightCheck: () => [1, 2, 3],
      onSynced: (outcomes) => reported.push(outcomes),
    });
    poller.setFocus(2);

    await poller.checkOthers();

    expect(calls).toEqual([{ ids: [1, 3], light: true }]);
    expect(reported).toEqual([[]]);
  });
});

describe("AgentQueue hooks", () => {
  it("reports each finished review and, at the end, everything it reviewed", async () => {
    const { db, repositoryId } = seed();
    const finished: number[] = [];
    const drained: number[][] = [];
    const queue = new AgentQueue(
      db,
      { dataDir: "unused" },
      async (database, runId) => updateRun(database, runId, { status: "needs_you" }),
      { onFinished: (run) => finished.push(run.id), onDrained: (runs) => drained.push(runs.map((run) => run.id)) },
    );

    const first = queue.enqueue(repositoryId, 7, true);
    const second = queue.enqueue(repositoryId, 8, true);
    await queue.whenIdle();

    expect(finished).toEqual([first.runId, second.runId]);
    expect(drained).toEqual([[first.runId, second.runId]]);
  });
});
