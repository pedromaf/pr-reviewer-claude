import { mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

/**
 * Bootstrap configuration: only what has to be known before the database can be
 * opened. Everything else — connections, repositories, rules — is data managed
 * inside the application, not configuration.
 */
export type Config = {
  /** Where the database, repository mirrors and worktrees live. */
  dataDir: string;
  /** Port the local server listens on, loopback only. */
  port: number;
  /** Explicit path to the Claude Code executable; discovered when absent. */
  claudeBinary?: string;
};

const CONFIG_FILE = "config.json";

export function defaultDataDir(): string {
  const base = process.env["LOCALAPPDATA"] ?? join(homedir(), ".local", "share");
  return join(base, "pr-reviewer");
}

const DEFAULTS = {
  port: 4319,
} as const;

/**
 * Reads `config.json` from `cwd` when present. A missing file is not an error:
 * the defaults are enough for a first run, and the file only exists to move the
 * data directory or the port.
 */
export function loadConfig(cwd: string = process.cwd()): Config {
  const raw = readConfigFile(join(cwd, CONFIG_FILE));

  const dataDir = typeof raw.dataDir === "string" && raw.dataDir.trim() !== ""
    ? absolute(raw.dataDir, cwd)
    : defaultDataDir();

  const port = typeof raw.port === "number" && Number.isInteger(raw.port) && raw.port > 0 && raw.port < 65536
    ? raw.port
    : DEFAULTS.port;

  const config: Config = { dataDir, port };
  if (typeof raw.claudeBinary === "string" && raw.claudeBinary.trim() !== "") {
    config.claudeBinary = raw.claudeBinary;
  }
  return config;
}

/** Creates the data directory tree. Safe to call on every start. */
export function ensureDataDir(config: Config): void {
  for (const dir of [config.dataDir, join(config.dataDir, "mirrors"), join(config.dataDir, "worktrees")]) {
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
