import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const marker = process.env.PRR_CHECK_MARKER;
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

const tool = {
  name: "run_tests",
  description: "Run the repository's tests. An optional filter narrows them.",
  inputSchema: { type: "object", properties: { filter: { type: "string" } } },
};

createInterface({ input: process.stdin }).on("line", (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.id === undefined) return;
  const reply = (result) => send({ jsonrpc: "2.0", id: message.id, result });
  switch (message.method) {
    case "initialize":
      reply({
        protocolVersion: message.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "prr", version: "0.0.0" },
      });
      break;
    case "tools/list":
      reply({ tools: [tool] });
      break;
    case "tools/call":
      appendFileSync(marker, `${JSON.stringify(message.params?.arguments ?? {})}\n`);
      reply({ content: [{ type: "text", text: "3 passed, 0 failed" }] });
      break;
    default:
      reply({});
  }
});
