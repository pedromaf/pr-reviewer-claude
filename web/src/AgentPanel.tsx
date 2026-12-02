import type { ReactElement } from "react";
import { Alert, Button, Empty, Flex, List, Popconfirm, Tag, Tooltip, Typography } from "antd";
import { CaretRightOutlined, StopOutlined } from "@ant-design/icons";

import type { AgentComment, AgentQueueSnapshot, AgentRun, PullRequestAgent, QueueEntry } from "./api.ts";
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

export function queueEntry(snapshot: AgentQueueSnapshot | null, repositoryId: number, number: number): QueueEntry | null {
  if (snapshot === null) return null;
  const same = (entry: QueueEntry) => entry.repositoryId === repositoryId && entry.number === number;
  if (snapshot.running !== null && same(snapshot.running)) return snapshot.running;
  return snapshot.queued.find(same) ?? null;
}

export function queuePosition(snapshot: AgentQueueSnapshot | null, repositoryId: number, number: number): "running" | number | null {
  return agentPosition(snapshot === null ? null : { run: null, events: [], comments: [], queue: snapshot }, repositoryId, number);
}

export function RowAgent({
  eligible,
  position,
  onReview,
  onStop,
}: {
  eligible: boolean;
  position: "running" | number | null;
  onReview: () => void;
  onStop: () => void;
}): ReactElement | null {
  const { t } = useTranslate();

  if (position !== null) {
    return (
      <span onClick={(event) => event.stopPropagation()}>
        <Popconfirm title={t(position === "running" ? "agentStopConfirm" : "agentDequeueConfirm")} onConfirm={onStop}>
          <Tag color={position === "running" ? "processing" : "default"} style={{ cursor: "pointer", marginInlineEnd: 0 }}>
            {position === "running" ? t("agentRunning") : t("agentQueued", { n: position })}
          </Tag>
        </Popconfirm>
      </span>
    );
  }
  if (!eligible) return null;

  return (
    <Tooltip title={t("agentReview")}>
      <Button
        size="small"
        icon={<CaretRightOutlined />}
        aria-label={t("agentReview")}
        onClick={(event) => {
          event.stopPropagation();
          onReview();
        }}
      />
    </Tooltip>
  );
}

export function agentPosition(agent: PullRequestAgent | null, repositoryId: number, number: number): "running" | number | null {
  if (agent === null) return null;
  const same = (entry: { repositoryId: number; number: number }) => entry.repositoryId === repositoryId && entry.number === number;
  if (agent.queue.running !== null && same(agent.queue.running)) return "running";
  const index = agent.queue.queued.findIndex(same);
  return index < 0 ? null : index + 1;
}

export function ReviewButton({
  eligible,
  position,
  onReview,
  onStop,
}: {
  eligible: boolean;
  position: "running" | number | null;
  onReview: () => void;
  onStop: () => void;
}): ReactElement {
  const { t } = useTranslate();

  if (position !== null) {
    return (
      <Popconfirm title={t(position === "running" ? "agentStopConfirm" : "agentDequeueConfirm")} onConfirm={onStop}>
        <Button icon={<StopOutlined />} loading={position === "running"}>
          {position === "running" ? t("agentRunning") : t("agentQueued", { n: position })}
        </Button>
      </Popconfirm>
    );
  }

  const button = (
    <Button type="primary" icon={<CaretRightOutlined />} disabled={!eligible} onClick={onReview}>
      {t("agentReview")}
    </Button>
  );
  return eligible ? button : <Tooltip title={t("agentNotEligible")}><span>{button}</span></Tooltip>;
}

export function AgentPanel({ agent }: { agent: PullRequestAgent }): ReactElement {
  const { t } = useTranslate();
  const run = agent.run;

  if (run === null) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("agentNoRun")} />;

  const decision = run.decision === null ? null : DECISION[run.decision];
  const standing = agent.comments.filter((comment) => comment.status !== "dropped");
  const dropped = agent.comments.filter((comment) => comment.status === "dropped");

  return (
    <Flex vertical gap={12}>
      <Flex gap={8} align="center" wrap>
        <Tag color={STATUS[run.status].color} style={{ marginInlineEnd: 0 }}>
          {t(STATUS[run.status].label)}
        </Tag>
        {run.rehearsal ? <Tag style={{ marginInlineEnd: 0 }}>{t("rehearsalTag")}</Tag> : null}
        {decision === null ? null : (
          <Tag color={decision.color} style={{ marginInlineEnd: 0 }}>
            {t(run.rehearsal ? decision.rehearsal : decision.real)}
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

      {run.error === null ? null : (
        <Alert type={run.status === "skipped" ? "info" : "error"} showIcon message={run.error} />
      )}
      {run.summary === null || run.summary === "" ? null : <Typography.Paragraph style={{ marginBottom: 0 }}>{run.summary}</Typography.Paragraph>}

      {standing.length === 0 ? null : <CommentList title={t("agentComments")} comments={standing} />}
      {dropped.length === 0 ? null : <CommentList title={t("agentDropped")} comments={dropped} muted />}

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

function CommentList({ title, comments, muted = false }: { title: string; comments: AgentComment[]; muted?: boolean }): ReactElement {
  const { t } = useTranslate();
  return (
    <Flex vertical gap={4}>
      <Typography.Text strong>{title}</Typography.Text>
      <List
        size="small"
        bordered
        dataSource={comments}
        renderItem={(comment) => (
          <List.Item>
            <Flex vertical gap={4} style={{ width: "100%", opacity: muted ? 0.7 : 1 }}>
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
                {comment.blocking ? <Tag color="red" style={{ marginInlineEnd: 0 }}>{t("blockingTag")}</Tag> : null}
                <Tag color={COMMENT[comment.status].color} style={{ marginInlineEnd: 0 }}>
                  {t(COMMENT[comment.status].label)}
                </Tag>
              </Flex>
              {comment.snippet === null ? null : (
                <div style={{ border: "1px solid var(--ant-color-border-secondary)", borderRadius: 6, overflow: "hidden" }}>
                  <Snippet lines={comment.snippet} />
                </div>
              )}
              <Typography.Text style={{ whiteSpace: "pre-wrap" }}>{comment.body}</Typography.Text>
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
