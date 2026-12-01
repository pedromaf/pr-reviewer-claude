import { runGit } from "./git.ts";
import { resolveRef } from "./mirror.ts";

export type SnippetLine = {
  kind: "context" | "added" | "removed";
  oldLine: number | null;
  newLine: number | null;
  text: string;
};

export type Anchor = {
  path: string;
  line: number;
  side: "new" | "old";
};

const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

export function parseDiff(text: string): SnippetLine[][] {
  const hunks: SnippetLine[][] = [];
  let current: SnippetLine[] | null = null;
  let oldLine = 0;
  let newLine = 0;

  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    const header = HUNK_HEADER.exec(line);
    if (header !== null) {
      current = [];
      hunks.push(current);
      oldLine = Number(header[1]);
      newLine = Number(header[2]);
      continue;
    }
    if (current === null || line.startsWith("\\")) continue;

    if (line.startsWith("+")) {
      current.push({ kind: "added", oldLine: null, newLine: newLine++, text: line.slice(1) });
    } else if (line.startsWith("-")) {
      current.push({ kind: "removed", oldLine: oldLine++, newLine: null, text: line.slice(1) });
    } else if (line.startsWith(" ")) {
      current.push({ kind: "context", oldLine: oldLine++, newLine: newLine++, text: line.slice(1) });
    }
  }

  return hunks;
}

export function snippetAt(hunks: SnippetLine[][], anchor: Omit<Anchor, "path">, before = 4): SnippetLine[] | null {
  for (const hunk of hunks) {
    const index = hunk.findIndex((line) =>
      anchor.side === "new" ? line.newLine === anchor.line : line.oldLine === anchor.line && line.kind !== "added",
    );
    if (index >= 0) return hunk.slice(Math.max(0, index - before), index + 1);
  }
  return null;
}

export async function loadSnippets(
  mirror: string,
  targetBranch: string,
  head: string,
  anchors: readonly Anchor[],
): Promise<Map<string, SnippetLine[] | null>> {
  const found = new Map<string, SnippetLine[] | null>();
  if (anchors.length === 0) return found;

  const target = await resolveRef(mirror, `refs/heads/${targetBranch}`);
  const tip = await resolveRef(mirror, head);
  if (target === null || tip === null) return found;

  const base = await runGit(["merge-base", target, tip], { cwd: mirror });
  if (base.code !== 0) return found;
  const mergeBase = base.stdout.trim();

  const byPath = new Map<string, SnippetLine[][]>();
  for (const anchor of anchors) {
    let hunks = byPath.get(anchor.path);
    if (hunks === undefined) {
      const diff = await runGit(
        ["diff", "--no-color", "--no-ext-diff", "--unified=4", mergeBase, tip, "--", anchor.path],
        { cwd: mirror },
      );
      hunks = diff.code === 0 ? parseDiff(diff.stdout) : [];
      byPath.set(anchor.path, hunks);
    }
    found.set(
      anchorKey(anchor),
      snippetAt(hunks, anchor) ?? (await fileLines(mirror, anchor.side === "new" ? tip : mergeBase, anchor)),
    );
  }

  return found;
}

export function contextLines(content: string, anchor: Omit<Anchor, "path">, before = 4): SnippetLine[] | null {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  if (anchor.line < 1 || anchor.line > lines.length) return null;

  const first = Math.max(1, anchor.line - before);
  return lines.slice(first - 1, anchor.line).map((text, index) => {
    const number = first + index;
    return {
      kind: "context",
      oldLine: anchor.side === "old" ? number : null,
      newLine: anchor.side === "new" ? number : null,
      text,
    };
  });
}

async function fileLines(mirror: string, commit: string, anchor: Anchor): Promise<SnippetLine[] | null> {
  const shown = await runGit(["show", `${commit}:${anchor.path}`], { cwd: mirror });
  return shown.code === 0 ? contextLines(shown.stdout, anchor) : null;
}

export function anchorKey(anchor: Anchor): string {
  return `${anchor.side}:${anchor.line}:${anchor.path}`;
}
