import { describe, expect, it } from "vitest";

import { eventSummary, type SummarySource } from "./eventSummary.ts";
import { dictionary, type MessageKey, type Translate } from "./i18n.ts";

const t: Translate = (key: MessageKey, values = {}) =>
  Object.entries(values).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), dictionary["pt-BR"][key] as string);

const summary = (event: Partial<SummarySource> & { type: string }): string | null =>
  eventSummary({ detail: null, sourceBranch: "feature", targetBranch: "main", ...event }, t);

describe("eventSummary", () => {
  it("says what the reviewer agent posted, apart from its thread replies", () => {
    expect(summary({ type: "commented", detail: JSON.stringify({ comments: 2, replies: 1 }) })).toBe("Publicou 2 comentários novos e 1 resposta em thread.");
    expect(summary({ type: "commented", detail: JSON.stringify({ comments: 1, replies: 0 }) })).toBe("Publicou 1 comentário novo.");
  });

  it("says that someone commented or replied on the provider, without inventing a count", () => {
    expect(summary({ type: "commented", detail: JSON.stringify({ observed: true }) })).toBe("Comentou ou respondeu no PR.");
  });

  it("says how the author agent answered the threads", () => {
    expect(summary({ type: "commented", detail: JSON.stringify({ replies: 3, fixed: 2, disagree: 1 }) })).toBe("Respondeu 3 threads (corrigidos: 2, discordando: 1).");
  });

  it("says what a push from the author agent did", () => {
    expect(summary({ type: "pushed", detail: JSON.stringify({ commits: 7, mergedBase: true, conflict: true }) })).toBe("Enviou 7 commits. Mergeou a base e resolveu o conflito.");
    expect(summary({ type: "pushed", detail: JSON.stringify({ commits: 1, mergedBase: false, conflict: false }) })).toBe("Enviou 1 commit.");
  });

  it("names the commit and the target where it matters", () => {
    expect(summary({ type: "request_changes", detail: JSON.stringify({ head: "abc12345" }) })).toBe("Pediu mudanças no commit abc12345.");
    expect(summary({ type: "merged", detail: JSON.stringify({ strategy: "squash" }) })).toBe(`Mergeou o PR em main (${dictionary["pt-BR"].strategySquash}).`);
    expect(summary({ type: "synced", detail: JSON.stringify({ commit: "fb8bbf92" }) })).toBe("Mergeou main na branch do PR (commit fb8bbf92).");
    expect(summary({ type: "departed", detail: "merged" })).toBe("Mergeado em main.");
    expect(summary({ type: "discovered" })).toBe("Entrou na lista de PRs abertos (feature → main).");
  });

  it("still reads what older events stored", () => {
    expect(summary({ type: "commented", detail: "5" })).toBe("Publicou 5 comentários ou respostas.");
    expect(summary({ type: "pushed", detail: "7" })).toBe("Enviou 7 commits.");
    expect(summary({ type: "synced", detail: "fb8bbf92" })).toBe("Mergeou main na branch do PR (commit fb8bbf92).");
    expect(summary({ type: "approve" })).toBe("Aprovou o PR.");
  });
});
