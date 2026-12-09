import { useCallback, useEffect, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import {
  Alert,
  Avatar,
  Button,
  Card,
  Col,
  Flex,
  List,
  Modal,
  Popconfirm,
  Result,
  Row,
  Space,
  Tag,
  Timeline,
  Tooltip,
  Typography,
  theme,
} from "antd";
import {
  ArrowLeftOutlined,
  CheckCircleOutlined,
  DownOutlined,
  ExportOutlined,
  MergeCellsOutlined,
  RightOutlined,
  SyncOutlined,
} from "@ant-design/icons";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

import {
  api,
  PullRequestGone,
  type ActionName,
  type Gate,
  type GateReason,
  type PageComment,
  type PullRequestAgent,
  type PullRequestPage as PageData,
} from "./api.ts";
import { AgentPanel, ReviewButton, agentPosition } from "./AgentPanel.tsx";
import { AuthorPanel } from "./AuthorPanel.tsx";
import type { AuthorView } from "./api.ts";
import { EVENT_COLOR, EVENT_LABEL, eventType } from "./events.ts";
import { eventSummary } from "./eventSummary.ts";
import { Snippet } from "./Snippet.tsx";
import { useTranslate, type MessageKey } from "./i18n.ts";
import { GitState, authorHasWork, STATE_COLOR, STATE_LABEL, WAITING_LABEL, initials, reason, reviewable, verdictColor, verdictLabel } from "./Queue.tsx";

const GATE_REASON: Record<GateReason, MessageKey> = {
  draft_not_reviewed: "gateDraftNotReviewed",
  own_pull_request: "gateOwnPullRequest",
  draft_not_merged: "gateDraftNotMerged",
  conflict: "gateConflict",
  merge_check_pending: "gateMergeCheckPending",
  approve_first: "gateApproveFirst",
  needs_approvals: "gateNeedsApprovals",
  sync_off: "gateSyncOff",
  draft_left_alone: "gateDraftLeftAlone",
  fork_not_synced: "gateForkNotSynced",
  conflict_is_authors: "gateConflictIsAuthors",
  other_target: "gateOtherTarget",
  up_to_date: "gateUpToDate",
  unknown_action: "gateUnknownAction",
};

const BUILD: Record<PageData["detail"]["builds"][number]["state"], { label: MessageKey; color: string }> = {
  successful: { label: "buildSuccessful", color: "green" },
  failed: { label: "buildFailed", color: "red" },
  in_progress: { label: "buildInProgress", color: "blue" },
  stopped: { label: "buildStopped", color: "default" },
};

const FILE: Record<PageData["detail"]["files"][number]["status"], { label: MessageKey; color: string }> = {
  added: { label: "fileAdded", color: "green" },
  removed: { label: "fileRemoved", color: "red" },
  modified: { label: "fileModified", color: "blue" },
  renamed: { label: "fileRenamed", color: "purple" },
};

export function PullRequestPage({
  repositoryId,
  number,
  version,
  listed,
  agentTick,
  authorTick,
  onBack,
  onAct,
}: {
  repositoryId: number;
  number: number;
  version: string | null;
  listed: boolean;
  agentTick: number;
  authorTick: number;
  onBack: () => void;
  onAct: (repositoryId: number, number: number, action: ActionName) => Promise<boolean>;
}): ReactElement {
  const { t } = useTranslate();
  const [page, setPage] = useState<PageData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [gone, setGone] = useState<PullRequestGone["state"] | undefined>(undefined);

  const load = useCallback(async (): Promise<void> => {
    try {
      setPage(await api.pullRequest(repositoryId, number));
      setError(null);
    } catch (cause) {
      if (cause instanceof PullRequestGone) {
        setGone(cause.state);
        setError(null);
        return;
      }
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [repositoryId, number]);

  useEffect(() => {
    void load();
  }, [load, version]);

  useEffect(() => {
    if (listed) return;
    api
      .pullRequestState(repositoryId, number)
      .then(({ state }) => {
        if (state !== "open") setGone(state);
      })
      .catch(() => undefined);
  }, [listed, repositoryId, number]);

  const [agent, setAgent] = useState<PullRequestAgent | null>(null);
  const loadAgent = useCallback(async (): Promise<void> => {
    try {
      setAgent(await api.pullRequestAgent(repositoryId, number));
    } catch {
      return;
    }
  }, [repositoryId, number]);

  useEffect(() => {
    void loadAgent();
  }, [loadAgent, agentTick]);

  const [author, setAuthor] = useState<AuthorView | null>(null);
  const loadAuthor = useCallback(async (): Promise<void> => {
    try {
      setAuthor(await api.authorView(repositoryId, number));
    } catch {
      return;
    }
  }, [repositoryId, number]);

  useEffect(() => {
    void loadAuthor();
  }, [loadAuthor, authorTick]);

  const back = (
    <Button icon={<ArrowLeftOutlined />} onClick={onBack}>
      {t("back")}
    </Button>
  );

  const goneNotice =
    gone === undefined ? null : (
      <Modal
        open
        closable={false}
        maskClosable={false}
        keyboard={false}
        title={t(gone === "merged" ? "pullRequestMerged" : gone === "closed" ? "pullRequestClosed" : "pullRequestGone")}
        footer={
          <Button type="primary" icon={<ArrowLeftOutlined />} onClick={onBack}>
            {t("pullRequestGoneBack")}
          </Button>
        }
      >
        {t("pullRequestGoneHint")}
      </Modal>
    );

  if (page === null && error !== null) {
    return <Result status="warning" title={t("pullRequestUnavailable")} subTitle={error} extra={back} />;
  }
  if (page === null) {
    return (
      <>
        <Card loading />
        {goneNotice}
      </>
    );
  }

  const { item, detail } = page;
  const shown = (section: PageData["detail"]["unavailable"][number]["section"]): boolean =>
    !detail.unavailable.some((entry) => entry.section === section);
  const act = async (action: ActionName): Promise<void> => {
    if (await onAct(repositoryId, number, action)) await load();
  };

  const position = agentPosition(agent, repositoryId, number);
  const mine = item.classification.state === "mine";
  const startAuthor = async (): Promise<void> => {
    try {
      await api.startAuthor(repositoryId, number);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
    await loadAuthor();
  };
  const stopAuthor = async (): Promise<void> => {
    const run = author?.run;
    if (run !== null && run !== undefined) await api.queueControls("author").cancel(run.id).catch(() => undefined);
    await loadAuthor();
  };
  const review = async (): Promise<void> => {
    try {
      await api.review(repositoryId, number);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
    await loadAgent();
  };
  const stop = async (): Promise<void> => {
    const entry = agent?.queue.running?.repositoryId === repositoryId && agent.queue.running.number === number
      ? agent.queue.running
      : agent?.queue.queued.find((candidate) => candidate.repositoryId === repositoryId && candidate.number === number);
    if (entry !== undefined && entry !== null) await api.cancelRun(entry.runId).catch(() => undefined);
    await loadAgent();
  };

  return (
    <Flex vertical gap={16} style={{ width: "100%" }}>
      {goneNotice}
      {error === null ? null : <Alert type="warning" showIcon message={error} />}

      <Card size="small" style={{ position: "sticky", insetBlockStart: 64, zIndex: 9 }}>
        <Flex justify="space-between" align="start" gap={12} wrap>
          <Flex gap={12} align="start" style={{ minWidth: 0, flex: "1 1 420px" }}>
            {back}
            <Flex vertical gap={4} style={{ minWidth: 0 }}>
              <Typography.Title level={4} style={{ margin: 0 }}>
                {item.title}
              </Typography.Title>
              <Flex gap={8} align="center" wrap>
                <Typography.Text type="secondary">
                  {item.repository} #{item.number} · {item.author}
                </Typography.Text>
                <Tag color={STATE_COLOR[item.classification.state]} style={{ marginInlineEnd: 0 }}>
                  {t(STATE_LABEL[item.classification.state])}
                </Tag>
                {item.draft ? <Tag style={{ marginInlineEnd: 0 }}>{t("draft")}</Tag> : null}
              </Flex>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                <Typography.Text code>{item.sourceBranch}</Typography.Text> →{" "}
                <Typography.Text code>{item.targetBranch}</Typography.Text> · {t("openedAt")}{" "}
                {new Date(item.createdAt).toLocaleString()}
              </Typography.Text>
            </Flex>
          </Flex>

          <Flex gap={8} wrap>
            {mine ? (
              <ReviewButton
                eligible={authorHasWork(item)}
                position={author?.position ?? null}
                label="authorStart"
                notEligible="authorNotEligible"
                onReview={() => void startAuthor()}
                onStop={() => void stopAuthor()}
              />
            ) : (
              <ReviewButton
                eligible={reviewable(item)}
                position={position}
                onReview={() => void review()}
                onStop={() => void stop()}
              />
            )}
            <Button icon={<ExportOutlined />} href={item.url} target="_blank" rel="noreferrer">
              {t("openInProvider")}
            </Button>
            <GatedAction
              action="sync_with_base"
              gate={item.actions.sync_with_base}
              icon={<SyncOutlined />}
              label={t("actionSync")}
              confirm={t("syncConfirm", { branch: item.targetBranch })}
              onConfirm={act}
            />
            <GatedAction
              action="merge"
              gate={item.actions.merge}
              icon={<MergeCellsOutlined />}
              label={t("actionMerge")}
              confirm={t("mergeConfirm")}
              primary
              onConfirm={act}
            />
          </Flex>
        </Flex>
      </Card>

      <Row gutter={[16, 16]}>
        <Col xs={24} xl={16}>
          <Space direction="vertical" size="middle" style={{ width: "100%" }}>
            <Section id="agent" title={t(mine ? "authorSettingsTitle" : "agentSection")}>
              {mine ? (
                author === null ? null : <AuthorPanel view={author} onChanged={() => void Promise.all([loadAuthor(), load()])} />
              ) : agent === null ? null : (
                <AgentPanel
                  agent={agent}
                  reviewText={page.features.requestChangesBody}
                  onChanged={() => void Promise.all([loadAgent(), load()])}
                />
              )}
            </Section>

            <Section id="description" title={t("prDescription")}>
              {detail.description.trim() === "" ? (
                <Typography.Text type="secondary">{t("noDescription")}</Typography.Text>
              ) : (
                <MarkdownText text={detail.description} />
              )}
            </Section>

            {shown("comments") ? (
              <Section id="comments" title={`${t("prComments")} (${detail.comments.length})`}>
                <Comments comments={detail.comments} />
              </Section>
            ) : null}

            {shown("files") ? (
            <Section id="files" title={`${t("prFiles")} (${detail.files.length})`}>
              <List
                size="small"
                dataSource={detail.files}
                locale={{ emptyText: t("noFiles") }}
                renderItem={(file) => (
                  <List.Item
                    extra={
                      <Typography.Text style={{ whiteSpace: "nowrap" }}>
                        <Typography.Text type="success">+{file.linesAdded}</Typography.Text>{" "}
                        <Typography.Text type="danger">−{file.linesRemoved}</Typography.Text>
                      </Typography.Text>
                    }
                  >
                    <Flex gap={8} align="center" style={{ minWidth: 0 }}>
                      <Tag color={FILE[file.status].color} style={{ marginInlineEnd: 0 }}>
                        {t(FILE[file.status].label)}
                      </Tag>
                      <Typography.Text ellipsis={{ tooltip: file.path }} style={{ fontFamily: "monospace", fontSize: 12 }}>
                        {file.oldPath === null ? file.path : `${file.oldPath} → ${file.path}`}
                      </Typography.Text>
                    </Flex>
                  </List.Item>
                )}
              />
            </Section>
            ) : null}

            {shown("commits") ? (
            <Section id="commits" title={`${t("prCommits")} (${detail.commits.length})`}>
              <List
                size="small"
                dataSource={detail.commits}
                renderItem={(commit) => (
                  <List.Item>
                    <Flex vertical gap={2} style={{ minWidth: 0 }}>
                      <Typography.Text ellipsis={{ tooltip: commit.message }}>
                        {commit.message.split("\n")[0]}
                      </Typography.Text>
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        <Typography.Text code>{commit.hash.slice(0, 8)}</Typography.Text> {commit.author} ·{" "}
                        {commit.date === "" ? "" : new Date(commit.date).toLocaleString()}
                      </Typography.Text>
                    </Flex>
                  </List.Item>
                )}
              />
            </Section>
            ) : null}
          </Space>
        </Col>

        <Col xs={24} xl={8}>
          <Space direction="vertical" size="middle" style={{ width: "100%" }}>
            <Section id="situation" title={t("prSituation")}>
              <Flex vertical gap={10}>
                <Flex vertical gap={2}>
                  <Typography.Text>{t(WAITING_LABEL[item.classification.waitingOn])}</Typography.Text>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {reason(item.classification, t)}
                  </Typography.Text>
                </Flex>
                <GitState item={item} t={t} muted="var(--ant-color-text-tertiary)" />
                <Typography.Text>
                  {t("approvalsOf", { n: item.approvals, min: item.policies.minApprovals })}
                </Typography.Text>
              </Flex>
            </Section>

            <Section id="participants" title={t("prParticipants")}>
              <List
                size="small"
                dataSource={detail.participants}
                locale={{ emptyText: t("noParticipants") }}
                renderItem={(participant) => (
                  <List.Item>
                    <Flex gap={8} align="center" style={{ minWidth: 0, width: "100%" }}>
                      <Avatar size="small" style={{ backgroundColor: verdictColor(participant.verdict), flex: "none" }}>
                        {initials(participant.user.name ?? participant.user.ref)}
                      </Avatar>
                      <Flex vertical style={{ minWidth: 0, flex: 1 }}>
                        <Typography.Text ellipsis>{participant.user.name ?? participant.user.ref}</Typography.Text>
                        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                          {t(participant.role === "reviewer" ? "roleReviewer" : "roleParticipant")}
                        </Typography.Text>
                      </Flex>
                      {participant.verdict === null ? null : (
                        <Tag color={participant.verdict === "approved" ? "green" : "orange"} style={{ marginInlineEnd: 0 }}>
                          {t(verdictLabel(participant.verdict))}
                        </Tag>
                      )}
                    </Flex>
                  </List.Item>
                )}
              />
            </Section>

            <Section id="timeline" title={t("prTimeline")}>
              <Timeline
                items={[
                  ...page.events.map((event) => {
                    const type = eventType(event);
                    const label = EVENT_LABEL[type];
                    return {
                      key: event.id,
                      color: EVENT_COLOR[type] ?? "gray",
                      children: (
                        <TimelineEntry
                          label={label === undefined ? type : t(label)}
                          at={event.at}
                          detail={eventSummary(event, t)}
                        />
                      ),
                    };
                  }),
                  {
                    key: "created",
                    color: "gray",
                    children: <TimelineEntry label={t("eventCreated")} at={item.createdAt} detail={null} />,
                  },
                ]}
              />
            </Section>

            {shown("builds") ? (
            <Section id="builds" title={t("prBuilds")}>
              {detail.builds.length === 0 ? (
                <Typography.Text type="secondary">{t("noBuilds")}</Typography.Text>
              ) : (
                <Flex vertical gap={6}>
                  {detail.builds.map((build) => (
                    <Flex key={`${build.name}-${build.url ?? ""}`} gap={8} align="center" justify="space-between">
                      {build.url === null ? (
                        <Typography.Text ellipsis>{build.name}</Typography.Text>
                      ) : (
                        <Typography.Link href={build.url} target="_blank" rel="noreferrer" ellipsis>
                          {build.name}
                        </Typography.Link>
                      )}
                      <Tag color={BUILD[build.state].color} style={{ marginInlineEnd: 0 }}>
                        {t(BUILD[build.state].label)}
                      </Tag>
                    </Flex>
                  ))}
                </Flex>
              )}
            </Section>
            ) : null}

            {shown("tasks") && page.features.tasks ? (
            <Section id="tasks" title={t("prTasks")}>
              {detail.tasks.length === 0 ? (
                <Typography.Text type="secondary">{t("noTasks")}</Typography.Text>
              ) : (
                <Flex vertical gap={6}>
                  {detail.tasks.map((task) => (
                    <Flex key={task.id} gap={8} align="start">
                      <CheckCircleOutlined
                        style={{ marginTop: 4, color: task.resolved ? "var(--ant-color-success)" : "var(--ant-color-text-quaternary)" }}
                      />
                      <Typography.Text delete={task.resolved} type={task.resolved ? "secondary" : undefined}>
                        {task.body}
                      </Typography.Text>
                    </Flex>
                  ))}
                </Flex>
              )}
            </Section>
            ) : null}

          </Space>
        </Col>
      </Row>
    </Flex>
  );
}

const COLLAPSED_KEY = "pull-request-collapsed";

function readCollapsed(): Set<string> {
  try {
    const stored = window.localStorage.getItem(COLLAPSED_KEY);
    const parsed: unknown = stored === null ? [] : JSON.parse(stored);
    return new Set(Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : []);
  } catch {
    return new Set();
  }
}

function writeCollapsed(collapsed: Set<string>): void {
  try {
    window.localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsed]));
  } catch {
    return;
  }
}

function Section({ id, title, children }: { id: string; title: ReactNode; children: ReactNode }): ReactElement {
  const [open, setOpen] = useState(() => !readCollapsed().has(id));

  const toggle = (): void => {
    const collapsed = readCollapsed();
    if (open) collapsed.add(id);
    else collapsed.delete(id);
    writeCollapsed(collapsed);
    setOpen(!open);
  };

  return (
    <Card
      size="small"
      title={
        <Flex
          gap={8}
          align="center"
          role="button"
          tabIndex={0}
          aria-expanded={open}
          onClick={toggle}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              toggle();
            }
          }}
          style={{ cursor: "pointer", userSelect: "none" }}
        >
          {open ? <DownOutlined style={{ fontSize: 11 }} /> : <RightOutlined style={{ fontSize: 11 }} />}
          {title}
        </Flex>
      }
      styles={open ? undefined : { body: { display: "none" } }}
    >
      {children}
    </Card>
  );
}

function TimelineEntry({ label, at, detail }: { label: string; at: string; detail: string | null }): ReactElement {
  return (
    <Flex vertical>
      <Typography.Text>{label}</Typography.Text>
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        {at === "" ? "" : new Date(at).toLocaleString()}
        {detail === null ? "" : ` · ${detail}`}
      </Typography.Text>
    </Flex>
  );
}

function GatedAction({
  action,
  gate,
  icon,
  label,
  confirm,
  primary = false,
  onConfirm,
}: {
  action: ActionName;
  gate: Gate;
  icon: ReactNode;
  label: string;
  confirm: string;
  primary?: boolean;
  onConfirm: (action: ActionName) => Promise<void>;
}): ReactElement {
  const { t } = useTranslate();
  const button = (
    <Button type={primary ? "primary" : "default"} icon={icon} disabled={!gate.allowed}>
      {label}
    </Button>
  );

  if (!gate.allowed) {
    return (
      <Tooltip title={gate.reason === null ? null : t(GATE_REASON[gate.reason], gate.values ?? undefined)}>
        <span>{button}</span>
      </Tooltip>
    );
  }

  return (
    <Popconfirm title={confirm} onConfirm={() => onConfirm(action)}>
      {button}
    </Popconfirm>
  );
}

function MarkdownText({ text }: { text: string }): ReactElement {
  return (
    <Typography style={{ overflowWrap: "anywhere" }}>
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
        }}
      >
        {text}
      </Markdown>
    </Typography>
  );
}

function Comments({ comments }: { comments: PageComment[] }): ReactElement {
  const { t } = useTranslate();

  if (comments.length === 0) return <Typography.Text type="secondary">{t("noComments")}</Typography.Text>;

  const ids = new Set(comments.map((comment) => comment.id));
  const byDate = [...comments].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const roots = byDate.filter((comment) => comment.parentId === null || !ids.has(comment.parentId));
  const replies = (id: string): PageComment[] => byDate.filter((comment) => comment.parentId === id);

  return (
    <Flex vertical gap={12}>
      {roots.map((root) => (
        <Thread key={root.id} root={root} replies={replies} />
      ))}
    </Flex>
  );
}

function Thread({ root, replies }: { root: PageComment; replies: (id: string) => PageComment[] }): ReactElement {
  const { t } = useTranslate();
  const { token } = theme.useToken();

  return (
    <div style={{ border: `1px solid ${token.colorBorderSecondary}`, borderRadius: token.borderRadius }}>
      {root.inline === null ? null : (
        <div style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}>
          <Flex gap={8} align="center" wrap style={{ padding: "6px 10px" }}>
            <Typography.Text style={{ fontFamily: "monospace", fontSize: 12 }}>
              {root.inline.path}
              {root.inline.to ?? root.inline.from ? `:${root.inline.to ?? root.inline.from}` : ""}
            </Typography.Text>
            {root.inline.outdated || root.snippet === null ? <Tag>{t("outdated")}</Tag> : null}
            {root.resolved ? <Tag color="green">{t("resolved")}</Tag> : null}
          </Flex>
          {root.snippet === null ? null : <Snippet lines={root.snippet} />}
        </div>
      )}
      <div style={{ padding: "8px 10px" }}>
        <CommentBody comment={root} showResolved={root.inline === null} />
        <ReplyList parent={root.id} replies={replies} depth={1} />
      </div>
    </div>
  );
}

function ReplyList({
  parent,
  replies,
  depth,
}: {
  parent: string;
  replies: (id: string) => PageComment[];
  depth: number;
}): ReactElement | null {
  const { token } = theme.useToken();
  const children = replies(parent);
  if (children.length === 0) return null;

  return (
    <Flex
      vertical
      gap={8}
      style={{ marginTop: 8, paddingInlineStart: depth > 3 ? 0 : 14, borderInlineStart: `2px solid ${token.colorBorderSecondary}` }}
    >
      {children.map((child) => (
        <div key={child.id}>
          <CommentBody comment={child} showResolved={false} />
          <ReplyList parent={child.id} replies={replies} depth={depth + 1} />
        </div>
      ))}
    </Flex>
  );
}

function CommentBody({ comment, showResolved }: { comment: PageComment; showResolved: boolean }): ReactElement {
  const { t } = useTranslate();

  return (
    <Flex vertical gap={2}>
      <Flex gap={8} align="center" wrap>
        <Typography.Text strong>{comment.author.name ?? comment.author.ref}</Typography.Text>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {comment.createdAt === "" ? "" : new Date(comment.createdAt).toLocaleString()}
        </Typography.Text>
        {showResolved && comment.resolved ? <Tag color="green">{t("resolved")}</Tag> : null}
      </Flex>
      <MarkdownText text={comment.body} />
    </Flex>
  );
}
