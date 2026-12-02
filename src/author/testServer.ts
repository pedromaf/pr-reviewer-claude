import { createInterface } from "node:readline";

import { describeSuite, runSuite } from "../environment/docker.ts";

export const TEST_CONFIG_VARIABLE = "PRR_TEST_CONFIG";

export type TestServerConfig = {
  project: string;
  file: string;
  checkout: string;
  service: string;
  testCommand: string;
  focusedCommand: string | null;
  junitPath: string | null;
  timeoutMs: number;
};

const TOOL = {
  name: "run_tests",
  description:
    "Run this repository's tests in its own Docker environment. Pass a filter (a test file or a test name) to run only some; leave it out to run the whole suite. Returns the exit code, the failing tests when known, and the end of the output.",
  inputSchema: {
    type: "object",
    properties: { filter: { type: "string", description: "A test file or test name to narrow the run." } },
    additionalProperties: false,
  },
};

type Message = { jsonrpc?: string; id?: number | string; method?: string; params?: { protocolVersion?: string; name?: string; arguments?: { filter?: unknown } } };

export function serve(config: TestServerConfig, input: NodeJS.ReadableStream, write: (line: string) => void): void {
  const send = (id: number | string, result: unknown): void => write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
  createInterface({ input }).on("line", (line) => {
    let message: Message;
    try {
      message = JSON.parse(line) as Message;
    } catch {
      return;
    }
    if (message.id === undefined) return;
    const id = message.id;
    switch (message.method) {
      case "initialize":
        send(id, {
          protocolVersion: message.params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "prr", version: "1.0.0" },
        });
        return;
      case "tools/list":
        send(id, { tools: [TOOL] });
        return;
      case "tools/call": {
        if (message.params?.name !== TOOL.name) {
          send(id, { isError: true, content: [{ type: "text", text: `Unknown tool ${String(message.params?.name)}.` }] });
          return;
        }
        const raw = message.params.arguments?.filter;
        const filter = typeof raw === "string" ? raw.slice(0, 500) : null;
        void runSuite(config, { project: config.project, file: config.file, checkout: config.checkout }, { timeoutMs: config.timeoutMs, filter }).then(
          (result) => send(id, { isError: false, content: [{ type: "text", text: describeSuite(result) }] }),
          (error: unknown) => send(id, { isError: true, content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }] }),
        );
        return;
      }
      default:
        send(id, {});
    }
  });
}

if (import.meta.main) {
  const raw = process.env[TEST_CONFIG_VARIABLE];
  if (raw === undefined) {
    process.stderr.write(`${TEST_CONFIG_VARIABLE} is missing.\n`);
    process.exit(2);
  }
  serve(JSON.parse(raw) as TestServerConfig, process.stdin, (line) => process.stdout.write(line));
}
