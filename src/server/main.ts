import { serve } from "@hono/node-server";
import { Hono } from "hono";

import { databasePath, ensureDataDir, loadConfig } from "../config.ts";
import { currentVersion, openDatabase } from "../db/database.ts";

const config = loadConfig();
ensureDataDir(config);

const db = openDatabase(databasePath(config));

const app = new Hono();

app.get("/api/health", (c) =>
  c.json({
    status: "ok",
    dataDir: config.dataDir,
    node: process.versions.node,
    schemaVersion: currentVersion(db),
  }),
);

serve({ fetch: app.fetch, port: config.port, hostname: "127.0.0.1" }, (info) => {
  console.log(`pr-reviewer listening on http://127.0.0.1:${info.port}`);
  console.log(`data directory: ${config.dataDir}`);
});
