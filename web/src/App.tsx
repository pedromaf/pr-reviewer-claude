import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReactElement } from "react";
import {
  App as AntApp,
  Button,
  ConfigProvider,
  Empty,
  Flex,
  Layout,
  Menu,
  Popconfirm,
  Segmented,
  Select,
  Space,
  Spin,
  Table,
  Tag,
  Tooltip,
  Typography,
  theme,
} from "antd";
import {
  BellOutlined,
  HistoryOutlined,
  MoonOutlined,
  PoweroffOutlined,
  ReloadOutlined,
  SettingOutlined,
  SunOutlined,
  UnorderedListOutlined,
} from "@ant-design/icons";

import {
  api,
  type ActionName,
  type ActivityEvent,
  type PollerStatus,
  type QueueItem,
  type Repository,
} from "./api.ts";
import {
  LocaleContext,
  storeLocale,
  storedLocale,
  useTranslate,
  type Locale,
  type MessageKey,
} from "./i18n.ts";
import { Notices } from "./Notices.tsx";
import { Queue, QueueSummary } from "./Queue.tsx";
import { Settings } from "./Settings.tsx";
import { ThemeContext, applyTheme, storedTheme, useThemeName, type ThemeName } from "./theme.ts";

type View = "queue" | "notices" | "activity" | "settings";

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

  const themeValue = useMemo(() => ({ theme: themeName, setTheme: setThemeName }), [themeName]);

  return (
    <ConfigProvider
      theme={{ algorithm: themeName === "dark" ? theme.darkAlgorithm : theme.defaultAlgorithm }}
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
  const { message } = AntApp.useApp();

  const [view, setView] = useState<View>("queue");
  const [collapsed, setCollapsed] = useState(false);
  const [items, setItems] = useState<QueueItem[]>([]);
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [repositories, setRepositories] = useState<Repository[]>([]);
  const [selected, setSelected] = useState<string | undefined>();
  const [status, setStatus] = useState<PollerStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [acting, setActing] = useState(false);
  const [stopped, setStopped] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    try {
      const [queue, activity, repos] = await Promise.all([
        api.queue(),
        api.events(),
        api.repositories(),
      ]);
      setItems(queue.items);
      setEvents(activity.events);
      setRepositories(repos.repositories);
      setStatus(queue.status);
      setError(queue.status.lastError);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);

  useEffect(() => {
    void load();
    const source = new EventSource("/api/stream");
    source.addEventListener("queue", (event) => {
      const next = (JSON.parse(event.data) as { status: PollerStatus }).status;
      setStatus(next);
      if (!next.busy) void load();
    });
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
    setActing(true);
    try {
      await api.act(item.repositoryId, item.number, action);
      await load();
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setActing(false);
    }
  };

  const updating = !stopped && (busy || acting || status?.busy === true);

  const quit = async (): Promise<void> => {
    try {
      await api.quit();
    } catch {
      void 0;
    }
    setStopped(true);
    window.close();
    message.success(t("quitDone"));
  };

  const visibleItems =
    selected === undefined ? items : items.filter((item) => item.repository === selected);
  const visibleEvents =
    selected === undefined ? events : events.filter((event) => event.repository === selected);

  return (
    <Layout style={{ minHeight: "100vh" }}>
      <Spin fullscreen spinning={updating} delay={150} tip={t(acting ? "acting" : "updating")} />
      <Layout.Sider
        theme={themeName === "dark" ? "dark" : "light"}
        width={190}
        breakpoint="lg"
        collapsedWidth={56}
        collapsed={collapsed}
        onCollapse={setCollapsed}
        style={{ position: "fixed", insetBlock: 0, insetInlineStart: 0, overflow: "auto", zIndex: 20 }}
      >
        <div style={{ padding: "18px 16px 10px" }}>
          <Typography.Text strong style={{ fontSize: 15 }}>
            {t("appTitle")}
          </Typography.Text>
        </div>
        <Menu
          mode="inline"
          theme={themeName === "dark" ? "dark" : "light"}
          selectedKeys={[view]}
          onClick={(event) => setView(event.key as View)}
          items={[
            { key: "queue", icon: <UnorderedListOutlined />, label: t("tabQueue") },
            { key: "notices", icon: <BellOutlined />, label: t("tabNotices") },
            { key: "activity", icon: <HistoryOutlined />, label: t("tabActivity") },
            { key: "settings", icon: <SettingOutlined />, label: t("tabSettings") },
          ]}
        />
      </Layout.Sider>

      <Layout style={{ marginInlineStart: collapsed ? 56 : 190 }}>
        <Layout.Header
          style={{
            background: token.colorBgContainer,
            borderBottom: `1px solid ${token.colorBorderSecondary}`,
            paddingInline: 20,
            position: "sticky",
            insetBlockStart: 0,
            zIndex: 10,
          }}
        >
          <Flex justify="space-between" align="center" style={{ height: "100%" }} gap={12}>
            <Space size="middle">
              <QueueSummary items={visibleItems} />
              <Select
                allowClear
                size="small"
                style={{ minWidth: 210 }}
                placeholder={t("allRepositories")}
                value={selected}
                onChange={(value?: string) => setSelected(value)}
                options={repositories.filter((repository) => repository.active).map((repository) => ({
                  value: repository.name,
                  label: repository.name,
                }))}
              />
            </Space>

            <Space size={6}>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {t("lastRun")}:{" "}
                {status === null || status.lastRunAt === null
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
              <Tooltip title={t("theme")}>
                <Button
                  size="small"
                  type="text"
                  icon={themeName === "dark" ? <MoonOutlined /> : <SunOutlined />}
                  onClick={() => setTheme(themeName === "dark" ? "light" : "dark")}
                />
              </Tooltip>
              <Tooltip title={t("refresh")}>
                <Button
                  size="small"
                  type="text"
                  icon={<ReloadOutlined />}
                  loading={busy}
                  onClick={() => void refresh()}
                />
              </Tooltip>
              <Popconfirm
                title={t("quitConfirm")}
                onConfirm={() => void quit()}
                okButtonProps={{ danger: true }}
              >
                <Tooltip title={t("quit")}>
                  <Button size="small" type="text" danger icon={<PoweroffOutlined />} />
                </Tooltip>
              </Popconfirm>
            </Space>
          </Flex>
        </Layout.Header>

        <Layout.Content style={{ padding: 20 }}>
          {stopped ? (
            <Empty description={t("quitDone")} />
          ) : view === "queue" ? (
            <Queue items={visibleItems} error={error} onAction={act} />
          ) : view === "notices" ? (
            <Notices items={visibleItems} />
          ) : view === "activity" ? (
            <Activity events={visibleEvents} />
          ) : (
            <Settings onChanged={() => void refresh()} />
          )}
        </Layout.Content>
      </Layout>
    </Layout>
  );
}

const EVENT_LABEL: Record<string, MessageKey> = {
  discovered: "eventDiscovered",
  head_changed: "eventHeadChanged",
  departed: "eventDeparted",
  approve: "eventApproved",
  request_changes: "eventChangesRequested",
  clear_verdict: "eventVerdictCleared",
  merged: "eventMerged",
  synced: "eventSynced",
};

const EVENT_COLOR: Record<string, string> = {
  approve: "green",
  merged: "green",
  request_changes: "orange",
  departed: "default",
  synced: "blue",
  head_changed: "purple",
  discovered: "cyan",
};

function Activity({ events }: { events: ActivityEvent[] }): ReactElement {
  const { t } = useTranslate();

  if (events.length === 0) return <Empty description={t("emptyActivity")} />;

  return (
    <Table<ActivityEvent>
      rowKey="id"
      dataSource={events}
      size="small"
      pagination={{ pageSize: 25, showSizeChanger: false }}
      columns={[
        {
          title: t("columnWhen"),
          dataIndex: "at",
          width: 180,
          render: (at: string) => (
            <Typography.Text type="secondary">{new Date(at).toLocaleString()}</Typography.Text>
          ),
        },
        {
          title: t("columnPullRequest"),
          dataIndex: "repository",
          width: 260,
          render: (repository: string, event) => (
            <Typography.Text>
              {repository}
              {event.number === null ? "" : ` #${event.number}`}
            </Typography.Text>
          ),
        },
        {
          title: t("columnWhatHappened"),
          dataIndex: "type",
          render: (type: string, event) => {
            const label = EVENT_LABEL[type];
            return (
              <Space size={8}>
                <Tag color={EVENT_COLOR[type] ?? "default"}>
                  {label === undefined ? type : t(label)}
                </Tag>
                {event.detail === null ? null : (
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {event.detail}
                  </Typography.Text>
                )}
              </Space>
            );
          },
        },
      ]}
    />
  );
}
