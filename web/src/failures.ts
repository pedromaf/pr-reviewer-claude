import { failureText } from "../../src/shared/failures.ts";
import type { Locale } from "./i18n.ts";

export { unableReason } from "../../src/shared/failures.ts";

type WithFailure = { error: string | null; failure: { code: string; params: Record<string, string | number> } | null };

export function runFailure(run: WithFailure, locale: Locale): string {
  return (run.failure === null ? null : failureText(run.failure, locale)) ?? run.error ?? "";
}
