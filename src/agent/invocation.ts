export const MODELS = ["opus", "sonnet", "haiku", "fable"] as const;
export type Model = (typeof MODELS)[number];

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

export const READ_ONLY_TOOLS = ["Read", "Glob", "Grep"] as const;

export const STRUCTURED_OUTPUT_TOOL = "StructuredOutput";

export type Invocation = {
  model: Model;
  effort: Effort;
  sessionId: string;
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
    "--no-session-persistence",
    "--session-id",
    invocation.sessionId,
    "--model",
    invocation.model,
    "--effort",
    invocation.effort,
    "--json-schema",
    JSON.stringify(invocation.schema),
    "--append-system-prompt",
    invocation.instructions,
    ...(invocation.directories ?? []).flatMap((directory) => ["--add-dir", directory]),
  ];
}
