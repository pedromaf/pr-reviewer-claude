import { useEffect, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { App as AntApp, Button, Card, Empty, Flex, Popconfirm, Tag, Typography, theme } from "antd";
import { CaretRightOutlined, HolderOutlined, PauseOutlined, StopOutlined } from "@ant-design/icons";
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";

import { api, type AgentQueueSnapshot, type QueueEntry, type QueueItem, type QueueKind } from "./api.ts";
import { useTranslate } from "./i18n.ts";

export function AgentQueue({
  kind,
  title,
  snapshot,
  items,
  onOpen,
}: {
  kind: QueueKind;
  title: string;
  snapshot: AgentQueueSnapshot | null;
  items: QueueItem[];
  onOpen: (repositoryId: number, number: number) => void;
}): ReactElement {
  const { t } = useTranslate();
  const controls = api.queueControls(kind);
  const { message } = AntApp.useApp();
  const [order, setOrder] = useState<QueueEntry[]>(snapshot?.queued ?? []);
  const sensors = useSensors(useSensor(PointerSensor), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));

  useEffect(() => {
    setOrder(snapshot?.queued ?? []);
  }, [snapshot]);

  const run = (work: () => Promise<unknown>): void => {
    void work().catch((cause: unknown) => message.error(cause instanceof Error ? cause.message : String(cause)));
  };

  const label = (entry: QueueEntry): string => {
    const item = items.find((candidate) => candidate.repositoryId === entry.repositoryId && candidate.number === entry.number);
    return item === undefined ? `#${entry.number}` : `${item.repository} #${entry.number} — ${item.title}`;
  };

  const drop = (event: DragEndEvent): void => {
    if (event.over === null || event.active.id === event.over.id) return;
    const from = order.findIndex((entry) => entry.runId === event.active.id);
    const to = order.findIndex((entry) => entry.runId === event.over!.id);
    const next = arrayMove(order, from, to);
    setOrder(next);
    run(() => controls.reorder(next.map((entry) => entry.runId)));
  };

  const running = snapshot?.running ?? null;
  const paused = snapshot?.paused ?? [];
  const empty = running === null && paused.length === 0 && order.length === 0;

  return (
    <Flex vertical gap={16}>
      <Card size="small" styles={{ body: { paddingBlock: 10 } }}>
        <Flex justify="space-between" align="center" gap={12} wrap>
          <Typography.Text strong>{title}</Typography.Text>
          <Popconfirm title={t("stopAllConfirm")} okButtonProps={{ danger: true }} onConfirm={() => run(() => controls.stopAll())}>
            <Button danger icon={<StopOutlined />} disabled={running === null && order.length === 0}>
              {t("stopAll")}
            </Button>
          </Popconfirm>
        </Flex>
      </Card>

      {empty ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("queueEmpty")} /> : null}

      {running === null ? null : (
        <Card size="small" title={t(kind === "author" ? "authorQueueRunning" : "queueRunning")}>
          <Row label={label(running)} onOpen={() => onOpen(running.repositoryId, running.number)} tag={<Tag color="processing">{t(kind === "author" ? "authorRunning" : "agentRunning")}</Tag>}>
            <Button icon={<PauseOutlined />} onClick={() => run(() => controls.pause(running.runId))}>
              {t("pause")}
            </Button>
            <Popconfirm title={t("stopConfirm")} okButtonProps={{ danger: true }} onConfirm={() => run(() => controls.cancel(running.runId))}>
              <Button danger icon={<StopOutlined />}>
                {t("stop")}
              </Button>
            </Popconfirm>
          </Row>
        </Card>
      )}

      {paused.length === 0 ? null : (
        <Card size="small" title={t("queuePaused")}>
          <Flex vertical gap={8}>
            {paused.map((entry) => (
              <Row key={entry.runId} label={label(entry)} onOpen={() => onOpen(entry.repositoryId, entry.number)} tag={<Tag color="gold">{t("agentPaused")}</Tag>}>
                <Button icon={<CaretRightOutlined />} onClick={() => run(() => controls.resume(entry.runId))}>
                  {t("resume")}
                </Button>
                <Popconfirm title={t("stopConfirm")} okButtonProps={{ danger: true }} onConfirm={() => run(() => controls.cancel(entry.runId))}>
                  <Button danger icon={<StopOutlined />}>
                    {t("stop")}
                  </Button>
                </Popconfirm>
              </Row>
            ))}
          </Flex>
        </Card>
      )}

      {order.length === 0 ? null : (
        <Card size="small" title={t("queueWaiting")} extra={<Typography.Text type="secondary" style={{ fontSize: 12 }}>{t("dragHint")}</Typography.Text>}>
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={drop}>
            <SortableContext items={order.map((entry) => entry.runId)} strategy={verticalListSortingStrategy}>
              <Flex vertical gap={8}>
                {order.map((entry, index) => (
                  <SortableRow key={entry.runId} id={entry.runId}>
                    <Row
                      label={label(entry)}
                      onOpen={() => onOpen(entry.repositoryId, entry.number)}
                      tag={<Tag>{t("agentQueued", { n: index + 1 })}</Tag>}
                    >
                      <Popconfirm title={t("removeConfirm")} onConfirm={() => run(() => controls.cancel(entry.runId))}>
                        <Button icon={<StopOutlined />}>{t("stop")}</Button>
                      </Popconfirm>
                    </Row>
                  </SortableRow>
                ))}
              </Flex>
            </SortableContext>
          </DndContext>
        </Card>
      )}
    </Flex>
  );
}

function SortableRow({ id, children }: { id: number; children: ReactNode }): ReactElement {
  const { token } = theme.useToken();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.6 : 1,
        display: "flex",
        alignItems: "center",
        gap: 8,
        background: token.colorBgContainer,
      }}
    >
      <span {...attributes} {...listeners} style={{ cursor: "grab", color: token.colorTextTertiary, padding: 4 }} aria-label="drag">
        <HolderOutlined />
      </span>
      <div style={{ flex: 1, minWidth: 0 }}>{children}</div>
    </div>
  );
}

function Row({ label, tag, onOpen, children }: { label: string; tag: ReactNode; onOpen: () => void; children: ReactNode }): ReactElement {
  return (
    <Flex justify="space-between" align="center" gap={12} wrap>
      <Flex gap={8} align="center" style={{ minWidth: 0, flex: "1 1 300px" }}>
        {tag}
        <Typography.Link onClick={onOpen} ellipsis style={{ minWidth: 0 }}>
          {label}
        </Typography.Link>
      </Flex>
      <Flex gap={8}>{children}</Flex>
    </Flex>
  );
}
