import { mkdirSync } from "node:fs";
import { join } from "node:path";

import type { Database } from "../db/database.ts";
import { getSetting, setSetting } from "../db/store.ts";
import { cleanEnvironment, resolveBinary } from "../agent/binary.ts";
import { runCommand, type CommandResult } from "../agent/cli.ts";
import { readAgentSettings } from "../agent/settings.ts";
import { recordWindows } from "./usage.ts";

export const ACCOUNT_USAGE_KEY = "account_usage";
export const USAGE_ARGUMENTS = [
  "-p",
  "/usage",
  "--model",
  "haiku",
  "--output-format",
  "stream-json",
  "--verbose",
  "--no-session-persistence",
  "--strict-mcp-config",
  "--safe-mode",
  "--tools",
  "",
] as const;

const FRESH_MS = 60_000;
const TIMEOUT_MS = 30_000;
const MINUTE_MS = 60_000;

export type AccountLimit = { kind: string; group: string; percent: number; resetsAt: string | null };

export type AccountUsage = { checkedAt: string; limits: AccountLimit[]; error: string | null };

export type AccountUsageDependencies = {
  run?: (command: string, args: readonly string[], cwd: string) => Promise<CommandResult>;
  binary?: () => string | null;
  now?: () => number;
};

export function parseUsageReport(stdout: string): AccountLimit[] {
  let limits: AccountLimit[] | null = null;
  for (const line of stdout.split(/\r?\n/)) {
    if (line.trim() === "") continue;
    let raw: Record<string, unknown>;
    try {
      raw = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (raw["type"] === "result" && raw["local_command"] !== "usage") {
      throw new Error("Claude Code answered /usage with the model instead of the local command.");
    }
    const report = raw["usage_report"] as Record<string, unknown> | undefined;
    const rateLimits = report?.["rate_limits"] as Record<string, unknown> | undefined;
    if (!Array.isArray(rateLimits?.["limits"])) continue;
    limits = (rateLimits["limits"] as unknown[]).flatMap((entry) => {
      const limit = entry as Record<string, unknown> | null;
      if (limit === null || typeof limit["kind"] !== "string" || typeof limit["percent"] !== "number") return [];
      const resets = typeof limit["resets_at"] === "string" ? Date.parse(limit["resets_at"]) : Number.NaN;
      return [
        {
          kind: limit["kind"],
          group: typeof limit["group"] === "string" ? limit["group"] : limit["kind"],
          percent: limit["percent"],
          resetsAt: Number.isNaN(resets) ? null : new Date(Math.round(resets / MINUTE_MS) * MINUTE_MS).toISOString(),
        },
      ];
    });
  }
  if (limits === null) throw new Error("Claude Code did not report usage limits.");
  return limits;
}

export class AccountUsageReader {
  readonly #db: Database;
  readonly #directory: string;
  readonly #run: NonNullable<AccountUsageDependencies["run"]>;
  readonly #binary: NonNullable<AccountUsageDependencies["binary"]>;
  readonly #now: () => number;
  #inFlight: Promise<AccountUsage | null> | null = null;

  constructor(db: Database, dataDir: string, dependencies: AccountUsageDependencies = {}) {
    this.#db = db;
    this.#directory = join(dataDir, "usage-check");
    this.#run =
      dependencies.run ??
      ((command, args, cwd) => runCommand(command, args, { env: cleanEnvironment(process.env), cwd, timeoutMs: TIMEOUT_MS }));
    this.#binary =
      dependencies.binary ??
      (() => {
        const configured = readAgentSettings(db).binary;
        return resolveBinary({ configured: configured === "" ? null : configured })?.path ?? null;
      });
    this.#now = dependencies.now ?? Date.now;
  }

  stored(): AccountUsage | null {
    const raw = getSetting(this.#db, ACCOUNT_USAGE_KEY);
    if (raw === null) return null;
    try {
      return JSON.parse(raw) as AccountUsage;
    } catch {
      return null;
    }
  }

  async current(fresh = false): Promise<AccountUsage | null> {
    const stored = this.stored();
    if (!fresh && stored !== null && this.#now() - Date.parse(stored.checkedAt) < FRESH_MS) return stored;
    this.#inFlight ??= this.#refresh().finally(() => {
      this.#inFlight = null;
    });
    return this.#inFlight;
  }

  async #refresh(): Promise<AccountUsage | null> {
    const checkedAt = new Date(this.#now()).toISOString();
    const previous = this.stored();
    let snapshot: AccountUsage;
    try {
      const binary = this.#binary();
      if (binary === null) throw new Error("Claude Code was not found.");
      mkdirSync(this.#directory, { recursive: true });
      const result = await this.#run(binary, USAGE_ARGUMENTS, this.#directory);
      if (result.timedOut) throw new Error("Claude Code took too long to answer /usage.");
      const limits = parseUsageReport(result.stdout);
      snapshot = { checkedAt, limits, error: null };
      recordWindows(
        this.#db,
        {
          kind: "limits",
          fiveHourResetsAt: limits.find((limit) => limit.group === "session")?.resetsAt ?? null,
          sevenDayResetsAt: limits.find((limit) => limit.kind === "weekly_all")?.resetsAt ?? null,
        },
        checkedAt,
      );
    } catch (error) {
      snapshot = { checkedAt, limits: previous?.limits ?? [], error: error instanceof Error ? error.message : String(error) };
    }
    setSetting(this.#db, ACCOUNT_USAGE_KEY, JSON.stringify(snapshot), checkedAt);
    return snapshot;
  }
}
