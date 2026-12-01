import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";

import type { Database } from "../db/database.ts";
import { getSetting, setSetting } from "../db/store.ts";
import { cleanEnvironment, resolveBinary } from "./binary.ts";
import { killTree } from "./cli.ts";

export type ModelInfo = {
  value: string;
  resolved: string | null;
  name: string;
  description: string;
  efforts: string[];
};

export type ModelCatalog = {
  models: ModelInfo[];
  checkedAt: string;
};

export type Readiness = "model_unavailable" | "effort_unavailable";

const CATALOG_KEY = "agent_models";

const INITIALIZE = { type: "control_request", request_id: "models", request: { subtype: "initialize" } };

export function listModels(
  executable: string,
  env: Record<string, string>,
  cwd: string,
  timeoutMs = 60_000,
  leading: readonly string[] = [],
): Promise<ModelInfo[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      executable,
      [
        ...leading,
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--restricted",
        "--safe-mode",
        "--tools",
        "",
        "--strict-mcp-config",
        "--no-session-persistence",
      ],
      { cwd, env, windowsHide: true, shell: false },
    );

    let settled = false;
    const settle = (outcome: { models: ModelInfo[] } | { error: Error }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdin.end();
      killTree(child);
      if ("models" in outcome) resolve(outcome.models);
      else reject(outcome.error);
    };

    const timer = setTimeout(() => settle({ error: new Error("Claude Code did not list its models in time.") }), timeoutMs);

    createInterface({ input: child.stdout }).on("line", (line) => {
      let event: Record<string, unknown>;
      try {
        event = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }
      if (event["type"] !== "control_response") return;
      const models = parseModels(event["response"]);
      settle(models === null ? { error: new Error("Claude Code answered without a model list.") } : { models });
    });

    child.on("error", (error) => settle({ error }));
    child.on("close", () => settle({ error: new Error("Claude Code ended before listing its models.") }));
    child.stdin.on("error", () => undefined);
    child.stdin.write(JSON.stringify(INITIALIZE) + "\n");
  });
}

export function parseModels(response: unknown): ModelInfo[] | null {
  const outer = response as Record<string, unknown> | null;
  const inner = (outer?.["response"] ?? outer) as Record<string, unknown> | null;
  const list = inner?.["models"];
  if (!Array.isArray(list)) return null;

  return list.flatMap((entry: unknown) => {
    const raw = entry as Record<string, unknown> | null;
    const value = raw?.["value"];
    if (typeof value !== "string" || value === "") return [];
    const efforts = raw?.["supportsEffort"] === true ? strings(raw["supportedEffortLevels"]) : [];
    return [
      {
        value,
        resolved: typeof raw?.["resolvedModel"] === "string" ? (raw["resolvedModel"] as string) : null,
        name: typeof raw?.["displayName"] === "string" ? (raw["displayName"] as string) : value,
        description: typeof raw?.["description"] === "string" ? (raw["description"] as string) : "",
        efforts,
      },
    ];
  });
}

export function readCatalog(db: Database): ModelCatalog | null {
  const raw = getSetting(db, CATALOG_KEY);
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as ModelCatalog;
    return Array.isArray(parsed.models) && typeof parsed.checkedAt === "string" ? parsed : null;
  } catch {
    return null;
  }
}

export function writeCatalog(db: Database, models: ModelInfo[], now: string): ModelCatalog {
  const catalog = { models, checkedAt: now };
  setSetting(db, CATALOG_KEY, JSON.stringify(catalog), now);
  return catalog;
}

export function readiness(choice: { model: string; effort: string }, catalog: ModelCatalog | null): Readiness[] {
  if (catalog === null) return [];
  const model = catalog.models.find((candidate) => candidate.value === choice.model);
  if (model === undefined) return ["model_unavailable"];
  if (model.efforts.length > 0 && !model.efforts.includes(choice.effort)) return ["effort_unavailable"];
  return [];
}

export function effortFor(choice: { model: string; effort: string }, catalog: ModelCatalog | null): string | null {
  const model = catalog?.models.find((candidate) => candidate.value === choice.model);
  return model !== undefined && model.efforts.length === 0 ? null : choice.effort;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export async function fetchModels(configuredBinary: string): Promise<ModelInfo[]> {
  const binary = resolveBinary({ configured: configuredBinary === "" ? null : configuredBinary });
  if (binary === null) throw new Error("Claude Code was not found.");
  return listModels(binary.path, cleanEnvironment(process.env), tmpdir());
}

let refreshing: Promise<ModelCatalog | null> | null = null;

export function refreshCatalog(
  db: Database,
  configuredBinary: string,
  lister: (binary: string) => Promise<ModelInfo[]> = fetchModels,
): Promise<ModelCatalog | null> {
  refreshing ??= lister(configuredBinary)
    .then((models) => (models.length === 0 ? readCatalog(db) : writeCatalog(db, models, new Date().toISOString())))
    .catch(() => readCatalog(db))
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}
