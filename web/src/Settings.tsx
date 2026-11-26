import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import {
  App as AntApp,
  Button,
  Card,
  Form,
  Input,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from "antd";

import { api, type Connection, type Participant, type Repository } from "./api.ts";
import { useTranslate } from "./i18n.ts";

export function Settings({ onChanged }: { onChanged: () => void }): ReactElement {
  const { t } = useTranslate();
  const { message } = AntApp.useApp();
  const [connections, setConnections] = useState<Connection[]>([]);
  const [repositories, setRepositories] = useState<Repository[]>([]);
  const [participants, setParticipants] = useState<Record<number, Participant[]>>({});
  const [busy, setBusy] = useState(false);

  const reload = async (): Promise<void> => {
    const [c, r] = await Promise.all([api.connections(), api.repositories()]);
    setConnections(c.connections);
    setRepositories(r.repositories);
  };

  useEffect(() => {
    void reload();
  }, []);

  const addConnection = async (values: Record<string, string>): Promise<void> => {
    setBusy(true);
    try {
      const result = await api.createConnection(values);
      message.success(t("connectionCreated"));
      if (!result.identityDiscovered) {
        message.info(t("identityUnknown"));
      }
      await reload();
      onChanged();
    } catch (error) {
      message.error(describe(error));
    } finally {
      setBusy(false);
    }
  };

  const addRepository = async (values: Record<string, string>): Promise<void> => {
    setBusy(true);
    try {
      await api.createRepository({ ...values, connectionId: Number(values["connectionId"]) });
      message.success(t("repositoryCreated"));
      await reload();
      onChanged();
    } catch (error) {
      message.error(describe(error));
    } finally {
      setBusy(false);
    }
  };

  const loadParticipants = async (id: number): Promise<void> => {
    try {
      const result = await api.participants(id);
      setParticipants((current) => ({ ...current, [id]: result.participants }));
    } catch (error) {
      message.error(describe(error));
    }
  };

  return (
    <Space direction="vertical" size="large" style={{ width: "100%" }}>
      <Card title={t("connections")} size="small">
        <Table<Connection>
          rowKey="id"
          dataSource={connections}
          pagination={false}
          size="small"
          columns={[
            { title: t("label"), dataIndex: "label" },
            { title: t("provider"), dataIndex: "provider" },
            { title: t("workspace"), dataIndex: "workspace" },
            {
              title: t("token"),
              dataIndex: "tokenHint",
              render: (hint: string) => <Typography.Text code>{hint}</Typography.Text>,
            },
            {
              title: t("identity"),
              dataIndex: "identityRef",
              render: (_value, connection) =>
                connection.identityRef === "" ? (
                  <Space direction="vertical" size={4}>
                    <Tag color="orange">
                      {repositories.some((r) => r.connectionId === connection.id)
                        ? t("identityUnknown")
                        : t("identityNeedsRepositories")}
                    </Tag>
                    <Select
                      style={{ minWidth: 220 }}
                      placeholder={t("identity")}
                      disabled={!repositories.some((r) => r.connectionId === connection.id)}
                      notFoundContent={t("identityNeedsRepositories")}
                      options={(participants[connection.id] ?? []).map((person) => ({
                        value: person.ref,
                        label: person.name ?? person.ref,
                      }))}
                      onFocus={() => void loadParticipants(connection.id)}
                      onChange={(value: string) => {
                        const person = (participants[connection.id] ?? []).find((p) => p.ref === value);
                        void api
                          .setIdentity(connection.id, value, person?.name ?? null)
                          .then(reload)
                          .then(onChanged);
                      }}
                    />
                  </Space>
                ) : (
                  <Typography.Text>{connection.identityName ?? connection.identityRef}</Typography.Text>
                ),
            },
            {
              title: "",
              width: 100,
              render: (_value, connection) => (
                <Popconfirm
                  title={t("remove")}
                  onConfirm={() =>
                    void api.deleteConnection(connection.id).then(reload).then(onChanged)
                  }
                >
                  <Button danger size="small">
                    {t("remove")}
                  </Button>
                </Popconfirm>
              ),
            },
          ]}
        />

        <Form layout="inline" style={{ marginTop: 16, rowGap: 8 }} onFinish={addConnection}>
          <Form.Item name="provider" initialValue="bitbucket" rules={[{ required: true }]}>
            <Select
              style={{ width: 130 }}
              options={[
                { value: "bitbucket", label: "Bitbucket" },
                { value: "github", label: "GitHub" },
              ]}
            />
          </Form.Item>
          <Form.Item name="host" initialValue="api.bitbucket.org" rules={[{ required: true }]}>
            <Input placeholder={t("host")} style={{ width: 180 }} />
          </Form.Item>
          <Form.Item name="workspace" rules={[{ required: true }]}>
            <Input placeholder={t("workspace")} style={{ width: 170 }} />
          </Form.Item>
          <Form.Item name="label">
            <Input placeholder={t("label")} style={{ width: 130 }} />
          </Form.Item>
          <Form.Item name="token" rules={[{ required: true }]} extra={t("tokenHint")}>
            <Input.Password placeholder={t("token")} style={{ width: 220 }} />
          </Form.Item>
          <Form.Item>
            <Button type="primary" htmlType="submit" loading={busy}>
              {t("addConnection")}
            </Button>
          </Form.Item>
        </Form>
      </Card>

      <Card title={t("repositories")} size="small">
        <Table<Repository>
          rowKey="id"
          dataSource={repositories}
          pagination={false}
          size="small"
          columns={[
            { title: t("repositoryName"), dataIndex: "name" },
            { title: t("baseBranch"), dataIndex: "baseBranch" },
            {
              title: t("active"),
              dataIndex: "active",
              width: 90,
              render: (active: boolean, repository) => (
                <Switch
                  size="small"
                  checked={active}
                  onChange={(value) =>
                    void api
                      .updateRepository(repository.id, { active: value })
                      .then(reload)
                      .then(onChanged)
                  }
                />
              ),
            },
            {
              title: "",
              width: 100,
              render: (_value, repository) => (
                <Popconfirm
                  title={t("remove")}
                  onConfirm={() =>
                    void api.deleteRepository(repository.id).then(reload).then(onChanged)
                  }
                >
                  <Button danger size="small">
                    {t("remove")}
                  </Button>
                </Popconfirm>
              ),
            },
          ]}
        />

        <Form layout="inline" style={{ marginTop: 16, rowGap: 8 }} onFinish={addRepository}>
          <Form.Item name="connectionId" rules={[{ required: true }]}>
            <Select
              style={{ width: 180 }}
              placeholder={t("connections")}
              options={connections.map((connection) => ({
                value: String(connection.id),
                label: connection.label,
              }))}
            />
          </Form.Item>
          <Form.Item name="name" rules={[{ required: true }]}>
            <Input placeholder={t("repositoryName")} style={{ width: 200 }} />
          </Form.Item>
          <Form.Item name="baseBranch" rules={[{ required: true }]}>
            <Input placeholder={t("baseBranch")} style={{ width: 150 }} />
          </Form.Item>
          <Form.Item>
            <Button type="primary" htmlType="submit" loading={busy}>
              {t("addRepository")}
            </Button>
          </Form.Item>
        </Form>
      </Card>
    </Space>
  );
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
