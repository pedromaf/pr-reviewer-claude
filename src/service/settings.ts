import type { Database } from "../db/database.ts";
import { getSetting, setSetting } from "../db/store.ts";
import { DEFAULT_INTERVAL_MS } from "./poller.ts";

export const POLL_INTERVAL_KEY = "poll_interval_seconds";
export const POLL_INTERVAL_MIN_SECONDS = 15;
export const POLL_INTERVAL_MAX_SECONDS = 3600;

export type AppSettings = {
  pollIntervalSeconds: number;
};

export function readSettings(db: Database): AppSettings {
  const stored = Number(getSetting(db, POLL_INTERVAL_KEY));
  return {
    pollIntervalSeconds: isPollInterval(stored) ? stored : DEFAULT_INTERVAL_MS / 1000,
  };
}

export function isPollInterval(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= POLL_INTERVAL_MIN_SECONDS &&
    value <= POLL_INTERVAL_MAX_SECONDS
  );
}

export function writePollInterval(db: Database, seconds: number, now: string): void {
  setSetting(db, POLL_INTERVAL_KEY, String(seconds), now);
}
