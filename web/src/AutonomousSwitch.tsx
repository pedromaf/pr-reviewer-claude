import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { Badge, Button, Checkbox, Empty, Flex, Popover, Switch, Tooltip, Typography } from "antd";
import { SettingOutlined, ThunderboltOutlined } from "@ant-design/icons";

import { api, type Repository } from "./api.ts";
import { useTranslate } from "./i18n.ts";

export function AutonomousSwitch({
  repositories,
  onChanged,
}: {
  repositories: Repository[];
  onChanged: () => void;
}): ReactElement {
  const { t } = useTranslate();
  const [on, setOn] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void api
      .autonomous()
      .then((status) => setOn(status.on))
      .catch(() => undefined);
  }, []);

  const watched = repositories.filter((repository) => repository.autonomous);

  const toggle = (next: boolean): void => {
    setSaving(true);
    api
      .setAutonomous(next)
      .then((status) => setOn(status.on))
      .catch(() => undefined)
      .finally(() => setSaving(false));
  };

  const choose = (repository: Repository, next: boolean): void => {
    api
      .updateRepository(repository.id, { autonomous: next })
      .then(onChanged)
      .catch(() => undefined);
  };

  const content = (
    <Flex vertical gap={8} style={{ width: 320, maxWidth: "80vw" }}>
      <Typography.Text strong>{t("autonomousRepositories")}</Typography.Text>
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        {t("autonomousHint")}
      </Typography.Text>
      {repositories.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("autonomousNoRepositories")} />
      ) : (
        <Flex vertical gap={4} style={{ maxHeight: 320, overflowY: "auto" }}>
          {repositories.map((repository) => (
            <Checkbox
              key={repository.id}
              checked={repository.autonomous}
              onChange={(event) => choose(repository, event.target.checked)}
            >
              {repository.name}
            </Checkbox>
          ))}
        </Flex>
      )}
    </Flex>
  );

  const idle = on && watched.length === 0;

  return (
    <Flex align="center" gap={6}>
      <Tooltip title={idle ? t("autonomousIdle") : on ? t("autonomousOnTip", { n: watched.length }) : t("autonomousOffTip")}>
        <Flex align="center" gap={6}>
          <Badge dot={idle} status="warning">
            <ThunderboltOutlined />
          </Badge>
          <Typography.Text>{t("autonomous")}</Typography.Text>
          <Switch size="small" checked={on} loading={saving} onChange={toggle} />
        </Flex>
      </Tooltip>
      <Popover trigger="click" placement="bottomRight" content={content}>
        <Button size="small" type="text" icon={<SettingOutlined />} aria-label={t("autonomousRepositories")} />
      </Popover>
    </Flex>
  );
}
