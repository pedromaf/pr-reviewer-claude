import type { MessageKey, Translate } from "./i18n.ts";

export type SummarySource = {
  type: string;
  detail: string | null;
  sourceBranch?: string | null;
  targetBranch?: string | null;
};

const STRATEGY: Record<string, MessageKey> = {
  merge_commit: "strategyMergeCommit",
  squash: "strategySquash",
  fast_forward: "strategyFastForward",
  rebase: "strategyRebase",
};

function read(detail: string | null): Record<string, unknown> | null {
  if (detail === null) return null;
  try {
    const value: unknown = JSON.parse(detail);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function count(value: unknown): number {
  return typeof value === "number" ? value : 0;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function plural(t: Translate, n: number, one: MessageKey, other: MessageKey): string {
  return n === 1 ? t(one) : t(other, { n });
}

export function eventSummary(event: SummarySource, t: Translate): string | null {
  const data = read(event.detail);
  const legacy = data === null ? event.detail : null;
  const target = event.targetBranch ?? null;
  const head = text(data?.["head"]);

  switch (event.type) {
    case "discovered":
      return event.sourceBranch && target ? t("summaryDiscovered", { source: event.sourceBranch, target }) : t("summaryDiscoveredPlain");
    case "head_changed":
      return head === null ? t("summaryHeadChangedPlain") : t("summaryHeadChanged", { head });
    case "departed":
      if (legacy === "merged") return target === null ? t("summaryDepartedMergedPlain") : t("summaryDepartedMerged", { target });
      return t("summaryDepartedClosed");
    case "approve":
      return head === null ? t("summaryApprovedPlain") : t("summaryApproved", { head });
    case "request_changes":
      return head === null ? t("summaryChangesRequestedPlain") : t("summaryChangesRequested", { head });
    case "clear_verdict":
      return t("summaryVerdictCleared");
    case "merged": {
      const strategy = text(data?.["strategy"]);
      const how = strategy === null || STRATEGY[strategy] === undefined ? null : t(STRATEGY[strategy]);
      if (target === null) return t("summaryMergedPlain");
      return how === null ? t("summaryMerged", { target }) : t("summaryMergedHow", { target, how });
    }
    case "synced": {
      const commit = text(data?.["commit"]) ?? legacy;
      const base = target ?? t("summaryTheBase");
      return commit === null ? t("summarySyncedPlain", { target: base }) : t("summarySynced", { target: base, commit });
    }
    case "commented": {
      if (data === null) {
        const total = Number(legacy ?? 0);
        return plural(t, total, "summaryPostedLegacyOne", "summaryPostedLegacyOther");
      }
      if (data["observed"] === true) return t("summaryObservedComment");
      if ("comments" in data) {
        const parts = [
          ...(count(data["comments"]) > 0 ? [plural(t, count(data["comments"]), "summaryCommentsOne", "summaryCommentsOther")] : []),
          ...(count(data["replies"]) > 0 ? [plural(t, count(data["replies"]), "summaryRepliesOne", "summaryRepliesOther")] : []),
        ];
        return parts.length === 0 ? t("summaryNothingPosted") : t("summaryPublished", { what: parts.join(t("summaryAnd")) });
      }
      const outcomes = (["fixed", "disagree", "question"] as const)
        .filter((key) => count(data[key]) > 0)
        .map((key) => t(key === "fixed" ? "summaryOutcomeFixed" : key === "disagree" ? "summaryOutcomeDisagree" : "summaryOutcomeQuestion", { n: count(data[key]) }));
      const threads = plural(t, count(data["replies"]), "summaryThreadsOne", "summaryThreadsOther");
      return outcomes.length === 0 ? t("summaryAnswered", { threads }) : t("summaryAnsweredHow", { threads, how: outcomes.join(", ") });
    }
    case "pushed": {
      const commits = data === null ? Number(legacy ?? 0) : count(data["commits"]);
      const sent = plural(t, commits, "summaryPushedOne", "summaryPushedOther");
      if (data?.["conflict"] === true) return `${sent} ${t("summaryPushedConflict")}`;
      if (data?.["mergedBase"] === true) return `${sent} ${t("summaryPushedBase")}`;
      return sent;
    }
    default:
      return event.detail;
  }
}
