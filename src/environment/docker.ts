import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { killTree, runCommand } from "../agent/cli.ts";
import { composeArguments, dockerEnvironment, type Compose } from "./compose.ts";
import { readJUnit, type JUnitSummary } from "./junit.ts";
import type { AgentEnvironment } from "./store.ts";

const OUTPUT_TAIL = 8000;

export type ServiceRun = { code: number; timedOut: boolean; stopped: boolean; output: string };

export type SuiteResult = ServiceRun & { junit: JUnitSummary | null };

export async function dockerProblem(run: typeof runCommand = runCommand): Promise<string | null> {
  try {
    const result = await run("docker", ["info", "--format", "{{.ServerVersion}}"], { env: dockerEnvironment(process.env, ""), timeoutMs: 20_000 });
    if (result.code === 0 && result.stdout.trim() !== "") return null;
    return `Docker is not responding: ${(result.stderr || result.stdout).trim().split("\n")[0] ?? "no answer"}`;
  } catch (error) {
    return `Docker is not installed or could not be started: ${error instanceof Error ? error.message : String(error)}`;
  }
}

export function runInService(
  compose: Compose,
  service: string,
  command: string,
  args: readonly string[],
  options: { timeoutMs: number; signal?: AbortSignal | undefined },
): Promise<ServiceRun> {
  return new Promise((resolve) => {
    const child = spawn("docker", composeArguments(compose, "run", "--rm", "-T", service, "sh", "-c", command, "sh", ...args), {
      env: dockerEnvironment(process.env, compose.checkout),
      windowsHide: true,
      shell: false,
    });
    let output = "";
    let timedOut = false;
    let stopped = false;
    const keep = (chunk: string): void => {
      output = (output + chunk).slice(-OUTPUT_TAIL);
    };
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, options.timeoutMs);
    const abort = (): void => {
      stopped = true;
      killTree(child);
    };
    options.signal?.addEventListener("abort", abort, { once: true });
    const finish = (code: number): void => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      resolve({ code, timedOut, stopped, output });
    };
    child.on("error", (error) => {
      keep(`\n${error.message}`);
      finish(-1);
    });
    child.on("close", (code) => finish(code ?? -1));
  });
}

export async function composeDown(compose: Compose): Promise<void> {
  await runCommand("docker", composeArguments(compose, "down", "--remove-orphans"), {
    env: dockerEnvironment(process.env, compose.checkout),
    timeoutMs: 120_000,
  }).catch(() => undefined);
}

export async function runSuite(
  environment: Pick<AgentEnvironment, "service" | "testCommand" | "focusedCommand" | "junitPath">,
  compose: Compose,
  options: { timeoutMs: number; signal?: AbortSignal | undefined; filter?: string | null },
): Promise<SuiteResult> {
  const focused = options.filter != null && options.filter.trim() !== "" && environment.focusedCommand !== null;
  const report = environment.junitPath === null ? null : join(compose.checkout, environment.junitPath);
  if (report !== null) rmSync(report, { force: true });
  const run = await runInService(
    compose,
    environment.service,
    focused ? environment.focusedCommand! : environment.testCommand,
    focused ? [options.filter!.trim()] : [],
    { timeoutMs: options.timeoutMs, signal: options.signal },
  );
  const junit = report !== null && existsSync(report) ? readJUnit(readFileSync(report, "utf8")) : null;
  return { ...run, junit };
}

export function setupMarker(directory: string): string {
  return join(directory, "prepared-at");
}

export function preparedAt(directory: string): string | null {
  const marker = setupMarker(directory);
  return existsSync(marker) ? readFileSync(marker, "utf8").trim() || null : null;
}

export function markPrepared(directory: string, head: string): void {
  writeFileSync(setupMarker(directory), `${head}\n`);
}

export function describeSuite(result: SuiteResult): string {
  const status = result.timedOut ? "timed out" : result.stopped ? "stopped" : `exit code ${result.code}`;
  const junit =
    result.junit === null
      ? ""
      : `\n${result.junit.total} tests, ${result.junit.failing.length} failing${result.junit.failing.length === 0 ? "" : `:\n- ${result.junit.failing.slice(0, 50).join("\n- ")}`}`;
  return `${status}${junit}\n\n--- output (end) ---\n${result.output}`;
}
