import type { QueueItem } from "./api.ts";
import type { MessageKey } from "./i18n.ts";

export type NoticeLine = {
  key: string;
  repository: string;
  number: number;
  url: string;
  message: MessageKey;
  values: Record<string, string | number>;
};

export type Notice = {
  person: string;
  lines: NoticeLine[];
};

export function buildNotices(items: QueueItem[]): Notice[] {
  const grouped = new Map<string, NoticeLine[]>();

  for (const item of items) {
    const entry = lineFor(item);
    if (entry === null) continue;

    const list = grouped.get(entry.person) ?? [];
    list.push(entry.line);
    grouped.set(entry.person, list);
  }

  return [...grouped]
    .map(([person, lines]) => ({ person, lines }))
    .sort((a, b) => a.person.localeCompare(b.person));
}

function lineFor(item: QueueItem): { person: string; line: NoticeLine } | null {
  const base = {
    key: `${item.repositoryId}#${item.number}`,
    repository: item.repository,
    number: item.number,
    url: item.url,
  };

  switch (item.classification.state) {
    case "awaiting_author":
      return {
        person: item.author,
        line: { ...base, message: "noticeChangesRequested", values: {} },
      };

    case "blocked_conflict":
      return {
        person: item.author,
        line: { ...base, message: "noticeConflict", values: { target: item.targetBranch } },
      };

    case "blocked_draft":
      return { person: item.author, line: { ...base, message: "noticeDraft", values: {} } };

    case "stacked":
      return {
        person: item.author,
        line: {
          ...base,
          message: "noticeStacked",
          values: { target: item.targetBranch, base: item.classification.detail?.["base"] ?? "" },
        },
      };

    case "mine": {
      const reviewer = item.classification.detail?.["reviewer"];
      if (item.classification.waitingOn !== "other_reviewer" || reviewer === undefined) return null;
      return { person: reviewer, line: { ...base, message: "noticeReviewMine", values: {} } };
    }

    default:
      return null;
  }
}
