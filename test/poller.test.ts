import { describe, expect, it, vi } from "vitest";

import { openDatabase } from "../src/db/database.ts";
import { Poller } from "../src/service/poller.ts";
import type { RefreshOutcome, refreshAll } from "../src/service/refresh.ts";

const OUTCOME: RefreshOutcome = {
  repository: "app",
  repositoryId: 1,
  sync: null,
  checked: 0,
  error: null,
};

function build(refresh: typeof refreshAll, focus: number | null = 1): Poller {
  const poller = new Poller(openDatabase(":memory:"), { dataDir: "C:/tmp", refresh, intervalMs: 50 });
  poller.setFocus(focus);
  return poller;
}

describe("Poller", () => {
  it("never runs two at once, but gives a late caller a run that starts after it asked", async () => {
    let started = 0;
    const releases: (() => void)[] = [];
    const poller = build(async () => {
      started++;
      await new Promise<void>((resolve) => releases.push(resolve));
      return [OUTCOME];
    });

    const first = poller.refreshNow();
    const second = poller.refreshNow();
    const third = poller.refreshNow();

    expect(started).toBe(1);
    expect(second).toBe(third);

    releases.shift()!();
    await first;
    await vi.waitFor(() => expect(started).toBe(2));

    releases.shift()!();
    await Promise.all([second, third]);
    expect(started).toBe(2);
  });

  it("lets the timer skip a beat instead of queueing behind a run in progress", async () => {
    vi.useFakeTimers();
    try {
      let started = 0;
      let release: (() => void) | null = null;
      const poller = build(async () => {
        started++;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return [OUTCOME];
      });

      poller.start();
      await vi.advanceTimersByTimeAsync(50);
      expect(started).toBe(1);
      await vi.advanceTimersByTimeAsync(200);
      expect(started).toBe(1);

      release!();
      poller.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("changes its interval while running", () => {
    const poller = build(async () => [OUTCOME]);

    poller.start();
    poller.changeInterval(1_000);

    expect(poller.status).toMatchObject({ running: true, intervalMs: 1_000 });
    poller.stop();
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

  it("tells listeners when a run starts and when it finishes, and stops once they leave", async () => {
    const listener = vi.fn();
    const poller = build(async () => [OUTCOME]);

    const unsubscribe = poller.onChange(listener);
    await poller.refreshNow();
    expect(listener.mock.calls.map(([status]) => status.busy)).toEqual([true, false]);

    unsubscribe();
    await poller.refreshNow();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("stays busy between a run and the follow-up queued behind it", async () => {
    const seen: boolean[] = [];
    const poller = build(async () => [OUTCOME]);
    poller.onChange((status) => seen.push(status.busy));

    const first = poller.refreshNow();
    const second = poller.refreshNow();
    await Promise.all([first, second]);

    expect(seen).toEqual([true, true, true, false]);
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

  it("refreshes only the repository in focus", async () => {
    const asked: (number[] | undefined)[] = [];
    const poller = build(async (_db, options) => {
      asked.push(options.repositoryIds);
      return [OUTCOME];
    }, 7);

    await poller.refreshNow();

    expect(asked).toEqual([[7]]);
  });

  it("does nothing without a repository in focus, not even on the timer", async () => {
    vi.useFakeTimers();
    try {
      const refresh = vi.fn(async () => [OUTCOME]);
      const poller = build(refresh, null);

      poller.start();
      await vi.advanceTimersByTimeAsync(200);
      expect(await poller.refreshNow()).toEqual([]);

      expect(refresh).not.toHaveBeenCalled();
      poller.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("knows a repository is stale until it was refreshed within the interval", async () => {
    let clock = 1_000_000;
    const poller = new Poller(openDatabase(":memory:"), {
      dataDir: "C:/tmp",
      refresh: async () => [OUTCOME],
      intervalMs: 60_000,
      now: () => clock,
    });
    poller.setFocus(3);

    expect(poller.isStale(3)).toBe(true);
    await poller.refreshNow();
    expect(poller.isStale(3)).toBe(false);
    expect(poller.isStale(4)).toBe(true);

    clock += 60_000;
    expect(poller.isStale(3)).toBe(true);
  });

  it("reports when the repository in focus was last refreshed, not some other one", async () => {
    const poller = build(async () => [OUTCOME], 1);
    await poller.refreshNow();
    expect(poller.status.lastRunAt).not.toBeNull();

    poller.setFocus(2);
    expect(poller.status.lastRunAt).toBeNull();
  });

  it("surfaces the error of a repository that failed to refresh", async () => {
    const poller = build(async () => [{ ...OUTCOME, error: "token rejected" }]);

    await poller.refreshNow();

    expect(poller.status.lastError).toBe("token rejected");
  });

  it("forgets a repository that was switched off or deleted", async () => {
    const poller = build(async () => [OUTCOME], 5);
    await poller.refreshNow();

    poller.forget(5);

    expect(poller.focus).toBeNull();
    expect(poller.isStale(5)).toBe(true);
  });
});
