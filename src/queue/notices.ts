import type { Database } from "../db/database.ts";
import type { QueueItem } from "../db/store.ts";
import type { ReviewerState } from "./classify.ts";

export type NoticeMessage = "noticeChangesRequested" | "noticeConflict" | "noticeReviewRequested" | "noticeChangesSent";

export type NoticeLine = {
  key: string;
  repositoryId: number;
  repository: string;
  number: number;
  title: string;
  url: string;
  message: NoticeMessage;
  sentAt: string | null;
};

export type Notice = {
  person: string;
  lines: NoticeLine[];
};

type Entry = { person: string; line: Omit<NoticeLine, "sentAt"> };

export function buildNotices(items: QueueItem[], sent: ReadonlyMap<string, string> = new Map()): Notice[] {
  const grouped = new Map<string, NoticeLine[]>();

  for (const item of items) {
    if (item.draft) continue;
    for (const entry of entriesFor(item)) {
      const list = grouped.get(entry.person) ?? [];
      list.push({ ...entry.line, sentAt: sent.get(entry.line.key) ?? null });
      grouped.set(entry.person, list);
    }
  }

  return [...grouped]
    .map(([person, lines]) => ({ person, lines }))
    .sort((a, b) => a.person.localeCompare(b.person));
}

function entriesFor(item: QueueItem): Entry[] {
  const line = (message: NoticeMessage, cycle: string): Omit<NoticeLine, "sentAt"> => ({
    key: `${item.repositoryId}#${item.number}|${message}|${cycle}`,
    repositoryId: item.repositoryId,
    repository: item.repository,
    number: item.number,
    title: item.title,
    url: item.url,
    message,
  });
  const others = (verdict: ReviewerState["verdict"]): ReviewerState[] =>
    item.reviewers.filter((reviewer) => reviewer.userRef !== item.identityRef && reviewer.verdict === verdict);
  const toEach = (reviewers: ReviewerState[], message: NoticeMessage, cycle: string): Entry[] =>
    reviewers.map((reviewer) => {
      const base = line(message, cycle);
      return { person: reviewer.name ?? reviewer.userRef, line: { ...base, key: `${base.key}|${reviewer.userRef}` } };
    });

  switch (item.classification.rule) {
    case "changes_requested":
      return [{ person: item.author, line: line("noticeChangesRequested", item.myVerdictAt ?? item.head) }];
    case "conflict":
      return [{ person: item.author, line: line("noticeConflict", item.head) }];
    case "my_pull_request_awaiting_review":
      return toEach(others(null), "noticeReviewRequested", "");
    case "my_pull_request_changes_sent":
      return toEach(others("changes_requested"), "noticeChangesSent", item.authoredAt ?? item.head);
    default:
      return [];
  }
}

export function readSentNotices(db: Database): Map<string, string> {
  const rows = db.prepare("SELECT key, sent_at FROM notice_sent").all() as { key: string; sent_at: string }[];
  return new Map(rows.map((row) => [row.key, row.sent_at]));
}

export function listNotices(db: Database, items: QueueItem[]): Notice[] {
  const sent = readSentNotices(db);
  const notices = buildNotices(items, sent);
  const live = new Set(notices.flatMap((notice) => notice.lines.map((line) => line.key)));
  const remove = db.prepare("DELETE FROM notice_sent WHERE key = ?");
  for (const key of sent.keys()) if (!live.has(key)) remove.run(key);
  return notices;
}

export function markNotices(db: Database, keys: string[], sent: boolean, now: string): void {
  const statement = sent
    ? db.prepare("INSERT INTO notice_sent (key, sent_at) VALUES (?, ?) ON CONFLICT (key) DO NOTHING")
    : db.prepare("DELETE FROM notice_sent WHERE key = ?");
  for (const key of keys) {
    if (sent) statement.run(key, now);
    else statement.run(key);
  }
}
