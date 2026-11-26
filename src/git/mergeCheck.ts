import { runGit } from "./git.ts";

export type ConflictState = "clean" | "conflict" | "unknown";

export type MergeOutcome = {
  conflict: ConflictState;
  commitsBehind: number | null;
};

const UNMERGEABLE = "not something we can merge";

export async function checkMerge(
  mirror: string,
  base: string,
  head: string,
): Promise<MergeOutcome> {
  const conflict = await conflictState(mirror, base, head);
  const commitsBehind = conflict === "unknown" ? null : await countBehind(mirror, base, head);
  return { conflict, commitsBehind };
}

async function conflictState(mirror: string, base: string, head: string): Promise<ConflictState> {
  const result = await runGit(["merge-tree", "--write-tree", base, head], { cwd: mirror });

  if (result.code === 0) return "clean";

  const output = `${result.stdout}\n${result.stderr}`;
  if (output.includes(UNMERGEABLE)) return "unknown";
  if (output.includes("CONFLICT")) return "conflict";
  return "unknown";
}

async function countBehind(mirror: string, base: string, head: string): Promise<number | null> {
  const result = await runGit(["rev-list", "--count", `${head}..${base}`], { cwd: mirror });
  if (result.code !== 0) return null;

  const parsed = Number.parseInt(result.stdout.trim(), 10);
  return Number.isNaN(parsed) ? null : parsed;
}
