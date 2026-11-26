import { serve } from "@hono/node-server";
import { Hono } from "hono";

import { ensureDataDir, loadConfig } from "../config.ts";

const config = loadConfig();
ensureDataDir(config);

const app = new Hono();

app.get("/api/health", (c) =>
  c.json({
    status: "ok",
    dataDir: config.dataDir,
    node: process.versions.node,
  }),
);

// Loopback only: this server reaches the provider tokens and the mirrored
// repositories, so it must never answer from outside this machine.
serve({ fetch: app.fetch, port: config.port, hostname: "127.0.0.1" }, (info) => {
  console.log(`pr-reviewer listening on http://127.0.0.1:${info.port}`);
  console.log(`data directory: ${config.dataDir}`);
});
