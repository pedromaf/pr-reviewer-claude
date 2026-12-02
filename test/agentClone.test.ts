import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { agentGit, checkoutBranch, clonePaths, ensureAgentClone, writeIdentity, type AgentClone } from "../src/environment/clone.ts";
import { git } from "../src/git/git.ts";

const IDENTITY = {
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.test",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.test",
};

let root: string;
let origin: string;
let clone: AgentClone;

async function commit(repo: string, file: string, content: string, message: string): Promise<void> {
  writeFileSync(join(repo, file), content, "utf8");
  await git(["add", file], { cwd: repo, env: IDENTITY });
  await git(["commit", "--quiet", "-m", message], { cwd: repo, env: IDENTITY });
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "pr-reviewer-agent-clone-"));
  origin = join(root, "origin");
  await git(["init", "--quiet", "-b", "main", origin], { env: IDENTITY });
  await commit(origin, "shared.txt", "base\n", "base");
  await git(["branch", "feature"], { cwd: origin, env: IDENTITY });
  await git(["checkout", "--quiet", "feature"], { cwd: origin, env: IDENTITY });
  await commit(origin, "feature.txt", "work\n", "feature work");
  await git(["checkout", "--quiet", "main"], { cwd: origin, env: IDENTITY });
  clone = clonePaths(join(root, "data"), 1, "app");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("the agent's own clone", { timeout: 30_000 }, () => {
  it("lives in the data folder with its git directory out of the agent's reach", async () => {
    await ensureAgentClone(clone, origin, {});
    const head = await checkoutBranch(clone, "feature", {});

    expect(clone.work).toBe(join(root, "data", "author", "1", "app", "work"));
    expect(existsSync(join(clone.gitDir, "HEAD"))).toBe(true);
    expect(existsSync(join(clone.work, "feature.txt"))).toBe(true);
    expect(head).toBe((await git(["rev-parse", "feature"], { cwd: origin })).trim());
  });

  it("ignores a .git file the agent rewrote, and restores it", async () => {
    await ensureAgentClone(clone, origin, {});
    await checkoutBranch(clone, "feature", {});
    rmSync(join(clone.work, ".git"), { force: true });
    writeFileSync(join(clone.work, ".git"), "gitdir: C:/elsewhere\n");

    expect((await agentGit(clone, ["rev-parse", "--abbrev-ref", "HEAD"])).trim()).toBe("feature");
    await checkoutBranch(clone, "feature", {});
    expect(readFileSync(join(clone.work, ".git"), "utf8")).toBe(`gitdir: ${clone.gitDir}\n`);
  });

  it("never runs a hook, even one planted in its git directory", async () => {
    await ensureAgentClone(clone, origin, {});
    await checkoutBranch(clone, "feature", {});
    writeIdentity(clone, { name: "Agent Owner", email: "owner@example.test" });
    const planted = join(root, "HOOK_RAN").replaceAll("\\", "/");
    mkdirSync(join(clone.gitDir, "hooks"), { recursive: true });
    writeFileSync(join(clone.gitDir, "hooks", "pre-commit"), `#!/bin/sh\necho ran > "${planted}"\n`, { mode: 0o755 });
    writeFileSync(join(clone.work, "change.txt"), "x\n");

    await agentGit(clone, ["add", "change.txt"]);
    await agentGit(clone, ["commit", "--quiet", "-m", "change"]);

    expect(existsSync(planted)).toBe(false);
    expect((await agentGit(clone, ["log", "-1", "--format=%an <%ae>"])).trim()).toBe("Agent Owner <owner@example.test>");
  });

  it("starts over from the remote branch, dropping what an earlier run left behind but keeping ignored dependencies", async () => {
    await commit(origin, ".gitignore", "node_modules/\n", "ignore deps");
    await git(["checkout", "--quiet", "feature"], { cwd: origin, env: IDENTITY });
    await git(["merge", "--quiet", "main"], { cwd: origin, env: IDENTITY });
    await git(["checkout", "--quiet", "main"], { cwd: origin, env: IDENTITY });
    await ensureAgentClone(clone, origin, {});
    await checkoutBranch(clone, "feature", {});
    mkdirSync(join(clone.work, "node_modules"));
    writeFileSync(join(clone.work, "node_modules", "dep.js"), "1\n");
    writeFileSync(join(clone.work, "stray.txt"), "left over\n");
    writeFileSync(join(clone.work, "feature.txt"), "edited\n");

    await ensureAgentClone(clone, origin, {});
    await checkoutBranch(clone, "feature", {});

    expect(existsSync(join(clone.work, "stray.txt"))).toBe(false);
    expect(readFileSync(join(clone.work, "feature.txt"), "utf8")).toBe("work\n");
    expect(existsSync(join(clone.work, "node_modules", "dep.js"))).toBe(true);
  });
});
