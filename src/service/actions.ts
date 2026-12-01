import type { Database } from "../db/database.ts";
import { getConnectionToken, listConnections, listQueue } from "../db/store.ts";
import { syncWithBase } from "../git/baseSync.ts";
import { basicAuthEnv } from "../git/git.ts";
import { ensureMirror } from "../git/mirror.ts";
import { createProvider } from "../providers/factory.ts";
import type { Verdict } from "../providers/types.ts";
import { explain, type ActionName } from "../queue/gates.ts";

export type ActionContext = {
  dataDir: string;
  providerFactory?: typeof createProvider;
};

export type ActionResult =
  | { ok: true; detail: string }
  | { ok: false; error: string; status: 400 | 404 | 409 | 502 };

export async function runAction(
  db: Database,
  action: ActionName,
  repositoryId: number,
  number: number,
  context: ActionContext,
): Promise<ActionResult> {
  const item = listQueue(db).find(
    (candidate) => candidate.repositoryId === repositoryId && candidate.number === number,
  );
  if (item === undefined) return { ok: false, error: "Unknown pull request.", status: 404 };

  const connection = listConnections(db).find((candidate) => candidate.id === item.connectionId);
  const token = connection === undefined ? null : getConnectionToken(db, connection.id);
  if (connection === undefined || token === null) {
    return { ok: false, error: "Unknown connection.", status: 404 };
  }

  const gate = item.actions[action];
  if (gate === undefined) return { ok: false, error: "Unknown action.", status: 400 };
  if (!gate.allowed) return { ok: false, error: `Refused: ${explain(gate)}.`, status: 409 };

  const makeProvider = context.providerFactory ?? createProvider;
  const provider = makeProvider(connection, token);
  const now = new Date().toISOString();

  try {
    if (action === "approve" || action === "request_changes" || action === "clear_verdict") {
      const verdict: Verdict | null =
        action === "approve" ? "approved" : action === "request_changes" ? "changes_requested" : null;

      await provider.setVerdict(item.repository, number, verdict);
      recordReview(db, repositoryId, number, item.head, verdict, now);
      writeEvent(db, repositoryId, number, action, now, null);
      return { ok: true, detail: verdict ?? "cleared" };
    }

    if (action === "merge") {
      await provider.merge(item.repository, number, { strategy: item.policies.mergeStrategy });
      writeEvent(db, repositoryId, number, "merged", now, null);
      return { ok: true, detail: "merged" };
    }

    const credentials = provider.gitCredentials();
    const env = basicAuthEnv(credentials.username, credentials.token);
    const mirror = await ensureMirror(
      context.dataDir,
      { connectionId: connection.id, repository: item.repository },
      provider.cloneUrl(item.repository),
      { env },
    );

    const result = await syncWithBase(
      mirror,
      provider.cloneUrl(item.repository),
      item.sourceBranch,
      item.targetBranch,
      { env },
    );
    if (!result.alreadyUpToDate) {
      markHeadFromSync(db, repositoryId, number, result.commit);
      writeEvent(db, repositoryId, number, "synced", now, result.commit.slice(0, 8));
    }
    return { ok: true, detail: result.alreadyUpToDate ? "already up to date" : result.commit };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), status: 502 };
  }
}

function recordReview(
  db: Database,
  repositoryId: number,
  number: number,
  head: string,
  verdict: Verdict | null,
  now: string,
): void {
  db.prepare(
    `INSERT INTO review (repository_id, number, reviewed_at, reviewed_head, head_source, my_verdict)
     VALUES (?, ?, ?, ?, 'author', ?)
     ON CONFLICT (repository_id, number) DO UPDATE SET
       reviewed_at = excluded.reviewed_at,
       reviewed_head = excluded.reviewed_head,
       head_source = 'author',
       my_verdict = excluded.my_verdict`,
  ).run(repositoryId, number, now, head, verdict);
}

function markHeadFromSync(db: Database, repositoryId: number, number: number, commit: string): void {
  db.prepare(
    `INSERT INTO review (repository_id, number, reviewed_at, reviewed_head, head_source, my_verdict)
     VALUES (?, ?, ?, ?, 'sync', NULL)
     ON CONFLICT (repository_id, number) DO UPDATE SET
       reviewed_head = excluded.reviewed_head,
       head_source = 'sync'`,
  ).run(repositoryId, number, new Date().toISOString(), commit);

  db.prepare("UPDATE pull_request SET head = ? WHERE repository_id = ? AND number = ?").run(
    commit,
    repositoryId,
    number,
  );
}

function writeEvent(
  db: Database,
  repositoryId: number,
  number: number,
  type: string,
  at: string,
  detail: string | null,
): void {
  db.prepare("INSERT INTO event (repository_id, number, type, at, detail) VALUES (?, ?, ?, ?, ?)").run(
    repositoryId,
    number,
    type,
    at,
    detail,
  );
}
