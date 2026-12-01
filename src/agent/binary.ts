import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

export type BinarySource = "setting" | "path" | "vscode";

export type ResolvedBinary = {
  path: string;
  source: BinarySource;
};

export type BinaryLookup = {
  configured: string | null;
  pathVariable?: string;
  home?: string;
  platform?: NodeJS.Platform;
  exists?: (path: string) => boolean;
  list?: (path: string) => string[];
};

const EXTENSION_PREFIX = "anthropic.claude-code-";

export function resolveBinary(lookup: BinaryLookup): ResolvedBinary | null {
  const exists = lookup.exists ?? existsSync;
  const list = lookup.list ?? listDirectory;
  const platform = lookup.platform ?? process.platform;
  const executable = platform === "win32" ? "claude.exe" : "claude";

  const configured = lookup.configured?.trim() ?? "";
  if (configured !== "") return exists(configured) ? { path: configured, source: "setting" } : null;

  for (const folder of (lookup.pathVariable ?? process.env["PATH"] ?? "").split(delimiter)) {
    if (folder === "") continue;
    const candidate = join(folder, executable);
    if (exists(candidate)) return { path: candidate, source: "path" };
  }

  const extensions = join(lookup.home ?? homedir(), ".vscode", "extensions");
  const newest = list(extensions)
    .filter((name) => name.startsWith(EXTENSION_PREFIX))
    .sort((a, b) => compareVersions(versionOf(b), versionOf(a)));
  for (const name of newest) {
    const candidate = join(extensions, name, "resources", "native-binary", executable);
    if (exists(candidate)) return { path: candidate, source: "vscode" };
  }

  return null;
}

export function versionOf(extension: string): number[] {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(extension.slice(EXTENSION_PREFIX.length));
  return match === null ? [] : [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function compareVersions(a: number[], b: number[]): number {
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const difference = (a[index] ?? -1) - (b[index] ?? -1);
    if (difference !== 0) return difference;
  }
  return 0;
}

const CREDENTIAL_VARIABLES = /^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_PROFILE|CLAUDE_CODE_USE_[A-Z_]+)$/i;

export function cleanEnvironment(environment: NodeJS.ProcessEnv): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(environment)) {
    if (value === undefined || CREDENTIAL_VARIABLES.test(key)) continue;
    clean[key] = value;
  }
  return clean;
}

function listDirectory(path: string): string[] {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
}
