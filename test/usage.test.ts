import { beforeEach, describe, expect, it } from "vitest";

import { openDatabase, type Database } from "../src/db/database.ts";
import { parseLine } from "../src/agent/stream.ts";
import { recordUsage, recordWindows, usageSummary } from "../src/service/usage.ts";

const NOW = Date.parse("2026-12-04T18:00:00.000Z");
const at = (minutesAgo: number): string => new Date(NOW - minutesAgo * 60_000).toISOString();
const model = (name: string, costUsd: number) => ({
  model: name,
  inputTokens: 100,
  outputTokens: 10,
  cacheReadTokens: 1000,
  cacheCreationTokens: 50,
  costUsd,
});

describe("reading what Claude Code reports", () => {
  it("takes both window resets from a rate limit event, never the utilization", () => {
    const [event] = parseLine(
      JSON.stringify({
        type: "rate_limit_event",
        rate_limit_info: {
          status: "allowed",
          resetsAt: 1796422800,
          rateLimitType: "five_hour",
          unifiedWindows: {
            five_hour: { utilization: 0.34, resetsAt: 1796422800, status: "allowed" },
            seven_day: { utilization: 0.71, resetsAt: 1796576400, status: "allowed" },
          },
        },
      }),
    );

    expect(event).toEqual({
      kind: "limits",
      fiveHourResetsAt: new Date(1796422800 * 1000).toISOString(),
      sevenDayResetsAt: new Date(1796576400 * 1000).toISOString(),
    });
  });

  it("falls back to the single window an older event names", () => {
    const [event] = parseLine(JSON.stringify({ type: "rate_limit_event", rate_limit_info: { resetsAt: 1796422800, rateLimitType: "five_hour" } }));
    expect(event).toMatchObject({ kind: "limits", sevenDayResetsAt: null });
  });

  it("reads tokens and cost per model from the result", () => {
    const [event] = parseLine(
      JSON.stringify({
        type: "result",
        total_cost_usd: 0.3,
        modelUsage: {
          "claude-opus-5-5": { inputTokens: 5, outputTokens: 7, cacheReadInputTokens: 11, cacheCreationInputTokens: 13, costUSD: 0.25 },
          "claude-haiku-5-5": { inputTokens: 1, outputTokens: 2, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0.05 },
        },
      }),
    );

    expect(event).toMatchObject({
      kind: "result",
      models: [
        { model: "claude-opus-5-5", inputTokens: 5, outputTokens: 7, cacheReadTokens: 11, cacheCreationTokens: 13, costUsd: 0.25 },
        { model: "claude-haiku-5-5", inputTokens: 1, outputTokens: 2, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0.05 },
      ],
    });
  });
});

describe("usage summary", () => {
  let db: Database;

  beforeEach(() => {
    db = openDatabase(":memory:");
  });

  it("starts each window where Claude Code says it resets, and counts only what falls inside", () => {
    recordWindows(db, { kind: "limits", fiveHourResetsAt: at(-60), sevenDayResetsAt: at(-60 * 24) }, at(0));
    recordUsage(db, { agent: "reviewer", runId: 1, repository: "app", number: 7, pass: "review" }, [model("opus", 0.5)], at(30));
    recordUsage(db, { agent: "reviewer", runId: 1, repository: "app", number: 7, pass: "verify" }, [model("opus", 0.25)], at(20));
    recordUsage(db, { agent: "author", runId: 1, repository: "web", number: 3, pass: "address" }, [model("sonnet", 0.1)], at(60 * 5));

    const [session, week] = usageSummary(db, NOW);

    expect(session).toMatchObject({ kind: "five_hour", start: at(60 * 4), resetsAt: at(-60) });
    expect(session!.totals).toEqual({
      inputTokens: 200,
      outputTokens: 20,
      cacheReadTokens: 2000,
      cacheCreationTokens: 100,
      totalTokens: 2320,
      costUsd: 0.75,
      runs: 1,
    });
    expect(session!.byPullRequest).toMatchObject([{ agent: "reviewer", repository: "app", number: 7, lastAt: at(20) }]);

    expect(week!.totals.runs).toBe(2);
    expect(week!.byAgent.map((row) => [row.agent, row.runs])).toEqual([
      ["reviewer", 1],
      ["author", 1],
    ]);
    expect(week!.byModel.map((row) => row.model)).toEqual(["opus", "sonnet"]);
  });

  it("uses a rolling window, and says so, when the reset is unknown or already past", () => {
    recordWindows(db, { kind: "limits", fiveHourResetsAt: at(10), sevenDayResetsAt: null }, at(0));

    const [session, week] = usageSummary(db, NOW);

    expect(session).toMatchObject({ resetsAt: null, start: at(60 * 5) });
    expect(week).toMatchObject({ resetsAt: null, start: at(60 * 24 * 7) });
  });

  it("forgets records older than any window", () => {
    recordUsage(db, { agent: "reviewer", runId: 1, repository: "app", number: 7, pass: "review" }, [model("opus", 1)], at(60 * 24 * 9));
    recordUsage(db, { agent: "reviewer", runId: 2, repository: "app", number: 8, pass: "review" }, [model("opus", 1)], at(0));

    expect(db.prepare("SELECT run_id FROM usage_record").all()).toEqual([{ run_id: 2 }]);
  });
});
