import { spawn, spawnSync, type ChildProcess } from "node:child_process";

export type CommandResult = {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
};

export type CommandOptions = {
  env: Record<string, string>;
  cwd?: string;
  input?: string;
  timeoutMs?: number;
};

export function runCommand(command: string, args: readonly string[], options: CommandOptions): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args], {
      cwd: options.cwd,
      env: options.env,
      windowsHide: true,
      shell: false,
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => (stdout += chunk));
    child.stderr.on("data", (chunk: string) => (stderr += chunk));

    const timer =
      options.timeoutMs === undefined
        ? null
        : setTimeout(() => {
            timedOut = true;
            killTree(child);
          }, options.timeoutMs);

    child.on("error", (error) => {
      if (timer !== null) clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      if (timer !== null) clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr, timedOut });
    });
    child.stdin.end(options.input ?? "");
  });
}

export function killTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
  } else {
    child.kill("SIGKILL");
  }
}

export type AuthStatus = {
  loggedIn: boolean;
  method: string | null;
  subscription: boolean;
  organization: string | null;
  plan: string | null;
  expiresAt: string | null;
};

export function parseAuthStatus(stdout: string): AuthStatus {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(stdout) as Record<string, unknown>;
  } catch {
    return { loggedIn: false, method: null, subscription: false, organization: null, plan: null, expiresAt: null };
  }

  const text = (key: string): string | null => (typeof parsed[key] === "string" ? (parsed[key] as string) : null);
  const method = text("authMethod");
  return {
    loggedIn: parsed["loggedIn"] === true,
    method,
    subscription: method === "claude.ai" && (text("apiProvider") ?? "firstParty") === "firstParty",
    organization: text("orgName"),
    plan: text("subscriptionType"),
    expiresAt: text("loginExpiresAt"),
  };
}

export async function claudeVersion(executable: string, env: Record<string, string>): Promise<string | null> {
  const result = await runCommand(executable, ["--version"], { env, timeoutMs: 30_000 });
  if (result.code !== 0) return null;
  return /\d+\.\d+\.\d+/.exec(result.stdout)?.[0] ?? null;
}

export async function authStatus(executable: string, env: Record<string, string>): Promise<AuthStatus> {
  const result = await runCommand(executable, ["auth", "status", "--json"], { env, timeoutMs: 30_000 });
  return parseAuthStatus(result.stdout);
}
