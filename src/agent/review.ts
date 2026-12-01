export type Mode = "review" | "rereview";

export type Decision = "request_changes" | "approve" | "needs_you";

export type DraftComment = {
  path: string | null;
  line: number | null;
  body: string;
  blocking: boolean;
  evidence: string;
};

export type ReviewAnswer = {
  summary: string;
  verdict: "approve" | "request_changes" | "unclear";
  reason: string;
  comments: DraftComment[];
};

export type Check = { index: number; outcome: "keep" | "drop" | "fix"; body: string | null; reason: string };

export type JudgedComment = DraftComment & { status: "kept" | "dropped" | "fixed"; note: string | null };

export const REVIEW_SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "string" },
    verdict: { type: "string", enum: ["approve", "request_changes", "unclear"] },
    reason: { type: "string" },
    comments: {
      type: "array",
      items: {
        type: "object",
        properties: {
          path: { type: ["string", "null"] },
          line: { type: ["integer", "null"] },
          body: { type: "string" },
          blocking: { type: "boolean" },
          evidence: { type: "string" },
        },
        required: ["path", "line", "body", "blocking", "evidence"],
      },
    },
  },
  required: ["summary", "verdict", "reason", "comments"],
} as const;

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
      blocking: comment["blocking"] === true,
      evidence: typeof comment["evidence"] === "string" ? comment["evidence"] : "",
    });
  }

  return {
    summary: typeof raw["summary"] === "string" ? raw["summary"] : "",
    verdict,
    reason: typeof raw["reason"] === "string" ? raw["reason"] : "",
    comments,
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

export function decide(answer: ReviewAnswer, judged: JudgedComment[]): Decision {
  const standing = judged.filter((comment) => comment.status !== "dropped");
  if (standing.some((comment) => comment.blocking)) return "request_changes";
  if (answer.verdict !== "approve") return "needs_you";
  if (standing.length > 0) return "needs_you";
  return "approve";
}

function squash(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
