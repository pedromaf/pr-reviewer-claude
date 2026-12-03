import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { Alert, App as AntApp, Button, Card, Flex, Form, Input, Popconfirm, Select, Space, Tag, Typography } from "antd";
import { ContainerOutlined } from "@ant-design/icons";

import { api, type AgentEnvironment, type EnvironmentInput, type Repository } from "./api.ts";
import { useTranslate } from "./i18n.ts";

const EMPTY: EnvironmentInput = {
  compose: "",
  service: "",
  setupCommand: null,
  setupTriggers: [],
  testCommand: "",
  focusedCommand: null,
  junitPath: null,
  instructions: null,
  commitName: null,
  commitEmail: null,
};

const monospace = { fontFamily: "ui-monospace, SFMono-Regular, Consolas, monospace", fontSize: 12 };

export function AgentEnvironmentCard({ repository }: { repository: Repository }): ReactElement {
  const { t } = useTranslate();
  const { message } = AntApp.useApp();
  const [form] = Form.useForm<EnvironmentInput>();
  const [saved, setSaved] = useState<AgentEnvironment | null | undefined>(undefined);
  const [problems, setProblems] = useState<{ error: string; problems: string[] } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setSaved(undefined);
    setProblems(null);
    void api
      .environment(repository.id)
      .then(({ environment }) => {
        setSaved(environment);
        form.setFieldsValue(environment ?? EMPTY);
      })
      .catch((cause: unknown) => message.error(cause instanceof Error ? cause.message : String(cause)));
  }, [repository.id, form, message]);

  const save = async (values: EnvironmentInput): Promise<void> => {
    setBusy(true);
    setProblems(null);
    try {
      const result = await api.saveEnvironment(repository.id, values);
      if (result.environment === null) {
        setProblems({ error: result.error ?? "", problems: result.problems });
      } else {
        setSaved(result.environment);
        message.success(t("environmentSaved"));
      }
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (): Promise<void> => {
    try {
      await api.deleteEnvironment(repository.id);
      setSaved(null);
      setProblems(null);
      form.setFieldsValue(EMPTY);
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : String(cause));
    }
  };

  return (
    <Card
      size="small"
      loading={saved === undefined}
      title={
        <Flex gap={8} align="center" wrap>
          <ContainerOutlined />
          <Typography.Text strong>{t("environmentTitle")}</Typography.Text>
          <Tag color={saved ? "green" : undefined}>{saved ? t("environmentReady") : t("environmentMissing")}</Tag>
        </Flex>
      }
    >
      <Typography.Paragraph type="secondary">{t("environmentHint")}</Typography.Paragraph>
      <Form form={form} layout="vertical" onFinish={(values) => void save(values)} initialValues={EMPTY}>
        <Form.Item name="compose" label={t("environmentCompose")} extra={t("environmentComposeHint")} rules={[{ required: true }]}>
          <Input.TextArea autoSize={{ minRows: 8, maxRows: 24 }} style={monospace} spellCheck={false} />
        </Form.Item>
        <Flex gap={16} wrap>
          <Form.Item name="service" label={t("environmentService")} extra={t("environmentServiceHint")} rules={[{ required: true }]} style={{ minWidth: 220 }}>
            <Input style={monospace} />
          </Form.Item>
          <Form.Item name="junitPath" label={t("environmentJunit")} extra={t("environmentJunitHint")} style={{ flex: 1, minWidth: 260 }}>
            <Input style={monospace} placeholder="reports/junit.xml" />
          </Form.Item>
        </Flex>
        <Form.Item name="setupCommand" label={t("environmentSetup")} extra={t("environmentSetupHint")}>
          <Input style={monospace} placeholder="npm ci" />
        </Form.Item>
        <Form.Item name="setupTriggers" label={t("environmentTriggers")} extra={t("environmentTriggersHint")}>
          <Select mode="tags" tokenSeparators={[",", " "]} open={false} style={monospace} placeholder="package-lock.json" />
        </Form.Item>
        <Form.Item name="testCommand" label={t("environmentTest")} extra={t("environmentTestHint")} rules={[{ required: true }]}>
          <Input style={monospace} placeholder="npm test" />
        </Form.Item>
        <Form.Item name="focusedCommand" label={t("environmentFocused")} extra={t("environmentFocusedHint")}>
          <Input style={monospace} placeholder={'npx vitest run "$1"'} />
        </Form.Item>
        <Form.Item label={t("environmentIdentity")} extra={t("environmentIdentityHint")} required style={{ marginBottom: 16 }}>
          <Flex gap={8} wrap>
            <Form.Item name="commitName" noStyle rules={[{ required: true, whitespace: true }]}>
              <Input placeholder={t("authorCommitName")} style={{ width: 220 }} />
            </Form.Item>
            <Form.Item name="commitEmail" noStyle rules={[{ required: true, type: "email" }]}>
              <Input placeholder={t("authorCommitEmail")} style={{ width: 280 }} />
            </Form.Item>
          </Flex>
        </Form.Item>
        <Form.Item name="instructions" label={t("environmentInstructions")} extra={t("environmentInstructionsHint")}>
          <Input.TextArea autoSize={{ minRows: 3, maxRows: 12 }} />
        </Form.Item>
        {problems !== null && (
          <Alert
            type="error"
            showIcon
            style={{ marginBottom: 16 }}
            message={problems.error}
            description={
              problems.problems.length === 0 ? undefined : (
                <ul style={{ margin: 0, paddingInlineStart: 18 }}>
                  {problems.problems.map((problem) => (
                    <li key={problem}>{problem}</li>
                  ))}
                </ul>
              )
            }
          />
        )}
        <Space>
          <Button type="primary" htmlType="submit" loading={busy}>
            {t("environmentSave")}
          </Button>
          {saved && (
            <Popconfirm title={t("environmentRemoveConfirm")} onConfirm={() => void remove()}>
              <Button danger>{t("environmentRemove")}</Button>
            </Popconfirm>
          )}
        </Space>
      </Form>
    </Card>
  );
}
