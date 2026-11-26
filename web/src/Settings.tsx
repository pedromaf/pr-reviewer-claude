import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import {
  Alert,
  App as AntApp,
  Button,
  Card,
  Flex,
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

import {
  api,
  type Capabilities,
  type Connection,
  type Participant,
  type RemoteRepository,
  type Repository,
} from "./api.ts";
import { useTranslate, type Translate } from "./i18n.ts";

export function Settings({ onChanged }: { onChanged: () => void }): ReactElement {
  const { t } = useTranslate();
  const { message } = AntApp.useApp();

  const [connections, setConnections] = useState<Connection[]>([]);
  const [repositories, setRepositories] = useState<Repository[]>([]);
  const [participants, setParticipants] = useState<Record<number, Participant[]>>({});
  const [remote, setRemote] = useState<RemoteRepository[]>([]);
  const [branches, setBranches] = useState<string[]>([]);
  const [chosenConnection, setChosenConnection] = useState<number | undefined>();
  const [chosenRepository, setChosenRepository] = useState<string | undefined>();
  const [savingConnection, setSavingConnection] = useState(false);
  const [savingRepository, setSavingRepository] = useState(false);
  const [repositoryForm] = Form.useForm();

  const reload = async (): Promise<void> => {
    const [c, r] = await Promise.all([api.connections(), api.repositories()]);
    setConnections(c.connections);
    setRepositories(r.repositories);
    if (chosenConnection === undefined && c.connections.length > 0) {
      setChosenConnection(c.connections[0]!.id);
    }
  };

  useEffect(() => {
    void reload();
  }, []);

  useEffect(() => {
    if (chosenConnection === undefined) return;
    setRemote([]);
    void api
      .remoteRepositories(chosenConnection)
      .then((result) => setRemote(result.repositories))
      .catch((error: unknown) => message.error(describe(error)));
  }, [chosenConnection, repositories.length]);

  const addConnection = async (values: Record<string, string>): Promise<void> => {
    setSavingConnection(true);
    try {
      const result = await api.createConnection(values);
      message.success(t("connectionCreated"));
      setChosenConnection(result.id);
      await reload();
      onChanged();
    } catch (error) {
      message.error(describe(error));
    } finally {
      setSavingConnection(false);
    }
  };

  const addRepository = async (values: { name: string; baseBranch: string }): Promise<void> => {
    if (chosenConnection === undefined) return;
    setSavingRepository(true);
    try {
      await api.createRepository({ ...values, connectionId: chosenConnection });
      message.success(t("repositoryCreated"));
      repositoryForm.resetFields();
      setChosenRepository(undefined);
      setBranches([]);
      await reload();
      onChanged();
    } catch (error) {
      message.error(describe(error));
    } finally {
      setSavingRepository(false);
    }
  };

  const searchBranches = (query: string): void => {
    if (chosenConnection === undefined || chosenRepository === undefined) return;
    void api
      .branches(chosenConnection, chosenRepository, query)
      .then((result) => setBranches(result.branches))
      .catch(() => setBranches([]));
  };

  const loadParticipants = (id: number): void => {
    void api
      .participants(id)
      .then((result) => setParticipants((current) => ({ ...current, [id]: result.participants })))
      .catch((error: unknown) => message.error(describe(error)));
  };

  const unresolved = connections.filter((connection) => connection.identityRef === "");

  return (
    <Space direction="vertical" size="large" style={{ width: "100%", maxWidth: 1100 }}>
      <Step number={1} title={t("stepConnection")} hint={t("stepConnectionHint")}>
        <ConnectionsTable connections={connections} t={t} onRemoved={() => void reload().then(onChanged)} />

        <Form layout="vertical" onFinish={addConnection} style={{ marginTop: 16 }}>
          <Flex gap={12} wrap align="flex-end">
            <Form.Item name="provider" label={t("provider")} initialValue="bitbucket" rules={[{ required: true }]}>
              <Select
                style={{ width: 140 }}
                options={[
                  { value: "bitbucket", label: "Bitbucket" },
                  { value: "github", label: "GitHub" },
                ]}
              />
            </Form.Item>
            <Form.Item name="host" label={t("host")} initialValue="api.bitbucket.org" rules={[{ required: true }]}>
              <Input style={{ width: 190 }} />
            </Form.Item>
            <Form.Item name="workspace" label={t("workspace")} rules={[{ required: true }]}>
              <Input style={{ width: 180 }} />
            </Form.Item>
            <Form.Item name="label" label={t("label")}>
              <Input style={{ width: 150 }} />
            </Form.Item>
            <Form.Item name="token" label={t("token")} rules={[{ required: true }]} extra={t("tokenHint")}>
              <Input.Password style={{ width: 230 }} />
            </Form.Item>
            <Form.Item>
              <Button type="primary" htmlType="submit" loading={savingConnection}>
                {t("addConnection")}
              </Button>
            </Form.Item>
          </Flex>
        </Form>
      </Step>

      <Step number={2} title={t("stepRepositories")} hint={t("stepRepositoriesHint")}>
        <Table<Repository>
          rowKey="id"
          dataSource={repositories}
          pagination={false}
          size="small"
          locale={{ emptyText: t("noRepositories") }}
          columns={[
            { title: t("repositoryName"), dataIndex: "name" },
            { title: t("baseBranch"), dataIndex: "baseBranch", render: (b: string) => <Tag>{b}</Tag> },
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
              width: 110,
              align: "right",
              render: (_value, repository) => (
                <Popconfirm
                  title={t("removeRepositoryConfirm")}
                  onConfirm={() => void api.deleteRepository(repository.id).then(reload).then(onChanged)}
                >
                  <Button danger size="small" type="text">
                    {t("remove")}
                  </Button>
                </Popconfirm>
              ),
            },
          ]}
        />

        <Form form={repositoryForm} layout="vertical" onFinish={addRepository} style={{ marginTop: 16 }}>
          <Flex gap={12} wrap align="flex-end">
            <Form.Item label={t("connections")}>
              <Select
                style={{ width: 190 }}
                value={chosenConnection}
                onChange={(value: number) => setChosenConnection(value)}
                options={connections.map((connection) => ({ value: connection.id, label: connection.label }))}
              />
            </Form.Item>
            <Form.Item name="name" label={t("repositoryName")} rules={[{ required: true }]}>
              <Select
                showSearch
                style={{ width: 250 }}
                placeholder={t("repositoryPlaceholder")}
                disabled={chosenConnection === undefined}
                value={chosenRepository}
                onChange={(value: string) => {
                  setChosenRepository(value);
                  setBranches([]);
                  repositoryForm.setFieldValue("baseBranch", undefined);
                }}
                options={remote.map((item) => ({
                  value: item.name,
                  label: item.added ? `${item.name} ${t("alreadyAdded")}` : item.name,
                  disabled: item.added,
                }))}
              />
            </Form.Item>
            <Form.Item name="baseBranch" label={t("baseBranch")} rules={[{ required: true }]} extra={t("baseBranchHint")}>
              <Select
                showSearch
                style={{ width: 230 }}
                placeholder={t("baseBranchPlaceholder")}
                disabled={chosenRepository === undefined}
                filterOption={false}
                onFocus={() => searchBranches("")}
                onSearch={searchBranches}
                notFoundContent={null}
                options={branches.map((branch) => ({ value: branch, label: branch }))}
              />
            </Form.Item>
            <Form.Item>
              <Button type="primary" htmlType="submit" loading={savingRepository}>
                {t("addRepository")}
              </Button>
            </Form.Item>
          </Flex>
        </Form>
      </Step>

      <Step number={3} title={t("stepIdentity")} hint={t("stepIdentityHint")}>
        <Space direction="vertical" size="middle" style={{ width: "100%" }}>
          {connections.map((connection) => (
            <TokenReport key={connection.id} connection={connection} t={t} />
          ))}
        </Space>

        {unresolved.length === 0 ? (
          <Alert type="success" showIcon message={t("identityAllSet")} style={{ marginTop: 12 }} />
        ) : (
          <Space direction="vertical" size="middle" style={{ width: "100%", marginTop: 12 }}>
            {unresolved.map((connection) => {
              const ready = repositories.some((r) => r.connectionId === connection.id);
              return (
                <Flex key={connection.id} gap={12} align="center" wrap>
                  <Typography.Text strong>{connection.label}</Typography.Text>
                  <Select
                    style={{ minWidth: 260 }}
                    placeholder={ready ? t("identity") : t("identityNeedsRepositories")}
                    disabled={!ready}
                    notFoundContent={null}
                    options={(participants[connection.id] ?? []).map((person) => ({
                      value: person.ref,
                      label: person.name ?? person.ref,
                    }))}
                    onFocus={() => loadParticipants(connection.id)}
                    onChange={(value: string) => {
                      const person = (participants[connection.id] ?? []).find((p) => p.ref === value);
                      void api
                        .setIdentity(connection.id, value, person?.name ?? null)
                        .then(reload)
                        .then(onChanged);
                    }}
                  />
                </Flex>
              );
            })}
          </Space>
        )}
      </Step>
    </Space>
  );
}

function TokenReport({ connection, t }: { connection: Connection; t: Translate }): ReactElement {
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null);
  const [loading, setLoading] = useState(false);

  const check = (): void => {
    setLoading(true);
    void api
      .capabilities(connection.id)
      .then(setCapabilities)
      .catch(() => setCapabilities(null))
      .finally(() => setLoading(false));
  };

  useEffect(check, [connection.id]);

  return (
    <Card size="small" title={connection.label} extra={<Button size="small" loading={loading} onClick={check}>{t("checkToken")}</Button>}>
      <Flex vertical gap={8}>
        <Flex gap={8} align="center" wrap>
          <Typography.Text type="secondary">{t("scopes")}:</Typography.Text>
          {capabilities === null || capabilities.scopes.length === 0 ? (
            <Typography.Text type="secondary">—</Typography.Text>
          ) : (
            capabilities.scopes.map((scope) => (
              <Tag key={scope} style={{ marginInlineEnd: 0 }}>
                {scope}
              </Tag>
            ))
          )}
          {capabilities?.credentialType == null ? null : (
            <Tag color="blue" style={{ marginInlineEnd: 0 }}>
              {capabilities.credentialType}
            </Tag>
          )}
        </Flex>

        <Flex gap={8} align="center" wrap>
          <Typography.Text type="secondary">{t("identity")}:</Typography.Text>
          {capabilities?.identity != null ? (
            <Space size={6}>
              <Typography.Text strong>
                {capabilities.identity.name ?? capabilities.identity.ref}
              </Typography.Text>
              <Tag color="green" style={{ marginInlineEnd: 0 }}>
                {t("identityFromToken")}
              </Tag>
            </Space>
          ) : connection.identityRef !== "" ? (
            <Typography.Text>{connection.identityName ?? connection.identityRef}</Typography.Text>
          ) : (
            <Tag color="orange" style={{ marginInlineEnd: 0 }}>
              {t("identityNotInToken")}
            </Tag>
          )}
        </Flex>

        {capabilities?.identity == null ? (
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t("identityScopeHint")}
          </Typography.Text>
        ) : null}
      </Flex>
    </Card>
  );
}

function Step({
  number,
  title,
  hint,
  children,
}: {
  number: number;
  title: string;
  hint: string;
  children: ReactElement | ReactElement[];
}): ReactElement {
  return (
    <Card
      size="small"
      title={
        <Space>
          <Tag color="blue">{number}</Tag>
          <Typography.Text strong>{title}</Typography.Text>
        </Space>
      }
    >
      <Typography.Paragraph type="secondary" style={{ marginBottom: 16 }}>
        {hint}
      </Typography.Paragraph>
      {children}
    </Card>
  );
}

function ConnectionsTable({
  connections,
  t,
  onRemoved,
}: {
  connections: Connection[];
  t: Translate;
  onRemoved: () => void;
}): ReactElement {
  return (
    <Table<Connection>
      rowKey="id"
      dataSource={connections}
      pagination={false}
      size="small"
      locale={{ emptyText: t("noConnections") }}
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
          dataIndex: "identityName",
          render: (_value, connection) =>
            connection.identityRef === "" ? (
              <Tag color="orange">{t("identityPending")}</Tag>
            ) : (
              <Typography.Text>{connection.identityName ?? connection.identityRef}</Typography.Text>
            ),
        },
        {
          title: "",
          width: 110,
          align: "right",
          render: (_value, connection) => (
            <Popconfirm title={t("removeConnectionConfirm")} onConfirm={() => void api.deleteConnection(connection.id).then(onRemoved)}>
              <Button danger size="small" type="text">
                {t("remove")}
              </Button>
            </Popconfirm>
          ),
        },
      ]}
    />
  );
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
