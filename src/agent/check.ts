import { cleanEnvironment, resolveBinary, type ResolvedBinary } from "./binary.ts";
import { authStatus, claudeVersion, type AuthStatus } from "./cli.ts";

export type AgentProblem = "binary_missing" | "binary_unusable" | "not_logged_in" | "not_subscription" | "login_expiring";

export type AgentCheck = {
  binary: ResolvedBinary | null;
  version: string | null;
  auth: AuthStatus | null;
  problems: AgentProblem[];
};

export type CheckDependencies = {
  resolve?: typeof resolveBinary;
  version?: typeof claudeVersion;
  auth?: typeof authStatus;
  now?: () => number;
};

const EXPIRY_WARNING_MS = 10 * 24 * 60 * 60 * 1000;

export async function checkAgent(configuredBinary: string, dependencies: CheckDependencies = {}): Promise<AgentCheck> {
  const resolve = dependencies.resolve ?? resolveBinary;
  const readVersion = dependencies.version ?? claudeVersion;
  const readAuth = dependencies.auth ?? authStatus;
  const now = dependencies.now ?? Date.now;

  const binary = resolve({ configured: configuredBinary === "" ? null : configuredBinary });
  if (binary === null) return { binary, version: null, auth: null, problems: ["binary_missing"] };

  const env = cleanEnvironment(process.env);
  let version: string | null;
  let auth: AuthStatus;
  try {
    [version, auth] = await Promise.all([readVersion(binary.path, env), readAuth(binary.path, env)]);
  } catch {
    return { binary, version: null, auth: null, problems: ["binary_unusable"] };
  }

  const problems: AgentProblem[] = [];
  if (version === null) problems.push("binary_unusable");
  if (!auth.loggedIn) problems.push("not_logged_in");
  else if (!auth.subscription) problems.push("not_subscription");
  else if (auth.expiresAt !== null && Date.parse(auth.expiresAt) - now() < EXPIRY_WARNING_MS) {
    problems.push("login_expiring");
  }

  return { binary, version, auth, problems };
}
