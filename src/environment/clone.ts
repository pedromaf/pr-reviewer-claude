import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { git, runGit, type GitResult } from "../git/git.ts";
import { environmentDirectory } from "./compose.ts";

export type AgentClone = {
  work: string;
  gitDir: string;
  hooks: string;
  config: string;
};

export type Identity = { name: string; email: string };

export function clonePaths(dataDir: string, connectionId: number, repository: string): AgentClone {
  const base = environmentDirectory(dataDir, connectionId, repository);
  return { work: join(base, "work"), gitDir: join(base, "git"), hooks: join(base, "no-hooks"), config: join(base, "gitconfig") };
}

const quote = (value: string): string => `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

export function writeIdentity(clone: AgentClone, identity: Identity): void {
  mkdirSync(clone.hooks, { recursive: true });
  writeFileSync(clone.config, `[user]\n\tname = ${quote(identity.name)}\n\temail = ${quote(identity.email)}\n`);
}

function hardening(clone: AgentClone): string[] {
  return [
    "-c",
    `core.hooksPath=${clone.hooks}`,
    "-c",
    "core.autocrlf=false",
    "-c",
    "core.symlinks=false",
    "-c",
    "core.fsmonitor=false",
    "-c",
    "protocol.file.allow=user",
  ];
}

function baseEnvironment(clone: AgentClone, auth: Record<string, string>): Record<string, string> {
  return { ...auth, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: clone.config, GIT_TERMINAL_PROMPT: "0" };
}

export function agentGitEnvironment(clone: AgentClone, auth: Record<string, string>): Record<string, string> {
  return { ...baseEnvironment(clone, auth), GIT_DIR: clone.gitDir, GIT_WORK_TREE: clone.work };
}

export function agentGit(clone: AgentClone, args: readonly string[], auth: Record<string, string> = {}): Promise<string> {
  return git([...hardening(clone), ...args], { cwd: clone.work, env: agentGitEnvironment(clone, auth) });
}

export function agentRunGit(clone: AgentClone, args: readonly string[], auth: Record<string, string> = {}): Promise<GitResult> {
  return runGit([...hardening(clone), ...args], { cwd: clone.work, env: agentGitEnvironment(clone, auth) });
}

export async function ensureAgentClone(clone: AgentClone, cloneUrl: string, auth: Record<string, string>): Promise<void> {
  mkdirSync(clone.hooks, { recursive: true });
  if (!existsSync(clone.config)) writeFileSync(clone.config, "");
  if (existsSync(join(clone.gitDir, "HEAD"))) {
    await agentGit(clone, ["fetch", "--prune", "--quiet", "origin"], auth);
    return;
  }
  rmSync(clone.work, { recursive: true, force: true });
  rmSync(clone.gitDir, { recursive: true, force: true });
  await git([...hardening(clone), "clone", "--quiet", "--no-checkout", `--separate-git-dir=${clone.gitDir}`, cloneUrl, clone.work], {
    env: baseEnvironment(clone, auth),
  });
}

export async function checkoutBranch(clone: AgentClone, branch: string, auth: Record<string, string>): Promise<string> {
  await agentGit(clone, ["fetch", "--prune", "--quiet", "origin"], auth);
  await agentGit(clone, ["checkout", "--quiet", "--force", "-B", branch, `refs/remotes/origin/${branch}`], auth);
  await agentGit(clone, ["clean", "-fdq"], auth);
  rmSync(join(clone.work, ".git"), { force: true });
  writeFileSync(join(clone.work, ".git"), `gitdir: ${clone.gitDir}\n`);
  return (await agentGit(clone, ["rev-parse", "HEAD"], auth)).trim();
}
