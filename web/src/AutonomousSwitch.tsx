import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { Badge, Flex, Switch, Tooltip, Typography } from "antd";
import { ThunderboltOutlined } from "@ant-design/icons";

import { api, type Repository } from "./api.ts";
import { useTranslate } from "./i18n.ts";

export function AutonomousSwitch({ repositories }: { repositories: Repository[] }): ReactElement {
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

  const idle = on && watched.length === 0;

  return (
    <Tooltip title={idle ? t("autonomousIdle") : on ? t("autonomousOnTip", { n: watched.length }) : t("autonomousOffTip")}>
      <Flex align="center" gap={6}>
        <Badge dot={idle} status="warning">
          <ThunderboltOutlined />
        </Badge>
        <Typography.Text>{t("autonomous")}</Typography.Text>
        <Switch size="small" checked={on} loading={saving} onChange={toggle} />
      </Flex>
    </Tooltip>
  );
}
