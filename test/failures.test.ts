import { describe, expect, it } from "vitest";
import { failureMessage, failureText, unableReason } from "../src/shared/failures.ts";

describe("failures", () => {
  it("says each reason in the interface language, filling in its details", () => {
    const failure = { code: "suite_still_fails" as const, params: { rounds: 2, tests: "a › b" } };

    expect(failureText(failure, "pt-BR")).toBe("A suíte de testes ainda falha depois de 2 tentativas (a › b); nada foi enviado.");
    expect(failureMessage(failure)).toBe("The test suite still fails after 2 attempts (a › b); nothing was pushed.");
  });

  it("names the agent's pass in the interface language", () => {
    expect(failureText({ code: "answer_unreadable", params: { pass: "address" } }, "pt-BR")).toBe("Não deu para ler a resposta do agente na etapa de comentários.");
  });

  it("knows nothing of a code it does not have, so the stored text is shown instead", () => {
    expect(failureText({ code: "gone", params: {} }, "pt-BR")).toBeNull();
    expect(unableReason({ reason: "stored text", code: "gone" }, "pt-BR")).toBe("stored text");
  });
});
