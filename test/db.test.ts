import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { currentVersion, migrate, openDatabase, type Database } from "../src/db/database.ts";
import { migrations } from "../src/db/migrations.ts";

const NOW = "2026-11-26T12:00:00.000Z";

describe("migrations", () => {
  it("brings an empty database up to the latest version", () => {
    const db = openDatabase(":memory:");

    expect(currentVersion(db)).toBe(migrations.length);
    expect(tableNames(db)).toContain("pull_request");

    db.close();
  });

  it("does nothing on a second run", () => {
    const db = openDatabase(":memory:");
    const before = currentVersion(db);

    expect(() => migrate(db)).not.toThrow();
    expect(currentVersion(db)).toBe(before);

    db.close();
  });

  it("survives a restart, keeping the data", () => {
    const dir = mkdtempSync(join(tmpdir(), "pr-reviewer-db-"));
    const file = join(dir, "state.db");
    try {
      const first = openDatabase(file);
      insertConnection(first);
      first.close();

      const second = openDatabase(file);
      const count = second.prepare("SELECT COUNT(*) AS n FROM connection").get() as { n: number };

      expect(count.n).toBe(1);
      expect(currentVersion(second)).toBe(migrations.length);
      second.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses a database written by a newer build", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(`PRAGMA user_version = ${migrations.length + 1}`);

    expect(() => migrate(db)).toThrow(/newer version/);

    db.close();
  });
});

describe("schema", () => {
  let db: Database;

  beforeEach(() => {
    db = openDatabase(":memory:");
  });

  afterEach(() => {
    db.close();
  });

  it("enforces foreign keys", () => {
    expect(() =>
      db
        .prepare(
          `INSERT INTO repository (connection_id, name, created_at)
           VALUES (?, ?, ?)`,
        )
        .run(999, "ghost", NOW),
    ).toThrow(/FOREIGN KEY/i);
  });

  it("cascades from connection down to pull requests", () => {
    seedPullRequest(db);

    db.prepare("DELETE FROM connection WHERE id = 1").run();

    expect(count(db, "repository")).toBe(0);
    expect(count(db, "pull_request")).toBe(0);
  });

  it.each([
    ["an unknown provider", "INSERT INTO connection (provider, host, workspace, label, identity_ref, token, token_set_at, created_at) VALUES ('gitlab', 'h', 'w', 'l', 'i', 't', '" + NOW + "', '" + NOW + "')"],
  ])("rejects %s", (_label, sql) => {
    expect(() => db.exec(sql)).toThrow(/CHECK/i);
  });

  it("rejects a pull request state outside the known set", () => {
    seedRepository(db);

    expect(() => insertPullRequest(db, { state: "draft" })).toThrow(/CHECK/i);
  });

  it("rejects a merge check result outside the known set", () => {
    seedPullRequest(db);

    expect(() =>
      db
        .prepare("INSERT INTO merge_check (repository_id, number, conflict, checked_at) VALUES (1, 1, ?, ?)")
        .run("maybe", NOW),
    ).toThrow(/CHECK/i);
  });

  it("requires a filter rule to name its predicate, and conduct to carry text", () => {
    expect(() => insertRule(db, { type: "filter", key: null, body: "free text" })).toThrow(/CHECK/i);
    expect(() => insertRule(db, { type: "conduct", key: null, body: null })).toThrow(/CHECK/i);

    expect(() => insertRule(db, { type: "filter", key: "target_branch", body: null })).not.toThrow();
    expect(() => insertRule(db, { type: "conduct", key: null, body: "write in first person" })).not.toThrow();
  });

  it("requires a non-global rule to say what it is scoped to", () => {
    expect(() =>
      db
        .prepare(
          `INSERT INTO rule (type, scope, scope_id, key, enabled, created_at, updated_at)
           VALUES ('filter', 'repository', NULL, 'draft', 1, ?, ?)`,
        )
        .run(NOW, NOW),
    ).toThrow(/CHECK/i);
  });
});

describe("facts and judgement are kept apart", () => {
  let db: Database;

  beforeEach(() => {
    db = openDatabase(":memory:");
    seedPullRequest(db);
    db.prepare(
      `INSERT INTO review (repository_id, number, reviewed_at, reviewed_head, head_source, my_verdict)
       VALUES (1, 1, ?, 'aaaa1111', 'author', 'changes_requested')`,
    ).run(NOW);
  });

  afterEach(() => {
    db.close();
  });

  it("keeps the review when the sync refreshes the pull request with an upsert", () => {
    // How the sync is required to write: update in place, so the row keeps its
    // identity and the judgement hanging off it survives.
    db.prepare(
      `INSERT INTO pull_request (repository_id, number, title, author_ref, source_branch,
                                 target_branch, head, url, draft, state, created_at, seen_at)
       VALUES (1, 1, 'Renamed', 'u1', 'feature', 'main', 'bbbb2222', 'http://x', 0, 'open', ?, ?)
       ON CONFLICT (repository_id, number) DO UPDATE SET
         title = excluded.title, head = excluded.head, seen_at = excluded.seen_at`,
    ).run(NOW, NOW);

    const review = db.prepare("SELECT my_verdict, reviewed_head FROM review WHERE number = 1").get() as
      | { my_verdict: string; reviewed_head: string }
      | undefined;

    expect(review?.my_verdict).toBe("changes_requested");
    expect(review?.reviewed_head).toBe("aaaa1111");
    expect((db.prepare("SELECT head FROM pull_request WHERE number = 1").get() as { head: string }).head)
      .toBe("bbbb2222");
  });

  it("loses the review if the sync replaces the row instead — the trap the upsert avoids", () => {
    // Kept as a test because it is not obvious: INSERT OR REPLACE deletes the
    // existing row first, and the cascade takes the judgement with it. This
    // documents why the sync must never use it.
    db.prepare(
      `INSERT OR REPLACE INTO pull_request (repository_id, number, title, author_ref, source_branch,
                                            target_branch, head, url, draft, state, created_at, seen_at)
       VALUES (1, 1, 'Renamed', 'u1', 'feature', 'main', 'bbbb2222', 'http://x', 0, 'open', ?, ?)`,
    ).run(NOW, NOW);

    expect(count(db, "review")).toBe(0);
  });
});

function tableNames(db: Database): string[] {
  const rows = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
  return rows.map((r) => r.name);
}

function count(db: Database, table: string): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

function insertConnection(db: Database): void {
  db.prepare(
    `INSERT INTO connection (provider, host, workspace, label, identity_ref, token, token_set_at, created_at)
     VALUES ('bitbucket', 'api.bitbucket.org', 'acme', 'Acme', 'user-1', 'secret', ?, ?)`,
  ).run(NOW, NOW);
}

function seedRepository(db: Database): void {
  insertConnection(db);
  db.prepare(
    "INSERT INTO repository (connection_id, name, created_at) VALUES (1, 'app', ?)",
  ).run(NOW);
}

function seedPullRequest(db: Database): void {
  seedRepository(db);
  insertPullRequest(db, { state: "open" });
}

function insertPullRequest(db: Database, options: { state: string }): void {
  db.prepare(
    `INSERT INTO pull_request (repository_id, number, title, author_ref, source_branch,
                               target_branch, head, url, draft, state, created_at, seen_at)
     VALUES (1, 1, 'Title', 'u1', 'feature', 'main', 'aaaa1111', 'http://x', 0, ?, ?, ?)`,
  ).run(options.state, NOW, NOW);
}

function insertRule(
  db: Database,
  options: { type: string; key: string | null; body: string | null },
): void {
  db.prepare(
    `INSERT INTO rule (type, scope, scope_id, key, body, enabled, created_at, updated_at)
     VALUES (?, 'global', NULL, ?, ?, 1, ?, ?)`,
  ).run(options.type, options.key, options.body, NOW, NOW);
}

describe("0004-purge-hidden-repositories", () => {
  it("deletes repositories that were only hidden, and what hung from them", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON");
    const purge = migrations.findIndex((migration) => migration.name === "0004-purge-hidden-repositories");
    for (const migration of migrations.slice(0, purge)) db.exec(migration.sql);
    db.exec(`PRAGMA user_version = ${purge}`);

    db.exec(`
      INSERT INTO connection (id, provider, host, workspace, label, identity_ref, token, token_set_at, created_at)
        VALUES (1, 'bitbucket', 'h', 'w', 'l', 'me', 't', 'n', 'n');
      INSERT INTO repository (id, connection_id, name, base_branch, created_at, removed_at)
        VALUES (1, 1, 'kept', 'main', 'n', NULL), (2, 1, 'hidden', 'main', 'n', 'n');
      INSERT INTO pull_request (repository_id, number, title, author_ref, source_branch, target_branch, head, url, state, created_at, seen_at)
        VALUES (2, 1, 't', 'a', 'f', 'main', 'h', 'u', 'open', 'n', 'n');
      INSERT INTO rule (type, scope, scope_id, key, created_at, updated_at)
        VALUES ('filter', 'repository', 2, 'k', 'n', 'n');
    `);

    migrate(db);

    expect(db.prepare("SELECT name FROM repository").all()).toEqual([{ name: "kept" }]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM pull_request").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM rule WHERE scope_id = 2").get()).toEqual({ n: 0 });
  });
});

describe("0016-identity-per-repository", () => {
  it("moves the commit identity into each environment and tells the two agents apart in the log", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON");
    const step = migrations.findIndex((migration) => migration.name === "0016-identity-per-repository");
    for (const migration of migrations.slice(0, step)) db.exec(migration.sql);
    db.exec(`PRAGMA user_version = ${step}`);

    db.exec(`
      INSERT INTO connection (id, provider, host, workspace, label, identity_ref, identity_name, token, token_set_at, created_at)
        VALUES (1, 'bitbucket', 'h', 'w', 'l', 'me', 'Me', 't', 'n', 'n');
      INSERT INTO repository (id, connection_id, name, created_at) VALUES (1, 1, 'app', 'n');
      INSERT INTO agent_environment (repository_id, compose, service, test_command, updated_at)
        VALUES (1, 'services: {}', 'tests', 'npm test', 'n');
      INSERT INTO setting (key, value, updated_at) VALUES
        ('author_commit_name', '"Me Myself"', 'n'), ('author_commit_email', '"me@example.test"', 'n');
      INSERT INTO event (repository_id, number, type, at, actor, author) VALUES
        (1, 1, 'pushed', 'n', 'agent', 'Me'),
        (1, 1, 'commented', 'n', 'agent', 'Me'),
        (1, 2, 'commented', 'n', 'agent', 'Someone'),
        (1, 2, 'merged', 'n', 'agent', 'Someone'),
        (1, 2, 'synced', 'n', 'me', 'Someone');
    `);

    migrate(db);

    expect(db.prepare("SELECT commit_name, commit_email FROM agent_environment").get()).toEqual({
      commit_name: "Me Myself",
      commit_email: "me@example.test",
    });
    expect(db.prepare("SELECT COUNT(*) AS n FROM setting WHERE key LIKE 'author_commit_%'").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT actor FROM event ORDER BY id").all().map((row) => (row as { actor: string }).actor)).toEqual([
      "author_agent",
      "author_agent",
      "reviewer_agent",
      "reviewer_agent",
      "me",
    ]);
  });
});
