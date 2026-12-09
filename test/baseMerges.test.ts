import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { git, runGit } from "../src/git/git.ts";
import { onlyBaseMerges } from "../src/git/mirror.ts";

const IDENTITY = {
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.test",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.test",
};

let repo: string;

const run = (args: string[]) => git(args, { cwd: repo, env: IDENTITY });
const head = async (): Promise<string> => (await run(["rev-parse", "HEAD"])).trim();
const commit = async (file: string, content: string, message: string): Promise<string> => {
  writeFileSync(join(repo, file), content);
  await run(["add", file]);
  await run(["commit", "--quiet", "-m", message]);
  return head();
};

beforeEach(async () => {
  repo = mkdtempSync(join(tmpdir(), "pr-reviewer-base-merges-"));
  await git(["init", "--quiet", "-b", "main", repo], { env: IDENTITY });
  await commit("app.ts", "one\n", "base");
  await run(["checkout", "--quiet", "-b", "feature"]);
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe("onlyBaseMerges", () => {
  it("says yes when the author only merged the base, cleanly, since my review", async () => {
    const reviewed = await commit("feature.ts", "f\n", "feature");
    await run(["checkout", "--quiet", "main"]);
    await commit("main.ts", "m\n", "base moved");
    await run(["checkout", "--quiet", "feature"]);
    await run(["merge", "--quiet", "--no-edit", "main"]);

    expect(await onlyBaseMerges(repo, reviewed, await head(), "main")).toBe(true);
  });

  it("says no once the author also committed something of their own", async () => {
    const reviewed = await commit("feature.ts", "f\n", "feature");
    await run(["checkout", "--quiet", "main"]);
    await commit("main.ts", "m\n", "base moved");
    await run(["checkout", "--quiet", "feature"]);
    await run(["merge", "--quiet", "--no-edit", "main"]);
    await commit("feature.ts", "fixed\n", "fix");

    expect(await onlyBaseMerges(repo, reviewed, await head(), "main")).toBe(false);
  });

  it("says no for a merge of a branch that is not the base", async () => {
    const reviewed = await commit("feature.ts", "f\n", "feature");
    await run(["checkout", "--quiet", "-b", "other", "main"]);
    await commit("other.ts", "o\n", "other work");
    await run(["checkout", "--quiet", "feature"]);
    await run(["merge", "--quiet", "--no-edit", "other"]);

    expect(await onlyBaseMerges(repo, reviewed, await head(), "main")).toBe(false);
  });

  it("says no when the merge needed a hand-made resolution", async () => {
    const reviewed = await commit("app.ts", "feature\n", "feature");
    await run(["checkout", "--quiet", "main"]);
    await commit("app.ts", "main\n", "base moved");
    await run(["checkout", "--quiet", "feature"]);
    expect((await runGit(["merge", "--quiet", "--no-edit", "main"], { cwd: repo, env: IDENTITY })).code).not.toBe(0);
    writeFileSync(join(repo, "app.ts"), "both\n");
    await run(["add", "app.ts"]);
    await run(["commit", "--quiet", "--no-edit"]);

    expect(await onlyBaseMerges(repo, reviewed, await head(), "main")).toBe(false);
  });

  it("says no when the reviewed commit is no longer in the branch", async () => {
    const reviewed = await commit("feature.ts", "f\n", "feature");
    await run(["reset", "--quiet", "--hard", "HEAD~1"]);
    await commit("feature.ts", "rewritten\n", "rewritten");

    expect(await onlyBaseMerges(repo, reviewed, await head(), "main")).toBe(false);
  });
});
