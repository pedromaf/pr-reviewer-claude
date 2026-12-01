import type { Database } from "../db/database.ts";
import {
  RULE_SCOPES,
  appliesTo,
  policySpec,
  type PolicyKey,
  type PolicyOverride,
  type PolicyValue,
  type RuleScope,
  type ScopeTarget,
} from "./catalog.ts";

export type Instruction = {
  id: number;
  scope: RuleScope;
  scopeId: number | null;
  body: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
};

export function listPolicyOverrides(db: Database): PolicyOverride[] {
  const rows = db
    .prepare(
      `SELECT id, key, scope, scope_id, params FROM rule
       WHERE type IN ('filter', 'gate') AND enabled = 1
       ORDER BY id`,
    )
    .all() as { id: number; key: string; scope: RuleScope; scope_id: number | null; params: string | null }[];

  const overrides: PolicyOverride[] = [];
  for (const row of rows) {
    const spec = policySpec(row.key);
    const value = readValue(row.params);
    if (spec === null || value === undefined) continue;
    overrides.push({ id: row.id, key: spec.key, scope: row.scope, scopeId: row.scope_id, value });
  }
  return overrides;
}

export function setPolicy(
  db: Database,
  key: PolicyKey,
  scope: RuleScope,
  scopeId: number | null,
  value: PolicyValue | null,
  now: string,
): void {
  const spec = policySpec(key);
  if (spec === null) throw new Error(`Unknown policy ${key}`);

  db.exec("BEGIN");
  try {
    db.prepare(
      `DELETE FROM rule WHERE type IN ('filter', 'gate') AND key = ? AND scope = ? AND scope_id IS ?`,
    ).run(key, scope, scopeId);

    if (value !== null) {
      db.prepare(
        `INSERT INTO rule (type, scope, scope_id, key, params, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
      ).run(spec.type, scope, scopeId, key, JSON.stringify({ value }), now, now);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function listInstructions(db: Database): Instruction[] {
  const rows = db
    .prepare(
      `SELECT id, scope, scope_id, body, enabled, created_at, updated_at FROM rule
       WHERE type = 'conduct'
       ORDER BY CASE scope WHEN 'global' THEN 0 WHEN 'connection' THEN 1 ELSE 2 END, id`,
    )
    .all() as {
    id: number;
    scope: RuleScope;
    scope_id: number | null;
    body: string;
    enabled: number;
    created_at: string;
    updated_at: string;
  }[];

  return rows.map((row) => ({
    id: row.id,
    scope: row.scope,
    scopeId: row.scope_id,
    body: row.body,
    enabled: row.enabled === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}

export function createInstruction(
  db: Database,
  scope: RuleScope,
  scopeId: number | null,
  body: string,
  now: string,
): number {
  db.prepare(
    `INSERT INTO rule (type, scope, scope_id, body, enabled, created_at, updated_at)
     VALUES ('conduct', ?, ?, ?, 1, ?, ?)`,
  ).run(scope, scopeId, body, now, now);

  return Number((db.prepare("SELECT last_insert_rowid() AS id").get() as { id: number }).id);
}

export function updateInstruction(
  db: Database,
  id: number,
  changes: { body?: string; enabled?: boolean },
  now: string,
): boolean {
  const current = listInstructions(db).find((item) => item.id === id);
  if (current === undefined) return false;

  db.prepare("UPDATE rule SET body = ?, enabled = ?, updated_at = ? WHERE id = ? AND type = 'conduct'").run(
    changes.body ?? current.body,
    (changes.enabled ?? current.enabled) ? 1 : 0,
    now,
    id,
  );
  return true;
}

export function deleteInstruction(db: Database, id: number): boolean {
  const result = db.prepare("DELETE FROM rule WHERE id = ? AND type = 'conduct'").run(id);
  return Number(result.changes) > 0;
}

export function instructionsFor(db: Database, target: ScopeTarget): string[] {
  return listInstructions(db)
    .filter((item) => item.enabled && appliesTo(item.scope, item.scopeId, target))
    .map((item) => item.body);
}

export function scopeExists(db: Database, scope: RuleScope, scopeId: number | null): boolean {
  if (!RULE_SCOPES.includes(scope)) return false;
  if (scope === "global") return scopeId === null;
  if (scopeId === null || !Number.isInteger(scopeId)) return false;

  const table = scope === "connection" ? "connection" : "repository";
  return db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(scopeId) !== undefined;
}

function readValue(params: string | null): PolicyValue | undefined {
  if (params === null) return undefined;
  try {
    const parsed = JSON.parse(params) as { value?: unknown };
    const value = parsed.value;
    return typeof value === "boolean" || typeof value === "number" || typeof value === "string"
      ? value
      : undefined;
  } catch {
    return undefined;
  }
}
