import { useCallback, useEffect, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { Alert, App as AntApp, Button, Card, Descriptions, Flex, Input, Select, Switch, Tag, Typography } from "antd";
import { CodeOutlined, RobotOutlined, SafetyCertificateOutlined, SettingOutlined } from "@ant-design/icons";

import {
  api,
  type AgentCheck,
  type AgentProblem,
  type AgentSettings as Settings,
  type AgentView,
  type ModelInfo,
} from "./api.ts";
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

export function effortLabel(effort: string, t: (key: MessageKey) => string): string {
  const key = EFFORT[effort];
  return key === undefined ? effort.charAt(0).toUpperCase() + effort.slice(1) : t(key);
}

export function nextEffort(current: string, model: ModelInfo | undefined): string {
  if (model === undefined || model.efforts.length === 0 || model.efforts.includes(current)) return current;
  return model.efforts.includes("high") ? "high" : model.efforts[0]!;
}

const SOURCE: Record<NonNullable<AgentCheck["binary"]>["source"], MessageKey> = {
  setting: "agentSourceSetting",
  path: "agentSourcePath",
  vscode: "agentSourceVscode",
};

export function AgentSettings({ onChanged }: { onChanged: () => void }): ReactElement {
  const { t } = useTranslate();
  const { message } = AntApp.useApp();

  const [view, setView] = useState<AgentView | null>(null);
  const settings = view?.settings ?? null;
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
        setView(loaded);
        setBinary(loaded.settings.binary);
      })
      .catch(fail);
  }, [fail]);

  const save = async (changes: Partial<Settings>): Promise<void> => {
    try {
      const saved = await api.saveAgent(changes);
      setView(saved);
      setBinary(saved.settings.binary);
      onChanged();
    } catch (cause) {
      fail(cause);
    }
  };

  const test = async (): Promise<void> => {
    setChecking(true);
    try {
      const checked = await api.checkAgent();
      setCheck(checked);
      setView(checked.agent);
      onChanged();
    } catch (cause) {
      fail(cause);
    } finally {
      setChecking(false);
    }
  };

  const loading = settings === null || view === null;
  const title = (icon: ReactNode, text: string): ReactNode => (
    <Flex gap={8} align="center">
      {icon}
      <Typography.Text strong>{text}</Typography.Text>
    </Flex>
  );

  return (
    <Flex vertical gap="large">
      <Card size="small" loading={loading} title={title(<SettingOutlined />, t("agentCommonTitle"))}>
        {settings === null || view === null ? null : (
          <Flex vertical gap={4}>
            <Typography.Paragraph type="secondary">{t("agentCommonHint")}</Typography.Paragraph>
            {view.catalog === null ? <Alert type="info" showIcon message={t("agentModelsUnknown")} /> : null}
            {view.readiness.includes("model_unavailable") ? (
              <Alert type="error" showIcon message={t("agentModelGone", { model: settings.model })} />
            ) : null}
            {view.readiness.includes("effort_unavailable") ? (
              <Alert type="error" showIcon message={t("agentEffortGone", { model: settings.model, effort: effortLabel(settings.effort, t) })} />
            ) : null}
            <Row label={t("agentModel")} hint={t("agentModelHint")}>
              <ModelPicker
                view={view}
                onChange={(model) => {
                  const chosen = view.catalog?.models.find((candidate) => candidate.value === model);
                  void save({ model, effort: nextEffort(settings.effort, chosen) });
                }}
              />
            </Row>
            <Row label={t("agentEffort")} hint={t("agentEffortHint")}>
              <EffortPicker view={view} onChange={(effort) => void save({ effort })} />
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

      <Card size="small" loading={loading} title={title(<RobotOutlined />, t("agentTitle"))}>
        {settings === null || view === null ? null : (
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
            <Row label={t("agentTimeout")} hint={t("agentTimeoutHint")}>
              <NumberField
                value={settings.timeoutMinutes}
                min={view.limits.timeoutMinutes.min}
                max={view.limits.timeoutMinutes.max}
                suffix={t("minutes")}
                onCommit={(timeoutMinutes) => void save({ timeoutMinutes })}
              />
            </Row>
          </Flex>
        )}
      </Card>

      <Card size="small" loading={loading} title={title(<CodeOutlined />, t("authorSettingsTitle"))}>
        {settings === null || view === null ? null : (
          <Flex vertical gap={4}>
            <Typography.Paragraph type="secondary">{t("authorSettingsHint")}</Typography.Paragraph>
            <Row label={t("authorRehearsalLabel")} hint={t("authorRehearsalHint")}>
              <Switch
                checked={settings.authorRehearsal}
                checkedChildren={t("policyOn")}
                unCheckedChildren={t("policyOff")}
                onChange={(authorRehearsal) => void save({ authorRehearsal })}
              />
            </Row>
            <Row label={t("authorTimeout")} hint={t("authorTimeoutHint")}>
              <NumberField
                value={settings.authorTimeoutMinutes}
                min={view.limits.authorTimeoutMinutes.min}
                max={view.limits.authorTimeoutMinutes.max}
                suffix={t("minutes")}
                onCommit={(authorTimeoutMinutes) => void save({ authorTimeoutMinutes })}
              />
            </Row>
            <Row label={t("authorTestTimeout")} hint={t("authorTestTimeoutHint")}>
              <NumberField
                value={settings.testTimeoutMinutes}
                min={view.limits.testTimeoutMinutes.min}
                max={view.limits.testTimeoutMinutes.max}
                suffix={t("minutes")}
                onCommit={(testTimeoutMinutes) => void save({ testTimeoutMinutes })}
              />
            </Row>
            <Row label={t("authorCommitIdentity")} hint={t("authorCommitIdentityHint")}>
              <Flex gap={8} wrap>
                <Input
                  key={`name:${settings.commitName}`}
                  style={{ width: 180 }}
                  defaultValue={settings.commitName}
                  placeholder={t("authorCommitName")}
                  onBlur={(event) => {
                    if (event.target.value.trim() !== settings.commitName) void save({ commitName: event.target.value });
                  }}
                />
                <Input
                  key={`email:${settings.commitEmail}`}
                  style={{ width: 220 }}
                  defaultValue={settings.commitEmail}
                  placeholder={t("authorCommitEmail")}
                  onBlur={(event) => {
                    if (event.target.value.trim() !== settings.commitEmail) void save({ commitEmail: event.target.value });
                  }}
                />
              </Flex>
            </Row>
          </Flex>
        )}
      </Card>
    </Flex>
  );
}

function ModelPicker({ view, onChange }: { view: AgentView; onChange: (model: string) => void }): ReactElement {
  const { t } = useTranslate();
  const models = view.catalog?.models ?? [];
  const current = view.settings.model;
  const known = models.some((model) => model.value === current);

  return (
    <Select
      style={{ width: 320 }}
      value={current}
      onChange={onChange}
      optionLabelProp="title"
      options={[
        ...(known ? [] : [{ value: current, title: `${current} — ${t("unavailable")}`, label: `${current} — ${t("unavailable")}`, disabled: true }]),
        ...models.map((model) => ({
          value: model.value,
          title: model.name,
          label: (
            <Flex vertical>
              <Typography.Text>{model.name}</Typography.Text>
              {model.description === "" ? null : (
                <Typography.Text type="secondary" style={{ fontSize: 12, whiteSpace: "normal" }}>
                  {model.description}
                </Typography.Text>
              )}
            </Flex>
          ),
        })),
      ]}
    />
  );
}

function EffortPicker({ view, onChange }: { view: AgentView; onChange: (effort: string) => void }): ReactElement {
  const { t } = useTranslate();
  const model = view.catalog?.models.find((candidate) => candidate.value === view.settings.model);
  const current = view.settings.effort;

  if (model !== undefined && model.efforts.length === 0) {
    return <Select style={{ width: 320 }} disabled value="none" options={[{ value: "none", label: t("effortNotApplicable") }]} />;
  }

  const efforts = model?.efforts ?? [current];
  return (
    <Select
      style={{ width: 320 }}
      value={current}
      onChange={onChange}
      options={[
        ...(efforts.includes(current) ? [] : [{ value: current, label: `${effortLabel(current, t)} — ${t("unavailable")}`, disabled: true }]),
        ...efforts.map((effort) => ({ value: effort, label: effortLabel(effort, t) })),
      ]}
    />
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
