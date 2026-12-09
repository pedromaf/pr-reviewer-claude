import { existsSync } from "node:fs";
import { mkdir, readdir, rm } from "node:fs/promises";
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

export async function removeMirror(dataDir: string, ref: MirrorRef): Promise<void> {
  await rm(mirrorPath(dataDir, ref), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

export async function pruneMirrors(dataDir: string, keep: MirrorRef[]): Promise<string[]> {
  const root = join(dataDir, "mirrors");
  const wanted = new Set(keep.map((ref) => mirrorPath(dataDir, ref)));
  const connections = new Set(keep.map((ref) => String(ref.connectionId)));
  const removed: string[] = [];

  for (const connection of await listDirectory(root)) {
    const folder = join(root, connection);
    if (!connections.has(connection)) {
      await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      removed.push(folder);
      continue;
    }
    for (const entry of await listDirectory(folder)) {
      const path = join(folder, entry);
      if (wanted.has(path)) continue;
      await rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      removed.push(path);
    }
  }

  return removed;
}

async function listDirectory(path: string): Promise<string[]> {
  try {
    return (await readdir(path, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return [];
  }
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

export async function authoredDate(path: string, head: string, target: string): Promise<string | null> {
  const result = await runGit(["log", "-1", "--no-merges", "--format=%cI", head, `^${target}`, "--"], { cwd: path });
  if (result.code !== 0) return null;

  const value = result.stdout.trim();
  return value === "" ? null : value;
}

export async function onlyBaseMerges(path: string, from: string, to: string, target: string): Promise<boolean> {
  const base = await resolveRef(path, target);
  if (base === null) return false;
  if ((await runGit(["merge-base", "--is-ancestor", from, to], { cwd: path })).code !== 0) return false;
  const added = await runGit(["rev-list", "--parents", `${from}..${to}`, `^${base}`], { cwd: path });
  if (added.code !== 0) return false;
  for (const line of added.stdout.split("\n").filter((entry) => entry.trim() !== "")) {
    const [commit, first, ...merged] = line.trim().split(" ");
    if (commit === undefined || first === undefined || merged.length === 0) return false;
    for (const parent of merged) {
      if ((await runGit(["merge-base", "--is-ancestor", parent, base], { cwd: path })).code !== 0) return false;
    }
    const own = await runGit(["diff-tree", "--cc", "--no-commit-id", "--name-only", "-r", commit], { cwd: path });
    if (own.code !== 0 || own.stdout.trim() !== "") return false;
  }
  return true;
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
