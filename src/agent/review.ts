export type Mode = "review" | "rereview";

export type Decision = "request_changes" | "approve" | "needs_you";

export type ThreadStatus = "fixed" | "author_right" | "still_open";

export type DraftComment = {
  path: string | null;
  line: number | null;
  body: string;
  blocking: boolean;
  doubt?: string | null;
  evidence: string;
  inReplyTo: string | null;
  threadStatus: ThreadStatus | null;
};

export type ThreadVerdict = {
  id: string;
  status: ThreadStatus;
  blocking: boolean;
  reply: string | null;
};

export type ReviewAnswer = {
  summary: string;
  verdict: "approve" | "request_changes" | "unclear";
  reason: string;
  comments: DraftComment[];
  threads: ThreadVerdict[];
};

export type Check = { index: number; outcome: "keep" | "drop" | "fix"; body: string | null; reason: string };

export type JudgedComment = DraftComment & { status: "kept" | "dropped" | "fixed"; note: string | null };

const COMMENT_ITEM = {
  type: "object",
  properties: {
    path: { type: ["string", "null"] },
    line: { type: ["integer", "null"] },
    body: { type: "string" },
    doubt: { type: ["string", "null"] },
    evidence: { type: "string" },
  },
  required: ["path", "line", "body", "doubt", "evidence"],
} as const;

const THREAD_ITEM = {
  type: "object",
  properties: {
    id: { type: "string" },
    status: { type: "string", enum: ["fixed", "author_right", "still_open"] },
    reply: { type: ["string", "null"] },
  },
  required: ["id", "status", "reply"],
} as const;

export const REVIEW_SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "string" },
    verdict: { type: "string", enum: ["approve", "request_changes", "unclear"] },
    reason: { type: "string" },
    comments: { type: "array", items: COMMENT_ITEM },
    threads: { type: "array", items: THREAD_ITEM },
  },
  required: ["summary", "verdict", "reason", "comments", "threads"],
} as const;

export const REVISION_SCHEMA = {
  ...REVIEW_SCHEMA,
  properties: { ...REVIEW_SCHEMA.properties, reply_to_person: { type: "string" } },
  required: [...REVIEW_SCHEMA.required, "reply_to_person"],
} as const;

export function readRevision(value: unknown): { answer: ReviewAnswer; reply: string } | null {
  const answer = readReview(value);
  if (answer === null) return null;
  const raw = value as Record<string, unknown>;
  const reply = typeof raw["reply_to_person"] === "string" ? raw["reply_to_person"].trim() : "";
  return { answer, reply };
}

export function publishDecision(
  approved: readonly { inReplyTo: string | null }[],
  threads: readonly ThreadVerdict[],
): "request_changes" | "approve" {
  const openThread = threads.some((thread) => thread.status === "still_open");
  return openThread || approved.some((comment) => comment.inReplyTo === null) ? "request_changes" : "approve";
}

export const VERIFY_SCHEMA = {
  type: "object",
  properties: {
    checks: {
      type: "array",
      items: {
        type: "object",
        properties: {
          index: { type: "integer" },
          outcome: { type: "string", enum: ["keep", "drop", "fix"] },
          body: { type: ["string", "null"] },
          reason: { type: "string" },
        },
        required: ["index", "outcome", "body", "reason"],
      },
    },
  },
  required: ["checks"],
} as const;

export function readReview(value: unknown): ReviewAnswer | null {
  const raw = value as Record<string, unknown> | null;
  if (raw === null || typeof raw !== "object") return null;
  const verdict = raw["verdict"];
  if (verdict !== "approve" && verdict !== "request_changes" && verdict !== "unclear") return null;
  if (!Array.isArray(raw["comments"])) return null;

  const comments: DraftComment[] = [];
  for (const entry of raw["comments"] as unknown[]) {
    const comment = entry as Record<string, unknown> | null;
    if (comment === null || typeof comment["body"] !== "string" || comment["body"].trim() === "") continue;
    comments.push({
      path: typeof comment["path"] === "string" && comment["path"] !== "" ? comment["path"] : null,
      line: Number.isInteger(comment["line"]) ? (comment["line"] as number) : null,
      body: comment["body"].trim(),
      blocking: true,
      doubt: typeof comment["doubt"] === "string" && comment["doubt"].trim() !== "" ? comment["doubt"].trim() : null,
      evidence: typeof comment["evidence"] === "string" ? comment["evidence"] : "",
      inReplyTo: null,
      threadStatus: null,
    });
  }

  const threads: ThreadVerdict[] = [];
  for (const entry of Array.isArray(raw["threads"]) ? (raw["threads"] as unknown[]) : []) {
    const thread = entry as Record<string, unknown> | null;
    const status = thread?.["status"];
    if (typeof thread?.["id"] !== "string" || (status !== "fixed" && status !== "author_right" && status !== "still_open")) continue;
    const reply = typeof thread["reply"] === "string" && thread["reply"].trim() !== "" ? thread["reply"].trim() : null;
    threads.push({ id: thread["id"], status, blocking: status === "still_open", reply });
  }

  return {
    summary: typeof raw["summary"] === "string" ? raw["summary"] : "",
    verdict,
    reason: typeof raw["reason"] === "string" ? raw["reason"] : "",
    comments,
    threads,
  };
}

export function readChecks(value: unknown): Check[] | null {
  const raw = value as Record<string, unknown> | null;
  if (raw === null || typeof raw !== "object" || !Array.isArray(raw["checks"])) return null;
  return (raw["checks"] as unknown[]).flatMap((entry) => {
    const check = entry as Record<string, unknown> | null;
    const outcome = check?.["outcome"];
    if (!Number.isInteger(check?.["index"]) || (outcome !== "keep" && outcome !== "drop" && outcome !== "fix")) return [];
    return [
      {
        index: check!["index"] as number,
        outcome,
        body: typeof check!["body"] === "string" && check!["body"].trim() !== "" ? (check!["body"] as string).trim() : null,
        reason: typeof check!["reason"] === "string" ? (check!["reason"] as string) : "",
      },
    ];
  });
}

export function onlyKnownThreads(answer: ReviewAnswer, known: ReadonlySet<string>): ReviewAnswer {
  return { ...answer, threads: answer.threads.filter((thread) => known.has(thread.id)) };
}

export function items(answer: ReviewAnswer): DraftComment[] {
  const replies: DraftComment[] = answer.threads
    .filter((thread) => thread.reply !== null)
    .map((thread) => ({
      path: null,
      line: null,
      body: thread.reply!,
      blocking: thread.status === "still_open" && thread.blocking,
      evidence: "",
      inReplyTo: thread.id,
      threadStatus: thread.status,
    }));
  return [...answer.comments, ...replies];
}

export function missingReplies(answer: ReviewAnswer, answeredByOthers: ReadonlySet<string>): string[] {
  return answer.threads
    .filter((thread) => thread.reply === null)
    .filter((thread) => thread.status === "author_right" || (thread.status === "still_open" && answeredByOthers.has(thread.id)))
    .map((thread) => thread.id);
}

export type AnchorSource = {
  changedFiles: ReadonlySet<string>;
  lineAt: (path: string, line: number) => string | null;
  inDiff: (path: string, line: number) => boolean;
};

export function anchorProblem(comment: DraftComment, source: AnchorSource, outsideDiff = true): string | null {
  if (comment.path === null) return null;
  if (!source.changedFiles.has(comment.path)) return "the file is not part of the pull request";
  if (comment.line === null) return null;
  if (!outsideDiff && !source.inDiff(comment.path, comment.line)) return "the provider only takes comments on lines the diff shows";

  const text = source.lineAt(comment.path, comment.line);
  if (text === null) return "the line does not exist in the file";
  const evidence = comment.evidence.trim();
  if (evidence === "") return null;

  const line = squash(text);
  const quoted = squash(evidence.split(/\r?\n/).find((part) => part.trim() !== "") ?? "");
  return line.includes(quoted) || quoted.includes(line) ? null : "the quoted code is not on that line";
}

export function judge(comments: DraftComment[], anchors: (string | null)[], checks: Check[] | null): JudgedComment[] {
  return comments.map((comment, index) => {
    const anchor = anchors[index] ?? null;
    if (anchor !== null) return { ...comment, status: "dropped", note: anchor };
    const check = checks?.find((candidate) => candidate.index === index);
    if (check === undefined) {
      return checks === null ? { ...comment, status: "kept", note: null } : { ...comment, status: "dropped", note: "not confirmed by the second pass" };
    }
    if (check.outcome === "drop") return { ...comment, status: "dropped", note: check.reason };
    if (check.outcome === "fix" && check.body !== null) return { ...comment, body: check.body, status: "fixed", note: check.reason };
    return { ...comment, status: "kept", note: null };
  });
}

export function settleThreads(threads: ThreadVerdict[], judged: JudgedComment[]): ThreadVerdict[] {
  const refuted = new Set(judged.filter((comment) => comment.inReplyTo !== null && comment.status === "dropped").map((comment) => comment.inReplyTo));
  return threads.map((thread) => (thread.status === "author_right" && refuted.has(thread.id) ? { ...thread, status: "still_open" } : thread));
}

export function decide(answer: ReviewAnswer, judged: JudgedComment[]): "request_changes" | "approve" {
  const standing = judged.filter((comment) => comment.inReplyTo === null && comment.status !== "dropped");
  const openThread = answer.threads.some((thread) => thread.status === "still_open");
  return openThread || standing.length > 0 ? "request_changes" : "approve";
}

function squash(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
