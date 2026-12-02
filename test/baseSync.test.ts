import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { syncWithBase } from "../src/git/baseSync.ts";
import { git, runGit } from "../src/git/git.ts";
import { authoredDate, commitDate, ensureMirror, fetchMirror, newestHead } from "../src/git/mirror.ts";

const IDENTITY = {
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.test",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.test",
};

let root: string;
let origin: string;
let mirror: string;

async function commit(repo: string, file: string, content: string, message: string): Promise<void> {
  writeFileSync(join(repo, file), content, "utf8");
  await git(["add", file], { cwd: repo, env: IDENTITY });
  await git(["commit", "--quiet", "-m", message], { cwd: repo, env: IDENTITY });
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "pr-reviewer-sync-"));
  origin = join(root, "origin");

  await git(["init", "--quiet", "-b", "main", origin], { env: IDENTITY });
  await commit(origin, "shared.txt", "base\n", "base");

  await git(["branch", "feature"], { cwd: origin, env: IDENTITY });
  await git(["checkout", "--quiet", "feature"], { cwd: origin, env: IDENTITY });
  await commit(origin, "feature.txt", "work\n", "feature work");

  await git(["checkout", "--quiet", "main"], { cwd: origin, env: IDENTITY });
  await commit(origin, "main.txt", "moved on\n", "base moved on");

  mirror = await ensureMirror(join(root, "data"), { connectionId: 1, repository: "app" }, origin, {
    env: IDENTITY,
  });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("authoredDate", () => {
  it("skips the merge a sync adds, so the date is the author's last own commit", async () => {
    const work = await commitDate(mirror, "feature");
    const result = await syncWithBase(mirror, origin, "feature", "main", {
      env: { ...IDENTITY, GIT_COMMITTER_DATE: "2030-01-01T00:00:00Z", GIT_AUTHOR_DATE: "2030-01-01T00:00:00Z" },
    });
    await fetchMirror(mirror, { env: IDENTITY });

    expect(await commitDate(mirror, result.commit)).toMatch(/^2030-01-01/);
    expect(await authoredDate(mirror, result.commit, "main")).toBe(work);
  });

  it("has nothing to say when the branch has no commit of its own", async () => {
    expect(await authoredDate(mirror, "main", "main")).toBeNull();
  });
});

describe("syncWithBase", () => {
  it("pushes the merge to the branch, which a mirror cannot do through its remote", async () => {
    const before = (await git(["rev-parse", "feature"], { cwd: origin })).trim();

    const result = await syncWithBase(mirror, origin, "feature", "main", { env: IDENTITY });

    expect(result.alreadyUpToDate).toBe(false);

    const after = (await git(["rev-parse", "feature"], { cwd: origin })).trim();
    expect(after).not.toBe(before);
    expect(after).toBe(result.commit);

    const contains = await runGit(["merge-base", "--is-ancestor", "main", "feature"], { cwd: origin });
    expect(contains.code).toBe(0);
  });

  it("refuses a refspec through the mirror remote, which is why the url is used", async () => {
    const head = (await git(["rev-parse", "feature"], { cwd: mirror })).trim();

    const result = await runGit(["push", "origin", `${head}:refs/heads/feature`], { cwd: mirror });

    expect(result.code).not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).toContain("mirror");
  });

  it("does nothing when the branch already has the base", async () => {
    await syncWithBase(mirror, origin, "feature", "main", { env: IDENTITY });
    await git(["fetch", "--quiet", "origin"], { cwd: mirror, env: IDENTITY });

    const second = await syncWithBase(mirror, origin, "feature", "main", { env: IDENTITY });

    expect(second.alreadyUpToDate).toBe(true);
  });

  it("refuses to resolve a conflict, because that belongs to the author", async () => {
    await git(["checkout", "--quiet", "feature"], { cwd: origin, env: IDENTITY });
    await commit(origin, "shared.txt", "theirs\n", "conflicting on the branch");
    await git(["checkout", "--quiet", "main"], { cwd: origin, env: IDENTITY });
    await commit(origin, "shared.txt", "ours\n", "conflicting on the base");
    await git(["fetch", "--quiet", "origin"], { cwd: mirror, env: IDENTITY });

    await expect(syncWithBase(mirror, origin, "feature", "main", { env: IDENTITY })).rejects.toThrow(
      /conflicts with its base/,
    );
  });
});

describe("newestHead", () => {
  it("prefers the branch tip when the provider still reports an older commit on it", async () => {
    const reported = (await git(["rev-parse", "feature"], { cwd: origin })).trim().slice(0, 12);
    const result = await syncWithBase(mirror, origin, "feature", "main", { env: IDENTITY });
    await fetchMirror(mirror, { env: IDENTITY });

    expect(await newestHead(mirror, reported, "feature")).toBe(result.commit);
  });

  it("keeps what the provider reported when the branch already points at it", async () => {
    const reported = (await git(["rev-parse", "feature"], { cwd: origin })).trim().slice(0, 12);

    expect(await newestHead(mirror, reported, "feature")).toBe(reported);
  });

  it("keeps what the provider reported when the branch went somewhere unrelated", async () => {
    const reported = (await git(["rev-parse", "main"], { cwd: origin })).trim();

    expect(await newestHead(mirror, reported, "feature")).toBe(reported);
  });

  it("keeps what the provider reported when the branch is not in the mirror", async () => {
    expect(await newestHead(mirror, "aaaabbbbcccc", "from-a-fork")).toBe("aaaabbbbcccc");
  });
});
