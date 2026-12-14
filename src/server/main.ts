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
import { listRepositories } from "../db/store.ts";
import { Notifications } from "../service/notifications.ts";
import { createNotifier, notificationLinkBase } from "../service/notifier.ts";
import { cancelUnfinished } from "../agent/runs.ts";
import { expireNeedsYou } from "../agent/expiry.ts";
import { RunQueue } from "../agent/runQueue.ts";
import { authorCycle } from "../author/cycle.ts";
import { authorStore, cancelUnfinishedAuthorRuns } from "../author/runs.ts";
import { readAgentSettings } from "../agent/settings.ts";
import { Autonomous } from "../service/autonomous.ts";
import { AccountUsageReader } from "../service/accountUsage.ts";
import { createApi, mirrorsInUse } from "./api.ts";
import { cacheHeaders } from "./caching.ts";
import { localRequestsOnly } from "./localOnly.ts";

const config = loadConfig();
ensureDataDir(config);

const db = openDatabase(databasePath(config));
ensurePolicies(db, new Date().toISOString());
cancelUnfinished(db, new Date().toISOString());
cancelUnfinishedAuthorRuns(db, new Date().toISOString());
const notifications = new Notifications(db, createNotifier(), notificationLinkBase(config.port));
const agentQueue = new AgentQueue(db, { dataDir: config.dataDir }, undefined, {
  onFinished: (run) => notifications.fromRun(run),
  onDrained: (runs) => notifications.queueDone(runs),
});
const authorQueue = new RunQueue(db, authorStore(db), { dataDir: config.dataDir }, authorCycle, {
  onFinished: (run) => notifications.fromAuthorRun(run),
});
const autonomous = new Autonomous(db, agentQueue, () => readAgentSettings(db).rehearsal, {
  queue: authorQueue,
  rehearsal: () => readAgentSettings(db).authorRehearsal,
});
const poller = new Poller(db, {
  dataDir: config.dataDir,
  intervalMs: readSettings(db).pollIntervalSeconds * 1000,
  lightCheck: () => listRepositories(db).filter((repository) => repository.active).map((repository) => repository.id),
  autonomous: () => autonomous.repositories(),
  onSynced: (outcomes) => {
    const expired = expireNeedsYou(db, new Date().toISOString());
    for (const run of expired) notifications.dismiss("needs_you", run.repositoryId, run.number);
    if (expired.length > 0) agentQueue.announce();
    notifications.fromSync(outcomes);
    autonomous.enqueue();
  },
});

const app = new Hono();
app.use("*", localRequestsOnly(config.port));
const server = { close: () => process.exit(0) };
app.route("/api", createApi({ db, config, poller, agentQueue, authorQueue, notifications, autonomous, accountUsage: new AccountUsageReader(db, config.dataDir), onQuit: () => {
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
setTimeout(() => {
  autonomous.enqueue();
  void poller.checkAutonomous();
  void poller.checkOthers();
}, 15_000).unref();
void refreshCatalog(db, readAgentSettings(db).binary);

serve({ fetch: app.fetch, port: config.port, hostname: "127.0.0.1" }, (info) => {
  console.log(`pr-reviewer listening on http://127.0.0.1:${info.port}`);
  console.log(`data directory: ${config.dataDir}`);
});

function relative(target: string): string {
  return target.replace(process.cwd() + "\\", "").replaceAll("\\", "/");
}
