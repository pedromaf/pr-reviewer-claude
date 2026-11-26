import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { basicAuthEnv, git, runGit } from "../src/git/git.ts";
import { checkMerge } from "../src/git/mergeCheck.ts";
import { ensureMirror, exists, mirrorPath, resolveRef } from "../src/git/mirror.ts";

const IDENTITY = {
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.test",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.test",
};

let root: string;
let origin: string;

async function commit(repo: string, file: string, content: string, message: string): Promise<void> {
  writeFileSync(join(repo, file), content, "utf8");
  await git(["add", file], { cwd: repo, env: IDENTITY });
  await git(["commit", "--quiet", "-m", message], { cwd: repo, env: IDENTITY });
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "pr-reviewer-git-"));
  origin = join(root, "origin");

  await git(["init", "--quiet", "-b", "main", origin], { env: IDENTITY });
  await commit(origin, "shared.txt", "base\n", "base");
  await commit(origin, "other.txt", "only on main\n", "advance main");

  await git(["branch", "clean-branch", "HEAD~1"], { cwd: origin, env: IDENTITY });
  await git(["checkout", "--quiet", "clean-branch"], { cwd: origin, env: IDENTITY });
  await commit(origin, "new.txt", "new file\n", "clean work");

  await git(["checkout", "--quiet", "-b", "conflicting", "main~1"], { cwd: origin, env: IDENTITY });
  await commit(origin, "shared.txt", "theirs\n", "conflicting work");

  await git(["checkout", "--quiet", "main"], { cwd: origin, env: IDENTITY });
  await commit(origin, "shared.txt", "ours\n", "touch the same file on main");
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("checkMerge", () => {
  it("reports a branch that merges cleanly", async () => {
    const outcome = await checkMerge(origin, "main", "clean-branch");

    expect(outcome.conflict).toBe("clean");
    expect(outcome.commitsBehind).toBeGreaterThan(0);
  });

  it("reports a real conflict", async () => {
    const outcome = await checkMerge(origin, "main", "conflicting");

    expect(outcome.conflict).toBe("conflict");
  });

  it("does not call a missing ref a conflict", async () => {
    const outcome = await checkMerge(origin, "main", "no-such-branch");

    expect(outcome.conflict).toBe("unknown");
    expect(outcome.commitsBehind).toBeNull();
  });

  it("counts how far behind the base a branch is", async () => {
    const outcome = await checkMerge(origin, "main", "clean-branch");
    const expected = (await git(["rev-list", "--count", "clean-branch..main"], { cwd: origin })).trim();

    expect(String(outcome.commitsBehind)).toBe(expected);
  });

  it("reports nothing behind when the branch already has the base", async () => {
    const outcome = await checkMerge(origin, "main", "main");

    expect(outcome.conflict).toBe("clean");
    expect(outcome.commitsBehind).toBe(0);
  });
});

describe("mirrors", () => {
  it("clones, then fetches on the second call", async () => {
    const dataDir = join(root, "data");
    const ref = { connectionId: 1, repository: "app" };

    const path = await ensureMirror(dataDir, ref, origin, { env: IDENTITY });

    expect(path).toBe(mirrorPath(dataDir, ref));
    expect(exists(path)).toBe(true);
    expect(await resolveRef(path, "main")).toMatch(/^[0-9a-f]{40}$/);

    await commit(origin, "later.txt", "added after cloning\n", "later work");
    await ensureMirror(dataDir, ref, origin, { env: IDENTITY });

    const mirrored = await resolveRef(path, "main");
    const upstream = (await git(["rev-parse", "main"], { cwd: origin })).trim();
    expect(mirrored).toBe(upstream);
  });

  it("has no working tree, and still answers merge checks", async () => {
    const dataDir = join(root, "data2");
    const path = await ensureMirror(dataDir, { connectionId: 1, repository: "app" }, origin, {
      env: IDENTITY,
    });

    const status = await runGit(["status"], { cwd: path });
    expect(status.code).not.toBe(0);

    expect((await checkMerge(path, "main", "conflicting")).conflict).toBe("conflict");
    expect((await checkMerge(path, "main", "clean-branch")).conflict).toBe("clean");
  });

  it("returns null for a ref that is not there", async () => {
    const dataDir = join(root, "data3");
    const path = await ensureMirror(dataDir, { connectionId: 2, repository: "app" }, origin, {
      env: IDENTITY,
    });

    expect(await resolveRef(path, "ghost")).toBeNull();
  });
});

describe("basicAuthEnv", () => {
  it("passes the credential through the environment, never as an argument", () => {
    const env = basicAuthEnv("someone@example.test", "secret-token");

    expect(env["GIT_CONFIG_KEY_0"]).toBe("http.extraHeader");
    expect(env["GIT_CONFIG_VALUE_0"]).toContain("Authorization: Basic ");
    expect(Buffer.from(env["GIT_CONFIG_VALUE_0"]!.split(" ").pop()!, "base64").toString()).toBe(
      "someone@example.test:secret-token",
    );
  });

  it("refuses to wait for a terminal prompt", () => {
    expect(basicAuthEnv("u", "t")["GIT_TERMINAL_PROMPT"]).toBe("0");
  });
});
