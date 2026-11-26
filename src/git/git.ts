import { spawn } from "node:child_process";

export type GitResult = {
  code: number;
  stdout: string;
  stderr: string;
};

export type GitOptions = {
  cwd?: string;
  env?: Record<string, string>;
};

export class GitError extends Error {
  readonly result: GitResult;
  readonly args: readonly string[];

  constructor(args: readonly string[], result: GitResult) {
    super(`git ${args.join(" ")} failed with ${result.code}: ${firstLine(result.stderr || result.stdout)}`);
    this.name = "GitError";
    this.result = result;
    this.args = args;
  }
}

export function runGit(args: readonly string[], options: GitOptions = {}): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", [...args], {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      windowsHide: true,
      shell: false,
    });

    let stdout = "";
    let stderr = "";

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });

    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

export async function git(args: readonly string[], options: GitOptions = {}): Promise<string> {
  const result = await runGit(args, options);
  if (result.code !== 0) {
    throw new GitError(args, result);
  }
  return result.stdout;
}

export function basicAuthEnv(username: string, token: string): Record<string, string> {
  const header = "Authorization: Basic " + Buffer.from(`${username}:${token}`).toString("base64");
  return {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.extraHeader",
    GIT_CONFIG_VALUE_0: header,
    GIT_TERMINAL_PROMPT: "0",
  };
}

function firstLine(text: string): string {
  return text.split("\n", 1)[0]?.trim() ?? "";
}
