import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { runCommand, type CommandResult } from "../agent/cli.ts";

export const CHECKOUT_VARIABLE = "AGENT_CHECKOUT";

const PASSED_THROUGH = [
  "PATH",
  "Path",
  "PATHEXT",
  "SystemRoot",
  "SYSTEMROOT",
  "windir",
  "ComSpec",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "HOME",
  "APPDATA",
  "LOCALAPPDATA",
  "ProgramData",
  "ProgramFiles",
  "ProgramW6432",
  "DOCKER_HOST",
  "DOCKER_CONTEXT",
  "DOCKER_CONFIG",
];

export function projectName(connectionId: number, repositoryId: number): string {
  return `prr-${connectionId}-${repositoryId}`;
}

export function environmentDirectory(dataDir: string, connectionId: number, repository: string): string {
  return join(dataDir, "author", String(connectionId), repository);
}

export function checkoutDirectory(dataDir: string, connectionId: number, repository: string): string {
  return join(environmentDirectory(dataDir, connectionId, repository), "work");
}

export function dockerEnvironment(env: NodeJS.ProcessEnv, checkout: string): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const key of PASSED_THROUGH) {
    const value = env[key];
    if (value !== undefined) clean[key] = value;
  }
  clean[CHECKOUT_VARIABLE] = checkout;
  return clean;
}

export function writeComposeFile(directory: string, name: string, compose: string): string {
  mkdirSync(directory, { recursive: true });
  const file = join(directory, name);
  writeFileSync(file, compose);
  return file;
}

export type Compose = { project: string; file: string; checkout: string };

export function composeArguments(compose: Compose, ...rest: string[]): string[] {
  return ["compose", "-p", compose.project, "-f", compose.file, ...rest];
}

export async function resolveCompose(
  compose: Compose,
  run: typeof runCommand = runCommand,
): Promise<{ config: unknown; error: string | null }> {
  let result: CommandResult;
  try {
    result = await run("docker", composeArguments(compose, "config", "--format", "json"), {
      env: dockerEnvironment(process.env, compose.checkout),
      timeoutMs: 30_000,
    });
  } catch (error) {
    return { config: null, error: `docker could not be started: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (result.code !== 0) return { config: null, error: (result.stderr || result.stdout).trim().slice(-1500) || "docker compose config failed" };
  try {
    return { config: JSON.parse(result.stdout) as unknown, error: null };
  } catch {
    return { config: null, error: "docker compose config did not return JSON" };
  }
}

const RAW_REFUSALS: [RegExp, string][] = [
  [/^\s*env_file\s*:/m, "env_file reads files from this machine; put the variables in environment"],
  [/^\s*extends\s*:/m, "extends pulls in another file; keep the whole environment in this one"],
  [/^\s*include\s*:/m, "include pulls in another file; keep the whole environment in this one"],
];

type Record_ = Record<string, unknown>;

const isRecord = (value: unknown): value is Record_ => typeof value === "object" && value !== null && !Array.isArray(value);

const normalise = (path: string): string => path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();

function insideCheckout(source: string, checkout: string): boolean {
  const target = normalise(source);
  const root = normalise(checkout);
  return target === root || target.startsWith(`${root}/`);
}

export function composeProblems(raw: string, config: unknown, compose: Compose, service: string): string[] {
  const problems = RAW_REFUSALS.filter(([pattern]) => pattern.test(raw)).map(([, message]) => message);
  if (!isRecord(config) || !isRecord(config["services"])) return [...problems, "the file has no services"];

  const services = config["services"];
  if (!(service in services)) problems.push(`there is no service named "${service}"`);

  for (const [name, definition] of Object.entries(services)) {
    if (!isRecord(definition)) continue;
    const at = (message: string): void => void problems.push(`${name}: ${message}`);

    if (definition["privileged"] === true) at("privileged is not allowed");
    if (definition["container_name"] !== undefined) at("container_name is not allowed; names come from the agent's own project");
    if (Array.isArray(definition["ports"]) && definition["ports"].length > 0) at("published ports are not allowed; nothing should listen on this machine");
    const network = definition["network_mode"];
    if (typeof network === "string" && (network === "host" || network.startsWith("container:"))) at(`network_mode ${network} is not allowed`);
    for (const key of ["pid", "ipc", "userns_mode", "uts"]) {
      if (definition[key] === "host") at(`${key}: host is not allowed`);
    }
    for (const key of ["cap_add", "devices", "security_opt", "volumes_from", "device_cgroup_rules"]) {
      if (definition[key] !== undefined) at(`${key} is not allowed`);
    }
    if (definition["build"] !== undefined) at("build is not allowed; use a published image");
    if (definition["secrets"] !== undefined || definition["configs"] !== undefined) at("secrets and configs are not allowed");

    for (const volume of Array.isArray(definition["volumes"]) ? definition["volumes"] : []) {
      if (!isRecord(volume)) continue;
      const source = typeof volume["source"] === "string" ? volume["source"] : "";
      if (volume["type"] === "bind" && !insideCheckout(source, compose.checkout)) {
        at(`mounts ${source || "a folder"} from this machine; only \${${CHECKOUT_VARIABLE}} may be mounted`);
      }
      if (volume["type"] === "npipe" || source.includes("docker.sock") || source.includes("docker_engine")) {
        at("the Docker socket is not allowed");
      }
    }
  }

  for (const [kind, label] of [
    ["volumes", "volume"],
    ["networks", "network"],
  ] as const) {
    const entries = config[kind];
    if (!isRecord(entries)) continue;
    for (const [name, definition] of Object.entries(entries)) {
      if (!isRecord(definition)) continue;
      if (definition["external"] === true) problems.push(`${label} ${name}: external ${label}s are not allowed`);
      const actual = definition["name"];
      if (typeof actual === "string" && !actual.startsWith(`${compose.project}_`)) {
        problems.push(`${label} ${name}: its name must stay inside the agent's project (${compose.project}_…)`);
      }
      if (isRecord(definition["driver_opts"])) problems.push(`${label} ${name}: driver_opts are not allowed`);
    }
  }

  if (isRecord(config["secrets"]) || isRecord(config["configs"])) problems.push("secrets and configs are not allowed");
  return [...new Set(problems)];
}
