export const MODELS = ["opus", "sonnet", "haiku", "fable"] as const;
export type Model = (typeof MODELS)[number];

export const MODEL_IDS: Record<Model, string> = {
  opus: "claude-opus-5-5",
  sonnet: "claude-sonnet-5-5",
  haiku: "claude-haiku-5-5",
  fable: "claude-fable-5-2",
};

export function modelLabel(id: string): string {
  const match = /^claude-([a-z]+)-(\d+)-(\d+)/.exec(id);
  if (match === null) return id;
  const family = match[1]!;
  return `${family[0]!.toUpperCase()}${family.slice(1)} ${match[2]}.${match[3]}`;
}

export function modelOptions(): { value: Model; id: string; label: string }[] {
  return MODELS.map((model) => ({ value: model, id: MODEL_IDS[model], label: modelLabel(MODEL_IDS[model]) }));
}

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
