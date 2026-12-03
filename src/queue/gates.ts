import type { ConflictState } from "../git/mergeCheck.ts";
import type { Verdict } from "../providers/types.ts";
import type { Policies } from "../rules/catalog.ts";
import type { QueueState } from "./classify.ts";

export type ActionName = "approve" | "request_changes" | "clear_verdict" | "merge" | "sync_with_base";

export const ACTION_NAMES: readonly ActionName[] = [
  "approve",
  "request_changes",
  "clear_verdict",
  "merge",
  "sync_with_base",
];

export type GateReason =
  | "draft_not_reviewed"
  | "own_pull_request"
  | "draft_not_merged"
  | "conflict"
  | "merge_check_pending"
  | "approve_first"
  | "needs_approvals"
  | "sync_off"
  | "draft_left_alone"
  | "fork_not_synced"
  | "conflict_is_authors"
  | "other_target"
  | "up_to_date"
  | "unknown_action";

export type Gate = {
  allowed: boolean;
  reason: GateReason | null;
  values: Record<string, string | number> | null;
};

const EXPLAIN: Record<GateReason, string> = {
  draft_not_reviewed: "a draft is not reviewed",
  own_pull_request: "you cannot review your own pull request",
  draft_not_merged: "a draft cannot be merged",
  conflict: "it conflicts with its target branch",
  merge_check_pending: "the merge check has no result yet",
  approve_first: "approve it first",
  needs_approvals: "it needs {min} approvals and has {n}",
  sync_off: "syncing is switched off for this repository",
  draft_left_alone: "a draft is left alone",
  fork_not_synced: "it comes from a fork, and the app only pushes to branches of this repository",
  conflict_is_authors: "resolving a conflict belongs to its author",
  other_target: "it does not target {branch}",
  up_to_date: "it is already up to date",
  unknown_action: "unknown action",
};

export function explain(gate: Gate): string {
  if (gate.reason === null) return "";
  return Object.entries(gate.values ?? {}).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
    EXPLAIN[gate.reason],
  );
}

export type GateInput = {
  state: QueueState;
  draft: boolean;
  fork: boolean;
  conflict: ConflictState | null;
  commitsBehind: number | null;
  myVerdict: Verdict | null;
  targetBranch: string;
  approvals: number;
  policies: Pick<Policies, "targetBranch" | "minApprovals" | "baseSync">;
};

export function gateFor(action: ActionName, item: GateInput): Gate {
  const mine = item.state === "mine";

  switch (action) {
    case "approve":
    case "request_changes":
    case "clear_verdict":
      if (item.draft) return deny("draft_not_reviewed");
      if (mine) return deny("own_pull_request");
      return ALLOWED;

    case "merge":
      if (item.draft) return deny("draft_not_merged");
      if (item.conflict === "conflict") return deny("conflict");
      if (item.conflict !== "clean") return deny("merge_check_pending");
      if (item.myVerdict !== "approved" && !mine) return deny("approve_first");
      if (item.approvals < item.policies.minApprovals) {
        return deny("needs_approvals", { min: item.policies.minApprovals, n: item.approvals });
      }
      return ALLOWED;

    case "sync_with_base":
      if (item.policies.baseSync === "off") return deny("sync_off");
      if (item.draft) return deny("draft_left_alone");
      if (item.fork) return deny("fork_not_synced");
      if (item.conflict === "conflict") return deny("conflict_is_authors");
      if (item.policies.targetBranch !== null && item.targetBranch !== item.policies.targetBranch) {
        return deny("other_target", { branch: item.policies.targetBranch });
      }
      if (item.commitsBehind === 0) return deny("up_to_date");
      return ALLOWED;

    default:
      return deny("unknown_action");
  }
}

export function countApprovals(
  reviewers: readonly { userRef: string; verdict: Verdict | null }[],
  authorRef: string,
  identityRef: string,
  myVerdict: Verdict | null,
): number {
  const approvers = new Set(
    reviewers
      .filter((reviewer) => reviewer.verdict === "approved" && reviewer.userRef !== authorRef)
      .map((reviewer) => reviewer.userRef),
  );
  if (myVerdict === "approved" && identityRef !== authorRef) approvers.add(identityRef);
  return approvers.size;
}

export function gatesFor(item: GateInput): Record<ActionName, Gate> {
  return Object.fromEntries(ACTION_NAMES.map((action) => [action, gateFor(action, item)])) as Record<
    ActionName,
    Gate
  >;
}

const ALLOWED: Gate = { allowed: true, reason: null, values: null };

function deny(reason: GateReason, values: Record<string, string | number> | null = null): Gate {
  return { allowed: false, reason, values };
}
