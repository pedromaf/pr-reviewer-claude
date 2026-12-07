import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { Alert, App as AntApp, Button, Collapse, Empty, Flex, Input, List, Popconfirm, Space, Tag, Typography } from "antd";
import { CheckOutlined, CloseOutlined, SendOutlined } from "@ant-design/icons";

import { api, type AuthorReply, type AuthorView, type SuiteRecord } from "./api.ts";
import { runFailure } from "./failures.ts";
import { useTranslate, type MessageKey, type Translate } from "./i18n.ts";

const STATUS: Record<string, { label: MessageKey; color: string }> = {
  queued: { label: "authorStatusQueued", color: "default" },
  running: { label: "authorStatusRunning", color: "processing" },
  needs_you: { label: "authorStatusNeedsYou", color: "gold" },
  done: { label: "authorStatusDone", color: "green" },
  unable: { label: "authorStatusUnable", color: "orange" },
  stale: { label: "authorStatusStale", color: "orange" },
  failed: { label: "authorStatusFailed", color: "red" },
  cancelled: { label: "authorStatusCancelled", color: "default" },
};

const OUTCOME: Record<AuthorReply["outcome"], { label: MessageKey; color: string }> = {
  fixed: { label: "authorOutcomeFixed", color: "green" },
  disagree: { label: "authorOutcomeDisagree", color: "orange" },
  question: { label: "authorOutcomeQuestion", color: "blue" },
};

const monospace = { fontFamily: "ui-monospace, SFMono-Regular, Consolas, monospace", fontSize: 12 };

function suiteText(suite: SuiteRecord, t: Translate): string {
  if (suite.timedOut) return t("authorSuiteTimedOut");
  if (suite.failing !== null && suite.total !== null) {
    return suite.failing.length === 0 ? t("authorSuitePassed", { total: suite.total }) : t("authorSuiteFailing", { failing: suite.failing.length, total: suite.total });
  }
  return suite.code === 0 ? t("authorSuiteExitZero") : t("authorSuiteExit", { code: suite.code });
}

export function AuthorPanel({ view, onChanged }: { view: AuthorView; onChanged: () => void }): ReactElement {
  const { t, locale } = useTranslate();
  const { message } = AntApp.useApp();
  const [edits, setEdits] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const run = view.run;

  useEffect(() => setEdits({}), [run?.id]);

  const fail = (cause: unknown): void => void message.error(cause instanceof Error ? cause.message : String(cause));

  if (run === null) {
    return (
      <Flex vertical gap={12}>
        {view.environment ? null : <Alert type="warning" showIcon message={t("authorNoEnvironment")} />}
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("authorNoRun")} />
      </Flex>
    );
  }

  const status = STATUS[run.status] ?? STATUS["queued"]!;
  const finished = run.status === "done" || run.status === "needs_you";
  const deciding = run.appliedAt === null && (run.status === "needs_you" || (run.status === "done" && run.rehearsal && run.resultHead !== run.startHead));
  const drafts = view.replies.filter((reply) => reply.status === "draft");
  const pending = drafts.filter((reply) => reply.choice === "pending").length;

  const choose = async (reply: AuthorReply, choice: AuthorReply["choice"]): Promise<void> => {
    try {
      const body = edits[reply.id];
      await api.chooseAuthorReply(reply.id, choice, body === undefined || body === reply.body ? null : body);
      onChanged();
    } catch (cause) {
      fail(cause);
    }
  };

  const publish = async (): Promise<void> => {
    setBusy(true);
    try {
      await api.publishAuthor(run.id);
      message.success(t("authorPublished"));
    } catch (cause) {
      fail(cause);
    } finally {
      setBusy(false);
      onChanged();
    }
  };

  return (
    <Flex vertical gap={12}>
      <Flex gap={8} align="center" wrap>
        <Tag color={status.color}>{t(status.label)}</Tag>
        {run.rehearsal ? <Tag color="purple">{t("agentRehearsal")}</Tag> : null}
        {run.appliedAt !== null ? <Tag color="green">{t("authorApplied")}</Tag> : null}
        {run.work?.mergedBase ? <Tag>{t(finished ? "authorWorkMerged" : "authorWorkBehind")}</Tag> : null}
        {run.work?.conflict ? <Tag color="orange">{t(finished ? "authorWorkConflict" : "authorWorkConflicted")}</Tag> : null}
        {run.work !== null && run.work.threads > 0 ? <Tag>{t("authorWorkThreads", { n: run.work.threads })}</Tag> : null}
        {run.costUsd === null ? null : (
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            US$ {run.costUsd.toFixed(2)}
          </Typography.Text>
        )}
      </Flex>

      {run.error === null ? null : <Alert type={run.status === "failed" ? "error" : "warning"} showIcon message={runFailure(run, locale)} />}
      {run.summary === null || run.summary === "" ? null : <Typography.Paragraph style={{ whiteSpace: "pre-wrap", margin: 0 }}>{run.summary}</Typography.Paragraph>}

      {run.baseline === null && run.final === null ? null : (
        <Flex vertical gap={4}>
          {run.baseline === null ? null : (
            <Typography.Text>
              <Typography.Text type="secondary">{t("authorBaseline")}: </Typography.Text>
              {suiteText(run.baseline, t)}
            </Typography.Text>
          )}
          {run.final === null ? null : (
            <Typography.Text>
              <Typography.Text type="secondary">{t("authorFinal")}: </Typography.Text>
              {suiteText(run.final, t)}
            </Typography.Text>
          )}
        </Flex>
      )}

      {run.commits.length === 0 ? null : (
        <List
          size="small"
          header={<Typography.Text strong>{t("authorCommits")}</Typography.Text>}
          dataSource={run.commits}
          renderItem={(commit) => (
            <List.Item>
              <Typography.Text code>{commit.sha.slice(0, 8)}</Typography.Text> {commit.message}
            </List.Item>
          )}
        />
      )}

      {view.replies.length === 0 ? null : (
        <List
          size="small"
          header={<Typography.Text strong>{t("authorReplies")}</Typography.Text>}
          dataSource={view.replies}
          renderItem={(reply) => {
            const outcome = OUTCOME[reply.outcome];
            const editable = deciding && reply.status === "draft";
            return (
              <List.Item style={{ display: "block" }}>
                <Flex vertical gap={6}>
                  <Flex gap={8} align="center" wrap>
                    <Tag color={outcome.color}>{t(outcome.label)}</Tag>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {reply.path === null ? t("authorGeneralThread") : `${reply.path}${reply.line === null ? "" : `:${reply.line}`}`}
                    </Typography.Text>
                    {reply.status === "draft" ? null : <Tag>{t(`authorReply_${reply.status}` as MessageKey)}</Tag>}
                    {reply.choice === "approved" ? <Tag color="green">{t("authorChoiceApproved")}</Tag> : null}
                    {reply.choice === "rejected" ? <Tag color="red">{t("authorChoiceRejected")}</Tag> : null}
                  </Flex>
                  {editable ? (
                    <Input.TextArea
                      autoSize={{ minRows: 2, maxRows: 10 }}
                      value={edits[reply.id] ?? reply.body}
                      onChange={(event) => setEdits((current) => ({ ...current, [reply.id]: event.target.value }))}
                    />
                  ) : (
                    <Typography.Paragraph style={{ whiteSpace: "pre-wrap", margin: 0 }} type={reply.status === "dropped" ? "secondary" : undefined} delete={reply.status === "dropped"}>
                      {reply.body}
                    </Typography.Paragraph>
                  )}
                  {reply.note === null ? null : (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {reply.note}
                    </Typography.Text>
                  )}
                  {editable ? (
                    <Space>
                      <Button size="small" icon={<CheckOutlined />} type={reply.choice === "approved" ? "primary" : "default"} onClick={() => void choose(reply, "approved")}>
                        {t("approveComment")}
                      </Button>
                      <Button size="small" icon={<CloseOutlined />} danger={reply.choice === "rejected"} onClick={() => void choose(reply, "rejected")}>
                        {t("rejectComment")}
                      </Button>
                    </Space>
                  ) : null}
                </Flex>
              </List.Item>
            );
          }}
        />
      )}

      {deciding ? (
        <Flex gap={12} align="center" wrap>
          <Popconfirm
            title={t("authorPublishConfirm", { commits: run.commits.length, replies: drafts.filter((reply) => reply.choice === "approved").length })}
            onConfirm={() => void publish()}
          >
            <Button type="primary" icon={<SendOutlined />} loading={busy} disabled={pending > 0}>
              {run.status === "needs_you" ? t("authorPublish") : t("authorApply")}
            </Button>
          </Popconfirm>
          {pending > 0 ? (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {t("authorPending", { n: pending })}
            </Typography.Text>
          ) : null}
        </Flex>
      ) : null}

      <Collapse
        size="small"
        defaultActiveKey={run.status === "running" ? ["log"] : []}
        items={[
          {
            key: "log",
            label: t("authorLog", { n: view.events.length }),
            children: (
              <Flex vertical gap={2} style={{ maxHeight: 360, overflowY: "auto" }}>
                {view.events.map((event) => (
                  <Typography.Text key={event.id} style={monospace}>
                    <Typography.Text type="secondary" style={monospace}>
                      {new Date(event.at).toLocaleTimeString()} · {event.pass}
                    </Typography.Text>{" "}
                    {event.kind}
                    {event.detail === null ? "" : ` — ${event.detail}`}
                  </Typography.Text>
                ))}
              </Flex>
            ),
          },
          ...(run.final !== null || run.baseline !== null
            ? [
                {
                  key: "output",
                  label: t("authorSuiteOutput"),
                  children: <pre style={{ ...monospace, whiteSpace: "pre-wrap", margin: 0, maxHeight: 360, overflowY: "auto" }}>{(run.final ?? run.baseline)!.output}</pre>,
                },
              ]
            : []),
        ]}
      />
    </Flex>
  );
}
