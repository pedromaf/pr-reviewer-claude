import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { cleanEnvironment } from "../../src/agent/binary.ts";
import { runAgent, type RunOptions } from "../../src/agent/runner.ts";
import type { AgentEvent } from "../../src/agent/stream.ts";

const FAKE = fileURLToPath(new URL("../fixtures/fake-claude.mjs", import.meta.url));

function run(scenario: string, overrides: Partial<RunOptions> = {}): { outcome: ReturnType<typeof runAgent>; events: AgentEvent[] } {
  const events: AgentEvent[] = [];
  const outcome = runAgent({
    command: process.execPath,
    args: [FAKE, "-p", "--whatever"],
    cwd: process.cwd(),
    env: { ...cleanEnvironment(process.env), FAKE_CLAUDE_SCENARIO: scenario },
    prompt: "review this",
    timeoutMs: 20_000,
    onEvent: (event) => events.push(event),
    ...overrides,
  });
  return { outcome, events };
}

describe("runAgent", () => {
  it("streams what the agent does and ends on its structured result", async () => {
    const { outcome, events } = run("ok");

    const done = await outcome;

    expect(done.status).toBe("done");
    expect(done.result?.structured).toEqual({ echo: "review this", args: 2 });
    expect(events.map((event) => event.kind)).toEqual(["init", "text", "tool", "tool_result", "result"]);
    expect(events[2]).toMatchObject({ kind: "tool", name: "Read", target: "src/app.ts" });
  });

  it.each([
    ["shell", /tools it must not have: Bash/],
    ["mcp", /MCP servers: tracker/],
    ["api-key", /API key/],
  ])("refuses a session that came up with %s, before it does anything", async (scenario, message) => {
    const started = Date.now();

    const done = await run(scenario).outcome;

    expect(done.status).toBe("refused");
    expect(done.error).toMatch(message);
    expect(Date.now() - started).toBeLessThan(4_000);
  });

  it("reports an error result as a failure, with the agent's own words", async () => {
    const done = await run("error").outcome;

    expect(done).toMatchObject({ status: "failed", error: "Reached the turn limit" });
  });

  it("explains a run that ended without a result, from its last stderr line", async () => {
    const done = await run("silent").outcome;

    expect(done.status).toBe("failed");
    expect(done.error).toContain("Not logged in");
  });

  it("stops when asked", async () => {
    const controller = new AbortController();
    const { outcome } = run("hang", { signal: controller.signal });
    setTimeout(() => controller.abort(), 300);

    expect(await outcome).toMatchObject({ status: "stopped", error: null });
  });

  it("gives up after its time limit", async () => {
    expect((await run("hang", { timeoutMs: 400 }).outcome).status).toBe("timed_out");
  });

  it("never hands the child an API key", async () => {
    const env = cleanEnvironment({ ...process.env, ANTHROPIC_API_KEY: "should-not-pass" });

    const done = await run("env", { env: { ...env, FAKE_CLAUDE_SCENARIO: "env" } }).outcome;

    expect(done.result?.structured).toEqual({ apiKey: null });
  });
});
