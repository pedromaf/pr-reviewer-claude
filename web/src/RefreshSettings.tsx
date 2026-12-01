import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { App as AntApp, Card, Flex, Select, Typography } from "antd";
import { SyncOutlined } from "@ant-design/icons";

import { api } from "./api.ts";
import { useTranslate } from "./i18n.ts";

const MINUTES = [3, 5, 15, 30, 45, 60];

export function RefreshSettings(): ReactElement {
  const { t } = useTranslate();
  const { message } = AntApp.useApp();

  const [seconds, setSeconds] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void api
      .settings()
      .then((loaded) => setSeconds(loaded.pollIntervalSeconds))
      .catch((error: unknown) => message.error(error instanceof Error ? error.message : String(error)));
  }, [message]);

  const save = async (next: number): Promise<void> => {
    setSaving(true);
    try {
      const saved = await api.saveSettings({ pollIntervalSeconds: next });
      setSeconds(saved.pollIntervalSeconds);
      message.success(t("refreshSaved"));
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  const options = MINUTES.map((minutes) => ({ value: minutes * 60, label: `${minutes} ${t("minutes")}` }));
  if (seconds !== null && !options.some((option) => option.value === seconds)) {
    options.unshift({ value: seconds, label: `${seconds} s` });
  }

  return (
    <Card
      size="small"
      title={
        <Flex gap={8} align="center">
          <SyncOutlined />
          <Typography.Text strong>{t("refreshTitle")}</Typography.Text>
        </Flex>
      }
    >
      <Typography.Paragraph type="secondary">{t("refreshHint")}</Typography.Paragraph>
      <Flex gap={8} align="center" wrap>
        <Typography.Text>{t("refreshEvery")}</Typography.Text>
        <Select
          style={{ width: 160 }}
          value={seconds ?? undefined}
          loading={seconds === null || saving}
          disabled={seconds === null || saving}
          onChange={(next: number) => void save(next)}
          options={options}
        />
      </Flex>
    </Card>
  );
}
