import { describe, expect, it } from "vitest";

import type { QueueItem, QueueState, WaitingOn } from "./api.ts";
import { buildNotices } from "./notices.ts";

function item(
  state: QueueState,
  overrides: Partial<QueueItem> & { waitingOn?: WaitingOn; reviewer?: string } = {},
): QueueItem {
  const { waitingOn, reviewer, ...rest } = overrides;

  return {
    repositoryId: 1,
    repository: "app",
    connectionLabel: "Acme",
    number: 1,
    title: "Title",
    author: "Author",
    url: "https://example.test/1",
    head: "aaaa",
    draft: false,
    sourceBranch: "feature",
    targetBranch: "main",
    createdAt: "2026-11-20T00:00:00Z",
    reviewers: [],
    conflict: "clean",
    commitsBehind: 0,
    checkedAt: null,
    openComments: 0,
    classification: {
      state,
      waitingOn: waitingOn ?? "author",
      rule: "rule",
      detail: reviewer === undefined ? null : { reviewer },
    },
    actions: {} as QueueItem["actions"],
    ...rest,
  } as QueueItem;
}

describe("buildNotices", () => {
  it("says nothing about what is waiting on me", () => {
    const notices = buildNotices([item("awaiting_review"), item("ready_to_merge")]);

    expect(notices).toEqual([]);
  });

  it("says nothing about a pull request another reviewer holds", () => {
    expect(buildNotices([item("other_reviewer")])).toEqual([]);
  });

  it("groups everything owed by one person into a single message", () => {
    const notices = buildNotices([
      item("awaiting_author", { author: "Ana", number: 1 }),
      item("blocked_conflict", { author: "Ana", number: 2 }),
      item("awaiting_author", { author: "Bruno", number: 3 }),
    ]);

    expect(notices).toHaveLength(2);
    expect(notices[0]!.person).toBe("Ana");
    expect(notices[0]!.lines).toHaveLength(2);
    expect(notices[1]!.person).toBe("Bruno");
  });

  it("addresses my own pull request to the reviewer holding it, not to me", () => {
    const notices = buildNotices([
      item("mine", { author: "Me", waitingOn: "other_reviewer", reviewer: "Carla" }),
    ]);

    expect(notices).toHaveLength(1);
    expect(notices[0]!.person).toBe("Carla");
    expect(notices[0]!.lines[0]!.message).toBe("noticeReviewMine");
  });

  it("leaves my own pull request alone when it is waiting on me", () => {
    expect(buildNotices([item("mine", { waitingOn: "me" })])).toEqual([]);
  });

  it("tells a stacked pull request where it points", () => {
    const notices = buildNotices([
      item("stacked", {
        targetBranch: "qa",
        classification: { state: "stacked", waitingOn: "base_pull_request", rule: "target_branch", detail: { target: "qa", base: "main" } },
      }),
    ]);

    expect(notices[0]!.lines[0]!.values).toEqual({ target: "qa", base: "main" });
  });

  it("orders people by name, so the list does not shuffle between refreshes", () => {
    const notices = buildNotices([
      item("awaiting_author", { author: "Zoe" }),
      item("awaiting_author", { author: "Ana", number: 2 }),
    ]);

    expect(notices.map((notice) => notice.person)).toEqual(["Ana", "Zoe"]);
  });
});
