import { useCallback, useEffect, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { Alert, App as AntApp, Button, Card, Descriptions, Flex, Input, Select, Switch, Tag, Typography } from "antd";
import { RobotOutlined, SafetyCertificateOutlined } from "@ant-design/icons";

import { api, type AgentCheck, type AgentOptions, type AgentProblem, type AgentSettings as Settings } from "./api.ts";
import { useTranslate, type MessageKey } from "./i18n.ts";
import { NumberField } from "./NumberField.tsx";

const PROBLEM: Record<AgentProblem, MessageKey> = {
  binary_missing: "agentProblemBinaryMissing",
  binary_unusable: "agentProblemBinaryUnusable",
  not_logged_in: "agentProblemNotLoggedIn",
  not_subscription: "agentProblemNotSubscription",
  login_expiring: "agentProblemLoginExpiring",
};

const EFFORT: Record<string, MessageKey> = {
  low: "effortLow",
  medium: "effortMedium",
  high: "effortHigh",
  xhigh: "effortExtraHigh",
  max: "effortMax",
};

const SOURCE: Record<NonNullable<AgentCheck["binary"]>["source"], MessageKey> = {
  setting: "agentSourceSetting",
  path: "agentSourcePath",
  vscode: "agentSourceVscode",
};

export function AgentSettings(): ReactElement {
  const { t } = useTranslate();
  const { message } = AntApp.useApp();

  const [settings, setSettings] = useState<Settings | null>(null);
  const [options, setOptions] = useState<AgentOptions | null>(null);
  const [binary, setBinary] = useState("");
  const [check, setCheck] = useState<AgentCheck | null>(null);
  const [checking, setChecking] = useState(false);

  const fail = useCallback(
    (cause: unknown) => message.error(cause instanceof Error ? cause.message : String(cause)),
    [message],
  );

  useEffect(() => {
    void api
      .agent()
      .then((loaded) => {
        setSettings(loaded.settings);
        setOptions(loaded.options);
        setBinary(loaded.settings.binary);
      })
      .catch(fail);
  }, [fail]);

  const save = async (changes: Partial<Settings>): Promise<void> => {
    try {
      const saved = await api.saveAgent(changes);
      setSettings(saved);
      setBinary(saved.binary);
    } catch (cause) {
      fail(cause);
    }
  };

  const test = async (): Promise<void> => {
    setChecking(true);
    try {
      setCheck(await api.checkAgent());
    } catch (cause) {
      fail(cause);
    } finally {
      setChecking(false);
    }
  };

  return (
    <Card
      size="small"
      loading={settings === null}
      title={
        <Flex gap={8} align="center">
          <RobotOutlined />
          <Typography.Text strong>{t("agentTitle")}</Typography.Text>
        </Flex>
      }
    >
      {settings === null || options === null ? null : (
        <Flex vertical gap={4}>
          <Typography.Paragraph type="secondary">{t("agentHint")}</Typography.Paragraph>

          <Row label={t("agentRehearsal")} hint={t("agentRehearsalHint")}>
            <Switch
              checked={settings.rehearsal}
              checkedChildren={t("policyOn")}
              unCheckedChildren={t("policyOff")}
              onChange={(rehearsal) => void save({ rehearsal })}
            />
          </Row>
          <Row label={t("agentModel")} hint={t("agentModelHint")}>
            <Select
              style={{ width: 240 }}
              value={settings.model}
              onChange={(model: string) => void save({ model })}
              options={options.models.map((model) => ({ value: model.value, label: model.label }))}
            />
          </Row>
          <Row label={t("agentEffort")} hint={t("agentEffortHint")}>
            <Select
              style={{ width: 240 }}
              value={settings.effort}
              onChange={(effort: string) => void save({ effort })}
              options={options.efforts.map((effort) => ({ value: effort, label: EFFORT[effort] === undefined ? effort : t(EFFORT[effort]) }))}
            />
          </Row>
          <Row label={t("agentTimeout")} hint={t("agentTimeoutHint")}>
            <NumberField
              value={settings.timeoutMinutes}
              min={options.timeoutMinutes.min}
              max={options.timeoutMinutes.max}
              suffix={t("minutes")}
              onCommit={(timeoutMinutes) => void save({ timeoutMinutes })}
            />
          </Row>
          <Row label={t("agentBinary")} hint={t("agentBinaryHint")}>
            <Input
              style={{ width: 240 }}
              value={binary}
              placeholder={t("agentBinaryPlaceholder")}
              onChange={(event) => setBinary(event.target.value)}
              onBlur={() => {
                if (binary.trim() !== settings.binary) void save({ binary });
              }}
              onPressEnter={() => {
                if (binary.trim() !== settings.binary) void save({ binary });
              }}
            />
          </Row>

          <Flex vertical gap={12} style={{ paddingTop: 12, borderTop: "1px solid var(--ant-color-border-secondary)" }}>
            <Flex gap={12} align="center" wrap>
              <Button icon={<SafetyCertificateOutlined />} loading={checking} onClick={() => void test()}>
                {t("agentTest")}
              </Button>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {t("agentTestHint")}
              </Typography.Text>
            </Flex>
            {check === null ? null : <CheckResult check={check} />}
          </Flex>
        </Flex>
      )}
    </Card>
  );
}

function CheckResult({ check }: { check: AgentCheck }): ReactElement {
  const { t } = useTranslate();

  return (
    <Flex vertical gap={12}>
      {check.problems.length === 0 ? (
        <Alert type="success" showIcon message={t("agentReady")} />
      ) : (
        check.problems.map((problem) => (
          <Alert
            key={problem}
            type={problem === "login_expiring" ? "warning" : "error"}
            showIcon
            message={t(PROBLEM[problem])}
          />
        ))
      )}
      <Descriptions
        size="small"
        column={1}
        items={[
          {
            key: "binary",
            label: t("agentBinary"),
            children:
              check.binary === null ? (
                "—"
              ) : (
                <Flex vertical gap={4}>
                  <Typography.Text style={{ fontFamily: "monospace", fontSize: 12, wordBreak: "break-all" }}>
                    {check.binary.path}
                  </Typography.Text>
                  <Tag style={{ width: "fit-content" }}>{t(SOURCE[check.binary.source])}</Tag>
                </Flex>
              ),
          },
          { key: "version", label: t("agentVersion"), children: check.version ?? "—" },
          {
            key: "login",
            label: t("agentLogin"),
            children:
              check.auth === null || !check.auth.loggedIn
                ? "—"
                : [check.auth.organization, check.auth.plan].filter((part) => part !== null).join(" · "),
          },
          {
            key: "expires",
            label: t("agentLoginExpires"),
            children: check.auth?.expiresAt == null ? "—" : new Date(check.auth.expiresAt).toLocaleString(),
          },
        ]}
      />
    </Flex>
  );
}

function Row({ label, hint, children }: { label: string; hint: string; children: ReactNode }): ReactElement {
  return (
    <Flex
      justify="space-between"
      align="center"
      gap={16}
      wrap
      style={{ paddingBlock: 12, borderTop: "1px solid var(--ant-color-border-secondary)" }}
    >
      <Flex vertical style={{ flex: "1 1 280px", minWidth: 0 }}>
        <Typography.Text strong>{label}</Typography.Text>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {hint}
        </Typography.Text>
      </Flex>
      {children}
    </Flex>
  );
}
