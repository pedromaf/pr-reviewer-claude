import { useCallback, useEffect, useState } from "react";
import type { ReactElement } from "react";
import { Alert, Card, Col, Descriptions, Empty, Flex, Row, Statistic, Table, Typography } from "antd";

import { api, type UsageAgent, type UsageTokens, type UsageWindow } from "./api.ts";
import { useTranslate, type MessageKey, type Translate } from "./i18n.ts";

const REFRESH_MS = 30_000;

const AGENT_LABEL: Record<UsageAgent, MessageKey> = {
  reviewer: "usageAgentReviewer",
  author: "usageAgentAuthor",
};

export function Usage(): ReactElement {
  const { t, locale } = useTranslate();
  const [windows, setWindows] = useState<UsageWindow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (): Promise<void> => {
    try {
      setWindows((await api.usage()).windows);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  const count = (value: number): string => value.toLocaleString(locale);
  const money = (value: number): string =>
    value.toLocaleString(locale, { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });

  return (
    <Flex vertical gap={16}>
      <Typography.Paragraph type="secondary" style={{ marginBlockEnd: 0 }}>
        {t("usageHint")}
      </Typography.Paragraph>
      {error === null ? null : <Alert type="error" showIcon message={error} />}
      <Row gutter={[16, 16]}>
        {(windows ?? []).map((window) => (
          <Col key={window.kind} xs={24} xl={12}>
            <WindowCard window={window} t={t} count={count} money={money} locale={locale} />
          </Col>
        ))}
      </Row>
    </Flex>
  );
}

function WindowCard({
  window,
  t,
  count,
  money,
  locale,
}: {
  window: UsageWindow;
  t: Translate;
  count: (value: number) => string;
  money: (value: number) => string;
  locale: string;
}): ReactElement {
  const title = t(window.kind === "five_hour" ? "usageFiveHour" : "usageSevenDay");
  const when =
    window.resetsAt === null
      ? t("usageRolling", { span: t(window.kind === "five_hour" ? "usageSpanFiveHour" : "usageSpanSevenDay") })
      : t("usageResetsAt", { at: new Date(window.resetsAt).toLocaleString(locale) });
  const tokenColumns = [
    { title: t("usageTotalTokens"), dataIndex: "totalTokens", align: "right" as const, render: count },
    { title: t("usageCost"), dataIndex: "costUsd", align: "right" as const, render: money },
  ];

  return (
    <Card size="small" title={title} extra={<Typography.Text type="secondary">{when}</Typography.Text>}>
      {window.totals.runs === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("usageEmpty")} />
      ) : (
        <Flex vertical gap={16}>
          <Row gutter={16}>
            <Col span={8}>
              <Statistic title={t("usageTotalTokens")} value={count(window.totals.totalTokens)} />
            </Col>
            <Col span={8}>
              <Statistic title={t("usageCost")} value={money(window.totals.costUsd)} />
            </Col>
            <Col span={8}>
              <Statistic title={t("usageRuns")} value={window.totals.runs} />
            </Col>
          </Row>
          <Breakdown tokens={window.totals} t={t} count={count} />
          <Table
            size="small"
            pagination={false}
            title={() => t("usageByAgent")}
            rowKey="agent"
            dataSource={window.byAgent}
            columns={[
              { title: t("usageAgent"), dataIndex: "agent", render: (agent: UsageAgent) => t(AGENT_LABEL[agent]) },
              { title: t("usageRuns"), dataIndex: "runs", align: "right" as const },
              ...tokenColumns,
            ]}
          />
          <Table
            size="small"
            pagination={false}
            title={() => t("usageByModel")}
            rowKey="model"
            dataSource={window.byModel}
            columns={[{ title: t("usageModel"), dataIndex: "model" }, ...tokenColumns]}
          />
          <Table
            size="small"
            pagination={window.byPullRequest.length > 10 ? { pageSize: 10, size: "small" } : false}
            title={() => t("usageByPullRequest")}
            rowKey={(row) => `${row.agent}:${row.repository}#${row.number}`}
            dataSource={window.byPullRequest}
            columns={[
              { title: t("usagePullRequest"), key: "pr", render: (_value, row) => `${row.repository} #${row.number}` },
              { title: t("usageAgent"), dataIndex: "agent", render: (agent: UsageAgent) => t(AGENT_LABEL[agent]) },
              { title: t("usageLast"), dataIndex: "lastAt", render: (at: string) => new Date(at).toLocaleString(locale) },
              ...tokenColumns,
            ]}
          />
        </Flex>
      )}
    </Card>
  );
}

function Breakdown({ tokens, t, count }: { tokens: UsageTokens; t: Translate; count: (value: number) => string }): ReactElement {
  return (
    <Descriptions
      size="small"
      column={{ xs: 2, md: 4 }}
      items={[
        { key: "input", label: t("usageInput"), children: count(tokens.inputTokens) },
        { key: "output", label: t("usageOutput"), children: count(tokens.outputTokens) },
        { key: "read", label: t("usageCacheRead"), children: count(tokens.cacheReadTokens) },
        { key: "write", label: t("usageCacheWrite"), children: count(tokens.cacheCreationTokens) },
      ]}
    />
  );
}
