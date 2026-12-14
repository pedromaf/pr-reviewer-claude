import { useState } from "react";
import type { ReactElement } from "react";
import { Alert, Avatar, Badge, Card, Empty, Flex, Space, Table, Tabs, Tag, Tooltip, Typography, theme } from "antd";
import type { ColumnsType } from "antd/es/table";

import type { Classification, QueueItem, QueueState, WaitingOn } from "./api.ts";
import { RowAgent } from "./AgentPanel.tsx";
import { useTranslate, type MessageKey, type Translate } from "./i18n.ts";

const ORDER: QueueState[] = [
  "awaiting_review",
  "ready_to_merge",
  "mine",
  "awaiting_author",
  "blocked_conflict",
  "other_reviewer",
  "not_requested",
  "stacked",
];

export const STATE_LABEL: Record<QueueState, MessageKey> = {
  awaiting_review: "stateAwaitingReview",
  ready_to_merge: "stateReadyToMerge",
  mine: "stateMine",
  awaiting_author: "stateAwaitingAuthor",
  blocked_conflict: "stateBlockedConflict",
  blocked_draft: "stateBlockedDraft",
  other_reviewer: "stateOtherReviewer",
  not_requested: "stateNotRequested",
  stacked: "stateStacked",
};

export const STATE_COLOR: Record<QueueState, string> = {
  awaiting_review: "blue",
  ready_to_merge: "green",
  mine: "purple",
  awaiting_author: "default",
  blocked_conflict: "red",
  blocked_draft: "default",
  other_reviewer: "default",
  not_requested: "default",
  stacked: "orange",
};

const MINE_TABS: { rule: string; label: MessageKey; color: string }[] = [
  { rule: "my_pull_request_changes_requested", label: "tabMyChangesRequested", color: "orange" },
  { rule: "my_pull_request_commented", label: "tabMyCommented", color: "gold" },
  { rule: "my_pull_request_conflict", label: "tabMyConflict", color: "red" },
  { rule: "my_pull_request_changes_sent", label: "tabMyChangesSent", color: "blue" },
  { rule: "my_pull_request_awaiting_review", label: "tabMyAwaiting", color: "default" },
  { rule: "my_pull_request_approved", label: "tabMyApproved", color: "green" },
  { rule: "my_pull_request_no_reviewer", label: "tabMyNoReviewer", color: "purple" },
];

const NEEDS_YOU_TAB = "needs_you";

const TABS: { key: string; label: MessageKey; color: string }[] = [
  { key: NEEDS_YOU_TAB, label: "tabNeedsYou", color: "gold" },
  ...ORDER.filter((state) => state !== "mine").map((state) => ({ key: state as string, label: STATE_LABEL[state], color: STATE_COLOR[state] })),
  ...MINE_TABS.map((tab) => ({ key: tab.rule, label: tab.label, color: tab.color })),
];

const AUTHOR_WORK = new Set(["my_pull_request_changes_requested", "my_pull_request_commented", "my_pull_request_conflict"]);

export function authorHasWork(item: QueueItem): boolean {
  if (item.classification.state !== "mine" || item.draft || item.fork) return false;
  const behind = item.conflict === "clean" && (item.commitsBehind ?? 0) > 0 && item.policies.baseSync !== "off";
  return AUTHOR_WORK.has(item.classification.rule) || behind;
}

export function reviewable(item: QueueItem): boolean {
  return item.classification.state === "awaiting_review" || item.classification.state === "not_requested";
}

function tabOf(item: QueueItem): string {
  if (item.needsYou) return NEEDS_YOU_TAB;
  if (item.classification.state !== "mine") return item.classification.state;
  return MINE_TABS.some((tab) => tab.rule === item.classification.rule) ? item.classification.rule : "my_pull_request_no_reviewer";
}

export const WAITING_LABEL: Record<WaitingOn, MessageKey> = {
  me: "waitingOnMe",
  author: "waitingOnAuthor",
  other_reviewer: "waitingOnOtherReviewer",
  base_pull_request: "waitingOnBase",
};

const RULE_LABEL: Record<string, MessageKey> = {
  target_branch: "ruleTargetBranch",
  draft: "ruleDraft",
  conflict: "ruleConflict",
  changes_requested: "ruleChangesRequested",
  pushed_after_review: "rulePushedAfterReview",
  replied_after_review: "ruleRepliedAfterReview",
  author_working: "ruleAuthorWorking",
  approved_and_clean: "ruleApprovedAndClean",
  reviewer_limit: "ruleOneReviewer",
  unreviewed: "ruleUnreviewed",
  more_reviewers_needed: "ruleMoreReviewers",
  not_requested: "ruleNotRequested",
  my_pull_request_changes_requested: "ruleMyChangesRequested",
  my_pull_request_commented: "ruleMyCommented",
  my_pull_request_conflict: "ruleMyConflict",
  my_pull_request_changes_sent: "ruleMyChangesSent",
  my_pull_request_awaiting_review: "ruleMyAwaiting",
  my_pull_request_approved: "ruleMyApproved",
  my_pull_request_no_reviewer: "ruleMyNoReviewer",
};

export function reason(classification: Classification, t: Translate): string {
  const key = RULE_LABEL[classification.rule];
  return key === undefined ? classification.rule : t(key, classification.detail ?? undefined);
}

export function Queue({
  items,
  error,
  emptyText,
  onOpen,
  agent,
}: {
  items: QueueItem[];
  error: string | null;
  emptyText: string;
  onOpen: (item: QueueItem) => void;
  agent?: AgentColumn;
}): ReactElement {
  const { t } = useTranslate();
  const { token } = theme.useToken();
  const [chosen, setChosen] = useState<string | undefined>();

  if (items.length === 0) {
    return (
      <Space direction="vertical" style={{ width: "100%" }} size="middle">
        {error !== null ? <Alert type="error" message={error} showIcon /> : null}
        <Empty description={emptyText} />
      </Space>
    );
  }

  const groups = TABS.map((tab) => ({
    ...tab,
    rows: items.filter((item) => tabOf(item) === tab.key),
  })).filter((group) => group.rows.length > 0);

  const active = groups.some((group) => group.key === chosen) ? chosen : groups[0]?.key;

  return (
    <Space direction="vertical" style={{ width: "100%" }} size="middle">
      {error !== null ? <Alert type="error" message={error} showIcon /> : null}

      <Card size="small" styles={{ body: { paddingBlockStart: 0 } }}>
        <Tabs
          activeKey={active}
          onChange={(key) => setChosen(key)}
          items={groups.map((group) => ({
            key: group.key,
            label: (
              <Space size={8}>
                <Tag color={group.color} style={{ marginInlineEnd: 0 }}>
                  {t(group.label)}
                </Tag>
                <Badge
                  count={group.rows.length}
                  showZero
                  style={{ backgroundColor: token.colorFillSecondary, color: token.colorText, boxShadow: "none" }}
                />
              </Space>
            ),
            children: (
              <Table<QueueItem>
                rowKey={(item) => `${item.repositoryId}#${item.number}`}
                dataSource={group.rows}
                columns={columns(t, token.colorTextTertiary, agentFor(agent, group.rows))}
                pagination={false}
                size="small"
                onRow={(item) => ({ onClick: () => onOpen(item), style: { cursor: "pointer" } })}
              />
            ),
          }))}
        />
      </Card>
    </Space>
  );
}

function agentFor(agent: AgentColumn | undefined, rows: QueueItem[]): AgentColumn | undefined {
  if (agent === undefined) return undefined;
  return rows.some((item) => eligibleFor(agent, item) || agent.position(item) !== null) ? agent : undefined;
}

function eligibleFor(agent: AgentColumn, item: QueueItem): boolean {
  return agent.eligible?.(item) ?? reviewable(item);
}

export type AgentColumn = {
  eligible?: (item: QueueItem) => boolean;
  label?: MessageKey;
  position: (item: QueueItem) => "running" | "paused" | number | null;
  onReview: (item: QueueItem) => void;
  onStop: (item: QueueItem) => void;
};

function columns(t: Translate, muted: string, agent?: AgentColumn): ColumnsType<QueueItem> {
  return [
    {
      title: t("columnPullRequest"),
      dataIndex: "number",
      width: "22%",
      minWidth: 170,
      render: (_value, item) => (
        <Flex vertical gap={2}>
          <Typography.Text strong>
            {item.repository} #{item.number}
          </Typography.Text>
          <Typography.Text style={{ fontSize: 12 }}>{item.author}</Typography.Text>
          <Typography.Text
            style={{ fontSize: 12, color: muted }}
            ellipsis={{ tooltip: `${item.sourceBranch} → ${item.targetBranch}` }}
          >
            {item.sourceBranch} → {item.targetBranch}
          </Typography.Text>
        </Flex>
      ),
    },
    {
      title: t("columnTitle"),
      dataIndex: "title",
      width: "30%",
      minWidth: 200,
      render: (_value, item) => <Typography.Text>{item.title}</Typography.Text>,
    },
    {
      title: t("columnWaitingOn"),
      dataIndex: ["classification", "waitingOn"],
      width: "18%",
      minWidth: 140,
      responsive: ["md"],
      render: (_value, item) => (
        <Flex vertical gap={2}>
          <Typography.Text>{t(WAITING_LABEL[item.classification.waitingOn])}</Typography.Text>
          <Typography.Text style={{ fontSize: 12, color: muted }}>
            {reason(item.classification, t)}
          </Typography.Text>
        </Flex>
      ),
    },
    {
      title: t("columnGit"),
      dataIndex: "conflict",
      width: "14%",
      minWidth: 110,
      responsive: ["md"],
      render: (_value, item) => <GitState item={item} t={t} muted={muted} />,
    },
    {
      title: t("reviewers"),
      dataIndex: "reviewers",
      width: "10%",
      minWidth: 80,
      responsive: ["lg"],
      render: (_value, item) => <Reviewers item={item} t={t} />,
    },
    ...(agent === undefined
      ? []
      : [
          {
            title: t("agentSection"),
            key: "agent",
            width: "11%",
            minWidth: 120,
            align: "center" as const,
            render: (_value: unknown, item: QueueItem) => (
              <RowAgent
                eligible={eligibleFor(agent, item)}
                {...(agent.label === undefined ? {} : { label: agent.label })}
                position={agent.position(item)}
                onReview={() => agent.onReview(item)}
                onStop={() => agent.onStop(item)}
              />
            ),
          },
        ]),
  ];
}

export function GitState({ item, t, muted }: { item: QueueItem; t: Translate; muted: string }): ReactElement {
  const badge =
    item.conflict === "conflict"
      ? { color: "red" as const, label: t("gitConflict") }
      : item.conflict === "clean"
        ? { color: "green" as const, label: t("gitClean") }
        : { color: "default" as const, label: t("gitUnknown") };

  const behind =
    item.commitsBehind === null
      ? null
      : item.commitsBehind === 0
        ? t("upToDate")
        : t("commitsBehind", { n: item.commitsBehind });

  return (
    <Flex vertical gap={2}>
      <Tag color={badge.color} style={{ marginInlineEnd: 0, width: "fit-content" }}>
        {badge.label}
      </Tag>
      <Typography.Text style={{ fontSize: 12, color: muted }}>
        {[behind, item.checkedAt === null ? null : new Date(item.checkedAt).toLocaleTimeString()]
          .filter((part) => part !== null)
          .join(" · ")}
      </Typography.Text>
    </Flex>
  );
}

function Reviewers({ item, t }: { item: QueueItem; t: Translate }): ReactElement {
  if (item.reviewers.length === 0 && item.openComments === 0) {
    return <Typography.Text type="secondary">—</Typography.Text>;
  }

  return (
    <Flex gap={6} align="center" wrap>
      <Avatar.Group max={{ count: 4 }} size="small">
        {item.reviewers.map((reviewer) => (
          <Tooltip
            key={reviewer.userRef}
            title={`${reviewer.name ?? reviewer.userRef} — ${
              reviewer.verdict === null ? t("noVerdict") : t(verdictLabel(reviewer.verdict))
            }`}
          >
            <Avatar size="small" style={{ backgroundColor: verdictColor(reviewer.verdict) }}>
              {initials(reviewer.name ?? reviewer.userRef)}
            </Avatar>
          </Tooltip>
        ))}
      </Avatar.Group>
      {item.openComments > 0 ? (
        <Tag color="gold" style={{ marginInlineEnd: 0 }}>
          {t("comments", { n: item.openComments })}
        </Tag>
      ) : null}
    </Flex>
  );
}

export function QueueSummary({ items }: { items: QueueItem[] }): ReactElement {
  const { t } = useTranslate();
  const untouched = items.filter((item) => item.classification.rule === "unreviewed").length;

  return (
    <Flex gap={8} align="center">
      <Badge count={untouched} showZero color={untouched > 0 ? "#1677ff" : "#555"} />
      <Typography.Text type="secondary">{t("awaitingReview")}</Typography.Text>
    </Flex>
  );
}

export function verdictLabel(verdict: "approved" | "changes_requested"): MessageKey {
  return verdict === "approved" ? "eventApproved" : "eventChangesRequested";
}

export function verdictColor(verdict: string | null): string {
  if (verdict === "approved") return "#389e0d";
  if (verdict === "changes_requested") return "#d46b08";
  return "#595959";
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0]}${parts[parts.length - 1]![0]}`.toUpperCase();
}
