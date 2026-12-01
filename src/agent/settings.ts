import type { Database } from "../db/database.ts";
import { getSetting, setSetting } from "../db/store.ts";

export type AgentSettings = {
  binary: string;
  model: string;
  effort: string;
  timeoutMinutes: number;
  rehearsal: boolean;
};

export const TIMEOUT_MIN_MINUTES = 1;
export const TIMEOUT_MAX_MINUTES = 60;

const DEFAULTS: AgentSettings = {
  binary: "",
  model: "opus",
  effort: "high",
  timeoutMinutes: 15,
  rehearsal: true,
};

const KEYS: Record<keyof AgentSettings, string> = {
  binary: "agent_binary",
  model: "agent_model",
  effort: "agent_effort",
  timeoutMinutes: "agent_timeout_minutes",
  rehearsal: "agent_rehearsal",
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
    const normalized = field === "binary" && typeof value === "string" ? value.trim() : value;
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
      return typeof value === "boolean";
  }
}
