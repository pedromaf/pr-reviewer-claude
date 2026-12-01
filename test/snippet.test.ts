import { describe, expect, it } from "vitest";

import { contextLines, parseDiff, snippetAt } from "../src/git/snippet.ts";

const DIFF = [
  "diff --git a/src/app.ts b/src/app.ts",
  "index 1111111..2222222 100644",
  "--- a/src/app.ts",
  "+++ b/src/app.ts",
  "@@ -10,6 +10,7 @@ export function start() {",
  " const a = 1;",
  " const b = 2;",
  "-const c = 3;",
  "+const c = 4;",
  "+const d = 5;",
  " const e = 6;",
  " const f = 7;",
  "@@ -40,3 +41,3 @@",
  " one",
  "-two",
  "+deux",
  "\\ No newline at end of file",
].join("\r\n");

describe("parseDiff", () => {
  it("numbers each side of every hunk", () => {
    const [first, second] = parseDiff(DIFF);

    expect(first!.map((line) => [line.kind, line.oldLine, line.newLine])).toEqual([
      ["context", 10, 10],
      ["context", 11, 11],
      ["removed", 12, null],
      ["added", null, 12],
      ["added", null, 13],
      ["context", 13, 14],
      ["context", 14, 15],
    ]);
    expect(second!.map((line) => line.text)).toEqual(["one", "two", "deux"]);
  });
});

describe("snippetAt", () => {
  const hunks = parseDiff(DIFF);

  it("ends on the commented line of the new side, with the lines above it", () => {
    const snippet = snippetAt(hunks, { line: 13, side: "new" }, 2);

    expect(snippet!.map((line) => line.text)).toEqual(["const c = 3;", "const c = 4;", "const d = 5;"]);
  });

  it("finds a comment on a removed line by its old number", () => {
    const snippet = snippetAt(hunks, { line: 41, side: "old" });

    expect(snippet!.at(-1)).toMatchObject({ kind: "removed", text: "two" });
  });

  it("starts at the top of the hunk when the line is near it", () => {
    expect(snippetAt(hunks, { line: 10, side: "new" })!.map((line) => line.text)).toEqual(["const a = 1;"]);
  });

  it("gives nothing for a line the diff no longer shows", () => {
    expect(snippetAt(hunks, { line: 200, side: "new" })).toBeNull();
  });
});

describe("contextLines", () => {
  const file = ["one", "two", "three", "four", "five", "six"].join("\r\n");

  it("shows the lines of the file up to a commented line outside every hunk", () => {
    expect(contextLines(file, { line: 6, side: "new" }, 2)).toEqual([
      { kind: "context", oldLine: null, newLine: 4, text: "four" },
      { kind: "context", oldLine: null, newLine: 5, text: "five" },
      { kind: "context", oldLine: null, newLine: 6, text: "six" },
    ]);
  });

  it("numbers the old side when the comment is on the old file", () => {
    expect(contextLines(file, { line: 1, side: "old" })).toEqual([
      { kind: "context", oldLine: 1, newLine: null, text: "one" },
    ]);
  });

  it("gives nothing for a line the file does not have", () => {
    expect(contextLines(file, { line: 99, side: "new" })).toBeNull();
  });
});
