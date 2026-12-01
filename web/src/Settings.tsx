import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import {
  Alert,
  App as AntApp,
  Button,
  Card,
  Descriptions,
  Flex,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Tooltip,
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
import { DeleteRepositoryModal } from "./DeleteRepositoryModal.tsx";
import { RefreshSettings } from "./RefreshSettings.tsx";

import { InfoCircleOutlined } from "@ant-design/icons";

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
  const [inspecting, setInspecting] = useState<Connection | null>(null);
  const [deleting, setDeleting] = useState<Repository | null>(null);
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
      setChosenConnection(result.id);
      message.success(result.identityDiscovered ? t("connectionCreated") : t("identityNeededNow"));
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

  const setIdentity = (connection: Connection, ref: string, name: string | null): void => {
    void api.setIdentity(connection.id, ref, name).then(reload).then(onChanged);
  };

  const pending = connections.filter((connection) => connection.identityRef === "");

  return (
    <Space direction="vertical" size="large" style={{ width: "100%" }}>
      {pending.length > 0 ? (
        <Alert type="warning" showIcon message={t("identityRequired")} description={t("identityRequiredHint")} />
      ) : null}

      <Card size="small" title={<StepTitle number={1} title={t("stepConnection")} />}>
        <Typography.Paragraph type="secondary">{t("stepConnectionHint")}</Typography.Paragraph>

        <Table<Connection>
          rowKey="id"
          dataSource={connections}
          pagination={false}
          size="small"
          scroll={{ x: 760 }}
          locale={{ emptyText: t("noConnections") }}
          columns={[
            {
              title: t("label"),
              dataIndex: "label",
              render: (label: string, connection) => (
                <Button type="link" style={{ padding: 0 }} onClick={() => setInspecting(connection)}>
                  {label}
                </Button>
              ),
            },
            { title: t("workspace"), dataIndex: "workspace", responsive: ["md"] },
            {
              title: t("token"),
              dataIndex: "tokenHint",
              responsive: ["lg"],
              render: (hint: string) => <Typography.Text code>{hint}</Typography.Text>,
            },
            {
              title: t("identity"),
              dataIndex: "identityRef",
              width: 280,
              render: (_value, connection) =>
                connection.identityRef !== "" ? (
                  <Typography.Text>{connection.identityName ?? connection.identityRef}</Typography.Text>
                ) : (
                  <IdentityPicker
                    connection={connection}
                    t={t}
                    ready
                    options={participants[connection.id] ?? []}
                    onLoad={() =>
                      void api
                        .participants(connection.id)
                        .then((result) =>
                          setParticipants((current) => ({ ...current, [connection.id]: result.participants })),
                        )
                        .catch((error: unknown) => message.error(describe(error)))
                    }
                    onPick={(ref, name) => setIdentity(connection, ref, name)}
                  />
                ),
            },
            {
              title: "",
              width: 90,
              align: "right",
              render: (_value, connection) => (
                <Popconfirm
                  title={t("removeConnectionConfirm")}
                  onConfirm={() => void api.deleteConnection(connection.id).then(reload).then(onChanged)}
                >
                  <Button danger size="small" type="text">
                    {t("remove")}
                  </Button>
                </Popconfirm>
              ),
            },
          ]}
        />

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
              <Input style={{ width: 180 }} />
            </Form.Item>
            <Form.Item name="workspace" label={t("workspace")} rules={[{ required: true }]}>
              <Input style={{ width: 170 }} />
            </Form.Item>
            <Form.Item name="label" label={t("label")}>
              <Input style={{ width: 140 }} />
            </Form.Item>
            <Form.Item name="token" label={<WithHint text={t("token")} hint={t("tokenHint")} />} rules={[{ required: true }]}>
              <Input.Password style={{ width: 220 }} />
            </Form.Item>
            <Form.Item>
              <Button type="primary" htmlType="submit" loading={savingConnection}>
                {t("addConnection")}
              </Button>
            </Form.Item>
          </Flex>
        </Form>
      </Card>

      <Card size="small" title={<StepTitle number={2} title={t("stepRepositories")} />}>
        <Typography.Paragraph type="secondary">{t("stepRepositoriesHint")}</Typography.Paragraph>

        <Table<Repository>
          rowKey="id"
          dataSource={repositories}
          pagination={false}
          size="small"
          scroll={{ x: 560 }}
          locale={{ emptyText: t("noRepositories") }}
          columns={[
            { title: t("repositoryName"), dataIndex: "name" },
            {
              title: t("baseBranch"),
              dataIndex: "baseBranch",
              render: (branch: string) => <Tag style={{ marginInlineEnd: 0 }}>{branch}</Tag>,
            },
            {
              title: t("active"),
              dataIndex: "active",
              width: 80,
              render: (active: boolean, repository) => (
                <Switch
                  size="small"
                  checked={active}
                  onChange={(value) =>
                    void api.updateRepository(repository.id, { active: value }).then(reload).then(onChanged)
                  }
                />
              ),
            },
            {
              title: "",
              width: 90,
              align: "right",
              render: (_value, repository) => (
                <Button danger size="small" type="text" onClick={() => setDeleting(repository)}>
                  {t("deleteRepository")}
                </Button>
              ),
            },
          ]}
        />

        <Form form={repositoryForm} layout="vertical" onFinish={addRepository} style={{ marginTop: 16 }}>
          <Flex gap={12} wrap align="flex-end">
            <Form.Item label={t("connections")}>
              <Select
                style={{ width: 180 }}
                value={chosenConnection}
                onChange={(value: number) => setChosenConnection(value)}
                options={connections.map((connection) => ({ value: connection.id, label: connection.label }))}
              />
            </Form.Item>
            <Form.Item name="name" label={t("repositoryName")} rules={[{ required: true }]}>
              <Select
                showSearch
                style={{ width: 230 }}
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
            <Form.Item name="baseBranch" label={<WithHint text={t("baseBranch")} hint={t("baseBranchHint")} />} rules={[{ required: true }]}>
              <Select
                showSearch
                style={{ width: 210 }}
                placeholder={t("baseBranchPlaceholder")}
                disabled={chosenRepository === undefined}
                filterOption={false}
                notFoundContent={null}
                onFocus={() => searchBranches("")}
                onSearch={searchBranches}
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
      </Card>

      <RefreshSettings />

      <DeleteRepositoryModal
        repository={deleting}
        onClose={() => setDeleting(null)}
        onDeleted={() => void reload().then(onChanged)}
      />

      <TokenModal connection={inspecting} t={t} onClose={() => setInspecting(null)} />
    </Space>
  );

  function searchBranches(query: string): void {
    if (chosenConnection === undefined || chosenRepository === undefined) return;
    void api
      .branches(chosenConnection, chosenRepository, query)
      .then((result) => setBranches(result.branches))
      .catch(() => setBranches([]));
  }
}

function WithHint({ text, hint }: { text: string; hint: string }): ReactElement {
  return (
    <Space size={4}>
      <span>{text}</span>
      <Tooltip title={hint} placement="top">
        <InfoCircleOutlined style={{ opacity: 0.55 }} />
      </Tooltip>
    </Space>
  );
}

function StepTitle({ number, title }: { number: number; title: string }): ReactElement {
  return (
    <Space size={8}>
      <Tag color="blue" style={{ marginInlineEnd: 0 }}>
        {number}
      </Tag>
      <Typography.Text strong>{title}</Typography.Text>
    </Space>
  );
}

function IdentityPicker({
  connection,
  t,
  ready,
  options,
  onLoad,
  onPick,
}: {
  connection: Connection;
  t: Translate;
  ready: boolean;
  options: Participant[];
  onLoad: () => void;
  onPick: (ref: string, name: string | null) => void;
}): ReactElement {
  return (
    <Flex vertical gap={4}>
      <Select
        size="small"
        status="warning"
        style={{ width: "100%", minWidth: 200 }}
        placeholder={ready ? t("identity") : t("identityNeedsRepositories")}
        disabled={!ready}
        notFoundContent={null}
        options={options.map((person) => ({ value: person.ref, label: person.name ?? person.ref }))}
        onFocus={onLoad}
        onChange={(value: string) => {
          const person = options.find((candidate) => candidate.ref === value);
          onPick(value, person?.name ?? null);
        }}
      />
      <Typography.Text type="warning" style={{ fontSize: 11 }}>
        {connection.identityRef === "" ? t("identityPending") : ""}
      </Typography.Text>
    </Flex>
  );
}

function TokenModal({
  connection,
  t,
  onClose,
}: {
  connection: Connection | null;
  t: Translate;
  onClose: () => void;
}): ReactElement {
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null);
  const [, setLoading] = useState(false);

  useEffect(() => {
    if (connection === null) return;
    setCapabilities(null);
    setLoading(true);
    void api
      .capabilities(connection.id)
      .then(setCapabilities)
      .catch(() => setCapabilities(null))
      .finally(() => setLoading(false));
  }, [connection?.id]);

  return (
    <Modal open={connection !== null} onCancel={onClose} footer={null} title={connection?.label ?? ""} width={620}>
      {connection === null ? null : (
        <Descriptions column={1} size="small" bordered>
          <Descriptions.Item label={t("provider")}>{connection.provider}</Descriptions.Item>
          <Descriptions.Item label={t("workspace")}>{connection.workspace}</Descriptions.Item>
          <Descriptions.Item label={t("token")}>
            <Space size={8} wrap>
              <Typography.Text code>{connection.tokenHint}</Typography.Text>
              {capabilities?.credentialType == null ? null : <Tag>{capabilities.credentialType}</Tag>}
            </Space>
          </Descriptions.Item>
          <Descriptions.Item label={t("scopes")}>
            {capabilities === null || capabilities.scopes.length === 0 ? (
              <Typography.Text type="secondary">—</Typography.Text>
            ) : (
              <Space size={[6, 6]} wrap>
                {capabilities.scopes.map((scope) => (
                  <Tag key={scope} style={{ marginInlineEnd: 0 }}>
                    {scope}
                  </Tag>
                ))}
              </Space>
            )}
          </Descriptions.Item>
          <Descriptions.Item label={t("identity")}>
            {capabilities?.identity != null ? (
              <Space size={6}>
                <Typography.Text strong>
                  {capabilities.identity.name ?? capabilities.identity.ref}
                </Typography.Text>
                <Tag color="green">{t("identityFromToken")}</Tag>
              </Space>
            ) : connection.identityRef !== "" ? (
              <Typography.Text>{connection.identityName ?? connection.identityRef}</Typography.Text>
            ) : (
              <Tag color="orange">{t("identityNotInToken")}</Tag>
            )}
          </Descriptions.Item>
        </Descriptions>
      )}
    </Modal>
  );
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
