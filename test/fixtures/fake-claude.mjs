import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const scenario = process.env.FAKE_CLAUDE_SCENARIO ?? "ok";
const print = (event) => process.stdout.write(JSON.stringify(event) + "\n");

if (process.argv.includes("--input-format")) {
  createInterface({ input: process.stdin }).on("line", (line) => {
    const request = JSON.parse(line);
    if (request.request?.subtype !== "initialize" || scenario === "models-silent") return;
    print({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: request.request_id,
        response: {
          models: [
            {
              value: "big",
              resolvedModel: "model-big-2-0",
              displayName: "Big 2.0",
              description: "For hard work",
              supportsEffort: true,
              supportedEffortLevels: ["low", "high", "max"],
            },
            { value: "small-1", resolvedModel: "model-small-1", displayName: "Small 1", description: "Quick" },
          ],
        },
      },
    });
  });
  setInterval(() => undefined, 1_000);
} else {
  run(readFileSync(0, "utf8"));
}

function run(prompt) {

const init = (overrides = {}) =>
  print({
    type: "system",
    subtype: "init",
    session_id: "session-1",
    tools: ["Glob", "Grep", "Read", "StructuredOutput"],
    mcp_servers: [],
    apiKeySource: "none",
    model: "model-x",
    ...overrides,
  });

const result = (overrides = {}) =>
  print({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "{}",
    structured_output: { echo: prompt.trim(), args: process.argv.slice(2).length },
    total_cost_usd: 0.01,
    num_turns: 2,
    duration_ms: 1200,
    ...overrides,
  });

switch (scenario) {
  case "ok":
    init();
    print({
      type: "assistant",
      message: {
        content: [
          { type: "text", text: "Looking around." },
          { type: "tool_use", id: "t1", name: "Read", input: { file_path: "src/app.ts" } },
        ],
      },
    });
    print({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "..." }] } });
    print("not json at all");
    result();
    break;
  case "shell":
    init({ tools: ["Bash", "Read"] });
    setTimeout(() => result(), 5_000);
    break;
  case "mcp":
    init({ mcp_servers: [{ name: "tracker", status: "connected" }] });
    setTimeout(() => result(), 5_000);
    break;
  case "api-key":
    init({ apiKeySource: "ANTHROPIC_API_KEY" });
    setTimeout(() => result(), 5_000);
    break;
  case "error":
    init();
    result({ subtype: "error_max_turns", is_error: true, result: "Reached the turn limit" });
    break;
  case "silent":
    init();
    process.stderr.write("Not logged in · Please run /login\n");
    process.exit(1);
    break;
  case "hang":
    init();
    setInterval(() => undefined, 1_000);
    break;
  case "env":
    init();
    result({ structured_output: { apiKey: process.env.ANTHROPIC_API_KEY ?? null } });
    break;
}
}
