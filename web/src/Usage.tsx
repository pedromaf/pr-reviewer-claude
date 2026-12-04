import { useCallback, useEffect, useState } from "react";
import type { ReactElement } from "react";
import { Alert, Button, Card, Col, Descriptions, Divider, Empty, Flex, Progress, Row, Spin, Statistic, Table, Typography } from "antd";
import { ReloadOutlined } from "@ant-design/icons";

import { api, type AccountLimit, type AccountUsage, type UsageAgent, type UsageTokens, type UsageWindow } from "./api.ts";
import { useTranslate, type MessageKey, type Translate } from "./i18n.ts";

const REFRESH_MS = 30_000;

const AGENT_LABEL: Record<UsageAgent, MessageKey> = {
  reviewer: "usageAgentReviewer",
  author: "usageAgentAuthor",
};

const LIMIT_LABEL: Record<string, MessageKey> = {
  session: "usageLimitSession",
  weekly_all: "usageLimitWeeklyAll",
  weekly_opus: "usageLimitWeeklyOpus",
  weekly_sonnet: "usageLimitWeeklySonnet",
};

const WINDOW_GROUP: Record<UsageWindow["kind"], string> = { five_hour: "session", seven_day: "weekly" };

export function Usage(): ReactElement {
  const { t, locale } = useTranslate();
  const [windows, setWindows] = useState<UsageWindow[] | null>(null);
  const [account, setAccount] = useState<AccountUsage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      const usage = await api.usage();
      setWindows(usage.windows);
      setAccount(usage.account);
      setUpdatedAt(new Date());
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  const format = {
    count: (value: number): string => value.toLocaleString(locale),
    money: (value: number): string =>
      value.toLocaleString(locale, { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    minute: (iso: string): string =>
      new Date(iso).toLocaleString(locale, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }),
  };

  if (windows === null && error === null) {
    return (
      <Flex justify="center" align="center" style={{ minHeight: 320 }}>
        <Spin size="large" />
      </Flex>
    );
  }

  return (
    <Flex vertical gap={16}>
      <Flex justify="flex-end" align="center" gap={12}>
        {updatedAt === null ? null : (
          <Typography.Text type="secondary">{t("usageCheckedAt", { at: updatedAt.toLocaleTimeString(locale) })}</Typography.Text>
        )}
        <Button icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>
          {t("usageRefresh")}
        </Button>
      </Flex>
      {error === null ? null : <Alert type="error" showIcon message={error} />}
      {account?.error == null ? null : <Alert type="warning" showIcon message={t("usageAccountError", { error: account.error })} />}
      <Row gutter={[16, 16]}>
        {(windows ?? []).map((window) => (
          <Col key={window.kind} xs={24} xl={12}>
            <WindowCard
              window={window}
              limits={(account?.limits ?? []).filter((limit) => limit.group === WINDOW_GROUP[window.kind])}
              t={t}
              format={format}
              locale={locale}
            />
          </Col>
        ))}
      </Row>
    </Flex>
  );
}

type Format = { count: (value: number) => string; money: (value: number) => string; minute: (iso: string) => string };

function WindowCard({
  window,
  limits,
  t,
  format,
  locale,
}: {
  window: UsageWindow;
  limits: AccountLimit[];
  t: Translate;
  format: Format;
  locale: string;
}): ReactElement {
  const title = t(window.kind === "five_hour" ? "usageFiveHour" : "usageSevenDay");
  const when =
    window.resetsAt === null
      ? t("usageRolling", { span: t(window.kind === "five_hour" ? "usageSpanFiveHour" : "usageSpanSevenDay") })
      : t("usageSpan", { start: format.minute(window.start), end: format.minute(window.resetsAt) });
  const tokenColumns = [
    { title: t("usageTotalTokens"), dataIndex: "totalTokens", align: "right" as const, render: format.count },
    { title: t("usageCost"), dataIndex: "costUsd", align: "right" as const, render: format.money },
  ];

  return (
    <Card size="small" title={title} extra={<Typography.Text type="secondary">{when}</Typography.Text>}>
      <Typography.Text strong>{t("usageAccount")}</Typography.Text>
      {limits.length === 0 ? (
        <Typography.Paragraph type="secondary">{t("usageAccountUnknown")}</Typography.Paragraph>
      ) : (
        <Flex vertical gap={4} style={{ marginBlockStart: 8 }}>
          {limits.map((limit) => (
            <Flex key={limit.kind} align="center" gap={12}>
              <Typography.Text style={{ minWidth: 150 }}>
                {LIMIT_LABEL[limit.kind] === undefined ? limit.kind : t(LIMIT_LABEL[limit.kind]!)}
              </Typography.Text>
              <Progress percent={limit.percent} size="small" style={{ flex: 1, marginBlockEnd: 0 }} />
            </Flex>
          ))}
        </Flex>
      )}

      <Divider style={{ marginBlock: 12 }} />
      <Typography.Text strong>{t("usageApp")}</Typography.Text>
      {window.totals.runs === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("usageEmpty")} />
      ) : (
        <Flex vertical gap={16} style={{ marginBlockStart: 8 }}>
          <Row gutter={16}>
            <Col span={8}>
              <Statistic title={t("usageTotalTokens")} value={format.count(window.totals.totalTokens)} />
            </Col>
            <Col span={8}>
              <Statistic title={t("usageCost")} value={format.money(window.totals.costUsd)} />
            </Col>
            <Col span={8}>
              <Statistic title={t("usageRuns")} value={window.totals.runs} />
            </Col>
          </Row>
          <Breakdown tokens={window.totals} t={t} count={format.count} />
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
