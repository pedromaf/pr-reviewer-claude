import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { App as AntApp, Button, Card, Flex, InputNumber, Typography } from "antd";
import { SyncOutlined } from "@ant-design/icons";

import { api, type AppSettings } from "./api.ts";
import { useTranslate } from "./i18n.ts";

export function RefreshSettings(): ReactElement {
  const { t } = useTranslate();
  const { message } = AntApp.useApp();

  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [seconds, setSeconds] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void api
      .settings()
      .then((loaded) => {
        setSettings(loaded);
        setSeconds(loaded.pollIntervalSeconds);
      })
      .catch((error: unknown) => message.error(error instanceof Error ? error.message : String(error)));
  }, [message]);

  const save = async (): Promise<void> => {
    if (seconds === null) return;
    setSaving(true);
    try {
      const saved = await api.saveSettings({ pollIntervalSeconds: seconds });
      setSettings((current) => (current === null ? current : { ...current, ...saved }));
      message.success(t("refreshSaved"));
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  const limits = settings?.limits.pollIntervalSeconds;
  const unchanged = settings === null || seconds === settings.pollIntervalSeconds;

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
        <InputNumber
          min={limits?.min}
          max={limits?.max}
          precision={0}
          value={seconds}
          disabled={settings === null}
          onChange={(value) => setSeconds(value)}
          addonAfter={t("seconds")}
          style={{ width: 160 }}
        />
        <Button type="primary" loading={saving} disabled={unchanged || seconds === null} onClick={() => void save()}>
          {t("save")}
        </Button>
      </Flex>
    </Card>
  );
}
