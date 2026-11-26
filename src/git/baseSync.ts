import { git, runGit, type GitOptions } from "./git.ts";

export type BaseSyncResult = {
  commit: string;
  alreadyUpToDate: boolean;
};

export async function syncWithBase(
  mirror: string,
  pushUrl: string,
  branch: string,
  base: string,
  options: GitOptions = {},
): Promise<BaseSyncResult> {
  const head = (await git(["rev-parse", "--verify", `${branch}^{commit}`], { cwd: mirror })).trim();
  const baseCommit = (await git(["rev-parse", "--verify", `${base}^{commit}`], { cwd: mirror })).trim();

  const behind = await runGit(["rev-list", "--count", `${head}..${baseCommit}`], { cwd: mirror });
  if (behind.code === 0 && behind.stdout.trim() === "0") {
    return { commit: head, alreadyUpToDate: true };
  }

  const tree = await runGit(["merge-tree", "--write-tree", head, baseCommit], { cwd: mirror });
  if (tree.code !== 0) {
    throw new Error("The branch conflicts with its base; resolving that belongs to its author.");
  }

  const treeId = tree.stdout.trim().split("\n", 1)[0] ?? "";
  if (treeId === "") {
    throw new Error("git did not return a tree for the merge.");
  }

  const commit = (
    await git(
      ["commit-tree", treeId, "-p", head, "-p", baseCommit, "-m", `Merge branch '${base}' into ${branch}`],
      { cwd: mirror, ...options },
    )
  ).trim();

  await git(["push", pushUrl, `${commit}:refs/heads/${branch}`], { cwd: mirror, ...options });

  return { commit, alreadyUpToDate: false };
}
