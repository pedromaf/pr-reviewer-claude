import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";

import { migrate, openDatabase, type Database } from "../src/db/database.ts";
import { migrations } from "../src/db/migrations.ts";
import { createConnection, createRepository, deleteConnection, deleteRepository, listQueue } from "../src/db/store.ts";
import { POLICY_CATALOG, policiesFor } from "../src/rules/catalog.ts";
import {
  copyInstructions,
  createInstruction,
  deleteInstruction,
  ensurePolicies,
  instructionsFor,
  listInstructions,
  listPolicySettings,
  setPolicy,
  updateInstruction,
} from "../src/rules/store.ts";

const NOW = "2026-12-01T12:00:00.000Z";

describe("policiesFor", () => {
  it("reads 'any branch' as no target restriction", () => {
    expect(policiesFor([{ id: 1, key: "target_branch", repositoryId: 1, value: "" }], 1).targetBranch).toBeNull();
    expect(policiesFor([{ id: 1, key: "target_branch", repositoryId: 1, value: "main" }], 1).targetBranch).toBe("main");
  });

  it("only reads the repository's own values", () => {
    const settings = [{ id: 1, key: "min_approvals" as const, repositoryId: 2, value: 4 }];

    expect(policiesFor(settings, 2).minApprovals).toBe(4);
    expect(policiesFor(settings, 1).minApprovals).toBe(1);
  });
});

describe("rules in the database", () => {
  let db: Database;
  let connectionId: number;
  let repositoryId: number;
  let otherRepositoryId: number;

  beforeEach(() => {
    db = openDatabase(":memory:");
    connectionId = createConnection(
      db,
      {
        provider: "bitbucket",
        host: "api.bitbucket.org",
        workspace: "acme",
        label: "Acme",
        identityRef: "account:me",
        identityName: "Me",
        token: "token-1234",
      },
      NOW,
    );
    repositoryId = createRepository(db, { connectionId, name: "app" }, NOW);
    otherRepositoryId = createRepository(db, { connectionId, name: "api" }, NOW);
  });

  it("starts a new repository reviewing only what I was asked to review", () => {
    pullRequest(repositoryId, "qa");

    expect(listQueue(db).map((item) => item.classification.state)).toEqual(["not_requested"]);
  });

  function pullRequest(repository: number, targetBranch: string): void {
    db.prepare(
      `INSERT INTO pull_request (repository_id, number, title, author_ref, author_name, source_branch,
                                 target_branch, head, url, draft, state, created_at, seen_at)
       VALUES (?, 1, 'Title', 'account:author', 'Author', 'feature', ?, 'aaaa1111', 'http://x', 0,
               'open', ?, ?)`,
    ).run(repository, targetBranch, NOW, NOW);
  }

  it("stores every rule of a new repository, so nothing comes from a hidden default", () => {
    const keys = listPolicySettings(db)
      .filter((setting) => setting.repositoryId === repositoryId)
      .map((setting) => setting.key)
      .sort();

    expect(keys).toEqual(POLICY_CATALOG.map((spec) => spec.key).sort());
  });

  it("fills in a rule the catalogue gained, without touching the values already chosen", () => {
    setPolicy(db, "min_approvals", repositoryId, 3, NOW);
    db.prepare("DELETE FROM rule WHERE key = 'merge_after_approval'").run();

    ensurePolicies(db, NOW);

    const mine = listPolicySettings(db).filter((setting) => setting.repositoryId === repositoryId);
    expect(mine.find((setting) => setting.key === "min_approvals")!.value).toBe(3);
    expect(mine.find((setting) => setting.key === "merge_after_approval")!.value).toBe(true);
    expect(mine).toHaveLength(POLICY_CATALOG.length);
  });

  it("keeps one value per rule and repository", () => {
    setPolicy(db, "min_approvals", repositoryId, 2, NOW);
    setPolicy(db, "min_approvals", repositoryId, 3, NOW);

    const values = listPolicySettings(db).filter(
      (setting) => setting.key === "min_approvals" && setting.repositoryId === repositoryId,
    );
    expect(values.map((setting) => setting.value)).toEqual([3]);
  });

  it("accepts a pull request to any branch until a target branch is set", () => {
    setPolicy(db, "only_when_requested", repositoryId, false, NOW);
    setPolicy(db, "only_when_requested", otherRepositoryId, false, NOW);
    pullRequest(repositoryId, "qa");
    pullRequest(otherRepositoryId, "qa");
    expect(listQueue(db).map((item) => item.classification.state)).toEqual(["awaiting_review", "awaiting_review"]);

    setPolicy(db, "target_branch", repositoryId, "main", NOW);
    const states = new Map(listQueue(db).map((item) => [item.repositoryId, item.classification.state]));

    expect(states.get(repositoryId)).toBe("stacked");
    expect(states.get(otherRepositoryId)).toBe("awaiting_review");
  });

  it("holds the merge button until the team's approvals are in", () => {
    pullRequest(repositoryId, "main");
    setPolicy(db, "min_approvals", repositoryId, 2, NOW);
    db.prepare(
      `INSERT INTO pr_reviewer (repository_id, number, user_ref, user_name, verdict)
       VALUES (?, 1, 'account:me', 'Me', 'approved')`,
    ).run(repositoryId);
    db.prepare(
      `INSERT INTO merge_check (repository_id, number, conflict, commits_behind, checked_at)
       VALUES (?, 1, 'clean', 0, ?)`,
    ).run(repositoryId, NOW);

    const [item] = listQueue(db);

    expect(item!.approvals).toBe(1);
    expect(item!.actions.merge).toEqual({ allowed: false, reason: "needs_approvals", values: { min: 2, n: 1 } });
  });

  it("gives a pull request only the instructions of its own repository", () => {
    createInstruction(db, repositoryId, "mine", NOW);
    createInstruction(db, otherRepositoryId, "theirs", NOW);
    const off = createInstruction(db, repositoryId, "switched off", NOW);
    updateInstruction(db, off, { enabled: false }, NOW);

    expect(instructionsFor(db, repositoryId)).toEqual(["mine"]);
  });

  it("copies instructions from one repository to another, switched-off ones included", () => {
    createInstruction(db, repositoryId, "first", NOW);
    const off = createInstruction(db, repositoryId, "second", NOW);
    updateInstruction(db, off, { enabled: false }, NOW);

    expect(copyInstructions(db, repositoryId, otherRepositoryId, NOW)).toEqual({ copied: 2, skipped: 0 });
    expect(
      listInstructions(db)
        .filter((item) => item.repositoryId === otherRepositoryId)
        .map((item) => [item.body, item.enabled]),
    ).toEqual([
      ["first", true],
      ["second", false],
    ]);
  });

  it("edits and deletes an instruction, and says when it does not exist", () => {
    const id = createInstruction(db, repositoryId, "first", NOW);

    expect(updateInstruction(db, id, { body: "second" }, NOW)).toBe(true);
    expect(listInstructions(db)[0]).toMatchObject({ body: "second", enabled: true });
    expect(deleteInstruction(db, id)).toBe(true);
    expect(deleteInstruction(db, id)).toBe(false);
    expect(updateInstruction(db, id, { enabled: false }, NOW)).toBe(false);
  });

  it("takes a repository's rules with it when the repository is deleted", () => {
    createInstruction(db, repositoryId, "text", NOW);

    deleteRepository(db, repositoryId);

    expect(listPolicySettings(db).every((setting) => setting.repositoryId === otherRepositoryId)).toBe(true);
    expect(listInstructions(db)).toEqual([]);
  });

  it("takes its repositories' rules with it when a connection is deleted", () => {
    createInstruction(db, otherRepositoryId, "text", NOW);

    deleteConnection(db, connectionId);

    expect(listPolicySettings(db)).toEqual([]);
    expect(listInstructions(db)).toEqual([]);
  });
});

describe("0005-rules-per-repository", () => {
  it("turns each repository's base branch into its target branch rule, and drops the rest", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON");
    const before = migrations.findIndex((migration) => migration.name === "0005-rules-per-repository");
    for (const migration of migrations.slice(0, before)) db.exec(migration.sql);
    db.exec(`PRAGMA user_version = ${before}`);

    db.exec(`
      INSERT INTO connection (id, provider, host, workspace, label, identity_ref, token, token_set_at, created_at)
        VALUES (1, 'bitbucket', 'h', 'w', 'l', 'me', 't', 'n', 'n');
      INSERT INTO repository (id, connection_id, name, base_branch, created_at)
        VALUES (1, 1, 'strict', 'develop', 'n'), (2, 1, 'open', 'main', 'n');
      INSERT INTO rule (type, scope, scope_id, key, params, body, created_at, updated_at) VALUES
        ('filter', 'global', NULL, 'target_is_base', '{"value":true}', NULL, 'n', 'n'),
        ('filter', 'repository', 2, 'target_is_base', '{"value":false}', NULL, 'n', 'n'),
        ('filter', 'repository', 2, 'one_reviewer', '{"value":false}', NULL, 'n', 'n'),
        ('conduct', 'connection', 1, NULL, NULL, 'gone', 'n', 'n');
    `);

    migrate(db);

    expect(listPolicySettings(db).map((setting) => [setting.repositoryId, setting.key, setting.value])).toEqual([
      [1, "target_branch", "develop"],
      [2, "target_branch", ""],
      [2, "max_reviewers", 0],
    ]);
    expect(listInstructions(db)).toEqual([]);
    expect(db.prepare("SELECT * FROM repository WHERE id = 1").get()).not.toHaveProperty("base_branch");
  });
});

describe("copying instructions twice", () => {
  it("leaves out texts the target already has, so copies of copies do not pile up", () => {
    const db = openDatabase(":memory:");
    const connectionId = createConnection(
      db,
      { provider: "bitbucket", host: "h", workspace: "w", label: "l", identityRef: "me", identityName: null, token: "t" },
      NOW,
    );
    const from = createRepository(db, { connectionId, name: "app" }, NOW);
    const to = createRepository(db, { connectionId, name: "api" }, NOW);
    createInstruction(db, from, "Write in Portuguese.", NOW);
    createInstruction(db, from, "Be brief.", NOW);
    createInstruction(db, from, "Be brief.", NOW);
    createInstruction(db, to, "  Write in Portuguese.  ", NOW);

    expect(copyInstructions(db, from, to, NOW)).toEqual({ copied: 1, skipped: 2 });
    expect(copyInstructions(db, from, to, NOW)).toEqual({ copied: 0, skipped: 3 });
    expect(instructionsFor(db, to).sort()).toEqual(["  Write in Portuguese.  ", "Be brief."].sort());
  });
});
