import type { Database } from "../db/database.ts";

export type AgentEnvironment = {
  repositoryId: number;
  compose: string;
  service: string;
  setupCommand: string | null;
  setupTriggers: string[];
  testCommand: string;
  focusedCommand: string | null;
  junitPath: string | null;
  instructions: string | null;
  commitName: string | null;
  commitEmail: string | null;
  updatedAt: string;
};

export type EnvironmentInput = Omit<AgentEnvironment, "repositoryId" | "updatedAt">;

type Raw = {
  repository_id: number;
  compose: string;
  service: string;
  setup_command: string | null;
  setup_triggers: string | null;
  test_command: string;
  focused_command: string | null;
  junit_path: string | null;
  instructions: string | null;
  commit_name: string | null;
  commit_email: string | null;
  updated_at: string;
};

export function getEnvironment(db: Database, repositoryId: number): AgentEnvironment | null {
  const raw = db.prepare("SELECT * FROM agent_environment WHERE repository_id = ?").get(repositoryId) as Raw | undefined;
  if (raw === undefined) return null;
  let triggers: string[] = [];
  try {
    const parsed = JSON.parse(raw.setup_triggers ?? "[]") as unknown;
    if (Array.isArray(parsed)) triggers = parsed.filter((item): item is string => typeof item === "string");
  } catch {
    triggers = [];
  }
  return {
    repositoryId: raw.repository_id,
    compose: raw.compose,
    service: raw.service,
    setupCommand: raw.setup_command,
    setupTriggers: triggers,
    testCommand: raw.test_command,
    focusedCommand: raw.focused_command,
    junitPath: raw.junit_path,
    instructions: raw.instructions ?? null,
    commitName: raw.commit_name ?? null,
    commitEmail: raw.commit_email ?? null,
    updatedAt: raw.updated_at,
  };
}

export function saveEnvironment(db: Database, repositoryId: number, input: EnvironmentInput, now: string): AgentEnvironment {
  db.prepare(
    `INSERT INTO agent_environment
       (repository_id, compose, service, setup_command, setup_triggers, test_command, focused_command, junit_path, instructions, commit_name, commit_email, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (repository_id) DO UPDATE SET
       compose = excluded.compose,
       service = excluded.service,
       setup_command = excluded.setup_command,
       setup_triggers = excluded.setup_triggers,
       test_command = excluded.test_command,
       focused_command = excluded.focused_command,
       junit_path = excluded.junit_path,
       instructions = excluded.instructions,
       commit_name = excluded.commit_name,
       commit_email = excluded.commit_email,
       updated_at = excluded.updated_at`,
  ).run(
    repositoryId,
    input.compose,
    input.service,
    input.setupCommand,
    JSON.stringify(input.setupTriggers),
    input.testCommand,
    input.focusedCommand,
    input.junitPath,
    input.instructions,
    input.commitName,
    input.commitEmail,
    now,
  );
  return getEnvironment(db, repositoryId)!;
}

export function deleteEnvironment(db: Database, repositoryId: number): void {
  db.prepare("DELETE FROM agent_environment WHERE repository_id = ?").run(repositoryId);
}

export function readEnvironmentInput(body: Record<string, unknown>): EnvironmentInput | string {
  const text = (key: string): string => (typeof body[key] === "string" ? (body[key] as string).trim() : "");
  const optional = (key: string): string | null => (text(key) === "" ? null : text(key));
  const compose = typeof body["compose"] === "string" ? (body["compose"] as string) : "";
  if (compose.trim() === "") return "compose is required.";
  if (text("service") === "") return "service is required.";
  if (text("testCommand") === "") return "testCommand is required.";
  if (text("commitName") === "" || text("commitName").length > 200 || /[\r\n<>]/.test(text("commitName"))) {
    return "commitName is required and cannot hold line breaks or angle brackets.";
  }
  if (!/^[^\s@<>]+@[^\s@<>]+$/.test(text("commitEmail"))) return "commitEmail must be an e-mail address.";
  const triggers = Array.isArray(body["setupTriggers"])
    ? (body["setupTriggers"] as unknown[]).filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter((item) => item !== "")
    : [];
  const junit = optional("junitPath");
  if (junit !== null && (junit.startsWith("/") || /^[a-zA-Z]:/.test(junit) || junit.split(/[\\/]/).includes(".."))) {
    return "junitPath must be a path inside the checkout.";
  }
  return {
    compose,
    service: text("service"),
    setupCommand: optional("setupCommand"),
    setupTriggers: triggers,
    testCommand: text("testCommand"),
    focusedCommand: optional("focusedCommand"),
    junitPath: junit,
    instructions: typeof body["instructions"] === "string" && body["instructions"].trim() !== "" ? body["instructions"].trim() : null,
    commitName: text("commitName"),
    commitEmail: text("commitEmail"),
  };
}
