import { describe, expect, it } from "vitest";

import { classify, type ClassifyInput } from "../src/queue/classify.ts";

const ME = "me";

const STRICT: ClassifyInput["policies"] = { targetBranch: "main", onlyWhenRequested: false, maxReviewers: 1, reviewCounts: "verdict" };
const OPEN: ClassifyInput["policies"] = { targetBranch: null, onlyWhenRequested: false, maxReviewers: 0, reviewCounts: "verdict" };

function input(overrides: Partial<ClassifyInput> = {}): ClassifyInput {
  return {
    identityRef: ME,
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
    authoredAt: null,
    conflict: "clean",
    policies: STRICT,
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
        reviewers: [{ userRef: "r1", name: "Reviewer", verdict: "changes_requested", participatedAt: null }],
      }),
    );

    expect(result).toMatchObject({ state: "mine", waitingOn: "me" });
    expect(result.detail).toEqual({ reviewer: "Reviewer" });
  });

  it("hands my pull request back to the reviewer once I pushed after their change request", () => {
    const reviewers = [{ userRef: "r1", name: "Reviewer", verdict: "changes_requested" as const, participatedAt: "2026-12-02T17:46:58Z" }];

    expect(classify(input({ authorRef: ME, reviewers, headCommittedAt: "2026-12-02T15:35:22-03:00" }))).toMatchObject({
      state: "mine",
      waitingOn: "other_reviewer",
      rule: "my_pull_request_changes_sent",
      detail: { reviewer: "Reviewer" },
    });
    expect(classify(input({ authorRef: ME, reviewers, headCommittedAt: "2026-12-02T14:00:00-03:00" }))).toMatchObject({
      waitingOn: "me",
      rule: "my_pull_request_changes_requested",
    });
    expect(
      classify(input({ authorRef: ME, reviewers, headCommittedAt: "2026-12-02T19:00:00Z", headSource: "sync", reviewedHead: "aaaa" })),
    ).toMatchObject({ waitingOn: "me", rule: "my_pull_request_changes_requested" });
  });

  it("hands my pull request back to me when a reviewer commented without a verdict after my last commit", () => {
    const reviewers = [
      { userRef: "r1", name: "Commenter", verdict: null, participatedAt: "2026-12-02T17:12:50Z", commentedAt: "2026-12-02T17:12:50Z" },
      { userRef: "r2", name: "Silent", verdict: null, participatedAt: null },
    ];

    expect(classify(input({ authorRef: ME, reviewers, authoredAt: "2026-12-02T14:00:46-03:00" }))).toMatchObject({
      state: "mine",
      waitingOn: "me",
      rule: "my_pull_request_commented",
      detail: { reviewer: "Commenter" },
    });
    expect(classify(input({ authorRef: ME, reviewers, authoredAt: "2026-12-02T15:00:00-03:00" }))).toMatchObject({
      waitingOn: "other_reviewer",
      rule: "my_pull_request_awaiting_review",
    });
  });

  it("counts my reply on the pull request as an answer to a comment", () => {
    const reviewers = [
      { userRef: "r1", name: "Commenter", verdict: null, participatedAt: "2026-12-02T17:12:50Z", commentedAt: "2026-12-02T17:12:50Z" },
      { userRef: ME, name: "Me", verdict: null, participatedAt: "2026-12-02T17:30:00Z", commentedAt: "2026-12-02T17:30:00Z" },
    ];

    expect(classify(input({ authorRef: ME, reviewers, authoredAt: "2026-12-02T14:00:46-03:00" }))).toMatchObject({
      rule: "my_pull_request_awaiting_review",
    });
  });

  it("does not take a participation without a comment, such as my resolving their thread, as a new comment", () => {
    const reviewers = [
      { userRef: "r1", name: "Commenter", verdict: null, participatedAt: "2026-12-02T17:54:35Z", commentedAt: "2026-12-02T17:12:50Z" },
      { userRef: "r2", name: "Asker", verdict: "changes_requested" as const, participatedAt: "2026-12-02T17:54:35Z", commentedAt: "2026-12-02T17:10:00Z" },
    ];

    expect(classify(input({ authorRef: ME, reviewers, authoredAt: "2026-12-02T14:54:17-03:00" }))).toMatchObject({
      waitingOn: "other_reviewer",
      rule: "my_pull_request_changes_sent",
    });
  });

  it("does not take an approval as a comment to answer", () => {
    const reviewers = [{ userRef: "r1", name: "Approver", verdict: "approved" as const, participatedAt: "2026-12-02T17:12:50Z" }];

    expect(classify(input({ authorRef: ME, reviewers, authoredAt: "2026-12-02T14:00:46-03:00" }))).toMatchObject({
      rule: "my_pull_request_approved",
    });
  });

  it("says who my own pull request is waiting on", () => {
    const result = classify(
      input({ authorRef: ME, reviewers: [{ userRef: "r1", name: "Reviewer", verdict: null, participatedAt: null }] }),
    );

    expect(result).toMatchObject({ state: "mine", waitingOn: "other_reviewer" });
    expect(result.detail).toEqual({ reviewer: "Reviewer" });
  });

  it("keeps my answer to a reviewer when the head is only a sync with the base", () => {
    const reviewers = [{ userRef: "r1", name: "Reviewer", verdict: "changes_requested" as const, participatedAt: "2026-12-02T17:46:58Z" }];

    expect(
      classify(
        input({
          authorRef: ME,
          reviewers,
          headCommittedAt: "2026-12-02T20:30:00Z",
          authoredAt: "2026-12-02T18:35:22Z",
          headSource: "sync",
          reviewedHead: "aaaa",
        }),
      ),
    ).toMatchObject({ waitingOn: "other_reviewer", rule: "my_pull_request_changes_sent" });
    expect(
      classify(input({ authorRef: ME, reviewers, headCommittedAt: "2026-12-02T20:30:00Z", authoredAt: "2026-12-02T16:00:00Z" })),
    ).toMatchObject({ waitingOn: "me", rule: "my_pull_request_changes_requested" });
  });

  it("tells an approved pull request of mine from one nobody was asked to review", () => {
    const approved = [{ userRef: "r1", name: "Reviewer", verdict: "approved" as const, participatedAt: "2026-12-02T10:00:00Z" }];

    expect(classify(input({ authorRef: ME, reviewers: approved }))).toMatchObject({
      state: "mine",
      waitingOn: "other_reviewer",
      rule: "my_pull_request_approved",
      detail: { reviewer: "Reviewer" },
    });
    expect(classify(input({ authorRef: ME, reviewers: [] }))).toMatchObject({
      state: "mine",
      waitingOn: "me",
      rule: "my_pull_request_no_reviewer",
    });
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
    const result = classify(input({ targetBranch: "qa", policies: { ...STRICT, targetBranch: null } }));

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

  it("comes back to me when the author answers after my request, even without a commit", () => {
    const author = (participatedAt: string) => ({ userRef: "author", name: "Author", verdict: null, participatedAt });
    const asked = { myVerdict: "changes_requested" as const, reviewedHead: "aaaa", myVerdictAt: "2026-12-07T19:41:39.525902+00:00" };

    expect(classify(input({ ...asked, reviewers: [author("2026-12-07T20:04:10.754388+00:00")] }))).toMatchObject({
      state: "awaiting_review",
      waitingOn: "me",
      rule: "replied_after_review",
      detail: { repliedAt: "2026-12-07T20:04:10.754388+00:00" },
    });
    expect(classify(input({ ...asked, reviewers: [author("2026-12-07T19:30:00+00:00")] }))).toMatchObject({ state: "awaiting_author", rule: "changes_requested" });
    expect(classify(input({ ...asked, reviewers: [{ ...author("2026-12-07T20:04:10+00:00"), userRef: "someone" }] }))).toMatchObject({ state: "awaiting_author" });
  });

  it("waits for the author to stop for a while before it comes back, when the repository asks for it", () => {
    const asked = {
      myVerdict: "changes_requested" as const,
      reviewedHead: "aaaa",
      head: "bbbb",
      myVerdictAt: "2026-12-07T19:00:00Z",
      headCommittedAt: "2026-12-07T20:00:00Z",
      reviewers: [{ userRef: "author", name: "Author", verdict: null, participatedAt: "2026-12-07T20:10:00Z" }],
    };
    const waiting = { ...OPEN, authorQuietMinutes: 30 };

    expect(classify(input({ ...asked, policies: waiting, now: "2026-12-07T20:30:00Z" }))).toMatchObject({
      state: "awaiting_author",
      rule: "author_working",
      detail: { until: "2026-12-07T20:40:00.000Z" },
    });
    expect(classify(input({ ...asked, policies: waiting, now: "2026-12-07T20:41:00Z" }))).toMatchObject({ state: "awaiting_review", rule: "pushed_after_review" });
    expect(classify(input({ ...asked, policies: { ...OPEN, authorQuietMinutes: 0 }, now: "2026-12-07T20:11:00Z" }))).toMatchObject({ state: "awaiting_review" });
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
      input({ reviewers: [{ userRef: "r1", name: "Other", verdict: "changes_requested", participatedAt: null }] }),
    );

    expect(result).toMatchObject({ state: "other_reviewer", waitingOn: "other_reviewer" });
    expect(result.detail).toEqual({ reviewer: "Other" });
  });

  it("does not step aside for another reviewer when the one-reviewer filter is off", () => {
    const result = classify(
      input({
        reviewers: [{ userRef: "r1", name: "Other", verdict: "changes_requested", participatedAt: null }],
        policies: { ...STRICT, maxReviewers: 0 },
      }),
    );

    expect(result.state).toBe("awaiting_review");
  });

  it("never reviews a draft or a conflict, whatever the filters say", () => {
    expect(classify(input({ draft: true, policies: OPEN })).state).toBe("blocked_draft");
    expect(classify(input({ conflict: "conflict", policies: OPEN })).state).toBe("blocked_conflict");
  });

  it("counts a comment as a review when the repository says so", () => {
    const commented = [{ userRef: "r1", name: "Other", verdict: null, participatedAt: "2026-12-01T10:00:00Z" }];

    expect(classify(input({ reviewers: commented })).state).toBe("awaiting_review");
    expect(
      classify(input({ reviewers: commented, policies: { ...STRICT, reviewCounts: "verdict_or_comment" } })),
    ).toMatchObject({ state: "other_reviewer", rule: "reviewer_limit", detail: { reviewer: "Other" } });
  });

  it("keeps a pull request I am not a reviewer on out of my review queue when the repository asks", () => {
    const only = { ...STRICT, onlyWhenRequested: true };
    const marked = [{ userRef: ME, name: "Me", verdict: null, participatedAt: null, requested: true as const }];
    const unmarked = [{ userRef: ME, name: "Me", verdict: null, participatedAt: "2026-12-01T10:00:00Z" }];

    expect(classify(input({ policies: only }))).toMatchObject({ state: "not_requested", rule: "not_requested" });
    expect(classify(input({ reviewers: unmarked, policies: only })).state).toBe("not_requested");
    expect(classify(input({ reviewers: marked, policies: only })).state).toBe("awaiting_review");
    expect(classify(input()).state).toBe("awaiting_review");
  });

  it("keeps following a pull request I already reviewed even when I am not a reviewer on it", () => {
    const only = { ...STRICT, onlyWhenRequested: true };

    expect(classify(input({ policies: only, myVerdict: "changes_requested", reviewedHead: "bbbb" })).state).toBe("awaiting_review");
    expect(classify(input({ policies: only, myVerdict: "changes_requested", reviewedHead: "aaaa" })).state).toBe("awaiting_author");
    expect(classify(input({ policies: only, myVerdict: "approved" })).state).toBe("ready_to_merge");
  });

  it("leaves room for as many reviewers as the repository allows", () => {
    const one = [{ userRef: "r1", name: "First", verdict: "approved" as const, participatedAt: null }];
    const two = [...one, { userRef: "r2", name: "Second", verdict: "changes_requested" as const, participatedAt: null }];
    const pair = { ...STRICT, maxReviewers: 2 };

    expect(classify(input({ reviewers: one, policies: pair }))).toMatchObject({
      state: "awaiting_review",
      rule: "more_reviewers_needed",
      detail: { reviewer: "First", needed: "2" },
    });
    expect(classify(input({ reviewers: two, policies: pair }))).toMatchObject({
      state: "other_reviewer",
      detail: { reviewer: "First, Second" },
    });
  });

  it("never counts the author or me as the other reviewer", () => {
    const reviewers = [
      { userRef: "author", name: "Author", verdict: null, participatedAt: "2026-12-01T10:00:00Z" },
      { userRef: ME, name: "Me", verdict: null, participatedAt: "2026-12-01T10:00:00Z" },
    ];

    expect(
      classify(input({ reviewers, policies: { ...STRICT, reviewCounts: "verdict_or_comment" } })).state,
    ).toBe("awaiting_review");
  });

  it("does not step aside for a reviewer who has not decided", () => {
    const result = classify(input({ reviewers: [{ userRef: "r1", name: "Other", verdict: null, participatedAt: null }] }));

    expect(result.state).toBe("awaiting_review");
  });

  it("does not step aside for the author's own verdict", () => {
    const result = classify(
      input({ reviewers: [{ userRef: "author", name: "Author", verdict: "approved", participatedAt: null }] }),
    );

    expect(result.state).toBe("awaiting_review");
  });

  it("keeps my own verdict ahead of another reviewer's", () => {
    const result = classify(
      input({
        myVerdict: "approved",
        reviewers: [
          { userRef: ME, name: "Me", verdict: "approved", participatedAt: null },
          { userRef: "r1", name: "Other", verdict: "changes_requested", participatedAt: null },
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
