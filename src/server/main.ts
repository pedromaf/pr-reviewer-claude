import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";

import { databasePath, ensureDataDir, loadConfig } from "../config.ts";
import { openDatabase } from "../db/database.ts";
import { Poller } from "../service/poller.ts";
import { readSettings } from "../service/settings.ts";
import { pruneMirrors } from "../git/mirror.ts";
import { ensurePolicies } from "../rules/store.ts";
import { refreshCatalog } from "../agent/models.ts";
import { AgentQueue } from "../agent/queue.ts";
import { cancelUnfinished } from "../agent/runs.ts";
import { readAgentSettings } from "../agent/settings.ts";
import { createApi, mirrorsInUse } from "./api.ts";
import { cacheHeaders } from "./caching.ts";

const config = loadConfig();
ensureDataDir(config);

const db = openDatabase(databasePath(config));
ensurePolicies(db, new Date().toISOString());
cancelUnfinished(db, new Date().toISOString());
const agentQueue = new AgentQueue(db, { dataDir: config.dataDir });
const poller = new Poller(db, {
  dataDir: config.dataDir,
  intervalMs: readSettings(db).pollIntervalSeconds * 1000,
});

const app = new Hono();
const server = { close: () => process.exit(0) };
app.route("/api", createApi({ db, config, poller, agentQueue, onQuit: () => {
  poller.stop();
  db.close();
  server.close();
} }));

const webRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "dist", "web");
if (existsSync(webRoot)) {
  app.use("/*", cacheHeaders());
  app.use("/*", serveStatic({ root: relative(webRoot) }));
  app.get("/*", serveStatic({ path: relative(join(webRoot, "index.html")) }));
}

const pruned = await pruneMirrors(config.dataDir, mirrorsInUse(db));
if (pruned.length > 0) console.log(`removed ${pruned.length} mirror(s) no repository uses`);

poller.start();
void refreshCatalog(db, readAgentSettings(db).binary);

serve({ fetch: app.fetch, port: config.port, hostname: "127.0.0.1" }, (info) => {
  console.log(`pr-reviewer listening on http://127.0.0.1:${info.port}`);
  console.log(`data directory: ${config.dataDir}`);
});

function relative(target: string): string {
  return target.replace(process.cwd() + "\\", "").replaceAll("\\", "/");
}
