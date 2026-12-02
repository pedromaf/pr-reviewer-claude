import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReactElement } from "react";
import {
  Alert,
  App as AntApp,
  Button,
  ConfigProvider,
  Empty,
  Flex,
  Layout,
  Menu,
  Popconfirm,
  Segmented,
  Space,
  Spin,
  Table,
  Tag,
  Typography,
  theme,
} from "antd";
import {
  BellOutlined,
  RobotOutlined,
  ControlOutlined,
  HistoryOutlined,
  MoonOutlined,
  PoweroffOutlined,
  SettingOutlined,
  SunOutlined,
  AuditOutlined,
  PullRequestOutlined,
} from "@ant-design/icons";

import {
  api,
  type ActionName,
  type ActivityEvent,
  type AgentQueueSnapshot,
  type NotificationItem,
  type AgentReadiness,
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
} from "./i18n.ts";
import { queueEntry, queuePosition } from "./AgentPanel.tsx";
import { AgentQueue } from "./AgentQueue.tsx";
import { effortLabel } from "./AgentSettings.tsx";
import { EVENT_COLOR, EVENT_LABEL } from "./events.ts";
import { NotificationBell } from "./NotificationBell.tsx";
import { Notices } from "./Notices.tsx";
import { PullRequestPage } from "./PullRequestPage.tsx";
import { Queue, authorHasWork } from "./Queue.tsx";
import { QueueToolbar } from "./QueueToolbar.tsx";
import { Rules } from "./Rules.tsx";
import { Settings } from "./Settings.tsx";
import { ThemeContext, applyTheme, storedTheme, useThemeName, type ThemeName } from "./theme.ts";

type View = "reviews" | "mine" | "agent" | "notices" | "activity" | "rules" | "settings";

const QUEUE_VIEWS: View[] = ["reviews", "mine"];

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

  const [view, setView] = useState<View>("reviews");
  const [opened, setOpened] = useState<{ repositoryId: number; number: number } | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [items, setItems] = useState<QueueItem[]>([]);
  const [activityTick, setActivityTick] = useState(0);
  const [repositories, setRepositories] = useState<Repository[]>([]);
  const [selected, setSelected] = useState<number | undefined>();
  const [status, setStatus] = useState<PollerStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [acting, setActing] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [agentTick, setAgentTick] = useState(0);
  const [agentQueue, setAgentQueue] = useState<AgentQueueSnapshot | null>(null);
  const [authorQueue, setAuthorQueue] = useState<AgentQueueSnapshot | null>(null);
  const [authorTick, setAuthorTick] = useState(0);
  const [notices, setNotices] = useState<{ items: NotificationItem[]; unread: number }>({ items: [], unread: 0 });

  const loadNotices = useCallback((): void => {
    void api.notifications().then(setNotices).catch(() => undefined);
  }, []);

  useEffect(() => {
    void api.setUiLocale(locale).catch(() => undefined);
  }, [locale]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const pr = params.get("pr");
    if (pr !== null) {
      const [repositoryId, number] = pr.split(":").map(Number);
      if (Number.isInteger(repositoryId) && Number.isInteger(number)) setOpened({ repositoryId: repositoryId!, number: number! });
    } else if (params.get("view") === "agent") {
      setView("agent");
    }
    if (params.size > 0) window.history.replaceState(null, "", window.location.pathname);
  }, []);

  const openNotice = (item: NotificationItem): void => {
    void api.readNotification(item.id).then(loadNotices).catch(() => undefined);
    if (item.repositoryId !== null && item.number !== null) {
      setOpened({ repositoryId: item.repositoryId, number: item.number });
    } else {
      setOpened(null);
      setView("agent");
    }
  };
  const [agent, setAgent] = useState<{ model: string; effort: string; readiness: AgentReadiness[] } | null>(null);

  const load = useCallback(async (): Promise<void> => {
    try {
      const [queue, repos] = await Promise.all([api.queue(), api.repositories()]);
      setItems(queue.items);
      setActivityTick((tick) => tick + 1);
      setRepositories(repos.repositories);
      setStatus(queue.status);
      setError(queue.status.lastError);
      setAgent(await api.agentStatus().catch(() => null));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);

  useEffect(() => {
    void load();
    const source = new EventSource("/api/stream");
    void api.agentQueue().then(setAgentQueue).catch(() => undefined);
    void api.authorQueue().then(setAuthorQueue).catch(() => undefined);
    let authorRunId: number | null = null;
    source.addEventListener("author", (event) => {
      const snapshot = JSON.parse(event.data) as AgentQueueSnapshot;
      const current = snapshot.running?.runId ?? null;
      if (authorRunId !== null && authorRunId !== current) void load();
      authorRunId = current;
      setAuthorQueue(snapshot);
      setAuthorTick((tick) => tick + 1);
    });
    loadNotices();
    source.addEventListener("notifications", () => loadNotices());
    let runningRunId: number | null = null;
    source.addEventListener("agent", (event) => {
      const snapshot = JSON.parse(event.data) as AgentQueueSnapshot;
      const current = snapshot.running?.runId ?? null;
      if (runningRunId !== null && runningRunId !== current) void load();
      runningRunId = current;
      setAgentQueue(snapshot);
      setAgentTick((tick) => tick + 1);
    });
    source.addEventListener("queue", (event) => {
      const next = (JSON.parse(event.data) as { status: PollerStatus }).status;
      setStatus(next);
      if (!next.busy) void load();
    });
    return () => source.close();
  }, [load, loadNotices]);

  const activeRepositories = useMemo(
    () => repositories.filter((repository) => repository.active),
    [repositories],
  );

  useEffect(() => {
    if (activeRepositories.some((repository) => repository.id === selected)) return;
    setSelected(activeRepositories[0]?.id);
  }, [activeRepositories, selected]);

  useEffect(() => {
    if (stopped) return;
    const focus =
      opened !== null ? opened.repositoryId : QUEUE_VIEWS.includes(view) && selected !== undefined ? selected : null;
    api.focus(focus).catch((cause: unknown) => {
      message.error(cause instanceof Error ? cause.message : String(cause));
    });
  }, [view, selected, opened, stopped, message]);

  const refresh = async (): Promise<void> => {
    setBusy(true);
    try {
      await api.refresh();
      await load();
    } finally {
      setBusy(false);
    }
  };

  const act = async (repositoryId: number, number: number, action: ActionName): Promise<boolean> => {
    setActing(true);
    try {
      await api.act(repositoryId, number, action);
      await load();
      return true;
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : String(cause));
      return false;
    } finally {
      setActing(false);
    }
  };

  const syncAll = async (): Promise<void> => {
    if (selected === undefined) return;
    setActing(true);
    try {
      const { results } = await api.syncAll(selected, view === "mine" ? "mine" : "others");
      const failed = results.filter((result) => !result.ok);
      if (results.length === 0) message.info(t("syncAllNothing"));
      else if (failed.length === 0) message.success(t("syncAllDone", { ok: results.length, failed: 0 }));
      else message.warning(t("syncAllDone", { ok: results.length - failed.length, failed: failed.length }));
      await load();
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setActing(false);
    }
  };

  const reviewWithAgent = async (repositoryId: number, number: number): Promise<void> => {
    try {
      await api.review(repositoryId, number);
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const stopAgent = async (repositoryId: number, number: number): Promise<void> => {
    const entry = queueEntry(agentQueue, repositoryId, number);
    if (entry !== null) await api.cancelRun(entry.runId).catch(() => undefined);
  };

  const workWithAgent = async (repositoryId: number, number: number): Promise<void> => {
    try {
      await api.startAuthor(repositoryId, number);
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const stopAuthor = async (repositoryId: number, number: number): Promise<void> => {
    const entry = queueEntry(authorQueue, repositoryId, number);
    if (entry !== null) await api.queueControls("author").cancel(entry.runId).catch(() => undefined);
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

  const visibleItems = items.filter((item) => item.repositoryId === selected);
  const reviewable = visibleItems.filter(
    (item) =>
      item.classification.state === "awaiting_review" && queuePosition(agentQueue, item.repositoryId, item.number) === null,
  );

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
          onClick={(event) => {
            setOpened(null);
            setView(event.key as View);
          }}
          items={[
            { key: "reviews", icon: <AuditOutlined />, label: t("tabReviews") },
            { key: "mine", icon: <PullRequestOutlined />, label: t("tabMine") },
            { key: "agent", icon: <RobotOutlined />, label: t("tabAgentQueue") },
            { key: "notices", icon: <BellOutlined />, label: t("tabNotices") },
            { key: "activity", icon: <HistoryOutlined />, label: t("tabActivity") },
            { key: "rules", icon: <ControlOutlined />, label: t("tabRules") },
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
            <AgentIndicator
              snapshot={agentQueue}
              items={items}
              onOpen={() => {
                setOpened(null);
                setView("agent");
              }}
            />
            <Space size={10}>
              <NotificationBell
                items={notices.items}
                unread={notices.unread}
                onOpen={openNotice}
                onReadAll={() => void api.readAllNotifications().then(loadNotices).catch(() => undefined)}
                onClear={() => void api.clearNotifications().then(loadNotices).catch(() => undefined)}
              />
              <Segmented
                value={locale}
                onChange={(value) => setLocale(value as Locale)}
                options={[
                  { label: "PT", value: "pt-BR" },
                  { label: "EN", value: "en" },
                ]}
              />
              <Button
                icon={themeName === "dark" ? <MoonOutlined /> : <SunOutlined />}
                onClick={() => setTheme(themeName === "dark" ? "light" : "dark")}
              >
                {t("theme")}
              </Button>
              <Popconfirm
                title={t("quitConfirm")}
                onConfirm={() => void quit()}
                okButtonProps={{ danger: true }}
              >
                <Button danger icon={<PoweroffOutlined />}>
                  {t("quit")}
                </Button>
              </Popconfirm>
            </Space>
          </Flex>
        </Layout.Header>

        <Layout.Content style={{ padding: 20 }}>
          {stopped || agent === null || agent.readiness.length === 0 ? null : (
            <Alert
              type="error"
              showIcon
              style={{ marginBottom: 16 }}
              message={
                agent.readiness.includes("model_unavailable")
                  ? t("agentModelGone", { model: agent.model })
                  : t("agentEffortGone", { model: agent.model, effort: effortLabel(agent.effort, t) })
              }
              action={
                <Button
                  size="small"
                  onClick={() => {
                    setOpened(null);
                    setView("settings");
                  }}
                >
                  {t("openSettings")}
                </Button>
              }
            />
          )}
          {stopped ? (
            <Empty description={t("quitDone")} />
          ) : opened !== null ? (
            <PullRequestPage
              key={`${opened.repositoryId}#${opened.number}`}
              repositoryId={opened.repositoryId}
              number={opened.number}
              version={status?.lastRunAt ?? null}
              agentTick={agentTick}
              authorTick={authorTick}
              onBack={() => setOpened(null)}
              onAct={act}
            />
          ) : QUEUE_VIEWS.includes(view) ? (
            <Space direction="vertical" size="middle" style={{ width: "100%" }}>
              <QueueToolbar
                repositories={activeRepositories}
                selected={selected}
                onSelect={setSelected}
                items={visibleItems}
                showSummary={view === "reviews"}
                lastRunAt={status?.lastRunAt ?? null}
                refreshing={busy || status?.busy === true}
                onRefresh={() => void refresh()}
                canSyncAll={activeRepositories.find((repository) => repository.id === selected)?.policies.baseSync === "batch"}
                onSyncAll={() => void syncAll()}
                syncAllConfirm={view === "mine" ? "syncAllMineConfirm" : "syncAllConfirm"}
                reviewAll={
                  view === "reviews"
                    ? {
                        count: reviewable.length,
                        onReviewAll: () => {
                          void (async () => {
                            for (const item of reviewable) await reviewWithAgent(item.repositoryId, item.number);
                          })();
                        },
                      }
                    : undefined
                }
              />
              {activeRepositories.length === 0 ? (
                <Empty description={t("emptyRepositories")} />
              ) : (
                <Queue
                  items={visibleItems.filter((item) => (item.classification.state === "mine") === (view === "mine"))}
                  error={error}
                  emptyText={t(view === "mine" ? "emptyMine" : "emptyReviews")}
                  onOpen={(item) => setOpened({ repositoryId: item.repositoryId, number: item.number })}
                  agent={
                    view === "reviews"
                      ? {
                          position: (item) => queuePosition(agentQueue, item.repositoryId, item.number),
                          onReview: (item) => void reviewWithAgent(item.repositoryId, item.number),
                          onStop: (item) => void stopAgent(item.repositoryId, item.number),
                        }
                      : {
                          eligible: authorHasWork,
                          label: "authorStart",
                          position: (item) => queuePosition(authorQueue, item.repositoryId, item.number),
                          onReview: (item) => void workWithAgent(item.repositoryId, item.number),
                          onStop: (item) => void stopAuthor(item.repositoryId, item.number),
                        }
                  }
                />
              )}
            </Space>
          ) : view === "agent" ? (
            <Space direction="vertical" size="large" style={{ width: "100%" }}>
              <AgentQueue
                kind="agent"
                title={t("queueReviews")}
                snapshot={agentQueue}
                items={items}
                onOpen={(repositoryId, number) => setOpened({ repositoryId, number })}
              />
              <AgentQueue
                kind="author"
                title={t("queueMine")}
                snapshot={authorQueue}
                items={items}
                onOpen={(repositoryId, number) => setOpened({ repositoryId, number })}
              />
            </Space>
          ) : view === "notices" ? (
            <Notices items={items} />
          ) : view === "activity" ? (
            <Activity tick={activityTick} />
          ) : view === "rules" ? (
            <Rules onChanged={() => void load()} />
          ) : (
            <Settings onChanged={() => void load()} />
          )}
        </Layout.Content>
      </Layout>
    </Layout>
  );
}

function AgentIndicator({
  snapshot,
  items,
  onOpen,
}: {
  snapshot: AgentQueueSnapshot | null;
  items: QueueItem[];
  onOpen: () => void;
}): ReactElement {
  const { t } = useTranslate();
  const running = snapshot?.running ?? null;
  const waiting = snapshot?.queued.length ?? 0;
  const paused = snapshot?.paused?.length ?? 0;
  if (running === null && waiting === 0 && paused === 0) return <span />;

  const item = running === null ? undefined : items.find((candidate) => candidate.repositoryId === running.repositoryId && candidate.number === running.number);
  const parts = [
    running === null ? null : t("agentHeaderRunning", { pr: `${item?.repository ?? ""} #${running.number}`.trim() }),
    waiting === 0 ? null : t("agentHeaderQueued", { n: waiting }),
    paused === 0 ? null : t("agentHeaderPaused", { n: paused }),
  ].filter((part) => part !== null);

  return (
    <Button type="text" onClick={onOpen}>
      <Space size={8}>
        {running === null ? null : <Spin size="small" />}
        <Typography.Text>{(running === null ? `${t("agentSection")}: ` : "") + parts.join(" · ")}</Typography.Text>
      </Space>
    </Button>
  );
}

const ACTIVITY_PAGE = 25;

function Activity({ tick }: { tick: number }): ReactElement {
  const { t } = useTranslate();
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ events: ActivityEvent[]; total: number } | null>(null);

  useEffect(() => {
    let current = true;
    void api
      .events(ACTIVITY_PAGE, (page - 1) * ACTIVITY_PAGE)
      .then((loaded) => {
        if (!current) return;
        const last = Math.max(1, Math.ceil(loaded.total / ACTIVITY_PAGE));
        if (page > last) setPage(last);
        else setData(loaded);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [page, tick]);

  if (data !== null && data.total === 0) return <Empty description={t("emptyActivity")} />;

  return (
    <Table<ActivityEvent>
      rowKey="id"
      loading={data === null}
      dataSource={data?.events ?? []}
      size="small"
      pagination={{ current: page, pageSize: ACTIVITY_PAGE, total: data?.total ?? 0, showSizeChanger: false, onChange: setPage }}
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
