import type { ReactElement } from "react";
import { Badge, Button, Empty, Flex, List, Popover, Typography } from "antd";
import { BellOutlined } from "@ant-design/icons";

import type { NotificationItem } from "./api.ts";
import { useTranslate, type Locale, type Translate } from "./i18n.ts";
import { unableReason } from "./failures.ts";

export function notificationTitle(item: NotificationItem, t: Translate): string {
  switch (item.kind) {
    case "needs_you":
      return t("notifNeedsYou");
    case "to_review":
      return t(item.detail["reason"] === "updated" ? "notifToReviewUpdated" : "notifToReviewNew");
    case "queue_done":
      return t("notifQueueDone");
    case "author_needs_you":
      return t("notifAuthorNeedsYou");
    case "author_unable":
      return t("notifAuthorUnable");
    case "author_done":
      return t(item.detail["rehearsal"] === 1 ? "notifAuthorRehearsal" : "notifAuthorDone");
  }
}

export function notificationBody(item: NotificationItem, t: Translate, locale: Locale): string {
  if (item.kind === "queue_done") {
    return t("notifQueueDoneDetail", { total: item.detail["total"] ?? 0, needsYou: item.detail["needsYou"] ?? 0 });
  }
  if (item.kind === "author_unable") {
    const reason = unableReason(item.detail, locale);
    if (reason !== "") return `${item.label ?? ""} — ${reason}`;
  }
  return item.label ?? "";
}

export function NotificationBell({
  items,
  unread,
  onOpen,
  onReadAll,
  onClear,
}: {
  items: NotificationItem[];
  unread: number;
  onOpen: (item: NotificationItem) => void;
  onReadAll: () => void;
  onClear: () => void;
}): ReactElement {
  const { t, locale } = useTranslate();

  const content = (
    <Flex vertical gap={8} style={{ width: 380, maxWidth: "80vw" }}>
      <Flex justify="space-between" align="center">
        <Typography.Text strong>{t("notifications")}</Typography.Text>
        <Flex gap={4}>
          <Button size="small" type="link" disabled={unread === 0} onClick={onReadAll}>
            {t("markAllRead")}
          </Button>
          <Button size="small" type="link" danger disabled={items.length === 0} onClick={onClear}>
            {t("clearNotifications")}
          </Button>
        </Flex>
      </Flex>
      {items.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("noNotifications")} />
      ) : (
        <List
          size="small"
          dataSource={items}
          style={{ maxHeight: 420, overflowY: "auto" }}
          renderItem={(item) => (
            <List.Item style={{ cursor: "pointer" }} onClick={() => onOpen(item)}>
              <Flex vertical gap={2} style={{ minWidth: 0, width: "100%" }}>
                <Typography.Text strong={item.readAt === null} type={item.readAt === null ? undefined : "secondary"}>
                  {notificationTitle(item, t)}
                </Typography.Text>
                <Typography.Text type="secondary" ellipsis style={{ fontSize: 12 }}>
                  {notificationBody(item, t, locale)}
                </Typography.Text>
                <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                  {new Date(item.createdAt).toLocaleString()}
                </Typography.Text>
              </Flex>
            </List.Item>
          )}
        />
      )}
    </Flex>
  );

  return (
    <Popover content={content} trigger="click" placement="bottomRight">
      <Badge count={unread} size="small" offset={[-4, 4]}>
        <Button icon={<BellOutlined />} aria-label={t("notifications")} />
      </Badge>
    </Popover>
  );
}
