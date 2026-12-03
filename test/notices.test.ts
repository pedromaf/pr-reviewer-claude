import { beforeEach, describe, expect, it } from "vitest";

import { openDatabase, type Database } from "../src/db/database.ts";
import type { QueueItem } from "../src/db/store.ts";
import type { ReviewerState } from "../src/queue/classify.ts";
import { buildNotices, listNotices, markNotices } from "../src/queue/notices.ts";

const NOW = "2026-12-03T12:00:00.000Z";
const ME = "account:me";

function reviewer(name: string, verdict: ReviewerState["verdict"]): ReviewerState {
  return { userRef: `account:${name.toLowerCase()}`, name, verdict, participatedAt: null };
}

function item(rule: string, overrides: Partial<QueueItem> = {}): QueueItem {
  return {
    repositoryId: 1,
    repository: "app",
    connectionId: 1,
    connectionLabel: "Acme",
    identityRef: ME,
    number: 1,
    title: "Title",
    author: "Author",
    url: "https://example.test/1",
    head: "aaaa",
    draft: false,
    fork: false,
    sourceBranch: "feature",
    targetBranch: "main",
    createdAt: "2026-11-20T00:00:00Z",
    reviewers: [],
    myVerdict: null,
    myVerdictAt: null,
    reviewedHead: null,
    headSource: null,
    headCommittedAt: null,
    authoredAt: null,
    conflict: "clean",
    commitsBehind: 0,
    checkedAt: null,
    openComments: 0,
    approvals: 0,
    classification: { state: "awaiting_review", waitingOn: "me", rule, detail: null },
    ...overrides,
  } as QueueItem;
}

describe("buildNotices", () => {
  it("tells the author about my change request and about a conflict", () => {
    const notices = buildNotices([
      item("changes_requested", { author: "Ana", number: 1 }),
      item("conflict", { author: "Ana", number: 2 }),
    ]);

    expect(notices).toHaveLength(1);
    expect(notices[0]!.person).toBe("Ana");
    expect(notices[0]!.lines.map((line) => line.message)).toEqual(["noticeChangesRequested", "noticeConflict"]);
  });

  it("has nothing to say about stacked, approved or waiting-on-me pull requests", () => {
    expect(
      buildNotices([
        item("target_branch"),
        item("unreviewed"),
        item("my_pull_request_approved", { reviewers: [reviewer("Carla", "approved")] }),
        item("my_pull_request_no_reviewer"),
      ]),
    ).toEqual([]);
  });

  it("leaves drafts out", () => {
    expect(buildNotices([item("changes_requested", { draft: true })])).toEqual([]);
  });

  it("writes one card per reviewer on my pull request, never to me", () => {
    const notices = buildNotices([
      item("my_pull_request_awaiting_review", {
        reviewers: [reviewer("Bruno", null), reviewer("Carla", null), { ...reviewer("Me", null), userRef: ME }],
      }),
    ]);

    expect(notices.map((notice) => notice.person)).toEqual(["Bruno", "Carla"]);
    expect(notices[0]!.lines[0]!.message).toBe("noticeReviewRequested");
  });

  it("tells only the reviewers who asked for changes that they were made", () => {
    const notices = buildNotices([
      item("my_pull_request_changes_sent", {
        reviewers: [reviewer("Bruno", "changes_requested"), reviewer("Carla", null)],
      }),
    ]);

    expect(notices).toHaveLength(1);
    expect(notices[0]!.person).toBe("Bruno");
    expect(notices[0]!.lines[0]!.message).toBe("noticeChangesSent");
  });

  it("orders people by name, so the list does not shuffle between refreshes", () => {
    const notices = buildNotices([
      item("changes_requested", { author: "Zoe" }),
      item("changes_requested", { author: "Ana", number: 2 }),
    ]);

    expect(notices.map((notice) => notice.person)).toEqual(["Ana", "Zoe"]);
  });
});

describe("sent notices", () => {
  let db: Database;

  beforeEach(() => {
    db = openDatabase(":memory:");
  });

  const lines = (items: QueueItem[]) => listNotices(db, items).flatMap((notice) => notice.lines);

  it("keeps a notice marked as sent while the pull request stays where it was", () => {
    const items = [item("changes_requested", { myVerdictAt: "2026-12-01T10:00:00Z" })];
    markNotices(db, [lines(items)[0]!.key], true, NOW);

    expect(lines(items)[0]!.sentAt).toBe(NOW);
  });

  it("shows a new message as unsent next to the ones already sent", () => {
    const first = item("changes_requested", { number: 1 });
    markNotices(db, [lines([first])[0]!.key], true, NOW);

    const now = lines([first, item("conflict", { number: 2 })]);

    expect(now.map((line) => [line.number, line.sentAt])).toEqual([
      [1, NOW],
      [2, null],
    ]);
  });

  it("forgets the mark once the notice goes away, so it comes back as new", () => {
    const conflicted = item("conflict");
    markNotices(db, [lines([conflicted])[0]!.key], true, NOW);

    lines([item("unreviewed")]);

    expect(lines([conflicted])[0]!.sentAt).toBeNull();
  });

  it("treats a new round of changes as a new message", () => {
    const sent = item("my_pull_request_changes_sent", {
      reviewers: [reviewer("Bruno", "changes_requested")],
      authoredAt: "2026-12-01T10:00:00Z",
    });
    markNotices(db, [lines([sent])[0]!.key], true, NOW);

    expect(lines([{ ...sent, authoredAt: "2026-12-02T10:00:00Z" }])[0]!.sentAt).toBeNull();
  });

  it("can be unmarked", () => {
    const items = [item("conflict")];
    const key = lines(items)[0]!.key;
    markNotices(db, [key], true, NOW);
    markNotices(db, [key], false, NOW);

    expect(lines(items)[0]!.sentAt).toBeNull();
  });
});
