import { AUTHOR_TOOLS, READ_ONLY_TOOLS, STRUCTURED_OUTPUT_TOOL, TEST_SERVER, TEST_TOOL, type Profile } from "./invocation.ts";

export type InitEvent = {
  kind: "init";
  tools: string[];
  mcpServers: string[];
  apiKeySource: string | null;
  model: string | null;
  sessionId: string | null;
};

export type ModelUsage = {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  costUsd: number;
};

export type ResultEvent = {
  kind: "result";
  isError: boolean;
  subtype: string | null;
  text: string | null;
  structured: unknown;
  costUsd: number | null;
  turns: number | null;
  durationMs: number | null;
  models: ModelUsage[];
};

export type LimitsEvent = {
  kind: "limits";
  fiveHourResetsAt: string | null;
  sevenDayResetsAt: string | null;
};

export type AgentEvent =
  | InitEvent
  | { kind: "text"; text: string }
  | { kind: "tool"; id: string; name: string; target: string | null }
  | { kind: "tool_result"; id: string; isError: boolean }
  | LimitsEvent
  | ResultEvent;

type Raw = Record<string, unknown>;

export function parseLine(line: string): AgentEvent[] {
  const trimmed = line.trim();
  if (trimmed === "") return [];

  let raw: Raw;
  try {
    raw = JSON.parse(trimmed) as Raw;
  } catch {
    return [];
  }

  switch (raw["type"]) {
    case "system":
      return raw["subtype"] === "init" ? [toInit(raw)] : [];
    case "assistant":
      return content(raw).flatMap((block) => fromAssistant(block));
    case "user":
      return content(raw).flatMap((block) => fromUser(block));
    case "result":
      return [toResult(raw)];
    case "rate_limit_event":
      return toLimits(raw);
    default:
      return [];
  }
}

export function initViolation(init: InitEvent, profile: Profile = "review"): string | null {
  const author = profile === "author";
  const allowed = new Set<string>([...(author ? [...AUTHOR_TOOLS, TEST_TOOL] : READ_ONLY_TOOLS), STRUCTURED_OUTPUT_TOOL]);
  const extra = init.tools.filter((tool) => !allowed.has(tool));
  if (extra.length > 0) return `the session was given tools it must not have: ${extra.join(", ")}`;
  const servers = init.mcpServers.filter((server) => !(author && server === TEST_SERVER));
  if (servers.length > 0) return `the session connected MCP servers: ${servers.join(", ")}`;
  if (author && !init.tools.includes(TEST_TOOL)) return "the test tool did not connect, so nothing could be tested";
  if (init.apiKeySource !== null && init.apiKeySource !== "none") {
    return `the session would be billed through an API key (${init.apiKeySource}), not the subscription`;
  }
  return null;
}

function toInit(raw: Raw): InitEvent {
  return {
    kind: "init",
    tools: strings(raw["tools"]),
    mcpServers: (Array.isArray(raw["mcp_servers"]) ? raw["mcp_servers"] : []).map((server: unknown) =>
      typeof server === "string" ? server : String((server as Raw | null)?.["name"] ?? "unknown"),
    ),
    apiKeySource: text(raw["apiKeySource"]),
    model: text(raw["model"]),
    sessionId: text(raw["session_id"]),
  };
}

function toResult(raw: Raw): ResultEvent {
  return {
    kind: "result",
    isError: raw["is_error"] === true,
    subtype: text(raw["subtype"]),
    text: text(raw["result"]),
    structured: raw["structured_output"] ?? null,
    costUsd: number(raw["total_cost_usd"]),
    turns: number(raw["num_turns"]),
    durationMs: number(raw["duration_ms"]),
    models: toModels(raw["modelUsage"]),
  };
}

function toModels(value: unknown): ModelUsage[] {
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value as Raw).flatMap(([model, entry]) => {
    if (entry === null || typeof entry !== "object") return [];
    const usage = entry as Raw;
    return [
      {
        model,
        inputTokens: number(usage["inputTokens"]) ?? 0,
        outputTokens: number(usage["outputTokens"]) ?? 0,
        cacheReadTokens: number(usage["cacheReadInputTokens"]) ?? 0,
        cacheCreationTokens: number(usage["cacheCreationInputTokens"]) ?? 0,
        costUsd: number(usage["costUSD"]) ?? 0,
      },
    ];
  });
}

function toLimits(raw: Raw): AgentEvent[] {
  const info = raw["rate_limit_info"] as Raw | undefined;
  if (info === undefined || info === null || typeof info !== "object") return [];
  const windows = (info["unifiedWindows"] ?? {}) as Raw;
  const resetsAt = (kind: string): string | null => {
    const window = windows[kind] as Raw | undefined;
    const seconds = number(window?.["resetsAt"]) ?? (info["rateLimitType"] === kind ? number(info["resetsAt"]) : null);
    return seconds === null ? null : new Date(seconds * 1000).toISOString();
  };
  const fiveHourResetsAt = resetsAt("five_hour");
  const sevenDayResetsAt = resetsAt("seven_day");
  if (fiveHourResetsAt === null && sevenDayResetsAt === null) return [];
  return [{ kind: "limits", fiveHourResetsAt, sevenDayResetsAt }];
}

function fromAssistant(block: Raw): AgentEvent[] {
  if (block["type"] === "text" && typeof block["text"] === "string" && block["text"].trim() !== "") {
    return [{ kind: "text", text: block["text"] }];
  }
  if (block["type"] === "tool_use") {
    const input = (block["input"] ?? {}) as Raw;
    return [
      {
        kind: "tool",
        id: text(block["id"]) ?? "",
        name: text(block["name"]) ?? "",
        target: text(input["file_path"]) ?? text(input["path"]) ?? text(input["pattern"]),
      },
    ];
  }
  return [];
}

function fromUser(block: Raw): AgentEvent[] {
  if (block["type"] !== "tool_result") return [];
  return [{ kind: "tool_result", id: text(block["tool_use_id"]) ?? "", isError: block["is_error"] === true }];
}

function content(raw: Raw): Raw[] {
  const message = raw["message"] as Raw | undefined;
  const blocks = message?.["content"];
  return Array.isArray(blocks) ? (blocks.filter((block) => typeof block === "object" && block !== null) as Raw[]) : [];
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function number(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
