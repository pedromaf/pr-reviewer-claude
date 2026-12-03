import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { App as AntApp, Badge, Button, Card, Checkbox, Collapse, Empty, Flex, List, Typography } from "antd";
import { CopyOutlined } from "@ant-design/icons";

import { api, type Notice, type NoticeLine } from "./api.ts";
import { useTranslate, type Translate } from "./i18n.ts";

type Group = { person: string; lines: NoticeLine[] };

export function noticeText(line: NoticeLine, t: Translate): string {
  return t(line.message, { number: line.number, url: line.url });
}

export function asText(lines: NoticeLine[], t: Translate): string {
  return lines.map((line) => noticeText(line, t)).join("\n");
}

export function splitNotices(notices: Notice[]): { pending: Group[]; sent: Group[] } {
  const pick = (sent: boolean): Group[] =>
    notices
      .map((notice) => ({ person: notice.person, lines: notice.lines.filter((line) => (line.sentAt !== null) === sent) }))
      .filter((group) => group.lines.length > 0);
  return { pending: pick(false), sent: pick(true) };
}

function Message({ line }: { line: NoticeLine }): ReactElement {
  const { t } = useTranslate();
  const text = noticeText(line, t);
  const at = text.indexOf(line.url);

  return (
    <Flex vertical gap={2}>
      <Typography.Text>
        {at < 0 ? (
          text
        ) : (
          <>
            {text.slice(0, at)}
            <Typography.Link href={line.url} target="_blank" rel="noreferrer">
              {line.url}
            </Typography.Link>
            {text.slice(at + line.url.length)}
          </>
        )}
      </Typography.Text>
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        {line.repository} · {line.title}
        {line.sentAt === null ? "" : ` · ${t("noticeSentAt", { when: new Date(line.sentAt).toLocaleString() })}`}
      </Typography.Text>
    </Flex>
  );
}

export function Notices({ tick }: { tick: number }): ReactElement {
  const { t } = useTranslate();
  const { message } = AntApp.useApp();
  const [notices, setNotices] = useState<Notice[] | null>(null);

  useEffect(() => {
    let current = true;
    void api
      .notices()
      .then((loaded) => {
        if (current) setNotices(loaded.notices);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [tick]);

  const copy = async (lines: NoticeLine[]): Promise<void> => {
    try {
      await navigator.clipboard.writeText(asText(lines, t));
      message.success(t("copied"));
    } catch {
      message.error(t("copyFailed"));
    }
  };

  const mark = async (lines: NoticeLine[], sent: boolean): Promise<void> => {
    try {
      const updated = await api.markNotices(
        lines.map((line) => line.key),
        sent,
      );
      setNotices(updated.notices);
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : String(cause));
    }
  };

  if (notices === null) return <Card loading />;

  const { pending, sent } = splitNotices(notices);
  const count = (groups: Group[]): number => groups.reduce((total, group) => total + group.lines.length, 0);

  const card = (group: Group, done: boolean): ReactElement => (
    <Card
      key={group.person}
      size="small"
      title={group.person}
      style={done ? { opacity: 0.7 } : undefined}
      extra={
        <Flex gap={12} align="center">
          {done ? null : (
            <Button size="small" icon={<CopyOutlined />} onClick={() => void copy(group.lines)}>
              {t("copy")}
            </Button>
          )}
          <Checkbox checked={done} onChange={(event) => void mark(group.lines, event.target.checked)}>
            {t("noticeMarkSent")}
          </Checkbox>
        </Flex>
      }
    >
      <List
        size="small"
        dataSource={group.lines}
        renderItem={(line) => (
          <List.Item>
            <Message line={line} />
          </List.Item>
        )}
      />
    </Card>
  );

  return (
    <Flex vertical gap="middle">
      <Typography.Text type="secondary">{t("noticesHint")}</Typography.Text>

      <Flex gap={8} align="center">
        <Typography.Title level={5} style={{ margin: 0 }}>
          {t("noticesToSend")}
        </Typography.Title>
        <Badge count={count(pending)} showZero color={count(pending) === 0 ? "gray" : "blue"} />
      </Flex>
      {pending.length === 0 ? <Empty description={t("noticesEmpty")} /> : pending.map((group) => card(group, false))}

      {sent.length === 0 ? null : (
        <Collapse
          items={[
            {
              key: "sent",
              label: (
                <Flex gap={8} align="center">
                  {t("noticesSent")}
                  <Badge count={count(sent)} color="gray" />
                </Flex>
              ),
              children: (
                <Flex vertical gap="middle">
                  <Typography.Text type="secondary">{t("noticesSentHint")}</Typography.Text>
                  {sent.map((group) => card(group, true))}
                </Flex>
              ),
            },
          ]}
        />
      )}
    </Flex>
  );
}
