import type { QueueItem } from "../db/store.ts";

const AGENT_RULES = new Set(["my_pull_request_changes_requested", "my_pull_request_commented", "my_pull_request_conflict"]);

export function behindCleanly(item: QueueItem): boolean {
  return item.conflict === "clean" && (item.commitsBehind ?? 0) > 0 && item.policies.baseSync !== "off";
}

export function hasAuthorWork(item: QueueItem): boolean {
  if (item.classification.state !== "mine" || item.draft || item.fork) return false;
  return AGENT_RULES.has(item.classification.rule) || behindCleanly(item);
}

export function authorWorkKey(item: QueueItem): string {
  const activity = item.reviewers
    .filter((reviewer) => reviewer.userRef !== item.identityRef)
    .map((reviewer) => reviewer.commentedAt ?? reviewer.participatedAt ?? "")
    .reduce((latest, at) => (at > latest ? at : latest), "");
  return [item.head, item.classification.rule, item.conflict ?? "unknown", (item.commitsBehind ?? 0) > 0 ? "behind" : "current", activity].join("|");
}
