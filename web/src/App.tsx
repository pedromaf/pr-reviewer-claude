import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReactElement } from "react";
import {
  App as AntApp,
  Button,
  ConfigProvider,
  Empty,
  Flex,
  Layout,
  Segmented,
  Space,
  Table,
  Tabs,
  Tag,
  Typography,
  theme,
} from "antd";
import { ReloadOutlined } from "@ant-design/icons";

import { api, type ActivityEvent, type PollerStatus, type QueueItem } from "./api.ts";
import { LocaleContext, storeLocale, storedLocale, useTranslate, type Locale } from "./i18n.ts";
import { Queue, QueueSummary } from "./Queue.tsx";
import { Settings } from "./Settings.tsx";

export function App(): ReactElement {
  const [locale, setLocale] = useState<Locale>(storedLocale);

  const value = useMemo(
    () => ({
      locale,
      setLocale: (next: Locale) => {
        storeLocale(next);
        setLocale(next);
      },
    }),
    [locale],
  );

  return (
    <ConfigProvider theme={{ algorithm: theme.defaultAlgorithm }}>
      <AntApp>
        <LocaleContext.Provider value={value}>
          <Shell />
        </LocaleContext.Provider>
      </AntApp>
    </ConfigProvider>
  );
}

function Shell(): ReactElement {
  const { t, locale, setLocale } = useTranslate();
  const [items, setItems] = useState<QueueItem[]>([]);
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [status, setStatus] = useState<PollerStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    try {
      const [queue, activity] = await Promise.all([api.queue(), api.events()]);
      setItems(queue.items);
      setStatus(queue.status);
      setEvents(activity.events);
      setError(queue.status.lastError);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);

  useEffect(() => {
    void load();
    const source = new EventSource("/api/stream");
    source.addEventListener("queue", () => void load());
    return () => source.close();
  }, [load]);

  const refresh = async (): Promise<void> => {
    setBusy(true);
    try {
      await api.refresh();
      await load();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Layout style={{ minHeight: "100vh" }}>
      <Layout.Header style={{ background: "#fff", borderBottom: "1px solid #f0f0f0", paddingInline: 24 }}>
        <Flex justify="space-between" align="center" style={{ height: "100%" }}>
          <Space size="large">
            <Typography.Title level={4} style={{ margin: 0 }}>
              {t("appTitle")}
            </Typography.Title>
            <QueueSummary items={items} />
          </Space>
          <Space>
            <Typography.Text type="secondary">
              {t("lastRun")}:{" "}
              {status?.lastRunAt === null || status === null
                ? t("never")
                : new Date(status.lastRunAt).toLocaleTimeString()}
            </Typography.Text>
            <Segmented
              size="small"
              value={locale}
              onChange={(value) => setLocale(value as Locale)}
              options={[
                { label: "PT", value: "pt-BR" },
                { label: "EN", value: "en" },
              ]}
            />
            <Button icon={<ReloadOutlined />} loading={busy} onClick={() => void refresh()}>
              {t("refresh")}
            </Button>
          </Space>
        </Flex>
      </Layout.Header>

      <Layout.Content style={{ padding: 24 }}>
        <Tabs
          defaultActiveKey="queue"
          items={[
            { key: "queue", label: t("tabQueue"), children: <Queue items={items} error={error} /> },
            { key: "activity", label: t("tabActivity"), children: <Activity events={events} /> },
            { key: "settings", label: t("tabSettings"), children: <Settings onChanged={() => void refresh()} /> },
          ]}
        />
      </Layout.Content>
    </Layout>
  );
}

function Activity({ events }: { events: ActivityEvent[] }): ReactElement {
  const { t } = useTranslate();

  if (events.length === 0) return <Empty description={t("emptyActivity")} />;

  return (
    <Table<ActivityEvent>
      rowKey="id"
      dataSource={events}
      size="small"
      pagination={{ pageSize: 25 }}
      columns={[
        {
          title: "",
          dataIndex: "at",
          width: 170,
          render: (at: string) => new Date(at).toLocaleString(),
        },
        {
          title: "",
          dataIndex: "repository",
          width: 220,
          render: (repository: string, event) => (
            <Typography.Text>
              {repository}
              {event.number === null ? "" : ` #${event.number}`}
            </Typography.Text>
          ),
        },
        { title: "", dataIndex: "type", width: 160, render: (type: string) => <Tag>{type}</Tag> },
        { title: "", dataIndex: "detail" },
      ]}
    />
  );
}
