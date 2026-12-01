import type { MessageKey } from "./i18n.ts";

export const EVENT_LABEL: Record<string, MessageKey> = {
  discovered: "eventDiscovered",
  head_changed: "eventHeadChanged",
  departed: "eventDeparted",
  approve: "eventApproved",
  request_changes: "eventChangesRequested",
  clear_verdict: "eventVerdictCleared",
  merged: "eventMerged",
  synced: "eventSynced",
};

export const EVENT_COLOR: Record<string, string> = {
  approve: "green",
  merged: "green",
  request_changes: "orange",
  departed: "default",
  synced: "blue",
  head_changed: "purple",
  discovered: "cyan",
};
