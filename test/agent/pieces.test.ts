import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { cleanEnvironment, compareVersions, resolveBinary, versionOf } from "../../src/agent/binary.ts";
import { checkAgent } from "../../src/agent/check.ts";
import { parseAuthStatus, runCommand } from "../../src/agent/cli.ts";
import { buildArguments, modelLabel, modelOptions } from "../../src/agent/invocation.ts";
import { initViolation, parseLine } from "../../src/agent/stream.ts";

describe("resolveBinary", () => {
  const home = join("home", "someone");
  const extensions = join(home, ".vscode", "extensions");
  const binaryIn = (extension: string) => join(extensions, extension, "resources", "native-binary", "claude.exe");

  it("uses the configured path, and only if it exists", () => {
    expect(resolveBinary({ configured: "C:/tools/claude.exe", exists: () => true })).toEqual({
      path: "C:/tools/claude.exe",
      source: "setting",
    });
    expect(resolveBinary({ configured: "C:/tools/claude.exe", exists: () => false })).toBeNull();
  });

  it("prefers the PATH over the editor extension", () => {
    const onPath = join("bin", "claude.exe");
    const found = resolveBinary({
      configured: null,
      platform: "win32",
      pathVariable: "bin",
      home,
      exists: (path) => path === onPath || path === binaryIn("anthropic.claude-code-2.1.0-win32-x64"),
      list: () => ["anthropic.claude-code-2.1.0-win32-x64"],
    });

    expect(found).toEqual({ path: onPath, source: "path" });
  });

  it("falls back to the newest editor extension by version, not by spelling", () => {
    const found = resolveBinary({
      configured: null,
      platform: "win32",
      pathVariable: "",
      home,
      exists: () => true,
      list: () => [
        "anthropic.claude-code-2.1.99-win32-x64",
        "anthropic.claude-code-2.1.333-win32-x64",
        "someone.else-9.9.9",
      ],
    });

    expect(found).toEqual({ path: binaryIn("anthropic.claude-code-2.1.333-win32-x64"), source: "vscode" });
  });

  it("finds nothing when there is nothing", () => {
    expect(resolveBinary({ configured: null, pathVariable: "", home, exists: () => false, list: () => [] })).toBeNull();
  });

  it("compares versions numerically", () => {
    expect(compareVersions(versionOf("anthropic.claude-code-2.1.333-x"), versionOf("anthropic.claude-code-2.1.99-x"))).toBeGreaterThan(0);
  });
});

describe("cleanEnvironment", () => {
  it("drops every variable that would bill something other than the subscription", () => {
    const clean = cleanEnvironment({
      PATH: "p",
      ANTHROPIC_API_KEY: "k",
      ANTHROPIC_AUTH_TOKEN: "t",
      CLAUDE_CODE_OAUTH_TOKEN: "o",
      ANTHROPIC_PROFILE: "x",
      CLAUDE_CODE_USE_BEDROCK: "1",
      CLAUDE_CODE_USE_VERTEX: "1",
      CLAUDE_CONFIG_DIR: "keep",
    });

    expect(clean).toEqual({ PATH: "p", CLAUDE_CONFIG_DIR: "keep" });
  });
});

describe("parseAuthStatus", () => {
  it("recognises a subscription login", () => {
    const status = parseAuthStatus(
      JSON.stringify({
        loggedIn: true,
        authMethod: "claude.ai",
        apiProvider: "firstParty",
        orgName: "Acme",
        subscriptionType: "team",
        loginExpiresAt: "2026-12-18T00:00:00Z",
      }),
    );

    expect(status).toEqual({
      loggedIn: true,
      method: "claude.ai",
      subscription: true,
      organization: "Acme",
      plan: "team",
      expiresAt: "2026-12-18T00:00:00Z",
    });
  });

  it("does not take an API key login for the subscription", () => {
    expect(parseAuthStatus(JSON.stringify({ loggedIn: true, authMethod: "api_key" })).subscription).toBe(false);
  });

  it("reads anything else as logged out", () => {
    expect(parseAuthStatus("Not logged in").loggedIn).toBe(false);
  });
});

describe("runCommand", () => {
  it("passes arguments as they are, quotes and all", async () => {
    const tricky = '{"type":"object","a b":"c"}';
    const result = await runCommand(process.execPath, ["-e", "process.stdout.write(process.argv[1])", tricky], {
      env: cleanEnvironment(process.env),
    });

    expect(result.stdout).toBe(tricky);
  });
});

describe("buildArguments", () => {
  const args = buildArguments({
    model: "opus",
    effort: "high",
    sessionId: "00000000-0000-0000-0000-000000000000",
    schema: { type: "object" },
    instructions: "Review.",
    directories: ["context"],
  });

  it("locks the session down", () => {
    for (const flag of ["--restricted", "--safe-mode", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence"]) {
      expect(args).toContain(flag);
    }
    expect(args[args.indexOf("--tools") + 1]).toBe("Read,Glob,Grep");
    expect(args[args.indexOf("--permission-mode") + 1]).toBe("dontAsk");
    expect(args[args.indexOf("--permission-prompts") + 1]).toBe("none");
    expect(args[args.indexOf("--add-dir") + 1]).toBe("context");
  });

  it("never opens a door", () => {
    const joined = args.join(" ");
    for (const forbidden of ["--bare", "bypassPermissions", "dangerously", "--allowedTools", "--mcp-config", "Bash", "Edit", "Write"]) {
      expect(joined).not.toContain(forbidden);
    }
  });
});

describe("initViolation", () => {
  const init = { kind: "init" as const, tools: ["Read", "Glob", "Grep", "StructuredOutput"], mcpServers: [], apiKeySource: "none", model: null, sessionId: null };

  it("accepts the read-only session it asked for", () => {
    expect(initViolation(init)).toBeNull();
  });

  it("refuses an extra tool, an MCP server or an API key", () => {
    expect(initViolation({ ...init, tools: [...init.tools, "WebFetch"] })).toMatch(/WebFetch/);
    expect(initViolation({ ...init, mcpServers: ["tracker"] })).toMatch(/tracker/);
    expect(initViolation({ ...init, apiKeySource: "ANTHROPIC_API_KEY" })).toMatch(/API key/);
  });
});

describe("parseLine", () => {
  it("ignores what it does not understand", () => {
    expect(parseLine("")).toEqual([]);
    expect(parseLine("{broken")).toEqual([]);
    expect(parseLine(JSON.stringify({ type: "rate_limit_event" }))).toEqual([]);
  });
});

describe("checkAgent", () => {
  const found = () => ({ path: "claude", source: "path" as const });
  const auth = (overrides = {}) => async () => ({
    loggedIn: true,
    method: "claude.ai",
    subscription: true,
    organization: null,
    plan: null,
    expiresAt: "2027-01-31T00:00:00Z",
    ...overrides,
  });
  const now = () => Date.parse("2026-12-01T00:00:00Z");

  it("is happy with a fresh subscription login", async () => {
    const check = await checkAgent("", { resolve: found, version: async () => "2.1.333", auth: auth(), now });

    expect(check).toMatchObject({ version: "2.1.333", problems: [] });
  });

  it("names each problem", async () => {
    expect((await checkAgent("", { resolve: () => null })).problems).toEqual(["binary_missing"]);
    expect((await checkAgent("", { resolve: found, version: async () => "1", auth: auth({ loggedIn: false }), now })).problems).toEqual([
      "not_logged_in",
    ]);
    expect((await checkAgent("", { resolve: found, version: async () => "1", auth: auth({ subscription: false }), now })).problems).toEqual([
      "not_subscription",
    ]);
    expect(
      (await checkAgent("", { resolve: found, version: async () => "1", auth: auth({ expiresAt: "2026-12-05T00:00:00Z" }), now })).problems,
    ).toEqual(["login_expiring"]);
  });
});

describe("model labels", () => {
  it("reads the family and version out of a model id", () => {
    expect(modelLabel("claude-opus-5-5")).toBe("Opus 5.5");
    expect(modelLabel("claude-fable-5-2-20260101")).toBe("Fable 5.2");
    expect(modelLabel("something-else")).toBe("something-else");
  });

  it("offers every alias with the version it stands for", () => {
    expect(modelOptions().map((option) => option.label)).toEqual(["Opus 5.5", "Sonnet 5.5", "Haiku 5.5", "Fable 5.2"]);
  });
});
