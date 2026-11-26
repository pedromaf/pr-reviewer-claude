import { describe, expect, it, vi } from "vitest";

import { openDatabase } from "../src/db/database.ts";
import { Poller } from "../src/service/poller.ts";
import type { RefreshOutcome } from "../src/service/refresh.ts";

const OUTCOME: RefreshOutcome = {
  repository: "app",
  repositoryId: 1,
  sync: null,
  checked: 0,
  error: null,
};

function build(refresh: () => Promise<RefreshOutcome[]>): Poller {
  return new Poller(openDatabase(":memory:"), { dataDir: "C:/tmp", refresh, intervalMs: 50 });
}

describe("Poller", () => {
  it("does not start a second run while one is still going", async () => {
    let started = 0;
    let release: (() => void) | null = null;
    const poller = build(async () => {
      started++;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return [OUTCOME];
    });

    const first = poller.refreshNow();
    const second = poller.refreshNow();

    expect(started).toBe(1);
    expect(poller.status.busy).toBe(true);
    release!();
    await Promise.all([first, second]);
    expect(started).toBe(1);
  });

  it("keeps running after a failure, and reports it", async () => {
    const poller = build(async () => {
      throw new Error("provider is down");
    });

    await poller.refreshNow();

    expect(poller.status.lastError).toBe("provider is down");
    expect(poller.status.lastRunAt).not.toBeNull();
    expect(poller.status.busy).toBe(false);
  });

  it("clears an earlier failure once a run succeeds", async () => {
    let fail = true;
    const poller = build(async () => {
      if (fail) throw new Error("down");
      return [OUTCOME];
    });

    await poller.refreshNow();
    fail = false;
    await poller.refreshNow();

    expect(poller.status.lastError).toBeNull();
    expect(poller.status.lastOutcomes).toEqual([OUTCOME]);
  });

  it("tells listeners when a run finishes, and stops telling them once they leave", async () => {
    const listener = vi.fn();
    const poller = build(async () => [OUTCOME]);

    const unsubscribe = poller.onChange(listener);
    await poller.refreshNow();
    expect(listener).toHaveBeenCalledOnce();

    unsubscribe();
    await poller.refreshNow();
    expect(listener).toHaveBeenCalledOnce();
  });

  it("starts and stops without leaving a timer behind", () => {
    const poller = build(async () => [OUTCOME]);

    expect(poller.status.running).toBe(false);
    poller.start();
    expect(poller.status.running).toBe(true);
    poller.start();
    poller.stop();
    expect(poller.status.running).toBe(false);
  });
});
