import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { App as AntApp, Button, Card, Descriptions, Empty, Flex, Modal, Popconfirm, Select, Table, Tag, Typography } from "antd";
import { DeleteOutlined, ExportOutlined } from "@ant-design/icons";

import { api, type ActivityEvent, type Repository } from "./api.ts";
import { EVENT_COLOR, EVENT_LABEL, eventType } from "./events.ts";
import { eventSummary } from "./eventSummary.ts";
import { useTranslate, type MessageKey, type Translate } from "./i18n.ts";

const PAGE = 25;

const ACTOR: Record<string, MessageKey> = {
  me: "actorMe",
  reviewer_agent: "actorReviewerAgent",
  author_agent: "actorAuthorAgent",
  sync: "actorSync",
};

function actionLabel(event: ActivityEvent, t: Translate): string {
  const type = eventType(event);
  const key = EVENT_LABEL[type];
  return key === undefined ? type : t(key);
}

function actorLabel(event: ActivityEvent, t: Translate): string {
  if (event.actorName !== null) return event.actorName;
  const key = event.actor === null ? undefined : ACTOR[event.actor];
  return key === undefined ? "—" : t(key);
}

export function Activity({ repositories, tick }: { repositories: Repository[]; tick: number }): ReactElement {
  const { t } = useTranslate();
  const { message } = AntApp.useApp();
  const [repositoryId, setRepositoryId] = useState<number | null>(null);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ events: ActivityEvent[]; total: number } | null>(null);
  const [opened, setOpened] = useState<ActivityEvent | null>(null);
  const [cleared, setCleared] = useState(0);

  useEffect(() => {
    let current = true;
    void api
      .events(PAGE, (page - 1) * PAGE, repositoryId)
      .then((loaded) => {
        if (!current) return;
        const last = Math.max(1, Math.ceil(loaded.total / PAGE));
        if (page > last) setPage(last);
        else setData(loaded);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [page, tick, repositoryId, cleared]);

  const choose = (value: number | undefined): void => {
    setRepositoryId(value ?? null);
    setPage(1);
  };

  const clear = async (): Promise<void> => {
    try {
      const { deleted } = await api.clearEvents(repositoryId);
      message.success(t("activityCleared", { n: deleted }));
      setPage(1);
      setCleared((count) => count + 1);
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const selected = repositories.find((repository) => repository.id === repositoryId);

  return (
    <Flex vertical gap="middle">
      <Card size="small">
        <Flex gap={12} align="center" justify="space-between" wrap>
          <Select<number>
            allowClear
            style={{ width: 280 }}
            placeholder={t("activityAllRepositories")}
            value={repositoryId ?? undefined}
            onChange={choose}
            options={repositories.map((repository) => ({ value: repository.id, label: repository.name }))}
          />
          <Popconfirm
            title={selected === undefined ? t("activityClearAll") : t("activityClearOne", { repository: selected.name })}
            onConfirm={() => void clear()}
            okButtonProps={{ danger: true }}
            overlayStyle={{ maxWidth: 360 }}
          >
            <Button danger icon={<DeleteOutlined />} disabled={data === null || data.total === 0}>
              {t("activityClear")}
            </Button>
          </Popconfirm>
        </Flex>
      </Card>

      {data !== null && data.total === 0 ? (
        <Empty description={t("emptyActivity")} />
      ) : (
        <Table<ActivityEvent>
          rowKey="id"
          loading={data === null}
          dataSource={data?.events ?? []}
          size="small"
          onRow={(event) => ({ onClick: () => setOpened(event), style: { cursor: "pointer" } })}
          pagination={{ current: page, pageSize: PAGE, total: data?.total ?? 0, showSizeChanger: false, onChange: setPage }}
          columns={[
            {
              title: t("columnWhen"),
              dataIndex: "at",
              width: 180,
              render: (at: string) => <Typography.Text type="secondary">{new Date(at).toLocaleString()}</Typography.Text>,
            },
            {
              title: t("activityRepository"),
              dataIndex: "repository",
              width: 180,
            },
            {
              title: t("columnPullRequest"),
              dataIndex: "number",
              ellipsis: true,
              render: (_number: number | null, event) =>
                event.number === null ? (
                  "—"
                ) : (
                  <Typography.Text>
                    #{event.number}
                    {event.title === null ? "" : ` · ${event.title}`}
                  </Typography.Text>
                ),
            },
            {
              title: t("columnWhatHappened"),
              dataIndex: "type",
              width: 200,
              render: (_type: string, event) => (
                <Tag color={EVENT_COLOR[eventType(event)] ?? "default"} style={{ marginInlineEnd: 0 }}>
                  {actionLabel(event, t)}
                </Tag>
              ),
            },
            {
              title: t("activityBy"),
              dataIndex: "actor",
              width: 170,
              render: (_actor: string | null, event) => <Typography.Text type="secondary">{actorLabel(event, t)}</Typography.Text>,
            },
          ]}
        />
      )}

      <Modal
        open={opened !== null}
        onCancel={() => setOpened(null)}
        footer={null}
        width={620}
        title={opened === null ? "" : `${opened.repository}${opened.number === null ? "" : ` #${opened.number}`}`}
      >
        {opened === null ? null : (
          <Flex vertical gap={16}>
            <Descriptions
              size="small"
              column={1}
              bordered
              items={[
                {
                  key: "action",
                  label: t("activityAction"),
                  children: (
                    <Tag color={EVENT_COLOR[eventType(opened)] ?? "default"} style={{ marginInlineEnd: 0 }}>
                      {actionLabel(opened, t)}
                    </Tag>
                  ),
                },
                { key: "detail", label: t("activityDetail"), children: eventSummary(opened, t) ?? "—" },
                { key: "when", label: t("columnWhen"), children: new Date(opened.at).toLocaleString() },
                { key: "by", label: t("activityBy"), children: actorLabel(opened, t) },
                { key: "repository", label: t("activityRepository"), children: opened.repository },
                { key: "number", label: t("columnPullRequest"), children: opened.number === null ? "—" : `#${opened.number}` },
                { key: "title", label: t("activityTitle"), children: opened.title ?? "—" },
                { key: "author", label: t("activityAuthor"), children: opened.author ?? "—" },
                {
                  key: "branches",
                  label: t("activityBranches"),
                  children:
                    opened.sourceBranch === null ? (
                      "—"
                    ) : (
                      <Typography.Text>
                        <Typography.Text code>{opened.sourceBranch}</Typography.Text> →{" "}
                        <Typography.Text code>{opened.targetBranch ?? "—"}</Typography.Text>
                      </Typography.Text>
                    ),
                },
              ]}
            />
            {opened.url === null ? null : (
              <Button icon={<ExportOutlined />} href={opened.url} target="_blank" rel="noreferrer" style={{ alignSelf: "flex-start" }}>
                {t("openInProvider")}
              </Button>
            )}
          </Flex>
        )}
      </Modal>
    </Flex>
  );
}
