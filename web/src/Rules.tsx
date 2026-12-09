import { useCallback, useEffect, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import {
  App as AntApp,
  Button,
  Card,
  Empty,
  Flex,
  Input,
  List,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Tag,
  Typography,
} from "antd";
import {
  BranchesOutlined,
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
  FilterOutlined,
  PlusOutlined,
  RobotOutlined,
} from "@ant-design/icons";

import {
  api,
  type Instruction,
  type PolicyKey,
  type PolicyValue,
  type Repository,
  type Rules as RulesData,
} from "./api.ts";
import { useTranslate, type MessageKey } from "./i18n.ts";
import { AgentEnvironmentCard } from "./AgentEnvironment.tsx";
import { NumberField } from "./NumberField.tsx";

const ANY_BRANCH = "";
const NO_LIMIT = 0;

const COUNTS: { value: string; label: MessageKey }[] = [
  { value: "verdict_or_comment", label: "countsVerdictOrComment" },
  { value: "verdict", label: "countsVerdict" },
];

const STRATEGIES: { value: string; label: MessageKey }[] = [
  { value: "merge_commit", label: "strategyMergeCommit" },
  { value: "squash", label: "strategySquash" },
  { value: "fast_forward", label: "strategyFastForward" },
  { value: "rebase", label: "strategyRebase" },
];

const SYNC: { value: string; label: MessageKey }[] = [
  { value: "batch", label: "syncBatch" },
  { value: "single", label: "syncSingle" },
  { value: "off", label: "syncOff" },
];

export function Rules({ onChanged }: { onChanged: () => void }): ReactElement {
  const { t } = useTranslate();
  const { message } = AntApp.useApp();

  const [data, setData] = useState<RulesData | null>(null);
  const [repositories, setRepositories] = useState<Repository[]>([]);
  const [selected, setSelected] = useState<number | undefined>();

  const fail = useCallback(
    (cause: unknown) => message.error(cause instanceof Error ? cause.message : String(cause)),
    [message],
  );

  const load = useCallback(async (): Promise<void> => {
    try {
      const [rules, repos] = await Promise.all([api.rules(), api.repositories()]);
      setData(rules);
      setRepositories(repos.repositories);
    } catch (cause) {
      fail(cause);
    }
  }, [fail]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (repositories.some((item) => item.id === selected)) return;
    setSelected(repositories[0]?.id);
  }, [repositories, selected]);

  const [strategies, setStrategies] = useState<Record<number, string[]>>({});
  useEffect(() => {
    if (selected === undefined || strategies[selected] !== undefined) return;
    api
      .mergeStrategies(selected)
      .then((result) => setStrategies((current) => ({ ...current, [selected]: result.strategies })))
      .catch(fail);
  }, [selected, strategies, fail]);

  if (data === null) return <Card loading />;

  const repository = repositories.find((item) => item.id === selected);
  if (repository === undefined) return <Empty description={t("rulesNoRepository")} />;

  const value = (key: PolicyKey): PolicyValue | undefined =>
    data.policies.find((setting) => setting.key === key && setting.repositoryId === repository.id)?.value;

  const save = async (key: PolicyKey, next: PolicyValue): Promise<void> => {
    try {
      const saved = await api.setPolicy(repository.id, key, next);
      setData((current) => (current === null ? current : { ...current, policies: saved.policies }));
      onChanged();
    } catch (cause) {
      fail(cause);
    }
  };

  const choice = (key: PolicyKey, options: { value: string; label: MessageKey }[], disabled = false): ReactNode => (
    <Select
      style={{ width: 240 }}
      value={value(key) as string | undefined}
      disabled={disabled}
      onChange={(next: string) => void save(key, next)}
      options={options.map((option) => ({ value: option.value, label: t(option.label) }))}
    />
  );

  const count = (key: PolicyKey): ReactNode => {
    const spec = data.catalog.find((item) => item.key === key);
    return (
      <NumberField
        key={`${repository.id}:${key}`}
        value={value(key) as number | undefined}
        min={spec?.min ?? 1}
        max={spec?.max ?? 10}
        onCommit={(next) => void save(key, next)}
      />
    );
  };

  const limited = value("max_reviewers") !== NO_LIMIT;

  return (
    <Space direction="vertical" size="middle" style={{ width: "100%" }}>
      <Card size="small" styles={{ body: { paddingBlock: 10 } }}>
        <Flex align="center" gap={12} wrap>
          <Typography.Text strong>{t("rulesScope")}</Typography.Text>
          <Select
            style={{ minWidth: 260 }}
            value={repository.id}
            onChange={(id: number) => setSelected(id)}
            options={repositories.map((item) => ({ value: item.id, label: item.name }))}
          />
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t("rulesIntro")}
          </Typography.Text>
        </Flex>
      </Card>

      <Card size="small" title={<CardTitle icon={<FilterOutlined />} text={t("rulesQueue")} tag={t("rulesAppliedByApp")} />}>
        <Typography.Paragraph type="secondary">{t("rulesQueueHint")}</Typography.Paragraph>
        <RuleRow label={t("policyTargetBranch")} hint={t("policyTargetBranchHint")}>
          <BranchPicker
            key={repository.id}
            repository={repository}
            value={(value("target_branch") as string | undefined) ?? ANY_BRANCH}
            onChange={(next) => void save("target_branch", next)}
          />
        </RuleRow>
        <RuleRow label={t("policyOnlyWhenRequested")} hint={t("policyOnlyWhenRequestedHint")}>
          <Switch
            checked={value("only_when_requested") === true}
            checkedChildren={t("policyOn")}
            unCheckedChildren={t("policyOff")}
            onChange={(checked) => void save("only_when_requested", checked)}
          />
        </RuleRow>
        <RuleRow label={t("policyMaxReviewers")} hint={t("policyMaxReviewersHint")}>
          {count("max_reviewers")}
        </RuleRow>
        <RuleRow label={t("policyReviewCounts")} hint={t("policyReviewCountsHint")}>
          {choice("review_counts", COUNTS, !limited)}
        </RuleRow>
        <RuleRow label={t("policyAuthorQuiet")} hint={t("policyAuthorQuietHint")}>
          {count("author_quiet_minutes")}
        </RuleRow>
      </Card>

      <Card size="small" title={<CardTitle icon={<BranchesOutlined />} text={t("rulesMerge")} tag={t("rulesAppliedByApp")} />}>
        <Typography.Paragraph type="secondary">{t("rulesMergeHint")}</Typography.Paragraph>
        <RuleRow label={t("policyMinApprovals")} hint={t("policyMinApprovalsHint")}>
          {count("min_approvals")}
        </RuleRow>
        <RuleRow label={t("policyMergeStrategy")} hint={t("policyMergeStrategyHint")}>
          {choice(
            "merge_strategy",
            STRATEGIES.filter((option) =>
              (strategies[repository.id] ?? [value("merge_strategy")]).includes(option.value),
            ),
          )}
        </RuleRow>
        <RuleRow label={t("policyMergeAfterApproval")} hint={t("policyMergeAfterApprovalHint")}>
          <Switch
            checked={value("merge_after_approval") === true}
            checkedChildren={t("policyOn")}
            unCheckedChildren={t("policyOff")}
            onChange={(checked) => void save("merge_after_approval", checked)}
          />
        </RuleRow>
        <RuleRow label={t("policyBaseSync")} hint={t("policyBaseSyncHint")}>
          {choice("base_sync", SYNC)}
        </RuleRow>
      </Card>

      <Instructions
        repository={repository}
        repositories={repositories}
        instructions={data.instructions.filter((item) => item.repositoryId === repository.id)}
        sources={data.instructions}
        onChanged={() => void load()}
        onError={fail}
      />

      <AgentEnvironmentCard key={repository.id} repository={repository} />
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

function RuleRow({ label, hint, children }: { label: string; hint: string; children: ReactNode }): ReactElement {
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

function BranchPicker({
  repository,
  value,
  onChange,
}: {
  repository: Repository;
  value: string;
  onChange: (branch: string) => void;
}): ReactElement {
  const { t } = useTranslate();
  const [branches, setBranches] = useState<string[]>([]);

  const search = (query: string): void => {
    void api
      .branches(repository.connectionId, repository.name, query)
      .then((result) => setBranches(result.branches))
      .catch(() => setBranches([]));
  };

  const names = value === ANY_BRANCH || branches.includes(value) ? branches : [value, ...branches];

  return (
    <Select
      showSearch
      style={{ width: 240 }}
      value={value}
      filterOption={false}
      onFocus={() => search("")}
      onSearch={search}
      onChange={onChange}
      options={[
        { value: ANY_BRANCH, label: t("anyBranch") },
        ...names.map((branch) => ({ value: branch, label: branch })),
      ]}
    />
  );
}

function Instructions({
  repository,
  repositories,
  instructions,
  sources,
  onChanged,
  onError,
}: {
  repository: Repository;
  repositories: Repository[];
  instructions: Instruction[];
  sources: Instruction[];
  onChanged: () => void;
  onError: (cause: unknown) => void;
}): ReactElement {
  const { t } = useTranslate();
  const { message } = AntApp.useApp();
  const [editing, setEditing] = useState<Instruction | "new" | null>(null);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [copyFrom, setCopyFrom] = useState<number | undefined>();

  const others = repositories.filter(
    (item) => item.id !== repository.id && sources.some((source) => source.repositoryId === item.id),
  );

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
        ? api.createInstruction(repository.id, draft)
        : api.updateInstruction(editing.id, { body: draft }),
    );
    setSaving(false);
    setEditing(null);
  };

  const copy = async (): Promise<void> => {
    if (copyFrom === undefined) return;
    await run(async () => {
      const result = await api.copyInstructions(copyFrom, repository.id);
      message.success(t(result.skipped === 0 ? "instructionsCopied" : "instructionsCopiedSkipped", { n: result.copied, skipped: result.skipped }));
    });
    setCopyFrom(undefined);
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

      {instructions.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("emptyInstructions")} />
      ) : (
        <List
          dataSource={instructions}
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

      {others.length === 0 ? null : (
        <Flex gap={8} align="center" wrap style={{ marginTop: 16 }}>
          <Typography.Text type="secondary">{t("copyInstructionsFrom")}</Typography.Text>
          <Select
            style={{ minWidth: 220 }}
            value={copyFrom}
            placeholder={t("pickRepository")}
            onChange={(id: number) => setCopyFrom(id)}
            options={others.map((item) => ({ value: item.id, label: item.name }))}
          />
          <Popconfirm
            title={t("copyInstructionsConfirm")}
            disabled={copyFrom === undefined}
            onConfirm={() => void copy()}
          >
            <Button icon={<CopyOutlined />} disabled={copyFrom === undefined}>
              {t("copyInstructions")}
            </Button>
          </Popconfirm>
        </Flex>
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
