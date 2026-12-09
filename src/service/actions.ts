import type { Database } from "../db/database.ts";
import { getConnectionToken, listConnections, listQueue, type QueueItem } from "../db/store.ts";
import { syncWithBase } from "../git/baseSync.ts";
import { basicAuthEnv } from "../git/git.ts";
import { ensureMirror } from "../git/mirror.ts";
import { createProvider } from "../providers/factory.ts";
import type { Verdict } from "../providers/types.ts";
import { explain, type ActionName } from "../queue/gates.ts";
import { markHeadFromSync, recordMerged, recordReview, writeEvent } from "./records.ts";

export type ActionContext = {
  dataDir: string;
  providerFactory?: typeof createProvider;
};

export type ActionResult =
  | { ok: true; detail: string }
  | { ok: false; error: string; status: 400 | 404 | 409 | 502 };

export type SyncScope = "mine" | "others";

export function syncAllCandidates(items: QueueItem[], repositoryId: number, scope: SyncScope): QueueItem[] {
  return items.filter(
    (item) =>
      item.repositoryId === repositoryId &&
      (item.classification.state === "mine") === (scope === "mine") &&
      item.actions.sync_with_base.allowed,
  );
}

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
      writeEvent(db, repositoryId, number, action, now, JSON.stringify({ head: item.head.slice(0, 8) }));
      return { ok: true, detail: verdict ?? "cleared" };
    }

    if (action === "merge") {
      await provider.merge(item.repository, number, { strategy: item.policies.mergeStrategy, head: item.head });
      recordMerged(db, repositoryId, number, now);
      writeEvent(db, repositoryId, number, "merged", now, JSON.stringify({ strategy: item.policies.mergeStrategy }));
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
      writeEvent(db, repositoryId, number, "synced", now, JSON.stringify({ commit: result.commit.slice(0, 8) }));
    }
    return { ok: true, detail: result.alreadyUpToDate ? "already up to date" : result.commit };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), status: 502 };
  }
}
