import type { Database } from "../db/database.ts";
import { listConnections, listRepositories, recordMergeCheck, type RepositoryRow } from "../db/store.ts";
import { getConnectionToken } from "../db/store.ts";
import { basicAuthEnv } from "../git/git.ts";
import { checkMerge } from "../git/mergeCheck.ts";
import { sameCommit } from "../git/commit.ts";
import { authoredDate, commitDate, ensureMirror, newestHead, onlyBaseMerges, resolveRef } from "../git/mirror.ts";
import { markBaseMergedByAuthor } from "./records.ts";
import { createProvider } from "../providers/factory.ts";
import type { Provider } from "../providers/types.ts";
import { syncRepository, type SyncResult } from "../sync/sync.ts";

export type RefreshOutcome = {
  repository: string;
  repositoryId: number;
  sync: SyncResult | null;
  checked: number;
  error: string | null;
};

export type RefreshOptions = {
  dataDir: string;
  now?: () => string;
  repositoryIds?: number[];
  light?: boolean;
};

export async function refreshAll(db: Database, options: RefreshOptions): Promise<RefreshOutcome[]> {
  const now = options.now ?? (() => new Date().toISOString());
  const connections = new Map(listConnections(db).map((connection) => [connection.id, connection]));
  const outcomes: RefreshOutcome[] = [];

  for (const repository of listRepositories(db)) {
    if (!repository.active) continue;
    if (options.repositoryIds !== undefined && !options.repositoryIds.includes(repository.id)) continue;

    const connection = connections.get(repository.connectionId);
    if (connection === undefined) continue;

    const token = getConnectionToken(db, connection.id);
    if (token === null) {
      outcomes.push(failure(repository, "The connection has no stored credential."));
      continue;
    }

    try {
      const provider = createProvider(connection, token);
      outcomes.push(
        options.light === true
          ? await lightRefresh(db, provider, repository, now)
          : await refreshRepository(db, provider, repository, options.dataDir, now),
      );
    } catch (error) {
      outcomes.push(failure(repository, message(error)));
    }
  }

  return outcomes;
}

export async function lightRefresh(db: Database, provider: Provider, repository: RepositoryRow, now: () => string): Promise<RefreshOutcome> {
  const sync = await syncRepository(db, provider, { id: repository.id, name: repository.name }, now());
  return { repository: repository.name, repositoryId: repository.id, sync, checked: 0, error: null };
}

export async function refreshRepository(
  db: Database,
  provider: Provider,
  repository: RepositoryRow,
  dataDir: string,
  now: () => string,
): Promise<RefreshOutcome> {
  const credentials = provider.gitCredentials();
  const mirror = await ensureMirror(
    dataDir,
    { connectionId: repository.connectionId, repository: repository.name },
    provider.cloneUrl(repository.name),
    { env: basicAuthEnv(credentials.username, credentials.token) },
  );

  const sync = await syncRepository(db, provider, { id: repository.id, name: repository.name }, now(), {
    resolveHead: (pullRequest) =>
      pullRequest.fork ? Promise.resolve(pullRequest.head) : newestHead(mirror, pullRequest.head, pullRequest.sourceBranch),
  });

  const open = db
    .prepare(
      `SELECT p.number, p.head, p.target_branch, v.reviewed_head
       FROM pull_request p LEFT JOIN review v ON v.repository_id = p.repository_id AND v.number = p.number
       WHERE p.repository_id = ? AND p.state = 'open'`,
    )
    .all(repository.id) as { number: number; head: string; target_branch: string; reviewed_head: string | null }[];

  const setCommittedAt = db.prepare(
    "UPDATE pull_request SET head_committed_at = ? WHERE repository_id = ? AND number = ?",
  );

  const setAuthoredAt = db.prepare(
    "UPDATE pull_request SET authored_at = ? WHERE repository_id = ? AND number = ?",
  );

  let checked = 0;
  for (const pullRequest of open) {
    const outcome = await mergeOutcome(mirror, pullRequest.target_branch, pullRequest.head);
    recordMergeCheck(db, repository.id, pullRequest.number, outcome, now());
    setCommittedAt.run(await commitDate(mirror, pullRequest.head), repository.id, pullRequest.number);
    setAuthoredAt.run(await authoredDate(mirror, pullRequest.head, pullRequest.target_branch), repository.id, pullRequest.number);
    const reviewed = pullRequest.reviewed_head;
    if (reviewed !== null && !sameCommit(reviewed, pullRequest.head)) {
      const head = await resolveRef(mirror, pullRequest.head);
      const from = await resolveRef(mirror, reviewed);
      if (head !== null && from !== null && (await onlyBaseMerges(mirror, from, head, pullRequest.target_branch))) {
        markBaseMergedByAuthor(db, repository.id, pullRequest.number, head);
      }
    }
    checked++;
  }

  return { repository: repository.name, repositoryId: repository.id, sync, checked, error: null };
}

async function mergeOutcome(
  mirror: string,
  targetBranch: string,
  head: string,
): Promise<{ conflict: "clean" | "conflict" | "unknown"; commitsBehind: number | null }> {
  const resolvedHead = await resolveRef(mirror, head);
  const resolvedBase = await resolveRef(mirror, targetBranch);

  if (resolvedHead === null || resolvedBase === null) {
    return { conflict: "unknown", commitsBehind: null };
  }

  return checkMerge(mirror, resolvedBase, resolvedHead);
}

function failure(repository: RepositoryRow, error: string): RefreshOutcome {
  return {
    repository: repository.name,
    repositoryId: repository.id,
    sync: null,
    checked: 0,
    error,
  };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
