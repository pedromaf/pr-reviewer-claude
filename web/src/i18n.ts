import { createContext, useContext } from "react";

export type Locale = "en" | "pt-BR";

export const dictionary = {
  en: {
    appTitle: "PR Reviewer",
    tabQueue: "Queue",
    tabActivity: "Activity",
    tabSettings: "Settings",
    refresh: "Refresh",
    lastRun: "Last refreshed",
    never: "never",
    checkedAt: "checked",
    waitingOnMe: "Waiting on me",
    waitingOnAuthor: "Waiting on the author",
    waitingOnOtherReviewer: "Waiting on another reviewer",
    waitingOnBase: "Waiting on the base pull request",
    emptyQueue: "Nothing open. Add a repository in Settings, or refresh.",
    emptyActivity: "Nothing has happened yet.",
    commitsBehind: "{n} behind",
    upToDate: "up to date",
    comments: "{n} open comments",
    reviewers: "Reviewers",
    noVerdict: "no verdict",
    connections: "Connections",
    repositories: "Repositories",
    addConnection: "Add connection",
    addRepository: "Add repository",
    provider: "Provider",
    host: "Host",
    workspace: "Workspace or organisation",
    label: "Name",
    token: "Token",
    tokenHint: "Stored, never shown again",
    identity: "You, on this provider",
    identityUnknown: "Not discovered - pick yourself",
    identityNeedsRepositories: "Add a repository first, then pick yourself here",
    repositoryName: "Repository",
    baseBranch: "Base branch",
    active: "Active",
    remove: "Remove",
    save: "Save",
    connectionCreated: "Connection saved.",
    repositoryCreated: "Repository added.",
    language: "Language",
    theme: "Theme",
    tabNotices: "Notices",
    noticesEmpty: "Nobody is waiting on anything right now.",
    noticesHint: "One message per person, ready to send. Copy and paste it where you talk to them.",
    copy: "Copy",
    copied: "Copied.",
    copyFailed: "The browser would not let me copy.",
    noticeChangesRequested: "I asked for changes and nothing was pushed since.",
    noticeConflict: "It conflicts with {target} and needs a hand from you.",
    noticeDraft: "It is still a draft, so it is not in the review queue.",
    noticeStacked: "It targets {target} rather than {base}, so it is waiting on that one.",
    noticeReviewMine: "Could you take a look when you get a chance?",
    actionApprove: "Approve",
    actionRequestChanges: "Request changes",
    actionMerge: "Merge",
    actionSync: "Sync with base",
    allRepositories: "All repositories",
    actionDone: "Done",
    stateMine: "Mine",
    stateStacked: "Stacked",
    stateBlockedDraft: "Draft",
    stateBlockedConflict: "Conflicted",
    stateAwaitingAuthor: "With the author",
    stateReadyToMerge: "Ready to merge",
    stateOtherReviewer: "Another reviewer",
    stateAwaitingReview: "To review",
    ruleTargetBranch: "Targets {target}, not {base}",
    ruleDraft: "Marked as a draft",
    ruleConflict: "Conflicts with its target branch",
    ruleChangesRequested: "I asked for changes and nothing was pushed since",
    rulePushedAfterReview: "Pushed after my review",
    ruleApprovedAndClean: "Approved and merges cleanly",
    ruleOneReviewer: "{reviewer} already reviewed it",
    ruleUnreviewed: "Nobody has reviewed it",
    ruleMyChangesRequested: "{reviewer} asked for changes",
    ruleMyConflict: "Conflicts with its target branch",
    ruleMyAwaiting: "Waiting on {reviewer}",
    ruleMine: "Mine",
  },
  "pt-BR": {
    appTitle: "PR Reviewer",
    tabQueue: "Fila",
    tabActivity: "Atividade",
    tabSettings: "Configurações",
    refresh: "Atualizar",
    lastRun: "Atualizado",
    never: "nunca",
    checkedAt: "checado",
    waitingOnMe: "Esperando por mim",
    waitingOnAuthor: "Esperando o autor",
    waitingOnOtherReviewer: "Esperando outro revisor",
    waitingOnBase: "Esperando o PR base",
    emptyQueue: "Nada aberto. Adicione um repositório em Configurações, ou atualize.",
    emptyActivity: "Nada aconteceu ainda.",
    commitsBehind: "{n} atrás",
    upToDate: "em dia",
    comments: "{n} comentários abertos",
    reviewers: "Revisores",
    noVerdict: "sem veredito",
    connections: "Conexões",
    repositories: "Repositórios",
    addConnection: "Adicionar conexão",
    addRepository: "Adicionar repositório",
    provider: "Provedor",
    host: "Host",
    workspace: "Workspace ou organização",
    label: "Nome",
    token: "Token",
    tokenHint: "Guardado, nunca mostrado de novo",
    identity: "Você, neste provedor",
    identityUnknown: "Não descoberta - escolha-se",
    identityNeedsRepositories: "Adicione um repositório primeiro, depois escolha-se aqui",
    repositoryName: "Repositório",
    baseBranch: "Branch base",
    active: "Ativo",
    remove: "Remover",
    save: "Salvar",
    connectionCreated: "Conexão salva.",
    repositoryCreated: "Repositório adicionado.",
    language: "Idioma",
    theme: "Tema",
    tabNotices: "Avisos",
    noticesEmpty: "Ninguém está esperando nada agora.",
    noticesHint: "Uma mensagem por pessoa, pronta para enviar. Copie e cole onde você fala com ela.",
    copy: "Copiar",
    copied: "Copiado.",
    copyFailed: "O navegador não deixou copiar.",
    noticeChangesRequested: "Pedi mudanças e nada foi enviado desde então.",
    noticeConflict: "Está conflitando com a {target} e precisa de uma mão sua.",
    noticeDraft: "Ainda está em rascunho, então não entra na fila de revisão.",
    noticeStacked: "Mira a {target} em vez da {base}, então está esperando esse outro.",
    noticeReviewMine: "Consegue dar uma olhada quando puder?",
    actionApprove: "Aprovar",
    actionRequestChanges: "Pedir mudanças",
    actionMerge: "Mergear",
    actionSync: "Sincronizar com a base",
    allRepositories: "Todos os repositórios",
    actionDone: "Feito",
    stateMine: "Meu",
    stateStacked: "Empilhado",
    stateBlockedDraft: "Rascunho",
    stateBlockedConflict: "Conflitado",
    stateAwaitingAuthor: "Com o autor",
    stateReadyToMerge: "Pronto para mergear",
    stateOtherReviewer: "Outro revisor",
    stateAwaitingReview: "A revisar",
    ruleTargetBranch: "Mira {target}, não {base}",
    ruleDraft: "Marcado como rascunho",
    ruleConflict: "Conflita com a branch de destino",
    ruleChangesRequested: "Pedi mudanças e nada foi enviado desde então",
    rulePushedAfterReview: "Enviou commit depois da minha revisão",
    ruleApprovedAndClean: "Aprovado e mergeia limpo",
    ruleOneReviewer: "{reviewer} já revisou",
    ruleUnreviewed: "Ninguém revisou ainda",
    ruleMyChangesRequested: "{reviewer} pediu mudanças",
    ruleMyConflict: "Conflita com a branch de destino",
    ruleMyAwaiting: "Esperando {reviewer}",
    ruleMine: "Meu",
  },
} as const;

export type MessageKey = keyof (typeof dictionary)["en"];

export type Translate = (key: MessageKey, values?: Record<string, string | number>) => string;

export const LocaleContext = createContext<{ locale: Locale; setLocale: (locale: Locale) => void }>({
  locale: "pt-BR",
  setLocale: () => {},
});

export function useTranslate(): { t: Translate; locale: Locale; setLocale: (locale: Locale) => void } {
  const { locale, setLocale } = useContext(LocaleContext);

  const t: Translate = (key, values) => {
    const template: string = dictionary[locale][key] ?? dictionary.en[key] ?? key;
    if (values === undefined) return template;

    return Object.entries(values).reduce(
      (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
      template,
    );
  };

  return { t, locale, setLocale };
}

export function storedLocale(): Locale {
  try {
    const value = window.localStorage.getItem("locale");
    return value === "en" || value === "pt-BR" ? value : "pt-BR";
  } catch {
    return "pt-BR";
  }
}

export function storeLocale(locale: Locale): void {
  try {
    window.localStorage.setItem("locale", locale);
  } catch {
    return;
  }
}
