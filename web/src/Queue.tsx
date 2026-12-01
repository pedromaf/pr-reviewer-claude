import { useState } from "react";
import type { ReactElement } from "react";
import { Alert, Avatar, Badge, Button, Card, Empty, Flex, Space, Table, Tabs, Tag, Tooltip, Typography, theme } from "antd";
import type { ColumnsType } from "antd/es/table";

import type { ActionName, Classification, QueueItem, QueueState, WaitingOn } from "./api.ts";
import { useTranslate, type MessageKey, type Translate } from "./i18n.ts";

const ORDER: QueueState[] = [
  "awaiting_review",
  "ready_to_merge",
  "mine",
  "awaiting_author",
  "blocked_conflict",
  "blocked_draft",
  "other_reviewer",
  "stacked",
];

const STATE_LABEL: Record<QueueState, MessageKey> = {
  awaiting_review: "stateAwaitingReview",
  ready_to_merge: "stateReadyToMerge",
  mine: "stateMine",
  awaiting_author: "stateAwaitingAuthor",
  blocked_conflict: "stateBlockedConflict",
  blocked_draft: "stateBlockedDraft",
  other_reviewer: "stateOtherReviewer",
  stacked: "stateStacked",
};

const STATE_COLOR: Record<QueueState, string> = {
  awaiting_review: "blue",
  ready_to_merge: "green",
  mine: "purple",
  awaiting_author: "default",
  blocked_conflict: "red",
  blocked_draft: "default",
  other_reviewer: "default",
  stacked: "orange",
};

const WAITING_LABEL: Record<WaitingOn, MessageKey> = {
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
  approved_and_clean: "ruleApprovedAndClean",
  one_reviewer_per_pull_request: "ruleOneReviewer",
  unreviewed: "ruleUnreviewed",
  my_pull_request_changes_requested: "ruleMyChangesRequested",
  my_pull_request_conflict: "ruleMyConflict",
  my_pull_request_awaiting_review: "ruleMyAwaiting",
  my_pull_request: "ruleMine",
};

const ACTION_STYLE: Record<ActionName, { label: MessageKey; color: string; variant: "solid" | "outlined" }> = {
  approve: { label: "actionApprove", color: "green", variant: "solid" },
  request_changes: { label: "actionRequestChanges", color: "orange", variant: "solid" },
  merge: { label: "actionMerge", color: "primary", variant: "solid" },
  sync_with_base: { label: "actionSync", color: "default", variant: "outlined" },
  clear_verdict: { label: "actionApprove", color: "default", variant: "outlined" },
};

const OFFERED: ActionName[] = ["approve", "request_changes", "merge", "sync_with_base"];

export function reason(classification: Classification, t: Translate): string {
  const key = RULE_LABEL[classification.rule];
  return key === undefined ? classification.rule : t(key, classification.detail ?? undefined);
}

export function Queue({
  items,
  error,
  emptyText,
  onAction,
}: {
  items: QueueItem[];
  error: string | null;
  emptyText: string;
  onAction: (item: QueueItem, action: ActionName) => Promise<void>;
}): ReactElement {
  const { t } = useTranslate();
  const { token } = theme.useToken();
  const [chosen, setChosen] = useState<QueueState | undefined>();

  if (items.length === 0) {
    return (
      <Space direction="vertical" style={{ width: "100%" }} size="middle">
        {error !== null ? <Alert type="error" message={error} showIcon /> : null}
        <Empty description={emptyText} />
      </Space>
    );
  }

  const groups = ORDER.map((state) => ({
    state,
    rows: items.filter((item) => item.classification.state === state),
  })).filter((group) => group.rows.length > 0);

  const active = groups.some((group) => group.state === chosen) ? chosen : groups[0]?.state;

  return (
    <Space direction="vertical" style={{ width: "100%" }} size="middle">
      {error !== null ? <Alert type="error" message={error} showIcon /> : null}

      <Card size="small" styles={{ body: { paddingBlockStart: 0 } }}>
        <Tabs
          activeKey={active}
          onChange={(key) => setChosen(key as QueueState)}
          items={groups.map((group) => ({
            key: group.state,
            label: (
              <Space size={8}>
                <Tag color={STATE_COLOR[group.state]} style={{ marginInlineEnd: 0 }}>
                  {t(STATE_LABEL[group.state])}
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
                columns={columns(t, token.colorTextTertiary, onAction)}
                pagination={false}
                size="small"
              />
            ),
          }))}
        />
      </Card>
    </Space>
  );
}

function columns(
  t: Translate,
  muted: string,
  onAction: (item: QueueItem, action: ActionName) => Promise<void>,
): ColumnsType<QueueItem> {
  return [
    {
      title: t("columnPullRequest"),
      dataIndex: "number",
      width: "18%",
      minWidth: 170,
      render: (_value, item) => (
        <Flex vertical gap={2}>
          <Typography.Link href={item.url} target="_blank" rel="noreferrer" strong>
            {item.repository} #{item.number}
          </Typography.Link>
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
      width: "27%",
      minWidth: 200,
      render: (_value, item) => <Typography.Text>{item.title}</Typography.Text>,
    },
    {
      title: t("columnWaitingOn"),
      dataIndex: ["classification", "waitingOn"],
      width: "17%",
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
      width: "12%",
      minWidth: 110,
      responsive: ["md"],
      render: (_value, item) => <GitState item={item} t={t} muted={muted} />,
    },
    {
      title: t("reviewers"),
      dataIndex: "reviewers",
      width: "9%",
      minWidth: 80,
      responsive: ["lg"],
      render: (_value, item) => <Reviewers item={item} t={t} />,
    },
    {
      title: "",
      key: "actions",
      width: "17%",
      minWidth: 150,
      render: (_value, item) => <Actions item={item} t={t} onAction={onAction} />,
    },
  ];
}

function GitState({ item, t, muted }: { item: QueueItem; t: Translate; muted: string }): ReactElement {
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

function Actions({
  item,
  t,
  onAction,
}: {
  item: QueueItem;
  t: Translate;
  onAction: (item: QueueItem, action: ActionName) => Promise<void>;
}): ReactElement {
  const [busy, setBusy] = useState<ActionName | null>(null);

  const run = async (action: ActionName): Promise<void> => {
    setBusy(action);
    try {
      await onAction(item, action);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Flex gap={6} wrap justify="flex-end">
      {OFFERED.map((action) => {
        const gate = item.actions[action];
        const style = ACTION_STYLE[action];
        const button = (
          <Button
            size="small"
            color={style.color as "primary"}
            variant={gate.allowed ? style.variant : "outlined"}
            disabled={!gate.allowed}
            loading={busy === action}
            onClick={() => void run(action)}
          >
            {t(style.label)}
          </Button>
        );

        return gate.allowed ? (
          <span key={action}>{button}</span>
        ) : (
          <Tooltip key={action} title={gate.reason}>
            <span>{button}</span>
          </Tooltip>
        );
      })}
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

function verdictLabel(verdict: "approved" | "changes_requested"): MessageKey {
  return verdict === "approved" ? "eventApproved" : "eventChangesRequested";
}

function verdictColor(verdict: string | null): string {
  if (verdict === "approved") return "#389e0d";
  if (verdict === "changes_requested") return "#d46b08";
  return "#595959";
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0]}${parts[parts.length - 1]![0]}`.toUpperCase();
}
