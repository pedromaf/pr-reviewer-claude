export const READ_ONLY_TOOLS = ["Read", "Glob", "Grep"] as const;

export const STRUCTURED_OUTPUT_TOOL = "StructuredOutput";

export type Invocation = {
  model: string;
  effort: string | null;
  sessionId: string;
  resume?: boolean;
  schema: object;
  instructions: string;
  directories?: readonly string[];
};

export function buildArguments(invocation: Invocation): string[] {
  return [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--restricted",
    "--safe-mode",
    "--tools",
    READ_ONLY_TOOLS.join(","),
    "--permission-mode",
    "dontAsk",
    "--permission-prompts",
    "none",
    "--strict-mcp-config",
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
