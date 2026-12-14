import { sameCommit } from "../git/commit.ts";
import type { ConflictState } from "../git/mergeCheck.ts";
import type { Verdict } from "../providers/types.ts";
import { NO_REVIEWER_LIMIT, type Policies } from "../rules/catalog.ts";

export type QueueState =
  | "mine"
  | "stacked"
  | "blocked_draft"
  | "blocked_conflict"
  | "awaiting_author"
  | "ready_to_merge"
  | "other_reviewer"
  | "not_requested"
  | "awaiting_review";

export type WaitingOn = "me" | "author" | "other_reviewer" | "base_pull_request";

export const REVIEWABLE_STATES: readonly QueueState[] = ["awaiting_review", "not_requested"];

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
  participatedAt: string | null;
  commentedAt?: string | null;
  requested?: true;
};

export type ClassifyInput = {
  identityRef: string;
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
  authoredAt: string | null;
  conflict: ConflictState | null;
  policies: Pick<Policies, "targetBranch" | "onlyWhenRequested" | "maxReviewers" | "reviewCounts"> & Partial<Pick<Policies, "authorQuietMinutes">>;
  now?: string;
};

export function classify(input: ClassifyInput): Classification {
  if (input.authorRef !== "" && input.authorRef === input.identityRef) {
    return mine(input);
  }

  const wanted = input.policies.targetBranch;
  if (wanted !== null && input.targetBranch !== wanted) {
    return {
      state: "stacked",
      waitingOn: "base_pull_request",
      rule: "target_branch",
      detail: { target: input.targetBranch, base: wanted },
    };
  }

  if (input.draft) {
    return { state: "blocked_draft", waitingOn: "author", rule: "draft", detail: null };
  }

  if (input.conflict === "conflict") {
    return { state: "blocked_conflict", waitingOn: "author", rule: "conflict", detail: null };
  }

  if (input.myVerdict === "changes_requested") {
    const pushed = pushedAfterReview(input);
    const replied = authorRepliedAt(input);
    if (!pushed && replied === null) return { state: "awaiting_author", waitingOn: "author", rule: "changes_requested", detail: null };
    const until = quietUntil(input, pushed ? input.headCommittedAt : null, replied);
    if (until !== null) return { state: "awaiting_author", waitingOn: "author", rule: "author_working", detail: { until } };
    if (pushed) return { state: "awaiting_review", waitingOn: "me", rule: "pushed_after_review", detail: null };
    return { state: "awaiting_review", waitingOn: "me", rule: "replied_after_review", detail: { repliedAt: replied! } };
  }

  if (input.myVerdict === "approved") {
    return { state: "ready_to_merge", waitingOn: "me", rule: "approved_and_clean", detail: null };
  }

  if (input.policies.onlyWhenRequested && !requestedMe(input)) {
    return { state: "not_requested", waitingOn: "other_reviewer", rule: "not_requested", detail: null };
  }

  const others = otherReviewers(input);
  const limit = input.policies.maxReviewers;
  if (reviewerLimitReached(input) !== null) {
    return {
      state: "other_reviewer",
      waitingOn: "other_reviewer",
      rule: "reviewer_limit",
      detail: { reviewer: others.map((reviewer) => reviewer.name ?? reviewer.userRef).join(", ") },
    };
  }

  if (others.length > 0) {
    return {
      state: "awaiting_review",
      waitingOn: "me",
      rule: "more_reviewers_needed",
      detail: { reviewer: others.map((reviewer) => reviewer.name ?? reviewer.userRef).join(", "), needed: String(limit) },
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

function quietUntil(input: ClassifyInput, ...activity: (string | null)[]): string | null {
  const minutes = input.policies.authorQuietMinutes ?? 0;
  if (minutes <= 0 || input.now === undefined) return null;
  const last = Math.max(...activity.map((at) => (at === null ? Number.NaN : Date.parse(at))).filter((at) => !Number.isNaN(at)));
  if (!Number.isFinite(last)) return null;
  const until = last + minutes * 60_000;
  return until > Date.parse(input.now) ? new Date(until).toISOString() : null;
}

function authorRepliedAt(input: ClassifyInput): string | null {
  const author = input.reviewers.find((reviewer) => reviewer.userRef === input.authorRef);
  if (author === undefined || author.participatedAt === null) return null;
  return isAfter(author.participatedAt, input.myVerdictAt) ? author.participatedAt : null;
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
  const onlySynced = input.headSource === "sync" && sameCommit(input.reviewedHead, input.head);
  const answeredAt = input.authoredAt ?? (onlySynced ? null : input.headCommittedAt);
  const answered = changes.filter((reviewer) => isAfter(answeredAt, reviewer.commentedAt ?? reviewer.participatedAt));
  const open = changes.filter((reviewer) => !answered.includes(reviewer));
  const myReplyAt = input.reviewers.find((reviewer) => reviewer.userRef === input.identityRef)?.commentedAt ?? null;
  const lastAnswer = answeredAt === null || isAfter(myReplyAt, answeredAt) ? myReplyAt : answeredAt;
  const commented = pending.filter(
    (reviewer) => (reviewer.commentedAt ?? null) !== null && (lastAnswer === null || isAfter(reviewer.commentedAt ?? null, lastAnswer)),
  );
  const names = (reviewers: ReviewerState[]): string => reviewers.map((r) => r.name ?? r.userRef).join(", ");

  if (open.length > 0) {
    return {
      state: "mine",
      waitingOn: "me",
      rule: "my_pull_request_changes_requested",
      detail: { reviewer: names(open) },
    };
  }

  if (commented.length > 0) {
    return {
      state: "mine",
      waitingOn: "me",
      rule: "my_pull_request_commented",
      detail: { reviewer: names(commented) },
    };
  }

  if (input.conflict === "conflict") {
    return { state: "mine", waitingOn: "me", rule: "my_pull_request_conflict", detail: null };
  }

  if (answered.length > 0) {
    return {
      state: "mine",
      waitingOn: "other_reviewer",
      rule: "my_pull_request_changes_sent",
      detail: { reviewer: names(answered) },
    };
  }

  if (pending.length > 0) {
    return {
      state: "mine",
      waitingOn: "other_reviewer",
      rule: "my_pull_request_awaiting_review",
      detail: { reviewer: pending.map((r) => r.name ?? r.userRef).join(", ") },
    };
  }

  const approved = input.reviewers.filter(
    (reviewer) => reviewer.userRef !== input.identityRef && reviewer.verdict === "approved",
  );
  if (approved.length > 0) {
    return { state: "mine", waitingOn: "other_reviewer", rule: "my_pull_request_approved", detail: { reviewer: names(approved) } };
  }

  return { state: "mine", waitingOn: "me", rule: "my_pull_request_no_reviewer", detail: null };
}

function requestedMe(input: ClassifyInput): boolean {
  return input.reviewers.some((reviewer) => reviewer.userRef === input.identityRef && reviewer.requested === true);
}

export type SlotInput = Pick<ClassifyInput, "identityRef" | "authorRef" | "reviewers"> & { policies: Pick<Policies, "maxReviewers" | "reviewCounts"> };

export function reviewerLimitReached(input: SlotInput): ReviewerState[] | null {
  const others = otherReviewers(input);
  const limit = input.policies.maxReviewers;
  return limit !== NO_REVIEWER_LIMIT && others.length >= limit ? others : null;
}

export function slotTakenBy(input: SlotInput & { myVerdict: Verdict | null }): string | null {
  if (input.myVerdict !== null) return null;
  if (input.reviewers.some((reviewer) => reviewer.userRef === input.identityRef && reviewer.verdict !== null)) return null;
  const others = reviewerLimitReached(input);
  return others === null ? null : others.map((reviewer) => reviewer.name ?? reviewer.userRef).join(", ");
}

function otherReviewers(input: SlotInput): ReviewerState[] {
  const countsComments = input.policies.reviewCounts === "verdict_or_comment";
  return input.reviewers.filter(
    (reviewer) =>
      reviewer.userRef !== input.identityRef &&
      reviewer.userRef !== input.authorRef &&
      (reviewer.verdict !== null || (countsComments && reviewer.participatedAt !== null)),
  );
}
