import type { Database } from "../db/database.ts";
import { getSetting, setSetting } from "../db/store.ts";
import type { LimitsEvent, ModelUsage } from "../agent/stream.ts";

export const USAGE_WINDOWS_KEY = "usage_windows";

const HOUR_MS = 60 * 60 * 1000;
const WINDOW_MS = { five_hour: 5 * HOUR_MS, seven_day: 7 * 24 * HOUR_MS } as const;
const KEEP_MS = 8 * 24 * HOUR_MS;

export type UsageAgent = "reviewer" | "author";
export type WindowKind = keyof typeof WINDOW_MS;

export type UsageSource = {
  agent: UsageAgent;
  runId: number;
  repository: string;
  number: number;
  pass: string;
};

export type Tokens = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  totalTokens: number;
  costUsd: number;
};

export type UsageWindow = {
  kind: WindowKind;
  start: string;
  resetsAt: string | null;
  totals: Tokens & { runs: number };
  byModel: (Tokens & { model: string })[];
  byAgent: (Tokens & { agent: UsageAgent; runs: number })[];
  byPullRequest: (Tokens & { agent: UsageAgent; repository: string; number: number; lastAt: string })[];
};

type Windows = Partial<Record<WindowKind, string>>;

export function recordUsage(db: Database, source: UsageSource, models: readonly ModelUsage[], at: string): void {
  const insert = db.prepare(
    `INSERT INTO usage_record (at, agent, run_id, repository, number, pass, model,
                               input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens, cost_usd)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const model of models) {
    insert.run(
      at,
      source.agent,
      source.runId,
      source.repository,
      source.number,
      source.pass,
      model.model,
      model.inputTokens,
      model.outputTokens,
      model.cacheReadTokens,
      model.cacheCreationTokens,
      model.costUsd,
    );
  }
  const oldest = new Date(Date.parse(at) - KEEP_MS).toISOString();
  db.prepare("DELETE FROM usage_record WHERE at < ?").run(oldest);
}

export function recordWindows(db: Database, event: LimitsEvent, now: string): void {
  const windows = readWindows(db);
  if (event.fiveHourResetsAt !== null) windows.five_hour = event.fiveHourResetsAt;
  if (event.sevenDayResetsAt !== null) windows.seven_day = event.sevenDayResetsAt;
  setSetting(db, USAGE_WINDOWS_KEY, JSON.stringify(windows), now);
}

export function usageSummary(db: Database, now: number): UsageWindow[] {
  const windows = readWindows(db);
  return (Object.keys(WINDOW_MS) as WindowKind[]).map((kind) => {
    const known = windows[kind];
    const resetsAt = known !== undefined && Date.parse(known) > now ? known : null;
    const start = new Date((resetsAt === null ? now : Date.parse(resetsAt)) - WINDOW_MS[kind]).toISOString();
    return summarize(db, kind, start, resetsAt);
  });
}

function summarize(db: Database, kind: WindowKind, start: string, resetsAt: string | null): UsageWindow {
  const sums = `SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens,
                SUM(cache_read_tokens) AS cache_read_tokens, SUM(cache_creation_tokens) AS cache_creation_tokens,
                SUM(cost_usd) AS cost_usd`;
  const totals = db
    .prepare(`SELECT ${sums}, COUNT(DISTINCT agent || ':' || run_id) AS runs FROM usage_record WHERE at >= ?`)
    .get(start) as RawSums & { runs: number };
  const byModel = db
    .prepare(`SELECT model, ${sums} FROM usage_record WHERE at >= ? GROUP BY model ORDER BY SUM(cost_usd) DESC`)
    .all(start) as (RawSums & { model: string })[];
  const byAgent = db
    .prepare(
      `SELECT agent, ${sums}, COUNT(DISTINCT run_id) AS runs FROM usage_record WHERE at >= ? GROUP BY agent ORDER BY agent DESC`,
    )
    .all(start) as (RawSums & { agent: UsageAgent; runs: number })[];
  const byPullRequest = db
    .prepare(
      `SELECT agent, repository, number, MAX(at) AS last_at, ${sums}
       FROM usage_record WHERE at >= ?
       GROUP BY agent, repository, number ORDER BY MAX(at) DESC`,
    )
    .all(start) as (RawSums & { agent: UsageAgent; repository: string; number: number; last_at: string })[];

  return {
    kind,
    start,
    resetsAt,
    totals: { ...tokens(totals), runs: totals.runs },
    byModel: byModel.map((row) => ({ model: row.model, ...tokens(row) })),
    byAgent: byAgent.map((row) => ({ agent: row.agent, runs: row.runs, ...tokens(row) })),
    byPullRequest: byPullRequest.map((row) => ({
      agent: row.agent,
      repository: row.repository,
      number: row.number,
      lastAt: row.last_at,
      ...tokens(row),
    })),
  };
}

type RawSums = {
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read_tokens: number | null;
  cache_creation_tokens: number | null;
  cost_usd: number | null;
};

function tokens(row: RawSums): Tokens {
  const inputTokens = row.input_tokens ?? 0;
  const outputTokens = row.output_tokens ?? 0;
  const cacheReadTokens = row.cache_read_tokens ?? 0;
  const cacheCreationTokens = row.cache_creation_tokens ?? 0;
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheCreationTokens,
    totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheCreationTokens,
    costUsd: row.cost_usd ?? 0,
  };
}

function readWindows(db: Database): Windows {
  const raw = getSetting(db, USAGE_WINDOWS_KEY);
  if (raw === null) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const windows: Windows = {};
    for (const kind of Object.keys(WINDOW_MS) as WindowKind[]) {
      if (typeof parsed[kind] === "string") windows[kind] = parsed[kind];
    }
    return windows;
  } catch {
    return {};
  }
}
