import { tmpdir } from "node:os";

import { describe, expect, it } from "vitest";

import { openDatabase } from "../src/db/database.ts";
import { AccountUsageReader, USAGE_ARGUMENTS, parseUsageReport } from "../src/service/accountUsage.ts";
import { usageSummary } from "../src/service/usage.ts";

const REPORT = [
  JSON.stringify({ type: "system", subtype: "init", tools: [] }),
  JSON.stringify({
    type: "assistant",
    usage_report: {
      rate_limits: {
        limits: [
          { kind: "session", group: "session", percent: 45, resets_at: "2026-12-04T22:19:59.838123+00:00" },
          { kind: "weekly_all", group: "weekly", percent: 73, resets_at: "2026-12-06T16:59:59.838147+00:00" },
          { kind: "weekly_opus", group: "weekly", percent: 12, resets_at: null },
        ],
      },
    },
  }),
  JSON.stringify({ type: "result", local_command: "usage", total_cost_usd: 0 }),
].join("\n");

const ok = (stdout: string) => async () => ({ code: 0, stdout, stderr: "", timedOut: false });

describe("parseUsageReport", () => {
  it("reads every limit with its reset rounded to the minute", () => {
    expect(parseUsageReport(REPORT)).toEqual([
      { kind: "session", group: "session", percent: 45, resetsAt: "2026-12-04T22:20:00.000Z" },
      { kind: "weekly_all", group: "weekly", percent: 73, resetsAt: "2026-12-06T17:00:00.000Z" },
      { kind: "weekly_opus", group: "weekly", percent: 12, resetsAt: null },
    ]);
  });

  it("refuses an answer that came from the model instead of the local command", () => {
    expect(() => parseUsageReport(JSON.stringify({ type: "result", result: "Hi" }))).toThrow(/instead of the local command/);
  });

  it("refuses an answer without limits", () => {
    expect(() => parseUsageReport(JSON.stringify({ type: "result", local_command: "usage" }))).toThrow(/did not report/);
  });
});

describe("AccountUsageReader", () => {
  it("asks Claude Code for /usage only, never through the model, and aligns the app's windows", async () => {
    const db = openDatabase(":memory:");
    const calls: string[][] = [];
    const reader = new AccountUsageReader(db, tmpdir(), {
      binary: () => "claude",
      now: () => Date.parse("2026-12-04T18:30:00.000Z"),
      run: async (command, args) => {
        calls.push([command, ...args]);
        return ok(REPORT)();
      },
    });

    const usage = await reader.current();

    expect(calls).toEqual([["claude", ...USAGE_ARGUMENTS]]);
    expect(USAGE_ARGUMENTS).toContain("/usage");
    expect(usage).toMatchObject({ error: null, limits: [{ kind: "session", percent: 45 }, { kind: "weekly_all" }, { kind: "weekly_opus" }] });
    expect(usageSummary(db, Date.parse("2026-12-04T18:30:00.000Z")).map((window) => [window.start, window.resetsAt])).toEqual([
      ["2026-12-04T17:20:00.000Z", "2026-12-04T22:20:00.000Z"],
      ["2026-11-29T17:00:00.000Z", "2026-12-06T17:00:00.000Z"],
    ]);
  });

  it("reads again only after a minute, and shares one read between callers", async () => {
    const db = openDatabase(":memory:");
    let now = Date.parse("2026-12-04T18:30:00.000Z");
    let runs = 0;
    const reader = new AccountUsageReader(db, tmpdir(), {
      binary: () => "claude",
      now: () => now,
      run: async () => (runs++, ok(REPORT)()),
    });

    await Promise.all([reader.current(), reader.current()]);
    now += 30_000;
    await reader.current();
    expect(runs).toBe(1);

    now += 31_000;
    await reader.current();
    expect(runs).toBe(2);
  });

  it("reads again at once when asked for fresh values", async () => {
    const db = openDatabase(":memory:");
    let runs = 0;
    const reader = new AccountUsageReader(db, tmpdir(), {
      binary: () => "claude",
      now: () => Date.parse("2026-12-04T18:30:00.000Z"),
      run: async () => (runs++, ok(REPORT)()),
    });

    await reader.current();
    await reader.current(true);

    expect(runs).toBe(2);
  });

  it("keeps the last limits and says what failed", async () => {
    const db = openDatabase(":memory:");
    let now = Date.parse("2026-12-04T18:30:00.000Z");
    let fail = false;
    const reader = new AccountUsageReader(db, tmpdir(), {
      binary: () => "claude",
      now: () => now,
      run: async () => (fail ? { code: 1, stdout: "", stderr: "boom", timedOut: false } : ok(REPORT)()),
    });

    await reader.current();
    fail = true;
    now += 61_000;
    const usage = await reader.current();

    expect(usage?.error).toMatch(/did not report/);
    expect(usage?.limits).toHaveLength(3);
  });

  it("says so when Claude Code is not installed", async () => {
    const reader = new AccountUsageReader(openDatabase(":memory:"), tmpdir(), { binary: () => null, run: ok(REPORT) });

    expect(await reader.current()).toMatchObject({ error: "Claude Code was not found.", limits: [] });
  });
});
