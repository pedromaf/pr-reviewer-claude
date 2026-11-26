import { mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

export type Config = {
  dataDir: string;
  port: number;
  claudeBinary?: string;
};

const CONFIG_FILE = "config.json";

const DEFAULTS = {
  port: 4319,
} as const;

export function defaultDataDir(): string {
  const base = process.env["LOCALAPPDATA"] ?? join(homedir(), ".local", "share");
  return join(base, "pr-reviewer");
}

export function loadConfig(cwd: string = process.cwd()): Config {
  const raw = readConfigFile(join(cwd, CONFIG_FILE));

  const dataDir =
    typeof raw.dataDir === "string" && raw.dataDir.trim() !== ""
      ? absolute(raw.dataDir, cwd)
      : defaultDataDir();

  const port =
    typeof raw.port === "number" && Number.isInteger(raw.port) && raw.port > 0 && raw.port < 65536
      ? raw.port
      : DEFAULTS.port;

  const config: Config = { dataDir, port };
  if (typeof raw.claudeBinary === "string" && raw.claudeBinary.trim() !== "") {
    config.claudeBinary = raw.claudeBinary;
  }
  return config;
}

export function databasePath(config: Config): string {
  return join(config.dataDir, "state.db");
}

export function ensureDataDir(config: Config): void {
  for (const dir of [
    config.dataDir,
    join(config.dataDir, "mirrors"),
    join(config.dataDir, "worktrees"),
  ]) {
    mkdirSync(dir, { recursive: true });
  }
}

function readConfigFile(path: string): Record<string, unknown> {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (isNotFound(error)) return {};
    throw error;
  }

  const parsed: unknown = JSON.parse(text);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${CONFIG_FILE} must contain a JSON object.`);
  }
  return parsed as Record<string, unknown>;
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function absolute(path: string, cwd: string): string {
  return isAbsolute(path) ? path : resolve(cwd, path);
}
