import { DatabaseSync } from "node:sqlite";

import { migrations } from "./migrations.ts";

export type Database = DatabaseSync;

export function openDatabase(path: string): Database {
  const db = new DatabaseSync(path);

  db.exec("PRAGMA foreign_keys = ON");
  if (path !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL");
  }

  migrate(db);
  return db;
}

export function migrate(db: Database): number {
  const applied = currentVersion(db);

  if (applied > migrations.length) {
    throw new Error(
      `Database is at version ${applied} but this build only knows ${migrations.length}. ` +
        "It was written by a newer version of the application.",
    );
  }

  for (let index = applied; index < migrations.length; index++) {
    const migration = migrations[index]!;
    db.exec("BEGIN");
    try {
      db.exec(migration.sql);
      db.exec(`PRAGMA user_version = ${index + 1}`);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw new Error(`Migration ${migration.name} failed: ${(error as Error).message}`, { cause: error });
    }
  }

  return migrations.length;
}

export function currentVersion(db: Database): number {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number } | undefined;
  return row?.user_version ?? 0;
}
