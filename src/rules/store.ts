import type { Database } from "../db/database.ts";
import { POLICY_CATALOG, policySpec, type PolicyKey, type PolicySetting, type PolicyValue } from "./catalog.ts";

export type Instruction = {
  id: number;
  repositoryId: number;
  body: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
};

export function listPolicySettings(db: Database): PolicySetting[] {
  const rows = db
    .prepare(
      `SELECT id, key, scope_id, params FROM rule
       WHERE type IN ('filter', 'gate') AND scope = 'repository'
       ORDER BY id`,
    )
    .all() as { id: number; key: string; scope_id: number; params: string | null }[];

  const settings: PolicySetting[] = [];
  for (const row of rows) {
    const spec = policySpec(row.key);
    const value = readValue(row.params);
    if (spec === null || value === undefined) continue;
    settings.push({ id: row.id, key: spec.key, repositoryId: row.scope_id, value });
  }
  return settings;
}

export function setPolicy(db: Database, key: PolicyKey, repositoryId: number, value: PolicyValue, now: string): void {
  const spec = policySpec(key);
  if (spec === null) throw new Error(`Unknown policy ${key}`);

  db.exec("BEGIN");
  try {
    db.prepare(
      `DELETE FROM rule WHERE type IN ('filter', 'gate') AND key = ? AND scope = 'repository' AND scope_id = ?`,
    ).run(key, repositoryId);
    db.prepare(
      `INSERT INTO rule (type, scope, scope_id, key, params, enabled, created_at, updated_at)
       VALUES (?, 'repository', ?, ?, ?, 1, ?, ?)`,
    ).run(spec.type, repositoryId, key, JSON.stringify({ value }), now, now);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function ensurePolicies(db: Database, now: string): void {
  const repositories = (db.prepare("SELECT id FROM repository").all() as { id: number }[]).map((row) => row.id);
  const existing = listPolicySettings(db);

  for (const repositoryId of repositories) {
    for (const spec of POLICY_CATALOG) {
      const present = existing.some((setting) => setting.key === spec.key && setting.repositoryId === repositoryId);
      if (!present) setPolicy(db, spec.key, repositoryId, spec.initial, now);
    }
  }
}

export function listInstructions(db: Database): Instruction[] {
  const rows = db
    .prepare(
      `SELECT id, scope_id, body, enabled, created_at, updated_at FROM rule
       WHERE type = 'conduct' AND scope = 'repository'
       ORDER BY id`,
    )
    .all() as {
    id: number;
    scope_id: number;
    body: string;
    enabled: number;
    created_at: string;
    updated_at: string;
  }[];

  return rows.map((row) => ({
    id: row.id,
    repositoryId: row.scope_id,
    body: row.body,
    enabled: row.enabled === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}

export function createInstruction(db: Database, repositoryId: number, body: string, now: string): number {
  db.prepare(
    `INSERT INTO rule (type, scope, scope_id, body, enabled, created_at, updated_at)
     VALUES ('conduct', 'repository', ?, ?, 1, ?, ?)`,
  ).run(repositoryId, body, now, now);

  return Number((db.prepare("SELECT last_insert_rowid() AS id").get() as { id: number }).id);
}

export function copyInstructions(
  db: Database,
  from: number,
  to: number,
  now: string,
): { copied: number; skipped: number } {
  const all = listInstructions(db);
  const present = new Set(all.filter((item) => item.repositoryId === to).map((item) => item.body.trim()));
  const source = all.filter((item) => item.repositoryId === from);
  const copying = source.filter((item) => {
    const body = item.body.trim();
    if (present.has(body)) return false;
    present.add(body);
    return true;
  });

  db.exec("BEGIN");
  try {
    for (const item of copying) {
      db.prepare(
        `INSERT INTO rule (type, scope, scope_id, body, enabled, created_at, updated_at)
         VALUES ('conduct', 'repository', ?, ?, ?, ?, ?)`,
      ).run(to, item.body, item.enabled ? 1 : 0, now, now);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { copied: copying.length, skipped: source.length - copying.length };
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

export function instructionsFor(db: Database, repositoryId: number): string[] {
  return listInstructions(db)
    .filter((item) => item.enabled && item.repositoryId === repositoryId)
    .map((item) => item.body);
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
