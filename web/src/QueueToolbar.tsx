import type { ReactElement } from "react";
import { Button, Card, Divider, Flex, Popconfirm, Select, Typography } from "antd";
import { CaretRightOutlined, ReloadOutlined, SyncOutlined } from "@ant-design/icons";

import type { QueueItem, Repository } from "./api.ts";
import { useTranslate, type MessageKey } from "./i18n.ts";
import { QueueSummary } from "./Queue.tsx";

export function QueueToolbar({
  repositories,
  selected,
  onSelect,
  items,
  showSummary,
  lastRunAt,
  refreshing,
  onRefresh,
  canSyncAll,
  onSyncAll,
  syncAllConfirm,
  reviewAll,
}: {
  repositories: Repository[];
  selected: number | undefined;
  onSelect: (repositoryId: number) => void;
  items: QueueItem[];
  showSummary: boolean;
  lastRunAt: string | null;
  refreshing: boolean;
  onRefresh: () => void;
  canSyncAll: boolean;
  onSyncAll: () => void;
  syncAllConfirm: MessageKey;
  reviewAll?: { count: number; onReviewAll: () => void };
}): ReactElement {
  const { t } = useTranslate();

  return (
    <Card size="small" styles={{ body: { paddingBlock: 10 } }}>
      <Flex justify="space-between" align="center" gap={12} wrap>
        <Flex align="center" gap={12} wrap>
          <Select
            style={{ minWidth: 240 }}
            placeholder={t("pickRepository")}
            value={selected}
            onChange={onSelect}
            disabled={repositories.length === 0}
            options={repositories.map((repository) => ({ value: repository.id, label: repository.name }))}
          />
          {showSummary ? (
            <>
              <Divider type="vertical" style={{ marginInline: 0 }} />
              <QueueSummary items={items} />
            </>
          ) : null}
        </Flex>

        <Flex align="center" gap={12} wrap>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t("lastRun")}: {lastRunAt === null ? t("never") : new Date(lastRunAt).toLocaleTimeString()}
          </Typography.Text>
          {reviewAll === undefined || reviewAll.count === 0 ? null : (
            <Popconfirm title={t("reviewAllConfirm", { n: reviewAll.count })} onConfirm={reviewAll.onReviewAll} overlayStyle={{ maxWidth: 360 }}>
              <Button type="primary" icon={<CaretRightOutlined />} disabled={refreshing}>
                {t("reviewAll", { n: reviewAll.count })}
              </Button>
            </Popconfirm>
          )}
          {canSyncAll ? (
            <Popconfirm title={t(syncAllConfirm)} onConfirm={onSyncAll} overlayStyle={{ maxWidth: 360 }}>
              <Button icon={<SyncOutlined />} disabled={refreshing}>
                {t("syncAll")}
              </Button>
            </Popconfirm>
          ) : null}
          <Button
            icon={<ReloadOutlined />}
            loading={refreshing}
            disabled={selected === undefined}
            onClick={onRefresh}
          >
            {t("refresh")}
          </Button>
        </Flex>
      </Flex>
    </Card>
  );
}
