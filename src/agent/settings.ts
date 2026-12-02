import type { Database } from "../db/database.ts";
import { getSetting, setSetting } from "../db/store.ts";

export type AgentSettings = {
  binary: string;
  model: string;
  effort: string;
  timeoutMinutes: number;
  rehearsal: boolean;
  authorRehearsal: boolean;
  authorTimeoutMinutes: number;
  testTimeoutMinutes: number;
  commitName: string;
  commitEmail: string;
};

export const TIMEOUT_MIN_MINUTES = 1;
export const TIMEOUT_MAX_MINUTES = 60;

export const AUTHOR_TIMEOUT_MAX_MINUTES = 180;

export const TEST_TIMEOUT_MAX_MINUTES = 120;

const DEFAULTS: AgentSettings = {
  binary: "",
  model: "opus",
  effort: "high",
  timeoutMinutes: 15,
  rehearsal: true,
  authorRehearsal: true,
  authorTimeoutMinutes: 45,
  testTimeoutMinutes: 20,
  commitName: "",
  commitEmail: "",
};

const KEYS: Record<keyof AgentSettings, string> = {
  binary: "agent_binary",
  model: "agent_model",
  effort: "agent_effort",
  timeoutMinutes: "agent_timeout_minutes",
  rehearsal: "agent_rehearsal",
  authorRehearsal: "author_rehearsal",
  authorTimeoutMinutes: "author_timeout_minutes",
  testTimeoutMinutes: "author_test_timeout_minutes",
  commitName: "author_commit_name",
  commitEmail: "author_commit_email",
};

export function readAgentSettings(db: Database): AgentSettings {
  const stored = (key: keyof AgentSettings): unknown => {
    const raw = getSetting(db, KEYS[key]);
    if (raw === null) return undefined;
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return undefined;
    }
  };

  const settings = { ...DEFAULTS };
  for (const key of Object.keys(DEFAULTS) as (keyof AgentSettings)[]) {
    const value = stored(key);
    if (validField(key, value)) (settings as Record<string, unknown>)[key] = value;
  }
  return settings;
}

export function writeAgentSettings(
  db: Database,
  changes: Record<string, unknown>,
  now: string,
): { settings: AgentSettings } | { error: string } {
  const accepted: Partial<Record<keyof AgentSettings, unknown>> = {};
  for (const [key, value] of Object.entries(changes)) {
    if (!(key in KEYS)) return { error: `Unknown agent setting ${key}.` };
    const field = key as keyof AgentSettings;
    const normalized = ["binary", "commitName", "commitEmail"].includes(field) && typeof value === "string" ? value.trim() : value;
    if (!validField(field, normalized)) return { error: `That value is not valid for ${key}.` };
    accepted[field] = normalized;
  }

  for (const [key, value] of Object.entries(accepted)) {
    setSetting(db, KEYS[key as keyof AgentSettings], JSON.stringify(value), now);
  }
  return { settings: readAgentSettings(db) };
}

function validField(key: keyof AgentSettings, value: unknown): boolean {
  switch (key) {
    case "binary":
      return typeof value === "string" && value.length <= 1024;
    case "model":
      return typeof value === "string" && /^[A-Za-z0-9._\[\]-]{1,200}$/.test(value);
    case "effort":
      return typeof value === "string" && /^[a-z]{1,20}$/.test(value);
    case "timeoutMinutes":
      return Number.isInteger(value) && (value as number) >= TIMEOUT_MIN_MINUTES && (value as number) <= TIMEOUT_MAX_MINUTES;
    case "rehearsal":
    case "authorRehearsal":
      return typeof value === "boolean";
    case "authorTimeoutMinutes":
      return Number.isInteger(value) && (value as number) >= TIMEOUT_MIN_MINUTES && (value as number) <= AUTHOR_TIMEOUT_MAX_MINUTES;
    case "testTimeoutMinutes":
      return Number.isInteger(value) && (value as number) >= TIMEOUT_MIN_MINUTES && (value as number) <= TEST_TIMEOUT_MAX_MINUTES;
    case "commitName":
      return typeof value === "string" && value.length <= 200 && !/[\r\n<>]/.test(value);
    case "commitEmail":
      return typeof value === "string" && (value === "" || /^[^\s@<>]+@[^\s@<>]+$/.test(value));
  }
}
