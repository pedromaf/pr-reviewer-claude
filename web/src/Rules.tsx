import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import {
  Alert,
  App as AntApp,
  Button,
  Card,
  Empty,
  Flex,
  Input,
  InputNumber,
  List,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Tag,
  Typography,
} from "antd";
import { BranchesOutlined, DeleteOutlined, EditOutlined, FilterOutlined, PlusOutlined, RobotOutlined } from "@ant-design/icons";

import {
  api,
  type Connection,
  type Instruction,
  type PolicySpec,
  type PolicyValue,
  type Repository,
  type Rules as RulesData,
} from "./api.ts";
import { useTranslate, type MessageKey } from "./i18n.ts";
import {
  GLOBAL,
  inheritedInstructions,
  inheritedValue,
  instructionsAt,
  overrideAt,
  parseScope,
  scopeKey,
  type Scope,
} from "./rules.ts";

const POLICY_LABEL: Record<string, { label: MessageKey; hint: MessageKey }> = {
  target_is_base: { label: "policyTargetIsBase", hint: "policyTargetIsBaseHint" },
  one_reviewer: { label: "policyOneReviewer", hint: "policyOneReviewerHint" },
  min_approvals: { label: "policyMinApprovals", hint: "policyMinApprovalsHint" },
  merge_strategy: { label: "policyMergeStrategy", hint: "policyMergeStrategyHint" },
};

const STRATEGY_LABEL: Record<string, MessageKey> = {
  merge_commit: "strategyMergeCommit",
  squash: "strategySquash",
  fast_forward: "strategyFastForward",
};

export function Rules(): ReactElement {
  const { t } = useTranslate();
  const { message } = AntApp.useApp();

  const [data, setData] = useState<RulesData | null>(null);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [repositories, setRepositories] = useState<Repository[]>([]);
  const [scope, setScope] = useState<Scope>(GLOBAL);

  const fail = useCallback(
    (cause: unknown) => message.error(cause instanceof Error ? cause.message : String(cause)),
    [message],
  );

  const load = useCallback(async (): Promise<void> => {
    try {
      const [rules, conns, repos] = await Promise.all([api.rules(), api.connections(), api.repositories()]);
      setData(rules);
      setConnections(conns.connections);
      setRepositories(repos.repositories);
    } catch (cause) {
      fail(cause);
    }
  }, [fail]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (scope.scope === "connection" && !connections.some((item) => item.id === scope.scopeId)) setScope(GLOBAL);
    if (scope.scope === "repository" && !repositories.some((item) => item.id === scope.scopeId)) setScope(GLOBAL);
  }, [connections, repositories, scope]);

  const sourceName = useCallback(
    (source: Scope | null): string => {
      if (source === null) return t("sourceDefault");
      if (source.scope === "global") return t("scopeGlobal");
      if (source.scope === "connection") {
        return connections.find((item) => item.id === source.scopeId)?.label ?? t("connections");
      }
      return repositories.find((item) => item.id === source.scopeId)?.name ?? t("repositories");
    },
    [connections, repositories, t],
  );

  const setPolicy = async (spec: PolicySpec, value: PolicyValue | null): Promise<void> => {
    try {
      const saved = await api.setPolicy({ key: spec.key, scope: scope.scope, scopeId: scope.scopeId, value });
      setData((current) => (current === null ? current : { ...current, policies: saved.policies }));
    } catch (cause) {
      fail(cause);
    }
  };

  const scopeOptions = useMemo(
    () => [
      { label: t("scopeGlobal"), value: "global" },
      {
        label: t("connections"),
        options: connections.map((item) => ({ label: item.label, value: `connection:${item.id}` })),
      },
      {
        label: t("repositories"),
        options: repositories.map((item) => ({ label: item.name, value: `repository:${item.id}` })),
      },
    ],
    [connections, repositories, t],
  );

  if (data === null) return <Card loading />;

  const filters = data.catalog.filter((spec) => spec.type === "filter");
  const gates = data.catalog.filter((spec) => spec.type === "gate");

  const policyRows = (specs: PolicySpec[]): ReactNode =>
    specs.map((spec) => {
      const own = overrideAt(data.policies, spec.key, scope);
      const inherited = inheritedValue(data.policies, spec, scope, repositories);
      return (
        <PolicyRow
          key={spec.key}
          spec={spec}
          own={own?.value ?? null}
          inherited={inherited.value}
          inheritedFrom={sourceName(inherited.from)}
          onChange={(value) => void setPolicy(spec, value)}
        />
      );
    });

  return (
    <Space direction="vertical" size="middle" style={{ width: "100%" }}>
      <Card size="small" styles={{ body: { paddingBlock: 10 } }}>
        <Flex align="center" gap={12} wrap>
          <Typography.Text strong>{t("rulesScope")}</Typography.Text>
          <Select
            style={{ minWidth: 280 }}
            value={scopeKey(scope)}
            onChange={(value: string) => setScope(parseScope(value))}
            options={scopeOptions}
          />
        </Flex>
      </Card>

      <Alert type="info" showIcon message={t("rulesIntro")} />

      <Card size="small" title={<CardTitle icon={<FilterOutlined />} text={t("rulesQueue")} tag={t("rulesAppliedByApp")} />}>
        <Typography.Paragraph type="secondary">{t("rulesQueueHint")}</Typography.Paragraph>
        {policyRows(filters)}
      </Card>

      <Card size="small" title={<CardTitle icon={<BranchesOutlined />} text={t("rulesMerge")} tag={t("rulesAppliedByApp")} />}>
        <Typography.Paragraph type="secondary">{t("rulesMergeHint")}</Typography.Paragraph>
        {policyRows(gates)}
      </Card>

      <Instructions
        scope={scope}
        instructions={data.instructions}
        repositories={repositories}
        sourceName={sourceName}
        onChanged={() => void load()}
        onError={fail}
      />
    </Space>
  );
}

function CardTitle({ icon, text, tag }: { icon: ReactNode; text: string; tag: string }): ReactElement {
  return (
    <Flex gap={8} align="center" wrap>
      {icon}
      <Typography.Text strong>{text}</Typography.Text>
      <Tag>{tag}</Tag>
    </Flex>
  );
}

function PolicyRow({
  spec,
  own,
  inherited,
  inheritedFrom,
  onChange,
}: {
  spec: PolicySpec;
  own: PolicyValue | null;
  inherited: PolicyValue;
  inheritedFrom: string;
  onChange: (value: PolicyValue | null) => void;
}): ReactElement {
  const { t } = useTranslate();
  const labels = POLICY_LABEL[spec.key];
  const overridden = own !== null;

  const display = (value: PolicyValue): string => {
    if (typeof value === "boolean") return t(value ? "policyOn" : "policyOff");
    if (spec.kind === "choice") {
      const key = STRATEGY_LABEL[String(value)];
      return key === undefined ? String(value) : t(key);
    }
    return String(value);
  };

  const control = (): ReactNode => {
    const value = own ?? inherited;
    if (spec.kind === "boolean") {
      return (
        <Switch
          checked={value === true}
          checkedChildren={t("policyOn")}
          unCheckedChildren={t("policyOff")}
          onChange={(checked) => onChange(checked)}
        />
      );
    }
    if (spec.kind === "integer") {
      return (
        <InputNumber
          min={spec.min}
          max={spec.max}
          precision={0}
          value={Number(value)}
          onChange={(next) => {
            if (next !== null) onChange(next);
          }}
          style={{ width: 100 }}
        />
      );
    }
    return (
      <Select
        style={{ minWidth: 180 }}
        value={String(value)}
        onChange={(next: string) => onChange(next)}
        options={(spec.choices ?? []).map((choice) => ({ value: choice, label: display(choice) }))}
      />
    );
  };

  return (
    <Flex
      justify="space-between"
      align="center"
      gap={16}
      wrap
      style={{ paddingBlock: 12, borderTop: "1px solid var(--ant-color-border-secondary)" }}
    >
      <Flex vertical style={{ flex: "1 1 280px", minWidth: 0 }}>
        <Typography.Text strong>{labels === undefined ? spec.key : t(labels.label)}</Typography.Text>
        {labels === undefined ? null : (
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t(labels.hint)}
          </Typography.Text>
        )}
      </Flex>
      <Flex align="center" gap={12} wrap>
        <Switch
          size="small"
          checked={overridden}
          onChange={(checked) => onChange(checked ? inherited : null)}
        />
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {t("overrideHere")}
        </Typography.Text>
        {overridden ? (
          control()
        ) : (
          <Typography.Text>
            <Tag>{display(inherited)}</Tag>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {t("inheritedFrom", { source: inheritedFrom })}
            </Typography.Text>
          </Typography.Text>
        )}
      </Flex>
    </Flex>
  );
}

function Instructions({
  scope,
  instructions,
  repositories,
  sourceName,
  onChanged,
  onError,
}: {
  scope: Scope;
  instructions: Instruction[];
  repositories: Repository[];
  sourceName: (scope: Scope | null) => string;
  onChanged: () => void;
  onError: (cause: unknown) => void;
}): ReactElement {
  const { t } = useTranslate();
  const [editing, setEditing] = useState<Instruction | "new" | null>(null);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);

  const own = instructionsAt(instructions, scope);
  const inherited = inheritedInstructions(instructions, scope, repositories);

  const open = (target: Instruction | "new"): void => {
    setDraft(target === "new" ? "" : target.body);
    setEditing(target);
  };

  const run = async (work: () => Promise<unknown>): Promise<void> => {
    try {
      await work();
      onChanged();
    } catch (cause) {
      onError(cause);
    }
  };

  const save = async (): Promise<void> => {
    if (editing === null) return;
    setSaving(true);
    await run(() =>
      editing === "new"
        ? api.createInstruction(scope.scope, scope.scopeId, draft)
        : api.updateInstruction(editing.id, { body: draft }),
    );
    setSaving(false);
    setEditing(null);
  };

  return (
    <Card
      size="small"
      title={<CardTitle icon={<RobotOutlined />} text={t("rulesInstructions")} tag={t("rulesSentToAgent")} />}
      extra={
        <Button icon={<PlusOutlined />} onClick={() => open("new")}>
          {t("addInstruction")}
        </Button>
      }
    >
      <Typography.Paragraph type="secondary">{t("rulesInstructionsHint")}</Typography.Paragraph>

      {own.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("emptyInstructions")} />
      ) : (
        <List
          dataSource={own}
          renderItem={(item) => (
            <List.Item
              actions={[
                <Switch
                  key="enabled"
                  size="small"
                  checked={item.enabled}
                  onChange={(enabled) => void run(() => api.updateInstruction(item.id, { enabled }))}
                />,
                <Button key="edit" icon={<EditOutlined />} onClick={() => open(item)}>
                  {t("edit")}
                </Button>,
                <Popconfirm
                  key="delete"
                  title={t("deleteInstructionConfirm")}
                  okButtonProps={{ danger: true }}
                  onConfirm={() => void run(() => api.deleteInstruction(item.id))}
                >
                  <Button danger icon={<DeleteOutlined />} aria-label={t("remove")} />
                </Popconfirm>,
              ]}
            >
              <Typography.Paragraph
                type={item.enabled ? undefined : "secondary"}
                style={{ whiteSpace: "pre-wrap", marginBottom: 0 }}
              >
                {item.body}
              </Typography.Paragraph>
            </List.Item>
          )}
        />
      )}

      {inherited.length === 0 ? null : (
        <>
          <Typography.Text type="secondary" style={{ display: "block", marginTop: 16 }}>
            {t("alsoAppliesHere")}
          </Typography.Text>
          <List
            size="small"
            dataSource={inherited}
            renderItem={(item) => (
              <List.Item>
                <Flex gap={8} align="start" style={{ width: "100%" }}>
                  <Tag>{sourceName({ scope: item.scope, scopeId: item.scopeId })}</Tag>
                  <Typography.Text type="secondary" style={{ whiteSpace: "pre-wrap" }}>
                    {item.body}
                  </Typography.Text>
                </Flex>
              </List.Item>
            )}
          />
        </>
      )}

      <Modal
        open={editing !== null}
        title={t(editing === "new" ? "addInstruction" : "editInstruction")}
        okText={t("save")}
        cancelText={t("cancel")}
        okButtonProps={{ disabled: draft.trim() === "", loading: saving }}
        onOk={() => void save()}
        onCancel={() => setEditing(null)}
        destroyOnHidden
      >
        <Input.TextArea
          autoFocus
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          autoSize={{ minRows: 4, maxRows: 14 }}
          placeholder={t("instructionPlaceholder")}
        />
      </Modal>
    </Card>
  );
}
