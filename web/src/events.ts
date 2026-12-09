import type { MessageKey } from "./i18n.ts";

export function eventType(event: { type: string; detail: string | null }): string {
  return event.type === "departed" && (event.detail === "merged" || event.detail === "closed") ? event.detail : event.type;
}

export function eventDetail(event: { type: string; detail: string | null }): string | null {
  return eventType(event) === event.type ? event.detail : null;
}

export const EVENT_LABEL: Record<string, MessageKey> = {
  discovered: "eventDiscovered",
  head_changed: "eventHeadChanged",
  departed: "eventDeparted",
  approve: "eventApproved",
  request_changes: "eventChangesRequested",
  clear_verdict: "eventVerdictCleared",
  merged: "eventMerged",
  closed: "eventClosed",
  synced: "eventSynced",
  commented: "eventCommented",
  pushed: "eventPushed",
};

export const EVENT_COLOR: Record<string, string> = {
  approve: "green",
  merged: "green",
  closed: "red",
  request_changes: "orange",
  departed: "default",
  synced: "blue",
  head_changed: "purple",
  discovered: "cyan",
  commented: "geekblue",
  pushed: "purple",
};
