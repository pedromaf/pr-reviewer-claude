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

export type Gate = {
  allowed: boolean;
  reason: string | null;
};

export type GateInput = {
  state: QueueState;
  draft: boolean;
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
      if (item.draft) return deny("a draft is not reviewed");
      if (mine) return deny("you cannot review your own pull request");
      return ALLOWED;

    case "merge":
      if (item.draft) return deny("a draft cannot be merged");
      if (item.conflict === "conflict") return deny("it conflicts with its target branch");
      if (item.conflict !== "clean") return deny("the merge check has no result yet");
      if (item.myVerdict !== "approved" && !mine) return deny("approve it first");
      if (item.approvals < item.policies.minApprovals) {
        return deny(`it needs ${item.policies.minApprovals} approvals and has ${item.approvals}`);
      }
      return ALLOWED;

    case "sync_with_base":
      if (item.policies.baseSync === "off") return deny("syncing is switched off for this repository");
      if (item.draft) return deny("a draft is left alone");
      if (mine) return deny("your own branch may have local work that is not pushed");
      if (item.conflict === "conflict") return deny("resolving a conflict belongs to its author");
      if (item.policies.targetBranch !== null && item.targetBranch !== item.policies.targetBranch) {
        return deny(`it does not target ${item.policies.targetBranch}`);
      }
      if (item.commitsBehind === 0) return deny("it is already up to date");
      return ALLOWED;

    default:
      return deny("unknown action");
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

const ALLOWED: Gate = { allowed: true, reason: null };

function deny(reason: string): Gate {
  return { allowed: false, reason };
}
