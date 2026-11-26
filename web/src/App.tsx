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
  Select,
  Space,
  Table,
  Tabs,
  Tag,
  Typography,
  theme,
} from "antd";
import { MoonOutlined, ReloadOutlined, SunOutlined } from "@ant-design/icons";

import { api, type ActionName, type ActivityEvent, type PollerStatus, type QueueItem, type Repository } from "./api.ts";
import { LocaleContext, storeLocale, storedLocale, useTranslate, type Locale } from "./i18n.ts";
import { Queue, QueueSummary } from "./Queue.tsx";
import { Settings } from "./Settings.tsx";
import { Notices } from "./Notices.tsx";
import { ThemeContext, applyTheme, storedTheme, useThemeName, type ThemeName } from "./theme.ts";

export function App(): ReactElement {
  const [locale, setLocale] = useState<Locale>(storedLocale);
  const [themeName, setThemeName] = useState<ThemeName>(storedTheme);

  useEffect(() => {
    applyTheme(themeName);
  }, [themeName]);

  const localeValue = useMemo(
    () => ({
      locale,
      setLocale: (next: Locale) => {
        storeLocale(next);
        setLocale(next);
      },
    }),
    [locale],
  );

  const themeValue = useMemo(
    () => ({ theme: themeName, setTheme: setThemeName }),
    [themeName],
  );

  return (
    <ConfigProvider
      theme={{
        algorithm: themeName === "dark" ? theme.darkAlgorithm : theme.defaultAlgorithm,
      }}
    >
      <AntApp>
        <ThemeContext.Provider value={themeValue}>
          <LocaleContext.Provider value={localeValue}>
            <Shell />
          </LocaleContext.Provider>
        </ThemeContext.Provider>
      </AntApp>
    </ConfigProvider>
  );
}

function Shell(): ReactElement {
  const { t, locale, setLocale } = useTranslate();
  const { theme: themeName, setTheme } = useThemeName();
  const { token } = theme.useToken();
  const [items, setItems] = useState<QueueItem[]>([]);
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [status, setStatus] = useState<PollerStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [repositories, setRepositories] = useState<Repository[]>([]);
  const [selected, setSelected] = useState<string | undefined>(undefined);

  const load = useCallback(async (): Promise<void> => {
    try {
      const [queue, activity, repos] = await Promise.all([
        api.queue(),
        api.events(),
        api.repositories(),
      ]);
      setItems(queue.items);
      setRepositories(repos.repositories);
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

  const act = async (item: QueueItem, action: ActionName): Promise<void> => {
    try {
      await api.act(item.repositoryId, item.number, action);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const visibleItems =
    selected === undefined ? items : items.filter((item) => item.repository === selected);
  const visibleEvents =
    selected === undefined ? events : events.filter((event) => event.repository === selected);

  return (
    <Layout style={{ minHeight: "100vh" }}>
      <Layout.Header
        style={{
          background: token.colorBgContainer,
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
          paddingInline: 24,
        }}
      >
        <Flex justify="space-between" align="center" style={{ height: "100%" }}>
          <Space size="large">
            <Typography.Title level={4} style={{ margin: 0 }}>
              {t("appTitle")}
            </Typography.Title>
            <QueueSummary items={visibleItems} />
            <Select
              allowClear
              size="small"
              style={{ minWidth: 200 }}
              placeholder={t("allRepositories")}
              value={selected}
              onChange={(value?: string) => setSelected(value)}
              options={repositories.map((repository) => ({ value: repository.name, label: repository.name }))}
            />
          </Space>
          <Space>
            <Typography.Text type="secondary">
              {t("lastRun")}:{" "}
              {status?.lastRunAt === null || status === null
                ? t("never")
                : new Date(status.lastRunAt).toLocaleTimeString()}
            </Typography.Text>
            <Button
              size="small"
              type="text"
              aria-label={t("theme")}
              icon={themeName === "dark" ? <MoonOutlined /> : <SunOutlined />}
              onClick={() => setTheme(themeName === "dark" ? "light" : "dark")}
            />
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
            { key: "queue", label: t("tabQueue"), children: <Queue items={visibleItems} error={error} onAction={act} /> },
            { key: "notices", label: t("tabNotices"), children: <Notices items={visibleItems} /> },
            { key: "activity", label: t("tabActivity"), children: <Activity events={visibleEvents} /> },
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
