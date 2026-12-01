import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { cleanEnvironment } from "../../src/agent/binary.ts";
import { effortFor, listModels, parseModels, readiness, type ModelCatalog } from "../../src/agent/models.ts";

const FAKE = fileURLToPath(new URL("../fixtures/fake-claude.mjs", import.meta.url));

const CATALOG: ModelCatalog = {
  checkedAt: "2026-12-01T00:00:00Z",
  models: [
    { value: "big", resolved: "model-big-2-0", name: "Big 2.0", description: "", efforts: ["low", "high", "max"] },
    { value: "small-1", resolved: "model-small-1", name: "Small 1", description: "", efforts: [] },
  ],
};

describe("parseModels", () => {
  it("reads what the CLI says about each model", () => {
    const models = parseModels({
      subtype: "success",
      response: {
        models: [
          { value: "big", resolvedModel: "model-big-2-0", displayName: "Big 2.0", description: "Hard work", supportsEffort: true, supportedEffortLevels: ["low", "high"] },
          { value: "small", displayName: "Small" },
          { displayName: "no value" },
        ],
      },
    });

    expect(models).toEqual([
      { value: "big", resolved: "model-big-2-0", name: "Big 2.0", description: "Hard work", efforts: ["low", "high"] },
      { value: "small", resolved: null, name: "Small", description: "", efforts: [] },
    ]);
  });

  it("says when there is no list at all", () => {
    expect(parseModels({ response: {} })).toBeNull();
  });
});

describe("readiness", () => {
  it("is quiet while the models were never listed", () => {
    expect(readiness({ model: "anything", effort: "high" }, null)).toEqual([]);
  });

  it("is quiet when the choice is available", () => {
    expect(readiness({ model: "big", effort: "high" }, CATALOG)).toEqual([]);
    expect(readiness({ model: "small-1", effort: "high" }, CATALOG)).toEqual([]);
  });

  it("flags a model that is gone, without falling back to another", () => {
    expect(readiness({ model: "medium", effort: "high" }, CATALOG)).toEqual(["model_unavailable"]);
  });

  it("flags an effort the model does not take", () => {
    expect(readiness({ model: "big", effort: "medium" }, CATALOG)).toEqual(["effort_unavailable"]);
  });
});

describe("effortFor", () => {
  it("leaves the effort out for a model that has none", () => {
    expect(effortFor({ model: "small-1", effort: "high" }, CATALOG)).toBeNull();
    expect(effortFor({ model: "big", effort: "high" }, CATALOG)).toBe("high");
  });
});

describe("listModels", () => {
  const node = (scenario: string) => ({ ...cleanEnvironment(process.env), FAKE_CLAUDE_SCENARIO: scenario });

  it("asks the CLI for its models without sending a prompt", async () => {
    const models = await listModels(process.execPath, node("ok"), process.cwd(), 20_000, [FAKE]);

    expect(models.map((model) => [model.value, model.name, model.efforts])).toEqual([
      ["big", "Big 2.0", ["low", "high", "max"]],
      ["small-1", "Small 1", []],
    ]);
  });

  it("gives up when the CLI does not answer", async () => {
    await expect(listModels(process.execPath, node("models-silent"), process.cwd(), 500, [FAKE])).rejects.toThrow(/in time/);
  });
});
