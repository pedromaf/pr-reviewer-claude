import type { DetailComment } from "../providers/types.ts";

export type ThreadReply = { author: string; byAuthor: boolean; byMe: boolean; body: string; at: string };

export type Thread = {
  id: string;
  author: string;
  path: string | null;
  line: number | null;
  body: string;
  replies: ThreadReply[];
};

export type Threads = { mine: Thread[]; others: Thread[] };

export function buildThreads(comments: readonly DetailComment[], me: string, author: string): Threads {
  const byId = new Map(comments.map((comment) => [comment.id, comment]));
  const rootOf = (comment: DetailComment): DetailComment => {
    let current = comment;
    const seen = new Set<string>();
    while (current.parentId !== null && byId.has(current.parentId) && !seen.has(current.id)) {
      seen.add(current.id);
      current = byId.get(current.parentId)!;
    }
    return current;
  };

  const replies = new Map<string, ThreadReply[]>();
  for (const comment of comments) {
    const root = rootOf(comment);
    if (root.id === comment.id) continue;
    const list = replies.get(root.id) ?? [];
    list.push({
      author: comment.author.name ?? comment.author.ref,
      byAuthor: comment.author.ref === author,
      byMe: comment.author.ref === me,
      body: comment.body,
      at: comment.createdAt,
    });
    replies.set(root.id, list);
  }

  const thread = (root: DetailComment): Thread => ({
    id: root.id,
    author: root.author.name ?? root.author.ref,
    path: root.inline?.path ?? null,
    line: root.inline?.to ?? root.inline?.from ?? null,
    body: root.body,
    replies: (replies.get(root.id) ?? []).sort((a, b) => a.at.localeCompare(b.at)),
  });

  const roots = comments.filter((comment) => rootOf(comment).id === comment.id);
  return {
    mine: roots.filter((root) => root.author.ref === me).map(thread),
    others: roots.filter((root) => root.author.ref !== me).map(thread),
  };
}

export function answeredByOthers(threads: readonly Thread[]): Set<string> {
  return new Set(threads.filter((thread) => thread.replies.some((reply) => !reply.byMe)).map((thread) => thread.id));
}
