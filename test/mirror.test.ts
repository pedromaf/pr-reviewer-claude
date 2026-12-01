import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { mirrorPath, pruneMirrors } from "../src/git/mirror.ts";

let dataDir: string;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "pr-reviewer-mirrors-"));
});

afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

function fakeMirror(connectionId: number, repository: string): string {
  const path = mirrorPath(dataDir, { connectionId, repository });
  mkdirSync(path, { recursive: true });
  return path;
}

describe("pruneMirrors", () => {
  it("removes clones no repository uses, including a whole connection that is gone", async () => {
    const kept = fakeMirror(2, "app");
    const orphan = fakeMirror(2, "dropped");
    const goneConnection = fakeMirror(1, "app");

    const removed = await pruneMirrors(dataDir, [{ connectionId: 2, repository: "app" }]);

    expect(existsSync(kept)).toBe(true);
    expect(existsSync(orphan)).toBe(false);
    expect(existsSync(join(dataDir, "mirrors", "1"))).toBe(false);
    expect(existsSync(goneConnection)).toBe(false);
    expect(removed).toHaveLength(2);
  });

  it("does nothing when there is no mirrors folder yet", async () => {
    expect(await pruneMirrors(dataDir, [])).toEqual([]);
  });
});
