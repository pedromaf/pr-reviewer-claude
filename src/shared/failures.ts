export type FailureLocale = "en" | "pt-BR";

export type FailureParams = Record<string, string | number>;

const CATALOG = {
  paused: { en: "Paused.", "pt-BR": "Pausado." },
  stopped: { en: "Stopped.", "pt-BR": "Parado." },
  app_stopped: {
    en: "The app was closed while this run was queued or running.",
    "pt-BR": "O app foi fechado com esta execução na fila ou rodando.",
  },
  unexpected: { en: "Unexpected error: {detail}", "pt-BR": "Erro inesperado: {detail}" },
  pr_not_open: { en: "The pull request is no longer open.", "pt-BR": "O PR não está mais aberto." },
  model_unavailable: {
    en: "The model chosen for the agents is not available. Pick another in Settings → Agent.",
    "pt-BR": "O modelo escolhido para os agentes não está disponível. Escolha outro em Configurações → Agente.",
  },
  effort_unavailable: {
    en: "The effort chosen for the agents is not available for this model. Pick another in Settings → Agent.",
    "pt-BR": "O esforço escolhido para os agentes não está disponível para este modelo. Escolha outro em Configurações → Agente.",
  },
  claude_not_found: {
    en: "Claude Code was not found. Check it in Settings → Agent → Test.",
    "pt-BR": "O Claude Code não foi encontrado. Confira em Configurações → Agente → Testar.",
  },
  claude_not_ready: {
    en: "Claude Code is not ready ({problems}). Check it in Settings → Agent → Test.",
    "pt-BR": "O Claude Code não está pronto ({problems}). Confira em Configurações → Agente → Testar.",
  },
  unknown_connection: {
    en: "The connection of this repository is gone or has no token.",
    "pt-BR": "A conexão deste repositório não existe mais ou está sem token.",
  },
  agent_failed: { en: "The agent stopped with an error in the {pass} pass: {detail}", "pt-BR": "O agente parou com erro na etapa de {pass}: {detail}" },
  answer_unreadable: {
    en: "The agent's answer in the {pass} pass could not be read.",
    "pt-BR": "Não deu para ler a resposta do agente na etapa de {pass}.",
  },
  not_awaiting_review: {
    en: "The pull request is not waiting for review anymore.",
    "pt-BR": "O PR não está mais aguardando revisão.",
  },
  head_not_in_mirror: {
    en: "The latest commit of the pull request has not reached the local copy yet. Refresh and run again.",
    "pt-BR": "O último commit do PR ainda não chegou à cópia local. Atualize e rode de novo.",
  },
  review_conflict: {
    en: "The pull request conflicts with its target branch, and a pull request with conflicts is not reviewed.",
    "pt-BR": "O PR conflita com a branch de destino, e PR com conflito não é revisado.",
  },
  revised_review_gone: { en: "The review being revised no longer exists.", "pt-BR": "A revisão que estava sendo refeita não existe mais." },
  reviewed_commit_gone: {
    en: "The commit reviewed before is no longer in the local copy.",
    "pt-BR": "O commit revisado antes não está mais na cópia local.",
  },
  closed_during_review: {
    en: "The pull request was closed during the review; nothing was posted.",
    "pt-BR": "O PR foi fechado durante a revisão; nada foi publicado.",
  },
  commits_during_review: {
    en: "New commits arrived during the review; nothing was posted. Run it again.",
    "pt-BR": "Chegaram commits novos durante a revisão; nada foi publicado. Rode de novo.",
  },
  slot_taken: {
    en: "{reviewer} reviewed this pull request first, and that filled the repository's reviewer limit. Nothing was posted.",
    "pt-BR": "{reviewer} revisou este PR antes, e com isso o limite de revisores do repositório foi atingido. Nada foi publicado.",
  },
  review_unclear: {
    en: "The agent could not finish this review, so nothing was posted: {reason}",
    "pt-BR": "O agente não conseguiu concluir esta revisão, então nada foi publicado: {reason}",
  },
  review_text_missing: {
    en: "The agent asked for changes without a review text that passed the check, and this provider needs one. Nothing was posted; run it again.",
    "pt-BR": "O agente pediu mudanças sem um texto de revisão que passasse na conferência, e este provedor exige esse texto. Nada foi publicado; rode de novo.",
  },
  verdict_not_applied: { en: "The verdict was not applied: {detail}", "pt-BR": "O veredito não foi aplicado: {detail}" },
  comments_not_posted: { en: "{count} comment(s) could not be posted.", "pt-BR": "{count} comentário(s) não puderam ser publicados." },
  not_mine: { en: "This is not my pull request.", "pt-BR": "Este PR não é seu." },
  draft: { en: "The pull request is a draft.", "pt-BR": "O PR está em draft." },
  fork: {
    en: "The pull request comes from a fork, and the author agent only pushes to branches of this repository.",
    "pt-BR": "O PR vem de um fork, e o agente autor só dá push em branches deste repositório.",
  },
  no_environment: {
    en: "This repository has no author agent environment. Set it up in Rules → Author agent environment.",
    "pt-BR": "Este repositório não tem ambiente do agente autor. Configure em Regras → Ambiente do agente.",
  },
  no_commit_identity: {
    en: "The commit identity of this repository is not set. Fill it in Rules → Author agent environment.",
    "pt-BR": "Falta a identidade dos commits deste repositório. Preencha em Regras → Ambiente do agente.",
  },
  docker_unavailable: {
    en: "Docker is not available, and the author agent only runs code inside it: {detail}",
    "pt-BR": "O Docker não está disponível, e o agente autor só roda código dentro dele: {detail}",
  },
  environment_checks: {
    en: "The agent environment does not pass the safety checks: {problems}",
    "pt-BR": "O ambiente do agente não passa nas travas de segurança: {problems}",
  },
  base_merge_failed: { en: "Merging the base branch failed: {detail}", "pt-BR": "O merge da branch de destino falhou: {detail}" },
  setup_failed: {
    en: "Preparing the environment ({command}) failed with exit code {code}. End of the output: {output}",
    "pt-BR": "A preparação do ambiente ({command}) falhou com código {code}. Fim da saída: {output}",
  },
  setup_timeout: {
    en: "Preparing the environment ({command}) ran out of time. Raise the limit per test command in Settings → Agent.",
    "pt-BR": "A preparação do ambiente ({command}) estourou o tempo. Aumente o tempo máximo por comando de teste em Configurações → Agente.",
  },
  baseline_timeout: {
    en: "The test suite ran out of time before any change. Raise the limit per test command in Settings → Agent.",
    "pt-BR": "A suíte de testes estourou o tempo antes de qualquer mudança. Aumente o tempo máximo por comando de teste em Configurações → Agente.",
  },
  baseline_failing_without_junit: {
    en: "The test suite already fails on this pull request before any change by the agent, and no JUnit report is set for this repository. Without the report the app cannot tell the tests that already failed from the ones the agent would break, so the agent does not touch the pull request. Set the report path in Rules → Author agent environment and run it again.",
    "pt-BR":
      "A suíte de testes já falha neste PR antes de qualquer mudança do agente, e este repositório não tem o Relatório JUnit configurado. Sem o relatório, o app não consegue separar os testes que já falhavam dos que o agente quebraria, então o agente não mexe no PR. Configure o caminho do relatório em Regras → Ambiente do agente e rode de novo.",
  },
  markers_remain: { en: "Conflict markers remain in {files}.", "pt-BR": "Sobraram marcadores de conflito em {files}." },
  suite_still_fails: {
    en: "The test suite still fails after {rounds} attempts ({tests}); nothing was pushed.",
    "pt-BR": "A suíte de testes ainda falha depois de {rounds} tentativas ({tests}); nada foi enviado.",
  },
  nothing_to_publish: { en: "This run has nothing to publish.", "pt-BR": "Esta execução não tem nada para publicar." },
  closed_nothing_pushed: { en: "The pull request was closed; nothing was pushed.", "pt-BR": "O PR foi fechado; nada foi enviado." },
  branch_moved: {
    en: "The branch moved since the agent started; nothing was pushed. Run it again.",
    "pt-BR": "A branch mudou desde que o agente começou; nada foi enviado. Rode de novo.",
  },
  replies_not_posted: { en: "{count} reply(ies) could not be posted.", "pt-BR": "{count} resposta(s) não puderam ser publicadas." },
  unknown_run: { en: "This run no longer exists.", "pt-BR": "Esta execução não existe mais." },
  not_publishable: { en: "This review cannot be published.", "pt-BR": "Esta revisão não pode ser publicada." },
  decide_every_comment: { en: "Approve or reject every comment first.", "pt-BR": "Aprove ou rejeite todos os comentários antes." },
  review_text_required: {
    en: "Write the review text first: this provider needs it to ask for changes.",
    "pt-BR": "Escreva o texto da revisão antes: este provedor exige texto para pedir mudanças.",
  },
  already_published: { en: "This run was already published.", "pt-BR": "Esta execução já foi publicada." },
  author_not_publishable: {
    en: "Only a run waiting for you or a finished rehearsal can be published.",
    "pt-BR": "Só dá para publicar uma execução que espera por você ou um ensaio concluído.",
  },
  decide_every_reply: { en: "Decide every reply first.", "pt-BR": "Decida todas as respostas antes." },
} as const satisfies Record<string, Record<FailureLocale, string>>;

const PASSES: Record<string, Record<FailureLocale, string>> = {
  review: { en: "review", "pt-BR": "revisão" },
  verify: { en: "check", "pt-BR": "conferência" },
  revise: { en: "revision", "pt-BR": "revisão da revisão" },
  conflict: { en: "conflict", "pt-BR": "conflito" },
  address: { en: "comments", "pt-BR": "comentários" },
  fix: { en: "fix", "pt-BR": "correção" },
};

export type FailureCode = keyof typeof CATALOG;

export type Failure = { code: FailureCode; params: FailureParams };

export function failureText(failure: { code: string; params?: FailureParams | null }, locale: FailureLocale): string | null {
  const entry = (CATALOG as Record<string, Record<FailureLocale, string>>)[failure.code];
  if (entry === undefined) return null;
  return Object.entries(failure.params ?? {}).reduce((text, [name, value]) => {
    const shown = name === "pass" ? (PASSES[String(value)]?.[locale] ?? String(value)) : String(value);
    return text.replaceAll(`{${name}}`, shown);
  }, entry[locale]);
}

export function unableReason(detail: Record<string, string | number>, locale: FailureLocale): string {
  const code = detail["code"];
  if (typeof code === "string") {
    let params: Record<string, string | number> = {};
    try {
      params = JSON.parse(String(detail["params"] ?? "{}")) as Record<string, string | number>;
    } catch {
      params = {};
    }
    const text = failureText({ code, params }, locale);
    if (text !== null) return text;
  }
  return detail["reason"] === undefined ? "" : String(detail["reason"]);
}

export function failureMessage(failure: Failure): string {
  return failureText(failure, "en") ?? failure.code;
}
