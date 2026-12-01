import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { Alert, App as AntApp, Input, Modal, Space, Typography } from "antd";

import { api, type Repository } from "./api.ts";
import { useTranslate } from "./i18n.ts";

export function DeleteRepositoryModal({
  repository,
  onClose,
  onDeleted,
}: {
  repository: Repository | null;
  onClose: () => void;
  onDeleted: () => void;
}): ReactElement {
  const { t } = useTranslate();
  const { message } = AntApp.useApp();
  const [typed, setTyped] = useState("");
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    setTyped("");
  }, [repository]);

  const matches = repository !== null && typed === repository.name;

  const confirm = async (): Promise<void> => {
    if (repository === null || !matches) return;
    setDeleting(true);
    try {
      await api.deleteRepository(repository.id, typed);
      message.success(t("deleteRepositoryDone", { name: repository.name }));
      onDeleted();
      onClose();
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Modal
      open={repository !== null}
      title={t("deleteRepositoryTitle")}
      onCancel={onClose}
      onOk={() => void confirm()}
      okText={t("deleteRepositoryConfirm")}
      okButtonProps={{ danger: true, disabled: !matches, loading: deleting }}
      cancelText={t("cancel")}
      destroyOnHidden
    >
      <Space direction="vertical" size="middle" style={{ width: "100%" }}>
        <Alert type="error" showIcon message={t("deleteRepositoryWarning")} />
        <Typography.Text>
          {t("deleteRepositoryType")} <Typography.Text code>{repository?.name ?? ""}</Typography.Text>
        </Typography.Text>
        <Input
          autoFocus
          value={typed}
          status={typed !== "" && !matches ? "error" : undefined}
          onChange={(event) => setTyped(event.target.value)}
          onPressEnter={() => void confirm()}
          autoComplete="off"
          spellCheck={false}
        />
      </Space>
    </Modal>
  );
}
