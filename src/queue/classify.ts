import { sameCommit } from "../git/commit.ts";
import type { ConflictState } from "../git/mergeCheck.ts";
import type { Verdict } from "../providers/types.ts";
import type { Policies } from "../rules/catalog.ts";

export type QueueState =
  | "mine"
  | "stacked"
  | "blocked_draft"
  | "blocked_conflict"
  | "awaiting_author"
  | "ready_to_merge"
  | "other_reviewer"
  | "awaiting_review";

export type WaitingOn = "me" | "author" | "other_reviewer" | "base_pull_request";

export type Classification = {
  state: QueueState;
  waitingOn: WaitingOn;
  rule: string;
  detail: Record<string, string> | null;
};

export type ReviewerState = {
  userRef: string;
  name: string | null;
  verdict: Verdict | null;
};

export type ClassifyInput = {
  identityRef: string;
  baseBranch: string;
  authorRef: string;
  targetBranch: string;
  draft: boolean;
  head: string;
  reviewers: ReviewerState[];
  myVerdict: Verdict | null;
  myVerdictAt: string | null;
  reviewedHead: string | null;
  headSource: "author" | "sync" | null;
  headCommittedAt: string | null;
  conflict: ConflictState | null;
  policies: Pick<Policies, "targetIsBase" | "oneReviewer">;
};

export function classify(input: ClassifyInput): Classification {
  if (input.authorRef !== "" && input.authorRef === input.identityRef) {
    return mine(input);
  }

  if (input.policies.targetIsBase && input.targetBranch !== input.baseBranch) {
    return {
      state: "stacked",
      waitingOn: "base_pull_request",
      rule: "target_branch",
      detail: { target: input.targetBranch, base: input.baseBranch },
    };
  }

  if (input.draft) {
    return { state: "blocked_draft", waitingOn: "author", rule: "draft", detail: null };
  }

  if (input.conflict === "conflict") {
    return { state: "blocked_conflict", waitingOn: "author", rule: "conflict", detail: null };
  }

  if (input.myVerdict === "changes_requested") {
    return pushedAfterReview(input)
      ? { state: "awaiting_review", waitingOn: "me", rule: "pushed_after_review", detail: null }
      : { state: "awaiting_author", waitingOn: "author", rule: "changes_requested", detail: null };
  }

  if (input.myVerdict === "approved") {
    return { state: "ready_to_merge", waitingOn: "me", rule: "approved_and_clean", detail: null };
  }

  const other = input.policies.oneReviewer ? otherReviewerWithVerdict(input) : null;
  if (other !== null) {
    return {
      state: "other_reviewer",
      waitingOn: "other_reviewer",
      rule: "one_reviewer_per_pull_request",
      detail: { reviewer: other.name ?? other.userRef },
    };
  }

  return { state: "awaiting_review", waitingOn: "me", rule: "unreviewed", detail: null };
}

export function pushedAfterReview(input: ClassifyInput): boolean {
  if (input.headSource === "sync" && sameCommit(input.reviewedHead, input.head)) {
    return false;
  }

  if (input.reviewedHead !== null) {
    return !sameCommit(input.reviewedHead, input.head);
  }

  return isAfter(input.headCommittedAt, input.myVerdictAt);
}

function isAfter(later: string | null, earlier: string | null): boolean {
  if (later === null || earlier === null) return false;

  const a = Date.parse(later);
  const b = Date.parse(earlier);
  if (Number.isNaN(a) || Number.isNaN(b)) return false;

  return a > b;
}

function mine(input: ClassifyInput): Classification {
  const pending = input.reviewers.filter(
    (reviewer) => reviewer.userRef !== input.identityRef && reviewer.verdict === null,
  );
  const changes = input.reviewers.filter(
    (reviewer) => reviewer.userRef !== input.identityRef && reviewer.verdict === "changes_requested",
  );

  if (changes.length > 0) {
    return {
      state: "mine",
      waitingOn: "me",
      rule: "my_pull_request_changes_requested",
      detail: { reviewer: changes.map((r) => r.name ?? r.userRef).join(", ") },
    };
  }

  if (input.conflict === "conflict") {
    return { state: "mine", waitingOn: "me", rule: "my_pull_request_conflict", detail: null };
  }

  if (pending.length > 0) {
    return {
      state: "mine",
      waitingOn: "other_reviewer",
      rule: "my_pull_request_awaiting_review",
      detail: { reviewer: pending.map((r) => r.name ?? r.userRef).join(", ") },
    };
  }

  return { state: "mine", waitingOn: "me", rule: "my_pull_request", detail: null };
}

function otherReviewerWithVerdict(input: ClassifyInput): ReviewerState | null {
  for (const reviewer of input.reviewers) {
    if (reviewer.userRef === input.identityRef) continue;
    if (reviewer.userRef === input.authorRef) continue;
    if (reviewer.verdict !== null) return reviewer;
  }
  return null;
}
