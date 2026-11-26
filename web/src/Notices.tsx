import type { ReactElement } from "react";
import { App as AntApp, Button, Card, Empty, List, Space, Typography } from "antd";
import { CopyOutlined } from "@ant-design/icons";

import type { QueueItem } from "./api.ts";
import { useTranslate, type Translate } from "./i18n.ts";
import { buildNotices, type Notice } from "./notices.ts";

export function Notices({ items }: { items: QueueItem[] }): ReactElement {
  const { t } = useTranslate();
  const { message } = AntApp.useApp();
  const notices = buildNotices(items);

  if (notices.length === 0) return <Empty description={t("noticesEmpty")} />;

  const copy = async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      message.success(t("copied"));
    } catch {
      message.error(t("copyFailed"));
    }
  };

  return (
    <Space direction="vertical" size="middle" style={{ width: "100%" }}>
      <Typography.Text type="secondary">{t("noticesHint")}</Typography.Text>

      {notices.map((notice) => (
        <Card
          key={notice.person}
          size="small"
          title={notice.person}
          extra={
            <Button
              size="small"
              icon={<CopyOutlined />}
              onClick={() => void copy(asText(notice, t))}
            >
              {t("copy")}
            </Button>
          }
        >
          <List
            size="small"
            dataSource={notice.lines}
            renderItem={(line) => (
              <List.Item>
                <Space size={6} wrap>
                  <Typography.Link href={line.url} target="_blank" rel="noreferrer">
                    {line.repository} #{line.number}
                  </Typography.Link>
                  <Typography.Text>{t(line.message, line.values)}</Typography.Text>
                </Space>
              </List.Item>
            )}
          />
        </Card>
      ))}
    </Space>
  );
}

export function asText(notice: Notice, t: Translate): string {
  const lines = notice.lines.map(
    (line) => `- ${line.repository} #${line.number}: ${t(line.message, line.values)}\n  ${line.url}`,
  );

  return `${notice.person},\n\n${lines.join("\n")}`;
}
