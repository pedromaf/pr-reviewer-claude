export const READ_ONLY_TOOLS = ["Read", "Glob", "Grep"] as const;

export const AUTHOR_TOOLS = [...READ_ONLY_TOOLS, "Edit", "Write"] as const;

export const STRUCTURED_OUTPUT_TOOL = "StructuredOutput";

export const TEST_SERVER = "prr";

export const TEST_TOOL = `mcp__${TEST_SERVER}__run_tests`;

export type Profile = "review" | "author";

export type TestServer = { command: string; args: readonly string[]; env: Record<string, string> };

export type Invocation = {
  model: string;
  effort: string | null;
  sessionId: string;
  resume?: boolean;
  schema: object;
  instructions: string;
  directories?: readonly string[];
  profile?: Profile;
  testServer?: TestServer;
};

export function buildArguments(invocation: Invocation): string[] {
  const author = invocation.profile === "author";
  if (author && invocation.testServer === undefined) throw new Error("The author agent needs its test server.");
  const server = invocation.testServer;
  return [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--restricted",
    ...(author ? [] : ["--safe-mode"]),
    "--tools",
    (author ? AUTHOR_TOOLS : READ_ONLY_TOOLS).join(","),
    "--permission-mode",
    author ? "acceptEdits" : "dontAsk",
    "--permission-prompts",
    "none",
    "--strict-mcp-config",
    ...(author && server !== undefined
      ? [
          "--mcp-config",
          JSON.stringify({ mcpServers: { [TEST_SERVER]: { type: "stdio", command: server.command, args: server.args, env: server.env } } }),
          "--allowedTools",
          TEST_TOOL,
        ]
      : []),
    "--disable-slash-commands",
    ...(invocation.resume === true ? ["--resume", invocation.sessionId] : ["--session-id", invocation.sessionId]),
    "--model",
    invocation.model,
    ...(invocation.effort === null ? [] : ["--effort", invocation.effort]),
    "--json-schema",
    JSON.stringify(invocation.schema),
    "--append-system-prompt",
    invocation.instructions,
    ...(invocation.directories ?? []).flatMap((directory) => ["--add-dir", directory]),
  ];
}
