import { useState } from "react";
import type { ReactElement } from "react";
import { Alert, Badge, Button, Card, Empty, Flex, Space, Table, Tag, Tooltip, Typography, theme } from "antd";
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

export function reason(classification: Classification, t: Translate): string {
  const key = RULE_LABEL[classification.rule];
  if (key === undefined) return classification.rule;
  return t(key, classification.detail ?? undefined);
}

export function Queue({
  items,
  error,
  onAction,
}: {
  items: QueueItem[];
  error: string | null;
  onAction: (item: QueueItem, action: ActionName) => Promise<void>;
}): ReactElement {
  const { t } = useTranslate();
  const { token } = theme.useToken();

  if (items.length === 0) {
    return (
      <Space direction="vertical" style={{ width: "100%" }} size="middle">
        {error !== null ? <Alert type="error" message={error} showIcon /> : null}
        <Empty description={t("emptyQueue")} />
      </Space>
    );
  }

  const groups = ORDER.map((state) => ({
    state,
    rows: items.filter((item) => item.classification.state === state),
  })).filter((group) => group.rows.length > 0);

  return (
    <Space direction="vertical" style={{ width: "100%" }} size="middle">
      {error !== null ? <Alert type="error" message={error} showIcon /> : null}
      {groups.map((group) => (
        <Card
          key={group.state}
          size="small"
          title={
            <Space>
              <Tag color={STATE_COLOR[group.state]}>{t(STATE_LABEL[group.state])}</Tag>
              <Badge count={group.rows.length} showZero color={token.colorTextTertiary} />
            </Space>
          }
        >
          <Table<QueueItem>
            rowKey={(item) => `${item.repositoryId}#${item.number}`}
            dataSource={group.rows}
            columns={columns(t, onAction)}
            pagination={false}
            size="small"
          />
        </Card>
      ))}
    </Space>
  );
}

function columns(
  t: Translate,
  onAction: (item: QueueItem, action: ActionName) => Promise<void>,
): ColumnsType<QueueItem> {
  return [
    {
      title: "PR",
      dataIndex: "number",
      width: 190,
      render: (_value, item) => (
        <Space direction="vertical" size={0}>
          <Typography.Link href={item.url} target="_blank" rel="noreferrer">
            {item.repository} #{item.number}
          </Typography.Link>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {item.sourceBranch} → {item.targetBranch}
          </Typography.Text>
        </Space>
      ),
    },
    {
      title: "",
      dataIndex: "title",
      render: (_value, item) => (
        <Space direction="vertical" size={0}>
          <Typography.Text strong>{item.title}</Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {item.author}
          </Typography.Text>
        </Space>
      ),
    },
    {
      title: t("waitingOnMe"),
      dataIndex: ["classification", "waitingOn"],
      width: 220,
      render: (_value, item) => (
        <Space direction="vertical" size={0}>
          <Typography.Text>{t(WAITING_LABEL[item.classification.waitingOn])}</Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {reason(item.classification, t)}
          </Typography.Text>
        </Space>
      ),
    },
    {
      title: "git",
      dataIndex: "conflict",
      width: 150,
      render: (_value, item) => <GitState item={item} t={t} />,
    },
    {
      title: t("reviewers"),
      dataIndex: "reviewers",
      width: 200,
      render: (_value, item) => (
        <Space size={[0, 4]} wrap>
          {item.reviewers.map((reviewer) => (
            <Tooltip
              key={reviewer.userRef}
              title={reviewer.verdict === null ? t("noVerdict") : reviewer.verdict}
            >
              <Tag color={verdictColor(reviewer.verdict)}>{reviewer.name ?? reviewer.userRef}</Tag>
            </Tooltip>
          ))}
          {item.openComments > 0 ? (
            <Tag color="gold">{t("comments", { n: item.openComments })}</Tag>
          ) : null}
        </Space>
      ),
    },
    {
      title: "",
      key: "actions",
      width: 260,
      render: (_value, item) => <Actions item={item} t={t} onAction={onAction} />,
    },
  ];
}

const OFFERED: { action: ActionName; label: MessageKey }[] = [
  { action: "approve", label: "actionApprove" },
  { action: "request_changes", label: "actionRequestChanges" },
  { action: "merge", label: "actionMerge" },
  { action: "sync_with_base", label: "actionSync" },
];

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
    <Space size={4} wrap>
      {OFFERED.map(({ action, label }) => {
        const gate = item.actions[action];
        const button = (
          <Button
            size="small"
            type={action === "merge" ? "primary" : "default"}
            disabled={!gate.allowed}
            loading={busy === action}
            onClick={() => void run(action)}
          >
            {t(label)}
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
    </Space>
  );
}

function GitState({ item, t }: { item: QueueItem; t: Translate }): ReactElement {
  const behind =
    item.commitsBehind === null
      ? null
      : item.commitsBehind === 0
        ? t("upToDate")
        : t("commitsBehind", { n: item.commitsBehind });

  return (
    <Space direction="vertical" size={0}>
      {item.conflict === "conflict" ? (
        <Tag color="red">{t("stateBlockedConflict")}</Tag>
      ) : item.conflict === "unknown" || item.conflict === null ? (
        <Tag>?</Tag>
      ) : (
        <Tag color="green">clean</Tag>
      )}
      {behind === null ? null : (
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {behind}
        </Typography.Text>
      )}
      {item.checkedAt === null ? null : (
        <Typography.Text type="secondary" style={{ fontSize: 11 }}>
          {t("checkedAt")} {new Date(item.checkedAt).toLocaleTimeString()}
        </Typography.Text>
      )}
    </Space>
  );
}

function verdictColor(verdict: string | null): string | undefined {
  if (verdict === "approved") return "green";
  if (verdict === "changes_requested") return "orange";
  return undefined;
}

export function QueueSummary({ items }: { items: QueueItem[] }): ReactElement {
  const { t } = useTranslate();
  const mine = items.filter((item) => item.classification.waitingOn === "me").length;

  return (
    <Flex gap="small" align="center">
      <Badge color="blue" count={mine} showZero />
      <Typography.Text type="secondary">{t("waitingOnMe")}</Typography.Text>
    </Flex>
  );
}
