import { beforeEach, describe, expect, it } from "vitest";

import { openDatabase, type Database } from "../src/db/database.ts";
import { createConnection, createRepository, deleteConnection, deleteRepository, listQueue } from "../src/db/store.ts";
import { resolvePolicies, type PolicyOverride } from "../src/rules/catalog.ts";
import {
  createInstruction,
  deleteInstruction,
  instructionsFor,
  listInstructions,
  listPolicyOverrides,
  scopeExists,
  setPolicy,
  updateInstruction,
} from "../src/rules/store.ts";

const NOW = "2026-12-01T12:00:00.000Z";
const TARGET = { connectionId: 1, repositoryId: 10 };

function override(partial: Omit<PolicyOverride, "id">): PolicyOverride {
  return { id: 0, ...partial };
}

describe("resolvePolicies", () => {
  it("keeps today's behaviour when nothing was set", () => {
    expect(resolvePolicies([], TARGET)).toEqual({
      targetIsBase: true,
      oneReviewer: true,
      minApprovals: 1,
      mergeStrategy: "merge_commit",
    });
  });

  it("lets the narrowest scope win", () => {
    const overrides = [
      override({ key: "min_approvals", scope: "global", scopeId: null, value: 3 }),
      override({ key: "min_approvals", scope: "connection", scopeId: 1, value: 2 }),
      override({ key: "min_approvals", scope: "repository", scopeId: 10, value: 4 }),
    ];

    expect(resolvePolicies(overrides, TARGET).minApprovals).toBe(4);
    expect(resolvePolicies(overrides, { connectionId: 1, repositoryId: 11 }).minApprovals).toBe(2);
    expect(resolvePolicies(overrides, { connectionId: 2, repositoryId: 20 }).minApprovals).toBe(3);
  });

  it("ignores a stored value the catalog does not accept", () => {
    const overrides = [override({ key: "merge_strategy", scope: "global", scopeId: null, value: "rebase" })];

    expect(resolvePolicies(overrides, TARGET).mergeStrategy).toBe("merge_commit");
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
    repositoryId = createRepository(db, { connectionId, name: "app", baseBranch: "main" }, NOW);
    otherRepositoryId = createRepository(db, { connectionId, name: "api", baseBranch: "main" }, NOW);
  });

  function stackedPullRequest(repository: number): void {
    db.prepare(
      `INSERT INTO pull_request (repository_id, number, title, author_ref, author_name, source_branch,
                                 target_branch, head, url, draft, state, created_at, seen_at)
       VALUES (?, 1, 'Title', 'account:author', 'Author', 'feature', 'qa', 'aaaa1111', 'http://x', 0,
               'open', ?, ?)`,
    ).run(repository, NOW, NOW);
  }

  it("keeps one value per policy and scope, and forgets it when cleared", () => {
    setPolicy(db, "min_approvals", "repository", repositoryId, 2, NOW);
    setPolicy(db, "min_approvals", "repository", repositoryId, 3, NOW);

    expect(listPolicyOverrides(db).map((item) => item.value)).toEqual([3]);

    setPolicy(db, "min_approvals", "repository", repositoryId, null, NOW);
    expect(listPolicyOverrides(db)).toEqual([]);
  });

  it("moves a pull request between tabs as soon as a filter changes", () => {
    stackedPullRequest(repositoryId);
    stackedPullRequest(otherRepositoryId);
    expect(listQueue(db).map((item) => item.classification.state)).toEqual(["stacked", "stacked"]);

    setPolicy(db, "target_is_base", "repository", repositoryId, false, NOW);
    const states = new Map(listQueue(db).map((item) => [item.repositoryId, item.classification.state]));

    expect(states.get(repositoryId)).toBe("awaiting_review");
    expect(states.get(otherRepositoryId)).toBe("stacked");
  });

  it("holds the merge button until the team's approvals are in", () => {
    stackedPullRequest(repositoryId);
    setPolicy(db, "target_is_base", "global", null, false, NOW);
    setPolicy(db, "min_approvals", "connection", connectionId, 2, NOW);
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
    expect(item!.actions.merge).toEqual({ allowed: false, reason: "it needs 2 approvals and has 1" });
  });

  it("gives a pull request only the instructions of its own scopes, broadest first", () => {
    createInstruction(db, "repository", repositoryId, "repository text", NOW);
    createInstruction(db, "global", null, "global text", NOW);
    createInstruction(db, "repository", otherRepositoryId, "other repository text", NOW);
    const off = createInstruction(db, "connection", connectionId, "switched off", NOW);
    updateInstruction(db, off, { enabled: false }, NOW);

    expect(instructionsFor(db, { connectionId, repositoryId })).toEqual(["global text", "repository text"]);
  });

  it("edits and deletes an instruction, and says when it does not exist", () => {
    const id = createInstruction(db, "global", null, "first", NOW);

    expect(updateInstruction(db, id, { body: "second" }, NOW)).toBe(true);
    expect(listInstructions(db)[0]).toMatchObject({ body: "second", enabled: true });
    expect(deleteInstruction(db, id)).toBe(true);
    expect(deleteInstruction(db, id)).toBe(false);
    expect(updateInstruction(db, id, { enabled: false }, NOW)).toBe(false);
  });

  it("takes a repository's rules with it when the repository is deleted", () => {
    setPolicy(db, "min_approvals", "repository", repositoryId, 2, NOW);
    createInstruction(db, "repository", repositoryId, "text", NOW);
    createInstruction(db, "global", null, "stays", NOW);

    deleteRepository(db, repositoryId);

    expect(listPolicyOverrides(db)).toEqual([]);
    expect(listInstructions(db).map((item) => item.body)).toEqual(["stays"]);
  });

  it("takes a connection's rules, and its repositories' rules, with it", () => {
    setPolicy(db, "min_approvals", "connection", connectionId, 2, NOW);
    createInstruction(db, "repository", otherRepositoryId, "text", NOW);

    deleteConnection(db, connectionId);

    expect(listPolicyOverrides(db)).toEqual([]);
    expect(listInstructions(db)).toEqual([]);
  });

  it("knows which scopes exist", () => {
    expect(scopeExists(db, "global", null)).toBe(true);
    expect(scopeExists(db, "global", 1)).toBe(false);
    expect(scopeExists(db, "connection", connectionId)).toBe(true);
    expect(scopeExists(db, "repository", 999)).toBe(false);
    expect(scopeExists(db, "repository", null)).toBe(false);
  });
});
