import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

import { killTree } from "./cli.ts";
import type { Profile } from "./invocation.ts";
import { initViolation, parseLine, type AgentEvent, type ResultEvent } from "./stream.ts";

export type RunStatus = "done" | "failed" | "stopped" | "paused" | "timed_out" | "refused";

export type RunOutcome = {
  status: RunStatus;
  result: ResultEvent | null;
  error: string | null;
};

export type RunOptions = {
  command: string;
  args: readonly string[];
  cwd: string;
  env: Record<string, string>;
  prompt: string;
  timeoutMs: number;
  signal?: AbortSignal;
  onEvent?: (event: AgentEvent) => void;
  profile?: Profile;
};

const STDERR_TAIL = 2000;

export function runAgent(options: RunOptions): Promise<RunOutcome> {
  return new Promise((resolve) => {
    const child = spawn(options.command, [...options.args], {
      cwd: options.cwd,
      env: options.env,
      windowsHide: true,
      shell: false,
    });

    let ending: { status: RunStatus; error: string | null } | null = null;
    let result: ResultEvent | null = null;
    let stderr = "";

    const end = (status: RunStatus, error: string | null): void => {
      if (ending !== null) return;
      ending = { status, error };
      killTree(child);
    };

    const timer = setTimeout(
      () => end("timed_out", `stopped after ${Math.round(options.timeoutMs / 60_000)} minutes`),
      options.timeoutMs,
    );
    const abort = (): void => end(options.signal?.reason === "pause" ? "paused" : "stopped", null);
    if (options.signal?.aborted) abort();
    options.signal?.addEventListener("abort", abort, { once: true });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_TAIL);
    });

    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      if (ending !== null) return;
      for (const event of parseLine(line)) {
        if (event.kind === "init") {
          const violation = initViolation(event, options.profile);
          if (violation !== null) {
            end("refused", violation);
            return;
          }
        }
        if (event.kind === "result") result = event;
        options.onEvent?.(event);
      }
    });

    let finished = false;
    const finish = (code: number | null, failure: string | null): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      const settled = ending as { status: RunStatus; error: string | null } | null;
      if (settled !== null) {
        resolve({ status: settled.status, result, error: settled.error });
        return;
      }
      if (failure !== null) {
        resolve({ status: "failed", result, error: failure });
        return;
      }
      if (result === null) {
        resolve({ status: "failed", result, error: describeExit(code, stderr) });
        return;
      }
      const final: ResultEvent = result;
      resolve(
        final.isError
          ? { status: "failed", result, error: final.text ?? final.subtype ?? describeExit(code, stderr) }
          : { status: "done", result, error: null },
      );
    };

    let streamClosed = false;
    let exit: { code: number | null } | null = null;
    const settle = (): void => {
      if (streamClosed && exit !== null) finish(exit.code, null);
    };
    lines.on("close", () => {
      streamClosed = true;
      settle();
    });
    child.on("close", (code) => {
      exit = { code };
      settle();
    });
    child.on("error", (error) => {
      lines.close();
      finish(null, error.message);
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(options.prompt);
  });
}

function describeExit(code: number | null, stderr: string): string {
  const detail = stderr.trim().split(/\r?\n/).filter(Boolean).at(-1);
  return `claude ended with code ${code ?? "unknown"} and no result${detail === undefined ? "" : `: ${detail}`}`;
}
