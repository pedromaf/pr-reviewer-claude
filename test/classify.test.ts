import { describe, expect, it } from "vitest";

import { classify, type ClassifyInput } from "../src/queue/classify.ts";

const ME = "me";

function input(overrides: Partial<ClassifyInput> = {}): ClassifyInput {
  return {
    identityRef: ME,
    baseBranch: "main",
    authorRef: "author",
    targetBranch: "main",
    draft: false,
    head: "aaaa",
    reviewers: [],
    myVerdict: null,
    myVerdictAt: null,
    reviewedHead: null,
    headSource: null,
    headCommittedAt: null,
    conflict: "clean",
    policies: { targetIsBase: true, oneReviewer: true },
    ...overrides,
  };
}

describe("classify", () => {
  it("puts an untouched pull request in front of me", () => {
    expect(classify(input())).toMatchObject({ state: "awaiting_review", waitingOn: "me" });
  });

  it("recognises my own pull request before anything else", () => {
    const result = classify(input({ authorRef: ME, draft: true, conflict: "conflict" }));

    expect(result.state).toBe("mine");
  });

  it("names the reviewer who asked me for changes on my own pull request", () => {
    const result = classify(
      input({
        authorRef: ME,
        reviewers: [{ userRef: "r1", name: "Reviewer", verdict: "changes_requested" }],
      }),
    );

    expect(result).toMatchObject({ state: "mine", waitingOn: "me" });
    expect(result.detail).toEqual({ reviewer: "Reviewer" });
  });

  it("says who my own pull request is waiting on", () => {
    const result = classify(
      input({ authorRef: ME, reviewers: [{ userRef: "r1", name: "Reviewer", verdict: null }] }),
    );

    expect(result).toMatchObject({ state: "mine", waitingOn: "other_reviewer" });
    expect(result.detail).toEqual({ reviewer: "Reviewer" });
  });

  it("separates a stacked pull request and says where it points", () => {
    const result = classify(input({ targetBranch: "qa" }));

    expect(result).toMatchObject({ state: "stacked", waitingOn: "base_pull_request" });
    expect(result.detail).toEqual({ target: "qa", base: "main" });
  });

  it("puts a stacked pull request ahead of a draft or a conflict, because the target decides", () => {
    const result = classify(input({ targetBranch: "qa", draft: true, conflict: "conflict" }));

    expect(result.state).toBe("stacked");
  });

  it("reviews a pull request to any branch when the base-only filter is off", () => {
    const result = classify(input({ targetBranch: "qa", policies: { targetIsBase: false, oneReviewer: true } }));

    expect(result).toMatchObject({ state: "awaiting_review", rule: "unreviewed" });
  });

  it("holds a draft for its author", () => {
    expect(classify(input({ draft: true }))).toMatchObject({
      state: "blocked_draft",
      waitingOn: "author",
    });
  });

  it("holds a conflicted pull request for its author", () => {
    expect(classify(input({ conflict: "conflict" }))).toMatchObject({
      state: "blocked_conflict",
      waitingOn: "author",
    });
  });

  it("does not treat an unknown merge result as a conflict", () => {
    expect(classify(input({ conflict: "unknown" })).state).toBe("awaiting_review");
  });

  it("does not treat a missing merge result as a conflict either", () => {
    expect(classify(input({ conflict: null })).state).toBe("awaiting_review");
  });

  it("waits on the author after I asked for changes", () => {
    const result = classify(input({ myVerdict: "changes_requested", reviewedHead: "aaaa" }));

    expect(result).toMatchObject({ state: "awaiting_author", waitingOn: "author" });
  });

  it("comes back to me once the author pushes after my request", () => {
    const result = classify(
      input({ myVerdict: "changes_requested", reviewedHead: "aaaa", head: "bbbb" }),
    );

    expect(result).toMatchObject({ state: "awaiting_review", waitingOn: "me" });
    expect(result.rule).toBe("pushed_after_review");
  });

  it("does not claim a push happened when nothing can tell it apart", () => {
    const result = classify(
      input({ myVerdict: "changes_requested", reviewedHead: null, head: "bbbb" }),
    );

    expect(result.state).toBe("awaiting_author");
  });

  it("notices a push from the commit date when the review predates this tool", () => {
    const result = classify(
      input({
        myVerdict: "changes_requested",
        reviewedHead: null,
        myVerdictAt: "2026-11-24T20:25:28+00:00",
        headCommittedAt: "2026-11-26T11:03:53-03:00",
      }),
    );

    expect(result).toMatchObject({ state: "awaiting_review", rule: "pushed_after_review" });
  });

  it("compares instants, not strings, across offsets", () => {
    const sameMoment = classify(
      input({
        myVerdict: "changes_requested",
        reviewedHead: null,
        myVerdictAt: "2026-11-26T14:00:00+00:00",
        headCommittedAt: "2026-11-26T11:00:00-03:00",
      }),
    );

    expect(sameMoment.state).toBe("awaiting_author");
  });

  it("leaves a head older than my verdict with the author", () => {
    const result = classify(
      input({
        myVerdict: "changes_requested",
        reviewedHead: null,
        myVerdictAt: "2026-11-26T12:00:00Z",
        headCommittedAt: "2026-11-20T12:00:00Z",
      }),
    );

    expect(result.state).toBe("awaiting_author");
  });

  it("does not blame the author for a head this tool pushed while syncing", () => {
    const result = classify(
      input({
        myVerdict: "changes_requested",
        head: "bbbb",
        reviewedHead: "bbbb",
        headSource: "sync",
        myVerdictAt: "2026-11-20T12:00:00Z",
        headCommittedAt: "2026-11-26T12:00:00Z",
      }),
    );

    expect(result.state).toBe("awaiting_author");
  });

  it("ignores an unparsable date rather than guessing", () => {
    const result = classify(
      input({
        myVerdict: "changes_requested",
        reviewedHead: null,
        myVerdictAt: "not a date",
        headCommittedAt: "2026-11-26T12:00:00Z",
      }),
    );

    expect(result.state).toBe("awaiting_author");
  });

  it("offers a merge once I approved and the branch is clean", () => {
    expect(classify(input({ myVerdict: "approved" }))).toMatchObject({
      state: "ready_to_merge",
      waitingOn: "me",
    });
  });

  it("does not offer a merge on a conflicted branch I approved", () => {
    expect(classify(input({ myVerdict: "approved", conflict: "conflict" })).state).toBe(
      "blocked_conflict",
    );
  });

  it("steps aside when another reviewer already gave a verdict", () => {
    const result = classify(
      input({ reviewers: [{ userRef: "r1", name: "Other", verdict: "changes_requested" }] }),
    );

    expect(result).toMatchObject({ state: "other_reviewer", waitingOn: "other_reviewer" });
    expect(result.detail).toEqual({ reviewer: "Other" });
  });

  it("does not step aside for another reviewer when the one-reviewer filter is off", () => {
    const result = classify(
      input({
        reviewers: [{ userRef: "r1", name: "Other", verdict: "changes_requested" }],
        policies: { targetIsBase: true, oneReviewer: false },
      }),
    );

    expect(result.state).toBe("awaiting_review");
  });

  it("never reviews a draft or a conflict, whatever the filters say", () => {
    const open = { targetIsBase: false, oneReviewer: false };

    expect(classify(input({ draft: true, policies: open })).state).toBe("blocked_draft");
    expect(classify(input({ conflict: "conflict", policies: open })).state).toBe("blocked_conflict");
  });

  it("does not step aside for a reviewer who has not decided", () => {
    const result = classify(input({ reviewers: [{ userRef: "r1", name: "Other", verdict: null }] }));

    expect(result.state).toBe("awaiting_review");
  });

  it("does not step aside for the author's own verdict", () => {
    const result = classify(
      input({ reviewers: [{ userRef: "author", name: "Author", verdict: "approved" }] }),
    );

    expect(result.state).toBe("awaiting_review");
  });

  it("keeps my own verdict ahead of another reviewer's", () => {
    const result = classify(
      input({
        myVerdict: "approved",
        reviewers: [
          { userRef: ME, name: "Me", verdict: "approved" },
          { userRef: "r1", name: "Other", verdict: "changes_requested" },
        ],
      }),
    );

    expect(result.state).toBe("ready_to_merge");
  });

  it("always reports the rule that decided, so the dashboard can show why", () => {
    const states = [
      input({ targetBranch: "qa" }),
      input({ draft: true }),
      input({ conflict: "conflict" }),
      input({ myVerdict: "approved" }),
      input(),
    ].map((i) => classify(i));

    for (const result of states) {
      expect(result.rule).not.toBe("");
    }
  });
});

describe("a head we produced by syncing with the base", () => {
  const full = "3f9c2a7b1d4e5f60718293a4b5c6d7e8f9012345";

  it("is not mistaken for a push when the provider reports it as a short hash", () => {
    const result = classify(
      input({ myVerdict: "changes_requested", reviewedHead: full, headSource: "sync", head: full.slice(0, 12) }),
    );

    expect(result.state).toBe("awaiting_author");
  });

  it("is not mistaken for a push after I reviewed it either", () => {
    const result = classify(
      input({ myVerdict: "changes_requested", reviewedHead: full, headSource: "author", head: full.slice(0, 12) }),
    );

    expect(result.state).toBe("awaiting_author");
  });
});
