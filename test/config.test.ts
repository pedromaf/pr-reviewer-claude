import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { defaultDataDir, ensureDataDir, loadConfig } from "../src/config.ts";

describe("loadConfig", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pr-reviewer-test-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("falls back to defaults when there is no config file", () => {
    const config = loadConfig(dir);

    expect(config.port).toBe(4319);
    expect(config.dataDir).toBe(defaultDataDir());
    expect(config.claudeBinary).toBeUndefined();
  });

  it("reads the values the file sets", () => {
    write(dir, { port: 5000, dataDir: "C:/somewhere/data", claudeBinary: "C:/bin/claude.exe" });

    const config = loadConfig(dir);

    expect(config.port).toBe(5000);
    expect(config.dataDir).toBe("C:/somewhere/data");
    expect(config.claudeBinary).toBe("C:/bin/claude.exe");
  });

  it("resolves a relative data directory against the config location", () => {
    write(dir, { dataDir: "./local-data" });

    expect(loadConfig(dir).dataDir).toBe(join(dir, "local-data"));
  });

  it.each([
    ["a port out of range", { port: 70000 }],
    ["a port that is not an integer", { port: 4319.5 }],
    ["a port of the wrong type", { port: "4319" }],
  ])("ignores %s and keeps the default", (_label, overrides) => {
    write(dir, overrides);

    expect(loadConfig(dir).port).toBe(4319);
  });

  it("ignores an empty data directory rather than using the empty string", () => {
    write(dir, { dataDir: "   " });

    expect(loadConfig(dir).dataDir).toBe(defaultDataDir());
  });

  it("refuses a config file that is not an object", () => {
    writeFileSync(join(dir, "config.json"), "[]", "utf8");

    expect(() => loadConfig(dir)).toThrow(/must contain a JSON object/);
  });
});

describe("ensureDataDir", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pr-reviewer-test-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("creates the tree and is safe to call twice", () => {
    const dataDir = join(dir, "data");
    const config = { dataDir, port: 4319 };

    ensureDataDir(config);
    ensureDataDir(config);

    expect(existsSync(join(dataDir, "mirrors"))).toBe(true);
    expect(existsSync(join(dataDir, "worktrees"))).toBe(true);
  });
});

function write(dir: string, value: unknown): void {
  writeFileSync(join(dir, "config.json"), JSON.stringify(value), "utf8");
}
