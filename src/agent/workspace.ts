import { existsSync, readFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { git, runGit } from "../git/git.ts";
import { resolveRef } from "../git/mirror.ts";
import { parseDiff } from "../git/snippet.ts";
import { CONTEXT_FILES } from "./prompts.ts";
import type { Thread } from "./threads.ts";

export type PreviousReview = {
  reviewedHead: string | null;
  codeChanged: boolean;
  threads: (Thread & { answered: boolean })[];
};

export type WorkspaceInput = {
  dataDir: string;
  connectionId: number;
  repository: string;
  mirror: string;
  head: string;
  targetBranch: string;
  runId: number;
  pullRequest: Record<string, unknown>;
  previous: PreviousReview | null;
  others: Thread[];
  extraFiles?: Record<string, string>;
};

export type Workspace = {
  checkout: string;
  context: string;
  changedFiles: Set<string>;
  lineAt: (path: string, line: number) => string | null;
  inDiff: (path: string, line: number) => boolean;
  dispose: () => Promise<void>;
};

const MAX_DIFF_BYTES = 600_000;

export async function prepareWorkspace(input: WorkspaceInput): Promise<Workspace> {
  const checkout = join(input.dataDir, "worktrees", String(input.connectionId), input.repository);
  const context = join(input.dataDir, "agent-runs", String(input.runId));

  await git(["config", "core.symlinks", "false"], { cwd: input.mirror });
  if (existsSync(join(checkout, ".git"))) {
    await git(["checkout", "--detach", "--force", input.head], { cwd: checkout });
    await git(["clean", "-ffdxq"], { cwd: checkout });
  } else {
    await mkdir(join(input.dataDir, "worktrees", String(input.connectionId)), { recursive: true });
    await runGit(["worktree", "prune"], { cwd: input.mirror });
    await git(["worktree", "add", "--detach", "--force", checkout, input.head], { cwd: input.mirror });
  }

  await rm(context, { recursive: true, force: true });
  await mkdir(context, { recursive: true });

  const target = await resolveRef(input.mirror, `refs/heads/${input.targetBranch}`);
  if (target === null) throw new Error(`The mirror has no ${input.targetBranch} branch.`);
  const mergeBase = (await git(["merge-base", target, input.head], { cwd: input.mirror })).trim();

  const diff = await git(["diff", "--no-color", "--no-ext-diff", mergeBase, input.head], { cwd: input.mirror });
  const names = await git(["diff", "--name-only", "--no-renames", mergeBase, input.head], { cwd: input.mirror });

  await writeFile(join(context, CONTEXT_FILES.pullRequest), JSON.stringify(input.pullRequest, null, 2));
  await writeFile(join(context, CONTEXT_FILES.diff), capped(diff));
  await writeFile(join(context, CONTEXT_FILES.others), JSON.stringify(input.others, null, 2));
  for (const [name, content] of Object.entries(input.extraFiles ?? {})) await writeFile(join(context, name), content);

  if (input.previous !== null) {
    await writeFile(join(context, CONTEXT_FILES.previous), JSON.stringify(input.previous, null, 2));
    const since = input.previous.reviewedHead === null ? null : await resolveRef(input.mirror, input.previous.reviewedHead);
    if (since !== null) {
      const changed = await runGit(["diff", "--no-color", "--no-ext-diff", since, input.head], { cwd: input.mirror });
      if (changed.code === 0) await writeFile(join(context, CONTEXT_FILES.sinceReview), capped(changed.stdout));
    }
  }

  const files = new Map<string, string[] | null>();
  const lineAt = (path: string, line: number): string | null => {
    if (!files.has(path)) {
      try {
        files.set(path, readFileSync(join(checkout, path), "utf8").replace(/\r\n/g, "\n").split("\n"));
      } catch {
        files.set(path, null);
      }
    }
    const lines = files.get(path);
    return lines === null || lines === undefined || line < 1 || line > lines.length ? null : lines[line - 1]!;
  };

  const diffLines = newSideLines(diff);

  return {
    checkout,
    context,
    changedFiles: new Set(names.split(/\r?\n/).filter((name) => name !== "")),
    lineAt,
    inDiff: (path, line) => diffLines.get(path)?.has(line) === true,
    dispose: () => rm(context, { recursive: true, force: true, maxRetries: 3 }),
  };
}

export function newSideLines(diff: string): Map<string, Set<number>> {
  const byFile = new Map<string, Set<number>>();
  for (const block of diff.replace(/\r\n/g, "\n").split(/^diff --git /m).slice(1)) {
    const target = /^\+\+\+ b\/(.+)$/m.exec(block)?.[1];
    if (target === undefined) continue;
    const lines = new Set<number>();
    for (const hunk of parseDiff(block)) {
      for (const line of hunk) if (line.newLine !== null) lines.add(line.newLine);
    }
    byFile.set(target, lines);
  }
  return byFile;
}

function capped(text: string): string {
  if (Buffer.byteLength(text) <= MAX_DIFF_BYTES) return text;
  return `${text.slice(0, MAX_DIFF_BYTES)}\n\n[diff truncated: it is larger than ${MAX_DIFF_BYTES} bytes; open the changed files directly]\n`;
}
