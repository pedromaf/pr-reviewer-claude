import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { git, runGit, type GitOptions } from "./git.ts";

export type MirrorRef = {
  connectionId: number;
  repository: string;
};

export function mirrorPath(dataDir: string, ref: MirrorRef): string {
  return join(dataDir, "mirrors", String(ref.connectionId), `${ref.repository}.git`);
}

export function exists(path: string): boolean {
  return existsSync(join(path, "HEAD"));
}

export async function ensureMirror(
  dataDir: string,
  ref: MirrorRef,
  cloneUrl: string,
  options: GitOptions = {},
): Promise<string> {
  const path = mirrorPath(dataDir, ref);

  if (exists(path)) {
    await fetchMirror(path, options);
    return path;
  }

  await mkdir(join(dataDir, "mirrors", String(ref.connectionId)), { recursive: true });
  await git(["clone", "--mirror", "--quiet", cloneUrl, path], options);
  return path;
}

export async function fetchMirror(path: string, options: GitOptions = {}): Promise<void> {
  await git(["fetch", "--prune", "--quiet", "origin"], { ...options, cwd: path });
}

export async function commitDate(path: string, ref: string): Promise<string | null> {
  const result = await runGit(["show", "-s", "--format=%cI", ref], { cwd: path });
  if (result.code !== 0) return null;

  const value = result.stdout.trim();
  return value === "" ? null : value;
}

export async function resolveRef(path: string, ref: string): Promise<string | null> {
  const result = await runGit(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { cwd: path });
  if (result.code !== 0) return null;

  const hash = result.stdout.trim();
  return hash === "" ? null : hash;
}

export async function newestHead(path: string, reported: string, branch: string): Promise<string> {
  const known = await resolveRef(path, reported);
  const tip = await resolveRef(path, `refs/heads/${branch}`);
  if (known === null || tip === null || known === tip) return reported;

  const ancestor = await runGit(["merge-base", "--is-ancestor", known, tip], { cwd: path });
  return ancestor.code === 0 ? tip : reported;
}
