import { useState } from "react";
import type { ReactElement } from "react";
import { Alert, App as AntApp, Button, Empty, Flex, Input, List, Popconfirm, Tag, Tooltip, Typography } from "antd";
import {
  CaretRightOutlined,
  CheckOutlined,
  CloseOutlined,
  EditOutlined,
  MessageOutlined,
  SendOutlined,
  StopOutlined,
} from "@ant-design/icons";

import { api, type AgentComment, type AgentQueueSnapshot, type AgentRun, type PullRequestAgent, type QueueEntry } from "./api.ts";
import { runFailure } from "./failures.ts";
import { useTranslate, type MessageKey } from "./i18n.ts";
import { Snippet } from "./Snippet.tsx";

const STATUS: Record<AgentRun["status"], { label: MessageKey; color: string }> = {
  queued: { label: "runQueued", color: "default" },
  running: { label: "runRunning", color: "processing" },
  done: { label: "runDone", color: "green" },
  needs_you: { label: "runNeedsYou", color: "gold" },
  skipped: { label: "runSkipped", color: "default" },
  stale: { label: "runStale", color: "orange" },
  failed: { label: "runFailed", color: "red" },
  cancelled: { label: "runCancelled", color: "default" },
};

const DECISION: Record<NonNullable<AgentRun["decision"]>, { rehearsal: MessageKey; real: MessageKey; color: string }> = {
  request_changes: { rehearsal: "decisionWouldRequestChanges", real: "decisionRequestChanges", color: "orange" },
  approve: { rehearsal: "decisionWouldApprove", real: "decisionApprove", color: "green" },
  needs_you: { rehearsal: "decisionNeedsYou", real: "decisionNeedsYou", color: "gold" },
};

const THREAD: Record<NonNullable<AgentComment["threadStatus"]>, { label: MessageKey; color: string }> = {
  fixed: { label: "threadFixed", color: "green" },
  author_right: { label: "threadAuthorRight", color: "cyan" },
  still_open: { label: "threadStillOpen", color: "orange" },
};

const COMMENT: Record<AgentComment["status"], { label: MessageKey; color: string }> = {
  kept: { label: "commentKept", color: "blue" },
  fixed: { label: "commentFixed", color: "purple" },
  dropped: { label: "commentDropped", color: "default" },
  posted: { label: "commentPosted", color: "green" },
  failed: { label: "commentFailed", color: "red" },
};

export type Position = "running" | "paused" | number | null;

export function queueEntry(snapshot: AgentQueueSnapshot | null, repositoryId: number, number: number): QueueEntry | null {
  if (snapshot === null) return null;
  const same = (entry: QueueEntry) => entry.repositoryId === repositoryId && entry.number === number;
  if (snapshot.running !== null && same(snapshot.running)) return snapshot.running;
  return snapshot.queued.find(same) ?? (snapshot.paused ?? []).find(same) ?? null;
}

export function queuePosition(snapshot: AgentQueueSnapshot | null, repositoryId: number, number: number): Position {
  return agentPosition(snapshot === null ? null : { run: null, conversation: [], events: [], comments: [], queue: snapshot }, repositoryId, number);
}

const RUNNING: Partial<Record<MessageKey, MessageKey>> = { authorStart: "authorRunning" };

export function RowAgent({
  eligible,
  position,
  onReview,
  onStop,
  label = "agentReview",
}: {
  eligible: boolean;
  position: Position;
  onReview: () => void;
  onStop: () => void;
  label?: MessageKey;
}): ReactElement | null {
  const { t } = useTranslate();

  if (position === "paused") {
    return (
      <span onClick={(event) => event.stopPropagation()}>
        <Popconfirm title={t("resumeConfirm")} onConfirm={onReview}>
          <Tag color="gold" style={{ cursor: "pointer", marginInlineEnd: 0 }}>
            {t("agentPaused")}
          </Tag>
        </Popconfirm>
      </span>
    );
  }

  if (position !== null) {
    return (
      <span onClick={(event) => event.stopPropagation()}>
        <Popconfirm title={t(position === "running" ? "agentStopConfirm" : "agentDequeueConfirm")} onConfirm={onStop}>
          <Tag color={position === "running" ? "processing" : "default"} style={{ cursor: "pointer", marginInlineEnd: 0 }}>
            {position === "running" ? t(RUNNING[label] ?? "agentRunning") : t("agentQueued", { n: position })}
          </Tag>
        </Popconfirm>
      </span>
    );
  }
  if (!eligible) return null;

  return (
    <Tooltip title={t(label)}>
      <Button
        size="small"
        icon={<CaretRightOutlined />}
        aria-label={t(label)}
        onClick={(event) => {
          event.stopPropagation();
          onReview();
        }}
      />
    </Tooltip>
  );
}

export function agentPosition(agent: PullRequestAgent | null, repositoryId: number, number: number): Position {
  if (agent === null) return null;
  const same = (entry: { repositoryId: number; number: number }) => entry.repositoryId === repositoryId && entry.number === number;
  if (agent.queue.running !== null && same(agent.queue.running)) return "running";
  if ((agent.queue.paused ?? []).some(same)) return "paused";
  const index = agent.queue.queued.findIndex(same);
  return index < 0 ? null : index + 1;
}

export function ReviewButton({
  eligible,
  position,
  onReview,
  onStop,
  label = "agentReview",
  notEligible = "agentNotEligible",
}: {
  eligible: boolean;
  position: Position;
  onReview: () => void;
  onStop: () => void;
  label?: MessageKey;
  notEligible?: MessageKey;
}): ReactElement {
  const { t } = useTranslate();

  if (position === "paused") {
    return (
      <Button type="primary" icon={<CaretRightOutlined />} onClick={onReview}>
        {t("resume")}
      </Button>
    );
  }

  if (position !== null) {
    return (
      <Popconfirm title={t(position === "running" ? "agentStopConfirm" : "agentDequeueConfirm")} onConfirm={onStop}>
        <Button icon={<StopOutlined />} loading={position === "running"}>
          {position === "running" ? t(RUNNING[label] ?? "agentRunning") : t("agentQueued", { n: position })}
        </Button>
      </Popconfirm>
    );
  }

  const button = (
    <Button type="primary" icon={<CaretRightOutlined />} disabled={!eligible} onClick={onReview}>
      {t(label)}
    </Button>
  );
  return eligible ? button : <Tooltip title={t(notEligible)}><span>{button}</span></Tooltip>;
}

export function AgentPanel({
  agent,
  reviewText,
  onChanged,
}: {
  agent: PullRequestAgent;
  reviewText: boolean;
  onChanged: () => void;
}): ReactElement {
  const { t, locale } = useTranslate();
  const { message } = AntApp.useApp();
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const run = agent.run;

  if (run === null) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("agentNoRun")} />;

  const decision = run.decision === null ? null : DECISION[run.decision];
  const standing = agent.comments.filter((comment) => comment.status !== "dropped");
  const dropped = agent.comments.filter((comment) => comment.status === "dropped");
  const deciding = run.publishable && run.status === "needs_you";
  const applying = run.publishable && run.status === "done";
  const approved = standing.filter((comment) => (deciding ? comment.choice === "approved" : comment.choice !== "rejected"));
  const pending = deciding && standing.some((comment) => comment.choice === "pending");
  const verdict =
    approved.some((comment) => comment.inReplyTo === null) || run.threads.some((thread) => thread.status === "still_open")
      ? t("verdictRequestChanges")
      : t("verdictApprove");

  const act = async (work: () => Promise<unknown>): Promise<void> => {
    setBusy(true);
    try {
      await work();
      onChanged();
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Flex vertical gap={12}>
      <Flex gap={8} align="center" wrap>
        <Tag color={STATUS[run.status].color} style={{ marginInlineEnd: 0 }}>
          {t(STATUS[run.status].label)}
        </Tag>
        {run.rehearsal ? <Tag style={{ marginInlineEnd: 0 }}>{t("rehearsalTag")}</Tag> : null}
        {decision === null ? null : (
          <Tag color={decision.color} style={{ marginInlineEnd: 0 }}>
            {t(run.rehearsal && run.appliedAt === null ? decision.rehearsal : decision.real)}
          </Tag>
        )}
        {run.appliedAt === null ? null : (
          <Tag color="green" style={{ marginInlineEnd: 0 }}>
            {t("publishedAt", { at: new Date(run.appliedAt).toLocaleString() })}
          </Tag>
        )}
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {[
            run.mode === "rereview" ? t("agentRereview") : null,
            run.model,
            run.costUsd === null ? null : `US$ ${run.costUsd.toFixed(4)}`,
            new Date(run.finishedAt ?? run.startedAt ?? run.createdAt).toLocaleString(),
          ]
            .filter((part) => part !== null)
            .join(" · ")}
        </Typography.Text>
      </Flex>

      {agent.conversation.length === 0 ? null : (
        <Flex vertical gap={6}>
          {agent.conversation.map((exchange, index) => (
            <Flex key={index} vertical gap={2}>
              <Typography.Text>
                <Typography.Text strong>{t("you")}:</Typography.Text> {exchange.note}
              </Typography.Text>
              {exchange.reply === null ? null : (
                <Typography.Text>
                  <Typography.Text strong>{t("agentSection")}:</Typography.Text> {exchange.reply}
                </Typography.Text>
              )}
            </Flex>
          ))}
        </Flex>
      )}

      {run.error === null ? null : (
        <Alert type={run.status === "skipped" ? "info" : "error"} showIcon message={runFailure(run, locale)} />
      )}
      {reviewText && (deciding || applying) ? (
        <Flex vertical gap={2}>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t("reviewTextLabel")}
          </Typography.Text>
          <Typography.Paragraph
            style={{ marginBottom: 0 }}
            editable={{
              onChange: (text) => {
                if (text.trim() !== "" && text.trim() !== run.summary) void act(() => api.setRunSummary(run.id, text.trim()));
              },
            }}
          >
            {run.summary ?? ""}
          </Typography.Paragraph>
        </Flex>
      ) : run.summary === null || run.summary === "" ? null : (
        <Typography.Paragraph style={{ marginBottom: 0 }}>{run.summary}</Typography.Paragraph>
      )}

      {standing.length === 0 ? null : (
        <CommentList
          title={t("agentComments")}
          comments={standing}
          choosing={deciding}
          onChoose={(comment, choice, body) => void act(() => api.chooseComment(comment.id, choice, body))}
        />
      )}
      {dropped.length === 0 ? null : <CommentList title={t("agentDropped")} comments={dropped} muted />}

      {deciding ? (
        <Flex gap={8} align="center" wrap>
          <Popconfirm
            title={t("publishConfirm", { n: approved.length, verdict })}
            disabled={pending}
            onConfirm={() => void act(() => api.publishRun(run.id))}
          >
            <Button type="primary" icon={<SendOutlined />} disabled={pending} loading={busy}>
              {t("publish")}
            </Button>
          </Popconfirm>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {pending ? t("choosePending") : t("publishPreview", { n: approved.length, verdict })}
          </Typography.Text>
        </Flex>
      ) : null}

      {applying ? (
        <Popconfirm title={t("applyConfirm", { n: approved.length, verdict })} onConfirm={() => void act(() => api.publishRun(run.id))}>
          <Button icon={<SendOutlined />} loading={busy} style={{ width: "fit-content" }}>
            {t("applyReview")}
          </Button>
        </Popconfirm>
      ) : null}

      {deciding || applying ? (
        <Flex vertical gap={6}>
          <Typography.Text strong>{t("talkToAgent")}</Typography.Text>
          <Input.TextArea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            autoSize={{ minRows: 2, maxRows: 8 }}
            placeholder={t("talkPlaceholder")}
          />
          <Button
            icon={<MessageOutlined />}
            disabled={draft.trim() === ""}
            loading={busy}
            style={{ width: "fit-content" }}
            onClick={() =>
              void act(async () => {
                await api.reviseRun(run.id, draft.trim());
                setDraft("");
              })
            }
          >
            {t("send")}
          </Button>
        </Flex>
      ) : null}

      {agent.events.length === 0 ? null : (
        <details>
          <summary style={{ cursor: "pointer" }}>
            <Typography.Text type="secondary">{t("agentLog", { n: agent.events.length })}</Typography.Text>
          </summary>
          <Flex vertical gap={2} style={{ marginTop: 6, maxHeight: 280, overflowY: "auto", fontFamily: "monospace", fontSize: 12 }}>
            {agent.events.map((event) => (
              <Typography.Text key={event.seq} type="secondary" style={{ fontSize: 12 }}>
                {new Date(event.at).toLocaleTimeString()} [{event.pass}] {event.kind}
                {event.detail === null ? "" : ` ${event.detail}`}
              </Typography.Text>
            ))}
          </Flex>
        </details>
      )}
    </Flex>
  );
}

function CommentList({
  title,
  comments,
  muted = false,
  choosing = false,
  onChoose,
}: {
  title: string;
  comments: AgentComment[];
  muted?: boolean;
  choosing?: boolean;
  onChoose?: (comment: AgentComment, choice: AgentComment["choice"], body: string | null) => void;
}): ReactElement {
  const { t } = useTranslate();
  const [editing, setEditing] = useState<{ id: number; text: string } | null>(null);

  return (
    <Flex vertical gap={4}>
      <Typography.Text strong>{title}</Typography.Text>
      <List
        size="small"
        bordered
        dataSource={comments}
        renderItem={(comment) => (
          <List.Item>
            <Flex vertical gap={4} style={{ width: "100%", opacity: muted || comment.choice === "rejected" ? 0.6 : 1 }}>
              <Flex gap={6} align="center" wrap>
                <Typography.Text style={{ fontFamily: comment.inReplyTo === null ? "monospace" : undefined, fontSize: 12 }}>
                  {comment.inReplyTo !== null
                    ? t("agentReplyInThread")
                    : comment.path === null
                      ? t("agentWholePullRequest")
                      : `${comment.path}${comment.line === null ? "" : `:${comment.line}`}`}
                </Typography.Text>
                {comment.threadStatus === null ? null : (
                  <Tag color={THREAD[comment.threadStatus].color} style={{ marginInlineEnd: 0 }}>
                    {t(THREAD[comment.threadStatus].label)}
                  </Tag>
                )}
                <Tag color={COMMENT[comment.status].color} style={{ marginInlineEnd: 0 }}>
                  {t(COMMENT[comment.status].label)}
                </Tag>
                {comment.doubt === null ? null : (
                  <Tag color="gold" style={{ marginInlineEnd: 0 }}>
                    {t("doubtTag")}
                  </Tag>
                )}
                {choosing && onChoose !== undefined ? (
                  <Flex gap={4} style={{ marginInlineStart: "auto" }}>
                    <Button
                      size="small"
                      type={comment.choice === "approved" ? "primary" : "default"}
                      icon={<CheckOutlined />}
                      onClick={() => onChoose(comment, comment.choice === "approved" ? "pending" : "approved", null)}
                    >
                      {t("approveComment")}
                    </Button>
                    <Button
                      size="small"
                      danger={comment.choice === "rejected"}
                      type={comment.choice === "rejected" ? "primary" : "default"}
                      icon={<CloseOutlined />}
                      onClick={() => onChoose(comment, comment.choice === "rejected" ? "pending" : "rejected", null)}
                    >
                      {t("rejectComment")}
                    </Button>
                    <Button size="small" icon={<EditOutlined />} onClick={() => setEditing({ id: comment.id, text: comment.body })}>
                      {t("edit")}
                    </Button>
                  </Flex>
                ) : null}
              </Flex>
              {comment.doubt === null ? null : (
                <Typography.Text type="warning" style={{ fontSize: 12 }}>
                  {t("doubtLabel")}: {comment.doubt}
                </Typography.Text>
              )}
              {comment.snippet === null ? null : (
                <div style={{ border: "1px solid var(--ant-color-border-secondary)", borderRadius: 6, overflow: "hidden" }}>
                  <Snippet lines={comment.snippet} />
                </div>
              )}
              {editing?.id === comment.id ? (
                <Flex vertical gap={6}>
                  <Input.TextArea
                    value={editing.text}
                    onChange={(event) => setEditing({ id: comment.id, text: event.target.value })}
                    autoSize={{ minRows: 3, maxRows: 12 }}
                  />
                  <Flex gap={6}>
                    <Button
                      size="small"
                      type="primary"
                      disabled={editing.text.trim() === ""}
                      onClick={() => {
                        onChoose?.(comment, comment.choice === "pending" ? "approved" : comment.choice, editing.text.trim());
                        setEditing(null);
                      }}
                    >
                      {t("save")}
                    </Button>
                    <Button size="small" onClick={() => setEditing(null)}>
                      {t("cancel")}
                    </Button>
                  </Flex>
                </Flex>
              ) : (
                <Typography.Text style={{ whiteSpace: "pre-wrap" }}>{comment.body}</Typography.Text>
              )}
              {comment.note === null ? null : (
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {comment.note}
                </Typography.Text>
              )}
            </Flex>
          </List.Item>
        )}
      />
    </Flex>
  );
}
